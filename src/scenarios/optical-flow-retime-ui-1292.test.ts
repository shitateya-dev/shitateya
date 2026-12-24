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
import { OpticalFlowRetimePanel } from "../features/timeline/OpticalFlowRetimePanel";
import {
  CADENCE_STRIP_MAX_SEGMENTS,
  CADENCE_TABLE_PREVIEW_MAX_ROWS,
  CSV_UTF8_BOM,
  computeCadencePlan,
  computeInterpolationComparison,
  createDefaultOpticalFlowSettings,
  exportOpticalFlowCsv,
  exportOpticalFlowMarkdown,
  exportOpticalFlowPackJson,
  exportOpticalFlowSvg,
  MAX_PACK_JSON_BYTES,
  MAX_PACK_JSON_NODES,
  mapBaseInterpolationToStudioMode,
  mapStudioModeToBaseInterpolation,
  OPTICAL_FLOW_PACK_SCHEMA,
  OPTICAL_FLOW_PACK_VERSION,
  OPTICAL_FLOW_PRESETS,
  type OpticalFlowRetimeSettings,
  PACK_JSON_LIMITS,
  parseOpticalFlowPackJson,
  planRetimeFrames,
  STORAGE_JSON_LIMITS,
  sanitizeCsvCell,
  sanitizeMarkdownCell,
  stripLocalAbsolutePaths,
  validateAndParseStrictJson,
} from "../features/timeline/opticalFlowRetimeEngine";
import {
  MAX_OPTICAL_FLOW_HISTORY,
  makeOpticalFlowScopeKey,
  OPTICAL_FLOW_STORAGE_KEY,
  OPTICAL_FLOW_STORAGE_SCHEMA,
  OPTICAL_FLOW_STORAGE_VERSION,
  opticalFlowRetimeStore,
} from "../features/timeline/opticalFlowRetimeStore";
import { SpeedRampPanel } from "../features/timeline/SpeedRampPanel";
import { createDefaultSpeedRampConfig } from "../features/timeline/speedRampCurve";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  failSetItem = false;
  failReadbackMismatch = false;
  private readbackMismatchPending = false;
  failGetItem = false;
  getItemCalls = 0;

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    this.getItemCalls += 1;
    if (this.failGetItem) throw new Error("getItem failed");
    const val = this.map.get(key) ?? null;
    if (this.readbackMismatchPending && val !== null) {
      this.readbackMismatchPending = false;
      return `${val}__corrupt`;
    }
    return val;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.failSetItem) throw new Error("QuotaExceededError");
    this.map.set(key, value);
    if (this.failReadbackMismatch) {
      this.readbackMismatchPending = true;
    }
  }
  peek(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  seed(key: string, value: string): void {
    this.map.set(key, value);
  }
}

class MiniNode {
  nodeType = 1;
  nodeName = "#node";
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDoc | null = null;
  private listeners = new Map<string, Set<(ev: unknown) => void>>();

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx === -1) return this.appendChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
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
  attachEvent(): void {}
  detachEvent(): void {}
  dispatchEvent(ev: {
    type: string;
    bubbles?: boolean;
    target?: unknown;
    currentTarget?: unknown;
    [k: string]: unknown;
  }): boolean {
    if (!ev.target) ev.target = this;
    if (typeof ev.preventDefault !== "function") {
      ev.defaultPrevented = false;
      ev.preventDefault = () => {
        ev.defaultPrevented = true;
      };
    }
    if (typeof ev.stopPropagation !== "function") {
      ev.stopPropagation = () => {};
    }
    let cur: MiniNode | null = this;
    while (cur) {
      ev.currentTarget = cur;
      const set = cur.listeners.get(ev.type);
      if (set) {
        for (const fn of Array.from(set)) {
          fn(ev);
        }
      }
      if (!ev.bubbles) break;
      cur = cur.parentNode;
    }
    return true;
  }
  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(val: string) {
    this.childNodes = [];
    if (val && this.ownerDocument) {
      this.appendChild(this.ownerDocument.createTextNode(val));
    }
  }
}

