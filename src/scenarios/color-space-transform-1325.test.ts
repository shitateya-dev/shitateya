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
import { ColorNodeGraphPanel } from "../features/timeline/ColorNodeGraphPanel";
import { ColorSpaceTransformStudioPanel } from "../features/timeline/ColorSpaceTransformStudioPanel";
import { createDefaultColorNodeGraph } from "../features/timeline/colorNodeGraphEngine";
import {
  CST_GAMUTS,
  CST_INPUT_GAMMAS,
  CST_OUTPUT_GAMMAS,
  CST_PRESETS,
  CST_PREVIEW_NOTICE,
  type CstParams,
  computeCstMetrics,
  createDefaultCstParams,
  decodeGamma,
  encodeGamma,
  evaluateColorSpaceTransform,
  exportCstCsv,
  exportCstCubeLut,
  exportCstJson,
  exportCstMarkdown,
  exportCstSvg,
  formatFiniteOrDash,
  MAX_CST_JSON_DEPTH,
  MAX_CST_PACK_BYTES,
  MAX_CST_PACK_NODES,
  sanitizeCsvCell,
  sanitizeMarkdownCell,
  scanStrictJson,
  stripLocalPaths,
  validateCstLabel,
  validateCstParams,
} from "../features/timeline/colorSpaceTransformEngine";
import {
  __resetCstStoreForTests,
  CST_STORAGE_FORMAT,
  CST_STORAGE_KEY,
  CST_STORAGE_VERSION,
  clearCstScopeQuarantine,
  clearCstTopLevelCorruption,
  commitCstParams,
  getCstScopeSnapshot,
  MAX_CST_HISTORY,
  MAX_CST_STORAGE_BYTES,
  parseCstImportPackJson,
  redoCstParams,
  undoCstParams,
} from "../features/timeline/colorSpaceTransformStore";

// ---------------------------------------------------------------------------
// Zero-dependency MiniDOM Harness for Real React 19 createRoot + <StrictMode>
// ---------------------------------------------------------------------------

class MiniNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: MiniDoc | null;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  private listeners = new Map<string, Array<{ fn: (ev: unknown) => void; capture: boolean }>>();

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
    if (!list.some((x) => x.fn === fn && x.capture === capture)) {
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
    const idx = list.findIndex((x) => x.fn === fn && x.capture === capture);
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
  constructor(text: string, doc: MiniDoc | null) {
    super(3, "#text", doc);
    this.data = text;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = String(v);
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(v: string) {
    this.data = String(v);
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
  open = false;
  files: unknown[] = [];
  href = "";
  download = "";
  clickCount = 0;
  onClickHook: (() => void) | null = null;
  private _selected = false;

  constructor(tag: string, doc: MiniDoc | null, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }
  get selected(): boolean {
    return this._selected;
  }
  set selected(v: boolean) {
    this._selected = Boolean(v);
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, String(v));
    if (k === "value") this.value = String(v);
    if (k === "disabled") this.disabled = true;
    if (k === "checked") this.checked = true;
    if (k === "open") this.open = true;
  }
  getAttribute(k: string): string | null {
    if (k === "value") return this.value;
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
    if (k === "disabled") this.disabled = false;
    if (k === "checked") this.checked = false;
    if (k === "open") this.open = false;
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  get options(): MiniElement[] {
    return this.childNodes.filter(
      (c): c is MiniElement => c instanceof MiniElement && c.tagName === "OPTION",
    );
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur() {
    const props = getReactProps(this);
    if (typeof props.onBlur === "function") {
      props.onBlur({ target: this, currentTarget: this });
    }
  }
  click() {
    this.clickCount += 1;
    if (this.ownerDocument?.onAnchorClick && this.tagName === "A") {
      this.ownerDocument.onAnchorClick(this);
    }
    this.onClickHook?.();
  }
  findAll(predicate: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (n: MiniNode) => {
      if (n instanceof MiniElement && predicate(n)) out.push(n);
      for (const c of n.childNodes) walk(c);
    };
    walk(this);
    return out;
  }
  findByTestId(id: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
  findAllByRole(role: string): MiniElement[] {
    return this.findAll((el) => el.getAttribute("role") === role);
  }
}

class MiniDoc extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  onAnchorClick: ((anchor: MiniElement) => void) | null = null;
  createdAnchors: MiniElement[] = [];
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string): MiniElement {
    const el = new MiniElement(tag, this);
    if (tag.toLowerCase() === "a") this.createdAnchors.push(el);
    return el;
  }
  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this, ns);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }
}

function getReactProps(el: MiniElement): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return (
    ((el as unknown as Record<string, unknown>)[key] as Record<
      string,
      (...args: unknown[]) => unknown
    >) ?? {}
  );
}

function clickReact(el: MiniElement, nativeEvent: Record<string, unknown> = {}) {
  const props = getReactProps(el);
  if (typeof props.onClick !== "function")
    throw new Error(`No onClick on ${el.getAttribute("data-testid") ?? el.tagName}`);
  let defaultPrevented = false;
  props.onClick({
    type: "click",
    target: el,
    currentTarget: el,
    nativeEvent,
    preventDefault() {
      defaultPrevented = true;
    },
    stopPropagation() {},
  });
  return { defaultPrevented };
}

