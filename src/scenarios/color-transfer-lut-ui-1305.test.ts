import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { ColorTransferLutPanel } from "../features/color/ColorTransferLutPanel";
import {
  applyColorTransferToRgbaBuffer,
  applyCompiledTransferToLab,
  applyCompiledTransferToSrgb,
  applyLut3dTetrahedralToRgba,
  buildRgbSliceVectors,
  COLOR_TRANSFER_REFERENCES,
  COLOR_TRANSFER_SCHEMA,
  compileColorTransferTransform,
  compositeSplitWipePreview,
  computeDeltaE76,
  computeFrameDeltaEMetrics,
  computeLabStatsFromLabSamples,
  computeLabStatsFromRgba,
  createDefaultColorTransferConfig,
  distillColorTransferLut,
  exportRgbSliceSvgMarkup,
  exportTransferPackToJson,
  exportTransferReportToCsv,
  exportTransferReportToMarkdown,
  jacobiEigen3x3,
  labToSrgbFloat,
  parseStrictCube3dLut,
  parseStrictJsonText,
  parseStrictTransferJsonPack,
  SINGLE_PACK_MAX_NODES,
  SINGLE_PACK_MAX_UTF8_BYTES,
  sampleLut3dTetrahedral,
  sanitizeCsvCell,
  sanitizeCubeTitle,
  serializeColorTransferCube,
  srgbFloatToLab,
  stripLocalPaths,
  utf8ByteLength,
} from "../features/color/colorTransferLutEngine";
import {
  COLOR_TRANSFER_STORAGE_KEY,
  colorTransferActions,
  getColorTransferBucket,
  MAX_UNDO_DEPTH,
  normalizeNamespaceKey,
  STORAGE_MAX_UTF8_BYTES,
} from "../features/color/colorTransferLutStore";
import {
  buildStudioLutTestPlate,
  type ParsedLut,
  sampleLut3d,
} from "../features/color/lutCubeEngine";

// ---------------------------------------------------------------------------
// Zero-dependency MiniDom harness for real React 19 createRoot + <StrictMode>
// ---------------------------------------------------------------------------

interface ListenerEntry {
  fn: (ev: unknown) => void;
  capture: boolean;
}

class MiniNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: MiniDocument | null;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  private listeners = new Map<string, ListenerEntry[]>();

  constructor(nodeType: number, nodeName: string, doc: MiniDocument | null) {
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
    child.parentNode = this;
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
  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type) ?? [];
    if (!list.some((item) => item.fn === fn && item.capture === capture)) {
      list.push({ fn, capture });
      this.listeners.set(type, list);
    }
  }
  removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(rawEv: Record<string, unknown>): boolean {
    const type = String(rawEv.type ?? "");
    const ev: Record<string, unknown> = {
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        ev.defaultPrevented = true;
      },
      stopPropagation() {
        ev.propagationStopped = true;
      },
      ...rawEv,
      target: rawEv.target ?? this,
      currentTarget: this,
    };
    const list = [...(this.listeners.get(type) ?? [])];
    for (const item of list) item.fn(ev);
    return !ev.defaultPrevented;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(new MiniText(v, this.ownerDocument));
  }
  contains(node: MiniNode | null): boolean {
    let cur: MiniNode | null = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(text: string, doc: MiniDocument | null) {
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
  constructor(text: string, doc: MiniDocument | null) {
    super(8, "#comment", doc);
    this.data = text;
  }
  get textContent(): string {
    return "";
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  files: File[] | null = null;
  type = "";
  width = 0;
  height = 0;
  href = "";
  download = "";
  namespaceURI: string | null = null;
  dataset: Record<string, string> = {};

  constructor(tag: string, doc: MiniDocument | null, ns: string | null = null) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }
  setAttribute(name: string, val: string) {
    const s = String(val);
    this.attributes.set(name, s);
    if (name === "value") this.value = s;
    if (name === "disabled") this.disabled = true;
    if (name === "type") this.type = s;
    if (name === "data-theme") this.dataset.theme = s;
  }
  setAttributeNS(_ns: string | null, name: string, val: string) {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "data-theme") delete this.dataset.theme;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(v: string) {
    this.attributes.set("class", v);
  }
  getContext(_type: string) {
    return {
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: () => {},
    };
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
  click() {
    if (this.disabled) return;
    if (this.ownerDocument?.onAnchorClick && this.tagName === "A") {
      this.ownerDocument.onAnchorClick(this);
    }
    const propsKey = Object.keys(this).find((k) => k.startsWith("__reactProps$"));
    if (propsKey) {
      const props = (this as unknown as Record<string, Record<string, unknown>>)[propsKey];
      if (typeof props.onClick === "function") {
        (props.onClick as (ev: unknown) => void)({
          type: "click",
          target: this,
          currentTarget: this,
          nativeEvent: { type: "click", isTrusted: true },
          preventDefault() {},
          stopPropagation() {},
        });
      }
    }
  }
  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const attrMatch = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(selector);
    const visit = (node: MiniNode) => {
      for (const ch of node.childNodes) {
        if (ch instanceof MiniElement) {
          if (attrMatch) {
            const [, attr, expected] = attrMatch;
            const actual = ch.getAttribute(attr);
            if (expected !== undefined ? actual === expected : actual !== null) {
              out.push(ch);
            }
          } else if (ch.tagName === selector.toUpperCase()) {
            out.push(ch);
          }
          visit(ch);
        }
      }
    };
    visit(this);
    return out;
  }
}

class MiniDocument {
  nodeType = 9;
  documentElement: MiniElement;
  head: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown = null;
  onAnchorClick: ((anchor: MiniElement) => void) | null = null;
  private listeners = new Map<string, ListenerEntry[]>();

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }
  createElement(tag: string) {
    return new MiniElement(tag, this);
  }
  createElementNS(ns: string, tag: string) {
    return new MiniElement(tag, this, ns);
  }
  createTextNode(text: string) {
    return new MiniText(text, this);
  }
  createComment(text: string) {
    return new MiniComment(text, this);
  }
  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type) ?? [];
    if (!list.some((item) => item.fn === fn && item.capture === capture)) {
      list.push({ fn, capture });
      this.listeners.set(type, list);
    }
  }
  removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
}

function getReactProps(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) throw new Error(`No React props found on ${el.tagName}`);
  return (el as unknown as Record<string, Record<string, unknown>>)[key];
}

function fireProp(el: MiniElement, name: string, extra: Record<string, unknown> = {}) {
  const props = getReactProps(el);
  const fn = props[name];
  if (typeof fn !== "function") throw new Error(`Missing prop handler ${name}`);
  let defaultPrevented = false;
  let propagationStopped = false;
  const event = {
    target: el,
    currentTarget: el,
    preventDefault() {
      defaultPrevented = true;
    },
    stopPropagation() {
      propagationStopped = true;
    },
    nativeEvent: { ...extra },
    ...extra,
  };
  (fn as (ev: unknown) => void)(event);
  return { defaultPrevented, propagationStopped };
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  failNextSetItem = false;
  setItemCalls = 0;
  removeItemCalls = 0;
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(k: string): void {
    this.removeItemCalls += 1;
    this.map.delete(k);
  }
  setItem(k: string, v: string): void {
    this.setItemCalls += 1;
    if (this.failNextSetItem) {
      this.failNextSetItem = false;
      throw new Error("QuotaExceededError");
    }
    this.map.set(k, v);
  }
}

class ControlledFileReader {
  static instances: ControlledFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;
  lastFile: File | null = null;

