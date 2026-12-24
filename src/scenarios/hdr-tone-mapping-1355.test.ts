import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type React from "react";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { CieFalseColorScopePanel } from "../features/scopes/CieFalseColorScopePanel";
import { CIE_SCOPE_STORAGE_KEY } from "../features/scopes/cieFalseColorStore";
import { HdrToneMappingStudioPanel } from "../features/scopes/HdrToneMappingStudioPanel";
import {
  applyBt2390Eetf,
  applySdrTrim,
  buildHdrCsvReport,
  buildHdrJsonPack,
  buildHdrMarkdownReport,
  buildHdrSvgReport,
  computeHlgSystemGamma,
  DEFAULT_HDR_TONE_MAPPING_SETTINGS,
  escapeHdrCsvCell,
  evaluateHdrMaster,
  HDR_PACK_SCHEMA,
  HDR_PACK_VERSION,
  hlgToNits,
  importHdrJsonPack,
  MAX_HDR_JSON_DEPTH,
  MAX_HDR_PACK_BYTES,
  MAX_HDR_PACK_NODES,
  MAX_HDR_STORAGE_BYTES,
  nitsToHlg,
  nitsToPq,
  parseStrictHdrJson,
  pqToNits,
  sanitizeHdrMarkdownText,
  stripHdrLocalPaths,
  validateHdrSettingsObject,
} from "../features/scopes/hdrToneMappingEngine";
import {
  buildHdrProjectNamespaceKey,
  createHdrToneMappingStore,
  HDR_QUARANTINE_STORAGE_KEY,
  HDR_STORAGE_KEY,
  HDR_STORAGE_SCHEMA,
  HDR_STORAGE_VERSION,
  type HdrStorageLike,
  MAX_HDR_HISTORY,
} from "../features/scopes/hdrToneMappingStore";

const REPO_ROOT = process.cwd();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// ---------------------------------------------------------------------------
// Zero-dependency MiniDOM harness for real React 19 StrictMode testing
// ---------------------------------------------------------------------------
class MiniEvent {
  type: string;
  target: unknown = null;
  currentTarget: unknown = null;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented = false;
  propagationStopped = false;
  key = "";
  code = "";
  repeat = false;
  altKey = false;
  ctrlKey = false;
  metaKey = false;
  shiftKey = false;
  isComposing = false;
  keyCode = 0;

  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles ?? true);
    this.cancelable = Boolean(init.cancelable ?? true);
    Object.assign(this, init);
  }
  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }
  stopPropagation() {
    this.propagationStopped = true;
  }
  stopImmediatePropagation() {
    this.propagationStopped = true;
  }
}

class MiniNode {
  nodeType = 1;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument;
  constructor(ownerDocument: MiniDocument, nodeType = 1) {
    this.ownerDocument = ownerDocument;
    this.nodeType = nodeType;
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  appendChild(child: MiniNode): MiniNode {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(newChild: MiniNode, refChild: MiniNode | null): MiniNode {
    if (newChild.parentNode) newChild.parentNode.removeChild(newChild);
    newChild.parentNode = this;
    if (!refChild) {
      this.childNodes.push(newChild);
      return newChild;
    }
    const idx = this.childNodes.indexOf(refChild);
    if (idx < 0) this.childNodes.push(newChild);
    else this.childNodes.splice(idx, 0, newChild);
    return newChild;
  }
  removeChild(child: MiniNode): MiniNode {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(doc: MiniDocument, data: string) {
    super(doc, 3);
    this.data = data;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = v;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(v: string) {
    this.data = v;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  nodeName: string;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  selected = false;
  listeners = new Map<string, Array<(ev: MiniEvent) => void>>();

  get options(): MiniElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }

  constructor(doc: MiniDocument, tagName: string) {
    super(doc, 1);
    this.tagName = tagName.toUpperCase();
    this.nodeName = this.tagName;
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => (c instanceof MiniText || c instanceof MiniElement ? c.textContent : ""))
      .join("");
  }
  set textContent(v: string) {
    this.childNodes = v ? [new MiniText(this.ownerDocument, v)] : [];
    for (const c of this.childNodes) c.parentNode = this;
  }
  setAttribute(name: string, val: string) {
    this.attrs.set(name, String(val));
    if (name === "value") this.value = String(val);
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
  }
  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? (this.attrs.get(name) ?? null) : null;
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  setAttributeNS(_ns: string | null, name: string, val: string) {
    this.setAttribute(name, val);
  }
  removeAttributeNS(_ns: string | null, name: string) {
    this.removeAttribute(name);
  }
  addEventListener(type: string, fn: (ev: MiniEvent) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: MiniEvent) => void) {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  dispatchEvent(ev: MiniEvent): boolean {
    ev.target = ev.target ?? this;
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur instanceof MiniElement) {
        ev.currentTarget = cur;
        for (const fn of [...(cur.listeners.get(ev.type) ?? [])]) fn(ev);
        if (ev.propagationStopped) break;
      }
      if (!ev.bubbles) break;
      cur = cur.parentNode;
    }
    return !ev.defaultPrevented;
  }
  click() {
    if (this.disabled) return;
    const props = reactProps(this);
    if (props.onClick) props.onClick(new MiniEvent("click"));
    else this.dispatchEvent(new MiniEvent("click"));
  }
  getContext() {
    return null;
  }
  findAll(pred: (el: MiniElement) => boolean, out: MiniElement[] = []): MiniElement[] {
    if (pred(this)) out.push(this);
    for (const c of this.childNodes) {
      if (c instanceof MiniElement) c.findAll(pred, out);
    }
    return out;
  }
  findByTestId(id: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
  findAllByRole(role: string): MiniElement[] {
    return this.findAll((el) => el.getAttribute("role") === role);
  }
}

class MiniDocument {
  nodeType = 9;
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  constructor() {
    this.documentElement = new MiniElement(this, "html");
    this.body = new MiniElement(this, "body");
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string) {
    return new MiniElement(this, tag);
  }
  createElementNS(_ns: string, tag: string) {
    return new MiniElement(this, tag);
  }
  createTextNode(text: string) {
    return new MiniText(this, text);
  }
  addEventListener() {}
  removeEventListener() {}
}

function reactProps(el: MiniElement): Record<string, ((ev: unknown) => void) | undefined> {
  const rec = el as unknown as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    if (k.startsWith("__reactProps$")) {
      return rec[k] as Record<string, ((ev: unknown) => void) | undefined>;
    }
  }
  return {};
}

class FakeFileReader {
  result: string | ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  aborted = false;
  readAsText() {}
  abort() {
    this.aborted = true;
  }
  triggerLoad(text: string) {
    this.result = text;
    this.onload?.();
  }
}

function createMemoryStorage(): HdrStorageLike & {
  data: Map<string, string>;
  setItemCalls: number;
  removeItemCalls: number;
  throwOnSet: boolean;
  silentDrop: boolean;
} {
  const data = new Map<string, string>();
  const storage = {
    data,
    setItemCalls: 0,
    removeItemCalls: 0,
    throwOnSet: false,
    silentDrop: false,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.setItemCalls += 1;
      if (storage.throwOnSet) throw new Error("QuotaExceededError");
      if (storage.silentDrop) return;
      data.set(k, v);
    },
    removeItem: (k: string) => {
      storage.removeItemCalls += 1;
      data.delete(k);
    },
  };
  return storage;
}

