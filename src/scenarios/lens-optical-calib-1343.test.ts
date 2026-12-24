import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { LensOpticalCalibStudioPanel } from "../features/photo/LensOpticalCalibStudioPanel";
import {
  applyLensOpticalPreset,
  buildDistortionGridGeometry,
  buildOpticalScopeKey,
  buildVignetteCurvePoints,
  computeAutoCropZoom,
  computeChromaticShiftMetrics,
  computeEffectiveAspectRatio,
  computeLensOpticalMetrics,
  computeVignetteGain,
  createDefaultLensOpticalConfig,
  DARK_OPTICAL_SVG_PALETTE,
  distortNormalizedPoint,
  exportOpticalCalibCsv,
  exportOpticalCalibJson,
  exportOpticalCalibMarkdown,
  exportOpticalCalibSvg,
  FORBIDDEN_POLLUTION_KEYS,
  LENS_OPTICAL_CALIB_PACK_SCHEMA,
  LENS_OPTICAL_CALIB_STORAGE_SCHEMA,
  LENS_OPTICAL_MAX_PACK_BYTES,
  LENS_OPTICAL_MAX_PACK_DEPTH,
  LENS_OPTICAL_MAX_PACK_NODES,
  LENS_OPTICAL_MAX_STORAGE_BYTES,
  LENS_OPTICAL_MAX_STORAGE_NODES,
  LENS_OPTICAL_PRESETS,
  LIGHT_OPTICAL_SVG_PALETTE,
  parseAndValidateOpticalPackJson,
  sanitizeCsvCell,
  sanitizeMarkdownText,
  scanStrictLensCalibJson,
  undistortNormalizedPointDetailed,
  utf8ByteLength,
} from "../features/photo/lensOpticalCalibEngine";
import {
  getLensOpticalSnapshot,
  getLensOpticalStoreMeta,
  hydrateLensOpticalFromStorage,
  LENS_OPTICAL_CALIB_STORAGE_KEY,
  lensOpticalCalibActions,
} from "../features/photo/lensOpticalCalibStore";

// ---------------------------------------------------------------------------
// Zero-dependency real MiniDoc / MiniElement harness for React 19 createRoot
// ---------------------------------------------------------------------------

type AnyListener = (ev: Record<string, unknown>) => void;

class MiniNode {
  nodeType: number;
  nodeName: string;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDoc | null;
  protected listeners = new Map<string, Array<{ fn: AnyListener; capture: boolean }>>();

  constructor(nodeType: number, nodeName: string, doc: MiniDoc | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }
  get parentElement(): MiniElement | null {
    return this.parentNode instanceof MiniElement ? this.parentNode : null;
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    if (!ref) {
      this.childNodes.push(child);
      return child;
    }
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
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

  addEventListener(type: string, fn: AnyListener, opt?: boolean | AddEventListenerOptions): void {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type) ?? [];
    if (!list.some((item) => item.fn === fn && item.capture === capture)) {
      list.push({ fn, capture });
      this.listeners.set(type, list);
    }
  }

  removeEventListener(
    type: string,
    fn: AnyListener,
    opt?: boolean | AddEventListenerOptions,
  ): void {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(text: string, doc: MiniDoc) {
    super(3, "#text", doc);
    this.data = text;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(v: string) {
    this.data = v;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = v;
  }
}

class MiniComment extends MiniNode {
  data: string;
  constructor(text: string, doc: MiniDoc) {
    super(8, "#comment", doc);
    this.data = text;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  href = "";
  download = "";
  files: File[] | null = null;
  isContentEditable = false;
  clickedCount = 0;

  constructor(tag: string, doc: MiniDoc, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ns === "http://www.w3.org/1999/xhtml" ? tag.toUpperCase() : tag, doc);
    this.tagName = ns === "http://www.w3.org/1999/xhtml" ? tag.toUpperCase() : tag;
    this.namespaceURI = ns;
  }

  get type(): string {
    return this.attrs.get("type") ?? "";
  }
  set type(v: string) {
    this.attrs.set("type", v);
  }
  get className(): string {
    return this.attrs.get("class") ?? "";
  }
  set className(v: string) {
    this.attrs.set("class", v);
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => (c instanceof MiniText || c instanceof MiniElement ? c.textContent : ""))
      .join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v.length > 0 && this.ownerDocument) {
      this.appendChild(this.ownerDocument.createTextNode(v));
    }
  }
  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === "value") this.value = str;
    if (name === "checked") this.checked = true;
    if (name === "disabled") this.disabled = true;
  }
  setAttributeNS(_ns: string, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "checked") this.checked = false;
    if (name === "disabled") this.disabled = false;
  }
  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
    const fn = getReactProps(this).onBlur;
    if (typeof fn === "function") (fn as () => void)();
  }
  click(): void {
    this.clickedCount += 1;
    if (this.disabled) return;
    const fn = getReactProps(this).onClick;
    if (typeof fn === "function") {
      callReactHandler(this, "onClick", {});
    }
  }
  findAll(pred: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (n: MiniNode) => {
      if (n instanceof MiniElement) {
        if (pred(n)) out.push(n);
        for (const c of n.childNodes) walk(c);
      }
    };
    walk(this);
    return out;
  }
  byTestId(id: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
}

class MiniDoc extends MiniNode {
  documentElement: MiniElement;
  head: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null;
  defaultView: MiniWindow;

  constructor(win: MiniWindow) {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.defaultView = win;
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
  }
  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this, ns);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }
  createComment(text: string): MiniComment {
    return new MiniComment(text, this);
  }
}

class MiniWindow extends MiniNode {
  document: MiniDoc;
  HTMLIFrameElement = class {};
  HTMLElement = MiniElement;
  Element = MiniElement;
  Node = MiniNode;
  Text = MiniText;
  constructor() {
    super(0, "#window", null);
    this.document = new MiniDoc(this);
  }
  addEventListener = super.addEventListener.bind(this);
  removeEventListener = super.removeEventListener.bind(this);
}

function getReactProps(el: MiniElement): Record<string, unknown> {
  const rec = el as unknown as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    if (k.startsWith("__reactProps$")) return rec[k] as Record<string, unknown>;
  }
  return {};
}

function callReactHandler(
  el: MiniElement,
  name: string,
  extra: Record<string, unknown> = {},
): { defaultPrevented: boolean } {
  const fn = getReactProps(el)[name];
  let defaultPrevented = false;
  if (typeof fn === "function") {
    const ev = {
      target: el,
      currentTarget: el,
      nativeEvent: extra.nativeEvent ?? { seq: Math.random() },
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault: () => {
        defaultPrevented = true;
      },
      stopPropagation: () => {},
      ...extra,
    };
    (fn as (e: unknown) => void)(ev);
  }
  return { defaultPrevented };
}