  constructor() {
    ControlledFileReader.instances.push(this);
  }
  readAsArrayBuffer(file: File) {
    this.lastFile = file;
  }
  readAsText(file: File) {
    this.lastFile = file;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  completeWithText(text: string) {
    this.result = new TextEncoder().encode(text).buffer;
    this.onload?.();
  }
  completeWithBytes(bytes: Uint8Array) {
    this.result = bytes.slice().buffer;
    this.onload?.();
  }
  fail() {
    this.onerror?.();
  }
  externalAbort() {
    this.onabort?.();
  }
}

function must<T>(value: T | null | undefined, label = "value"): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected non-null ${label}`);
  }
  return value;
}

function makeFakeFile(size: number, name = "pack.json"): File {
  return { name, size } as unknown as File;
}

describe("Issue #1305: 参照スチール CIELAB 共分散整合カラーマッチ転写 & 3D LUT (.cube) 自動蒸留スタジオ", () => {
  let doc: MiniDocument;
  let storage: MemoryStorage;
  let root: Root | null = null;
  let container: MiniElement;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    doc = new MiniDocument();
    storage = new MemoryStorage();
    ControlledFileReader.instances = [];

    const win = {
      document: doc,
      addEventListener: () => {},
      removeEventListener: () => {},
      HTMLIFrameElement: class {},
      ShadowRoot: class {},
    };
    doc.defaultView = win;

    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", win);
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("FileReader", ControlledFileReader);
    vi.stubGlobal("HTMLElement", MiniElement);
    vi.stubGlobal("HTMLIFrameElement", win.HTMLIFrameElement);
    vi.stubGlobal("ShadowRoot", win.ShadowRoot);
    vi.stubGlobal("Element", MiniElement);
    vi.stubGlobal("Node", MiniNode);
    vi.stubGlobal("SVGElement", MiniElement);
    colorTransferActions.resetMemoryForTest();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    vi.unstubAllGlobals();
  });

  function mountStudio(props: Parameters<typeof ColorTransferLutPanel>[0]) {
    container = doc.createElement("div");
    doc.body.appendChild(container);
    root = createRoot(container as unknown as Element);
    return act(async () => {
      root?.render(createElement(StrictMode, null, createElement(ColorTransferLutPanel, props)));
    });
  }

  function rerenderStudio(props: Parameters<typeof ColorTransferLutPanel>[0]) {
    return act(async () => {
      root?.render(createElement(StrictMode, null, createElement(ColorTransferLutPanel, props)));
    });
  }

  it("シナリオ 1-A: CIELAB D65 既知基準値・往復精度・非有限値規約・6 見本・OT vs Reinhard・maxGain・輝度保持・退化入力", () => {
    const cases: readonly (readonly [number, number, number, number, number, number])[] = [
      [0, 0, 0, 0, 0, 0],
      [1, 1, 1, 100, 0, 0],
      [0.5, 0.5, 0.5, 53.39, 0, 0],
      [1, 0, 0, 53.24, 80.09, 67.2],
      [0, 1, 0, 87.73, -86.18, 83.18],
      [0, 0, 1, 32.3, 79.19, -107.86],
    ];
    for (const [r, g, b, el, ea, eb] of cases) {
      const [l, a, bb] = srgbFloatToLab(r, g, b);
      expect(Math.abs(l - el)).toBeLessThanOrEqual(0.15);
      expect(Math.abs(a - ea)).toBeLessThanOrEqual(0.15);
      expect(Math.abs(bb - eb)).toBeLessThanOrEqual(0.15);
      const [rr, gg, bbb] = labToSrgbFloat(l, a, bb);
      expect(Math.abs(rr - r)).toBeLessThan(1e-4);
      expect(Math.abs(gg - g)).toBeLessThan(1e-4);
      expect(Math.abs(bbb - b)).toBeLessThan(1e-4);
    }

    for (const v of [0.1, 0.25, 0.5, 0.75, 0.9]) {
      const [, a, b] = srgbFloatToLab(v, v, v);
      expect(Math.abs(a)).toBeLessThan(0.05);
      expect(Math.abs(b)).toBeLessThan(0.05);
    }

    // Non-finite inputs: NaN -> 0, -Inf -> 0, +Inf -> 1, -0 -> 0
    const labNan = srgbFloatToLab(Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY);
    const labRef = srgbFloatToLab(0, 0, 1);
    expect(labNan).toEqual(labRef);
    expect(Object.is(srgbFloatToLab(-0, -0, -0)[0], 0)).toBe(true);

    // 6 distinct reference presets
    expect(COLOR_TRANSFER_REFERENCES).toHaveLength(6);
    const presetIds = new Set(COLOR_TRANSFER_REFERENCES.map((p) => p.id));
    expect(presetIds).toEqual(
      new Set([
        "teal_orange",
        "golden_hour",
        "fuji_chrome",
        "cyberpunk_moody",
        "commercial_clean",
        "bleach_bypass",
      ]),
    );

    // Correlated synthetic distributions: OT Frobenius covariance error < Reinhard diagonal
    const srcSamples: [number, number, number][] = [];
    const tgtSamples: [number, number, number][] = [];
    for (let i = 0; i < 40; i += 1) {
      const u = (i / 39) * 2 - 1;
      const v = Math.sin(i * 1.7) * 0.4;
      srcSamples.push([50 + u * 10, u * 12 + v * 4, -u * 12 + v * 6]);
      tgtSamples.push([50 + u * 10, u * 14 + v * 3, u * 14 + v * 5]);
    }
    const srcStats = must(computeLabStatsFromLabSamples(srcSamples), "srcStats");
    const tgtStats = must(computeLabStatsFromLabSamples(tgtSamples), "tgtStats");
    const otXf = compileColorTransferTransform(srcStats, tgtStats, {
      method: "optimal_transport",
      intensity: 100,
      preserveLuminance: false,
      maxGain: 4.0,
    });
    const rhXf = compileColorTransferTransform(srcStats, tgtStats, {
      method: "reinhard_diagonal",
      intensity: 100,
      preserveLuminance: false,
      maxGain: 4.0,
    });
    const frobErr = (xf: typeof otXf) => {
      const outStats = must(
        computeLabStatsFromLabSamples(srcSamples.map((s) => applyCompiledTransferToLab(s, xf))),
        "outStats",
      );
      let sumSq = 0;
      for (let r = 0; r < 3; r += 1) {
        for (let c = 0; c < 3; c += 1) {
          const d = outStats.covariance[r][c] - tgtStats.covariance[r][c];
          sumSq += d * d;
        }
      }
      return Math.sqrt(sumSq);
    };
    expect(frobErr(otXf)).toBeLessThan(frobErr(rhXf));

    // maxGain clamps eigenvalues in OT & std ratios in Reinhard
    const highVarTgt = {
      mean: [50, 0, 0] as const,
      covariance: [
        [2500, 0, 0],
        [0, 2500, 0],
        [0, 0, 2500],
      ] as const,
      sampleCount: 100,
    };
    const lowVarSrc = {
      mean: [50, 0, 0] as const,
      covariance: [
        [25, 0, 0],
        [0, 25, 0],
        [0, 0, 25],
      ] as const,
      sampleCount: 100,
    };
    const otCap1 = compileColorTransferTransform(lowVarSrc, highVarTgt, {
      method: "optimal_transport",
      intensity: 100,
      preserveLuminance: false,
      maxGain: 1.0,
    });
    const otCap4 = compileColorTransferTransform(lowVarSrc, highVarTgt, {
      method: "optimal_transport",
      intensity: 100,
      preserveLuminance: false,
      maxGain: 4.0,
    });
    expect(Math.max(...jacobiEigen3x3(otCap1.matrix).values)).toBeLessThanOrEqual(1.0 + 1e-6);
    const maxEig4 = Math.max(...jacobiEigen3x3(otCap4.matrix).values);
    expect(maxEig4).toBeGreaterThan(1.0);
    expect(maxEig4).toBeLessThanOrEqual(4.0 + 1e-6);

    // preserveLuminance keeps L* exact while moving (a*, b*)
    const lumaXf = compileColorTransferTransform(srcStats, COLOR_TRANSFER_REFERENCES[1].stats, {
      method: "optimal_transport",
      intensity: 100,
      preserveLuminance: true,
      maxGain: 2.5,
    });
    const probeLab: [number, number, number] = [42.5, -10, -15];
    const mappedLab = applyCompiledTransferToLab(probeLab, lumaXf);
    expect(Math.abs(mappedLab[0] - probeLab[0])).toBeLessThan(1e-3);
    expect(Math.hypot(mappedLab[1] - probeLab[1], mappedLab[2] - probeLab[2])).toBeGreaterThan(1);

    // Degenerate constant input yields finite values without NaN/Infinity
    const constStats = must(
      computeLabStatsFromLabSamples([
        [50, 0, 0],
        [50, 0, 0],
        [50, 0, 0],
      ]),
      "constStats",
    );
    const degXf = compileColorTransferTransform(constStats, tgtStats, {
      method: "optimal_transport",
      intensity: 100,
      preserveLuminance: false,
      maxGain: 2.5,
    });
    const degOut = applyCompiledTransferToSrgb(0.4, 0.4, 0.4, degXf);
    expect(degOut.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)).toBe(true);
  });

  it("シナリオ 1-B: ΔE76 計算・ワイプ左右基準（0%/50%/100%）・RGB 格子スライス SVG ベクトル", () => {
    expect(computeDeltaE76([10, 20, 30], [13, 24, 30])).toBeCloseTo(5.0, 6);
    expect(computeDeltaE76([10, 20, 30], [45, -12, 8])).toBeCloseTo(
      computeDeltaE76([45, -12, 8], [10, 20, 30]),
      6,
    );

    const plate = buildStudioLutTestPlate(32, 16);
    const srcStats = must(computeLabStatsFromRgba(plate), "plate stats");
    const tgtStats = COLOR_TRANSFER_REFERENCES[3].stats; // cyberpunk_moody

    // intensity = 0 -> exact identity, improvement = 0, SVG vector lengths = 0
    const zeroXf = compileColorTransferTransform(srcStats, tgtStats, {
      method: "optimal_transport",
      intensity: 0,
      preserveLuminance: false,
      maxGain: 2.5,
    });
    const zeroMetrics = computeFrameDeltaEMetrics(plate, tgtStats, zeroXf);
    expect(zeroMetrics.hasData).toBe(true);
    expect(zeroMetrics.beforeDeltaE).toBe(zeroMetrics.afterDeltaE);
    expect(zeroMetrics.improvement).toBe(0);
    expect(applyColorTransferToRgbaBuffer(plate, zeroXf)).toEqual(plate.data);
    expect(buildRgbSliceVectors(zeroXf, 0.5, 5).every((v) => v.vecLen === 0)).toBe(true);

    // intensity = 100 -> beforeDeltaE > 5, improvement > 0
    const fullXf = compileColorTransferTransform(srcStats, tgtStats, {
      method: "optimal_transport",
      intensity: 100,
      preserveLuminance: false,
      maxGain: 2.5,
    });
    const fullMetrics = computeFrameDeltaEMetrics(plate, tgtStats, fullXf);
    expect(fullMetrics.beforeDeltaE).toBeGreaterThan(5);
    expect(fullMetrics.afterDeltaE).toBeLessThan(fullMetrics.beforeDeltaE);
    expect(fullMetrics.improvement).toBeGreaterThan(0);
    expect(buildRgbSliceVectors(fullXf, 0.5, 5).some((v) => v.vecLen > 0.5)).toBe(true);

    // Self reference -> beforeDeltaE < 1.0
    const selfImg = {
      width: 2,
      height: 2,
      data: new Uint8ClampedArray([
        120, 120, 120, 255, 120, 120, 120, 255, 120, 120, 120, 255, 120, 120, 120, 255,
      ]),
    };
    const selfStats = must(computeLabStatsFromRgba(selfImg), "self stats");
    expect(computeFrameDeltaEMetrics(selfImg, selfStats, zeroXf).beforeDeltaE).toBeLessThan(1.0);

    // Empty / transparent -> no NaN
    const emptyRes = computeFrameDeltaEMetrics(
      { width: 0, height: 0, data: new Uint8ClampedArray(0) },
      tgtStats,
      fullXf,
    );
    expect(emptyRes).toEqual({
      beforeDeltaE: 0,
      afterDeltaE: 0,
      improvement: 0,
      sampleCount: 0,
      hasData: false,
    });

    // Split wipe: x < Math.floor((width * pct) / 100) is Before, x >= splitX is After
    const before = new Uint8ClampedArray(10 * 1 * 4).fill(10);
    const after = new Uint8ClampedArray(10 * 1 * 4).fill(200);
    const w0 = compositeSplitWipePreview(before, after, 10, 1, 0);
    expect(w0[0]).toBe(200);
    expect(w0[9 * 4]).toBe(200);
    const w100 = compositeSplitWipePreview(before, after, 10, 1, 100);
    expect(w100[0]).toBe(10);
    expect(w100[9 * 4]).toBe(10);
    const w50 = compositeSplitWipePreview(before, after, 10, 1, 50);
    expect(w50[4 * 4]).toBe(10);
    expect(w50[5 * 4]).toBe(200);
  });

  it("シナリオ 2: 非アフィン 2³ 全 6 単体四面体補間・軸順序・17³/33³ 蒸留精度・厳格 .cube パーサ", () => {
    // Non-affine 2x2x2 cube where tetrahedral != trilinear
    const lut2: ParsedLut = {
      id: "non-affine",
      title: "NonAffine",
      kind: "3d",
      size: 2,
      domainMin: [0, 0, 0],
      domainMax: [1, 1, 1],
      // B outer, G middle, R inner: 000,100,010,110,001,101,011,111
      data: new Float32Array([
        0.0,
        0.0,
        0.0, // 000
        0.9,
        0.1,
        0.0, // 100 (R only)
        0.1,
        0.8,
        0.0, // 010 (G only)
        0.2,
        0.2,
        0.9, // 110
        0.0,
        0.1,
        0.7, // 001 (B only)
        0.8,
        0.9,
        0.1, // 101
        0.3,
        0.7,
        0.8, // 011
        1.0,
        1.0,
        1.0, // 111
      ]),
      source: "custom",
      category: "custom",
    };

    // Axis order check
    expect(sampleLut3dTetrahedral(lut2, 1, 0, 0)[0]).toBeCloseTo(0.9, 5);
    expect(sampleLut3dTetrahedral(lut2, 0, 1, 0)[1]).toBeCloseTo(0.8, 5);
    expect(sampleLut3dTetrahedral(lut2, 0, 0, 1)[2]).toBeCloseTo(0.7, 5);

    // Verify all 6 simplices match analytical formula AND differ from trilinear
    const permutations: readonly {
      readonly p: [number, number, number];
      readonly expected: [number, number, number];
    }[] = [
      // r=0.7, g=0.4, b=0.2 (dr>=dg>=db): (1-r)c000 + (r-g)c100 + (g-b)c110 + b*c111
      {
        p: [0.7, 0.4, 0.2],
        expected: [
          0.3 * 0.9 + 0.2 * 0.2 + 0.2 * 1,
          0.3 * 0.1 + 0.2 * 0.2 + 0.2 * 1,
          0.2 * 0.9 + 0.2 * 1,
        ],
      },
      // r=0.7, g=0.2, b=0.4 (dr>=db>dg): (1-r)c000 + (r-b)c100 + (b-g)c101 + g*c111
      {
        p: [0.7, 0.2, 0.4],
        expected: [
          0.3 * 0.9 + 0.2 * 0.8 + 0.2 * 1,
          0.3 * 0.1 + 0.2 * 0.9 + 0.2 * 1,
          0.2 * 0.1 + 0.2 * 1,
        ],
      },
      // r=0.4, g=0.2, b=0.7 (db>dr>=dg): (1-b)c000 + (b-r)c001 + (r-g)c101 + g*c111
      {
        p: [0.4, 0.2, 0.7],
        expected: [
          0.2 * 0.8 + 0.2 * 1,
          0.3 * 0.1 + 0.2 * 0.9 + 0.2 * 1,
          0.3 * 0.7 + 0.2 * 0.1 + 0.2 * 1,
        ],
      },
      // r=0.2, g=0.4, b=0.7 (db>=dg>dr): (1-b)c000 + (b-g)c001 + (g-r)c011 + r*c111
      {
        p: [0.2, 0.4, 0.7],
        expected: [
          0.2 * 0.3 + 0.2 * 1,
          0.3 * 0.1 + 0.2 * 0.7 + 0.2 * 1,
          0.3 * 0.7 + 0.2 * 0.8 + 0.2 * 1,
        ],
      },
      // r=0.2, g=0.7, b=0.4 (dg>db>=dr): (1-g)c000 + (g-b)c010 + (b-r)c011 + r*c111
      {
        p: [0.2, 0.7, 0.4],
        expected: [
          0.3 * 0.1 + 0.2 * 0.3 + 0.2 * 1,
          0.3 * 0.8 + 0.2 * 0.7 + 0.2 * 1,
          0.2 * 0.8 + 0.2 * 1,
        ],
      },
      // r=0.4, g=0.7, b=0.2 (dg>dr>db): (1-g)c000 + (g-r)c010 + (r-b)c110 + b*c111
      {
        p: [0.4, 0.7, 0.2],
        expected: [
          0.3 * 0.1 + 0.2 * 0.2 + 0.2 * 1,
          0.3 * 0.8 + 0.2 * 0.2 + 0.2 * 1,
          0.2 * 0.9 + 0.2 * 1,
        ],
      },
    ];
    let diffCount = 0;
    for (const tc of permutations) {
      const got = sampleLut3dTetrahedral(lut2, tc.p[0], tc.p[1], tc.p[2]);
      expect(Math.abs(got[0] - tc.expected[0])).toBeLessThan(1e-5);
      expect(Math.abs(got[1] - tc.expected[1])).toBeLessThan(1e-5);
      expect(Math.abs(got[2] - tc.expected[2])).toBeLessThan(1e-5);
      const tri = sampleLut3d(lut2, tc.p[0], tc.p[1], tc.p[2]);
      if (Math.hypot(got[0] - tri[0], got[1] - tri[1], got[2] - tri[2]) > 1e-3) diffCount += 1;
    }
    expect(diffCount).toBe(6);

    // Distillation roundtrip precision: 17³ < 0.015, 33³ < 0.008, 33³ <= 17³ + 1e-4
    const plate = buildStudioLutTestPlate(32, 16);
    const srcStats = must(computeLabStatsFromRgba(plate), "plate stats");
    const tgtStats = COLOR_TRANSFER_REFERENCES[0].stats;
    const baseCfg = {
      ...createDefaultColorTransferConfig(),
      customTitle: '映画ルック "Show #1"\nテスト\\版',
    };
    const xf = compileColorTransferTransform(srcStats, tgtStats, baseCfg);
    const direct = applyColorTransferToRgbaBuffer(plate, xf);

    const calcAvgErr = (size: 17 | 33) => {
      const lut = distillColorTransferLut(srcStats, tgtStats, { ...baseCfg, lutSize: size });
      const cubeText = serializeColorTransferCube(lut, baseCfg.customTitle);
      const parsed = parseStrictCube3dLut(cubeText);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) throw new Error(parsed.message);
      const reapplied = applyLut3dTetrahedralToRgba(plate, parsed.lut);
      let errSum = 0;
      const count = plate.width * plate.height * 3;
      for (let i = 0; i < plate.width * plate.height; i += 1) {
        const o = i * 4;
        errSum += Math.abs(reapplied[o] - direct[o]) / 255;
        errSum += Math.abs(reapplied[o + 1] - direct[o + 1]) / 255;
        errSum += Math.abs(reapplied[o + 2] - direct[o + 2]) / 255;
      }
      return errSum / count;
    };
    const err17 = calcAvgErr(17);
    const err33 = calcAvgErr(33);
    expect(err17).toBeLessThan(0.015);
    expect(err33).toBeLessThan(0.008);
    expect(err33).toBeLessThanOrEqual(err17 + 1e-4);

    // Title sanitization keeps JP/ASCII, removes controls, escapes \ and "
    expect(sanitizeCubeTitle('映画\nA"B\\C\x07')).toBe('映画 A\\"B\\\\C');
    expect(sanitizeCubeTitle("\n\t\x00")).toBe("Shitateya Color Transfer LUT");

    // Strict parser rejection matrix
    expect(parseStrictCube3dLut("").ok).toBe(false);
    expect(parseStrictCube3dLut("LUT_3D_SIZE 2\r0 0 0\r").ok).toBe(false);
    expect(parseStrictCube3dLut("LUT_1D_SIZE 2\n0 0 0\n1 1 1").ok).toBe(false);
    expect(parseStrictCube3dLut("LUT_3D_SIZE 66").ok).toBe(false);
    expect(parseStrictCube3dLut("LUT_3D_SIZE 2\nLUT_3D_SIZE 2").ok).toBe(false);
    expect(parseStrictCube3dLut('TITLE "a"\nTITLE "b"\nLUT_3D_SIZE 2').ok).toBe(false);
    expect(parseStrictCube3dLut('LUT_3D_SIZE 2\n0 0 0\nTITLE "late"').ok).toBe(false);
    expect(parseStrictCube3dLut("UNKNOWN_KEY 1\nLUT_3D_SIZE 2").ok).toBe(false);
    expect(parseStrictCube3dLut("LUT_3D_SIZE 2\n0 0 0 1").ok).toBe(false);
    expect(parseStrictCube3dLut("LUT_3D_SIZE 2\n1.2 0 0\n0 0 0").ok).toBe(false);
    expect(parseStrictCube3dLut("LUT_3D_SIZE 2\nDOMAIN_MIN 0.5 0 0\nDOMAIN_MAX 0.5 1 1").ok).toBe(
      false,
    );
    expect(parseStrictCube3dLut("LUT_3D_SIZE 2\n0 0 0").ok).toBe(false);

    // CRLF + anisotropic domain accepted
    const validAniso = [
      'TITLE "Aniso"',
      "LUT_3D_SIZE 2",
      "DOMAIN_MIN 0.2 0.0 0.0",
      "DOMAIN_MAX 0.8 1.0 1.0",
      "0 0 0",
      "1 0 0",
      "0 1 0",
      "1 1 0",
      "0 0 1",
      "1 0 1",
      "0 1 1",
      "1 1 1",
    ].join("\r\n");
    const anisoRes = parseStrictCube3dLut(validAniso);
    expect(anisoRes.ok).toBe(true);
    if (anisoRes.ok) {
      expect(sampleLut3dTetrahedral(anisoRes.lut, 0.5, 0, 0)[0]).toBeCloseTo(0.5, 5);
    }
  });

  it("シナリオ 3 & 4: 4 形式サニタイズ・厳格 JSON 上限分離・50 段 Undo/Redo・3 点ロールバック・隔離", () => {
    // JSON strict parser boundaries
    const exact1MiB = `{"a":"${"x".repeat(SINGLE_PACK_MAX_UTF8_BYTES - 8)}"}`;
    expect(utf8ByteLength(exact1MiB)).toBe(SINGLE_PACK_MAX_UTF8_BYTES);
    expect(
      parseStrictJsonText(exact1MiB, {
        maxBytes: SINGLE_PACK_MAX_UTF8_BYTES,
        maxNodes: 100,
        maxDepth: 16,
        forbidQuarantinedKey: true,
      }).ok,
    ).toBe(true);
    expect(
      parseStrictJsonText(`${exact1MiB} `, {
        maxBytes: SINGLE_PACK_MAX_UTF8_BYTES,
        maxNodes: 100,
        maxDepth: 16,
        forbidQuarantinedKey: true,
      }).ok,
    ).toBe(false);

    // Multibyte UTF-8 check
    const multiOver = `{"k":"${"あ".repeat(Math.ceil(SINGLE_PACK_MAX_UTF8_BYTES / 3))}"}`;
    expect(multiOver.length).toBeLessThan(SINGLE_PACK_MAX_UTF8_BYTES);
    expect(
      parseStrictJsonText(multiOver, {
        maxBytes: SINGLE_PACK_MAX_UTF8_BYTES,
        maxNodes: 100,
        maxDepth: 16,
        forbidQuarantinedKey: true,
      }).ok,
    ).toBe(false);

    // Depth 16 accepted / 17 rejected
    expect(
      parseStrictJsonText("[".repeat(16) + "]".repeat(16), {
        maxBytes: 1024,
        maxNodes: 100,
        maxDepth: 16,
        forbidQuarantinedKey: true,
      }).ok,
    ).toBe(true);
    expect(
      parseStrictJsonText("[".repeat(17) + "]".repeat(17), {
        maxBytes: 1024,
        maxNodes: 100,
        maxDepth: 16,
        forbidQuarantinedKey: true,
      }).ok,
    ).toBe(false);

    // Node cap 10,000 accepted / 10,001 rejected
    const nOk = `[${Array(SINGLE_PACK_MAX_NODES - 1)
      .fill("0")
      .join(",")}]`;
    const nNg = `[${Array(SINGLE_PACK_MAX_NODES).fill("0").join(",")}]`;
    expect(
      parseStrictJsonText(nOk, {
        maxBytes: SINGLE_PACK_MAX_UTF8_BYTES,
        maxNodes: SINGLE_PACK_MAX_NODES,
        maxDepth: 16,
        forbidQuarantinedKey: true,
      }).ok,
    ).toBe(true);
    expect(
      parseStrictJsonText(nNg, {
        maxBytes: SINGLE_PACK_MAX_UTF8_BYTES,
        maxNodes: SINGLE_PACK_MAX_NODES,
        maxDepth: 16,
        forbidQuarantinedKey: true,
      }).ok,
    ).toBe(false);

    // Syntax / pollution / surrogate / duplicate decoded key / __quarantined / non-finite
    for (const bad of [
      '{"a":1} extra',
      '{"a":1,}',
      '{"a":NaN}',
      '{"a":"\u0007"}',
      '{"a":"\x7f"}',
      '{"a":"\\uD800"}',
      '{"a":"x","\\u0061":"y"}',
      '{"__proto__":{}}',
      '{"constructor":{}}',
      '{"prototype":{}}',
      '{"nested":{"__quarantined":true}}',
    ]) {
      expect(
        parseStrictJsonText(bad, {
          maxBytes: 1024,
          maxNodes: 100,
          maxDepth: 16,
          forbidQuarantinedKey: true,
        }).ok,
        bad,
      ).toBe(false);
    }

    // Invalid lutSize rejected in pack validator
    const badSizePack = exportTransferPackToJson({
      config: { ...createDefaultColorTransferConfig(), lutSize: 16 as 17 },
      customReferenceStats: null,
    });
    expect(parseStrictTransferJsonPack(badSizePack).ok).toBe(false);

    // CSV single BOM, formula neutralization, local path strip, http/v1.0/1/2 preserved
    expect(sanitizeCsvCell("\uFEFF\u3000\u200B\u00A0=CMD|'/C calc'")).toMatch(/^'\u3000|^"'/);
    expect(sanitizeCsvCell("\t=1+1").startsWith("'\t")).toBe(true);
    expect(sanitizeCsvCell("\r+1")).toMatch(/^"'\r/);
    const csv = exportTransferReportToCsv({
      config: {
        ...createDefaultColorTransferConfig(),
        customTitle: "file:///Users/alice/project v1.0 https://example.com v1.0 1/2",
      },
      metrics: {
        beforeDeltaE: Number.NaN,
        afterDeltaE: 1,
        improvement: 0,
        sampleCount: 1,
        hasData: true,
      },
      referenceLabel: "T&O",
    });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1).startsWith("\uFEFF")).toBe(false);
    expect(csv).not.toContain("/Users/alice");
    expect(csv).toContain("https://example.com");
    expect(csv).toContain("v1.0");
    expect(csv).toContain("1/2");
    expect(csv).toContain("—");
    expect(csv).not.toContain("NaN");

    // Markdown path strip -> single pass escape, BOM scheme block, no NaN
    const md = exportTransferReportToMarkdown({
      config: {
        ...createDefaultColorTransferConfig(),
        customTitle: "file:///Users/alice/my doc\n\uFEFFjavascript:alert(1) | col <tag>",
      },
      metrics: {
        beforeDeltaE: Number.NaN,
        afterDeltaE: Number.POSITIVE_INFINITY,
        improvement: 0,
        sampleCount: 1,
        hasData: true,
      },
      referenceLabel: "T&O",
    });
    expect(md).not.toContain("/Users/alice");
    expect(md).not.toContain("javascript:");
    expect(md).toContain("[blocked-scheme]:");
    expect(md).toContain("\\|");
    expect(md).not.toContain("\\\\|");
    expect(md).toContain("&lt;tag&gt;");
    expect(md).not.toContain("NaN");
    expect(md).not.toContain("Infinity");

    // Must 2 & 3 regression tests: Markdown backslash/link/mid-scheme BOM & LOCAL_PATH_RE cases
    const md2 = exportTransferReportToMarkdown({
      config: {
        ...createDefaultColorTransferConfig(),
        customTitle:
          "a\\|b [link](https://evil.test) java\uFEFFscript:alert(1) javascript\u200B:alert(2)",
      },
      metrics: {
        beforeDeltaE: 1,
        afterDeltaE: 1,
        improvement: 0,
        sampleCount: 1,
        hasData: true,
      },
      referenceLabel: "T&O",
    });
    expect(md2).toContain("a\\\\\\|b");
    expect(md2).toContain("\\[link\\]\\(https://evil.test\\)");
    expect(md2).not.toMatch(/javascript\s*:/i);
    expect(md2.match(/\[blocked-scheme\]:/g)?.length).toBe(2);

    expect(stripLocalPaths("file://localhost/Users/alice/secret.cube")).toBe("[local-path]");
    expect(stripLocalPaths("C:/Users/alice/secret.cube")).toBe("[local-path]");
    expect(stripLocalPaths("C:\\Users\\alice\\secret.cube")).toBe("[local-path]");
    const kept = stripLocalPaths("file:///Users/alice/project v1.0 and 1/2");
    expect(kept).not.toContain("/Users/alice");
    expect(kept).toContain("and 1/2");

    // Should 3: .cube DOMAIN_MIN strict float format rejects hex 0x0 and normalizes -0
    expect(parseStrictCube3dLut("LUT_3D_SIZE 2\nDOMAIN_MIN 0x0 0 0\nDOMAIN_MAX 1 1 1").ok).toBe(
      false,
    );
    const negZeroDom = parseStrictCube3dLut(
      [
        "LUT_3D_SIZE 2",
        "DOMAIN_MIN -0 0 0",
        "DOMAIN_MAX 1 1 1",
        "0 0 0",
        "1 0 0",
        "0 1 0",
        "1 1 0",
        "0 0 1",
        "1 0 1",
        "0 1 1",
        "1 1 1",
      ].join("\n"),
    );
    expect(negZeroDom.ok).toBe(true);
    if (negZeroDom.ok) {
      expect(Object.is(negZeroDom.lut.domainMin[0], 0)).toBe(true);
    }

    // Should 4: Tetrahedral boundary point (dr === dg) & lattice vertex accuracy < 1e-5
    const bLut: ParsedLut = {
      id: "boundary",
      title: "Boundary",
      kind: "3d",
      size: 2,
      domainMin: [0, 0, 0],
      domainMax: [1, 1, 1],
      data: new Float32Array([
        0, 0, 0, 1, 0, 0, 0, 1, 0, 0.5, 0.5, 1, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1,
      ]),
      source: "custom",
      category: "custom",
    };
    const bRes = sampleLut3dTetrahedral(bLut, 0.5, 0.5, 0.2);
    expect(Math.abs(bRes[0] - (0.3 * 0.5 + 0.2 * 1))).toBeLessThan(1e-5);
    expect(Math.abs(bRes[1] - (0.3 * 0.5 + 0.2 * 1))).toBeLessThan(1e-5);
    expect(Math.abs(bRes[2] - (0.3 * 1 + 0.2 * 1))).toBeLessThan(1e-5);

    const p17 = distillColorTransferLut(
      must(computeLabStatsFromRgba(buildStudioLutTestPlate(16, 8)), "p17 src"),
      COLOR_TRANSFER_REFERENCES[0].stats,
      { ...createDefaultColorTransferConfig(), lutSize: 17 },
    );
    const vGot = sampleLut3dTetrahedral(p17, 0.5, 0.25, 0.75);
    const vIdx = (12 * 17 * 17 + 4 * 17 + 8) * 3;
    expect(Math.abs(vGot[0] - p17.data[vIdx])).toBeLessThan(1e-5);
    expect(Math.abs(vGot[1] - p17.data[vIdx + 1])).toBeLessThan(1e-5);
    expect(Math.abs(vGot[2] - p17.data[vIdx + 2])).toBeLessThan(1e-5);

    // SVG export HEX resolution, no var(--, finite coords, XML escaping
    const svgDark = exportRgbSliceSvgMarkup(
      [
        {
          r: 0,
          g: 0,
          b: 0.5,
          outR: 0,
          outG: 0,
          outB: 0.5,
          inX: Number.NaN,
          inY: 10,
          outX: 20,
          outY: Number.POSITIVE_INFINITY,
          inHex: "#112233",
          outHex: "#445566",
          vecLen: 0,
        },
      ],
      { title: 'A & B <C> "D"', theme: "dark" },
    );
    expect(svgDark).not.toContain("var(--");
    expect(svgDark).not.toContain("NaN");
    expect(svgDark).not.toContain("Infinity");
    expect(svgDark).toContain("&amp;");
    expect(svgDark).toContain("&lt;C&gt;");
    expect(svgDark).toContain("#141518");
    const svgLight = exportRgbSliceSvgMarkup([], { title: "light", theme: "light" });
    expect(svgLight).toContain("#eef1f6");

    // Store: unhydrated read safety + collision-free keys including "toString" / "__proto__"
    expect(normalizeNamespaceKey("p:1", "a/b")).not.toBe(normalizeNamespaceKey("p:1/a", "b"));
    const kToString = normalizeNamespaceKey("default", "toString");
    expect(kToString).toContain("toString");

    // Do NOT overwrite existing storage before hydrate
    const preRaw = JSON.stringify({
      schema: COLOR_TRANSFER_SCHEMA,
      scopes: {
        [normalizeNamespaceKey("default", "clipA")]: {
          config: createDefaultColorTransferConfig(),
          customReferenceStats: null,
        },
      },
    });
    storage.setItem(COLOR_TRANSFER_STORAGE_KEY, preRaw);
    expect(storage.setItemCalls).toBe(1);
    colorTransferActions.ensureHydrated();
    expect(storage.setItemCalls).toBe(1);

    // 50-step Undo/Redo cap + no-op dedupe + Redo clear on new edit
    for (let i = 1; i <= 55; i += 1) {
      colorTransferActions.commitConfig("default", "toString", { intensity: i });
    }
    const bucketAfter55 = getColorTransferBucket("default", "toString");
    expect(bucketAfter55.historyPast).toHaveLength(MAX_UNDO_DEPTH);
    expect(bucketAfter55.config.intensity).toBe(55);
    colorTransferActions.commitConfig("default", "toString", { intensity: 55 }); // no-op
    expect(getColorTransferBucket("default", "toString").historyPast).toHaveLength(MAX_UNDO_DEPTH);
    colorTransferActions.undo("default", "toString");
    expect(getColorTransferBucket("default", "toString").config.intensity).toBe(54);
    expect(getColorTransferBucket("default", "toString").historyFuture).toHaveLength(1);
    colorTransferActions.commitConfig("default", "toString", { intensity: 77 });
    expect(getColorTransferBucket("default", "toString").historyFuture).toHaveLength(0);

    // 3-point rollback on storage write failure
    const beforeFail = getColorTransferBucket("default", "toString");
    storage.failNextSetItem = true;
    const failRes = colorTransferActions.commitConfig("default", "toString", { intensity: 99 });
    expect(failRes.ok).toBe(false);
    const afterFail = getColorTransferBucket("default", "toString");
    expect(afterFail.config.intensity).toBe(beforeFail.config.intensity);
    expect(afterFail.historyPast).toHaveLength(beforeFail.historyPast.length);
    expect(afterFail.storageError).toBeTruthy();

    // Per-scope quarantine retaining sibling scope + aggregate 4 MiB separation
    const scopeGood = normalizeNamespaceKey("default", "good");
    const scopeBad = normalizeNamespaceKey("default", "bad");
    storage.setItem(
      COLOR_TRANSFER_STORAGE_KEY,
      JSON.stringify({
        schema: COLOR_TRANSFER_SCHEMA,
        scopes: {
          [scopeGood]: {
            config: { ...createDefaultColorTransferConfig(), intensity: 42 },
            customReferenceStats: null,
          },
          [scopeBad]: { config: { bad: true }, customReferenceStats: null },
        },
      }),
    );
    colorTransferActions.rehydrate();
    expect(getColorTransferBucket("default", "good").quarantined).toBe(false);
    expect(getColorTransferBucket("default", "good").config.intensity).toBe(42);
    expect(getColorTransferBucket("default", "bad").quarantined).toBe(true);
    expect(colorTransferActions.commitConfig("default", "bad", { intensity: 10 }).ok).toBe(false);
    // Healthy scope write preserves quarantined marker on bad scope
    expect(colorTransferActions.commitConfig("default", "good", { intensity: 43 }).ok).toBe(true);
    const savedObj = JSON.parse(storage.getItem(COLOR_TRANSFER_STORAGE_KEY) || "{}");
    expect(savedObj.scopes[scopeBad]).toEqual({ __quarantined: true });
    // Explicit reset clears ONLY bad scope
    expect(colorTransferActions.clearQuarantineAndReset("default", "bad").ok).toBe(true);
    expect(getColorTransferBucket("default", "bad").quarantined).toBe(false);
    expect(getColorTransferBucket("default", "good").config.intensity).toBe(43);

    // Aggregate storage cap > 4 MiB rejected non-destructively
    const bigRaw = `{"schema":"${COLOR_TRANSFER_SCHEMA}","scopes":{},"pad":"${"a".repeat(STORAGE_MAX_UTF8_BYTES)}"}`;
    storage.setItem(COLOR_TRANSFER_STORAGE_KEY, bigRaw);
    const setsBefore = storage.setItemCalls;
    colorTransferActions.rehydrate();
    expect(storage.setItemCalls).toBe(setsBefore);
    expect(getColorTransferBucket("default", "any").quarantined).toBe(true);
  });

  it("シナリオ 4 & 5: 実 DOM + React 19 <StrictMode> — LIFO Escape・FileReader・確認モーダル・クリップ分離・blob 3 点回収・静的規約", async () => {
    // Seed corrupt scope and read twice + StrictMode -> single role="alert"
    const scopeA = normalizeNamespaceKey("proj1", "clipA");
    storage.setItem(
      COLOR_TRANSFER_STORAGE_KEY,
      JSON.stringify({
        schema: COLOR_TRANSFER_SCHEMA,
        scopes: {
          [scopeA]: { __quarantined: true },
        },
      }),
    );
    colorTransferActions.rehydrate();
    colorTransferActions.rehydrate();

    const onImportLut = vi.fn();
    await mountStudio({
      projectId: "proj1",
      scopeKey: "clipA",
      initialOpen: true,
      onImportLut,
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);

    // Title empty draft sets aria-invalid="true" without corrupting store
    const titleInput = must(
      container.querySelector('[data-testid="ctlut-title-input"]'),
      "titleInput",
    );
    await act(async () => {
      fireProp(titleInput, "onFocus");
      titleInput.value = "";
      fireProp(titleInput, "onChange");
    });
    expect(titleInput.getAttribute("aria-invalid")).toBe("true");
    // Reset quarantine to proceed
    await act(async () => {
      container.querySelector('[data-testid="ctlut-reset-quarantine-btn"]')?.click();
    });
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0);

    // FileReader boundary: 1,048,577 pre-rejected, 0 B rejected
    const fileInput = must(
      container.querySelector('[data-testid="ctlut-json-file-input"]'),
      "fileInput",
    );
    await act(async () => {
      fileInput.files = [makeFakeFile(SINGLE_PACK_MAX_UTF8_BYTES + 1)];
      fireProp(fileInput, "onChange");
    });
    expect(ControlledFileReader.instances).toHaveLength(0);
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);

    await act(async () => {
      fileInput.files = [makeFakeFile(0)];
      fireProp(fileInput, "onChange");
    });
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);

    // Invalid UTF-8 rejected
    await act(async () => {
      fileInput.files = [makeFakeFile(4)];
      fireProp(fileInput, "onChange");
    });
    const rBadUtf8 = ControlledFileReader.instances[0];
    await act(async () => {
      rBadUtf8.completeWithBytes(new Uint8Array([0xff, 0xfe, 0xfd, 0xfc]));
    });
    expect(container.querySelector('[data-testid="ctlut-alert"]')?.textContent).toContain("UTF-8");

    // Competing read aborts previous & ignores stale onload (self-abort shows no error)
    await act(async () => {
      fileInput.files = [makeFakeFile(100, "first.json")];
      fireProp(fileInput, "onChange");
    });
    const r1 = ControlledFileReader.instances[1];
    await act(async () => {
      fileInput.files = [makeFakeFile(100, "second.json")];
      fireProp(fileInput, "onChange");
    });
    const r2 = ControlledFileReader.instances[2];
    expect(r1.aborted).toBe(true);
    const validPack = exportTransferPackToJson({
      config: { ...createDefaultColorTransferConfig(), intensity: 67, customTitle: "読込テスト" },
      customReferenceStats: null,
    });
    await act(async () => {
      r1.completeWithText(validPack); // stale ignored
      r2.completeWithText(validPack);
    });
    expect(container.querySelector('[data-testid="ctlut-confirm-modal"]')).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // LIFO Escape: pushing a second modal pops ONLY the top one first
    const outerClosed = vi.fn();
    const unregOuter = registerModalEscapeHandler(outerClosed);
    expect(invokeTopModalEscapeHandler()).toBe(true);
    expect(outerClosed).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="ctlut-confirm-modal"]')).not.toBeNull();
    unregOuter();
    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(container.querySelector('[data-testid="ctlut-confirm-modal"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Re-open confirm modal & double-click with different nativeEvents -> single commit
    await act(async () => {
      fileInput.files = [makeFakeFile(100, "third.json")];
      fireProp(fileInput, "onChange");
    });
    const r3 = ControlledFileReader.instances[3];
    await act(async () => {
      r3.completeWithText(validPack);
    });
    const confirmBtn = must(
      container.querySelector('[data-testid="ctlut-confirm-apply-btn"]'),
      "confirmBtn",
    );
    const pastBefore = getColorTransferBucket("proj1", "clipA").historyPast.length;
    await act(async () => {
      fireProp(confirmBtn, "onClick", { nativeEvent: { id: 1 } });
      fireProp(confirmBtn, "onClick", { nativeEvent: { id: 2 } });
    });
    expect(getColorTransferBucket("proj1", "clipA").historyPast.length).toBe(pastBefore + 1);
    expect(getColorTransferBucket("proj1", "clipA").config.intensity).toBe(67);

    // Clip switch aborts active read & clears notices/modal/stale blur
    await act(async () => {
      fileInput.files = [makeFakeFile(100, "clipA-inflight.json")];
      fireProp(fileInput, "onChange");
    });
    const rClipA = ControlledFileReader.instances[4];
    await act(async () => {
      titleInput.value = "ClipAの編集中下書き";
      fireProp(titleInput, "onFocus");
      fireProp(titleInput, "onChange");
    });
    await rerenderStudio({
      projectId: "proj1",
      scopeKey: "clipB",
      initialOpen: true,
      onImportLut,
    });
    expect(rClipA.aborted).toBe(true);
    await act(async () => {
      fireProp(titleInput, "onBlur"); // stale blur from ClipA
      rClipA.completeWithText(validPack); // stale onload from ClipA
    });
    expect(getColorTransferBucket("proj1", "clipB").config.customTitle).not.toBe(
      "ClipAの編集中下書き",
    );
    expect(container.querySelector('[data-testid="ctlut-confirm-modal"]')).toBeNull();
    expect(container.querySelector('[data-testid="ctlut-notice"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // External onabort shows clear error alert
    await act(async () => {
      fileInput.files = [makeFakeFile(100, "ext.json")];
      fireProp(fileInput, "onChange");
    });
    const rExt = ControlledFileReader.instances[5];
    await act(async () => {
      rExt.externalAbort();
    });
    expect(container.querySelector('[data-testid="ctlut-alert"]')?.textContent).toContain(
      "外部から中断",
    );

    // Keyboard guards: Ctrl+S / Alt+1 / Cmd+S NOT prevented; IME/repeat/modifiers blocked on activation
    const toggleBtn = must(
      container.querySelector('[data-testid="ctlut-toggle-btn"]'),
      "toggleBtn",
    );
    expect(fireProp(toggleBtn, "onKeyDown", { key: "s", ctrlKey: true }).defaultPrevented).toBe(
      false,
    );
    expect(fireProp(toggleBtn, "onKeyDown", { key: "1", altKey: true }).defaultPrevented).toBe(
      false,
    );
    expect(fireProp(toggleBtn, "onKeyDown", { key: "s", metaKey: true }).defaultPrevented).toBe(
      false,
    );
    expect(
      fireProp(toggleBtn, "onKeyDown", { key: "Enter", isComposing: true }).defaultPrevented,
    ).toBe(true);
    expect(fireProp(toggleBtn, "onKeyDown", { key: "Enter", repeat: true }).defaultPrevented).toBe(
      true,
    );
    expect(container.querySelector('[data-testid="ctlut-studio-panel"]')).not.toBeNull();

    // blob: 3-point lifecycle across all 5 exports (normal + click exception)
    const revoked: string[] = [];
    let blobSeq = 0;
    const origUrl = globalThis.URL;
    vi.stubGlobal("URL", {
      ...origUrl,
      createObjectURL: () => `blob:test-${++blobSeq}`,
      revokeObjectURL: (u: string) => {
        revoked.push(u);
      },
    });
    doc.onAnchorClick = () => {};
    for (const tid of [
      "ctlut-export-cube-btn",
      "ctlut-export-json-btn",
      "ctlut-export-csv-btn",
      "ctlut-export-md-btn",
      "ctlut-export-svg-btn",
    ]) {
      await act(async () => {
        container.querySelector(`[data-testid="${tid}"]`)?.click();
      });
    }
    expect(revoked).toHaveLength(5);

    doc.onAnchorClick = () => {
      throw new Error("download blocked");
    };
    const anchorsBefore = doc.body.childNodes.filter(
      (n) => n instanceof MiniElement && n.tagName === "A",
    ).length;
    await act(async () => {
      container.querySelector('[data-testid="ctlut-export-cube-btn"]')?.click();
    });
    const anchorsAfter = doc.body.childNodes.filter(
      (n) => n instanceof MiniElement && n.tagName === "A",
    ).length;
    expect(anchorsAfter).toBe(anchorsBefore); // Must 5: no leaked <a> element
    expect(revoked).toHaveLength(6);
    expect(container.querySelector('[data-testid="ctlut-notice"]')).toBeNull();
    expect(container.querySelector('[data-testid="ctlut-alert"]')).not.toBeNull();

    // Must 1: Top-level corrupt storage reset failure rolls back completely (keeps quarantined + role="alert")
    await act(async () => {
      storage.setItem(COLOR_TRANSFER_STORAGE_KEY, "{broken");
      colorTransferActions.rehydrate();
      storage.failNextSetItem = true;
      const topFail = colorTransferActions.clearQuarantineAndReset("proj1", "brandNewScope");
      expect(topFail.ok).toBe(false);
    });
    expect(getColorTransferBucket("proj1", "brandNewScope").quarantined).toBe(true);
    expect(getColorTransferBucket("proj1", "brandNewScope").storageError).toBeTruthy();

    // Should 2: Nested __quarantined key inside config is quarantined while sibling scope survives
    const nsGood = normalizeNamespaceKey("proj1", "healthy");
    const nsNest = normalizeNamespaceKey("proj1", "nestedBad");
    await act(async () => {
      storage.setItem(
        COLOR_TRANSFER_STORAGE_KEY,
        JSON.stringify({
          schema: COLOR_TRANSFER_SCHEMA,
          scopes: {
            [nsGood]: {
              config: { ...createDefaultColorTransferConfig(), intensity: 33 },
              customReferenceStats: null,
            },
            [nsNest]: {
              config: { ...createDefaultColorTransferConfig(), __quarantined: true },
              customReferenceStats: null,
            },
          },
        }),
      );
      colorTransferActions.rehydrate();
    });
    expect(getColorTransferBucket("proj1", "healthy").quarantined).toBe(false);
    expect(getColorTransferBucket("proj1", "nestedBad").quarantined).toBe(true);

    // Should 4: Prototype-like scopeKeys (__proto__, constructor, hasOwnProperty, valueOf) stay isolated
    for (const pk of ["__proto__", "constructor", "hasOwnProperty", "valueOf"]) {
      const r = colorTransferActions.commitConfig("proj1", pk, { intensity: 11 + pk.length });
      expect(r.ok).toBe(true);
      expect(getColorTransferBucket("proj1", pk).config.intensity).toBe(11 + pk.length);
    }

    // Must 4: Clip switch while title input remains focused allows editing & committing on Clip B
    await rerenderStudio({ projectId: "proj1", scopeKey: "clipX", initialOpen: true, onImportLut });
    const titleEl = must(container.querySelector('[data-testid="ctlut-title-input"]'), "titleEl");
    await act(async () => {
      fireProp(titleEl, "onFocus");
      titleEl.value = "ClipX未確定";
      fireProp(titleEl, "onChange");
    });
    await rerenderStudio({ projectId: "proj1", scopeKey: "clipY", initialOpen: true, onImportLut });
    await act(async () => {
      titleEl.value = "ClipY確定";
      fireProp(titleEl, "onChange");
    });
    await act(async () => {
      fireProp(titleEl, "onKeyDown", { key: "Enter" });
    });
    expect(getColorTransferBucket("proj1", "clipY").config.customTitle).toBe("ClipY確定");
    expect(getColorTransferBucket("proj1", "clipX").config.customTitle).not.toBe("ClipX未確定");

    // URL.createObjectURL exception handled safely (no success notice, single role="alert")
    vi.stubGlobal("URL", {
      ...origUrl,
      createObjectURL: () => {
        throw new Error("oom");
      },
      revokeObjectURL: (u: string) => {
        revoked.push(u);
      },
    });
    await act(async () => {
      container.querySelector('[data-testid="ctlut-export-json-btn"]')?.click();
    });
    expect(container.querySelector('[data-testid="ctlut-alert"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="ctlut-notice"]')).toBeNull();

    // Unmount cleans up escape handlers
    await act(async () => {
      root?.unmount();
      root = null;
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Static hygiene audit on ColorTransferLutPanel.tsx (strip comments first so PR refs don't false-match hex)
    const tsxRaw = readFileSync(
      resolve(process.cwd(), "src/features/color/ColorTransferLutPanel.tsx"),
      "utf8",
    );
    const tsx = tsxRaw.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(tsx).not.toMatch(/rgba\(/);
    expect(tsx).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(tsx).not.toMatch(/text-\[(?:[0-9]|10\.5)px\]/);
    expect(tsx).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])\b/);
    expect(tsx).not.toMatch(/\btruncate\b/);
    expect(tsx).not.toMatch(/maxLength=/);
    expect(tsx).not.toMatch(/(?:bg|border|text)-(?:white|black)\b/);
    expect(tsx).not.toMatch(/window\.addEventListener\("keydown"/);
  });
});