class MiniText extends MiniNode {
  override nodeType = 3;
  override nodeName = "#text";
  data: string;
  constructor(text: string, doc: MiniDoc) {
    super();
    this.data = text;
    this.ownerDocument = doc;
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(val: string) {
    this.data = val;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(val: string) {
    this.data = String(val ?? "");
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  defaultValue = "";
  checked = false;
  defaultChecked = false;
  selected = false;
  defaultSelected = false;
  disabled = false;
  files: File[] | null = null;
  href = "";
  download = "";
  oninput: unknown = null;
  onchange: unknown = null;
  clickHook: (() => void) | null = null;

  get options(): MiniElement[] {
    return this.childNodes.filter(
      (n): n is MiniElement => n instanceof MiniElement && n.tagName === "OPTION",
    );
  }
  get selectedOptions(): MiniElement[] {
    return this.options.filter((opt) => opt.selected);
  }

  constructor(tag: string, doc: MiniDoc) {
    super();
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.ownerDocument = doc;
  }
  setAttribute(name: string, val: string): void {
    const str = String(val);
    this.attributes.set(name, str);
    if (name === "value") this.value = str;
    if (name === "disabled") this.disabled = true;
    if (name === "href") this.href = str;
    if (name === "download") this.download = str;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  get id(): string {
    return this.attributes.get("id") ?? "";
  }
  set id(v: string) {
    this.attributes.set("id", v);
  }
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(v: string) {
    this.attributes.set("class", v);
  }
  get type(): string {
    return this.attributes.get("type") ?? "";
  }
  set type(v: string) {
    this.attributes.set("type", v);
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }
  click(): void {
    if (this.clickHook) {
      this.clickHook();
      return;
    }
    this.dispatchEvent({ type: "click", bubbles: true, cancelable: true, target: this });
  }
  contains(other: MiniNode | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  matches(selector: string): boolean {
    if (selector.startsWith("[") && selector.endsWith("]")) {
      const inner = selector.slice(1, -1);
      const eq = inner.indexOf("=");
      if (eq === -1) return this.attributes.has(inner);
      const k = inner.slice(0, eq);
      const v = inner.slice(eq + 1).replace(/^"|"$/g, "");
      return this.attributes.get(k) === v;
    }
    return this.tagName === selector.toUpperCase();
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class MiniDoc extends MiniNode {
  override nodeType = 9;
  override nodeName = "#document";
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  hidden = false;
  visibilityState: "visible" | "hidden" = "visible";
  oninput: unknown = null;
  onchange: unknown = null;
  defaultView: Record<string, unknown> | null = null;
  createdAnchors: MiniElement[] = [];

  constructor() {
    super();
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string): MiniElement {
    const el = new MiniElement(tag, this);
    if (tag.toLowerCase() === "a") this.createdAnchors.push(el);
    return el;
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

interface FakeFileReaderInstance {
  onload: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  onabort: ((ev?: unknown) => void) | null;
  result: string | ArrayBuffer | null;
  readyState: number;
  aborted: boolean;
  readAsText: (file: File, encoding?: string) => void;
  abort: () => void;
  triggerLoad: (text: string) => void;
  triggerError: () => void;
  triggerExternalAbort: () => void;
}

class FakeShadowRoot {}
class FakeIFrameElement {}

function installDomEnv(storage: Storage | null) {
  const doc = new MiniDoc();
  const win = {
    localStorage: storage ?? undefined,
    document: doc,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    HTMLElement: MiniElement,
    HTMLIFrameElement: FakeIFrameElement,
    Element: MiniElement,
    Node: MiniNode,
    SVGElement: MiniElement,
    Text: MiniText,
    ShadowRoot: FakeShadowRoot,
    Event: class FakeEvent {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
  };
  doc.defaultView = win;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("HTMLElement", MiniElement);
  vi.stubGlobal("HTMLIFrameElement", FakeIFrameElement);
  vi.stubGlobal("Element", MiniElement);
  vi.stubGlobal("Node", MiniNode);
  vi.stubGlobal("SVGElement", MiniElement);
  vi.stubGlobal("Text", MiniText);
  vi.stubGlobal("ShadowRoot", FakeShadowRoot);
  vi.stubGlobal("localStorage", storage ?? undefined);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return { doc, win };
}

function setReactInputValue(input: MiniElement, next: string) {
  input.value = next;
  input.dispatchEvent({ type: "input", bubbles: true, target: input });
  input.dispatchEvent({ type: "change", bubbles: true, target: input });
}

function must<T>(val: T | null | undefined, label: string): T {
  if (val === null || val === undefined) {
    throw new Error(`Expected element/value: ${label}`);
  }
  return val;
}

function clickButton(el: MiniElement) {
  el.dispatchEvent({ type: "click", bubbles: true, cancelable: true, target: el });
}

async function mountPanel(
  doc: MiniDoc,
  props: Parameters<typeof OpticalFlowRetimePanel>[0],
  strict = true,
) {
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  let root: Root | null = null;
  await act(async () => {
    root = createRoot(container as unknown as HTMLElement);
    const node = createElement(OpticalFlowRetimePanel, props);
    root.render(strict ? createElement(StrictMode, null, node) : node);
  });
  return {
    container,
    rerender: async (nextProps: Parameters<typeof OpticalFlowRetimePanel>[0]) => {
      await act(async () => {
        const node = createElement(OpticalFlowRetimePanel, nextProps);
        root?.render(strict ? createElement(StrictMode, null, node) : node);
      });
    },
    unmount: async () => {
      await act(async () => {
        root?.unmount();
      });
    },
  };
}

describe("Issue #1292: オプティカルフロー補間・変換計画＆シャッター角ブラー・カット保護スタジオ", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    opticalFlowRetimeStore.resetStoreForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    opticalFlowRetimeStore.resetStoreForTests();
  });

  describe("シナリオ 1 & 2: Rust plan_retime_frames 契約整合・比較メトリクス・5プリセット", () => {
    it("既存 Rust テストの代表オラクル 5 件・保持判定・単調性・集計定義が完全一致する", () => {
      const slow2x = planRetimeFrames(10, 24, 24, 0.5);
      expect(slow2x.ok && slow2x.samples.length).toBe(20);

      const slow4x = planRetimeFrames(5, 24, 24, 0.25);
      expect(slow4x.ok && slow4x.samples.length).toBe(20);

      const c24to60 = planRetimeFrames(24, 24, 60, 1.0);
      expect(c24to60.ok).toBe(true);
      if (c24to60.ok) {
        expect(c24to60.samples).toHaveLength(60);
        expect(c24to60.samples[5]).toMatchObject({
          outputFrameIndex: 5,
          frameAIdx: 2,
          frameBIdx: 2,
          t: 0,
          isOriginalHold: true,
        });
        for (let i = 0; i < c24to60.samples.length; i += 1) {
          const s = c24to60.samples[i];
          expect(s.frameAIdx).toBeLessThanOrEqual(s.frameBIdx);
          expect(s.frameBIdx).toBeLessThan(24);
          expect(s.t).toBeGreaterThanOrEqual(0);
          expect(s.t).toBeLessThanOrEqual(1);
          if (i > 0) expect(s.frameAIdx).toBeGreaterThanOrEqual(c24to60.samples[i - 1].frameAIdx);
        }
      }

      const fast2x = planRetimeFrames(20, 24, 24, 2.0);
      expect(fast2x.ok && fast2x.samples.length).toBe(10);

      const single = planRetimeFrames(1, 24, 60, 1.0);
      expect(single.ok).toBe(true);
      if (single.ok) {
        expect(single.samples).toHaveLength(3);
        expect(
          single.samples.every(
            (s) => s.frameAIdx === 0 && s.frameBIdx === 0 && s.t === 0 && s.isOriginalHold,
          ),
        ).toBe(true);
      }

      // 出力尺 = outCount / outputFps (量子化出力フレーム格子)
      const singlePlan = computeCadencePlan({
        ...createDefaultOpticalFlowSettings(),
        inputFrameCount: 1,
        inputFps: 24,
        outputFps: 60,
        speedFactor: 1.0,
      });
      expect(singlePlan.ok).toBe(true);
      if (singlePlan.ok) {
        expect(singlePlan.outputDurationSec).toBeCloseTo(3 / 60, 12);
        expect(singlePlan.meanPhaseInterpolated).toBe(0);
        expect(singlePlan.originalHoldCount).toBe(3);
        expect(singlePlan.interpolatedCount).toBe(0);
      }
    });

    it("合法な大規模出力（≈250,250コマ）を間引き描画上限内で完遂し、上限超過と不正値は拒否する", () => {
      const large = computeCadencePlan({
        ...createDefaultOpticalFlowSettings(),
        inputFrameCount: 10_000,
        inputFps: 23.976,
        outputFps: 60,
        speedFactor: 0.1,
        sceneCutThreshold: 0.15,
      });
      expect(large.ok).toBe(true);
      if (large.ok) {
        expect(large.outCount).toBeGreaterThan(250_000);
        expect(large.outCount).toBeLessThanOrEqual(1_000_000);
        expect(large.originalHoldCount + large.interpolatedCount).toBe(large.outCount);
        expect(large.stripSegments.length).toBeLessThanOrEqual(CADENCE_STRIP_MAX_SEGMENTS);
        expect(large.previewRows.length).toBeLessThanOrEqual(CADENCE_TABLE_PREVIEW_MAX_ROWS);
        expect(large.warnings.some((w) => w.code === "extreme_speed")).toBe(true);
        expect(large.warnings.some((w) => w.code === "extreme_fps_ratio")).toBe(true);
        expect(large.warnings.some((w) => w.code === "cut_sensitive")).toBe(true);
      }

      // MAX_RETIME_OUTPUT_FRAMES 超過
      expect(planRetimeFrames(10_000, 23.976, 60, 0.01).ok).toBe(false);
      // 不正値拒否（planRetimeFrames & computeCadencePlan）
      expect(planRetimeFrames(0, 24, 60, 1).ok).toBe(false);
      expect(planRetimeFrames(10.5, 24, 60, 1).ok).toBe(false);
      expect(planRetimeFrames(10, Number.NaN, 60, 1).ok).toBe(false);
      expect(planRetimeFrames(10, 24, 0, 1).ok).toBe(false);
      expect(planRetimeFrames(10, 24, 60, -1).ok).toBe(false);
      expect(
        computeCadencePlan({
          ...createDefaultOpticalFlowSettings(),
          inputFps: 15 as unknown as 24,
        }).ok,
      ).toBe(false);
      expect(
        computeCadencePlan({
          ...createDefaultOpticalFlowSettings(),
          speedFactor: 9.0,
        }).ok,
      ).toBe(false);
    });

    it("4 方式の残像／コスト順序、シャッター角単調性、5 プリセット一意性、双方向同期が成立する", () => {
      const base = createDefaultOpticalFlowSettings();
      const mHold = computeInterpolationComparison({ ...base, mode: "nearest_hold" });
      const mBlend = computeInterpolationComparison({ ...base, mode: "frame_blend" });
      const mStd = computeInterpolationComparison({ ...base, mode: "optical_flow_standard" });
      const mEnh = computeInterpolationComparison({ ...base, mode: "optical_flow_enhanced" });

      expect(mBlend.ghostingIndex).toBeGreaterThan(mHold.ghostingIndex);
      expect(mBlend.ghostingIndex).toBeGreaterThan(mStd.ghostingIndex);
      expect(mStd.ghostingIndex).toBeGreaterThanOrEqual(mEnh.ghostingIndex);

      expect(mEnh.relativeComputeCost).toBeGreaterThan(mStd.relativeComputeCost);
      expect(mStd.relativeComputeCost).toBeGreaterThan(mBlend.relativeComputeCost);
      expect(mBlend.relativeComputeCost).toBeGreaterThan(mHold.relativeComputeCost);

      // シャッター角 0° < 180° < 360°
      const b0 = computeInterpolationComparison({ ...base, shutterAngleDeg: 0 }).blurStrength;
      const b180 = computeInterpolationComparison({ ...base, shutterAngleDeg: 180 }).blurStrength;
      const b360 = computeInterpolationComparison({ ...base, shutterAngleDeg: 360 }).blurStrength;
      expect(b0).toBe(0);
      expect(b0).toBeLessThan(b180);
      expect(b180).toBeLessThan(b360);

      // パラメータ変更反映（平滑化・ピラミッド・オクルージョン・カット保護）
      const mSmoothLo = computeInterpolationComparison({
        ...base,
        mode: "optical_flow_standard",
        smoothingIterations: 0,
      });
      const mSmoothHi = computeInterpolationComparison({
        ...base,
        mode: "optical_flow_standard",
        smoothingIterations: 5,
      });
      expect(mSmoothHi.relativeComputeCost).toBeGreaterThan(mSmoothLo.relativeComputeCost);
      const mCutStrict = computeInterpolationComparison({ ...base, sceneCutThreshold: 0.2 });
      const mCutLoose = computeInterpolationComparison({ ...base, sceneCutThreshold: 1.5 });
      expect(mCutStrict.cutFallbackTriggeredDemo).toBe(true);
      expect(mCutLoose.cutFallbackTriggeredDemo).toBe(false);

      // 5 プリセット一意性
      expect(OPTICAL_FLOW_PRESETS).toHaveLength(5);
      const serialized = new Set(OPTICAL_FLOW_PRESETS.map((p) => JSON.stringify(p.settings)));
      expect(serialized.size).toBe(5);

      // 双方向同期（optical_flow_enhanced 保持）
      expect(mapStudioModeToBaseInterpolation("nearest_hold")).toBe("nearest");
      expect(mapStudioModeToBaseInterpolation("frame_blend")).toBe("frame_blend");
      expect(mapStudioModeToBaseInterpolation("optical_flow_standard")).toBe("optical_flow");
      expect(mapStudioModeToBaseInterpolation("optical_flow_enhanced")).toBe("optical_flow");
      expect(mapBaseInterpolationToStudioMode("optical_flow", "optical_flow_enhanced")).toBe(
        "optical_flow_enhanced",
      );
      expect(mapBaseInterpolationToStudioMode("optical_flow", "nearest_hold")).toBe(
        "optical_flow_standard",
      );
    });
  });

  describe("シナリオ 5: JSON.parse 前逐次厳格スキャナ & CSV / Markdown / SVG 防御", () => {
    it("深さ16/17突入判定・ノード上限・重複復号キー・危険復号キー・孤立サロゲート・末尾カンマ・スキーマ値域を拒否する", () => {
      // 合法往復
      const preset = OPTICAL_FLOW_PRESETS[0].settings;
      const exported = exportOpticalFlowPackJson(preset);
      expect(exported.ok).toBe(true);
      if (exported.ok) {
        const reparsed = parseOpticalFlowPackJson(exported.content);
        expect(reparsed.ok).toBe(true);
        if (reparsed.ok) expect(reparsed.settings).toEqual(preset);
      }

      // 深さ 16 許可 / 17 拒否（未閉鎖ストリームでも突入時拒否）
      expect(
        validateAndParseStrictJson(`${"[".repeat(16)}${"]".repeat(16)}`, PACK_JSON_LIMITS).ok,
      ).toBe(true);
      expect(
        validateAndParseStrictJson(`${"[".repeat(17)}${"]".repeat(17)}`, PACK_JSON_LIMITS).ok,
      ).toBe(false);
      expect(validateAndParseStrictJson("[".repeat(17), PACK_JSON_LIMITS).ok).toBe(false);

      // 単一パック (1 MiB) vs 合算ストレージ (4 MiB) 上限分離
      const justOver1MiB = `{"a":"${"x".repeat(MAX_PACK_JSON_BYTES)}"}`;
      expect(validateAndParseStrictJson(justOver1MiB, PACK_JSON_LIMITS).ok).toBe(false);
      expect(validateAndParseStrictJson(justOver1MiB, STORAGE_JSON_LIMITS).ok).toBe(true);

      // ノード上限
      const overNodes = `[${Array(MAX_PACK_JSON_NODES + 1)
        .fill("0")
        .join(",")}]`;
      expect(validateAndParseStrictJson(overNodes, PACK_JSON_LIMITS).ok).toBe(false);

      // 構文・セキュリティ攻撃ペイロード
      expect(validateAndParseStrictJson('{"a":1,"\\u0061":2}', PACK_JSON_LIMITS).ok).toBe(false);
      expect(
        validateAndParseStrictJson('{"\\u005f\\u005fproto\\u005f\\u005f":{}}', PACK_JSON_LIMITS).ok,
      ).toBe(false);
      expect(validateAndParseStrictJson('{"constructor":{}}', PACK_JSON_LIMITS).ok).toBe(false);
      expect(validateAndParseStrictJson('{"a":1,}', PACK_JSON_LIMITS).ok).toBe(false);
      expect(validateAndParseStrictJson("[1,]", PACK_JSON_LIMITS).ok).toBe(false);
      expect(validateAndParseStrictJson('{"a":1}{"b":2}', PACK_JSON_LIMITS).ok).toBe(false);
      expect(validateAndParseStrictJson('{"a":"\\uD800"}', PACK_JSON_LIMITS).ok).toBe(false);
      expect(validateAndParseStrictJson('{"a":"\\uDC00"}', PACK_JSON_LIMITS).ok).toBe(false);
      expect(validateAndParseStrictJson(`{"a":"\uD800"}`, PACK_JSON_LIMITS).ok).toBe(false);
      expect(validateAndParseStrictJson('{"a":"\\u007f"}', PACK_JSON_LIMITS).ok).toBe(false);
      expect(validateAndParseStrictJson('{"n":1e999}', PACK_JSON_LIMITS).ok).toBe(false);
      expect(validateAndParseStrictJson("   ", PACK_JSON_LIMITS).ok).toBe(false);

      // スキーマ値域・__quarantined 拒否（正規化なし）
      const wrapPack = (settings: Record<string, unknown>) =>
        JSON.stringify({
          schema: OPTICAL_FLOW_PACK_SCHEMA,
          version: OPTICAL_FLOW_PACK_VERSION,
          settings,
        });
      expect(parseOpticalFlowPackJson(wrapPack({ ...preset, inputFps: 15 })).ok).toBe(false);
      expect(parseOpticalFlowPackJson(wrapPack({ ...preset, speedFactor: 99 })).ok).toBe(false);
      expect(parseOpticalFlowPackJson(wrapPack({ ...preset, inputFrameCount: 12.5 })).ok).toBe(
        false,
      );
      expect(parseOpticalFlowPackJson(wrapPack({ ...preset, mode: "unknown" })).ok).toBe(false);
      expect(parseOpticalFlowPackJson(wrapPack({ ...preset, __quarantined: true })).ok).toBe(false);
    });

    it("CSV 単一 BOM・空白/制御/タブ/CR 数式防御・パス除去＆URL保持、Markdown/SVG 無害化を守る", () => {
      // パス除去 vs 通常文・URL 保持
      expect(stripLocalAbsolutePaths("/Users/alice/shot.mp4 https://example.com/v1.0 1/2")).toBe(
        "[path] https://example.com/v1.0 1/2",
      );
      expect(
        stripLocalAbsolutePaths(
          "C:\\work\\clip.mov file:///tmp/x.mp4 file://localhost/Users/bob/a.mp4 v1.0",
        ),
      ).toBe("[path] [path] [path] v1.0");

      // CSV 数式防御（NBSP / 全角空白 / 改行 / 混入 BOM / \t / \r 非スキップ）
      for (const payload of [
        "=CMD|' /C calc'!A0",
        "  =SUM(A1)",
        "\u00A0=1+1",
        "\u3000+1",
        "\n@cmd",
        "\uFEFF=1+1",
        "\t=1+1",
        "\r=1+1",
      ]) {
        const cell = sanitizeCsvCell(payload);
        const unquoted = cell.startsWith('"') && cell.endsWith('"') ? cell.slice(1, -1) : cell;
        expect(unquoted.startsWith("'")).toBe(true);
      }

      const settings: OpticalFlowRetimeSettings = {
        ...createDefaultOpticalFlowSettings(),
        note: "ref https://example.com/doc v1.0 1/2 /Users/secret/a.mp4 \uFEFFjavascript:alert(1) <script>x</script>",
      };
      const plan = computeCadencePlan(settings);
      const metrics = computeInterpolationComparison(settings);

      const csv = exportOpticalFlowCsv(settings, plan, metrics);
      expect(csv.ok).toBe(true);
      if (csv.ok) {
        expect(csv.content.startsWith(CSV_UTF8_BOM)).toBe(true);
        expect(csv.content.slice(1).includes(CSV_UTF8_BOM)).toBe(false);
        expect(csv.content).not.toContain("/Users/secret");
        expect(csv.content).toContain("https://example.com/doc");
        expect(csv.content).toContain("v1.0");
      }

      // Markdown 無害化
      expect(sanitizeMarkdownCell(Number.NaN)).toBe("—");
      expect(sanitizeMarkdownCell("NaN")).toBe("—");
      expect(sanitizeMarkdownCell("java\tscript:alert(1)")).not.toContain("javascript:");
      expect(sanitizeMarkdownCell("java\nscript:alert(1)")).not.toContain("javascript:");
      const md = exportOpticalFlowMarkdown(settings, plan, metrics);
      expect(md.ok).toBe(true);
      if (md.ok) {
        expect(md.content).not.toContain("/Users/secret");
        expect(md.content).not.toContain("javascript:");
        expect(md.content).not.toContain("<script>");
        expect(md.content).toContain("&lt;script&gt;");
        expect(md.content).toContain("https://example.com/doc");
        expect(md.content).toContain("v1.0");
        expect(md.content).toContain("1/2");
        expect(md.content).not.toMatch(/\bNaN\b/);
      }

      // SVG 書き出し（HEX解決・XMLエスケープ・有限座標・NaNゼロ）
      const svg = exportOpticalFlowSvg(settings, plan, metrics, "light");
      expect(svg.ok).toBe(true);
      if (svg.ok) {
        expect(svg.content).not.toContain("var(");
        expect(svg.content).not.toContain("<script>");
        expect(svg.content).toContain("&lt;script&gt;");
        expect(svg.content).not.toMatch(/\bNaN\b|\bInfinity\b/);
        expect(svg.content).toContain('fill="#eef1f6"');
      }
    });
  });

  describe("シナリオ 4: 永続化・SSR保護・50段Undo/Redo・3点ロールバック・スコープ隔離", () => {
    it("SSR（storage不在）で例外なく既定値を返し、hydrated を固定せず後続マウントで読込できる", () => {
      vi.stubGlobal("window", undefined);
      vi.stubGlobal("localStorage", undefined);
      const snap = opticalFlowRetimeStore.getSnapshot("projA", "clip1");
      expect(snap.settings).toEqual(createDefaultOpticalFlowSettings());
      expect(snap.globalCorrupted).toBe(false);

      // 後からストレージが登場しても確実に hydrate される
      storage.seed(
        OPTICAL_FLOW_STORAGE_KEY,
        JSON.stringify({
          schema: OPTICAL_FLOW_STORAGE_SCHEMA,
          version: OPTICAL_FLOW_STORAGE_VERSION,
          scopes: {
            [makeOpticalFlowScopeKey("projA", "clip1")]: {
              settings: OPTICAL_FLOW_PRESETS[1].settings,
            },
          },
        }),
      );
      installDomEnv(storage);
      const hydrated = opticalFlowRetimeStore.getSnapshot("projA", "clip1");
      expect(hydrated.settings.speedFactor).toBe(0.25);
    });

    it("projectId×clipId 完全分離・50段Undo/Redo・同値非積載・3点ロールバック・破損生データ保護・スコープ隔離", () => {
      installDomEnv(storage);
      expect(makeOpticalFlowScopeKey("p:1", "c1")).not.toBe(makeOpticalFlowScopeKey("p", "1:c1"));

      // 作品・クリップ分離
      opticalFlowRetimeStore.updateSettings("projA", "clip1", {
        ...createDefaultOpticalFlowSettings(),
        shutterAngleDeg: 90,
      });
      opticalFlowRetimeStore.updateSettings("projB", "clip1", {
        ...createDefaultOpticalFlowSettings(),
        shutterAngleDeg: 270,
      });
      expect(opticalFlowRetimeStore.getSnapshot("projA", "clip1").settings.shutterAngleDeg).toBe(
        90,
      );
      expect(opticalFlowRetimeStore.getSnapshot("projB", "clip1").settings.shutterAngleDeg).toBe(
        270,
      );

      // 同値操作は履歴へ積まない
      const beforeNoop = opticalFlowRetimeStore.getSnapshot("projA", "clip1").historyDepth;
      const noopRes = opticalFlowRetimeStore.updateSettings("projA", "clip1", {
        ...createDefaultOpticalFlowSettings(),
        shutterAngleDeg: 90,
      });
      expect(noopRes.changed).toBe(false);
      expect(opticalFlowRetimeStore.getSnapshot("projA", "clip1").historyDepth).toBe(beforeNoop);

      // 50 段上限切り詰め
      for (let i = 1; i <= 60; i += 1) {
        opticalFlowRetimeStore.updateSettings("projA", "clipHist", {
          ...createDefaultOpticalFlowSettings(),
          shutterAngleDeg: i * 5,
        });
      }
      expect(opticalFlowRetimeStore.getSnapshot("projA", "clipHist").historyDepth).toBe(
        MAX_OPTICAL_FLOW_HISTORY,
      );

      // 3 点ロールバック（setItem 例外 + 読戻し不一致 + prevReadOk=false 生データ非上書き）
      const beforeRollback = opticalFlowRetimeStore.getSnapshot("projA", "clip1").settings
        .shutterAngleDeg;
      const beforeRawJson = storage.peek(OPTICAL_FLOW_STORAGE_KEY);
      storage.failSetItem = true;
      const failRes = opticalFlowRetimeStore.updateSettings("projA", "clip1", {
        ...createDefaultOpticalFlowSettings(),
        shutterAngleDeg: 360,
      });
      expect(failRes.ok).toBe(false);
      expect(failRes.rolledBack).toBe(true);
      expect(opticalFlowRetimeStore.getSnapshot("projA", "clip1").settings.shutterAngleDeg).toBe(
        beforeRollback,
      );
      expect(storage.peek(OPTICAL_FLOW_STORAGE_KEY)).toBe(beforeRawJson);
      storage.failSetItem = false;

      storage.failReadbackMismatch = true;
      const mismatchRes = opticalFlowRetimeStore.updateSettings("projA", "clip1", {
        ...createDefaultOpticalFlowSettings(),
        shutterAngleDeg: 350,
      });
      expect(mismatchRes.ok).toBe(false);
      expect(mismatchRes.rolledBack).toBe(true);
      expect(opticalFlowRetimeStore.getSnapshot("projA", "clip1").settings.shutterAngleDeg).toBe(
        beforeRollback,
      );
      expect(storage.peek(OPTICAL_FLOW_STORAGE_KEY)).toBe(beforeRawJson);
      expect(storage.peek(OPTICAL_FLOW_STORAGE_KEY)).not.toContain("__corrupt");
      storage.failReadbackMismatch = false;
      // Clear any pending flag left by rollback's own setItem
      storage.getItem(OPTICAL_FLOW_STORAGE_KEY);

      // prevReadOk=false（直前 getItem 例外）でも既存生データを上書きしない
      storage.failGetItem = true;
      storage.failSetItem = true;
      const unreadableRes = opticalFlowRetimeStore.updateSettings("projA", "clip1", {
        ...createDefaultOpticalFlowSettings(),
        shutterAngleDeg: 340,
      });
      expect(unreadableRes.ok).toBe(false);
      expect(storage.peek(OPTICAL_FLOW_STORAGE_KEY)).toBe(beforeRawJson);
      storage.failGetItem = false;
      storage.failSetItem = false;

      // コールドスタート（getSnapshot 未呼出）での updateSettings 先頭ハイドレート
      opticalFlowRetimeStore.resetStoreForTests();
      const coldRes = opticalFlowRetimeStore.updateSettings("projCold", "clipCold", {
        ...createDefaultOpticalFlowSettings(),
        shutterAngleDeg: 45,
      });
      expect(coldRes.message).toBe("設定を更新しました。");
      expect(coldRes.ok).toBe(true);
      expect(opticalFlowRetimeStore.getSnapshot("projA", "clip1").settings.shutterAngleDeg).toBe(
        beforeRollback,
      );
      expect(opticalFlowRetimeStore.getSnapshot("projB", "clip1").settings.shutterAngleDeg).toBe(
        270,
      );

      // スコープ単位隔離（無汚染 __quarantined 保持＋他スコープ保存＋隔離解除再保存）
      opticalFlowRetimeStore.resetStoreForTests();
      const badScope = makeOpticalFlowScopeKey("projA", "badClip");
      const goodScope = makeOpticalFlowScopeKey("projA", "goodClip");
      storage.seed(
        OPTICAL_FLOW_STORAGE_KEY,
        JSON.stringify({
          schema: OPTICAL_FLOW_STORAGE_SCHEMA,
          version: OPTICAL_FLOW_STORAGE_VERSION,
          scopes: {
            [badScope]: { settings: { mode: "broken_mode" } },
            [goodScope]: { settings: OPTICAL_FLOW_PRESETS[2].settings },
          },
        }),
      );
      expect(opticalFlowRetimeStore.getSnapshot("projA", "badClip").quarantined).toBe(true);
      expect(opticalFlowRetimeStore.getSnapshot("projA", "goodClip").quarantined).toBe(false);
      expect(opticalFlowRetimeStore.getSnapshot("projA", "goodClip").settings.shutterAngleDeg).toBe(
        90,
      );

      // 健全スコープ保存時に隔離マーカーを消さない
      opticalFlowRetimeStore.updateSettings("projA", "goodClip", {
        ...OPTICAL_FLOW_PRESETS[2].settings,
        shutterAngleDeg: 120,
      });
      const persistedAfterGood = JSON.parse(
        must(storage.peek(OPTICAL_FLOW_STORAGE_KEY), "storage"),
      ) as {
        scopes: Record<string, Record<string, unknown>>;
      };
      expect(persistedAfterGood.scopes[badScope]?.__quarantined).toBe(true);

      // 隔離解除
      expect(opticalFlowRetimeStore.clearScopeQuarantine("projA", "badClip").ok).toBe(true);
      expect(opticalFlowRetimeStore.getSnapshot("projA", "badClip").quarantined).toBe(false);

      // トップレベル破損生データの非上書き保護
      opticalFlowRetimeStore.resetStoreForTests();
      storage.seed(OPTICAL_FLOW_STORAGE_KEY, "{broken-top-level");
      expect(opticalFlowRetimeStore.getSnapshot("projA", "clip1").globalCorrupted).toBe(true);
      const blocked = opticalFlowRetimeStore.updateSettings("projA", "clip1", {
        ...createDefaultOpticalFlowSettings(),
        shutterAngleDeg: 100,
      });
      expect(blocked.ok).toBe(false);
      expect(storage.peek(OPTICAL_FLOW_STORAGE_KEY)).toBe("{broken-top-level");
    });
  });

  describe("シナリオ 3 / 5 / 6: 実 DOM（MiniDoc + createRoot + StrictMode）統合検証", () => {
    it("SpeedRampPanel は既定折りたたみ・二重マウント ID 一意・テーマ変数準拠・keydown 監視禁止を守る", () => {
      const html = renderToStaticMarkup(
        createElement(SpeedRampPanel, {
          projectId: "proj-ssr",
          clipId: "clip-ssr",
          sourceDurationMs: 5000,
          playheadOffsetMs: 0,
          config: createDefaultSpeedRampConfig(),
          onChange: () => {},
        }),
      );
      expect(html).toContain('data-testid="optical-flow-retime-toggle"');
      expect(html).toContain('aria-expanded="false"');
      expect(html).not.toContain('data-testid="optical-flow-retime-body"');

      // 静的テーマ・規約検査
      const panelSrc = readFileSync(
        resolve(process.cwd(), "src/features/timeline/OpticalFlowRetimePanel.tsx"),
        "utf8",
      );
      const themeCss = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
      expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(panelSrc).not.toContain("rgba(");
      expect(panelSrc).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
      expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
      expect(panelSrc).not.toContain("truncate");
      expect(panelSrc).not.toContain("maxLength=");
      expect(panelSrc).not.toContain('addEventListener("keydown"');

      const varMatches = panelSrc.matchAll(/var\((--[a-zA-Z0-9-]+)\)/g);
      for (const m of varMatches) {
        expect(themeCss).toContain(`${m[1]}:`);
      }
    });

    it("破損連続2回読取＋StrictMode＋不正数値入力でも単一 role=alert を維持し、通常 Escape で全体ショートカットを遮断しない", async () => {
      storage.seed(OPTICAL_FLOW_STORAGE_KEY, "{broken-json-1");
      const { doc } = installDomEnv(storage);
      const first = await mountPanel(doc, {
        projectId: "projA",
        clipId: "clipA",
        baseInterpolation: "optical_flow",
        defaultOpen: true,
      });
      // 連続2回目読取
      expect(opticalFlowRetimeStore.getSnapshot("projA", "clipA").globalCorrupted).toBe(true);
      expect(opticalFlowRetimeStore.getSnapshot("projA", "clipA").globalCorrupted).toBe(true);

      // 単一 role="alert"
      expect(first.container.querySelectorAll('[role="alert"]')).toHaveLength(1);

      // 不正数値入力しても確定値維持 & aria-invalid="true" & 単一 role="alert" 維持
      const shutterInput = must(
        first.container.querySelector('[data-testid="optical-flow-shutter-angle"]'),
        "shutter input",
      );
      await act(async () => {
        shutterInput.focus();
        shutterInput.dispatchEvent({ type: "focusin", bubbles: true, target: shutterInput });
        setReactInputValue(shutterInput, "999");
        shutterInput.dispatchEvent({ type: "focusout", bubbles: true, target: shutterInput });
      });
      expect(shutterInput.getAttribute("aria-invalid")).toBe("true");
      expect(first.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
      expect(opticalFlowRetimeStore.getSnapshot("projA", "clipA").settings.shutterAngleDeg).toBe(
        180,
      );

      // 通常展開中はグローバルモーダル Escape スタック未登録（Ctrl+S/Cmd+Z/Alt+1/Space 非遮断）
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // 修飾キー付き Enter/Space・repeat・IME は defaultPrevented=true でボタン誤発動抑止、
      // 一方 Ctrl+S / Alt+1 / Cmd+S は defaultPrevented=false で全体ショートカットを遮断しない
      const toggle = must(
        first.container.querySelector('[data-testid="optical-flow-retime-toggle"]'),
        "toggle",
      );
      await act(async () => {
        const ctrlEnter = {
          type: "keydown",
          key: "Enter",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
          defaultPrevented: false,
          target: toggle,
        };
        const altSpace = {
          type: "keydown",
          key: " ",
          altKey: true,
          bubbles: true,
          cancelable: true,
          defaultPrevented: false,
          target: toggle,
        };
        const imeEnter = {
          type: "keydown",
          key: "Enter",
          isComposing: true,
          bubbles: true,
          cancelable: true,
          defaultPrevented: false,
          target: toggle,
        };
        const ctrlS = {
          type: "keydown",
          key: "s",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
          defaultPrevented: false,
          target: toggle,
        };
        const alt1 = {
          type: "keydown",
          key: "1",
          altKey: true,
          bubbles: true,
          cancelable: true,
          defaultPrevented: false,
          target: toggle,
        };
        toggle.dispatchEvent(ctrlEnter);
        toggle.dispatchEvent(altSpace);
        toggle.dispatchEvent(imeEnter);
        toggle.dispatchEvent(ctrlS);
        toggle.dispatchEvent(alt1);
        expect(ctrlEnter.defaultPrevented).toBe(true);
        expect(altSpace.defaultPrevented).toBe(true);
        expect(imeEnter.defaultPrevented).toBe(true);
        expect(ctrlS.defaultPrevented).toBe(false);
        expect(alt1.defaultPrevented).toBe(false);
      });
      expect(toggle.getAttribute("aria-expanded")).toBe("true");

      // <select> 上での Escape はスタジオを誤閉鎖しない
      const fpsSelect = must(
        first.container.querySelector('[data-testid="optical-flow-input-fps"]'),
        "input fps select",
      );
      await act(async () => {
        fpsSelect.dispatchEvent({
          type: "keydown",
          key: "Escape",
          bubbles: true,
          cancelable: true,
          target: fpsSelect,
        });
      });
      expect(toggle.getAttribute("aria-expanded")).toBe("true");

      // 二重マウント ID 一意性（first と second の両方を同時に展開状態で比較）
      const second = await mountPanel(doc, {
        projectId: "projB",
        clipId: "clipB",
        baseInterpolation: "nearest",
        defaultOpen: true,
      });
      const ids = doc
        .querySelectorAll("[id]")
        .map((el) => el.id)
        .filter(Boolean);
      expect(ids.length).toBeGreaterThanOrEqual(14);
      expect(new Set(ids).size).toBe(ids.length);

      // パネルローカル Escape で折りたたみ閉鎖
      const studio = must(
        first.container.querySelector('[data-testid="optical-flow-retime-studio"]'),
        "studio",
      );
      await act(async () => {
        studio.dispatchEvent({
          type: "keydown",
          key: "Escape",
          bubbles: true,
          cancelable: true,
          target: studio,
        });
      });
      expect(toggle.getAttribute("aria-expanded")).toBe("false");

      await first.unmount();
      await second.unmount();
    });

    it("rAF 再生は dt [0,100] クランプ・document.hidden 抑止・visibilitychange 停止・unmount 解除を守る", async () => {
      const { doc } = installDomEnv(storage);
      let nextRafId = 1;
      const rafCallbacks = new Map<number, (ts: number) => void>();
      const cancelRaf = vi.fn((id: number) => {
        rafCallbacks.delete(id);
      });
      vi.stubGlobal("requestAnimationFrame", (cb: (ts: number) => void) => {
        const id = nextRafId++;
        rafCallbacks.set(id, cb);
        return id;
      });
      vi.stubGlobal("cancelAnimationFrame", cancelRaf);

      const mounted = await mountPanel(doc, {
        projectId: "projRaf",
        clipId: "clipRaf",
        baseInterpolation: "optical_flow",
        defaultOpen: true,
      });
      const playBtn = must(
        mounted.container.querySelector('[data-testid="optical-flow-play-toggle"]'),
        "play button",
      );
      await act(async () => {
        clickButton(playBtn);
      });
      expect(playBtn.getAttribute("aria-pressed")).toBe("true");

      const runNextFrame = async (ts: number) => {
        const entry = rafCallbacks.entries().next().value as
          | [number, (t: number) => void]
          | undefined;
        if (!entry) return;
        rafCallbacks.delete(entry[0]);
        await act(async () => {
          entry[1](ts);
        });
      };

      // 初回タイムスタンプ & 巨大ジャンプ (10,000ms) でも dt=100ms クランプ (60fps -> +6 コマ)
      await runNextFrame(1000);
      await runNextFrame(11_000);
      const afterJumpText = must(
        mounted.container.querySelector('[data-testid="optical-flow-playhead-frame"]'),
        "playhead text",
      ).textContent;
      expect(afterJumpText).toContain("#6 /");

      // document.hidden 中は進行抑止
      doc.hidden = true;
      await runNextFrame(11_100);
      expect(
        must(
          mounted.container.querySelector('[data-testid="optical-flow-playhead-frame"]'),
          "playhead",
        ).textContent,
      ).toContain("#6 /");

      // visibilitychange 非表示で自動停止
      await act(async () => {
        doc.dispatchEvent({ type: "visibilitychange", bubbles: false });
      });
      expect(playBtn.getAttribute("aria-pressed")).toBe("false");

      // 再生中アンマウントで cancelAnimationFrame が呼ばれる
      doc.hidden = false;
      await act(async () => {
        clickButton(playBtn);
      });
      expect(playBtn.getAttribute("aria-pressed")).toBe("true");
      const cancelsBeforeUnmount = cancelRaf.mock.calls.length;
      await mounted.unmount();
      expect(cancelRaf.mock.calls.length).toBeGreaterThan(cancelsBeforeUnmount);
    });

    it("FileReader 全境界・競合・切替・外部/自己 onabort・確認モーダル Cancel/WeakSet 連打防止・blob URL try/finally 回収", async () => {
      const { doc } = installDomEnv(storage);
      const readers: FakeFileReaderInstance[] = [];
      class FakeFileReader {
        onload: ((ev?: unknown) => void) | null = null;
        onerror: ((ev?: unknown) => void) | null = null;
        onabort: ((ev?: unknown) => void) | null = null;
        result: string | ArrayBuffer | null = null;
        readyState = 0;
        aborted = false;
        constructor() {
          readers.push(this);
        }
        readAsText(_file: File) {
          this.readyState = 1;
        }
        abort() {
          this.aborted = true;
          this.readyState = 2;
          this.onabort?.({});
        }
        triggerLoad(text: string) {
          this.result = text;
          this.readyState = 2;
          this.onload?.({});
        }
        triggerError() {
          this.readyState = 2;
          this.onerror?.({});
        }
        triggerExternalAbort() {
          this.aborted = true;
          this.readyState = 2;
          this.onabort?.({});
        }
      }
      vi.stubGlobal("FileReader", FakeFileReader);

      const createdUrls: string[] = [];
      const revokedUrls: string[] = [];
      let failCreateObjectUrl = false;
      vi.stubGlobal("URL", {
        createObjectURL: vi.fn(() => {
          if (failCreateObjectUrl) throw new Error("blob fail");
          const url = `blob:mock-${createdUrls.length + 1}`;
          createdUrls.push(url);
          return url;
        }),
        revokeObjectURL: vi.fn((url: string) => {
          revokedUrls.push(url);
        }),
      });

      const mounted = await mountPanel(doc, {
        projectId: "projIo",
        clipId: "clipIo",
        baseInterpolation: "optical_flow",
        defaultOpen: true,
      });

      const fileInput = must(
        mounted.container.querySelector('[data-testid="optical-flow-file-input"]'),
        "file input",
      );
      const validJson = must(
        exportOpticalFlowPackJson(OPTICAL_FLOW_PRESETS[1].settings),
        "valid export",
      );
      expect(validJson.ok).toBe(true);
      const validText = validJson.ok ? validJson.content : "";

      // 1) 1,048,577 B 事前拒否（FileReader を生成しない）
      const tooBig = new File(["x"], "big.json", { type: "application/json" });
      Object.defineProperty(tooBig, "size", { value: MAX_PACK_JSON_BYTES + 1 });
      await act(async () => {
        fileInput.files = [tooBig];
        fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
      });
      expect(readers).toHaveLength(0);
      expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain("1 MiB");

      // 1b) ちょうど 1,048,576 B は事前拒否せず FileReader を起動する
      const exactMax = new File(["x"], "exact.json", { type: "application/json" });
      Object.defineProperty(exactMax, "size", { value: MAX_PACK_JSON_BYTES });
      await act(async () => {
        fileInput.files = [exactMax];
        fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
      });
      const rExact = readers[readers.length - 1];
      expect(rExact).toBeDefined();
      await act(async () => {
        rExact.abort();
      });
      readers.length = 0;

      // 2) 空ファイル拒否
      const emptyFile = new File([], "empty.json", { type: "application/json" });
      await act(async () => {
        fileInput.files = [emptyFile];
        fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
      });
      expect(readers).toHaveLength(0);
      expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain("空");

      // 3) 競合読込：1件目を abort、遅着 onload 無視、2件目の確認モーダル表示＆LIFO Escape
      const f1 = new File([validText], "first.json", { type: "application/json" });
      const f2 = new File([validText], "second.json", { type: "application/json" });
      await act(async () => {
        fileInput.files = [f1];
        fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
      });
      expect(readers).toHaveLength(1);
      await act(async () => {
        fileInput.files = [f2];
        fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
      });
      expect(readers).toHaveLength(2);
      expect(readers[0].aborted).toBe(true);
      await act(async () => {
        readers[0].triggerLoad(validText); // stale load ignored
      });
      expect(
        mounted.container.querySelector('[data-testid="optical-flow-import-modal"]'),
      ).toBeNull();

      await act(async () => {
        readers[1].triggerLoad(validText);
      });
      expect(
        mounted.container.querySelector('[data-testid="optical-flow-import-modal"]'),
      ).not.toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(true);

      // LIFO Escape でキャンセル（設定・履歴不変）
      await act(async () => {
        invokeTopModalEscapeHandler();
      });
      expect(
        mounted.container.querySelector('[data-testid="optical-flow-import-modal"]'),
      ).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);
      expect(opticalFlowRetimeStore.getSnapshot("projIo", "clipIo").historyDepth).toBe(0);

      // 4) 外部 onabort はエラー通知
      await act(async () => {
        fileInput.files = [f1];
        fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
      });
      await act(async () => {
        readers[2].triggerExternalAbort();
      });
      expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain("外部");

      // 5) 確認モーダル連打（WeakSet で 1 回のみ適用）
      await act(async () => {
        fileInput.files = [f2];
        fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
      });
      await act(async () => {
        readers[3].triggerLoad(validText);
      });
      const confirmBtn = must(
        mounted.container.querySelector('[data-testid="optical-flow-import-confirm"]'),
        "confirm btn",
      );
      await act(async () => {
        clickButton(confirmBtn);
        clickButton(confirmBtn);
      });
      expect(opticalFlowRetimeStore.getSnapshot("projIo", "clipIo").historyDepth).toBe(1);
      expect(opticalFlowRetimeStore.getSnapshot("projIo", "clipIo").settings.speedFactor).toBe(
        0.25,
      );

      // 6) クリップ切替で確認モーダル自動閉鎖
      await act(async () => {
        fileInput.files = [f2];
        fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
      });
      await act(async () => {
        readers[4].triggerLoad(validText);
      });
      expect(
        mounted.container.querySelector('[data-testid="optical-flow-import-modal"]'),
      ).not.toBeNull();
      await mounted.rerender({
        projectId: "projIo",
        clipId: "clipOther",
        baseInterpolation: "optical_flow",
        defaultOpen: true,
      });
      expect(
        mounted.container.querySelector('[data-testid="optical-flow-import-modal"]'),
      ).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // 6b) 同一 clipId で projectId のみ切替時もモーダル閉鎖 & reader abort
      await act(async () => {
        fileInput.files = [f2];
        fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
      });
      const rProjSwitch = readers[5];
      await mounted.rerender({
        projectId: "projOther",
        clipId: "clipOther",
        baseInterpolation: "optical_flow",
        defaultOpen: true,
      });
      expect(rProjSwitch.aborted).toBe(true);

      // 6c) 確認モーダル表示中にパネルを閉じると Escape ハンドラ残留ゼロ
      await act(async () => {
        fileInput.files = [f2];
        fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
      });
      await act(async () => {
        readers[6].triggerLoad(validText);
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);
      const toggleBtn = must(
        mounted.container.querySelector('[data-testid="optical-flow-retime-toggle"]'),
        "toggle btn",
      );
      await act(async () => {
        clickButton(toggleBtn);
      });
      expect(hasActiveModalEscapeHandler()).toBe(false);
      await act(async () => {
        clickButton(toggleBtn);
      });
      expect(
        mounted.container.querySelector('[data-testid="optical-flow-import-modal"]'),
      ).toBeNull();

      // 6d) disabled 遷移で読込中 FileReader を abort（再展開後の file input を再取得）
      const fileInputReopened = must(
        mounted.container.querySelector('[data-testid="optical-flow-file-input"]'),
        "reopened file input",
      );
      await act(async () => {
        fileInputReopened.files = [f2];
        fileInputReopened.dispatchEvent({
          type: "change",
          bubbles: true,
          target: fileInputReopened,
        });
      });
      const rDisabled = must(readers[readers.length - 1], "disabled reader");
      await mounted.rerender({
        projectId: "projOther",
        clipId: "clipOther",
        baseInterpolation: "optical_flow",
        disabled: true,
        defaultOpen: true,
      });
      expect(rDisabled.aborted).toBe(true);
      await mounted.rerender({
        projectId: "projOther",
        clipId: "clipOther",
        baseInterpolation: "optical_flow",
        disabled: false,
        defaultOpen: true,
      });

      // 7) blob: 書き出し例外（createObjectURL 失敗 & anchor.click() 失敗）→ 成功通知抑止＆即時回収
      failCreateObjectUrl = true;
      const exportBtn = must(
        mounted.container.querySelector('[data-testid="optical-flow-export-csv"]'),
        "export csv btn",
      );
      await act(async () => {
        clickButton(exportBtn);
      });
      expect(mounted.container.querySelector('[data-testid="optical-flow-status"]')).toBeNull();
      expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain("失敗");

      failCreateObjectUrl = false;
      const origCreate = doc.createElement.bind(doc);
      vi.spyOn(doc, "createElement").mockImplementation((tag: string) => {
        const el = origCreate(tag);
        if (tag.toLowerCase() === "a") {
          el.clickHook = () => {
            throw new Error("anchor click failed");
          };
        }
        return el;
      });
      await act(async () => {
        clickButton(exportBtn);
      });
      expect(revokedUrls).toContain(createdUrls[0]);
      expect(mounted.container.querySelector('[data-testid="optical-flow-status"]')).toBeNull();

      // 8) 通常成功後アンマウントで pending blob URL を回収
      vi.spyOn(doc, "createElement").mockImplementation((tag: string) => {
        const el = origCreate(tag);
        if (tag.toLowerCase() === "a") el.clickHook = () => {};
        return el;
      });
      await act(async () => {
        clickButton(exportBtn);
      });
      expect(createdUrls.length).toBe(2);
      await mounted.unmount();
      expect(revokedUrls).toContain(createdUrls[1]);
      expect(hasActiveModalEscapeHandler()).toBe(false);
    });
  });
});
