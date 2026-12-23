import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { AdrCompingPanel } from "../features/audio/AdrCompingPanel";
import {
  ADR_PREROLL_MS,
  ADR_TIMEBASE_PRESETS,
  buildCompingPlan,
  clampCrossfadeForBoundary,
  computeAdrProgress,
  evaluatePrerollGuideState,
  exportAdrCueSheetCsv,
  exportAdrCueSheetMarkdown,
  formatAdrTimecode,
  MAX_ADR_CUES,
  MAX_ADR_PREVIEW_PCM_SEC,
  MAX_ADR_SEGMENTS_PER_CUE,
  MAX_ADR_TAKES_PER_CUE,
  pickFallbackTakeAfterDelete,
  renderCompPcm,
  sanitizeCsvCell,
  sanitizeMarkdownCell,
  stripLocalAbsolutePaths,
  synthesizeTakePcm,
  validateCueTiming,
  validateTimebaseConfig,
} from "../features/audio/adrCompingEngine";
import {
  ADR_COMPING_STORAGE_KEY,
  ADR_PACK_FORMAT,
  ADR_PACK_VERSION,
  adrCompingActions,
  exportAdrPackJson,
  getAdrProjectSnapshot,
  importAdrPackJson,
  MAX_ADR_HISTORY,
  MAX_ADR_JSON_BYTES,
  MAX_ADR_JSON_DEPTH,
  MAX_ADR_JSON_NODES,
  validateRawJsonText,
} from "../features/audio/adrCompingStore";
import {
  FAIRLIGHT_WORKSPACE_VIEWS,
  FairlightRackPanel,
} from "../features/audio/FairlightRackPanel";
import { MIXER_SUB_BUS_IDS } from "../features/audio/fairlightMixerModel";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  failSetItem = false;
  failReadBackMismatch = false;
  failRollback = false;
  removedKeys: string[] = [];

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    const v = this.map.get(key) ?? null;
    if (this.failReadBackMismatch && v !== null) {
      return `${v}_CORRUPTED_READBACK`;
    }
    return v;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.removedKeys.push(key);
    if (this.failRollback) {
      throw new Error("rollback remove failed");
    }
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.failSetItem) {
      throw new Error("QuotaExceededError");
    }
    if (this.failRollback && this.failReadBackMismatch) {
      // Allow initial failing write then fail rollback write
      this.map.set(key, value);
      this.failSetItem = true;
      return;
    }
    this.map.set(key, value);
  }
  rawGet(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  rawSet(key: string, value: string): void {
    this.map.set(key, value);
  }
}