interface MemoryStorage extends Storage {
  setItemCalls: number;
  removeItemCalls: number;
  throwOnSet: boolean;
  throwOnRemove: boolean;
  data: Map<string, string>;
}

function createMemoryStorage(): MemoryStorage {
  const data = new Map<string, string>();
  const s: MemoryStorage = {
    data,
    setItemCalls: 0,
    removeItemCalls: 0,
    throwOnSet: false,
    throwOnRemove: false,
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(k: string) {
      return data.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(data.keys())[i] ?? null;
    },
    removeItem(k: string) {
      s.removeItemCalls += 1;
      if (s.throwOnRemove) throw new Error("removeItem failed");
      data.delete(k);
    },
    setItem(k: string, v: string) {
      s.setItemCalls += 1;
      if (s.throwOnSet) throw new Error("setItem failed");
      data.set(k, String(v));
    },
  };
  return s;
}

class FakeFileReader {
  static instances: FakeFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;
  constructor() {
    FakeFileReader.instances.push(this);
  }
  readAsText(_file: Blob, _enc?: string): void {}
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
}

const origGlobals = new Map<string, PropertyDescriptor | undefined>();
const mountedRoots: Root[] = [];

function setGlobal(name: string, value: unknown): void {
  if (!origGlobals.has(name)) {
    origGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  }
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function restoreGlobals(): void {
  for (const [name, desc] of origGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, name, desc);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  origGlobals.clear();
}

function mountPanel(props: Parameters<typeof LensOpticalCalibStudioPanel>[0]) {
  const win = new MiniWindow();
  const doc = win.document;
  setGlobal("window", win);
  setGlobal("document", doc);
  setGlobal("HTMLElement", MiniElement);
  setGlobal("Element", MiniElement);
  setGlobal("Node", MiniNode);
  setGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as HTMLElement);
  mountedRoots.push(root);
  act(() => {
    root.render(createElement(StrictMode, null, createElement(LensOpticalCalibStudioPanel, props)));
  });

  return {
    win,
    doc,
    container,
    rerender: (nextProps: Parameters<typeof LensOpticalCalibStudioPanel>[0]) => {
      act(() => {
        root.render(
          createElement(StrictMode, null, createElement(LensOpticalCalibStudioPanel, nextProps)),
        );
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
    },
  };
}

afterEach(() => {
  while (mountedRoots.length > 0) {
    try {
      const r = mountedRoots.pop();
      act(() => {
        r?.unmount();
      });
    } catch {}
  }
  FakeFileReader.instances = [];
  lensOpticalCalibActions.resetForTest(false);
  restoreGlobals();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Scenario 1: Optics math, hand-computed Brown-Conrady, inverse accuracy
// ---------------------------------------------------------------------------

describe("Issue #1343 シナリオ 1: 光学モデル・逆写像・6種実レンズ見本", () => {
  it("独立手計算 Brown-Conrady 順変換と k1/k2/k3 符号・p1/p2 非対称性・光学中心対称性", () => {
    const cfg = {
      k1: -0.22,
      k2: 0.06,
      k3: -0.015,
      p1: 0.012,
      p2: -0.008,
      principalOffsetXPct: 5,
      principalOffsetYPct: -3,
    };
    const x = 0.5;
    const y = 0.25;
    const u = x - 0.05;
    const v = y - -0.03;
    const r2 = u * u + v * v;
    const radial = 1 + cfg.k1 * r2 + cfg.k2 * r2 * r2 + cfg.k3 * r2 * r2 * r2;
    const expectedX = u * radial + 2 * cfg.p1 * u * v + cfg.p2 * (r2 + 2 * u * u) + 0.05;
    const expectedY = v * radial + cfg.p1 * (r2 + 2 * v * v) + 2 * cfg.p2 * u * v - 0.03;

    const actual = distortNormalizedPoint(x, y, cfg);
    expect(Math.abs(actual.x - expectedX)).toBeLessThan(1e-9);
    expect(Math.abs(actual.y - expectedY)).toBeLessThan(1e-9);

    // Individual radial term signs
    const p = { x: 0.6, y: 0.4 };
    const base = {
      k1: 0,
      k2: 0,
      k3: 0,
      p1: 0,
      p2: 0,
      principalOffsetXPct: 0,
      principalOffsetYPct: 0,
    };
    expect(distortNormalizedPoint(p.x, p.y, { ...base, k1: -0.2 }).x).toBeLessThan(p.x);
    expect(distortNormalizedPoint(p.x, p.y, { ...base, k1: 0.2 }).x).toBeGreaterThan(p.x);
    expect(distortNormalizedPoint(p.x, p.y, { ...base, k2: -0.2 }).x).toBeLessThan(p.x);
    expect(distortNormalizedPoint(p.x, p.y, { ...base, k3: 0.2 }).x).toBeGreaterThan(p.x);

    // Tangential p1/p2 asymmetry
    const p1Only = distortNormalizedPoint(0.5, 0.2, { ...base, p1: 0.05 });
    const p2Only = distortNormalizedPoint(0.5, 0.2, { ...base, p2: 0.05 });
    expect(p1Only.y - 0.2).toBeGreaterThan(p1Only.x - 0.5);
    expect(p2Only.x - 0.5).toBeGreaterThan(p2Only.y - 0.2);

    // All 6 presets roundtrip undistort(distort(p)) < 1e-6 on non-zero points
    expect(LENS_OPTICAL_PRESETS).toHaveLength(6);
    const pts = [
      { x: 0.5, y: 0.25 },
      { x: -0.6, y: 0.4 },
      { x: 0.8, y: -0.6 },
      { x: -0.9, y: -0.9 },
      { x: 0, y: 0.9 },
    ];
    for (const preset of LENS_OPTICAL_PRESETS) {
      for (const pt of pts) {
        const d = distortNormalizedPoint(pt.x, pt.y, preset.config);
        const inv = undistortNormalizedPointDetailed(d.x, d.y, preset.config);
        expect(inv.converged).toBe(true);
        expect(Math.hypot(inv.x - pt.x, inv.y - pt.y)).toBeLessThan(1e-6);
      }
    }

    // Flat reference exact zeros
    const flat = applyLensOpticalPreset("medium_flat_reference");
    const flatMetrics = computeLensOpticalMetrics(flat, 1920, 1080);
    expect(flatMetrics.maxEdgeDistortionPct).toBe(0);
    expect(flatMetrics.autoCropZoom).toBe(1.0);
    expect(flatMetrics.cornerFringePx).toBe(0);
    expect(flatMetrics.cornerEvGain).toBe(0);
    expect(flatMetrics.effectiveAspectRatio).toBeCloseTo(16 / 9, 6);

    // Preset signs & anamorphic desqueeze ratios
    expect(applyLensOpticalPreset("wide_24mm_arch").k1).toBeLessThan(0);
    expect(applyLensOpticalPreset("action_fisheye_barrel").k1).toBeLessThan(-0.3);
    expect(applyLensOpticalPreset("tele_85mm_pincushion").k1).toBeGreaterThan(0);
    expect(computeEffectiveAspectRatio(1920, 1080, 2.0)).toBeCloseTo(3.5556, 3);
    expect(computeEffectiveAspectRatio(1920, 1080, 1.33)).toBeCloseTo((16 / 9) * 1.33, 4);
    expect(computeEffectiveAspectRatio(1440, 1080, 1.5)).toBeCloseTo(2.0, 4);

    // Extreme singular / NaN input stays finite and clamped
    const extreme = undistortNormalizedPointDetailed(3.5, -3.5, {
      k1: -0.8,
      k2: -0.5,
      k3: -0.3,
      p1: 0.15,
      p2: -0.15,
      principalOffsetXPct: 20,
      principalOffsetYPct: -20,
    });
    expect(Number.isFinite(extreme.x)).toBe(true);
    expect(Number.isFinite(extreme.y)).toBe(true);
    const nanSafe = distortNormalizedPoint(Number.NaN, Number.POSITIVE_INFINITY, cfg);
    expect(nanSafe).toEqual({ x: 0, y: 0 });
  });
});

// ---------------------------------------------------------------------------
// Scenario 2: CA, Vignette, Auto-Crop monotonicity, SVG 3 figures
// ---------------------------------------------------------------------------

describe("Issue #1343 シナリオ 2: 倍率色収差・周辺光量・自動安全クロップ・SVG 3図", () => {
  it("色収差の符号・解像度追従、周辺光量中心固定・中間点・真円度、自動クロップ単調性", () => {
    const zeroCa = computeChromaticShiftMetrics(1920, 1080, { redScalePct: 0, blueScalePct: 0 });
    expect(zeroCa.cornerFringePx).toBe(0);
    const posCa = computeChromaticShiftMetrics(1920, 1080, {
      redScalePct: 1.0,
      blueScalePct: -1.0,
    });
    const negCa = computeChromaticShiftMetrics(1920, 1080, {
      redScalePct: -1.0,
      blueScalePct: 1.0,
    });
    const dblCa = computeChromaticShiftMetrics(3840, 2160, {
      redScalePct: 1.0,
      blueScalePct: -1.0,
    });
    expect(posCa.redCornerShiftPx).toBeCloseTo(-negCa.redCornerShiftPx, 8);
    expect(posCa.blueCornerShiftPx).toBeCloseTo(-negCa.blueCornerShiftPx, 8);
    expect(dblCa.cornerFringePx).toBeCloseTo(posCa.cornerFringePx * 2, 6);

    // Vignette
    const vigPos = { vignetteAmountPct: 50, vignetteMidpointPct: 50, vignetteRoundnessPct: 0 };
    const vigNeg = { vignetteAmountPct: -50, vignetteMidpointPct: 50, vignetteRoundnessPct: 0 };
    expect(computeVignetteGain(0, 0, vigPos, 16 / 9)).toBe(1);
    expect(computeVignetteGain(0, 0, vigNeg, 16 / 9)).toBe(1);
    expect(computeVignetteGain(1, 1, vigPos, 16 / 9)).toBeGreaterThan(1);
    expect(computeVignetteGain(1, 1, vigNeg, 16 / 9)).toBeLessThan(1);

    // Midpoint flattens center region
    const lowMid = computeVignetteGain(0.5, 0.5, { ...vigPos, vignetteMidpointPct: 10 }, 16 / 9);
    const highMid = computeVignetteGain(0.5, 0.5, { ...vigPos, vignetteMidpointPct: 90 }, 16 / 9);
    expect(highMid).toBeLessThan(lowMid);

    // Roundness alters edge gain ratio on 16:9
    const circEdgeX = computeVignetteGain(1, 0, { ...vigPos, vignetteRoundnessPct: 100 }, 16 / 9);
    const circEdgeY = computeVignetteGain(0, 1, { ...vigPos, vignetteRoundnessPct: 100 }, 16 / 9);
    const rectEdgeX = computeVignetteGain(1, 0, { ...vigPos, vignetteRoundnessPct: -100 }, 16 / 9);
    const rectEdgeY = computeVignetteGain(0, 1, { ...vigPos, vignetteRoundnessPct: -100 }, 16 / 9);
    expect(Math.abs(circEdgeX - circEdgeY)).toBeGreaterThan(Math.abs(rectEdgeX - rectEdgeY));

    // Auto-crop monotonicity + inscribed boundary containment
    const flat = createDefaultLensOpticalConfig();
    expect(computeAutoCropZoom(flat)).toBe(1.0);
    const z1 = computeAutoCropZoom({ ...flat, k1: -0.1 });
    const z2 = computeAutoCropZoom({ ...flat, k1: -0.3 });
    const z3 = computeAutoCropZoom({ ...flat, k1: -0.5 });
    expect(z2).toBeGreaterThan(z1);
    expect(z3).toBeGreaterThan(z2);

    const cfgCrop = { ...flat, k1: -0.35 };
    const zc = computeAutoCropZoom(cfgCrop);
    for (const pt of [
      { x: -1 / zc, y: -1 / zc },
      { x: 1 / zc, y: -1 / zc },
      { x: 0, y: 1 / zc },
      { x: 1 / zc, y: 0 },
    ]) {
      const back = undistortNormalizedPointDetailed(pt.x, pt.y, cfgCrop);
      expect(Math.abs(back.x)).toBeLessThanOrEqual(1.001);
      expect(Math.abs(back.y)).toBeLessThanOrEqual(1.001);
    }

    // Grid geometry flips curvature direction between barrel and pincushion
    const barrelGeo = buildDistortionGridGeometry({ ...flat, k1: -0.3 }, 224, 126);
    const pinGeo = buildDistortionGridGeometry({ ...flat, k1: 0.3 }, 224, 126);
    expect(barrelGeo.correctedLines[0]).not.toBe(pinGeo.correctedLines[0]);
    const curve = buildVignetteCurvePoints({ ...flat, vignetteAmountPct: 60 }, 16 / 9, 224, 78);
    expect(curve[0]?.ev).toBe(0);
    expect(curve[curve.length - 1]?.ev).toBeGreaterThan(0.5);
  });
});

// ---------------------------------------------------------------------------
// Scenario 3: Storage isolation, pollution keys 6 types, Undo/Redo, rollback
// ---------------------------------------------------------------------------

describe("Issue #1343 シナリオ 3: 保存分離・汚染キー6種・50段履歴・隔離・3点ロールバック", () => {
  it("可逆 scopeKey・50段境界・汚染キー6種完全往復・継承 localStorage", () => {
    const s1 = buildOpticalScopeKey("a:b", "c");
    const s2 = buildOpticalScopeKey("a", "b:c");
    expect(s1).not.toBe(s2);

    // Prototype-inherited localStorage support
    const mem = createMemoryStorage();
    const proto = Object.create(null);
    Object.defineProperty(proto, "localStorage", { value: mem, configurable: true });
    const origProto = Object.getPrototypeOf(globalThis);
    Object.setPrototypeOf(globalThis, proto);
    try {
      lensOpticalCalibActions.resetForTest(true);
      // Save all 6 pollution keys as projectId and verify 100% roundtrip
      for (const pk of FORBIDDEN_POLLUTION_KEYS) {
        const sk = buildOpticalScopeKey(pk, pk);
        const res = lensOpticalCalibActions.updateParam(sk, "k1", -0.25);
        expect(res.ok).toBe(true);
      }
      lensOpticalCalibActions.resetForTest(true);
      for (const pk of FORBIDDEN_POLLUTION_KEYS) {
        const sk = buildOpticalScopeKey(pk, pk);
        expect(getLensOpticalSnapshot(sk).config.k1).toBe(-0.25);
      }
      expect(({} as Record<string, unknown>).k1).toBeUndefined();

      // 50-step Undo/Redo cap & same-value no-op
      const hScope = buildOpticalScopeKey("hist-proj", "layer1");
      lensOpticalCalibActions.updateParam(hScope, "vignetteAmountPct", 0);
      const baseCalls = mem.setItemCalls;
      lensOpticalCalibActions.updateParam(hScope, "vignetteAmountPct", 0);
      expect(mem.setItemCalls).toBe(baseCalls);
      for (let i = 1; i <= 55; i += 1) {
        lensOpticalCalibActions.updateParam(hScope, "vignetteAmountPct", i);
      }
      expect(getLensOpticalSnapshot(hScope).undoCount).toBe(50);
      expect(lensOpticalCalibActions.undo(hScope).ok).toBe(true);
      expect(getLensOpticalSnapshot(hScope).config.vignetteAmountPct).toBe(54);
      expect(getLensOpticalSnapshot(hScope).redoCount).toBe(1);
      // New edit drops redo stack
      lensOpticalCalibActions.updateParam(hScope, "vignetteAmountPct", 77);
      expect(getLensOpticalSnapshot(hScope).redoCount).toBe(0);
    } finally {
      Object.setPrototypeOf(globalThis, origProto);
    }
  });

  it("単一スコープ隔離・重複 scopeKey・3点ロールバック（トップレベル解除失敗/単一解除失敗/書込失敗）", () => {
    const mem = createMemoryStorage();
    setGlobal("localStorage", mem);

    // Per-scope quarantine does not poison healthy scope
    const badScope = buildOpticalScopeKey("bad", "canvas");
    const goodScope = buildOpticalScopeKey("good", "canvas");
    mem.data.set(
      LENS_OPTICAL_CALIB_STORAGE_KEY,
      JSON.stringify({
        schema: LENS_OPTICAL_CALIB_STORAGE_SCHEMA,
        entries: [
          { scopeKey: badScope, config: { invalid: true } },
          {
            scopeKey: goodScope,
            config: applyLensOpticalPreset("wide_24mm_arch"),
            updatedAt: "2026-12-24T00:00:00.000Z",
          },
        ],
      }),
    );
    lensOpticalCalibActions.resetForTest(true);
    expect(getLensOpticalSnapshot(badScope).quarantined).toBe(true);
    expect(getLensOpticalSnapshot(goodScope).quarantined).toBe(false);
    // Blocked write on quarantined scope
    expect(lensOpticalCalibActions.updateParam(badScope, "k1", -0.1).ok).toBe(false);
    // Healthy scope remains writable and keeps quarantined entry intact
    expect(lensOpticalCalibActions.updateParam(goodScope, "k1", -0.22).ok).toBe(true);
    expect(mem.data.get(LENS_OPTICAL_CALIB_STORAGE_KEY)).toContain("__quarantined");

    // Failed clearScopeQuarantine performs full 3-point rollback (including lastError === null)
    expect(getLensOpticalStoreMeta().lastError).toBeNull();
    mem.throwOnSet = true;
    const clearFail = lensOpticalCalibActions.clearScopeQuarantine(badScope);
    expect(clearFail.ok).toBe(false);
    expect(getLensOpticalSnapshot(badScope).quarantined).toBe(true);
    expect(getLensOpticalStoreMeta().lastError).toBeNull();
    mem.throwOnSet = false;

    // Mixed normal/quarantine entry keys are detected and quarantined
    const mixedScope = buildOpticalScopeKey("mixed", "canvas");
    const badQScope = buildOpticalScopeKey("bad-q", "canvas");
    mem.data.set(
      LENS_OPTICAL_CALIB_STORAGE_KEY,
      JSON.stringify({
        schema: LENS_OPTICAL_CALIB_STORAGE_SCHEMA,
        entries: [
          {
            scopeKey: mixedScope,
            config: createDefaultLensOpticalConfig(),
            updatedAt: "2026-12-24T00:00:00.000Z",
            raw: "extra",
            reason: "extra",
          },
          {
            scopeKey: badQScope,
            __quarantined: true,
            raw: {},
            config: {},
            updatedAt: "2026-12-24T00:00:00.000Z",
          },
        ],
      }),
    );
    lensOpticalCalibActions.resetForTest(true);
    expect(getLensOpticalSnapshot(mixedScope).quarantined).toBe(true);
    expect(getLensOpticalSnapshot(badQScope).quarantined).toBe(true);

    // Unknown top-level envelope key triggers top-level corruption mode
    mem.data.set(
      LENS_OPTICAL_CALIB_STORAGE_KEY,
      JSON.stringify({
        schema: LENS_OPTICAL_CALIB_STORAGE_SCHEMA,
        entries: [],
        unknownKey: true,
      }),
    );
    hydrateLensOpticalFromStorage();
    expect(getLensOpticalStoreMeta().storageCorrupted).toBe(true);

    // Duplicate scopeKey triggers top-level corruption mode
    mem.data.set(
      LENS_OPTICAL_CALIB_STORAGE_KEY,
      JSON.stringify({
        schema: LENS_OPTICAL_CALIB_STORAGE_SCHEMA,
        entries: [
          {
            scopeKey: goodScope,
            config: createDefaultLensOpticalConfig(),
            updatedAt: "2026-12-24T00:00:00.000Z",
          },
          {
            scopeKey: goodScope,
            config: createDefaultLensOpticalConfig(),
            updatedAt: "2026-12-24T00:00:00.000Z",
          },
        ],
      }),
    );
    hydrateLensOpticalFromStorage();
    expect(getLensOpticalStoreMeta().storageCorrupted).toBe(true);
    const prevTopErr = getLensOpticalStoreMeta().lastError;

    // Failed clearTopLevelCorruption rolls back all 3 points (including exact previous lastError)
    mem.throwOnRemove = true;
    expect(lensOpticalCalibActions.clearTopLevelCorruption().ok).toBe(false);
    expect(getLensOpticalStoreMeta().storageCorrupted).toBe(true);
    expect(getLensOpticalStoreMeta().lastError).toBe(prevTopErr);
    mem.throwOnRemove = false;
    expect(lensOpticalCalibActions.clearTopLevelCorruption().ok).toBe(true);
    expect(getLensOpticalStoreMeta().storageCorrupted).toBe(false);
    expect(getLensOpticalStoreMeta().lastError).toBeNull();

    // Write failure rolls back memory, history, AND lastError on updateParam / undo / redo
    expect(lensOpticalCalibActions.updateParam(goodScope, "vignetteAmountPct", 12).ok).toBe(true);
    expect(lensOpticalCalibActions.updateParam(goodScope, "vignetteAmountPct", 24).ok).toBe(true);
    expect(lensOpticalCalibActions.undo(goodScope).ok).toBe(true);
    expect(getLensOpticalStoreMeta().lastError).toBeNull();
    mem.throwOnSet = true;
    expect(lensOpticalCalibActions.updateParam(goodScope, "vignetteAmountPct", 88).ok).toBe(false);
    expect(getLensOpticalSnapshot(goodScope).config.vignetteAmountPct).toBe(12);
    expect(getLensOpticalSnapshot(goodScope).undoCount).toBe(1);
    expect(getLensOpticalSnapshot(goodScope).redoCount).toBe(1);
    expect(getLensOpticalStoreMeta().lastError).toBeNull();
    expect(lensOpticalCalibActions.undo(goodScope).ok).toBe(false);
    expect(getLensOpticalSnapshot(goodScope).config.vignetteAmountPct).toBe(12);
    expect(getLensOpticalStoreMeta().lastError).toBeNull();
    expect(lensOpticalCalibActions.redo(goodScope).ok).toBe(false);
    expect(getLensOpticalSnapshot(goodScope).config.vignetteAmountPct).toBe(12);
    expect(getLensOpticalStoreMeta().lastError).toBeNull();
    mem.throwOnSet = false;

    // Pre-write 4 MiB aggregate cap triggers 3-point rollback without calling setItem
    const bigScope = buildOpticalScopeKey("big-pad", "canvas");
    mem.data.set(
      LENS_OPTICAL_CALIB_STORAGE_KEY,
      JSON.stringify({
        schema: LENS_OPTICAL_CALIB_STORAGE_SCHEMA,
        entries: [
          {
            scopeKey: bigScope,
            __quarantined: true,
            raw: "x".repeat(LENS_OPTICAL_MAX_STORAGE_BYTES - 600),
            reason: "size-test",
          },
          {
            scopeKey: goodScope,
            config: createDefaultLensOpticalConfig(),
            updatedAt: "2026-12-24T00:00:00.000Z",
          },
        ],
      }),
    );
    lensOpticalCalibActions.resetForTest(true);
    expect(getLensOpticalStoreMeta().storageCorrupted).toBe(false);
    const callsBeforeCap = mem.setItemCalls;
    const capRes = lensOpticalCalibActions.updateLabel(goodScope, "a".repeat(80));
    expect(capRes.ok).toBe(true); // ASCII 80B fits under 4 MiB
    expect(mem.setItemCalls).toBe(callsBeforeCap + 1);
    const callsBeforeOver = mem.setItemCalls;
    // 80 3-byte Japanese chars (+160 UTF-8 bytes) pushes total past 4 MiB pre-write check
    const overRes = lensOpticalCalibActions.updateLabel(goodScope, "長".repeat(80));
    expect(overRes.ok).toBe(false);
    expect(mem.setItemCalls).toBe(callsBeforeOver);
    expect(getLensOpticalSnapshot(goodScope).config.label).toBe("a".repeat(80));
    expect(getLensOpticalStoreMeta().lastError).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Scenario 4: Strict JSON, CSV, Markdown, SVG, DOM / FileReader / Modal / Escape
// ---------------------------------------------------------------------------

describe("Issue #1343 シナリオ 4: 厳格 JSON・4形式書き出し・実 DOM/StrictMode 防御", () => {
  it("JSON UTF-8 境界（BOM 3B 込み）・短縮エスケープ・制御文字・重複キー・汚染キー・オーバーフロー拒否", () => {
    expect(scanStrictLensCalibJson("", { maxBytes: 100, maxNodes: 10, maxDepth: 4 }).ok).toBe(
      false,
    );
    expect(
      scanStrictLensCalibJson("\uFEFF   ", { maxBytes: 100, maxNodes: 10, maxDepth: 4 }).ok,
    ).toBe(false);
    expect(
      scanStrictLensCalibJson('{"a\\nb":1}', { maxBytes: 100, maxNodes: 10, maxDepth: 4 }).ok,
    ).toBe(false);
    expect(
      scanStrictLensCalibJson('{"a":1,"a":2}', { maxBytes: 100, maxNodes: 10, maxDepth: 4 }).ok,
    ).toBe(false);
    expect(
      scanStrictLensCalibJson('{"__proto__":{}}', { maxBytes: 100, maxNodes: 10, maxDepth: 4 }).ok,
    ).toBe(false);
    expect(
      scanStrictLensCalibJson('{"__quarantined":true}', {
        maxBytes: 100,
        maxNodes: 10,
        maxDepth: 4,
      }).ok,
    ).toBe(false);
    expect(
      scanStrictLensCalibJson('{"n":1e309}', { maxBytes: 100, maxNodes: 10, maxDepth: 4 }).ok,
    ).toBe(false);
    expect(
      scanStrictLensCalibJson('{"n":-1e309}', { maxBytes: 100, maxNodes: 10, maxDepth: 4 }).ok,
    ).toBe(false);
    expect(
      scanStrictLensCalibJson('{"x":"\\uD800"}', { maxBytes: 100, maxNodes: 10, maxDepth: 4 }).ok,
    ).toBe(false);

    expect(scanStrictLensCalibJson(null, { maxBytes: 100, maxNodes: 10, maxDepth: 4 }).ok).toBe(
      false,
    );
    expect(
      scanStrictLensCalibJson('{"a":1,"\\u0061":2}', { maxBytes: 100, maxNodes: 10, maxDepth: 4 })
        .ok,
    ).toBe(false);
    expect(
      scanStrictLensCalibJson('{"\\u005f_quarantined":true}', {
        maxBytes: 100,
        maxNodes: 10,
        maxDepth: 4,
      }).ok,
    ).toBe(false);

    // Exact 1 MiB boundary WITH 3-byte BOM
    const validBase = JSON.stringify({
      schema: LENS_OPTICAL_CALIB_PACK_SCHEMA,
      exportedAtIso: "2026-12-24T00:00:00.000Z",
      canvasWidth: 1920,
      canvasHeight: 1080,
      config: createDefaultLensOpticalConfig(),
    });
    const padExact = LENS_OPTICAL_MAX_PACK_BYTES - utf8ByteLength(validBase);
    expect(parseAndValidateOpticalPackJson(validBase + " ".repeat(padExact)).ok).toBe(true);
    expect(
      parseAndValidateOpticalPackJson(`\uFEFF${validBase}${" ".repeat(padExact - 2)}`).ok,
    ).toBe(false);
    expect(
      parseAndValidateOpticalPackJson(`\uFEFF${validBase}${" ".repeat(padExact - 3)}`).ok,
    ).toBe(true);

    // Depth 16 WITH scalar leaf ACCEPTED, depth 17 REJECTED
    const depth16 = `${"[".repeat(LENS_OPTICAL_MAX_PACK_DEPTH)}1${"]".repeat(LENS_OPTICAL_MAX_PACK_DEPTH)}`;
    expect(
      scanStrictLensCalibJson(depth16, {
        maxBytes: LENS_OPTICAL_MAX_PACK_BYTES,
        maxNodes: LENS_OPTICAL_MAX_PACK_NODES,
        maxDepth: LENS_OPTICAL_MAX_PACK_DEPTH,
      }).ok,
    ).toBe(true);
    const tooDeep = `${"[".repeat(LENS_OPTICAL_MAX_PACK_DEPTH + 1)}1${"]".repeat(LENS_OPTICAL_MAX_PACK_DEPTH + 1)}`;
    expect(
      scanStrictLensCalibJson(tooDeep, {
        maxBytes: LENS_OPTICAL_MAX_PACK_BYTES,
        maxNodes: LENS_OPTICAL_MAX_PACK_NODES,
        maxDepth: LENS_OPTICAL_MAX_PACK_DEPTH,
      }).ok,
    ).toBe(false);
    // Node boundary: 10,000 accepted (1 root array + 9,999 numbers), 10,001 rejected
    const nodesExact = `[${Array(9999).fill("0").join(",")}]`;
    const nodesOver = `[${Array(10000).fill("0").join(",")}]`;
    expect(
      scanStrictLensCalibJson(nodesExact, {
        maxBytes: LENS_OPTICAL_MAX_PACK_BYTES,
        maxNodes: LENS_OPTICAL_MAX_PACK_NODES,
        maxDepth: LENS_OPTICAL_MAX_PACK_DEPTH,
      }).ok,
    ).toBe(true);
    expect(
      scanStrictLensCalibJson(nodesOver, {
        maxBytes: LENS_OPTICAL_MAX_PACK_BYTES,
        maxNodes: LENS_OPTICAL_MAX_PACK_NODES,
        maxDepth: LENS_OPTICAL_MAX_PACK_DEPTH,
      }).ok,
    ).toBe(false);
    // Label control char rejected before trim()
    expect(
      parseAndValidateOpticalPackJson(
        JSON.stringify({
          schema: LENS_OPTICAL_CALIB_PACK_SCHEMA,
          exportedAtIso: "2026-12-24T00:00:00.000Z",
          canvasWidth: 1920,
          canvasHeight: 1080,
          config: { ...createDefaultLensOpticalConfig(), label: "\u0007安全" },
        }),
      ).ok,
    ).toBe(false);
    expect(LENS_OPTICAL_MAX_STORAGE_BYTES).toBe(4 * LENS_OPTICAL_MAX_PACK_BYTES);
    expect(LENS_OPTICAL_MAX_STORAGE_NODES).toBe(100_000);
  });

  it("CSV・Markdown・SVG の全サニタイズと HEX 解決出力", () => {
    // CSV
    expect(sanitizeCsvCell(-0.18)).toBe("-0.18");
    expect(sanitizeCsvCell("-12.5")).toBe("-12.5");
    expect(sanitizeCsvCell("\u3000=SUM(A1)")).toMatch(/^'/);
    expect(sanitizeCsvCell("\u3000\t")).toMatch(/^'/);
    expect(sanitizeCsvCell("\u00A0\tfoo")).toMatch(/^'/);
    expect(sanitizeCsvCell("\u3000\rfoo")).toMatch(/^'/);
    expect(sanitizeCsvCell("\t=cmd")).toMatch(/^'/);
    expect(sanitizeCsvCell("\t")).toBe("'");
    expect(sanitizeCsvCell("https://example.com/a v1.0 1/2")).toBe(
      "https://example.com/a v1.0 1/2",
    );
    expect(sanitizeCsvCell("/Users/alice/secret.png v1.0")).toBe("[ローカルパス除去] v1.0");
    expect(sanitizeCsvCell("file:///tmp/x.json 1/2")).toBe("[ローカルパス除去] 1/2");
    const csvRes = exportOpticalCalibCsv(applyLensOpticalPreset("wide_24mm_arch"));
    expect(csvRes.ok).toBe(true);
    if (csvRes.ok) {
      expect(csvRes.value.startsWith("\uFEFF")).toBe(true);
      expect(csvRes.value.slice(1)).not.toContain("\uFEFF");
    }

    // Markdown (surrogate bypass + C0/C1 + double entity + < escape)
    expect(sanitizeMarkdownText("java&tab;script:alert(1)").ok).toBe(false);
    expect(sanitizeMarkdownText("java&#xD800;script:alert(1)").ok).toBe(false);
    expect(sanitizeMarkdownText("java&#57343;script:alert(1)").ok).toBe(false);
    expect(sanitizeMarkdownText("&#106;avascript:alert(1)").ok).toBe(false);
    expect(sanitizeMarkdownText("java&#1;script:alert(1)").ok).toBe(false);
    expect(sanitizeMarkdownText("&amp;amp;amp;amp;amp;amp;amp;amp;amp;").ok).toBe(false);
    const mdTag = sanitizeMarkdownText("<img src=x>");
    expect(mdTag.ok).toBe(true);
    if (mdTag.ok) {
      expect(mdTag.value).toContain("\\<img");
      expect(mdTag.value).toContain("\\>");
    }
    const mdOk = exportOpticalCalibMarkdown(applyLensOpticalPreset("cinema_anamorphic_2x"));
    expect(mdOk.ok).toBe(true);

    // SVG
    const svgRes = exportOpticalCalibSvg(
      applyLensOpticalPreset("action_fisheye_barrel"),
      DARK_OPTICAL_SVG_PALETTE,
    );
    expect(svgRes.ok).toBe(true);
    if (svgRes.ok) {
      expect(svgRes.value).not.toContain("var(--");
      expect(svgRes.value).toContain("#141518");
      const withoutXmlns = svgRes.value.replaceAll("http://www.w3.org/2000/svg", "");
      expect(withoutXmlns).not.toMatch(/https?:\/\//i);
    }
    const svgLight = exportOpticalCalibSvg(
      applyLensOpticalPreset("medium_flat_reference"),
      LIGHT_OPTICAL_SVG_PALETTE,
    );
    expect(svgLight.ok).toBe(true);
    if (svgLight.ok) expect(svgLight.value).toContain("#eef1f6");
  });

  it("実 DOM + React 19 StrictMode: 初期折りたたみ書込0回・隔離バナー可視・LIFO Escape・FileReader 遅着無視・Blob 3点検証・確認モーダル単回実行", () => {
    const mem = createMemoryStorage();
    setGlobal("localStorage", mem);
    setGlobal("FileReader", FakeFileReader);
    // Capture REAL native URL constructor BEFORE replacing globalThis.URL
    const NativeURL = globalThis.URL;
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    let nextFakeBlobUrl: string | null = null;
    const UrlMock = Object.assign(
      function (this: unknown, input: string) {
        return new NativeURL(input);
      },
      {
        createObjectURL: () => {
          const u = nextFakeBlobUrl ?? `blob:http://localhost/test-${createdUrls.length + 1}`;
          createdUrls.push(u);
          return u;
        },
        revokeObjectURL: (u: string) => {
          revokedUrls.push(u);
        },
      },
    );
    setGlobal("URL", UrlMock);

    // 1. Collapsed initial mount performs 0 setItem / 0 removeItem
    lensOpticalCalibActions.resetForTest(false);
    const h = mountPanel({
      scopeKey: "dom-proj",
      canvasWidth: 1920,
      canvasHeight: 1080,
      defaultOpen: false,
    });
    expect(mem.setItemCalls).toBe(0);
    expect(mem.removeItemCalls).toBe(0);
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // 2. Expand studio, click preset, check metrics & blur clearing alert
    const toggle = h.container.byTestId("lens-optical-calib-toggle");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    act(() => {
      toggle?.click();
    });
    expect(h.container.byTestId("lens-optical-calib-body")).not.toBeNull();

    act(() => {
      h.container.byTestId("lens-optical-preset-cinema_anamorphic_2x")?.click();
    });
    expect(h.container.byTestId("metric-effective-aspect")?.textContent).toContain("3.56:1");
    expect(h.container.byTestId("lens-optical-calib-status")?.getAttribute("role")).toBe("status");

    // 3. Export all 4 formats -> valid blob URLs + role="status" + anchor removed + invalid blob rejected
    for (const fmt of ["json", "csv", "markdown", "svg"] as const) {
      act(() => {
        h.container.byTestId(`lens-optical-export-${fmt}-btn`)?.click();
      });
      expect(h.container.byTestId("lens-optical-calib-status")?.getAttribute("role")).toBe(
        "status",
      );
      expect(h.container.byTestId("lens-optical-calib-alert")).toBeNull();
    }
    expect(createdUrls).toHaveLength(4);
    expect(revokedUrls).toHaveLength(0); // still pending until grace timer or unmount
    expect(h.doc.body.findAll((el) => el.tagName === "A")).toHaveLength(0);

    // Invalid blob URL is rejected with role="alert" and suppresses success status
    nextFakeBlobUrl = "https://evil.example/not-a-blob";
    act(() => {
      h.container.byTestId("lens-optical-export-json-btn")?.click();
    });
    expect(h.container.byTestId("lens-optical-calib-alert")?.getAttribute("role")).toBe("alert");
    expect(h.container.byTestId("lens-optical-calib-status")).toBeNull();
    nextFakeBlobUrl = null;

    // 3b. Numeric input draft preservation, onBlur restore clearing alert, Escape cancel, IME passthrough
    const k1Input = h.container.byTestId("lens-optical-input-k1");
    expect(k1Input).not.toBeNull();
    if (k1Input) {
      const origK1 = k1Input.value;
      act(() => {
        k1Input.focus();
        callReactHandler(k1Input, "onChange", { target: { value: "-" } });
      });
      expect(k1Input.value).toBe("-");
      // IME composing Escape does not discard draft
      act(() => {
        callReactHandler(k1Input, "onKeyDown", { key: "Escape", isComposing: true });
      });
      expect(k1Input.value).toBe("-");
      // Invalid value blur restores original and clears stale alert
      act(() => {
        callReactHandler(k1Input, "onChange", { target: { value: "9.99" } });
      });
      act(() => {
        k1Input.blur();
      });
      expect(k1Input.value).toBe(origK1);
      expect(h.container.byTestId("lens-optical-calib-alert")).toBeNull();
      // Valid value commit via onBlur (separate event turn)
      act(() => {
        k1Input.focus();
        callReactHandler(k1Input, "onChange", { target: { value: "-0.25" } });
      });
      act(() => {
        k1Input.blur();
      });
      expect(k1Input.value).toBe("-0.250");
      // Normal Escape discards draft without committing
      act(() => {
        k1Input.focus();
        callReactHandler(k1Input, "onChange", { target: { value: "0.40" } });
      });
      act(() => {
        callReactHandler(k1Input, "onKeyDown", { key: "Escape", isComposing: false });
      });
      expect(k1Input.value).toBe("-0.250");
    }

    // 3c. Toggle button blocks repeat/IME/modifier activation keys
    expect(toggle).not.toBeNull();
    if (toggle) {
      const toggleKeyRes = callReactHandler(toggle, "onKeyDown", {
        key: "Enter",
        repeat: true,
        isComposing: false,
      });
      expect(toggleKeyRes.defaultPrevented).toBe(true);
      const ctrlSRes = callReactHandler(toggle, "onKeyDown", {
        key: "s",
        ctrlKey: true,
        isComposing: false,
      });
      expect(ctrlSRes.defaultPrevented).toBe(false);
    }

    // 3d. Scope switch syncs numeric drafts immediately
    h.rerender({
      scopeKey: "dom-proj-other",
      canvasWidth: 1920,
      canvasHeight: 1080,
      defaultOpen: true,
    });
    expect(h.container.byTestId("lens-optical-input-k1")?.value).toBe("0.000");
    h.rerender({
      scopeKey: "dom-proj",
      canvasWidth: 1920,
      canvasHeight: 1080,
      defaultOpen: true,
    });
    expect(h.container.byTestId("lens-optical-input-k1")?.value).toBe("-0.250");

    // 3e. Disabled state disables export buttons too
    h.rerender({
      scopeKey: "dom-proj",
      canvasWidth: 1920,
      canvasHeight: 1080,
      disabled: true,
      defaultOpen: true,
    });
    expect(h.container.byTestId("lens-optical-export-json-btn")?.disabled).toBe(true);
    h.rerender({
      scopeKey: "dom-proj",
      canvasWidth: 1920,
      canvasHeight: 1080,
      disabled: false,
      defaultOpen: true,
    });

    // 4. Confirm modal: double click with distinct nativeEvents executes ONCE; cancel leaves state unchanged
    const beforeRestoreCalls = mem.setItemCalls;
    act(() => {
      h.container.byTestId("lens-optical-calib-restore-defaults-btn")?.click();
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    // Cancel via LIFO Escape
    const outerEsc = vi.fn();
    const unregisterOuter = registerModalEscapeHandler(outerEsc);
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(outerEsc).toHaveBeenCalledTimes(1);
    unregisterOuter();
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(h.container.byTestId("lens-optical-calib-confirm-modal")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(mem.setItemCalls).toBe(beforeRestoreCalls);

    // Re-open and double-click with distinct nativeEvents
    act(() => {
      h.container.byTestId("lens-optical-calib-restore-defaults-btn")?.click();
    });
    const okBtn = h.container.byTestId("lens-optical-calib-confirm-ok-btn");
    expect(okBtn).not.toBeNull();
    if (okBtn) {
      act(() => {
        callReactHandler(okBtn, "onClick", { nativeEvent: { seq: 1 } });
        callReactHandler(okBtn, "onClick", { nativeEvent: { seq: 2 } });
      });
    }
    expect(mem.setItemCalls).toBe(beforeRestoreCalls + 1);

    // 4b. Confirm modal failure rollback re-issues token for retry
    act(() => {
      h.container.byTestId("lens-optical-preset-wide_24mm_arch")?.click();
    });
    act(() => {
      h.container.byTestId("lens-optical-calib-restore-defaults-btn")?.click();
    });
    mem.throwOnSet = true;
    const retryOkBtn1 = h.container.byTestId("lens-optical-calib-confirm-ok-btn");
    if (retryOkBtn1) {
      act(() => {
        callReactHandler(retryOkBtn1, "onClick", { nativeEvent: { seq: 10 } });
      });
    }
    expect(h.container.byTestId("lens-optical-calib-confirm-modal")).not.toBeNull();
    expect(h.container.byTestId("lens-optical-calib-alert")?.getAttribute("role")).toBe("alert");
    mem.throwOnSet = false;
    const retryOkBtn2 = h.container.byTestId("lens-optical-calib-confirm-ok-btn");
    if (retryOkBtn2) {
      act(() => {
        callReactHandler(retryOkBtn2, "onClick", { nativeEvent: { seq: 11 } });
      });
    }
    expect(h.container.byTestId("lens-optical-calib-confirm-modal")).toBeNull();

    // 5. FileReader race: start A, then select 0B file B -> A late onload ignored!
    const fileInput = h.container.byTestId("lens-optical-import-file-input");
    expect(fileInput).not.toBeNull();
    if (fileInput) {
      const validJson = exportOpticalCalibJson(applyLensOpticalPreset("tele_85mm_pincushion"));
      if (!validJson.ok) throw new Error("json export failed");
      const fileA = new File([validJson.value], "a.json", { type: "application/json" });
      act(() => {
        fileInput.files = [fileA];
        callReactHandler(fileInput, "onChange", {});
      });
      const readerA = FakeFileReader.instances[0];
      expect(readerA).toBeDefined();
      const emptyFile = new File([], "empty.json", { type: "application/json" });
      act(() => {
        fileInput.files = [emptyFile];
        callReactHandler(fileInput, "onChange", {});
      });
      expect(readerA?.aborted).toBe(true);
      // Simulate late onload of A
      if (readerA) {
        readerA.result = validJson.value;
        act(() => {
          readerA.onload?.();
        });
      }
      expect(h.container.byTestId("lens-optical-calib-confirm-modal")).toBeNull();
      expect(h.container.byTestId("lens-optical-calib-alert")?.getAttribute("role")).toBe("alert");
    }

    // 5b. Protection transition mid-FileReader aborts reader & blocks late onload
    if (fileInput) {
      const validJson = exportOpticalCalibJson(applyLensOpticalPreset("wide_24mm_arch"));
      if (!validJson.ok) throw new Error("json export failed");
      const fileC = new File([validJson.value], "c.json", { type: "application/json" });
      act(() => {
        fileInput.files = [fileC];
        callReactHandler(fileInput, "onChange", {});
      });
      const readerC = FakeFileReader.instances[FakeFileReader.instances.length - 1];
      const skProt = buildOpticalScopeKey("dom-proj", "optical-calib");
      mem.data.set(
        LENS_OPTICAL_CALIB_STORAGE_KEY,
        JSON.stringify({
          schema: LENS_OPTICAL_CALIB_STORAGE_SCHEMA,
          entries: [{ scopeKey: skProt, config: { broken: true } }],
        }),
      );
      act(() => {
        lensOpticalCalibActions.resetForTest(true);
      });
      expect(readerC?.aborted).toBe(true);
      if (readerC) {
        readerC.result = validJson.value;
        act(() => {
          readerC.onload?.();
        });
      }
      expect(h.container.byTestId("lens-optical-calib-confirm-modal")).toBeNull();
    }

    // 6. Collapse while quarantined keeps alert banner & recovery modal visible
    const sk = buildOpticalScopeKey("dom-proj", "optical-calib");
    mem.data.set(
      LENS_OPTICAL_CALIB_STORAGE_KEY,
      JSON.stringify({
        schema: LENS_OPTICAL_CALIB_STORAGE_SCHEMA,
        entries: [{ scopeKey: sk, config: { broken: true } }],
      }),
    );
    act(() => {
      lensOpticalCalibActions.resetForTest(true);
    });
    // Collapse panel
    act(() => {
      toggle?.click();
    });
    expect(h.container.byTestId("lens-optical-calib-body")).toBeNull();
    expect(h.container.byTestId("lens-optical-calib-alert")?.getAttribute("role")).toBe("alert");
    act(() => {
      h.container.byTestId("lens-optical-calib-clear-protection-btn")?.click();
    });
    expect(h.container.byTestId("lens-optical-calib-confirm-modal")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    h.unmount();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(revokedUrls.length).toBe(createdUrls.length);
  });

  it("テーマ衛生検査（ハードコード色・rgba・10px未満・小数px・禁止opacity・truncate・maxLength・white/black・reset testid ゼロ）", () => {
    const panelSrc = readFileSync(
      resolve(__dirname, "../features/photo/LensOpticalCalibStudioPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toContain("rgba(");
    expect(panelSrc).not.toMatch(/text-\[(?:[0-9]|9\.\d+)px\]/);
    expect(panelSrc).not.toMatch(/text-\[\d+\.\d+px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelSrc).not.toMatch(/\bopacity-(?:30|40|45|50|60|70|80|95)\b/);
    expect(panelSrc).not.toMatch(/\btruncate\b/);
    expect(panelSrc).not.toContain("maxLength=");
    expect(panelSrc).not.toMatch(/\b(?:bg|border|text)-(?:white|black)\b/);
    expect(panelSrc).not.toContain('window.addEventListener("keydown"');
    expect(panelSrc).not.toMatch(/data-testid="[^"]*reset[^"]*"/);
    expect(panelSrc).not.toMatch(/リセット|初期化|重複時/);
    expect(panelSrc).not.toContain("Brown-Conrady");
    expect(panelSrc).toContain("useId(");
    expect(panelSrc).toContain("break-words");
  });
});