function keyDownReact(el: MiniElement, init: Record<string, unknown>) {
  const props = getReactProps(el);
  let defaultPrevented = false;
  if (typeof props.onKeyDown === "function") {
    props.onKeyDown({
      target: el,
      currentTarget: el,
      isComposing: false,
      keyCode: 0,
      repeat: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      nativeEvent: init.nativeEvent ?? {
        isComposing: Boolean(init.isComposing),
        keyCode: Number(init.keyCode ?? 0),
      },
      ...init,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {},
    });
  }
  return { defaultPrevented };
}

function changeInputReact(el: MiniElement, nextValue: string) {
  el.value = nextValue;
  const props = getReactProps(el);
  if (typeof props.onChange === "function") {
    props.onChange({ target: el, currentTarget: el });
  }
}

function changeFileInputReact(el: MiniElement, file: { size: number; name: string }) {
  el.value = file.name;
  el.files = [file];
  const props = getReactProps(el);
  if (typeof props.onChange === "function") {
    props.onChange({ target: el, currentTarget: el });
  }
}

function createMemoryStorage(overrides?: {
  onSetItem?: (k: string, v: string) => void;
  onRemoveItem?: (k: string) => void;
}) {
  const map = new Map<string, string>();
  let setItemCalls = 0;
  let removeItemCalls = 0;
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      removeItemCalls += 1;
      overrides?.onRemoveItem?.(key);
      map.delete(key);
    },
    setItem(key: string, value: string) {
      setItemCalls += 1;
      overrides?.onSetItem?.(key, value);
      map.set(key, String(value));
    },
  };
  return {
    storage,
    map,
    get setItemCalls() {
      return setItemCalls;
    },
    get removeItemCalls() {
      return removeItemCalls;
    },
    resetCounts() {
      setItemCalls = 0;
      removeItemCalls = 0;
    },
  };
}

class FakeFileReader {
  static instances: FakeFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  readyState = 0;
  aborted = false;
  onload: (() => void) | null = null;
  onabort: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readAsText() {
    this.readyState = 1;
    FakeFileReader.instances.push(this);
  }
  abort() {
    this.aborted = true;
    this.readyState = 2;
    this.onabort?.();
  }
  finishLoad(result: string | ArrayBuffer | null) {
    this.result = result;
    this.readyState = 2;
    this.onload?.();
  }
  finishError() {
    this.readyState = 2;
    this.onerror?.();
  }
  finishExternalAbort() {
    this.readyState = 2;
    this.onabort?.();
  }
}

