import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import {
  FAIRLIGHT_WORKSPACE_VIEWS,
  FairlightRackPanel,
} from "../features/audio/FairlightRackPanel";
import { MIXER_SUB_BUS_IDS } from "../features/audio/fairlightMixerModel";
import { SpectralRestorationPanel } from "../features/audio/SpectralRestorationPanel";
import {
  buildBeforeSpectrogram,
  computeSpectralRestoration,
  createDefaultSpectralParams,
  estimateNoiseProfile,
  exportSpectralReportCsv,
  exportSpectralReportMarkdown,
  exportSpectralReportSvg,
  getHumHarmonicFrequencies,
  SPECTRAL_PRESETS,
  SPECTRAL_SIMULATION_LABEL,
  sanitizeCsvCell,
  sanitizeMarkdownText,
  spectrogramDbToHex,
  stripLocalAbsolutePaths,
  synthesizeSpectralPreviewPcm,
  validateSpectralParams,
} from "../features/audio/spectralRestorationEngine";
import {
  exportSpectralPackJson,
  getSpectralProjectSnapshot,
  importSpectralPackJson,
  MAX_SPECTRAL_HISTORY,
  MAX_SPECTRAL_JSON_DEPTH,
  MAX_SPECTRAL_PACK_BYTES,
  MAX_SPECTRAL_PACK_NODES,
  MAX_SPECTRAL_STORAGE_BYTES,
  MAX_SPECTRAL_STORAGE_NODES,
  resetSpectralRestorationStoreForTesting,
  SPECTRAL_PACK_FORMAT,
  SPECTRAL_PACK_VERSION,
  SPECTRAL_STORAGE_KEY,
  spectralRestorationActions,
  validateSpectralRawJson,
} from "../features/audio/spectralRestorationStore";