function makeHarness() {
  const doc = new MiniDocument();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const storage = createMemoryStorage();
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  const readers: FakeFileReader[] = [];
  const winListeners = new Map<string, number>();

  const prev = {
    document: (globalThis as Record<string, unknown>).document,
    window: (globalThis as Record<string, unknown>).window,
    localStorage: (globalThis as Record<string, unknown>).localStorage,
    FileReader: (globalThis as Record<string, unknown>).FileReader,
    URL: (globalThis as Record<string, unknown>).URL,
    HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
    Node: (globalThis as Record<string, unknown>).Node,
    SVGElement: (globalThis as Record<string, unknown>).SVGElement,
    HTMLInputElement: (globalThis as Record<string, unknown>).HTMLInputElement,
    HTMLIFrameElement: (globalThis as Record<string, unknown>).HTMLIFrameElement,
  };

  const MiniIframe = class MiniIframe {};
  const fakeWindow = {
    document: doc,
    HTMLIFrameElement: MiniIframe,
    addEventListener: (type: string) => {
      winListeners.set(type, (winListeners.get(type) ?? 0) + 1);
    },
    removeEventListener: () => {},
  };
  (doc as unknown as Record<string, unknown>).defaultView = fakeWindow;

  let nextBlobUrl: string | null = null;
  const RealURL = globalThis.URL;
  class WrappedURL extends RealURL {
    static override createObjectURL(): string {
      const u = nextBlobUrl ?? `blob:hdr-test/${createdUrls.length + 1}`;
      nextBlobUrl = null;
      createdUrls.push(u);
      return u;
    }
    static override revokeObjectURL(u: string): void {
      revokedUrls.push(u);
    }
  }
  const setNextBlobUrl = (u: string | null) => {
    nextBlobUrl = u;
  };

  Object.assign(globalThis, {
    document: doc,
    window: fakeWindow,
    localStorage: storage,
    URL: WrappedURL,
    HTMLElement: MiniElement,
    Node: MiniNode,
    SVGElement: MiniElement,
    HTMLInputElement: MiniElement,
    HTMLIFrameElement: MiniIframe,
    FileReader: class extends FakeFileReader {
      constructor() {
        super();
        readers.push(this);
      }
    },
  });

  let root: Root | null = null;
  const render = async (node: React.ReactNode) => {
    if (!root) root = createRoot(container as unknown as Element);
    await act(async () => {
      root?.render(node);
    });
  };
  const unmount = async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
  };
  const restore = () => {
    Object.assign(globalThis, prev);
  };

  return {
    doc,
    container,
    storage,
    createdUrls,
    revokedUrls,
    readers,
    winListeners,
    setNextBlobUrl,
    render,
    unmount,
    restore,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// S1: SMPTE ST 2084 PQ & ARIB STD-B67 HLG exact accuracy & boundary guards
// ---------------------------------------------------------------------------
describe("HDR10 / HLG / BT.2390 納品スタジオ (Issue #1355)", () => {
  it("S1: PQ / HLG 境界値・単方向基準点・双方向往復誤差 < 1e-4 cd/m²・非有限安全丸め", () => {
    expect(pqToNits(0)).toBe(0);
    expect(pqToNits(1)).toBe(10000);
    expect(nitsToPq(0)).toBe(0);
    expect(nitsToPq(10000)).toBe(1);

    // One-way SMPTE ST 2084 reference checkpoints (±1e-4)
    expect(nitsToPq(100)).toBeCloseTo(0.508078, 4);
    expect(nitsToPq(400)).toBeCloseTo(0.652579, 4);
    expect(nitsToPq(1000)).toBeCloseTo(0.751827, 4);
    expect(nitsToPq(4000)).toBeCloseTo(0.902572, 4);

    // Bidirectional PQ round-trip
    for (const nits of [0, 100, 400, 1000, 4000, 10000]) {
      const pq = nitsToPq(nits);
      const back = pqToNits(pq);
      expect(Math.abs(back - nits)).toBeLessThan(1e-4);
    }
    for (const pq of [0, 0.25, 0.508078, 0.751827, 0.902572, 1]) {
      expect(Math.abs(nitsToPq(pqToNits(pq)) - pq)).toBeLessThan(1e-6);
    }

    // Non-finite & out-of-range guards
    expect(pqToNits(Number.NaN)).toBe(0);
    expect(pqToNits(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(pqToNits(Number.POSITIVE_INFINITY)).toBe(0);
    expect(nitsToPq(Number.NaN)).toBe(0);
    expect(nitsToPq(-50)).toBe(0);
    expect(nitsToPq(25000)).toBe(1);

    // HLG system gamma & display-referred reference points
    expect(computeHlgSystemGamma(1000)).toBeCloseTo(1.2, 6);
    expect(computeHlgSystemGamma(4000)).toBeCloseTo(1.452865, 5);
    expect(hlgToNits(0, 1000)).toBe(0);
    expect(hlgToNits(1, 1000)).toBe(1000);
    expect(hlgToNits(0.5, 1000)).toBeCloseTo(50.697, 2);

    for (const nits of [0, 100, 400, 1000]) {
      const back = hlgToNits(nitsToHlg(nits, 1000), 1000);
      expect(Math.abs(back - nits)).toBeLessThan(1e-4);
    }
    for (const nits of [0, 100, 400, 1000, 4000]) {
      const back = hlgToNits(nitsToHlg(nits, 4000), 4000);
      expect(Math.abs(back - nits)).toBeLessThan(1e-4);
    }
    expect(hlgToNits(Number.NaN, 1000)).toBe(0);
    expect(nitsToHlg(Number.POSITIVE_INFINITY, 1000)).toBe(0);
  });

  // -------------------------------------------------------------------------
  // S2: 6 HDR scene presets & ITU-R BT.2390 Hermite EETF convergence
  // -------------------------------------------------------------------------
  it("S2: 6 種物理見本の合否基準・BT.2390 単調収束・SDR 自動透過・ニー補正方向性", () => {
    const base = DEFAULT_HDR_TONE_MAPPING_SETTINGS;

    // 1. cinema_night_neon (HDR10 1000 nit pass both off & on)
    const neonOff = evaluateHdrMaster({
      ...base,
      sceneId: "cinema_night_neon",
      targetSpec: "hdr10_pq_1000",
      masteringPeakNits: 1000,
      targetPeakNits: 1000,
      applyToneMapping: false,
    });
    expect(neonOff.verdict).toBe("pass");
    expect(neonOff.outputClippedAreaPct).toBe(0);

    // 2. sunset_specular_4000 (off = fail, on = pass & peak <= 1000)
    const sunsetOff = evaluateHdrMaster({
      ...base,
      sceneId: "sunset_specular_4000",
      applyToneMapping: false,
    });
    const sunsetOn = evaluateHdrMaster({
      ...base,
      sceneId: "sunset_specular_4000",
      applyToneMapping: true,
    });
    expect(sunsetOff.verdict).toBe("fail");
    expect(sunsetOff.outputClippedAreaPct).toBeGreaterThan(2);
    expect(sunsetOn.outputMaxCllNits).toBeLessThanOrEqual(1000);
    expect(sunsetOn.outputClippedAreaPct).toBe(0);
    expect(sunsetOn.verdict).toBe("pass");

    // 3. broadcast_hlg_sports (hlg_1000 pass)
    const hlg = evaluateHdrMaster({
      ...base,
      sceneId: "broadcast_hlg_sports",
      targetSpec: "hlg_1000",
      masteringPeakNits: 1000,
      targetPeakNits: 1000,
      applyToneMapping: true,
    });
    expect(hlg.verdict).toBe("pass");
    expect(hlg.outputClippedAreaPct).toBe(0);

    // 4. anime_hdr_laser (6000 nit, MaxCLL & MaxFALL fail off -> peak <= 1000 & clip 0% on)
    const laserOff = evaluateHdrMaster({
      ...base,
      sceneId: "anime_hdr_laser",
      masteringPeakNits: 10000,
      targetPeakNits: 1000,
      applyToneMapping: false,
    });
    const laserOn = evaluateHdrMaster({
      ...base,
      sceneId: "anime_hdr_laser",
      masteringPeakNits: 10000,
      targetPeakNits: 1000,
      applyToneMapping: true,
    });
    expect(laserOff.verdict).toBe("fail");
    expect(laserOff.outputMaxFallNits).toBeGreaterThan(laserOff.targetMaxFallLimitNits);
    expect(laserOn.outputMaxCllNits).toBeLessThanOrEqual(1000);
    expect(laserOn.outputClippedAreaPct).toBe(0);
    expect(laserOn.outputMaxFallNits).toBeLessThan(laserOff.outputMaxFallNits);

    // 5. sdr_safe_dialogue (<= 95 nit -> automatic 0% passthrough)
    const sdr = evaluateHdrMaster({
      ...base,
      sceneId: "sdr_safe_dialogue",
      targetSpec: "sdr_rec709_100",
      masteringPeakNits: 1000,
      targetPeakNits: 100,
      applyToneMapping: true,
    });
    expect(sdr.rolloffActive).toBe(false);
    expect(sdr.rolloffCompressionPct).toBe(0);
    expect(Math.abs(sdr.outputMaxCllNits - sdr.inputMaxCllNits)).toBeLessThan(1e-4);
    expect(sdr.verdict).toBe("pass");

    // 6. hdr_clip_stress (10000 nit -> severe fail off, >= 90% clip reduction on)
    const stressOff = evaluateHdrMaster({
      ...base,
      sceneId: "hdr_clip_stress",
      masteringPeakNits: 10000,
      targetPeakNits: 1000,
      applyToneMapping: false,
    });
    const stressOn = evaluateHdrMaster({
      ...base,
      sceneId: "hdr_clip_stress",
      masteringPeakNits: 10000,
      targetPeakNits: 1000,
      applyToneMapping: true,
    });
    expect(stressOff.verdict).toBe("fail");
    expect(stressOn.outputMaxCllNits).toBeLessThanOrEqual(1000);
    expect(stressOn.outputClippedAreaPct).toBe(0);
    expect(stressOn.clipReductionPct).toBeGreaterThanOrEqual(90);

    // Monotonicity across extreme kneeStartBias values & no overshoot
    for (const bias of [-0.2, 0, 0.2]) {
      let prev = -1;
      for (let i = 0; i <= 100; i += 1) {
        const res = applyBt2390Eetf((i / 100) * 10000, {
          masteringPeakNits: 10000,
          targetPeakNits: 1000,
          kneeStartBias: bias,
        });
        expect(res.outputNits).toBeGreaterThanOrEqual(prev - 1e-6);
        expect(res.outputNits).toBeLessThanOrEqual(1000 + 1e-6);
        prev = res.outputNits;
      }
    }

    // kneeStartBias directionality (higher bias => higher kneeStartNits)
    const kneeLow = evaluateHdrMaster({ ...base, kneeStartBias: -0.2 });
    const kneeHigh = evaluateHdrMaster({ ...base, kneeStartBias: 0.2 });
    expect(kneeHigh.kneeStartNits).toBeGreaterThan(kneeLow.kneeStartNits);

    // masteringPeakNits < targetPeakNits => no stretch/compression
    const noStretch = applyBt2390Eetf(500, {
      masteringPeakNits: 1000,
      targetPeakNits: 4000,
      kneeStartBias: 0,
      refPeakNits: 800,
    });
    expect(noStretch.rolloffActive).toBe(false);
    expect(noStretch.outputNits).toBe(500);
  });

  // -------------------------------------------------------------------------
  // S3: SDR Compatible Trim Pass & validation bounds
  // -------------------------------------------------------------------------
  it("S3: SDR トリム Lift/Gamma/Gain/Sat/色保持の方向性と範囲外拒否", () => {
    const base = {
      ...DEFAULT_HDR_TONE_MAPPING_SETTINGS,
      sceneId: "sunset_specular_4000" as const,
      targetSpec: "sdr_rec709_100" as const,
      targetPeakNits: 100 as const,
      applyToneMapping: false,
    };
    const gainHigh = evaluateHdrMaster({ ...base, trimGain: 1.5 });
    const gainLow = evaluateHdrMaster({ ...base, trimGain: 0.5 });
    expect(gainLow.outputP99Nits).toBeLessThan(gainHigh.outputP99Nits);
    expect(applySdrTrim(50, 100, { trimLift: 0, trimGamma: 1, trimGain: 1 })).toBe(50);

    // chromaPreserve 1 > 0 under tone-mapped compression
    const cLow = evaluateHdrMaster({
      ...DEFAULT_HDR_TONE_MAPPING_SETTINGS,
      sceneId: "sunset_specular_4000",
      applyToneMapping: true,
      chromaPreserve: 0,
    });
    const cHigh = evaluateHdrMaster({
      ...DEFAULT_HDR_TONE_MAPPING_SETTINGS,
      sceneId: "sunset_specular_4000",
      applyToneMapping: true,
      chromaPreserve: 1,
    });
    expect(cHigh.chromaRetentionPct).toBeGreaterThan(cLow.chromaRetentionPct);

    // Bounds rejection
    expect(validateHdrSettingsObject({ ...base, trimLift: 0.5 })).toBeNull();
    expect(validateHdrSettingsObject({ ...base, trimGamma: 0.2 })).toBeNull();
    expect(validateHdrSettingsObject({ ...base, trimGain: Number.NaN })).toBeNull();
    expect(validateHdrSettingsObject({ ...base, kneeStartBias: -0.5 })).toBeNull();
    expect(validateHdrSettingsObject({ ...base, chromaPreserve: 1.2 })).toBeNull();
    expect(validateHdrSettingsObject({ ...base, __quarantined: true })).toBeNull();
  });

  // -------------------------------------------------------------------------
  // S4: 4-format exporters & strict sanitization
  // -------------------------------------------------------------------------
  it("S4: JSON / CSV / Markdown / SVG 書き出しと厳格サニタイズ", () => {
    const settings = DEFAULT_HDR_TONE_MAPPING_SETTINGS;
    const evaluation = evaluateHdrMaster(settings);
    const hostileLabel =
      "案件 v1.0 比率 1/2 https://example.com/spec /Users/alice/secret.mov C:\\work\\a.exr <script>alert(1)</script>";

    // JSON: no BOM, required delivery fields, non-finite => null
    const jsonText = buildHdrJsonPack(
      settings,
      { ...evaluation, outputMaxCllNits: Number.NaN },
      hostileLabel,
    );
    expect(jsonText.startsWith("\uFEFF")).toBe(false);
    const parsedJson = JSON.parse(jsonText) as Record<string, unknown>;
    expect(parsedJson.schema).toBe(HDR_PACK_SCHEMA);
    expect(parsedJson.version).toBe(HDR_PACK_VERSION);
    expect((parsedJson.delivery as Record<string, unknown>).outputMaxCllNits).toBeNull();
    expect(jsonText).not.toContain("/Users/alice/");
    expect(jsonText).toContain("https://example.com/spec");

    // CSV: single leading BOM, preserves pure negative numbers, catches tab/cr/lf & invisibles
    const csvText = buildHdrCsvReport(evaluation, settings, hostileLabel);
    expect(csvText.startsWith("\uFEFF")).toBe(true);
    expect(csvText.slice(1).startsWith("\uFEFF")).toBe(false);
    expect(csvText).toContain("https://example.com/spec");
    expect(csvText).toContain("v1.0");
    expect(csvText).toContain("1/2");
    expect(csvText).not.toContain("/Users/alice/");
    expect(csvText).not.toContain("C:\\work\\");
    expect(escapeHdrCsvCell("-12.3")).toBe('"-12.3"');
    expect(escapeHdrCsvCell("\u200B=1+1")).toBe('"\'\u200B=1+1"'.replace("\u200B", ""));
    expect(escapeHdrCsvCell("\t=SUM(A1)")).toBe('"\'\t=SUM(A1)"');
    expect(escapeHdrCsvCell("\r+1")).toBe('"\'\r+1"');
    expect(escapeHdrCsvCell("\n@cmd")).toBe('"\'\n@cmd"');
    expect(stripHdrLocalPaths("https://a.test/x /tmp/foo.png v1.0 1/2")).toBe(
      "https://a.test/x [ローカルパス省略] v1.0 1/2",
    );

    // Markdown: path stripped first, 8-pass entity decode + fail-closed, '<' escaped, non-finite => "—"
    const mdText = buildHdrMarkdownReport(
      { ...evaluation, outputP99Nits: Number.POSITIVE_INFINITY },
      settings,
      hostileLabel,
    );
    expect(mdText).toContain("—");
    expect(mdText).toContain("MaxCLL");
    expect(mdText).toContain("MaxFALL");
    expect(mdText).toContain(evaluation.mdcvLabel);
    expect(mdText).not.toContain("<script>");
    expect(mdText).not.toContain("/Users/alice/");
    // 10x nested entity encoding must fail-closed
    const nested = `${"&amp;".repeat(10)}lt;script&gt;`;
    expect(sanitizeHdrMarkdownText(nested)).toBe("[安全のため省略]");
    // Double-encoded script entity must fail-closed
    expect(sanitizeHdrMarkdownText("&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;")).toBe(
      "[安全のため省略]",
    );

    // SVG: HEX only, zero var(-- / url( / <clipPath / <script / onload= / javascript:, valid XML escaping
    const svgText = buildHdrSvgReport(evaluation, settings, "A&B \"quote\" <tag> 'x'");
    expect(svgText).not.toContain("var(--");
    expect(svgText).not.toContain("url(");
    expect(svgText).not.toContain("<clipPath");
    expect(svgText).not.toContain("<script");
    expect(svgText).not.toContain("onload=");
    expect(svgText).not.toContain("javascript:");
    expect(svgText).toContain("<polyline");
    expect(svgText).toContain("<rect");
    expect(svgText).toContain("A&amp;B &quot;quote&quot; &lt;tag&gt; &apos;x&apos;");
  });

  // -------------------------------------------------------------------------
  // S5: Strict JSON Scanner hostile inputs
  // -------------------------------------------------------------------------
  it("S5: 厳格 JSON スキャナ（境界値・深さ16/17・10,000ノード・汚染キー6種・非SO）", () => {
    const valid = buildHdrJsonPack(
      DEFAULT_HDR_TONE_MAPPING_SETTINGS,
      evaluateHdrMaster(DEFAULT_HDR_TONE_MAPPING_SETTINGS),
      "正常テスト",
    );
    expect(importHdrJsonPack(valid).ok).toBe(true);

    // UTF-8 byte boundary (exact 1 MiB accepted, +1 rejected)
    const prefix = '{"a":"';
    const suffix = '"}';
    const exactStr = `${prefix}${"x".repeat(MAX_HDR_PACK_BYTES - prefix.length - suffix.length)}${suffix}`;
    expect(parseStrictHdrJson(exactStr).ok).toBe(true);
    expect(parseStrictHdrJson(`${exactStr} `).ok).toBe(false);

    // Depth 16 with leaf accepted, depth 17 rejected
    const d16 = `${"[".repeat(MAX_HDR_JSON_DEPTH)}1${"]".repeat(MAX_HDR_JSON_DEPTH)}`;
    const d17 = `${"[".repeat(MAX_HDR_JSON_DEPTH + 1)}1${"]".repeat(MAX_HDR_JSON_DEPTH + 1)}`;
    expect(parseStrictHdrJson(d16).ok).toBe(true);
    expect(parseStrictHdrJson(d17).ok).toBe(false);

    // Extreme nesting must NOT stack overflow
    const deep = `${"[".repeat(30000)}1${"]".repeat(30000)}`;
    expect(parseStrictHdrJson(deep).ok).toBe(false);

    // Node count 10,000 exact accepted (1 array + 9,999 elements = 10,000), 10,001 rejected
    const n10000 = `[${Array(MAX_HDR_PACK_NODES - 1)
      .fill("0")
      .join(",")}]`;
    const n10001 = `[${Array(MAX_HDR_PACK_NODES).fill("0").join(",")}]`;
    expect(parseStrictHdrJson(n10000).ok).toBe(true);
    expect(parseStrictHdrJson(n10001).ok).toBe(false);

    // Poisoned keys (all 6 variants: raw & \uXXXX)
    const poisonedPayloads = [
      '{"__proto__":{}}',
      '{"constructor":{}}',
      '{"prototype":{}}',
      '{"\\u005f\\u005fproto\\u005f\\u005f":{}}',
      '{"\\u0063onstructor":{}}',
      '{"\\u0070rototype":{}}',
    ];
    for (const p of poisonedPayloads) {
      expect(parseStrictHdrJson(p).ok).toBe(false);
    }

    // Reserved __quarantined key escaped rejected on import
    expect(
      parseStrictHdrJson('{"\\u005f\\u005fquarantined":true}', undefined, {
        rejectReservedKeys: true,
      }).ok,
    ).toBe(false);

    // Duplicate decoded key, invalid escape, control-char key, lone surrogate, trailing garbage, overflow
    expect(parseStrictHdrJson('{"a":1,"\\u0061":2}').ok).toBe(false);
    expect(parseStrictHdrJson('{"a":"\\x20"}').ok).toBe(false);
    expect(parseStrictHdrJson('{"a\\tb":1}').ok).toBe(false);
    expect(parseStrictHdrJson('{"a":"\\uD800"}').ok).toBe(false);
    expect(parseStrictHdrJson('{"a":1} trailing').ok).toBe(false);
    expect(parseStrictHdrJson('{"n":1e309}').ok).toBe(false);
    expect(parseStrictHdrJson('{"n":-1e309}').ok).toBe(false);
    expect(parseStrictHdrJson(`{"a":"${String.fromCharCode(0x7f)}"}`).ok).toBe(false);
  });

  // -------------------------------------------------------------------------
  // S6: Project-namespaced store, 50-step Undo/Redo, quarantine & 3-point rollback
  // -------------------------------------------------------------------------
  it("S6: 作品分離・50段Undo/Redo・非破壊読取・隔離保護・3点ロールバック（リードバック不一致含む）", () => {
    expect(buildHdrProjectNamespaceKey("a:b/c.d")).not.toBe(buildHdrProjectNamespaceKey("a_b_c_d"));

    const storage = createMemoryStorage();
    const store = createHdrToneMappingStore(storage);

    // Same-value noop does not push history
    expect(store.applyScene("proj-1", DEFAULT_HDR_TONE_MAPPING_SETTINGS.sceneId).ok).toBe(true);
    expect(store.getState("proj-1").past.length).toBe(0);

    // 51 updates cap history at 50
    for (let i = 1; i <= 51; i += 1) {
      store.updateSettings("proj-1", { trimLift: Number((-0.2 + (i % 40) * 0.01).toFixed(2)) });
    }
    expect(store.getState("proj-1").past.length).toBe(MAX_HDR_HISTORY);
    expect(store.undo("proj-1").ok).toBe(true);
    expect(store.getState("proj-1").future.length).toBe(1);
    // New change clears redo
    store.updateSettings("proj-1", { trimGain: 1.25 });
    expect(store.getState("proj-1").future.length).toBe(0);

    // Project isolation
    expect(store.getState("proj-2").settings.trimGain).toBe(1);

    // Throw on setItem & silent read-back mismatch both roll back 3 points (incl. lastError)
    const before = store.getState("proj-1");
    storage.throwOnSet = true;
    const errRes = store.updateSettings("proj-1", { trimGain: 1.8 });
    expect(errRes.ok).toBe(false);
    expect(store.getState("proj-1").settings.trimGain).toBe(before.settings.trimGain);
    expect(store.getState("proj-1").lastError).toBe(before.lastError);
    storage.throwOnSet = false;

    storage.silentDrop = true;
    const silentRes = store.updateSettings("proj-1", { trimGain: 1.7 });
    expect(silentRes.ok).toBe(false);
    expect(store.getState("proj-1").settings.trimGain).toBe(before.settings.trimGain);
    storage.silentDrop = false;

    // Corrupted project A does NOT affect project B & initial hydrate is non-destructive
    const corruptStorage = createMemoryStorage();
    corruptStorage.data.set(
      HDR_STORAGE_KEY,
      JSON.stringify({
        schema: HDR_STORAGE_SCHEMA,
        version: HDR_STORAGE_VERSION,
        projects: {
          [buildHdrProjectNamespaceKey("p-bad")]: { settings: { invalid: true } },
          [buildHdrProjectNamespaceKey("p-ok")]: { settings: DEFAULT_HDR_TONE_MAPPING_SETTINGS },
        },
      }),
    );
    const s2 = createHdrToneMappingStore(corruptStorage);
    expect(s2.getState("p-bad").quarantined).toBe(true);
    expect(corruptStorage.setItemCalls).toBe(0);
    expect(corruptStorage.removeItemCalls).toBe(0);
    expect(s2.getState("p-ok").quarantined).toBe(false);
    // Quarantined bucket blocks silent overwrite
    expect(s2.updateSettings("p-bad", { trimGain: 1.5 }).ok).toBe(false);
    // Clean project B writes normally and stores quarantine record separately
    expect(s2.updateSettings("p-ok", { trimGain: 1.2 }).ok).toBe(true);
    expect(corruptStorage.data.has(HDR_QUARANTINE_STORAGE_KEY)).toBe(true);
    // Reload round-trip: brand new store on same storage MUST preserve quarantine for p-bad!
    const s2Reloaded = createHdrToneMappingStore(corruptStorage);
    expect(s2Reloaded.getState("p-bad").quarantined).toBe(true);
    expect(s2Reloaded.updateSettings("p-bad", { trimGain: 1.4 }).ok).toBe(false);
    // Non-blocking ghost-bucket guard: noop/rejected update on unused project does not pollute storage
    expect(s2Reloaded.updateSettings("p-ghost", { trimGain: 9.9 }).ok).toBe(false);
    expect(s2Reloaded.updateSettings("p-ok", { trimGain: 1.3 }).ok).toBe(true);
    const persistedMain = JSON.parse(corruptStorage.data.get(HDR_STORAGE_KEY) ?? "{}") as {
      projects: Record<string, unknown>;
    };
    expect(Object.hasOwn(persistedMain.projects, buildHdrProjectNamespaceKey("p-ghost"))).toBe(
      false,
    );
    // Clear quarantine rollback on silentDrop
    corruptStorage.silentDrop = true;
    expect(s2Reloaded.clearProjectQuarantine("p-bad").ok).toBe(false);
    expect(s2Reloaded.getState("p-bad").quarantined).toBe(true);
    corruptStorage.silentDrop = false;
    expect(s2Reloaded.clearProjectQuarantine("p-bad").ok).toBe(true);
    expect(s2Reloaded.getState("p-bad").quarantined).toBe(false);
    expect(corruptStorage.data.has(HDR_QUARANTINE_STORAGE_KEY)).toBe(false);
    // Reload after clear confirms quarantine is gone
    const s2AfterClear = createHdrToneMappingStore(corruptStorage);
    expect(s2AfterClear.getState("p-bad").quarantined).toBe(false);

    // Top-level corruption & clearTopLevelCorruption silent read-back rollback
    const topCorruptStorage = createMemoryStorage();
    topCorruptStorage.data.set(HDR_STORAGE_KEY, "{broken json");
    const s3 = createHdrToneMappingStore(topCorruptStorage);
    expect(s3.getState("any").corrupted).toBe(true);
    expect(topCorruptStorage.setItemCalls).toBe(0);
    const prevTopErr = s3.getState("any").lastError;
    topCorruptStorage.silentDrop = true;
    expect(s3.clearTopLevelCorruption().ok).toBe(false);
    expect(s3.getState("any").corrupted).toBe(true);
    expect(s3.getState("any").lastError).toBe(prevTopErr);
    topCorruptStorage.silentDrop = false;
    expect(s3.clearTopLevelCorruption().ok).toBe(true);
    expect(s3.getState("any").corrupted).toBe(false);

    // Storage > 4 MiB limit check
    expect(MAX_HDR_STORAGE_BYTES).toBe(4 * 1024 * 1024);
  });

  // -------------------------------------------------------------------------
  // S7: React 19 UI, StrictMode, LIFO Escape, FileReader abort, blob: 3-point & styling
  // -------------------------------------------------------------------------
  it("S7: 初期折りたたみ・0 alert・同時破損単一alert・LIFO Escape・FileReader世代・blob try/finally", async () => {
    const h = makeHarness();
    try {
      const store = createHdrToneMappingStore(h.storage);
      await h.render(
        createElement(
          StrictMode,
          null,
          createElement(HdrToneMappingStudioPanel, { projectId: "ui-p", store }),
        ),
      );
      // Initial collapsed: zero setItem & zero role="alert"
      expect(h.container.findByTestId("hdr-tone-mapping-body")).toBeNull();
      expect(h.storage.setItemCalls).toBe(0);
      expect(h.container.findAllByRole("alert").length).toBe(0);
      expect(h.winListeners.get("keydown") ?? 0).toBe(0);

      // Expand & verify both SVGs + live metric update
      const toggle = h.container.findByTestId("hdr-trim-toggle");
      if (!toggle) throw new Error("missing toggle");
      await act(async () => {
        toggle.click();
      });
      expect(h.container.findByTestId("hdr-eetf-curve-svg")).not.toBeNull();
      expect(h.container.findByTestId("hdr-histogram-svg")).not.toBeNull();

      // Temporary invalid empty input sets aria-invalid="true" without persisting
      const beforeSetCount = h.storage.setItemCalls;
      const liftInput = h.container.findByTestId("hdr-input-trimLift");
      if (!liftInput) throw new Error("missing lift input");
      await act(async () => {
        reactProps(liftInput).onChange?.({ target: { value: "" } });
      });
      expect(liftInput.getAttribute("aria-invalid")).toBe("true");
      expect(h.storage.setItemCalls).toBe(beforeSetCount);
      expect(h.container.findAllByRole("alert").length).toBe(1);

      // FileReader pre-reject & generation abort
      const fileInput = h.container.findByTestId("hdr-import-file-input");
      if (!fileInput) throw new Error("missing file input");
      await act(async () => {
        reactProps(fileInput).onChange?.({
          target: { files: [{ name: "a.json", size: 64 }], value: "x" },
        });
      });
      expect(h.readers.length).toBe(1);
      const r1 = h.readers[0];
      // 0B selection must abort previous reader BEFORE rejecting, and late onload is ignored
      await act(async () => {
        reactProps(fileInput).onChange?.({
          target: { files: [{ name: "empty.json", size: 0 }], value: "x" },
        });
      });
      expect(r1.aborted).toBe(true);
      await act(async () => {
        r1.triggerLoad(
          buildHdrJsonPack(
            { ...DEFAULT_HDR_TONE_MAPPING_SETTINGS, sceneId: "cinema_night_neon" },
            evaluateHdrMaster(DEFAULT_HDR_TONE_MAPPING_SETTINGS),
            "stale",
          ),
        );
      });
      expect(h.container.findByTestId("hdr-import-confirm-modal")).toBeNull();

      // guardButtonKey: blocks IME & repeat/modifiers on Enter/Space, allows Ctrl+S / Alt+1
      const makeKeyEv = (init: Record<string, unknown>) => {
        let prevented = false;
        reactProps(toggle).onKeyDown?.({
          ...init,
          preventDefault: () => {
            prevented = true;
          },
        });
        return prevented;
      };
      expect(makeKeyEv({ key: "Enter", isComposing: true })).toBe(true);
      expect(makeKeyEv({ key: "Enter", repeat: true })).toBe(true);
      expect(makeKeyEv({ key: " ", altKey: true })).toBe(true);
      expect(makeKeyEv({ key: "s", ctrlKey: true })).toBe(false);
      expect(makeKeyEv({ key: "1", altKey: true })).toBe(false);

      // Valid pack via paste -> LIFO Escape closes modal without touching outer handler
      const outerEsc = vi.fn();
      const unregOuter = registerModalEscapeHandler(outerEsc);
      const validPack = buildHdrJsonPack(
        { ...DEFAULT_HDR_TONE_MAPPING_SETTINGS, sceneId: "cinema_night_neon" },
        evaluateHdrMaster(DEFAULT_HDR_TONE_MAPPING_SETTINGS),
        "paste",
      );
      const pasteInput = h.container.findByTestId("hdr-import-paste-input");
      const pasteBtn = h.container.findByTestId("hdr-import-paste-btn");
      if (!pasteInput || !pasteBtn) throw new Error("missing paste");
      await act(async () => {
        reactProps(pasteInput).onChange?.({ target: { value: validPack } });
      });
      await act(async () => {
        pasteBtn.click();
      });
      expect(h.container.findByTestId("hdr-import-confirm-modal")).not.toBeNull();
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(h.container.findByTestId("hdr-import-confirm-modal")).toBeNull();
      expect(outerEsc).not.toHaveBeenCalled();
      unregOuter();

      // Confirm import double-click in same React batch runs replaceSettings EXACTLY once
      const replaceSpy = vi.spyOn(store, "replaceSettings");
      await act(async () => {
        pasteBtn.click();
      });
      const confirmImportBtn = h.container.findByTestId("hdr-import-confirm-btn");
      if (!confirmImportBtn) throw new Error("missing confirm import btn");
      await act(async () => {
        confirmImportBtn.click();
        confirmImportBtn.click();
      });
      expect(replaceSpy).toHaveBeenCalledTimes(1);
      replaceSpy.mockRestore();

      // Invalid blob: URL with whitespace rejected (no revoke, no success status)
      const exportSvg = h.container.findByTestId("hdr-export-svg-btn");
      if (!exportSvg) throw new Error("missing svg export");
      h.setNextBlobUrl("blob: https://evil.example/bad");
      await act(async () => {
        exportSvg.click();
      });
      expect(h.createdUrls.length).toBe(1);
      expect(h.revokedUrls.length).toBe(0);
      expect(h.container.findByTestId("hdr-panel-status")).toBeNull();

      // Export tracks valid blob URL and revokes on both success and throw (try/finally)
      await act(async () => {
        exportSvg.click();
      });
      expect(h.createdUrls.length).toBe(2);
      expect(h.revokedUrls.length).toBe(1);

      const origCreate = h.doc.createElement.bind(h.doc);
      h.doc.createElement = (tag: string) => {
        const el = origCreate(tag);
        if (tag.toLowerCase() === "a") {
          el.click = () => {
            throw new Error("boom");
          };
        }
        return el;
      };
      await act(async () => {
        exportSvg.click();
      });
      h.doc.createElement = origCreate;
      expect(h.createdUrls.length).toBe(3);
      expect(h.revokedUrls.length).toBe(2);

      // Standalone quarantine banner shows localError on clear-quarantine write failure + double-click guard
      const qStorage = createMemoryStorage();
      qStorage.data.set(
        HDR_STORAGE_KEY,
        JSON.stringify({
          schema: HDR_STORAGE_SCHEMA,
          version: HDR_STORAGE_VERSION,
          projects: {
            [buildHdrProjectNamespaceKey("q-solo")]: { settings: { invalid: true } },
          },
        }),
      );
      const qStore = createHdrToneMappingStore(qStorage);
      const clearSpy = vi.spyOn(qStore, "clearProjectQuarantine");
      await h.render(
        createElement(
          StrictMode,
          null,
          createElement(HdrToneMappingStudioPanel, { projectId: "q-solo", store: qStore }),
        ),
      );
      const openClearBtn = h.container.findByTestId("hdr-clear-quarantine-btn");
      if (!openClearBtn) throw new Error("missing clear quarantine btn");
      await act(async () => {
        openClearBtn.click();
      });
      qStorage.silentDrop = true;
      const confirmClearBtn = h.container.findByTestId("hdr-clear-confirm-btn");
      if (!confirmClearBtn) throw new Error("missing confirm clear btn");
      await act(async () => {
        confirmClearBtn.click();
        confirmClearBtn.click();
      });
      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(h.container.findByTestId("hdr-quarantine-banner")?.textContent ?? "").toContain(
        "整合性確認",
      );
      clearSpy.mockRestore();

      // Simultaneous parent (CIE) & child (HDR) corruption embedded in CieFalseColorScopePanel stays strictly 1 alert
      h.storage.data.set(CIE_SCOPE_STORAGE_KEY, "{bad-cie");
      h.storage.data.set(HDR_STORAGE_KEY, "{bad-hdr");
      await h.render(
        createElement(
          StrictMode,
          null,
          createElement(CieFalseColorScopePanel, {
            projectId: "both-corrupt",
          }),
        ),
      );
      expect(h.container.findAllByRole("alert").length).toBe(1);

      await h.unmount();
      expect(hasActiveModalEscapeHandler()).toBe(false);
    } finally {
      h.restore();
    }

    // Static style & theme token discipline
    const panelSrc = readFileSync(
      resolve(REPO_ROOT, "src/features/scopes/HdrToneMappingStudioPanel.tsx"),
      "utf-8",
    );
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    expect(panelSrc).not.toContain("rgba(");
    expect(panelSrc).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelSrc).toContain("disabled:opacity-100");
    expect(panelSrc).not.toContain("text-[var(--text-muted)]");
    expect(panelSrc).not.toContain('window.addEventListener("keydown"');

    // SSR markup with clean store includes collapsed HDR panel with zero role="alert"
    const cleanSsrStore = createHdrToneMappingStore(createMemoryStorage());
    const html = renderToStaticMarkup(
      createElement(HdrToneMappingStudioPanel, { store: cleanSsrStore }),
    );
    expect(html).toContain('data-testid="hdr-tone-mapping-panel"');
    expect(html).not.toContain('role="alert"');
  });
});