function mountWithMiniDom(storage: Storage) {
  const doc = new MiniDoc();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevLSDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  const prevFR = (globalThis as Record<string, unknown>).FileReader;
  const prevIFrame = (globalThis as Record<string, unknown>).HTMLIFrameElement;
  const prevCreateUrl = URL.createObjectURL;
  const prevRevokeUrl = URL.revokeObjectURL;

  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  let urlCounter = 0;
  let nextUrlOverride: (() => unknown) | null = null;

  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = globalThis;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = class HTMLIFrameElement {};
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
  (globalThis as Record<string, unknown>).FileReader = FakeFileReader;
  URL.createObjectURL = () => {
    if (nextUrlOverride) return nextUrlOverride() as string;
    const u = `blob:http://localhost/cst-test-${++urlCounter}`;
    createdUrls.push(u);
    return u;
  };
  URL.revokeObjectURL = (u: string) => {
    revokedUrls.push(u);
  };

  let root: Root | null = null;
  act(() => {
    root = createRoot(container as unknown as Element);
  });

  return {
    doc,
    container,
    createdUrls,
    revokedUrls,
    setNextUrlOverride(fn: (() => unknown) | null) {
      nextUrlOverride = fn;
    },
    render(el: ReturnType<typeof createElement>) {
      act(() => {
        root?.render(createElement(StrictMode, null, el));
      });
    },
    unmount() {
      act(() => {
        root?.unmount();
      });
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      if (prevLSDesc) Object.defineProperty(globalThis, "localStorage", prevLSDesc);
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct;
      (globalThis as Record<string, unknown>).FileReader = prevFR;
      (globalThis as Record<string, unknown>).HTMLIFrameElement = prevIFrame;
      URL.createObjectURL = prevCreateUrl;
      URL.revokeObjectURL = prevRevokeUrl;
    },
  };
}

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to exist`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Issue #1325: 色空間変換（CST）スタジオ — 色科学・永続化・厳格検証・本物 DOM", () => {
  beforeEach(() => {
    __resetCstStoreForTests();
    FakeFileReader.instances = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1. ガンマ伝達関数 11種入力 / 6種出力の正逆往復精度・負リニア防御・許容集合分離", () => {
    expect(CST_INPUT_GAMMAS).toHaveLength(11);
    expect(CST_OUTPUT_GAMMAS).toHaveLength(6);
    expect(CST_GAMUTS).toHaveLength(9);

    const logGammas = new Set([
      "arri_logc3",
      "arri_logc4",
      "sony_slog3",
      "red_log3g10",
      "panasonic_vlog",
      "acescct",
      "davinci_intermediate",
    ]);

    for (const gamma of CST_INPUT_GAMMAS) {
      for (const enc of [0.0, 0.05, 0.18, 0.5, 0.9]) {
        const back = encodeGamma(gamma, decodeGamma(gamma, enc));
        expect(Number.isFinite(back)).toBe(true);
        expect(Object.is(back, -0)).toBe(false);
        expect(Math.abs(back - enc), `${gamma} enc=${enc}`).toBeLessThan(1e-4);
      }
      const linPts = logGammas.has(gamma)
        ? [0.0, 0.01, 0.18, 0.5, 1.0, 4.0]
        : [0.0, 0.01, 0.18, 0.5, 1.0];
      for (const lin of linPts) {
        const back = decodeGamma(gamma, encodeGamma(gamma, lin));
        expect(Number.isFinite(back)).toBe(true);
        expect(Math.abs(back - lin), `${gamma} lin=${lin}`).toBeLessThan(1e-4);
      }
      // Negative linear input must never yield NaN
      expect(Number.isFinite(encodeGamma(gamma, -0.05))).toBe(true);
    }

    // Output gamma rejects camera-only Log (e.g. arri_logc3)
    const badOut = validateCstParams({
      ...createDefaultCstParams(),
      outputGamma: "arri_logc3",
    });
    expect(badOut.ok).toBe(false);
  });

  it("2. 恒等変換3構成・EV+2(4倍)・温度/ティント方向性・Bradford中性グレー・圧縮3種・トーンマップ4種・6見本", () => {
    const samplePts: ReadonlyArray<readonly [number, number, number]> = [
      [0, 0, 0],
      [0.18, 0.18, 0.18],
      [0.5, 0.5, 0.5],
      [1, 1, 1],
      [0.7, 0.3, 0.1],
      [0.2, 0.8, 0.5],
    ];

    const identityConfigs: CstParams[] = [
      {
        ...createDefaultCstParams(),
        inputGamut: "rec709",
        inputGamma: "rec709",
        workingGamut: "rec709",
        outputGamut: "rec709",
        outputGamma: "rec709",
        toneMapping: "none",
        gamutCompression: "none",
      },
      {
        ...createDefaultCstParams(),
        inputGamut: "aces_ap1",
        inputGamma: "acescct",
        workingGamut: "aces_ap1",
        outputGamut: "aces_ap1",
        outputGamma: "acescct",
        toneMapping: "none",
        gamutCompression: "none",
      },
      {
        ...createDefaultCstParams(),
        inputGamut: "rec709",
        inputGamma: "rec709",
        workingGamut: "davinci_wg",
        outputGamut: "rec709",
        outputGamma: "rec709",
        toneMapping: "none",
        gamutCompression: "none",
      },
    ];
    for (const cfg of identityConfigs) {
      for (const pt of samplePts) {
        const out = evaluateColorSpaceTransform(pt, cfg);
        expect(Math.abs(out[0] - pt[0])).toBeLessThan(1e-4);
        expect(Math.abs(out[1] - pt[1])).toBeLessThan(1e-4);
        expect(Math.abs(out[2] - pt[2])).toBeLessThan(1e-4);
      }
    }
    expect(computeCstMetrics(identityConfigs[0]).gamutCoverageRatioPct).toBe(100);

    // Exposure EV +2 => 4x decoded linear ratio
    const baseGray = encodeGamma("rec709", 0.18);
    const ev0 = evaluateColorSpaceTransform([baseGray, baseGray, baseGray], identityConfigs[0])[0];
    const ev2 = evaluateColorSpaceTransform([baseGray, baseGray, baseGray], {
      ...identityConfigs[0],
      exposureEv: 2,
    })[0];
    expect(decodeGamma("rec709", ev2) / decodeGamma("rec709", ev0)).toBeCloseTo(4.0, 2);

    // Temperature & Tint directionality
    const warm = evaluateColorSpaceTransform([baseGray, baseGray, baseGray], {
      ...identityConfigs[0],
      temperatureShift: 50,
    });
    const cool = evaluateColorSpaceTransform([baseGray, baseGray, baseGray], {
      ...identityConfigs[0],
      temperatureShift: -50,
    });
    expect(warm[0] - warm[2]).toBeGreaterThan(0.02);
    expect(cool[2] - cool[0]).toBeGreaterThan(0.02);

    const magenta = evaluateColorSpaceTransform([baseGray, baseGray, baseGray], {
      ...identityConfigs[0],
      tintShift: 50,
    });
    const green = evaluateColorSpaceTransform([baseGray, baseGray, baseGray], {
      ...identityConfigs[0],
      tintShift: -50,
    });
    expect(magenta[0] - magenta[1]).toBeGreaterThan(0.01);
    expect(green[1] - green[0]).toBeGreaterThan(0.01);

    // Bradford D60->D65 neutral gray (ACEScct encoded 0.18)
    const acescctMid = encodeGamma("acescct", 0.18);
    const d60ToD65 = evaluateColorSpaceTransform([acescctMid, acescctMid, acescctMid], {
      ...createDefaultCstParams(),
      inputGamut: "aces_ap1",
      inputGamma: "acescct",
      workingGamut: "aces_ap1",
      outputGamut: "rec709",
      outputGamma: "rec709",
      toneMapping: "none",
      gamutCompression: "none",
    });
    expect(Math.max(...d60ToD65) - Math.min(...d60ToD65)).toBeLessThan(1e-3);

    // Coverage ratio direction
    const arriPreset = must(
      CST_PRESETS.find((p) => p.id === "arri_logc3_to_rec709"),
      "arri preset",
    );
    expect(computeCstMetrics(arriPreset.params).gamutCoverageRatioPct).toBeGreaterThan(100);
    expect(
      computeCstMetrics({ ...identityConfigs[0], outputGamut: "rec2020" }).gamutCoverageRatioPct,
    ).toBeLessThan(100);

    // Gamut compression 3 modes mutually distinct on wide-gamut pure red
    const wideCfg: CstParams = {
      ...arriPreset.params,
      toneMapping: "none",
    };
    const wideIn: readonly [number, number, number] = [
      encodeGamma("arri_logc3", 0.9),
      encodeGamma("arri_logc3", 0.01),
      encodeGamma("arri_logc3", 0.01),
    ];
    const cNone = evaluateColorSpaceTransform(wideIn, { ...wideCfg, gamutCompression: "none" });
    const cHard = evaluateColorSpaceTransform(wideIn, {
      ...wideCfg,
      gamutCompression: "hard_clip",
    });
    const cSmooth = evaluateColorSpaceTransform(wideIn, {
      ...wideCfg,
      gamutCompression: "smooth_compress",
    });
    const maxDiff = (a: readonly [number, number, number], b: readonly [number, number, number]) =>
      Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
    expect(maxDiff(cNone, cHard)).toBeGreaterThan(1e-3);
    expect(maxDiff(cHard, cSmooth)).toBeGreaterThan(1e-3);
    expect(maxDiff(cNone, cSmooth)).toBeGreaterThan(1e-3);
    expect(
      computeCstMetrics({ ...wideCfg, gamutCompression: "smooth_compress" })
        .maxSaturationRetentionPct,
    ).toBeGreaterThan(0);

    // Tone mapping 4 modes all pairwise distinct on high-luminance saturated input
    const tmModes = ["none", "luminance_rolloff", "davinci_sat_preserve", "aces_filmic"] as const;
    const hiIn: readonly [number, number, number] = [
      encodeGamma("arri_logc3", 3.0),
      encodeGamma("arri_logc3", 1.0),
      encodeGamma("arri_logc3", 0.2),
    ];
    const tmOuts = tmModes.map((toneMapping) =>
      evaluateColorSpaceTransform(hiIn, {
        ...arriPreset.params,
        inputGamut: "rec709",
        workingGamut: "rec709",
        outputGamut: "rec709",
        outputGamma: "davinci_intermediate",
        gamutCompression: "none",
        toneMapping,
      }),
    );
    for (let i = 0; i < tmOuts.length; i += 1) {
      for (let j = i + 1; j < tmOuts.length; j += 1) {
        expect(maxDiff(tmOuts[i], tmOuts[j]), `${tmModes[i]} vs ${tmModes[j]}`).toBeGreaterThan(
          1e-3,
        );
      }
    }

    // HDR10 PQ 1000 nits headroom > SDR 100 nits
    const hdrPreset = must(
      CST_PRESETS.find((p) => p.id === "slog3_to_hdr10_pq"),
      "hdr preset",
    );
    const sdrPreset = must(
      CST_PRESETS.find((p) => p.id === "sony_slog3_to_rec709"),
      "sdr preset",
    );
    expect(computeCstMetrics(hdrPreset.params).highlightRolloffHeadroomPct).toBeGreaterThan(
      computeCstMetrics(sdrPreset.params).highlightRolloffHeadroomPct,
    );

    // All 6 presets produce finite normalized metrics
    expect(CST_PRESETS).toHaveLength(6);
    for (const p of CST_PRESETS) {
      const m = computeCstMetrics(p.params);
      for (const v of Object.values(m)) {
        if (typeof v === "number") {
          expect(Number.isFinite(v)).toBe(true);
          expect(Object.is(v, -0)).toBe(false);
        }
      }
    }
  });

  it("3. 5形式書き出し（.cube 17^3 R最速 / JSON / CSV / MD / SVG）と厳格サニタイズ", () => {
    const p = { ...createDefaultCstParams(), label: 'Test\n"A" /Users/alice/clip.mov v1.0 1/2' };
    const cube = exportCstCubeLut(p, 17);
    const lines = cube.trim().split("\n");
    expect(lines[0]).toContain("Local color science preview");
    expect(lines[1]).not.toContain("\n");
    expect(lines[1]).toContain("TITLE ");
    expect(cube).toContain("LUT_3D_SIZE 17");
    const dataLines = lines.slice(5);
    expect(dataLines).toHaveLength(17 ** 3);
    for (const dl of dataLines) {
      expect(dl).not.toMatch(/[eE]/);
      const cols = dl.split(" ");
      expect(cols).toHaveLength(3);
      for (const c of cols) {
        const n = Number(c);
        expect(Number.isFinite(n)).toBe(true);
        expect(n).toBeGreaterThanOrEqual(0);
        expect(n).toBeLessThanOrEqual(1);
      }
    }
    // Check known indices: 0=(0,0,0), 1=(1/16,0,0), 17=(0,1/16,0), 289=(0,0,1/16), 4912=(1,1,1)
    const checks: Array<[number, readonly [number, number, number]]> = [
      [0, [0, 0, 0]],
      [1, [1 / 16, 0, 0]],
      [17, [0, 1 / 16, 0]],
      [289, [0, 0, 1 / 16]],
      [4912, [1, 1, 1]],
    ];
    for (const [idx, inp] of checks) {
      const expected = evaluateColorSpaceTransform(inp, p).map((v) => Math.max(0, Math.min(1, v)));
      const got = dataLines[idx].split(" ").map(Number);
      for (let ch = 0; ch < 3; ch += 1) {
        expect(Math.abs(got[ch] - expected[ch])).toBeLessThan(1e-5);
      }
    }
    // Empty title fallback
    expect(exportCstCubeLut({ ...p, label: "\u0007\n" }, 2)).toContain('TITLE "Shitateya CST LUT"');

    // Strict JSON scanner
    expect(scanStrictJson(`"${"a".repeat(MAX_CST_PACK_BYTES - 2)}"`).ok).toBe(true);
    expect(scanStrictJson(`"${"a".repeat(MAX_CST_PACK_BYTES - 1)}"`).ok).toBe(false);
    expect(scanStrictJson("\uFEFF{}").ok).toBe(false);
    expect(scanStrictJson('{"a\\nb":1}').ok).toBe(false);
    expect(scanStrictJson('{"a\\tb":1}').ok).toBe(false);
    expect(scanStrictJson('{"\\u005f\\u005fproto\\u005f\\u005f":1}').ok).toBe(false);
    expect(scanStrictJson('{"__quarantined":1}').ok).toBe(false);
    expect(scanStrictJson('{"a":1e309}').ok).toBe(false);
    expect(scanStrictJson('{"a":-1e309}').ok).toBe(false);
    expect(scanStrictJson('{"a":1,"a":2}').ok).toBe(false);
    expect(scanStrictJson('{"a":\uD800}').ok).toBe(false);
    expect(scanStrictJson('{"a":1,}').ok).toBe(false);
    expect(scanStrictJson('{"a":01}').ok).toBe(false);
    expect(
      scanStrictJson(`${"[".repeat(MAX_CST_JSON_DEPTH)}1${"]".repeat(MAX_CST_JSON_DEPTH)}`).ok,
    ).toBe(true);
    expect(
      scanStrictJson(`${"[".repeat(MAX_CST_JSON_DEPTH + 1)}1${"]".repeat(MAX_CST_JSON_DEPTH + 1)}`)
        .ok,
    ).toBe(false);
    expect(scanStrictJson(`[${"1,".repeat(MAX_CST_PACK_NODES - 2)}1]`).ok).toBe(true);
    expect(scanStrictJson(`[${"1,".repeat(MAX_CST_PACK_NODES)}1]`).ok).toBe(false);
    expect(validateCstLabel("ok\n").ok).toBe(false);
    expect(validateCstLabel("ok\uD800").ok).toBe(false);

    // CSV sanitizer
    const csv = exportCstCsv({ ...p, label: "\u3000=CMD()" });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1)).not.toContain("\uFEFF");
    expect(sanitizeCsvCell("\u00A0=1+1")).toMatch(/^'/);
    expect(sanitizeCsvCell("\t=1+1")).toMatch(/^'/);
    expect(sanitizeCsvCell("\r+1")).toBe('"\'\r+1"');
    expect(sanitizeCsvCell("-12.5")).toBe("-12.5");
    expect(stripLocalPaths("https://example.com/a /Users/bob/f.mov v1.0 1/2")).toBe(
      "https://example.com/a [path-redacted] v1.0 1/2",
    );
    expect(formatFiniteOrDash(Number.NaN)).toBe("—");

    // Markdown sanitizer
    const md = exportCstMarkdown({ ...p, label: "java\u200Bscript:alert(1) &#106;avascript:x" });
    expect(md).toContain(CST_PREVIEW_NOTICE);
    expect(md.toLowerCase()).not.toContain("javascript:");
    expect(sanitizeMarkdownCell("&#x6a;ava&colon;alert(1)")).not.toMatch(/javascript:/i);
    expect(sanitizeMarkdownCell("java&tab;script:alert(1)")).toContain("\\[blocked\\]");
    expect(sanitizeMarkdownCell("java&newline;script:alert(1)")).toContain("\\[blocked\\]");
    expect(sanitizeMarkdownCell("java&nbsp;script:alert(1)")).toContain("\\[blocked\\]");
    expect(sanitizeMarkdownCell("java\u00A0script:alert(1)")).toContain("\\[blocked\\]");
    // 10-layer nested HTML entity encoding exceeds 8-pass limit => fail-closed "[blocked]"
    let nestedEntity = "&#97;";
    for (let i = 0; i < 9; i += 1) {
      nestedEntity = nestedEntity.replace(/&/g, "&amp;");
    }
    const nested10 = `j${nestedEntity}vascript:alert(1)`;
    expect(sanitizeMarkdownCell(nested10)).toBe("[blocked]");
    // Verify subsequent call is never affected by sticky/global lastIndex
    expect(sanitizeMarkdownCell("javascript:alert(2)")).toContain("\\[blocked\\]");
    expect(sanitizeMarkdownCell("a|b[c](d)*e_f`g")).toContain("\\|");

    // JSON export & round-trip
    const json = exportCstJson(createDefaultCstParams(), "clip-1");
    expect(json).toContain(CST_PREVIEW_NOTICE);
    expect(parseCstImportPackJson(json).ok).toBe(true);

    // SVG export
    const svg = exportCstSvg({ ...createDefaultCstParams(), label: "<script>x</script>" });
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).not.toContain("var(--");
    expect(svg).not.toContain("<script>");
    expect(svg).not.toContain("<foreignObject>");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain(CST_PREVIEW_NOTICE);
  });

  it("4. 50段 Undo/Redo・汚染キー6種配列往復・未ハイドレート・隔離・3点ロールバック(再例外無クラッシュ)", () => {
    // Unhydrated / SecurityError getter
    const prevLS = (globalThis as Record<string, unknown>).localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });
    expect(getCstScopeSnapshot("clip-sec").params.inputGamma).toBe("arri_logc3");
    // Restore memory storage
    const mem = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: mem.storage,
    });

    try {
      // 50-step Undo/Redo cap
      for (let i = 1; i <= MAX_CST_HISTORY + 5; i += 1) {
        const res = commitCstParams("clip-hist", {
          ...createDefaultCstParams(),
          exposureEv: (i % 40) * 0.05 - 1,
        });
        expect(res.ok).toBe(true);
      }
      let undone = 0;
      while (getCstScopeSnapshot("clip-hist").canUndo) {
        expect(undoCstParams("clip-hist").ok).toBe(true);
        undone += 1;
      }
      expect(undone).toBe(MAX_CST_HISTORY);
      expect(redoCstParams("clip-hist").ok).toBe(true);

      // All 6 polluted keys round-trip cleanly via entry array
      __resetCstStoreForTests();
      mem.map.clear();
      const pollutedKeys = [
        "__proto__",
        "constructor",
        "prototype",
        "toString",
        "hasOwnProperty",
        "valueOf",
        "__quarantined",
      ];
      for (let i = 0; i < pollutedKeys.length; i += 1) {
        const key = pollutedKeys[i];
        expect(
          commitCstParams(key, {
            ...createDefaultCstParams(),
            exposureEv: Number((-1 + i * 0.25).toFixed(2)),
          }).ok,
        ).toBe(true);
      }
      __resetCstStoreForTests();
      for (let i = 0; i < pollutedKeys.length; i += 1) {
        expect(getCstScopeSnapshot(pollutedKeys[i]).params.exposureEv).toBe(
          Number((-1 + i * 0.25).toFixed(2)),
        );
      }
      expect(({} as Record<string, unknown>).exposureEv).toBeUndefined();

      // Per-scope >1 MiB entry isolates ONLY that scope (never top-level corruption!)
      __resetCstStoreForTests();
      const bigLabel = "x".repeat(MAX_CST_PACK_BYTES + 100);
      const validEntry = ["clip-ok", createDefaultCstParams()];
      const hugeEntry = ["clip-big", { ...createDefaultCstParams(), label: bigLabel }];
      const payload = JSON.stringify({
        format: CST_STORAGE_FORMAT,
        version: CST_STORAGE_VERSION,
        entries: [validEntry, hugeEntry],
        quarantinedEntries: [],
      });
      expect(payload.length).toBeLessThan(MAX_CST_STORAGE_BYTES);
      mem.map.set(CST_STORAGE_KEY, payload);
      mem.resetCounts();

      const snapBig = getCstScopeSnapshot("clip-big");
      expect(snapBig.readOnlyCacheCorrupted).toBe(false);
      expect(snapBig.quarantined).toBe(true);
      expect(mem.setItemCalls).toBe(0); // Read-only hydration!
      expect(commitCstParams("clip-big", { ...createDefaultCstParams(), exposureEv: 1 }).ok).toBe(
        false,
      );
      expect(commitCstParams("clip-ok", { ...createDefaultCstParams(), exposureEv: 1.5 }).ok).toBe(
        true,
      );
      expect(getCstScopeSnapshot("clip-big").quarantined).toBe(true); // Preserved across sibling save
      expect(clearCstScopeQuarantine("clip-big").ok).toBe(true);
      expect(getCstScopeSnapshot("clip-big").quarantined).toBe(false);

      // 3-point rollback when setItem throws (including throwing during rollback!)
      __resetCstStoreForTests();
      mem.map.clear();
      commitCstParams("clip-rb", { ...createDefaultCstParams(), exposureEv: 0.5 });
      const prevRaw = must(mem.map.get(CST_STORAGE_KEY), "prevRaw");
      const throwMem = createMemoryStorage({
        onSetItem() {
          throw new Error("QuotaExceededError");
        },
      });
      throwMem.map.set(CST_STORAGE_KEY, prevRaw);
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: throwMem.storage,
      });
      const failRes = commitCstParams("clip-rb", { ...createDefaultCstParams(), exposureEv: 2.0 });
      expect(failRes.ok).toBe(false);
      expect(getCstScopeSnapshot("clip-rb").params.exposureEv).toBe(0.5);
      expect(throwMem.map.get(CST_STORAGE_KEY)).toBe(prevRaw);

      // Top-level corruption blocks writes across all scopes
      __resetCstStoreForTests();
      const badMem = createMemoryStorage();
      badMem.map.set(CST_STORAGE_KEY, "{broken");
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: badMem.storage,
      });
      expect(getCstScopeSnapshot("clip-any").readOnlyCacheCorrupted).toBe(true);
      expect(badMem.setItemCalls).toBe(0);
      expect(commitCstParams("clip-any", { ...createDefaultCstParams(), exposureEv: 1 }).ok).toBe(
        false,
      );
      expect(badMem.map.get(CST_STORAGE_KEY)).toBe("{broken");
      expect(clearCstTopLevelCorruption().ok).toBe(true);
      expect(getCstScopeSnapshot("clip-any").readOnlyCacheCorrupted).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: prevLS });
    }
  });

  it("5. 本物 DOM (React 19 + StrictMode): 折りたたみ時警告/解除・LIFO Escape・clip切替・FileReader・2連打・blob 3点・KB防御", () => {
    const mem = createMemoryStorage();
    // Seed clip-B as quarantined while clip-A is clean
    mem.map.set(
      CST_STORAGE_KEY,
      JSON.stringify({
        format: CST_STORAGE_FORMAT,
        version: CST_STORAGE_VERSION,
        entries: [
          ["clip-A", createDefaultCstParams()],
          ["clip-B", { ...createDefaultCstParams(), peakNits: 999999 }],
        ],
        quarantinedEntries: [],
      }),
    );

    const h = mountWithMiniDom(mem.storage);
    try {
      // Initial collapsed render inside ColorNodeGraphPanel MUST call setItem 0 times
      h.render(
        createElement(ColorNodeGraphPanel, {
          graph: createDefaultColorNodeGraph(),
          liveStatus: {
            primaryModified: false,
            hslEnabled: false,
            powerWindowEnabled: false,
            lutActive: false,
          },
          clipScopeKey: "clip-A",
          onSelectNode: () => {},
          onToggleNodeBypass: () => {},
          onResetNode: () => {},
          onAddSerialNode: () => {},
          onRemoveNode: () => {},
          onSetTopology: () => {},
          onApplyTemplate: () => {},
          onUpdateSerialGrade: () => {},
        }),
      );
      expect(mem.setItemCalls).toBe(0);
      expect(h.container.findByTestId("color-space-transform-body")).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // Switch to quarantined clip-B while STILL collapsed => alert banner & clear button visible, 0 setItem!
      h.render(createElement(ColorSpaceTransformStudioPanel, { clipScopeKey: "clip-B" }));
      expect(mem.setItemCalls).toBe(0);
      expect(h.container.findAllByRole("alert")).toHaveLength(1);
      const clearBtn = must(
        h.container.findByTestId("cst-clear-protection-btn"),
        "clear protection btn",
      );
      expect(clearBtn).not.toBeNull();

      // Open recovery confirm modal while collapsed + test LIFO Escape
      const outerEsc = vi.fn();
      const unregOuter = registerModalEscapeHandler(outerEsc);
      act(() => {
        clickReact(clearBtn);
      });
      expect(h.container.findByTestId("cst-confirm-modal")).not.toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(true);
      act(() => {
        invokeTopModalEscapeHandler(); // Closes CST modal FIRST (LIFO)
      });
      expect(h.container.findByTestId("cst-confirm-modal")).toBeNull();
      expect(outerEsc).not.toHaveBeenCalled();
      unregOuter();
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // Re-open recovery confirm modal & double-click with two distinct nativeEvents => single setItem!
      act(() => {
        clickReact(clearBtn);
      });
      const okBtn = must(h.container.findByTestId("cst-confirm-ok"), "confirm ok");
      act(() => {
        clickReact(okBtn, { id: 1 });
        clickReact(okBtn, { id: 2 });
      });
      expect(mem.setItemCalls).toBe(1);
      expect(h.container.findAllByRole("alert")).toHaveLength(0);
      expect(h.container.findAllByRole("status")).toHaveLength(1);

      // Expand & test FileReader (abort before 0B/oversize check, self-abort silent vs external abort alert)
      const toggle = must(h.container.findByTestId("color-space-transform-toggle"), "cst toggle");
      act(() => {
        clickReact(toggle);
      });
      expect(h.container.findByTestId("color-space-transform-body")).not.toBeNull();

      const fileInput = must(h.container.findByTestId("cst-import-file-input"), "cst file input");
      act(() => {
        changeFileInputReact(fileInput, { size: 128, name: "a.json" });
      });
      expect(fileInput.value).toBe(""); // Reset for re-selection
      const reader1 = FakeFileReader.instances[FakeFileReader.instances.length - 1];
      // Oversize file MUST abort reader1 BEFORE returning size error
      act(() => {
        changeFileInputReact(fileInput, { size: MAX_CST_PACK_BYTES + 1, name: "huge.json" });
      });
      expect(reader1.aborted).toBe(true);
      expect(h.container.findAllByRole("alert")).toHaveLength(1);

      // External onabort shows error alert
      act(() => {
        changeFileInputReact(fileInput, { size: 64, name: "ext.json" });
      });
      const reader2 = FakeFileReader.instances[FakeFileReader.instances.length - 1];
      act(() => {
        reader2.finishExternalAbort();
      });
      expect(h.container.findByTestId("cst-alert")?.textContent).toContain("外部から中断");

      // Valid load -> confirm modal -> Cancel leaves state unchanged -> reopen & collapse closes import modal
      const validJson = exportCstJson({ ...createDefaultCstParams(), exposureEv: 1.25 }, "clip-B");
      act(() => {
        changeFileInputReact(fileInput, { size: validJson.length, name: "ok.json" });
      });
      const reader3 = FakeFileReader.instances[FakeFileReader.instances.length - 1];
      act(() => {
        reader3.finishLoad(validJson);
      });
      expect(h.container.findByTestId("cst-confirm-modal")).not.toBeNull();
      act(() => {
        clickReact(must(h.container.findByTestId("cst-confirm-cancel"), "confirm cancel"));
      });
      expect(getCstScopeSnapshot("clip-B").params.exposureEv).toBe(0);
      // Reopen & collapse => closes body import modal cleanly
      act(() => {
        clickReact(must(h.container.findByTestId("cst-import-apply-btn"), "import apply"));
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);
      act(() => {
        clickReact(toggle);
      });
      expect(h.container.findByTestId("cst-confirm-modal")).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // Re-expand & test all 5 blob export buttons + invalid blob URL suppresses success status
      act(() => {
        clickReact(toggle);
      });
      for (const testId of [
        "cst-export-cube",
        "cst-export-json",
        "cst-export-csv",
        "cst-export-md",
        "cst-export-svg",
      ]) {
        const prevRevoked = h.revokedUrls.length;
        act(() => {
          clickReact(must(h.container.findByTestId(testId), testId));
        });
        expect(h.revokedUrls.length).toBe(prevRevoked + 1);
        expect(h.container.findByTestId("cst-status")).not.toBeNull();
      }
      // Invalid blob URL must suppress success notice
      h.setNextUrlOverride(() => "javascript:alert(1)");
      act(() => {
        clickReact(must(h.container.findByTestId("cst-export-cube"), "export cube"));
      });
      expect(h.container.findByTestId("cst-status")).toBeNull();
      expect(h.container.findByTestId("cst-alert")).not.toBeNull();
      h.setNextUrlOverride(null);

      // Button keyboard guard: IME / keyCode 229 / repeat / Ctrl+Enter prevented, Ctrl+S NOT prevented
      const resetBtn = must(h.container.findByTestId("cst-reset-btn"), "reset btn");
      expect(keyDownReact(resetBtn, { key: "Enter", isComposing: true }).defaultPrevented).toBe(
        true,
      );
      expect(keyDownReact(resetBtn, { key: " ", keyCode: 229 }).defaultPrevented).toBe(true);
      expect(keyDownReact(resetBtn, { key: "Enter", repeat: true }).defaultPrevented).toBe(true);
      expect(keyDownReact(resetBtn, { key: "s", ctrlKey: true }).defaultPrevented).toBe(false);
      expect(keyDownReact(resetBtn, { key: "1", altKey: true }).defaultPrevented).toBe(false);

      // Invalid numeric input sets aria-invalid="true" and single role="alert", blur clears
      const evInput = must(h.container.findByTestId("cst-exposure-ev"), "ev input");
      act(() => {
        changeInputReact(evInput, "99");
      });
      expect(evInput.getAttribute("aria-invalid")).toBe("true");
      expect(h.container.findAllByRole("alert")).toHaveLength(1);
      act(() => {
        evInput.blur();
      });
      expect(evInput.getAttribute("aria-invalid")).toBeNull();
      expect(h.container.findAllByRole("alert")).toHaveLength(0);
    } finally {
      h.unmount();
    }
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  it("6. テーマ・設計規約静的検査（固定色・rgba・<10px・truncate・maxLength・keydown 禁止）", () => {
    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/features/timeline/ColorSpaceTransformStudioPanel.tsx"),
      "utf8",
    );
    const storeSrc = readFileSync(
      resolve(process.cwd(), "src/features/timeline/colorSpaceTransformStore.ts"),
      "utf8",
    );
    for (const [name, src] of [
      ["ColorSpaceTransformStudioPanel.tsx", panelSrc],
      ["colorSpaceTransformStore.ts", storeSrc],
    ] as const) {
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
      expect(codeOnly, `${name} hex`).not.toMatch(/#[0-9a-fA-F]{3,8}/);
      expect(src, `${name} rgba`).not.toContain("rgba(");
      expect(src, `${name} <10px`).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
      expect(src, `${name} fractional px`).not.toMatch(/text-\[\d+\.\d+px\]/);
      expect(src, `${name} disabled:opacity`).not.toMatch(/disabled:opacity-\d+/);
      expect(src, `${name} opacity-*`).not.toMatch(/\bopacity-(?:30|40|45|50|60|70|80|95)\b/);
      expect(src, `${name} truncate`).not.toMatch(/\btruncate\b/);
      expect(src, `${name} maxLength`).not.toContain("maxLength=");
      expect(src, `${name} bg/border/text white/black`).not.toMatch(
        /\b(?:bg|border|text)-(?:white|black)\b/,
      );
      expect(src, `${name} window keydown`).not.toContain('window.addEventListener("keydown"');
    }
    expect(panelSrc).toContain("useId()");
    expect(panelSrc).toContain("break-words");
  });
});