// ============================================================================
// Memory Storage + Zero-dependency Minimal DOM Harness (React 19 + StrictMode)
// ============================================================================

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  failSetItem = false;
  failGetItem = false;
  failReadBackMismatch = false;
  private wroteSinceRead = false;
  failRollback = false;
  removedKeys: string[] = [];

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.failGetItem) {
      throw new Error("SecurityError: storage denied");
    }
    const v = this.map.get(key) ?? null;
    const shouldCorrupt = this.failReadBackMismatch && this.wroteSinceRead && v !== null;
    this.wroteSinceRead = false;
    if (shouldCorrupt) {
      return `${v}_CORRUPT`;
    }
    return v;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.removedKeys.push(key);
    if (this.failRollback) throw new Error("rollback remove failed");
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.failSetItem) throw new Error("QuotaExceededError");
    if (this.failRollback && this.failReadBackMismatch) {
      this.map.set(key, value);
      this.wroteSinceRead = true;
      this.failSetItem = true;
      return;
    }
    this.map.set(key, value);
    this.wroteSinceRead = true;
  }
  rawGet(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  rawSet(key: string, value: string): void {
    this.map.set(key, value);
  }
}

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
  remove(): void {
    this.parentNode?.removeChild(this);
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
  dispatchEvent(ev: { type: string; target?: unknown; currentTarget?: unknown }): boolean {
    const set = this.listeners.get(ev.type);
    if (set) {
      for (const fn of Array.from(set)) {
        fn(ev);
      }
    }
    return true;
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
  width = 680;
  height = 184;
  files: File[] | null = null;
  canvasCalls: string[] = [];
  onAnchorClick?: () => void;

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
    if (name === "width") this.width = Number(str) || this.width;
    if (name === "height") this.height = Number(str) || this.height;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
  }
  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  closest(sel: string): MiniElement | null {
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur instanceof MiniElement && cur.matches(sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  matches(sel: string): boolean {
    const eq = sel.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
    if (eq) return this.getAttribute(eq[1]) === eq[2];
    const has = sel.match(/^\[([a-zA-Z0-9_-]+)\]$/);
    if (has) return this.hasAttribute(has[1]);
    return this.tagName === sel.toUpperCase();
  }
  querySelectorAll(sel: string): MiniElement[] {
    const out: MiniElement[] = [];
    const visit = (node: MiniNode) => {
      for (const ch of node.childNodes) {
        if (ch instanceof MiniElement) {
          if (ch.matches(sel)) out.push(ch);
          visit(ch);
        }
      }
    };
    visit(this);
    return out;
  }
  querySelector(sel: string): MiniElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  getContext(type: string) {
    if (type !== "2d") return null;
    const calls = this.canvasCalls;
    return {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "left",
      fillRect(x: number, y: number, w: number, h: number) {
        calls.push(
          `fr:${Math.round(x)},${Math.round(y)},${Math.round(w)},${Math.round(h)},${this.fillStyle}`,
        );
      },
      strokeRect(x: number, y: number, w: number, h: number) {
        calls.push(
          `sr:${Math.round(x)},${Math.round(y)},${Math.round(w)},${Math.round(h)},${this.strokeStyle}`,
        );
      },
      fillText(t: string, x: number, y: number) {
        calls.push(`ft:${t}@${Math.round(x)},${Math.round(y)}`);
      },
      beginPath() {
        calls.push("bp");
      },
      moveTo(x: number, y: number) {
        calls.push(`mt:${Math.round(x)},${Math.round(y)}`);
      },
      lineTo(x: number, y: number) {
        calls.push(`lt:${Math.round(x)},${Math.round(y)}`);
      },
      stroke() {
        calls.push(`st:${this.strokeStyle}`);
      },
    };
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    const ev = { type: "blur", target: this, currentTarget: this };
    this.dispatchEvent(ev);
    const propsKey = Object.keys(this).find((k) => k.startsWith("__reactProps$"));
    const props = propsKey
      ? (this as unknown as Record<string, Record<string, unknown>>)[propsKey]
      : null;
    if (typeof props?.onBlur === "function") {
      (props.onBlur as (e: unknown) => void)(ev);
    }
  }
  click(): void {
    if (this.disabled) return;
    if (this.tagName === "A") {
      this.ownerDocument?.createdAnchors.push(this);
      this.onAnchorClick?.();
      this.ownerDocument?.onAnyAnchorClick?.(this);
      return;
    }
    const ev = {
      type: "click",
      target: this,
      currentTarget: this,
      bubbles: true,
      cancelable: true,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    this.dispatchEvent(ev);
    const propsKey = Object.keys(this).find((k) => k.startsWith("__reactProps$"));
    const props = propsKey
      ? (this as unknown as Record<string, Record<string, unknown>>)[propsKey]
      : null;
    if (typeof props?.onClick === "function") {
      (props.onClick as (e: unknown) => void)(ev);
    }
  }
}

class MiniDoc extends MiniNode {
  override nodeType = 9;
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  createdAnchors: MiniElement[] = [];
  onAnyAnchorClick?: (el: MiniElement) => void;
  defaultView: unknown = null;

  constructor() {
    super();
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.body);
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
  createEvent(): { initEvent(): void } {
    return { initEvent() {} };
  }
}

function requireEl(root: MiniElement, selector: string): MiniElement {
  const el = root.querySelector(selector);
  if (!el) throw new Error(`Missing element: ${selector}`);
  return el;
}

function getReactProps(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return (el as unknown as Record<string, Record<string, unknown>>)[key] ?? {};
}

function setInputValueAndFireChange(el: MiniElement, value: string): void {
  el.value = value;
  const props = getReactProps(el);
  if (typeof props.onChange === "function") {
    (props.onChange as (ev: unknown) => void)({
      target: el,
      currentTarget: el,
      preventDefault() {},
      stopPropagation() {},
    });
  }
}

function installGlobalDom(storage: Storage | null = new MemoryStorage()) {
  const doc = new MiniDoc();
  const win = {
    document: doc,
    localStorage: storage ?? undefined,
    addEventListener: doc.addEventListener.bind(doc),
    removeEventListener: doc.removeEventListener.bind(doc),
    dispatchEvent: doc.dispatchEvent.bind(doc),
    HTMLIFrameElement: class {},
  };
  doc.defaultView = win;
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  return {
    doc,
    win,
    restore() {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct;
    },
  };
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;
  readStartedWith: Blob | null = null;
  constructor() {
    MockFileReader.instances.push(this);
  }
  readAsText(file: Blob): void {
    this.readStartedWith = file;
  }
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
  triggerLoad(text: string | ArrayBuffer): void {
    this.result = text;
    this.onload?.();
  }
  triggerError(): void {
    this.onerror?.();
  }
}

describe("Issue #1279: リアルタイム・スペクトル修復＆前後比較スペクトログラムスタジオ", () => {
  beforeEach(() => {
    resetSpectralRestorationStoreForTesting();
    MockFileReader.instances = [];
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
  });

  it("シナリオ 1-2: DSP ゼロ条件・ハム倍音（基音含む計1〜5本）・デプロッシブ/ディエッサー・ステレオリンク・4プリセット・退化入力を厳密検証する", () => {
    // 1. All-off zero condition: before === after, SNR improvement 0.0, all reductions 0
    const offParams = {
      ...createDefaultSpectralParams(),
      presetId: "custom" as const,
      reductionDb: 0,
      humMode: "off" as const,
      dePlosiveMaxReductionDb: 0,
      deEsserMaxReductionDb: 0,
    };
    const offRes = computeSpectralRestoration(offParams);
    expect(offRes.allOff).toBe(true);
    expect(offRes.snrImprovementDb).toBe(0);
    expect(offRes.bandReductions).toEqual({
      stationaryDb: 0,
      humDb: 0,
      dePlosiveDb: 0,
      deEsserDb: 0,
    });
    expect(offRes.after.combinedDb).toEqual(offRes.before.combinedDb);

    // 2. Hum harmonic frequencies include fundamental (total N = 1..5)
    expect(getHumHarmonicFrequencies("off", 5)).toEqual([]);
    expect(getHumHarmonicFrequencies("50hz", 1)).toEqual([50]);
    expect(getHumHarmonicFrequencies("50hz", 3)).toEqual([50, 100, 150]);
    expect(getHumHarmonicFrequencies("50hz", 5)).toEqual([50, 100, 150, 200, 250]);
    expect(getHumHarmonicFrequencies("60hz", 5)).toEqual([60, 120, 180, 240, 300]);

    // Selective hum reduction differs between 50hz and 60hz
    const hum50 = computeSpectralRestoration({ ...offParams, humMode: "50hz", humHarmonics: 3 });
    const hum60 = computeSpectralRestoration({ ...offParams, humMode: "60hz", humHarmonics: 3 });
    expect(hum50.bandReductions.humDb).toBeGreaterThan(0);
    expect(hum60.bandReductions.humDb).toBeGreaterThan(0);
    expect(hum50.after.combinedDb).not.toEqual(hum60.after.combinedDb);

    // 3. De-plosive & De-esser clamp to [0, maxReductionDb] and yield 0 when threshold above peak
    const gated = computeSpectralRestoration({
      ...offParams,
      dePlosiveThresholdDb: 0,
      dePlosiveMaxReductionDb: 18,
      deEsserThresholdDb: 0,
      deEsserMaxReductionDb: 18,
    });
    expect(gated.bandReductions.dePlosiveDb).toBe(0);
    expect(gated.bandReductions.deEsserDb).toBe(0);

    const clamped = computeSpectralRestoration({
      ...offParams,
      dePlosiveThresholdDb: -48,
      dePlosiveMaxReductionDb: 6,
      deEsserThresholdDb: -48,
      deEsserMaxReductionDb: 7,
    });
    expect(clamped.bandReductions.dePlosiveDb).toBeGreaterThan(0);
    expect(clamped.bandReductions.dePlosiveDb).toBeLessThanOrEqual(6);
    expect(clamped.bandReductions.deEsserDb).toBeGreaterThan(0);
    expect(clamped.bandReductions.deEsserDb).toBeLessThanOrEqual(7);

    // 4. Stereo link ON/OFF produces observable deterministic difference
    const linked = computeSpectralRestoration({
      ...createDefaultSpectralParams(),
      stereoLink: true,
    });
    const unlinked = computeSpectralRestoration({
      ...createDefaultSpectralParams(),
      stereoLink: false,
    });
    expect(linked.stereoLinkDeltaDb).toBeGreaterThan(0);
    expect(linked.after.leftDb).not.toEqual(unlinked.after.leftDb);

    // 5. All 4 presets produce distinct parameter sets & results
    const presetResults = SPECTRAL_PRESETS.map((p) => computeSpectralRestoration(p.params));
    const sigs = new Set(
      presetResults.map(
        (r) =>
          `${r.snrImprovementDb}|${r.bandReductions.stationaryDb}|${r.bandReductions.humDb}|${r.bandReductions.dePlosiveDb}|${r.bandReductions.deEsserDb}`,
      ),
    );
    expect(sigs.size).toBe(4);

    // 6. Degenerate / non-finite input buffer falls back safely with sanitized count
    const badSamples = new Float32Array([
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]);
    const fallback = buildBeforeSpectrogram(badSamples);
    expect(fallback.sourceKind).toBe("synthetic");
    expect(fallback.sanitizedSampleCount).toBe(3);

    // Auto noise floor on uniform silent spectrogram never produces NaN
    const profile = estimateNoiseProfile(fallback, {
      ...createDefaultSpectralParams(),
      learnMode: "auto",
    });
    expect(Number.isFinite(profile.averageFloorDb)).toBe(true);
    expect(profile.frameIndices.length).toBeGreaterThan(0);

    // 7. Preview PCM bounded to [-1, 1] and finite
    const pcmBefore = synthesizeSpectralPreviewPcm(
      createDefaultSpectralParams(),
      "before",
      16_000,
      0.4,
    );
    const pcmAfter = synthesizeSpectralPreviewPcm(
      createDefaultSpectralParams(),
      "after",
      16_000,
      0.4,
    );
    for (let i = 0; i < pcmBefore.left.length; i += 1) {
      expect(Number.isFinite(pcmBefore.left[i])).toBe(true);
      expect(Math.abs(pcmBefore.left[i])).toBeLessThanOrEqual(1);
      expect(Math.abs(pcmAfter.left[i])).toBeLessThanOrEqual(1);
    }

    // 8. Validation rejects reversed/short learn span
    expect(validateSpectralParams({ ...offParams, learnStartSec: 1.0, learnEndSec: 1.0 }).ok).toBe(
      false,
    );
    expect(validateSpectralParams({ ...offParams, learnStartSec: 1.0, learnEndSec: 1.02 }).ok).toBe(
      false,
    );
  });

  it("シナリオ 3: 未ハイドレート保護・50段 Undo/Redo・projectId 分離・トップレベル読取専用破損・作品単位隔離・3点ロールバック・合算上限", () => {
    // 1. SSR missing localStorage keeps store unhydrated (does not throw)
    const ssrEnv = installGlobalDom(null);
    try {
      resetSpectralRestorationStoreForTesting();
      expect(getSpectralProjectSnapshot("p1").params.presetId).toBe("broadcast_narration");
    } finally {
      ssrEnv.restore();
    }

    // 2. SecurityError throwing localStorage getter keeps store unhydrated; recovers once storage becomes readable
    const storage = new MemoryStorage();
    storage.failGetItem = true;
    const secEnv = installGlobalDom(storage);
    try {
      resetSpectralRestorationStoreForTesting();
      expect(getSpectralProjectSnapshot("p1").params.reductionDb).toBe(12);
      storage.failGetItem = false;
      storage.rawSet(
        SPECTRAL_STORAGE_KEY,
        JSON.stringify({
          version: SPECTRAL_PACK_VERSION,
          projects: { p1: { ...createDefaultSpectralParams(), reductionDb: 29 } },
        }),
      );
      expect(getSpectralProjectSnapshot("p1").params.reductionDb).toBe(29);
    } finally {
      secEnv.restore();
    }

    // 3. 50-step Undo/Redo, no-op ignored, projectId isolation, pollution keys rejected
    const mem = new MemoryStorage();
    const env = installGlobalDom(mem);
    try {
      resetSpectralRestorationStoreForTesting();
      // Default omitted projectId
      expect(getSpectralProjectSnapshot(undefined).params.presetId).toBe("broadcast_narration");
      // Pollution keys never pollute Object.prototype
      expect(spectralRestorationActions.updateParams("__proto__", { reductionDb: 20 }).ok).toBe(
        false,
      );
      expect(spectralRestorationActions.updateParams("constructor", { reductionDb: 20 }).ok).toBe(
        false,
      );
      expect(({} as Record<string, unknown>).reductionDb).toBeUndefined();

      for (let i = 1; i <= MAX_SPECTRAL_HISTORY + 5; i += 1) {
        const val = Number((i * 0.5).toFixed(1));
        expect(spectralRestorationActions.updateParams("projA", { reductionDb: val }).ok).toBe(
          true,
        );
      }
      expect(getSpectralProjectSnapshot("projA").historyCount).toBe(MAX_SPECTRAL_HISTORY);
      // No-op does not consume history or clear redo
      expect(spectralRestorationActions.undo("projA").ok).toBe(true);
      const beforeNoop = getSpectralProjectSnapshot("projA");
      expect(beforeNoop.canRedo).toBe(true);
      expect(
        spectralRestorationActions.updateParams("projA", {
          reductionDb: beforeNoop.params.reductionDb,
        }).ok,
      ).toBe(true);
      expect(getSpectralProjectSnapshot("projA").canRedo).toBe(true);

      // Isolated project projB untouched
      expect(getSpectralProjectSnapshot("projB").params.reductionDb).toBe(12);

      // 4. 3-point rollback: initial save (absent key) removes key on mismatch/failure
      const rbMem = new MemoryStorage();
      env.win.localStorage = rbMem;
      resetSpectralRestorationStoreForTesting();
      rbMem.failSetItem = true;
      const failInit = spectralRestorationActions.updateParams("pInit", { reductionDb: 30 });
      expect(failInit.ok).toBe(false);
      expect(rbMem.removedKeys).toContain(SPECTRAL_STORAGE_KEY);
      expect(getSpectralProjectSnapshot("pInit").params.reductionDb).toBe(12);

      // Valid prev -> restores exact prev raw on read-back mismatch (and survives rollback failure)
      rbMem.failSetItem = false;
      rbMem.removedKeys = [];
      expect(spectralRestorationActions.updateParams("pInit", { reductionDb: 21 }).ok).toBe(true);
      const prevRaw = rbMem.rawGet(SPECTRAL_STORAGE_KEY);
      rbMem.failReadBackMismatch = true;
      const failUpdate = spectralRestorationActions.updateParams("pInit", { reductionDb: 33 });
      expect(failUpdate.ok).toBe(false);
      expect(rbMem.rawGet(SPECTRAL_STORAGE_KEY)).toBe(prevRaw);
      expect(getSpectralProjectSnapshot("pInit").params.reductionDb).toBe(21);

      // Rollback exception itself swallowed safely
      rbMem.failRollback = true;
      const failSwallow = spectralRestorationActions.updateParams("pInit", { reductionDb: 35 });
      expect(failSwallow.ok).toBe(false);
      expect(getSpectralProjectSnapshot("pInit").params.reductionDb).toBe(21);

      // 5. Top-level corruption -> readOnlyCacheCorrupted preserves raw bytes non-destructively
      const topMem = new MemoryStorage();
      topMem.rawSet(SPECTRAL_STORAGE_KEY, "{not-valid-json");
      env.win.localStorage = topMem;
      resetSpectralRestorationStoreForTesting();
      const s1 = getSpectralProjectSnapshot("p1");
      const s2 = getSpectralProjectSnapshot("p1");
      expect(s1.readOnlyCacheCorrupted).toBe(true);
      expect(s2.readOnlyCacheCorrupted).toBe(true);
      expect(s1.recoveryNotice).toContain("読取専用保護");
      const denied = spectralRestorationActions.updateParams("p1", { reductionDb: 20 });
      expect(denied.ok).toBe(false);
      expect(topMem.rawGet(SPECTRAL_STORAGE_KEY)).toBe("{not-valid-json");

      // 6. Per-project corruption isolates ONLY broken project under __quarantined
      const qMem = new MemoryStorage();
      qMem.rawSet(
        SPECTRAL_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          projects: {
            healthy: { ...createDefaultSpectralParams(), reductionDb: 19 },
            broken: { presetId: "invalid_preset" },
          },
        }),
      );
      env.win.localStorage = qMem;
      resetSpectralRestorationStoreForTesting();
      expect(getSpectralProjectSnapshot("healthy").params.reductionDb).toBe(19);
      expect(getSpectralProjectSnapshot("healthy").recoveryNotice).toBeNull();
      expect(getSpectralProjectSnapshot("broken").recoveryNotice).toContain("隔離");
      // Saving healthy sibling preserves __quarantined marker for broken project
      expect(spectralRestorationActions.updateParams("healthy", { reductionDb: 25 }).ok).toBe(true);
      const savedAfterHealthy = JSON.parse(qMem.rawGet(SPECTRAL_STORAGE_KEY) || "{}");
      expect(savedAfterHealthy.__quarantined.broken).toEqual({ presetId: "invalid_preset" });
      // Explicit valid save on broken project clears its quarantine marker
      expect(spectralRestorationActions.updateParams("broken", { reductionDb: 14 }).ok).toBe(true);
      expect(getSpectralProjectSnapshot("broken").recoveryNotice).toBeNull();
      const savedAfterHeal = JSON.parse(qMem.rawGet(SPECTRAL_STORAGE_KEY) || "{}");
      expect(savedAfterHeal.__quarantined).toBeUndefined();

      // 7. Pre-write combined storage 4 MiB / 100,000 nodes limits enforced
      const overStorageBytes = `{"a":"${"x".repeat(MAX_SPECTRAL_STORAGE_BYTES)}"}`;
      expect(
        validateSpectralRawJson(overStorageBytes, {
          maxBytes: MAX_SPECTRAL_STORAGE_BYTES,
          maxNodes: MAX_SPECTRAL_STORAGE_NODES,
        }).ok,
      ).toBe(false);
      const overStorageNodes = `[${Array(MAX_SPECTRAL_STORAGE_NODES).fill("0").join(",")}]`;
      expect(
        validateSpectralRawJson(overStorageNodes, {
          maxBytes: MAX_SPECTRAL_STORAGE_BYTES,
          maxNodes: MAX_SPECTRAL_STORAGE_NODES,
        }).ok,
      ).toBe(false);

      // 8. Rollback: getItem exception during persist does NOT call removeItem
      const roErrMem = new MemoryStorage();
      env.win.localStorage = roErrMem;
      resetSpectralRestorationStoreForTesting();
      expect(getSpectralProjectSnapshot("pReadErr").params.reductionDb).toBe(12);
      roErrMem.removedKeys = [];
      roErrMem.failGetItem = true;
      roErrMem.failSetItem = true;
      expect(spectralRestorationActions.updateParams("pReadErr", { reductionDb: 28 }).ok).toBe(
        false,
      );
      expect(roErrMem.removedKeys.length).toBe(0);

      // 9. Rollback: corrupted raw storage bytes preserved over knownGoodPrevRaw
      const rawCorruptMem = new MemoryStorage();
      env.win.localStorage = rawCorruptMem;
      resetSpectralRestorationStoreForTesting();
      expect(spectralRestorationActions.updateParams("pKeep", { reductionDb: 19 }).ok).toBe(true);
      rawCorruptMem.rawSet(SPECTRAL_STORAGE_KEY, "{external-corrupt");
      rawCorruptMem.failReadBackMismatch = true;
      expect(spectralRestorationActions.updateParams("pKeep", { reductionDb: 27 }).ok).toBe(false);
      expect(rawCorruptMem.rawGet(SPECTRAL_STORAGE_KEY)).toBe("{external-corrupt");

      // 10. Forbidden projectId snapshot is referentially stable (no useSyncExternalStore loop)
      const protoSnap1 = getSpectralProjectSnapshot("__proto__");
      const protoSnap2 = getSpectralProjectSnapshot("__proto__");
      expect(protoSnap1).toBe(protoSnap2);
    } finally {
      env.restore();
    }
  });

  it("シナリオ 4: JSON 厳格事前検証（両側境界・孤立サロゲート・汚染キー・重複復号キー・非有限数）とラウンドトリップ", () => {
    const basePack = JSON.stringify({
      format: SPECTRAL_PACK_FORMAT,
      version: SPECTRAL_PACK_VERSION,
      projectName: "テスト",
      exportedAt: "2026-12-24T00:00:00.000Z",
      params: createDefaultSpectralParams(),
    });
    expect(validateSpectralRawJson(basePack).ok).toBe(true);

    // UTF-8 byte boundary (1,048,576 accepted / 1,048,577 rejected)
    const exactPrefix = '{"s":"';
    const exactSuffix = '"}';
    const exactPad = MAX_SPECTRAL_PACK_BYTES - exactPrefix.length - exactSuffix.length;
    expect(validateSpectralRawJson(`${exactPrefix}${"a".repeat(exactPad)}${exactSuffix}`).ok).toBe(
      true,
    );
    expect(
      validateSpectralRawJson(`${exactPrefix}${"a".repeat(exactPad + 1)}${exactSuffix}`).ok,
    ).toBe(false);
    // Multibyte UTF-8 boundary (3 bytes per char)
    const multiPad = Math.floor(exactPad / 3) + 1;
    expect(validateSpectralRawJson(`${exactPrefix}${"あ".repeat(multiPad)}${exactSuffix}`).ok).toBe(
      false,
    );

    // Depth boundary: 16 accepted / 17 rejected (no off-by-one)
    const depth16 = `${"[".repeat(MAX_SPECTRAL_JSON_DEPTH)}${"]".repeat(MAX_SPECTRAL_JSON_DEPTH)}`;
    const depth17 = `${"[".repeat(MAX_SPECTRAL_JSON_DEPTH + 1)}${"]".repeat(MAX_SPECTRAL_JSON_DEPTH + 1)}`;
    expect(validateSpectralRawJson(depth16).ok).toBe(true);
    expect(validateSpectralRawJson(depth17).ok).toBe(false);

    // Node count boundary: 10,000 accepted / 10,001 rejected (array + 9,999 numbers = 10,000 nodes)
    const nodes10k = `[${Array(MAX_SPECTRAL_PACK_NODES - 1)
      .fill("0")
      .join(",")}]`;
    const nodes10k1 = `[${Array(MAX_SPECTRAL_PACK_NODES).fill("0").join(",")}]`;
    expect(validateSpectralRawJson(nodes10k).ok).toBe(true);
    expect(validateSpectralRawJson(nodes10k1).ok).toBe(false);

    // BOM, trailing tokens, trailing comma, bad numbers, lone surrogates, pollution, duplicate decoded keys
    expect(validateSpectralRawJson(`\uFEFF${basePack}`).ok).toBe(false);
    expect(validateSpectralRawJson(`${basePack} {}`).ok).toBe(false);
    expect(validateSpectralRawJson("[1,2,]").ok).toBe(false);
    expect(validateSpectralRawJson('{"a":01}').ok).toBe(false);
    expect(validateSpectralRawJson('{"a":+1}').ok).toBe(false);
    expect(validateSpectralRawJson('{"a":1e309}').ok).toBe(false);
    expect(validateSpectralRawJson('{"a":"\\uD800"}').ok).toBe(false);
    expect(validateSpectralRawJson(`{"a":"${String.fromCharCode(0xd800)}"}`).ok).toBe(false);
    expect(validateSpectralRawJson('{"__\\u0070roto__":{}}').ok).toBe(false);
    expect(validateSpectralRawJson('{"a\\u0000b":1}').ok).toBe(false);
    expect(validateSpectralRawJson('{"a":1,"\\u0061":2}').ok).toBe(false);
    // Sibling nested same keys & toString are valid
    expect(validateSpectralRawJson('{"toString":1,"nested":{"toString":2}}').ok).toBe(true);

    // Round-trip export -> import -> Undo restores previous state
    const mem = new MemoryStorage();
    const env = installGlobalDom(mem);
    try {
      resetSpectralRestorationStoreForTesting();
      expect(spectralRestorationActions.applyPreset("rtProj", "outdoor_interview").ok).toBe(true);
      const exported = exportSpectralPackJson("rtProj", "屋外収録");
      expect(spectralRestorationActions.applyPreset("rtProj", "anime_adr").ok).toBe(true);
      expect(importSpectralPackJson("rtProj", exported).ok).toBe(true);
      expect(getSpectralProjectSnapshot("rtProj").params.presetId).toBe("outdoor_interview");
      expect(spectralRestorationActions.undo("rtProj").ok).toBe(true);
      expect(getSpectralProjectSnapshot("rtProj").params.presetId).toBe("anime_adr");
    } finally {
      env.restore();
    }
  });

  it("シナリオ 5: CSV / Markdown / SVG 検品レポートの完全防御（単一 BOM・数式・パス・非有限値・HEX・XML）", () => {
    // Path stripping removes absolute paths while preserving normal prose tokens
    expect(
      stripLocalAbsolutePaths(
        "参照 /Users/alice/test.wav と C:\\work\\a.wav と file:///etc/passwd",
      ),
    ).toBe("参照 と と");
    expect(stripLocalAbsolutePaths("file:/// 通常文 v1.0 1/2")).toBe("file:/// 通常文 v1.0 1/2");

    // CSV formula neutralization
    expect(sanitizeCsvCell("\u00A0=SUM(A1)").startsWith("'")).toBe(true);
    expect(sanitizeCsvCell("\u3000+1+2").startsWith("'")).toBe(true);
    expect(sanitizeCsvCell("\uFEFF-1+cmd").startsWith("'")).toBe(true);
    expect(sanitizeCsvCell("\u0001\tfoo").startsWith("'")).toBe(true);
    expect(sanitizeCsvCell("\r=1+1").startsWith("'")).toBe(true);
    expect(sanitizeCsvCell("-12+SUM(A1)").startsWith("'")).toBe(true);
    expect(sanitizeCsvCell("--1").startsWith("'")).toBe(true);
    expect(sanitizeCsvCell("-1e999").startsWith("'")).toBe(true);
    expect(sanitizeCsvCell("-12.5")).toBe("-12.5");
    expect(sanitizeCsvCell(Number.NaN)).toBe("—");
    expect(sanitizeCsvCell('a,"b"\nc')).toBe('"a,""b""\nc"');

    // Full CSV has exactly ONE leading BOM
    const params = createDefaultSpectralParams();
    const res = computeSpectralRestoration(params);
    const csv = exportSpectralReportCsv({
      projectId: "proj1",
      projectName: "\uFEFF=CMD|/Users/secret/a.wav",
      params,
      result: res,
    });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1).includes("\uFEFF")).toBe(false);
    expect(csv.includes("/Users/secret")).toBe(false);

    // Markdown single-pass escape, dangerous schemes (incl. embedded BOM), non-finite "—"
    const mdBad = sanitizeMarkdownText("JaVa\tScRiPt:alert(1) <script> | a\nb");
    expect(mdBad).not.toContain("<script>");
    expect(mdBad).toContain("\\|");
    expect(mdBad.toLowerCase()).toContain("\\[blocked\\]");
    const mdBomScheme = sanitizeMarkdownText("ja\uFEFFvascript:alert(1)");
    expect(mdBomScheme.toLowerCase()).toContain("\\[blocked\\]");
    const md = exportSpectralReportMarkdown({
      projectId: "proj1",
      projectName: "テスト案件",
      params,
      result: { ...res, snrImprovementDb: Number.NaN },
    });
    expect(md).toContain(SPECTRAL_SIMULATION_LABEL);
    expect(md).toContain("—");
    expect(md).not.toContain("NaN");

    // SVG HEX-only resolution (dark & light) + XML escape + real Before/After bars
    expect(spectrogramDbToHex(-30, "dark")).toMatch(/^#[0-9a-f]{6}$/);
    expect(spectrogramDbToHex(-30, "light")).toMatch(/^#[0-9a-f]{6}$/);
    const svg = exportSpectralReportSvg({
      projectId: "proj1",
      projectName: 'テスト<script>alert("x")</script>\u0007',
      params,
      result: res,
      theme: "light",
    });
    expect(svg).not.toContain("var(--");
    expect(svg).not.toContain("<script>");
    expect(svg).not.toContain("\u0007");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain("<rect ");
    expect(svg).toContain("処理前 (Before)");
    expect(svg).toContain("処理後 (After)");
  });

  it("実 DOM (React 19 createRoot + StrictMode): 折りたたみ通知・単一 role=alert・canvas ワイプ/AB・ドラフト・Web Audio 世代ガード・FileReader・確認モーダル LIFO・blob 回収・キーボード安全性", async () => {
    const storage = new MemoryStorage();
    // Seed per-project corruption to verify single role="alert" while collapsed AND across StrictMode
    storage.rawSet(
      SPECTRAL_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        projects: {
          "dom-p1": { presetId: "bad" },
          "dom-p2": { ...createDefaultSpectralParams(), reductionDb: 15 },
        },
      }),
    );

    const env = installGlobalDom(storage);
    const prevFileReader = (globalThis as Record<string, unknown>).FileReader;
    const prevCreateObjUrl = URL.createObjectURL;
    const prevRevokeObjUrl = URL.revokeObjectURL;
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    let urlCounter = 0;

    (globalThis as Record<string, unknown>).FileReader = MockFileReader;
    URL.createObjectURL = () => {
      urlCounter += 1;
      const u = `blob:test-${urlCounter}`;
      createdUrls.push(u);
      return u;
    };
    URL.revokeObjectURL = (u: string) => {
      revokedUrls.push(u);
    };

    // Mock AudioContext with deferred resume
    const audioCalls = { starts: 0, stops: 0, closes: 0, disconnects: 0 };
    const resumeCtrl: { resolve: (() => void) | null } = { resolve: null };
    let shouldDeferResume = true;
    let lastCreatedSource: { onended?: (() => void) | null } | null = null;
    const mockAudioFactory = () => ({
      destination: {},
      resume: () =>
        shouldDeferResume
          ? new Promise<void>((r) => {
              resumeCtrl.resolve = r;
            })
          : Promise.resolve(),
      close: () => {
        audioCalls.closes += 1;
        return Promise.resolve();
      },
      createBuffer: (_ch: number, len: number) => ({
        getChannelData: () => new Float32Array(len),
      }),
      createBufferSource: () => {
        const src = {
          buffer: null as unknown,
          onended: null as (() => void) | null,
          connect() {},
          disconnect() {
            audioCalls.disconnects += 1;
          },
          start() {
            audioCalls.starts += 1;
          },
          stop() {
            audioCalls.stops += 1;
            throw new Error("already stopped");
          },
        };
        lastCreatedSource = src;
        return src;
      },
    });

    const container = env.doc.createElement("div");
    env.doc.body.appendChild(container);
    let root: Root | null = null;

    const renderPanel = async (projectId: string, disabled = false) => {
      await act(async () => {
        root?.render(
          createElement(
            StrictMode,
            null,
            createElement(SpectralRestorationPanel, {
              projectId,
              projectName: "実DOM検証作品",
              disabled,
              audioContextFactory: mockAudioFactory as never,
            }),
          ),
        );
      });
    };

    try {
      resetSpectralRestorationStoreForTesting();
      root = createRoot(container as unknown as Element);
      await renderPanel("dom-p1");

      // 1. Collapsed recoveryNotice visible inside SINGLE role="alert"
      const alertsCollapsed = container.querySelectorAll('[role="alert"]');
      expect(alertsCollapsed.length).toBe(1);
      expect(alertsCollapsed[0].textContent).toContain("隔離");

      // 2. Keyboard safety: IME / repeat / altKey / ctrlKey do NOT toggle; Ctrl+S / Alt+1 NOT prevented
      const toggleBtn = requireEl(container, '[data-testid="spectral-rx-toggle"]');
      const fireToggleKey = (opts: Record<string, unknown>) => {
        let prevented = false;
        const props = getReactProps(toggleBtn);
        (props.onKeyDown as (ev: unknown) => void)({
          preventDefault() {
            prevented = true;
          },
          ...opts,
        });
        return prevented;
      };
      expect(fireToggleKey({ key: "Enter", isComposing: true })).toBe(false);
      expect(fireToggleKey({ key: "Enter", keyCode: 229 })).toBe(false);
      expect(fireToggleKey({ key: "Enter", repeat: true })).toBe(false);
      expect(fireToggleKey({ key: "s", ctrlKey: true })).toBe(false);
      expect(fireToggleKey({ key: "1", altKey: true })).toBe(false);

      // Expand panel
      await act(async () => {
        toggleBtn.click();
      });
      expect(container.querySelector('[data-testid="spectral-rx-canvas"]')).not.toBeNull();

      // 3. Canvas wipe 0% vs 50% vs 100% produces distinct draws, and A/B "before" overrides wipe 0%
      const canvas = requireEl(container, '[data-testid="spectral-rx-canvas"]');
      const wipeSlider = requireEl(container, '[data-testid="spectral-rx-wipe-slider"]');
      await act(async () => {
        canvas.canvasCalls = [];
        setInputValueAndFireChange(wipeSlider, "0");
      });
      const draw0 = canvas.canvasCalls.join("|");
      await act(async () => {
        canvas.canvasCalls = [];
        setInputValueAndFireChange(wipeSlider, "100");
      });
      const draw100 = canvas.canvasCalls.join("|");
      expect(draw0).not.toBe(draw100);
      await act(async () => {
        canvas.canvasCalls = [];
        setInputValueAndFireChange(wipeSlider, "50");
      });
      const draw50 = canvas.canvasCalls.join("|");
      expect(draw50).not.toBe(draw0);
      expect(draw50).not.toBe(draw100);

      // Theme change redraws canvas with light palette
      await act(async () => {
        env.doc.documentElement.setAttribute("data-theme", "light");
        canvas.canvasCalls = [];
        setInputValueAndFireChange(wipeSlider, "49");
      });
      env.doc.documentElement.removeAttribute("data-theme");
      await act(async () => {
        setInputValueAndFireChange(wipeSlider, "50");
      });

      await act(async () => {
        setInputValueAndFireChange(wipeSlider, "0");
        requireEl(container, '[data-testid="spectral-rx-ab-before"]').click();
      });
      expect(
        container.querySelector('[data-testid="spectral-rx-ab-badge"]')?.textContent,
      ).toContain("原音 (A) 固定表示中");
      await act(async () => {
        requireEl(container, '[data-testid="spectral-rx-ab-after"]').click();
      });

      // 4. Temporary invalid draft sets aria-invalid="true" & preserves previous valid value;
      //    changing another numeric field clears stale invalid draft across fields!
      await act(async () => {
        requireEl(container, '[data-testid="spectral-rx-learn-manual"]').click();
      });
      const startInput = requireEl(container, '[data-testid="spectral-rx-learn-start"]');
      const endInput = requireEl(container, '[data-testid="spectral-rx-learn-end"]');
      const prevStartVal = getSpectralProjectSnapshot("dom-p1").params.learnStartSec;
      await act(async () => {
        setInputValueAndFireChange(startInput, "");
      });
      expect(startInput.getAttribute("aria-invalid")).toBe("true");
      expect(container.querySelectorAll('[role="alert"]').length).toBe(1);
      expect(getSpectralProjectSnapshot("dom-p1").params.learnStartSec).toBe(prevStartVal);
      // Changing endInput to valid value clears startInput's stale invalid draft
      await act(async () => {
        setInputValueAndFireChange(endInput, "1.2");
      });
      expect(startInput.getAttribute("aria-invalid")).toBe("false");
      // Reversed start >= end rejected
      await act(async () => {
        setInputValueAndFireChange(startInput, "3.9");
      });
      expect(startInput.getAttribute("aria-invalid")).toBe("true");
      // Blur clears stale invalid draft
      await act(async () => {
        startInput.blur();
      });
      expect(startInput.getAttribute("aria-invalid")).toBe("false");

      // 5. Web Audio generation guard: stop BEFORE deferred resume resolves -> source.start() NOT called
      //    AND ctx.close() called EXACTLY ONCE (no double-close)
      const closesBefore = audioCalls.closes;
      const previewBtn = requireEl(container, '[data-testid="spectral-rx-preview-btn"]');
      await act(async () => {
        previewBtn.click();
      });
      const pendingResume = resumeCtrl.resolve;
      resumeCtrl.resolve = null;
      await act(async () => {
        // Trigger project switch to invalidate generation before resume resolves
        await renderPanel("dom-p2");
      });
      await act(async () => {
        pendingResume?.();
        await Promise.resolve();
      });
      expect(audioCalls.starts).toBe(0);
      expect(audioCalls.closes - closesBefore).toBe(1);

      // Immediate resume -> start + natural onended releases cleanly
      shouldDeferResume = false;
      await act(async () => {
        requireEl(container, '[data-testid="spectral-rx-preview-btn"]').click();
        await Promise.resolve();
      });
      expect(audioCalls.starts).toBe(1);
      await act(async () => {
        lastCreatedSource?.onended?.();
      });

      // AudioContext missing / resume reject shows single role="alert"
      await act(async () => {
        root?.render(
          createElement(
            StrictMode,
            null,
            createElement(SpectralRestorationPanel, {
              projectId: "dom-p2",
              defaultOpen: true,
              audioContextFactory: () => null,
            }),
          ),
        );
      });
      await act(async () => {
        requireEl(container, '[data-testid="spectral-rx-preview-btn"]').click();
      });
      expect(container.querySelectorAll('[role="alert"]').length).toBe(1);
      await act(async () => {
        root?.render(
          createElement(
            StrictMode,
            null,
            createElement(SpectralRestorationPanel, {
              projectId: "dom-p2",
              defaultOpen: true,
              audioContextFactory: () =>
                ({
                  destination: {},
                  resume: () => Promise.reject(new Error("resume blocked")),
                  close: () => Promise.resolve(),
                }) as never,
            }),
          ),
        );
      });
      await act(async () => {
        requireEl(container, '[data-testid="spectral-rx-preview-btn"]').click();
        await Promise.resolve();
      });
      expect(container.querySelectorAll('[role="alert"]').length).toBe(1);
      await renderPanel("dom-p2");

      // 6. FileReader: 0 B & 1,048,577 B rejected before readAsText; 1,048,576 B accepted; abort on switch
      const fileInput = requireEl(container, '[data-testid="spectral-rx-import-file"]');
      const fireFile = async (file: File) => {
        fileInput.files = [file];
        fileInput.value = "picked.json";
        const props = getReactProps(fileInput);
        await act(async () => {
          (props.onChange as (ev: unknown) => void)({
            currentTarget: fileInput,
            target: fileInput,
          });
        });
        expect(fileInput.value).toBe("");
      };

      await fireFile(new File([""], "empty.json", { type: "application/json" }));
      expect(MockFileReader.instances.length).toBe(0);
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("空");

      await fireFile(
        new File([new Uint8Array(MAX_SPECTRAL_PACK_BYTES + 1)], "huge.json", {
          type: "application/json",
        }),
      );
      expect(MockFileReader.instances.length).toBe(0);
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("上限");

      // FileReader onerror, external onabort, non-string result, whitespace-only text
      await fireFile(new File(["{}"], "err.json", { type: "application/json" }));
      await act(async () => {
        MockFileReader.instances[MockFileReader.instances.length - 1].triggerError();
      });
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("エラー");

      await fireFile(new File(["{}"], "abort.json", { type: "application/json" }));
      await act(async () => {
        MockFileReader.instances[MockFileReader.instances.length - 1].onabort?.();
      });
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("中断");

      await fireFile(new File(["{}"], "bin.json", { type: "application/json" }));
      await act(async () => {
        MockFileReader.instances[MockFileReader.instances.length - 1].triggerLoad(
          new ArrayBuffer(4),
        );
      });
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("テキスト形式以外");

      await fireFile(new File(["   "], "blank.json", { type: "application/json" }));
      await act(async () => {
        MockFileReader.instances[MockFileReader.instances.length - 1].triggerLoad("   ");
      });
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("空");

      // Exact 1,048,576 B enters FileReader; abort on project switch ignores late onload
      const beforeBoundaryCount = MockFileReader.instances.length;
      await fireFile(
        new File([new Uint8Array(MAX_SPECTRAL_PACK_BYTES)], "boundary.json", {
          type: "application/json",
        }),
      );
      expect(MockFileReader.instances.length).toBe(beforeBoundaryCount + 1);
      const r1 = MockFileReader.instances[MockFileReader.instances.length - 1];
      await renderPanel("dom-p1");
      expect(r1.aborted).toBe(true);
      await act(async () => {
        r1.triggerLoad(exportSpectralPackJson("dom-p2"));
      });
      expect(container.querySelector('[data-testid="spectral-rx-confirm-modal"]')).toBeNull();

      // Valid import opens confirm modal; LIFO Escape order verified; Cancel unchanged; Confirm applies
      const packText = JSON.stringify({
        format: SPECTRAL_PACK_FORMAT,
        version: SPECTRAL_PACK_VERSION,
        projectName: "置換テスト",
        exportedAt: "2026-12-24T00:00:00.000Z",
        params: { ...createDefaultSpectralParams(), presetId: "podcast", reductionDb: 22 },
      });
      await fireFile(new File([packText], "ok.json", { type: "application/json" }));
      await act(async () => {
        MockFileReader.instances[MockFileReader.instances.length - 1].triggerLoad(packText);
      });
      expect(container.querySelector('[data-testid="spectral-rx-confirm-modal"]')).not.toBeNull();

      // LIFO: register an outer modal AFTER -> outer closes first, then confirm modal closes
      let outerClosed = false;
      const disposeOuter = registerModalEscapeHandler(() => {
        outerClosed = true;
      });
      invokeTopModalEscapeHandler();
      expect(outerClosed).toBe(true);
      expect(container.querySelector('[data-testid="spectral-rx-confirm-modal"]')).not.toBeNull();
      disposeOuter();
      await act(async () => {
        invokeTopModalEscapeHandler();
      });
      expect(container.querySelector('[data-testid="spectral-rx-confirm-modal"]')).toBeNull();

      // Cancel leaves state/history/storage unchanged
      await fireFile(new File([packText], "cancel.json", { type: "application/json" }));
      await act(async () => {
        MockFileReader.instances[MockFileReader.instances.length - 1].triggerLoad(packText);
      });
      const histBeforeCancel = getSpectralProjectSnapshot("dom-p1").historyCount;
      const rawBeforeCancel = storage.rawGet(SPECTRAL_STORAGE_KEY);
      await act(async () => {
        requireEl(container, '[data-testid="spectral-rx-confirm-cancel"]').click();
      });
      expect(getSpectralProjectSnapshot("dom-p1").historyCount).toBe(histBeforeCancel);
      expect(storage.rawGet(SPECTRAL_STORAGE_KEY)).toBe(rawBeforeCancel);

      // Re-open confirm modal -> Confirm applies atomically ONCE even on rapid double click
      await fireFile(new File([packText], "ok2.json", { type: "application/json" }));
      await act(async () => {
        MockFileReader.instances[MockFileReader.instances.length - 1].triggerLoad(packText);
      });
      const histBeforeConfirm = getSpectralProjectSnapshot("dom-p1").historyCount;
      await act(async () => {
        const applyBtn = requireEl(container, '[data-testid="spectral-rx-confirm-apply"]');
        applyBtn.click();
        applyBtn.click();
      });
      expect(getSpectralProjectSnapshot("dom-p1").params.presetId).toBe("podcast");
      expect(getSpectralProjectSnapshot("dom-p1").params.reductionDb).toBe(22);
      expect(getSpectralProjectSnapshot("dom-p1").historyCount).toBe(histBeforeConfirm + 1);

      // Omitted projectId maps to __default__, and __proto__ renders without infinite loop
      await act(async () => {
        root?.render(createElement(StrictMode, null, createElement(SpectralRestorationPanel, {})));
      });
      expect(container.querySelector('[data-testid="spectral-restoration-panel"]')).not.toBeNull();
      await act(async () => {
        root?.render(
          createElement(
            StrictMode,
            null,
            createElement(SpectralRestorationPanel, { projectId: "__proto__" }),
          ),
        );
      });
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("不正な作品 ID");

      // 7. blob: tracking & anchor.click() exception try/finally + unmount revocation
      env.doc.onAnyAnchorClick = () => {
        throw new Error("click blocked");
      };
      await act(async () => {
        requireEl(container, '[data-testid="spectral-rx-export-csv"]').click();
      });
      expect(createdUrls.length).toBeGreaterThanOrEqual(1);
      await act(async () => {
        root?.unmount();
        root = null;
      });
      expect(revokedUrls.length).toBe(createdUrls.length);
      expect(hasActiveModalEscapeHandler()).toBe(false);
    } finally {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
      }
      (globalThis as Record<string, unknown>).FileReader = prevFileReader;
      URL.createObjectURL = prevCreateObjUrl;
      URL.revokeObjectURL = prevRevokeObjUrl;
      env.restore();
    }
  });

  it("テーマ規約・CSS 変数安全性・Fairlight 既存契約非退行（ZERO-RUST）", () => {
    const repoRoot = resolve(process.cwd());
    const panelSrc = readFileSync(
      resolve(repoRoot, "src/features/audio/SpectralRestorationPanel.tsx"),
      "utf8",
    );
    const themeSrc = readFileSync(resolve(repoRoot, "src/styles/theme.css"), "utf8");

    // Zero disabled:opacity- (including disabled:opacity-100!), zero rgba(, zero hardcoded hex, zero <10px fonts
    expect(panelSrc).not.toContain("disabled:opacity-");
    expect(panelSrc).not.toContain("rgba(");
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toMatch(/text-\[[0-9]px\]/);

    // Every var(--...) referenced in TSX is defined in theme.css
    const definedVars = new Set(Array.from(themeSrc.matchAll(/(--[a-z0-9-]+)\s*:/g), (m) => m[1]));
    const usedVars = new Set(Array.from(panelSrc.matchAll(/var\((--[a-z0-9-]+)\)/g), (m) => m[1]));
    for (const v of usedVars) {
      expect(definedVars.has(v), `Undefined CSS var: ${v}`).toBe(true);
    }

    // FairlightRackPanel contracts untouched & panel mounted collapsed by default
    expect(FAIRLIGHT_WORKSPACE_VIEWS.map((v) => v.id)).toEqual(["dsp", "mixer"]);
    expect([...MIXER_SUB_BUS_IDS]).toEqual(["dialogue", "bgm", "sfx"]);
    const html = renderToStaticMarkup(
      createElement(FairlightRackPanel, { projectId: "ssr-rx", initialView: "dsp" }),
    );
    expect(html).toContain('data-testid="spectral-restoration-panel"');
    expect(html).toContain('data-open="false"');
    expect(html).toContain(SPECTRAL_SIMULATION_LABEL);
  });
});