// --- Zero-dependency minimal DOM harness for React 19 createRoot + StrictMode ---
class MiniNode {
  nodeType = 1;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDoc | null = null;
  private listeners = new Map<string, Set<(ev: unknown) => void>>();

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(value: string) {
    this.childNodes = [];
    if (value && this.ownerDocument) {
      this.appendChild(new MiniText(value, this.ownerDocument));
    }
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: { type: string }): boolean {
    const set = this.listeners.get(ev.type);
    if (set) {
      for (const fn of Array.from(set)) fn(ev);
    }
    return true;
  }
  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

class MiniText extends MiniNode {
  override nodeType = 3;
  nodeValue: string;
  constructor(text: string, doc: MiniDoc) {
    super();
    this.nodeValue = text;
    this.ownerDocument = doc;
  }
  override get textContent(): string {
    return this.nodeValue;
  }
  override set textContent(v: string) {
    this.nodeValue = v;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  value = "";
  checked = false;
  disabled = false;
  type = "";
  href = "";
  download = "";
  className = "";
  files: File[] | null = null;
  clicked = 0;

  get options(): MiniElement[] {
    return this.querySelectorAll("option");
  }

  constructor(tag: string, doc: MiniDoc) {
    super();
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === "value") this.value = str;
    if (name === "class") this.className = str;
    if (name === "type") this.type = str;
    if (name === "disabled") this.disabled = true;
  }
  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "disabled") this.disabled = false;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  matchesSelector(sel: string): boolean {
    const readAttr = (name: string): string | null => {
      const attr = this.getAttribute(name);
      if (attr !== null) return attr;
      if (name === "type" && this.type) return this.type;
      return null;
    };
    const tagEq = sel.match(/^([a-zA-Z0-9_-]+)\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
    if (tagEq) {
      return this.tagName === tagEq[1].toUpperCase() && readAttr(tagEq[2]) === tagEq[3];
    }
    const eqMatch = sel.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
    if (eqMatch) return readAttr(eqMatch[1]) === eqMatch[2];
    const hasMatch = sel.match(/^\[([a-zA-Z0-9_-]+)\]$/);
    if (hasMatch) return readAttr(hasMatch[1]) !== null;
    return this.tagName === sel.toUpperCase();
  }
  querySelectorAll(sel: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (child.matchesSelector(sel)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): MiniElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  private reactProps(): Record<string, unknown> | null {
    const key = Object.keys(this).find((k) => k.startsWith("__reactProps$"));
    return key ? (this as unknown as Record<string, Record<string, unknown>>)[key] : null;
  }
  click(): void {
    this.clicked += 1;
    const onClick = this.reactProps()?.onClick;
    if (typeof onClick === "function") {
      (onClick as (e: unknown) => void)({
        target: this,
        currentTarget: this,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    }
  }
  fireChange(extra?: Record<string, unknown>): void {
    const onChange = this.reactProps()?.onChange;
    if (typeof onChange === "function") {
      (onChange as (e: unknown) => void)({
        target: this,
        currentTarget: this,
        ...extra,
      });
    }
  }
  fireKeyDown(ev: Record<string, unknown>): void {
    const onKeyDown = this.reactProps()?.onKeyDown;
    if (typeof onKeyDown === "function") {
      (onKeyDown as (e: unknown) => void)({
        target: this,
        currentTarget: this,
        preventDefault: () => {},
        stopPropagation: () => {},
        ...ev,
      });
    }
  }
}

class MiniDoc extends MiniNode {
  override nodeType = 9;
  body: MiniElement;
  documentElement: MiniElement;
  defaultView: Record<string, unknown> | null = null;
  visibilityState: "visible" | "hidden" = "visible";

  constructor() {
    super();
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }
  querySelector(sel: string): MiniElement | null {
    return this.body.querySelector(sel);
  }
  querySelectorAll(sel: string): MiniElement[] {
    return this.body.querySelectorAll(sel);
  }
}

function setupMockWindow(storage: MemoryStorage) {
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  if (typeof window !== "undefined") {
    Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
  } else {
    Object.defineProperty(globalThis, "window", {
      value: { localStorage: storage, addEventListener: vi.fn(), removeEventListener: vi.fn() },
      configurable: true,
    });
  }
}

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected value for ${label}`);
  }
  return value;
}

describe("Issue #1255 ADR 収録キュー管理・マルチテイク・スワイプコンピング", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
    setupMockWindow(storage);
    adrCompingActions.resetStoreForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    adrCompingActions.resetStoreForTests();
  });

  describe("シナリオ 1: 収録キュー管理・有理数 FPS/DF タイムコード・進捗率", () => {
    it("29.97 DF / 59.94 DF の毎分頭スキップ（10分倍数例外）と非DFレートでのDF拒否を守る", () => {
      const ms1799 = (1799 * 1001) / 30;
      const ms1800 = (1800 * 1001) / 30;
      expect(formatAdrTimecode(ms1799, { presetId: "29.97_df", dropFrame: true })).toBe(
        "00:00:59;29",
      );
      expect(formatAdrTimecode(ms1800, { presetId: "29.97_df", dropFrame: true })).toBe(
        "00:01:00;02",
      );
      const ms10m2997 = (17982 * 1001) / 30;
      expect(formatAdrTimecode(ms10m2997, { presetId: "29.97_df", dropFrame: true })).toBe(
        "00:10:00;00",
      );

      const ms3599 = (3599 * 1001) / 60;
      const ms3600 = (3600 * 1001) / 60;
      expect(formatAdrTimecode(ms3599, { presetId: "59.94_df", dropFrame: true })).toBe(
        "00:00:59;59",
      );
      expect(formatAdrTimecode(ms3600, { presetId: "59.94_df", dropFrame: true })).toBe(
        "00:01:00;04",
      );
      const ms10m5994 = (35964 * 1001) / 60;
      expect(formatAdrTimecode(ms10m5994, { presetId: "59.94_df", dropFrame: true })).toBe(
        "00:10:00;00",
      );

      for (const preset of ADR_TIMEBASE_PRESETS) {
        if (!preset.supportsDropFrame) {
          expect(validateTimebaseConfig({ presetId: preset.id, dropFrame: true }).ok).toBe(false);
        }
      }
      expect(adrCompingActions.setTimebase("p1", { presetId: "24", dropFrame: true }).ok).toBe(
        false,
      );
    });

    it("時刻制約・重複ID・削除後自動採番非衝突・上限256件超過・0件時進捗率 0% を守る", () => {
      expect(computeAdrProgress([]).approvalPercent).toBe(0);
      expect(Number.isNaN(computeAdrProgress([]).approvalPercent)).toBe(false);

      expect(validateCueTiming(1000, 1000).ok).toBe(false);
      expect(validateCueTiming(2000, 1000).ok).toBe(false);
      expect(validateCueTiming(-1, 500).ok).toBe(false);
      expect(validateCueTiming(Number.NaN, 500).ok).toBe(false);
      expect(validateCueTiming(0, Number.POSITIVE_INFINITY).ok).toBe(false);
      expect(validateCueTiming(0, 86_400_001).ok).toBe(false);
      expect(validateCueTiming(0, Number.MAX_SAFE_INTEGER).ok).toBe(false);

      // Auto-numbering does not collide after deleting the first cue (M4)
      const a1 = adrCompingActions.addCue("p-auto", {
        character: "ミナ",
        startMs: 0,
        endMs: 1000,
        dialogue: "1",
        priority: "required",
      });
      const a2 = adrCompingActions.addCue("p-auto", {
        character: "ミナ",
        startMs: 1000,
        endMs: 2000,
        dialogue: "2",
        priority: "required",
      });
      expect(a1.ok && a2.ok).toBe(true);
      expect(adrCompingActions.deleteCue("p-auto", requireValue(a1.cueId, "a1.cueId")).ok).toBe(
        true,
      );
      const a3 = adrCompingActions.addCue("p-auto", {
        character: "ミナ",
        startMs: 2000,
        endMs: 3000,
        dialogue: "3",
        priority: "required",
      });
      expect(a3.ok).toBe(true);
      expect(a3.cueId).not.toBe(a2.cueId);

      // Explicit duplicate & 256 cue limit
      expect(
        adrCompingActions.addCue("p1", {
          id: "C-1",
          character: "ミナ",
          startMs: 1000,
          endMs: 3000,
          dialogue: "テスト",
          priority: "required",
        }).ok,
      ).toBe(true);
      expect(
        adrCompingActions.addCue("p1", {
          id: "C-1",
          character: "ミナ",
          startMs: 4000,
          endMs: 5000,
          dialogue: "重複",
          priority: "required",
        }).ok,
      ).toBe(false);
      for (let i = 2; i <= MAX_ADR_CUES; i += 1) {
        expect(
          adrCompingActions.addCue("p1", {
            id: `C-${i}`,
            character: "ケンジ",
            startMs: i * 100,
            endMs: i * 100 + 50,
            dialogue: `セリフ ${i}`,
            priority: "optional",
          }).ok,
        ).toBe(true);
      }
      expect(
        adrCompingActions.addCue("p1", {
          id: "C-OVER",
          character: "ケンジ",
          startMs: 0,
          endMs: 100,
          dialogue: "超過",
          priority: "optional",
        }).ok,
      ).toBe(false);
    });
  });

  describe("シナリオ 2: プリロールカウントダウン＆ストリーマーガイド決定論", () => {
    it("3 → 2 → 1 → REC → 完了の境界値・時刻逆行・大ジャンプ終端クランプを満たす", () => {
      const s0 = evaluatePrerollGuideState(0, 2000, 0);
      expect(s0.phase).toBe("preroll");
      expect(s0.countdownNumber).toBe(3);
      expect(s0.streamerProgress).toBe(0);

      const s1 = evaluatePrerollGuideState(1500, 2000, 0);
      expect(s1.countdownNumber).toBe(2);
      expect(s1.streamerProgress).toBeCloseTo(0.5, 5);

      const s2 = evaluatePrerollGuideState(2500, 2000, 1500);
      expect(s2.countdownNumber).toBe(1);

      const regressed = evaluatePrerollGuideState(200, 2000, 2500);
      expect(regressed.clampedElapsedMs).toBe(2500);
      expect(regressed.countdownNumber).toBe(1);

      const rec = evaluatePrerollGuideState(ADR_PREROLL_MS + 500, 2000, 2500);
      expect(rec.phase).toBe("rec");
      expect(rec.recProgress).toBeCloseTo(0.25, 5);

      const jumped = evaluatePrerollGuideState(999_999, 2000, ADR_PREROLL_MS + 500);
      expect(jumped.phase).toBe("complete");
      expect(jumped.finished).toBe(true);
      expect(jumped.clampedElapsedMs).toBe(ADR_PREROLL_MS + 2000);
    });
  });

  describe("シナリオ 3: マルチテイク・スワイプコンピング・PCM 安全性・削除回復", () => {
    it("上限32テイク・削除時再割当・境界移動/統合・短尺パディング整合・尺変更再正規化・PCM上限を守る", () => {
      adrCompingActions.addCue("p1", {
        id: "ADR-100",
        character: "ミナ",
        startMs: 0,
        endMs: 2000,
        dialogue: "いくよ！",
        priority: "required",
      });
      const t1 = adrCompingActions.addTake("p1", "ADR-100", {
        starRating: 3,
        memo: "初稿",
        durationMs: 1200,
      });
      const t2 = adrCompingActions.addTake("p1", "ADR-100", { starRating: 5, memo: "ベスト" });
      const t3 = adrCompingActions.addTake("p1", "ADR-100", { starRating: 5, memo: "同点" });
      const t1Id = requireValue(t1.takeId, "t1");
      const t2Id = requireValue(t2.takeId, "t2");
      const t3Id = requireValue(t3.takeId, "t3");

      // Split & reject invalid boundaries
      expect(adrCompingActions.splitSegment("p1", "ADR-100", 1000).ok).toBe(true);
      expect(adrCompingActions.splitSegment("p1", "ADR-100", 0).ok).toBe(false);
      expect(adrCompingActions.splitSegment("p1", "ADR-100", 1000).ok).toBe(false);
      expect(adrCompingActions.splitSegment("p1", "ADR-100", 2000).ok).toBe(false);

      // Assign short take (1200ms) to segment 2 [1000, 2000] -> paddedSilenceMs must match 800ms (M2)
      let cue = getAdrProjectSnapshot("p1").state.cues[0];
      expect(
        adrCompingActions.assignSegmentTake("p1", "ADR-100", cue.segments[0].id, t2Id).ok,
      ).toBe(true);
      expect(
        adrCompingActions.assignSegmentTake("p1", "ADR-100", cue.segments[1].id, t1Id).ok,
      ).toBe(true);
      const shortPlan = buildCompingPlan(getAdrProjectSnapshot("p1").state.cues[0]);
      expect(shortPlan.segments[1].paddedSilenceMs).toBe(800);

      // Move boundary & merge
      expect(adrCompingActions.moveSegmentBoundary("p1", "ADR-100", 1, 1100).ok).toBe(true);
      expect(adrCompingActions.moveSegmentBoundary("p1", "ADR-100", 1.5, 1200).ok).toBe(false);
      expect(adrCompingActions.moveSegmentBoundary("p1", "ADR-100", 1, 2000).ok).toBe(false);
      expect(
        adrCompingActions.setSegmentCrossfade("p1", "ADR-100", cue.segments[1].id, 999).ok,
      ).toBe(true);
      cue = getAdrProjectSnapshot("p1").state.cues[0];
      expect(cue.segments[1].crossfadeMs).toBeLessThanOrEqual(200);
      expect(cue.segments[0].crossfadeMs).toBe(0);
      expect(clampCrossfadeForBoundary(150, 100, 80)).toEqual({ value: 40, clamped: true });

      // Delete t2 -> reassigns to t3 (highest star 5)
      expect(adrCompingActions.deleteTake("p1", "ADR-100", t2Id).ok).toBe(true);
      cue = getAdrProjectSnapshot("p1").state.cues[0];
      expect(cue.segments[0].takeId).toBe(t3Id);

      // Merge back to 1 segment & reject merging 1 segment
      expect(adrCompingActions.mergeSegment("p1", "ADR-100", 0).ok).toBe(true);
      expect(adrCompingActions.mergeSegment("p1", "ADR-100", 0).ok).toBe(false);

      // Rescale cue duration from 2000ms to 1000ms
      expect(adrCompingActions.updateCue("p1", "ADR-100", { endMs: 1000 }).ok).toBe(true);
      const plan = buildCompingPlan(getAdrProjectSnapshot("p1").state.cues[0]);
      expect(plan.hasGapOrOverlap).toBe(false);
      expect(plan.segments[0].startMs).toBe(0);
      expect(plan.segments[plan.segments.length - 1].endMs).toBe(1000);

      // Delete all takes -> single unassigned segment
      adrCompingActions.deleteTake("p1", "ADR-100", t3Id);
      adrCompingActions.deleteTake("p1", "ADR-100", t1Id);
      cue = getAdrProjectSnapshot("p1").state.cues[0];
      expect(cue.takes.length).toBe(0);
      expect(cue.segments).toHaveLength(1);
      expect(cue.segments[0].takeId).toBeNull();
      expect(pickFallbackTakeAfterDelete([])).toBeNull();

      // 32 take limit
      for (let i = 1; i <= MAX_ADR_TAKES_PER_CUE; i += 1) {
        expect(adrCompingActions.addTake("p1", "ADR-100", { starRating: 3 }).ok).toBe(true);
      }
      expect(adrCompingActions.addTake("p1", "ADR-100", { starRating: 3 }).ok).toBe(false);

      // 64 segment limit & PCM bounds
      adrCompingActions.addCue("p1", {
        id: "ADR-SEG",
        character: "ケンジ",
        startMs: 0,
        endMs: 20_000,
        dialogue: "長尺テスト",
        priority: "optional",
      });
      adrCompingActions.addTake("p1", "ADR-SEG", { starRating: 4, durationMs: 20_000 });
      for (let i = 1; i < MAX_ADR_SEGMENTS_PER_CUE; i += 1) {
        expect(adrCompingActions.splitSegment("p1", "ADR-SEG", i * 100).ok).toBe(true);
      }
      expect(adrCompingActions.splitSegment("p1", "ADR-SEG", 10_000).ok).toBe(false);

      const longCue = requireValue(
        getAdrProjectSnapshot("p1").state.cues.find((c) => c.id === "ADR-SEG"),
        "longCue",
      );
      const pcm = renderCompPcm(longCue, 8000);
      expect(pcm.length).toBeLessThanOrEqual(8000 * MAX_ADR_PREVIEW_PCM_SEC);
      for (let i = 0; i < pcm.length; i += 1) {
        expect(Number.isFinite(pcm[i])).toBe(true);
        expect(Math.abs(pcm[i])).toBeLessThanOrEqual(1);
      }
      expect(synthesizeTakePcm(longCue.takes[0], 8000).length).toBeLessThanOrEqual(
        8000 * MAX_ADR_PREVIEW_PCM_SEC,
      );
    });
  });

  describe("シナリオ 4: 台本 CSV/Markdown サニタイズ＆JSON パック事前検証・原子拒否", () => {
    it("CSV は BOM 1 個・中盤 BOM 除去・厳密負数のみ許可、Markdown/JSON は危険スキーム・絶対パスを無害化する", () => {
      adrCompingActions.loadDemoCues("p1");
      adrCompingActions.addCue("p1", {
        id: "SEC-1",
        character: " \uFEFF=SUM(A1)",
        startMs: 100,
        endMs: 900,
        dialogue: "javascript:alert(1) <script>x</script> /Users/alice/secret.wav C:\\win\\a.wav",
        directionNote: "data:text/html,hi v b s c r i p t:msg | pipe",
        priority: "required",
      });
      const snap = getAdrProjectSnapshot("p1").state;
      const csv = exportAdrCueSheetCsv("\uFEFFテスト作品", snap.cues, snap.timebase);
      expect(csv.startsWith("\uFEFF")).toBe(true);
      expect(csv.slice(1).includes("\uFEFF")).toBe(false);
      expect(csv).toContain("'=SUM(A1)");
      expect(sanitizeCsvCell(" \uFEFF=SUM(A1)")).toBe("' =SUM(A1)");
      expect(csv).not.toContain("/Users/alice/secret.wav");
      expect(csv).not.toContain("C:\\win\\a.wav");

      expect(sanitizeCsvCell("-14.5")).toBe("-14.5");
      expect(sanitizeCsvCell("-1+cmd")).toBe("'-1+cmd");
      expect(sanitizeCsvCell(" =HYPERLINK()")).toBe("' =HYPERLINK()");

      const md = exportAdrCueSheetMarkdown("作品", snap.cues, snap.timebase);
      expect(md).not.toContain("<script>");
      expect(md).not.toContain("/Users/alice/secret.wav");
      expect(md).toContain("&lt;script&gt;");
      expect(sanitizeMarkdownCell("JaVaScRiPt:alert(1)")).toContain("\\:");
      expect(sanitizeMarkdownCell("d\u0007ata:text/html,x")).not.toContain("\u0007");
      expect(stripLocalAbsolutePaths("file:///tmp/a.wav \\\\srv\\share\\b.wav")).toBe(
        "[path] [path]",
      );

      // JSON pack export also strips local absolute paths
      const exportedJson = exportAdrPackJson("p1", "/Users/alice/proj");
      expect(exportedJson).not.toContain("/Users/alice/secret.wav");
      expect(exportedJson).not.toContain("/Users/alice/proj");
    });

    it("JSON パックは事前 O(N) スキャナで全不正入力を原子拒否し、未ハイドレート時も他作品を保持する", () => {
      adrCompingActions.loadDemoCues("p1");
      const validJson = exportAdrPackJson("p1", "作品A");
      expect(importAdrPackJson("p2", validJson).ok).toBe(true);
      expect(getAdrProjectSnapshot("p2").state.cues.length).toBe(3);

      // H1: Reset in-memory store (simulating reload with hydrated === false), import into p3 -> p1 & p2 survive
      adrCompingActions.resetStoreForTests();
      expect(importAdrPackJson("p3", validJson).ok).toBe(true);
      expect(getAdrProjectSnapshot("p1").state.cues.length).toBe(3);
      expect(getAdrProjectSnapshot("p2").state.cues.length).toBe(3);
      expect(getAdrProjectSnapshot("p3").state.cues.length).toBe(3);

      // Save failure on unhydrated store also keeps sibling projects intact
      adrCompingActions.resetStoreForTests();
      storage.failSetItem = true;
      expect(importAdrPackJson("p4", validJson).ok).toBe(false);
      storage.failSetItem = false;
      expect(getAdrProjectSnapshot("p1").state.cues.length).toBe(3);
      expect(getAdrProjectSnapshot("p2").state.cues.length).toBe(3);
      expect(getAdrProjectSnapshot("p4").state.cues.length).toBe(0);

      const before = JSON.stringify(getAdrProjectSnapshot("p2").state);
      expect(validateRawJsonText(`\uFEFF${validJson}`).ok).toBe(false);
      expect(validateRawJsonText(`"${"a".repeat(MAX_ADR_JSON_BYTES + 1)}"`).ok).toBe(false);
      expect(
        validateRawJsonText(
          `${"[".repeat(MAX_ADR_JSON_DEPTH + 1)}0${"]".repeat(MAX_ADR_JSON_DEPTH + 1)}`,
        ).ok,
      ).toBe(false);
      expect(validateRawJsonText(`[${"0,".repeat(MAX_ADR_JSON_NODES)}0]`).ok).toBe(false);
      expect(validateRawJsonText('{"__pr\\u006fto__": {}}').ok).toBe(false);
      expect(validateRawJsonText('{"constructor": {}}').ok).toBe(false);
      expect(validateRawJsonText('{"bad\\u0007key": 1}').ok).toBe(false);
      expect(validateRawJsonText('{"a": 1, "\\u0061": 2}').ok).toBe(false);
      expect(validateRawJsonText('{"a": 1,}').ok).toBe(false);
      expect(validateRawJsonText("[1,]").ok).toBe(false);

      // Cross-cue takeId, bad starRating, gap in segments, negative crossfade, bad version
      const base = JSON.parse(validJson);
      const crossCue = structuredClone(base);
      crossCue.cues[0].segments[0].takeId = crossCue.cues[1].takes[0].id;
      expect(importAdrPackJson("p2", JSON.stringify(crossCue)).ok).toBe(false);

      const badStar = structuredClone(base);
      badStar.cues[0].takes[0].starRating = 3.5;
      expect(importAdrPackJson("p2", JSON.stringify(badStar)).ok).toBe(false);

      const gapSeg = structuredClone(base);
      gapSeg.cues[0].segments[1].startMs = 1200;
      expect(importAdrPackJson("p2", JSON.stringify(gapSeg)).ok).toBe(false);

      const badCf = structuredClone(base);
      badCf.cues[0].segments[1].crossfadeMs = -1;
      expect(importAdrPackJson("p2", JSON.stringify(badCf)).ok).toBe(false);

      const badVer = { ...base, version: ADR_PACK_VERSION + 1, format: ADR_PACK_FORMAT };
      expect(importAdrPackJson("p2", JSON.stringify(badVer)).ok).toBe(false);

      expect(JSON.stringify(getAdrProjectSnapshot("p2").state)).toBe(before);
    });
  });

  describe("シナリオ 5: Undo/Redo・ロールバック・破損復旧・大規模復元・テーマ規約・実 DOM", () => {
    it("50段 Undo/Redo・初回保存失敗・読み戻し不一致・rollback例外捕捉・大規模復元・破損作品のみ復旧", () => {
      // Initial save failure triggers removeItem and rolls back
      storage.failSetItem = true;
      expect(
        adrCompingActions.addCue("p-fail", {
          id: "F-1",
          character: "ミナ",
          startMs: 0,
          endMs: 1000,
          dialogue: "失敗テスト",
          priority: "required",
        }).ok,
      ).toBe(false);
      expect(storage.removedKeys).toContain(ADR_COMPING_STORAGE_KEY);
      expect(getAdrProjectSnapshot("p-fail").state.cues).toHaveLength(0);
      expect(getAdrProjectSnapshot("p-fail").canUndo).toBe(false);

      // Fill history beyond 50
      storage.failSetItem = false;
      for (let i = 1; i <= MAX_ADR_HISTORY + 5; i += 1) {
        expect(
          adrCompingActions.addCue("p-hist", {
            id: `H-${i}`,
            character: "ケンジ",
            startMs: i * 100,
            endMs: i * 100 + 50,
            dialogue: `セリフ ${i}`,
            priority: "optional",
          }).ok,
        ).toBe(true);
      }
      expect(getAdrProjectSnapshot("p-hist").historyCount).toBe(MAX_ADR_HISTORY);

      // Read-back mismatch restores known-good serialized prevBuckets (M1)
      const knownGoodRaw = requireValue(storage.rawGet(ADR_COMPING_STORAGE_KEY), "knownGoodRaw");
      storage.failReadBackMismatch = true;
      const beforeUndoCount = getAdrProjectSnapshot("p-hist").state.cues.length;
      expect(adrCompingActions.undo("p-hist").ok).toBe(false);
      storage.failReadBackMismatch = false;
      expect(storage.rawGet(ADR_COMPING_STORAGE_KEY)).toBe(knownGoodRaw);
      expect(getAdrProjectSnapshot("p-hist").state.cues.length).toBe(beforeUndoCount);

      // Rollback exception is swallowed safely (M1)
      storage.failReadBackMismatch = true;
      storage.failRollback = true;
      expect(adrCompingActions.undo("p-hist").ok).toBe(false);
      storage.failRollback = false;
      storage.failReadBackMismatch = false;
      storage.failSetItem = false;

      // Normal Undo/Redo
      expect(adrCompingActions.undo("p-hist").ok).toBe(true);
      expect(getAdrProjectSnapshot("p-hist").state.cues.length).toBe(beforeUndoCount - 1);
      expect(adrCompingActions.redo("p-hist").ok).toBe(true);
      expect(getAdrProjectSnapshot("p-hist").state.cues.length).toBe(beforeUndoCount);

      // H2: Combined multi-project storage > 10,000 JSON nodes rehydrates cleanly
      const largeRaw = requireValue(storage.rawGet(ADR_COMPING_STORAGE_KEY), "largeRaw");
      const parsedLarge = JSON.parse(largeRaw);
      const manyCues = Array.from({ length: 220 }, (_, idx) => ({
        id: `LG-${idx}`,
        character: "キャラ",
        startMs: idx * 100,
        endMs: idx * 100 + 50,
        dialogue: "大規模検証セリフ",
        directionNote: "演出",
        priority: "required",
        status: "recorded",
        takes: [
          {
            id: `lg-${idx}-t1`,
            takeNumber: 1,
            label: "Take 1",
            starRating: 4,
            memo: "m",
            durationMs: 50,
            pitchHz: 220,
            energyDb: -10,
            seed: idx,
          },
          {
            id: `lg-${idx}-t2`,
            takeNumber: 2,
            label: "Take 2",
            starRating: 5,
            memo: "m2",
            durationMs: 50,
            pitchHz: 240,
            energyDb: -9,
            seed: idx + 1,
          },
        ],
        segments: [
          { id: `lg-${idx}-s1`, startMs: 0, endMs: 50, takeId: `lg-${idx}-t2`, crossfadeMs: 0 },
        ],
      }));
      parsedLarge.projects["p-large"] = {
        timebase: { presetId: "24", dropFrame: false },
        cues: manyCues,
      };
      parsedLarge.projects["p-bad"] = { timebase: { presetId: "24", dropFrame: true }, cues: [] };
      storage.rawSet(ADR_COMPING_STORAGE_KEY, JSON.stringify(parsedLarge));
      adrCompingActions.rehydrateForTests();
      expect(getAdrProjectSnapshot("p-large").state.cues.length).toBe(220);
      expect(getAdrProjectSnapshot("p-hist").state.cues.length).toBe(beforeUndoCount);
      expect(getAdrProjectSnapshot("p-bad").state.cues.length).toBe(0);
      expect(getAdrProjectSnapshot("p-bad").recoveryNotice).toBeTruthy();
    });

    it("テーマ規約・ローカル試聴明示・既存 Fairlight 契約非退行を満たす", () => {
      const panelSource = readFileSync(
        resolve(process.cwd(), "src/features/audio/AdrCompingPanel.tsx"),
        "utf8",
      );
      expect(panelSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(panelSource).not.toContain("rgba(");
      expect(panelSource).not.toContain("disabled:opacity-");
      expect(panelSource).not.toMatch(/text-\[[0-9]px\]/);

      const themeCss = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
      const usedVars = new Set(
        Array.from(panelSource.matchAll(/var\((--[a-z0-9-]+)\)/g), (m) => m[1]),
      );
      for (const v of usedVars) {
        expect(themeCss, `Undefined CSS variable ${v}`).toContain(`${v}:`);
      }

      adrCompingActions.loadDemoCues("ssr-proj");
      const closedHtml = renderToStaticMarkup(
        createElement(AdrCompingPanel, { projectId: "ssr-proj", defaultOpen: false }),
      );
      expect(closedHtml).toContain("ローカル試聴・シミュレーション再生");
      expect(closedHtml).toContain('data-open="false"');

      expect(FAIRLIGHT_WORKSPACE_VIEWS.map((v) => v.id)).toEqual(["dsp", "mixer"]);
      expect(MIXER_SUB_BUS_IDS).toEqual(["dialogue", "bgm", "sfx"]);
      const rackHtml = renderToStaticMarkup(
        createElement(FairlightRackPanel, { projectId: "ssr-proj", initialView: "mixer" }),
      );
      expect(rackHtml).toContain('data-testid="fairlight-adr-comping-panel"');
      expect(rackHtml).toContain('data-testid="audio-stems-panel"');
      expect(rackHtml).toContain("3 BUS + MASTER");
      expect(rackHtml).toContain("サブバス（声・BGM・効果音）＆自動ダッキング");
    });

    it("実 React 19 DOM + StrictMode で LIFO Escape・AudioContext 競合/onended・rAF/visibilitychange・FileReader 1MiB/空/abort・blob 猶予解放・IME/repeat を検証する", async () => {
      const doc = new MiniDoc();
      const createdUrls: string[] = [];
      const revokedUrls: string[] = [];
      let rafSeq = 0;
      const rafCallbacks = new Map<number, (ts: number) => void>();
      const cancelledRafs: number[] = [];
      let urlSeq = 0;

      const origCreateObjectURL = URL.createObjectURL;
      const origRevokeObjectURL = URL.revokeObjectURL;
      const mockCreateObjectURL = vi.fn(() => {
        urlSeq += 1;
        const u = `blob:adr-test-${urlSeq}`;
        createdUrls.push(u);
        return u;
      });
      const mockRevokeObjectURL = vi.fn((u: string) => {
        revokedUrls.push(u);
      });
      URL.createObjectURL = mockCreateObjectURL;
      URL.revokeObjectURL = mockRevokeObjectURL;

      const mockWindow = {
        localStorage: storage,
        document: doc,
        Element: MiniElement,
        HTMLElement: MiniElement,
        HTMLIFrameElement: class HTMLIFrameElement {},
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
      doc.defaultView = mockWindow;

      const readerInstances: Array<{
        aborted: boolean;
        onload: (() => void) | null;
        onerror: (() => void) | null;
        result: string | null;
        readAsText: (f: File) => void;
        abort: () => void;
      }> = [];
      class MockFileReader {
        aborted = false;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        result: string | null = null;
        constructor() {
          readerInstances.push(this);
        }
        readAsText(_file: File): void {}
        abort(): void {
          this.aborted = true;
        }
      }

      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      vi.stubGlobal("Element", MiniElement);
      vi.stubGlobal("HTMLElement", MiniElement);
      vi.stubGlobal("document", doc);
      vi.stubGlobal("window", mockWindow);
      vi.stubGlobal("FileReader", MockFileReader);
      vi.stubGlobal("requestAnimationFrame", (cb: (ts: number) => void) => {
        rafSeq += 1;
        rafCallbacks.set(rafSeq, cb);
        return rafSeq;
      });
      vi.stubGlobal("cancelAnimationFrame", (id: number) => {
        cancelledRafs.push(id);
        rafCallbacks.delete(id);
      });

      const createdSources: Array<{
        onended: (() => void) | null;
        start: ReturnType<typeof vi.fn>;
        stop: ReturnType<typeof vi.fn>;
        disconnect: ReturnType<typeof vi.fn>;
      }> = [];
      let resolveResume: (() => void) | null = null;
      let suspendNextCtx = false;
      const closeSpy = vi.fn().mockResolvedValue(undefined);
      const fakeCtxFactory = () => ({
        state: suspendNextCtx ? "suspended" : "running",
        sampleRate: 48000,
        destination: {},
        resume: vi.fn(
          () =>
            new Promise<void>((res) => {
              resolveResume = res;
            }),
        ),
        close: closeSpy,
        createBuffer: (_ch: number, len: number) => ({
          getChannelData: () => new Float32Array(len),
        }),
        createBufferSource: () => {
          const src = {
            buffer: null,
            onended: null as (() => void) | null,
            connect: vi.fn(),
            disconnect: vi.fn(),
            start: vi.fn(),
            stop: vi.fn(),
          };
          createdSources.push(src);
          return src;
        },
      });

      // Seed corrupted project to verify recovery notice appears while collapsed
      storage.rawSet(
        ADR_COMPING_STORAGE_KEY,
        JSON.stringify({
          version: ADR_PACK_VERSION,
          projects: { "dom-corrupt": { timebase: { presetId: "24", dropFrame: true }, cues: [] } },
        }),
      );
      adrCompingActions.rehydrateForTests();
      adrCompingActions.loadDemoCues("dom-proj");

      const container = doc.createElement("div");
      doc.body.appendChild(container);
      let root: Root | null = null;

      try {
        // 1. Collapsed recoveryNotice alert visible
        await act(async () => {
          root = createRoot(container as unknown as Element);
          root.render(
            createElement(
              StrictMode,
              null,
              createElement(AdrCompingPanel, {
                projectId: "dom-corrupt",
                defaultOpen: false,
                audioContextFactory: fakeCtxFactory as never,
              }),
            ),
          );
        });
        expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);

        // 2. Render healthy project & open via toggle click
        await act(async () => {
          root?.render(
            createElement(
              StrictMode,
              null,
              createElement(AdrCompingPanel, {
                projectId: "dom-proj",
                defaultOpen: false,
                audioContextFactory: fakeCtxFactory as never,
              }),
            ),
          );
        });
        const toggleBtn = requireValue(
          container.querySelector('[data-testid="adr-comping-toggle"]'),
          "toggleBtn",
        );
        await act(async () => {
          toggleBtn.click();
        });

        // LIFO Escape on share drawer
        const shareBtn = requireValue(
          container.querySelector('[data-testid="adr-share-toggle-btn"]'),
          "shareBtn",
        );
        await act(async () => {
          shareBtn.click();
        });
        expect(hasActiveModalEscapeHandler()).toBe(true);
        expect(container.querySelector('[data-testid="adr-share-drawer"]')).not.toBeNull();

        // Empty file & oversized > 1 MiB rejected before FileReader.readAsText
        const fileInput = requireValue(container.querySelector('input[type="file"]'), "fileInput");
        fileInput.files = [{ size: MAX_ADR_JSON_BYTES + 1 } as File];
        await act(async () => {
          fileInput.fireChange();
        });
        expect(readerInstances).toHaveLength(0);
        expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);

        // FileReader abort on rapid replacement
        fileInput.files = [{ size: 100 } as File];
        await act(async () => {
          fileInput.fireChange();
        });
        expect(readerInstances).toHaveLength(1);
        fileInput.files = [{ size: 100 } as File];
        await act(async () => {
          fileInput.fireChange();
        });
        expect(readerInstances[0].aborted).toBe(true);

        // Empty string result triggers alert instead of silent ignore (M3)
        readerInstances[1].result = "";
        await act(async () => {
          readerInstances[1].onload?.();
        });
        expect(container.querySelector('[data-testid="adr-comping-alert"]')?.textContent).toContain(
          "空",
        );

        // Close share drawer via Escape LIFO
        await act(async () => {
          invokeTopModalEscapeHandler();
        });
        expect(container.querySelector('[data-testid="adr-share-drawer"]')).toBeNull();

        // Preroll rAF start & visibilitychange hidden stop
        const guideBtn = requireValue(
          container.querySelector('[data-testid="adr-guide-toggle-btn"]'),
          "guideBtn",
        );
        await act(async () => {
          guideBtn.click();
        });
        expect(rafCallbacks.size).toBeGreaterThan(0);
        doc.visibilityState = "hidden";
        await act(async () => {
          doc.dispatchEvent({ type: "visibilitychange" });
        });
        expect(cancelledRafs.length).toBeGreaterThan(0);
        doc.visibilityState = "visible";

        // AudioContext resume() cancellation guard (no source.start after unmount/stop)
        suspendNextCtx = true;
        const playCompBtn = requireValue(
          container.querySelector('[data-testid="adr-play-comp-btn"]'),
          "playCompBtn",
        );
        await act(async () => {
          playCompBtn.click();
        });
        // Cancel before resume settles by starting guide
        await act(async () => {
          guideBtn.click();
        });
        await act(async () => {
          resolveResume?.();
        });
        expect(createdSources).toHaveLength(0);
        expect(closeSpy).toHaveBeenCalled();

        // Normal playback & natural onended cleanup
        suspendNextCtx = false;
        await act(async () => {
          playCompBtn.click();
        });
        expect(createdSources).toHaveLength(1);
        expect(createdSources[0].start).toHaveBeenCalledTimes(1);
        await act(async () => {
          createdSources[0].onended?.();
        });
        expect(createdSources[0].disconnect).toHaveBeenCalled();

        // IME & repeat guard on panel Undo shortcut
        const panel = requireValue(
          container.querySelector('[data-testid="fairlight-adr-comping-panel"]'),
          "panel",
        );
        const beforeIme = getAdrProjectSnapshot("dom-proj").state.cues.length;
        await act(async () => {
          panel.fireKeyDown({ key: "z", metaKey: true, isComposing: true });
          panel.fireKeyDown({ key: "z", metaKey: true, keyCode: 229 });
          panel.fireKeyDown({ key: "z", metaKey: true, repeat: true });
          panel.fireKeyDown({ key: "z", metaKey: true, altKey: true });
        });
        expect(getAdrProjectSnapshot("dom-proj").state.cues.length).toBe(beforeIme);

        // Multiple blob exports tracked & revoked on unmount
        const mdBtn = requireValue(
          container.querySelector('[data-testid="adr-export-md-btn"]'),
          "mdBtn",
        );
        const csvBtn = requireValue(
          container.querySelector('[data-testid="adr-export-csv-btn"]'),
          "csvBtn",
        );
        await act(async () => {
          mdBtn.click();
          csvBtn.click();
        });
        expect(createdUrls).toHaveLength(2);
        expect(revokedUrls).toHaveLength(0);

        await act(async () => {
          root?.unmount();
        });
        expect(revokedUrls).toHaveLength(2);
        expect(doc.listenerCount("visibilitychange")).toBe(0);
      } finally {
        URL.createObjectURL = origCreateObjectURL;
        URL.revokeObjectURL = origRevokeObjectURL;
      }
    });
  });
});
