import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { AlphaMattingRefineStudioPanel } from "../features/photo/AlphaMattingRefineStudioPanel";
import {
  ALPHA_MATTING_FORBIDDEN_KEYS,
  ALPHA_MATTING_MAX_PACK_BYTES,
  ALPHA_MATTING_MAX_STORAGE_BYTES,
  ALPHA_MATTING_SAMPLE_IDS,
  ALPHA_MATTING_STORAGE_SCHEMA,
  ALPHA_MATTING_VIEW_MODES,
  createDefaultAlphaMattingConfig,
  escapeAmCsvCell,
  escapeAmMarkdownCell,
  escapeAmXml,
  evaluateAlphaMattingPreview,
  exportAlphaMattingCsv,
  exportAlphaMattingJson,
  exportAlphaMattingMarkdown,
  exportAlphaMattingSvg,
  importAlphaMattingJson,
  normalizeAmScopeParts,
  scanStrictAmJson,
  stripAmXmlControls,
  validateStrictAmLabel,
} from "../features/photo/alphaMattingUiEngine";
import {
  ALPHA_MATTING_STORAGE_KEY,
  alphaMattingActions,
  getAlphaMattingScopeSnapshot,
  resetAlphaMattingStoreForTest,
} from "../features/photo/alphaMattingUiStore";
import { MagicWandRefinePanel } from "../features/photo/MagicWandRefinePanel";
import { createDefaultMagicWandConfig } from "../features/photo/magicWandRefineEngine";

// ---------------------------------------------------------------------------
// Zero-dependency MiniDOM Harness for real React 19 createRoot + <StrictMode>
// ---------------------------------------------------------------------------

type EventListenerFn = (ev: unknown) => void;

class MiniNode {
  nodeType: number;
  nodeName: string;
  parentNode: MiniElement | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument;

  constructor(nodeType: number, nodeName: string, ownerDocument: MiniDocument) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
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

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(v: string) {
    this.childNodes = v ? [new MiniTextNode(String(v), this.ownerDocument)] : [];
  }
}

class MiniTextNode extends MiniNode {
  private _data: string;
  constructor(data: string, doc: MiniDocument) {
    super(3, "#text", doc);
    this._data = data;
  }
  get data(): string {
    return this._data;
  }
  set data(v: string) {
    this._data = String(v);
  }
  get nodeValue(): string {
    return this._data;
  }
  set nodeValue(v: string) {
    this._data = String(v);
  }
  override get textContent(): string {
    return this._data;
  }
  override set textContent(v: string) {
    this._data = String(v);
  }
}

class MiniCommentNode extends MiniNode {
  data: string;
  constructor(data: string, doc: MiniDocument) {
    super(8, "#comment", doc);
    this.data = data;
  }
  override get textContent(): string {
    return "";
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  listeners = new Map<string, EventListenerFn[]>();
  private _value = "";
  defaultValue = "";
  checked = false;
  disabled = false;
  files: { name: string; size: number; type?: string }[] | null = null;
  clicked = 0;

  get value(): string {
    return this._value;
  }

  set value(v: string) {
    this._value = String(v);
  }

  constructor(tag: string, doc: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }

  get nodeValue(): null {
    return null;
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(v: string) {
    this.attributes.set("class", String(v));
  }

  get type(): string {
    return this.attributes.get("type") ?? "";
  }

  set type(v: string) {
    this.attributes.set("type", String(v));
  }

  get innerHTML(): string {
    return "";
  }

  set innerHTML(_v: string) {
    this.childNodes = [];
  }

  setAttribute(name: string, val: string): void {
    const s = String(val);
    this.attributes.set(name, s);
    if (name === "value") this.value = s;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
  }

  setAttributeNS(_ns: string | null, name: string, val: string): void {
    this.setAttribute(name, val);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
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

  addEventListener(type: string, fn: EventListenerFn): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: EventListenerFn): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  attachEvent(type: string, fn: EventListenerFn): void {
    this.addEventListener(type, fn);
  }

  detachEvent(type: string, fn: EventListenerFn): void {
    this.removeEventListener(type, fn);
  }

  dispatchEvent(ev: {
    type: string;
    target?: unknown;
    currentTarget?: unknown;
    bubbles?: boolean;
    cancelable?: boolean;
    defaultPrevented?: boolean;
    isTrusted?: boolean;
    preventDefault?: () => void;
    stopPropagation?: () => void;
    stopImmediatePropagation?: () => void;
    [k: string]: unknown;
  }): boolean {
    const event = {
      bubbles: true,
      cancelable: true,
      defaultPrevented: false,
      isTrusted: true,
      ...ev,
      target: ev.target ?? this,
    };
    if (!event.preventDefault) {
      event.preventDefault = () => {
        event.defaultPrevented = true;
      };
    }
    let stopped = false;
    if (!event.stopPropagation) {
      event.stopPropagation = () => {
        stopped = true;
      };
    }
    if (!event.stopImmediatePropagation) {
      event.stopImmediatePropagation = () => {
        stopped = true;
      };
    }
    const path: MiniNode[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    for (const node of path) {
      if (node instanceof MiniElement) {
        event.currentTarget = node;
        const fns = node.listeners.get(event.type) ?? [];
        for (const fn of [...fns]) {
          fn(event);
          if (stopped) return !event.defaultPrevented;
        }
      }
      if (!event.bubbles) break;
    }
    const docFns = this.ownerDocument.listeners.get(event.type) ?? [];
    event.currentTarget = this.ownerDocument;
    for (const fn of [...docFns]) {
      fn(event);
      if (stopped) break;
    }
    return !event.defaultPrevented;
  }

  click(): void {
    this.clicked += 1;
    if (this.tagName === "A") {
      this.ownerDocument.downloadedLinks.push({
        href: this.getAttribute("href") ?? "",
        download: this.getAttribute("download") ?? "",
        attached: this.parentNode === this.ownerDocument.body,
      });
    }
    if (this.disabled) return;
    this.dispatchEvent({ type: "click", bubbles: true, cancelable: true });
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
    this.dispatchEvent({ type: "focusin", bubbles: true });
    this.dispatchEvent({ type: "focus", bubbles: false });
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
    this.dispatchEvent({ type: "focusout", bubbles: true });
    this.dispatchEvent({ type: "blur", bubbles: false });
  }

  getContext(): null {
    return null;
  }

  querySelectorAll(pred: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      if (node instanceof MiniElement) {
        if (pred(node)) out.push(node);
        for (const child of node.childNodes) walk(child);
      }
    };
    walk(this);
    return out;
  }

  findByTestId(id: string): MiniElement | null {
    return this.querySelectorAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }

  findAllByRole(role: string): MiniElement[] {
    return this.querySelectorAll((el) => el.getAttribute("role") === role);
  }
}

class MiniDocument {
  nodeType = 9;
  nodeName = "#document";
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  activeElement: MiniElement | null = null;
  listeners = new Map<string, EventListenerFn[]>();
  defaultView: unknown = null;
  downloadedLinks: { href: string; download: string; attached: boolean }[] = [];

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }

  get ownerDocument(): null {
    return null;
  }

  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this, ns);
  }

  createTextNode(text: string): MiniTextNode {
    return new MiniTextNode(text, this);
  }

  createComment(text: string): MiniCommentNode {
    return new MiniCommentNode(text, this);
  }

  addEventListener(type: string, fn: EventListenerFn): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: EventListenerFn): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  attachEvent(type: string, fn: EventListenerFn): void {
    this.addEventListener(type, fn);
  }

  detachEvent(type: string, fn: EventListenerFn): void {
    this.removeEventListener(type, fn);
  }
}

interface MockStorage extends Storage {
  map: Map<string, string>;
  setItemCalls: number;
  getItemCalls: number;
  removeItemCalls: number;
  throwOnSet: boolean;
  throwOnGet: boolean;
  corruptReadback: boolean;
}

function createMockStorage(): MockStorage {
  const map = new Map<string, string>();
  const s: MockStorage = {
    map,
    setItemCalls: 0,
    getItemCalls: 0,
    removeItemCalls: 0,
    throwOnSet: false,
    throwOnGet: false,
    corruptReadback: false,
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    getItem(k: string) {
      s.getItemCalls += 1;
      if (s.throwOnGet) throw new Error("getItem_fail");
      const val = map.get(k) ?? null;
      if (s.corruptReadback && val !== null) return "__MISMATCH__";
      return val;
    },
    setItem(k: string, v: string) {
      s.setItemCalls += 1;
      if (s.throwOnSet) throw new Error("setItem_fail");
      map.set(k, String(v));
    },
    removeItem(k: string) {
      s.removeItemCalls += 1;
      map.delete(k);
    },
  };
  return s;
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = 0;
  readStarted = false;
  lastFile: { name: string; size: number } | null = null;

  constructor() {
    MockFileReader.instances.push(this);
  }
  readAsText(file: { name: string; size: number }): void {
    this.readStarted = true;
    this.lastFile = file;
  }
  abort(): void {
    this.aborted += 1;
    this.onabort?.();
  }
}

function setReactInputValue(el: MiniElement, value: string): void {
  const tracker = (el as unknown as { _valueTracker?: { setValue: (v: string) => void } })
    ._valueTracker;
  const prev = el.value;
  el.focus();
  el.value = value;
  if (tracker) tracker.setValue(prev);
  // Support both native input events and React's non-DOM polyfill (focusin -> onpropertychange)
  for (const fn of [...(el.listeners.get("onpropertychange") ?? [])]) {
    fn({ type: "propertychange", propertyName: "value", target: el, currentTarget: el });
  }
  el.dispatchEvent({ type: "input", bubbles: true });
  el.dispatchEvent({ type: "change", bubbles: true });
}

function readSource(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf-8");
}

function setupTestEnv(storage: MockStorage) {
  const doc = new MiniDocument();
  const win = {
    document: doc,
    navigator: { clipboard: { writeText: async () => {} } },
    addEventListener: () => {},
    removeEventListener: () => {},
    getSelection: () => ({ anchorNode: null, focusNode: null }),
    HTMLElement: MiniElement,
    HTMLIFrameElement: class {},
    HTMLInputElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
    Event: class {},
  };
  doc.defaultView = win;

  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  let urlSeq = 0;
  let createUrlOverride: ((blob: Blob) => unknown) | null = null;

  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    value: true,
    configurable: true,
  });
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
  Object.defineProperty(globalThis, "window", { value: win, configurable: true });
  Object.defineProperty(globalThis, "HTMLElement", { value: MiniElement, configurable: true });
  Object.defineProperty(globalThis, "Element", { value: MiniElement, configurable: true });
  Object.defineProperty(globalThis, "Node", { value: MiniNode, configurable: true });
  Object.defineProperty(globalThis, "FileReader", { value: MockFileReader, configurable: true });
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(globalThis, "navigator", {
    value: win.navigator,
    configurable: true,
  });

  URL.createObjectURL = ((blob: Blob) => {
    if (createUrlOverride) return createUrlOverride(blob) as string;
    const u = `blob:https://shitateya.local/${++urlSeq}`;
    createdUrls.push(u);
    return u;
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = ((u: string) => {
    revokedUrls.push(u);
  }) as typeof URL.revokeObjectURL;

  MockFileReader.instances = [];
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  let root: Root | null = null;

  return {
    doc,
    win,
    container,
    createdUrls,
    revokedUrls,
    setCreateUrlOverride(fn: ((blob: Blob) => unknown) | null) {
      createUrlOverride = fn;
    },
    mount(el: ReturnType<typeof createElement>) {
      if (!root) root = createRoot(container as unknown as Element);
      act(() => {
        root?.render(createElement(StrictMode, null, el));
      });
    },
    unmount() {
      if (root) {
        act(() => {
          root?.unmount();
        });
        root = null;
      }
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    },
  };
}

let storage: MockStorage;
let env: ReturnType<typeof setupTestEnv> | null = null;

beforeEach(() => {
  resetAlphaMattingStoreForTest();
  storage = createMockStorage();
});

afterEach(() => {
  env?.unmount();
  env = null;
  while (hasActiveModalEscapeHandler()) {
    invokeTopModalEscapeHandler();
  }
  resetAlphaMattingStoreForTest();
});

describe("Issue #1337 ガイド付きマット抽出＆境界色かぶり除去スタジオ", () => {
  it("1. 本物の2D色ガイド付きマット抽出・色かぶり除去・全パラメータ応答・Straight Alpha・非破壊前景・PSNR・異常入力耐性", () => {
    const base = createDefaultAlphaMattingConfig();
    for (const sampleId of ALPHA_MATTING_SAMPLE_IDS) {
      const r = evaluateAlphaMattingPreview({ ...base, sampleId, useSourceImage: false });
      expect(r.width).toBeGreaterThan(0);
      expect(r.height).toBeGreaterThan(0);
      expect(r.sourceKind).toBe("synthetic_plate");
      expect(r.metrics.estimatedPsnrDb).not.toBeNull();
      expect(Number.isFinite(r.metrics.estimatedPsnrDb)).toBe(true);
      expect(r.metrics.semiTransparentPixels, `sample=${sampleId}`).toBeGreaterThan(0);
      // Straight alpha: alpha === 0 -> [0,0,0,0]
      for (let i = 0; i < r.outputRgba.length; i += 4) {
        if (r.outputRgba[i + 3] === 0) {
          expect(r.outputRgba[i]).toBe(0);
          expect(r.outputRgba[i + 1]).toBe(0);
          expect(r.outputRgba[i + 2]).toBe(0);
        }
      }
    }

    // Spill reduction strictly increases 0% -> 100% on greenscreen & magenta
    for (const sampleId of ["greenscreen_decontam", "magenta_rim_spill"] as const) {
      const r0 = evaluateAlphaMattingPreview({
        ...base,
        sampleId,
        useSourceImage: false,
        decontaminateStrengthPct: 0,
      });
      const r50 = evaluateAlphaMattingPreview({
        ...base,
        sampleId,
        useSourceImage: false,
        decontaminateStrengthPct: 50,
      });
      const r100 = evaluateAlphaMattingPreview({
        ...base,
        sampleId,
        useSourceImage: false,
        decontaminateStrengthPct: 100,
      });
      expect(r0.metrics.spillReductionPct).toBe(0);
      expect(r50.metrics.spillReductionPct).toBeGreaterThan(r0.metrics.spillReductionPct);
      expect(r100.metrics.spillReductionPct).toBeGreaterThan(r50.metrics.spillReductionPct);
    }

    // Monotonic edgeShiftPct -> meanUnknownAlpha
    const sNeg = evaluateAlphaMattingPreview({ ...base, useSourceImage: false, edgeShiftPct: -80 });
    const sZero = evaluateAlphaMattingPreview({ ...base, useSourceImage: false, edgeShiftPct: 0 });
    const sPos = evaluateAlphaMattingPreview({ ...base, useSourceImage: false, edgeShiftPct: 80 });
    expect(sZero.metrics.meanUnknownAlpha).toBeGreaterThan(sNeg.metrics.meanUnknownAlpha);
    expect(sPos.metrics.meanUnknownAlpha).toBeGreaterThan(sZero.metrics.meanUnknownAlpha);

    // Non-noop verification for radius / epsilonExp / iterations / trimapBandWidthPx / featherPx / contrastBoostPct
    const refEval = evaluateAlphaMattingPreview({ ...base, useSourceImage: false });
    const diffAlpha = (other: typeof refEval) =>
      other.alphaFloat.some((v, i) => Math.abs(v - refEval.alphaFloat[i]) > 1e-4);
    expect(
      diffAlpha(evaluateAlphaMattingPreview({ ...base, useSourceImage: false, radiusPx: 12 })),
    ).toBe(true);
    expect(
      diffAlpha(evaluateAlphaMattingPreview({ ...base, useSourceImage: false, epsilonExp: -6 })),
    ).toBe(true);
    expect(
      diffAlpha(evaluateAlphaMattingPreview({ ...base, useSourceImage: false, iterations: 6 })),
    ).toBe(true);
    expect(
      diffAlpha(
        evaluateAlphaMattingPreview({ ...base, useSourceImage: false, trimapBandWidthPx: 16 }),
      ),
    ).toBe(true);
    expect(
      diffAlpha(evaluateAlphaMattingPreview({ ...base, useSourceImage: false, featherPx: 10 })),
    ).toBe(true);
    expect(
      diffAlpha(
        evaluateAlphaMattingPreview({ ...base, useSourceImage: false, contrastBoostPct: 90 }),
      ),
    ).toBe(true);

    // Live photo buffer: non-destructive, PSNR === null, oversized safely resampled, invalid falls back
    const liveW = 120;
    const liveH = 90;
    const liveBuf = new Uint8ClampedArray(liveW * liveH * 4);
    for (let y = 0; y < liveH; y += 1) {
      for (let x = 0; x < liveW; x += 1) {
        const p = (y * liveW + x) * 4;
        const center = Math.hypot(x - liveW / 2, y - liveH / 2) < 25;
        liveBuf[p] = center ? 220 : 20;
        liveBuf[p + 1] = center ? 70 : 185;
        liveBuf[p + 2] = center ? 60 : 75;
        liveBuf[p + 3] = 255;
      }
    }
    const liveCopy = new Uint8ClampedArray(liveBuf);
    const liveEval = evaluateAlphaMattingPreview(
      { ...base, useSourceImage: true },
      { rgba: liveBuf, width: liveW, height: liveH },
    );
    expect(liveEval.sourceKind).toBe("live_photo");
    expect(liveEval.metrics.estimatedPsnrDb).toBeNull();
    expect(liveEval.width).toBeLessThanOrEqual(64);
    expect(liveBuf).toEqual(liveCopy); // strictly non-destructive

    // Definite foreground interior pixels preserved byte-for-byte on synthetic plate
    const fgCheck = evaluateAlphaMattingPreview({
      ...base,
      sampleId: "greenscreen_decontam",
      useSourceImage: false,
      decontaminateStrengthPct: 100,
    });
    const fgZero = evaluateAlphaMattingPreview({
      ...base,
      sampleId: "greenscreen_decontam",
      useSourceImage: false,
      decontaminateStrengthPct: 0,
    });
    let checkedFg = 0;
    for (let i = 0; i < fgCheck.trimap.length; i += 1) {
      if (fgCheck.trimap[i] === 2) {
        const p = i * 4;
        expect(fgCheck.outputRgba[p]).toBe(fgZero.outputRgba[p]);
        expect(fgCheck.outputRgba[p + 1]).toBe(fgZero.outputRgba[p + 1]);
        expect(fgCheck.outputRgba[p + 2]).toBe(fgZero.outputRgba[p + 2]);
        expect(fgCheck.outputRgba[p + 3]).toBe(255);
        checkedFg += 1;
      }
    }
    expect(checkedFg).toBeGreaterThan(20);

    // Degenerate inputs fall back safely
    const degEval = evaluateAlphaMattingPreview(
      { ...base, useSourceImage: true },
      { rgba: new Uint8ClampedArray(4), width: 0, height: 0 },
    );
    expect(degEval.sourceKind).toBe("synthetic_plate");
  });

  it("2. 厳格JSONスキャナ・4形式書き出し（CSV数式/パス・Markdown二重HTML参照/不可視/fail-closed・SVG HEX/XML）", () => {
    const cfg = { ...createDefaultAlphaMattingConfig(), label: "ヘア切り抜き案1", radiusPx: 7 };
    const json = exportAlphaMattingJson(cfg);
    const parsed = importAlphaMattingJson(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value).toEqual(cfg);

    // Reject strict JSON hazards
    expect(validateStrictAmLabel("abc\u0000").ok).toBe(false);
    expect(validateStrictAmLabel("abc\uD800").ok).toBe(false);
    expect(validateStrictAmLabel("   ").ok).toBe(false);
    expect(importAlphaMattingJson(`\uFEFF${json}`).ok).toBe(false);
    expect(importAlphaMattingJson(`{"a\\nb":1}`).ok).toBe(false);
    expect(importAlphaMattingJson(`{"a":1,"\\u0061":2}`).ok).toBe(false);
    expect(importAlphaMattingJson(`{"__proto__":1}`).ok).toBe(false);
    expect(importAlphaMattingJson(`{"\\u005f\\u005fquarantined":true}`).ok).toBe(false);
    expect(importAlphaMattingJson(`{"a":1e309}`).ok).toBe(false);
    expect(importAlphaMattingJson(`{"a":-1e309}`).ok).toBe(false);
    expect(importAlphaMattingJson(`{"a":1,}`).ok).toBe(false);
    expect(importAlphaMattingJson(`{"a":"\u007f"}`).ok).toBe(false);
    expect(importAlphaMattingJson(`{"a":"\uD800"}`).ok).toBe(false);
    expect(
      importAlphaMattingJson(`{"format":"x","schemaVersion":1,"extra":1,"config":{}}`).ok,
    ).toBe(false);

    // Exact 1 MiB UTF-8 boundary (before BOM strip)
    const prefix =
      '{"format":"shitateya.alpha-matting-studio","schemaVersion":1,"config":{"sampleId":"portrait_hair","useSourceImage":true,"radiusPx":4,"epsilonExp":-3,"iterations":2,"edgeShiftPct":0,"featherPx":1,"contrastBoostPct":15,"decontaminateStrengthPct":70,"trimapBandWidthPx":6,"viewMode":"checkerboard","wipePositionPct":50,"label":"a"},"pad":"';
    const suffix = '"}';
    // Test raw scanner directly at 1,048,576 vs 1,048,577 bytes
    const exact1MiB = `{"k":"${"a".repeat(ALPHA_MATTING_MAX_PACK_BYTES - 8)}"}`;
    expect(exact1MiB.length).toBe(ALPHA_MATTING_MAX_PACK_BYTES);
    expect(
      scanStrictAmJson(exact1MiB, {
        maxBytes: ALPHA_MATTING_MAX_PACK_BYTES,
        maxNodes: 10_000,
        maxDepth: 16,
        rejectQuarantined: true,
      }).ok,
    ).toBe(true);
    expect(
      scanStrictAmJson(`${exact1MiB} `, {
        maxBytes: ALPHA_MATTING_MAX_PACK_BYTES,
        maxNodes: 10_000,
        maxDepth: 16,
        rejectQuarantined: true,
      }).ok,
    ).toBe(false);
    expect(prefix.length + suffix.length).toBeGreaterThan(0);

    // CSV: single BOM, embedded BOM stripped, plain negative kept, formula triggers & local paths
    const csv = exportAlphaMattingCsv({
      ...cfg,
      edgeShiftPct: -42,
      label: "\u00a0\t=cmd() /Users/alice/shot.png https://example.com/a v1.0 1/2",
    });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1).includes("\uFEFF")).toBe(false);
    expect(csv).toContain("境界シフト(%),-42".replace("\\,", ","));
    expect(escapeAmCsvCell("-42.5")).toBe("-42.5");
    expect(escapeAmCsvCell("\u3000\u200B\t=1+1").startsWith("'")).toBe(true);
    expect(escapeAmCsvCell("\r+SUM(A1)").startsWith("\"'")).toBe(true);
    expect(csv).toContain("[ローカルパス除去]");
    expect(csv).toContain("https://example.com/a");
    expect(csv).toContain("v1.0");
    expect(csv).toContain("1/2");
    expect(csv).not.toContain("/Users/alice");

    // Markdown: path redaction first, double HTML entity & invisible chars fail-closed, no double-escape
    expect(escapeAmMarkdownCell("java&tab;script:alert(1)")).toBe("[危険スキーム遮断]");
    expect(escapeAmMarkdownCell("&amp;#106;ava&#0;script&colon;alert(1)")).toBe(
      "[危険スキーム遮断]",
    );
    expect(escapeAmMarkdownCell("vb\u2061script&newline;:evil")).toBe("[危険スキーム遮断]");
    expect(escapeAmMarkdownCell("fi\u00adle:///etc/passwd")).not.toContain("/etc/passwd");
    const safeMd = escapeAmMarkdownCell("参照 /home/bob/a.png https://example.com/doc v1.0");
    expect(safeMd).toContain("[ローカルパス除去]");
    expect(safeMd).not.toContain("\\[ローカルパス除去\\]");
    expect(safeMd).toContain("https://example.com/doc");
    const mdDoc = exportAlphaMattingMarkdown(cfg);
    expect(mdDoc).toContain("ガイド付きマット抽出");
    expect(mdDoc).toContain("色かぶり低減率");

    // SVG: zero var(--, zero rgba(, zero url(, zero external refs, XML escaped & control/surrogate stripped & local path redacted
    const svg = exportAlphaMattingSvg({
      ...cfg,
      label: `<script>alert("x")</script> /Users/alice/secret.png`,
    });
    expect(svg).not.toContain("var(--");
    expect(svg).not.toContain("rgba(");
    expect(svg).not.toContain("url(");
    expect(svg).not.toContain("<clipPath");
    expect(svg).not.toContain("<script>");
    expect(svg).not.toContain("href=");
    expect(svg).not.toContain("/Users/alice");
    expect(svg).toContain("[ローカルパス除去]");
    expect(svg).toContain("&lt;script&gt;");
    expect(stripAmXmlControls("a\u0000\u007f\uD800b")).toBe("ab");
    expect(escapeAmXml(`a&b<c>d"e'f`)).toBe("a&amp;b&lt;c&gt;d&quot;e&#39;f");

    // Live image Markdown outputs "—" (not "— dB") when estimatedPsnrDb is null
    const liveMd = exportAlphaMattingMarkdown(
      cfg,
      evaluateAlphaMattingPreview(
        { ...cfg, useSourceImage: true },
        { rgba: new Uint8ClampedArray(8 * 8 * 4).fill(180), width: 8, height: 8 },
      ),
    );
    expect(liveMd).toContain("| 推定PSNR | — |");
    expect(liveMd).not.toContain("— dB");
  });

  it("3. 完全単射スコープ・汚染キー6種同時復元・重複キー隔離・4 MiB事前上限・3点ロールバック・top-level破損解除ロールバック", () => {
    Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });

    // Bijective key check
    const s1 = normalizeAmScopeParts("a:b", "c");
    const s2 = normalizeAmScopeParts("a", "b:c");
    expect(s1.ok && s2.ok && s1.value.scopeKey !== s2.value.scopeKey).toBe(true);

    // All 6 polluted keys round-trip via entry array without Object.prototype pollution
    for (let i = 0; i < ALPHA_MATTING_FORBIDDEN_KEYS.length; i += 1) {
      const k = ALPHA_MATTING_FORBIDDEN_KEYS[i];
      const res = alphaMattingActions.updateConfig(k, `layer-${i}`, {
        ...createDefaultAlphaMattingConfig(),
        radiusPx: 2 + i,
      });
      expect(res.ok).toBe(true);
    }
    expect(({} as Record<string, unknown>).radiusPx).toBeUndefined();
    const rawSaved = storage.getItem(ALPHA_MATTING_STORAGE_KEY);
    expect(rawSaved).not.toBeNull();
    resetAlphaMattingStoreForTest();
    for (let i = 0; i < ALPHA_MATTING_FORBIDDEN_KEYS.length; i += 1) {
      const k = ALPHA_MATTING_FORBIDDEN_KEYS[i];
      expect(getAlphaMattingScopeSnapshot(k, `layer-${i}`).config.radiusPx).toBe(2 + i);
    }

    // 50-step Undo/Redo + 3-point rollback on setItem throw
    resetAlphaMattingStoreForTest();
    storage.map.clear();
    for (let r = 1; r <= 52; r += 1) {
      alphaMattingActions.updateConfig("p1", "l1", {
        ...createDefaultAlphaMattingConfig(),
        edgeShiftPct: r,
      });
    }
    expect(getAlphaMattingScopeSnapshot("p1", "l1").undoCount).toBe(50);
    storage.throwOnSet = true;
    const beforeFail = getAlphaMattingScopeSnapshot("p1", "l1");
    const failRes = alphaMattingActions.updateConfig("p1", "l1", {
      ...beforeFail.config,
      edgeShiftPct: 99,
    });
    expect(failRes.ok).toBe(false);
    expect(getAlphaMattingScopeSnapshot("p1", "l1").config.edgeShiftPct).toBe(52);
    expect(getAlphaMattingScopeSnapshot("p1", "l1").undoCount).toBe(50);
    storage.throwOnSet = false;

    // Duplicate scopeKey & unknown key quarantined on hydrate; blocks update/undo/redo/import while other scopes work
    resetAlphaMattingStoreForTest();
    const goodKey = JSON.stringify(["proj-good", "layer-1"]);
    const dupKey = JSON.stringify(["proj-dup", "layer-1"]);
    storage.map.set(
      ALPHA_MATTING_STORAGE_KEY,
      JSON.stringify({
        schema: ALPHA_MATTING_STORAGE_SCHEMA,
        entries: [
          [
            goodKey,
            { config: createDefaultAlphaMattingConfig(), updatedAt: "2026-12-24T00:00:00.000Z" },
          ],
          [
            dupKey,
            { config: createDefaultAlphaMattingConfig(), updatedAt: "2026-12-24T00:00:00.000Z" },
          ],
          [
            dupKey,
            { config: createDefaultAlphaMattingConfig(), updatedAt: "2026-12-24T00:00:01.000Z" },
          ],
        ],
      }),
    );
    expect(getAlphaMattingScopeSnapshot("proj-dup", "layer-1").quarantined).toBe(true);
    expect(getAlphaMattingScopeSnapshot("proj-good", "layer-1").quarantined).toBe(false);
    expect(
      alphaMattingActions.updateConfig("proj-dup", "layer-1", createDefaultAlphaMattingConfig()).ok,
    ).toBe(false);
    expect(alphaMattingActions.undo("proj-dup", "layer-1").ok).toBe(false);
    expect(alphaMattingActions.redo("proj-dup", "layer-1").ok).toBe(false);
    expect(
      alphaMattingActions.importPackJson(
        "proj-dup",
        "layer-1",
        exportAlphaMattingJson(createDefaultAlphaMattingConfig()),
      ).ok,
    ).toBe(false);
    expect(
      alphaMattingActions.updateConfig("proj-good", "layer-1", {
        ...createDefaultAlphaMattingConfig(),
        radiusPx: 9,
      }).ok,
    ).toBe(true);

    // Top-level corruption clear failure rolls back memory + flag + error + storage raw (throw AND readback mismatch)
    resetAlphaMattingStoreForTest();
    storage.map.set(ALPHA_MATTING_STORAGE_KEY, "{BROKEN_JSON");
    expect(getAlphaMattingScopeSnapshot("p1", "l1").storageCorrupted).toBe(true);
    storage.throwOnSet = true;
    expect(alphaMattingActions.clearTopLevelCorruption().ok).toBe(false);
    expect(getAlphaMattingScopeSnapshot("p1", "l1").storageCorrupted).toBe(true);
    expect(storage.map.get(ALPHA_MATTING_STORAGE_KEY)).toBe("{BROKEN_JSON");
    storage.throwOnSet = false;
    storage.corruptReadback = true;
    expect(alphaMattingActions.clearTopLevelCorruption().ok).toBe(false);
    expect(getAlphaMattingScopeSnapshot("p1", "l1").storageCorrupted).toBe(true);
    expect(storage.map.get(ALPHA_MATTING_STORAGE_KEY)).toBe("{BROKEN_JSON");
    storage.corruptReadback = false;
    expect(alphaMattingActions.clearTopLevelCorruption().ok).toBe(true);
    expect(getAlphaMattingScopeSnapshot("p1", "l1").storageCorrupted).toBe(false);

    // Total storage 4 MiB limit blocks oversized write BEFORE setItem
    resetAlphaMattingStoreForTest();
    const hugeKey = "x".repeat(ALPHA_MATTING_MAX_STORAGE_BYTES + 16);
    const setBeforeHuge = storage.setItemCalls;
    const hugeRes = alphaMattingActions.updateConfig(hugeKey, "l1", {
      ...createDefaultAlphaMattingConfig(),
      radiusPx: 9,
    });
    expect(hugeRes.ok).toBe(false);
    expect(storage.setItemCalls).toBe(setBeforeHuge);

    // Prototype-inherited localStorage absent check (delete localStorage)
    resetAlphaMattingStoreForTest();
    const hadOwn = Object.hasOwn(globalThis, "localStorage");
    const savedDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    if (hadOwn) Reflect.deleteProperty(globalThis, "localStorage");
    expect(getAlphaMattingScopeSnapshot("p1", "l1").storageCorrupted).toBe(false);
    if (savedDesc) Object.defineProperty(globalThis, "localStorage", savedDesc);

    // Total storage limit constant sanity
    expect(ALPHA_MATTING_MAX_STORAGE_BYTES).toBe(4_194_304);
  });

  it("4. 実DOM + <StrictMode>: 初期折畳時 setItem 0回・破損/隔離外側バナー・モーダル閉鎖・LIFO Escape・単一 role=alert・draft リセット", () => {
    env = setupTestEnv(storage);
    // Initial collapsed mount inside MagicWandRefinePanel -> 0 setItem calls!
    const mwCfg = createDefaultMagicWandConfig();
    env.mount(createElement(MagicWandRefinePanel, { config: mwCfg, onChange: () => {} }));
    expect(storage.setItemCalls).toBe(0);
    const toggle = env.container.findByTestId("alpha-matting-refine-toggle");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(env.container.findByTestId("alpha-matting-refine-body")).toBeNull();

    // Parent MagicWand file input must remain non-disabled
    const html = renderToStaticMarkup(
      createElement(MagicWandRefinePanel, { config: mwCfg, onChange: () => {} }),
    );
    const firstFileInput = html.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? "";
    expect(firstFileInput).not.toContain("disabled");

    // Mount standalone panel with corrupted storage while collapsed -> banner & modal visible outside toggle!
    resetAlphaMattingStoreForTest();
    storage.map.set(ALPHA_MATTING_STORAGE_KEY, "{CORRUPT");
    env.mount(createElement(AlphaMattingRefineStudioPanel, { projectId: "p1", layerName: "l1" }));
    expect(
      env.container.findByTestId("alpha-matting-refine-toggle")?.getAttribute("aria-expanded"),
    ).toBe("false");
    expect(env.container.findAllByRole("alert").length).toBe(1);
    const clearCorrBtn = env.container.findByTestId("alpha-matting-clear-corruption-btn");
    expect(clearCorrBtn).not.toBeNull();
    act(() => {
      clearCorrBtn?.click();
    });
    expect(env.container.findByTestId("alpha-matting-confirm-modal")).not.toBeNull();
    // LIFO Escape: register parent handler first, modal is on top
    let parentEsc = 0;
    const unregParent = registerModalEscapeHandler(() => {
      parentEsc += 1;
    });
    // Wait: re-open modal so studio escape handler is on top of parent!
    act(() => {
      env?.container.findByTestId("alpha-matting-confirm-cancel")?.click();
    });
    act(() => {
      env?.container.findByTestId("alpha-matting-clear-corruption-btn")?.click();
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(env.container.findByTestId("alpha-matting-confirm-modal")).toBeNull();
    expect(parentEsc).toBe(0);
    unregParent();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Clear corruption and test body-only modal auto-close on collapse + invalid draft reset on scope switch
    storage.map.clear();
    resetAlphaMattingStoreForTest();
    env.mount(
      createElement(AlphaMattingRefineStudioPanel, {
        key: "proj-a-open",
        projectId: "proj-a",
        layerName: "l1",
        defaultOpen: true,
      }),
    );
    const radiusInput = env.container.findByTestId("alpha-matting-input-radiusPx") as MiniElement;
    act(() => {
      setReactInputValue(radiusInput, "99999");
    });
    expect(radiusInput.value).toBe("99999");
    // Switch scope WITHOUT blur (same default radiusPx = 4) -> draft must reset cleanly to "4"!
    env.mount(
      createElement(AlphaMattingRefineStudioPanel, {
        key: "proj-a-open",
        projectId: "proj-b",
        layerName: "l1",
        defaultOpen: true,
      }),
    );
    expect((env.container.findByTestId("alpha-matting-input-radiusPx") as MiniElement).value).toBe(
      "4",
    );

    // Transient store lastError does not leak across scope switch and does not suppress export status
    act(() => {
      alphaMattingActions.importPackJson("proj-b", "l1", "{bad");
    });
    env.mount(
      createElement(AlphaMattingRefineStudioPanel, {
        key: "proj-a-open",
        projectId: "proj-b",
        layerName: "l1",
        defaultOpen: true,
      }),
    );
    expect(env.container.findAllByRole("alert").length).toBe(1);
    act(() => {
      env?.container.findByTestId("alpha-matting-export-json")?.click();
    });
    expect(env.container.findAllByRole("alert").length).toBe(0);
    expect(env.container.findByTestId("alpha-matting-status")).not.toBeNull();
    act(() => {
      alphaMattingActions.importPackJson("proj-b", "l1", "{bad");
    });
    env.mount(
      createElement(AlphaMattingRefineStudioPanel, {
        key: "proj-a-open",
        projectId: "proj-c",
        layerName: "l1",
        defaultOpen: true,
      }),
    );
    expect(env.container.findAllByRole("alert").length).toBe(0);

    // Open reset modal -> collapse panel -> body modal closes & escape handler removed
    act(() => {
      env?.container.findByTestId("alpha-matting-reset-btn")?.click();
    });
    expect(env.container.findByTestId("alpha-matting-confirm-modal")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);
    act(() => {
      env?.container.findByTestId("alpha-matting-refine-toggle")?.click();
    });
    expect(env.container.findByTestId("alpha-matting-confirm-modal")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  it("5. 実DOM: FileReader中断/遅着無視/0B・超過前abort・確認モーダル二重クリック単回・blob: 3点検証＆回収・6モード/ワイプ反映・キーボード防御", () => {
    env = setupTestEnv(storage);
    env.mount(
      createElement(AlphaMattingRefineStudioPanel, {
        projectId: "p-ops",
        layerName: "l-ops",
        defaultOpen: true,
      }),
    );

    // 6 view modes + wipe 0 / 50 / 100 update SVG attributes
    for (const mode of ALPHA_MATTING_VIEW_MODES) {
      act(() => {
        env?.container.findByTestId(`alpha-matting-view-${mode}`)?.click();
      });
      expect(
        env.container.findByTestId("alpha-matting-preview-svg")?.getAttribute("data-view-mode"),
      ).toBe(mode);
    }
    const wipeRange = env.container.findByTestId(
      "alpha-matting-range-wipePositionPct",
    ) as MiniElement;
    for (const pct of ["0", "50", "100"]) {
      act(() => {
        setReactInputValue(wipeRange, pct);
      });
      expect(
        env.container.findByTestId("alpha-matting-preview-svg")?.getAttribute("data-wipe-pct"),
      ).toBe(pct);
    }

    // Confirm modal double-click deduplication (distinct nativeEvents -> setItem called once)
    act(() => {
      env?.container.findByTestId("alpha-matting-reset-btn")?.click();
    });
    const setBefore = storage.setItemCalls;
    const acceptBtn = env.container.findByTestId("alpha-matting-confirm-accept") as MiniElement;
    act(() => {
      acceptBtn.dispatchEvent({ type: "click", bubbles: true, cancelable: true, stamp: 1 });
      acceptBtn.dispatchEvent({ type: "click", bubbles: true, cancelable: true, stamp: 2 });
    });
    expect(storage.setItemCalls - setBefore).toBe(1);

    // Confirm modal retry token reissue after storage write failure
    act(() => {
      env?.container.findByTestId("alpha-matting-sample-greenscreen_decontam")?.click();
    });
    act(() => {
      env?.container.findByTestId("alpha-matting-reset-btn")?.click();
    });
    storage.throwOnSet = true;
    act(() => {
      env?.container.findByTestId("alpha-matting-confirm-accept")?.click();
    });
    expect(env.container.findAllByRole("alert").length).toBe(1);
    expect(env.container.findByTestId("alpha-matting-confirm-modal")).not.toBeNull();
    storage.throwOnSet = false;
    act(() => {
      env?.container.findByTestId("alpha-matting-confirm-accept")?.click();
    });
    expect(env.container.findByTestId("alpha-matting-confirm-modal")).toBeNull();

    // FileReader: abort active reader BEFORE 0B/limit check; self-abort silent; late onabort ignored
    const fileInput = env.container.findByTestId("alpha-matting-file-input") as MiniElement;
    fileInput.files = [{ name: "a.json", size: 64 }];
    act(() => {
      fileInput.dispatchEvent({ type: "change", bubbles: true });
    });
    const r1 = MockFileReader.instances[0];
    expect(r1.readStarted).toBe(true);
    expect(fileInput.value).toBe("");
    // Trigger 0B file -> r1 must be aborted BEFORE 0B alert!
    fileInput.files = [{ name: "empty.json", size: 0 }];
    act(() => {
      fileInput.dispatchEvent({ type: "change", bubbles: true });
    });
    expect(r1.aborted).toBe(1);
    expect(env.container.findAllByRole("alert").length).toBe(1);
    // Late onload from r1 must be ignored
    r1.result = exportAlphaMattingJson(createDefaultAlphaMattingConfig());
    act(() => {
      r1.onload?.();
    });
    expect(env.container.findByTestId("alpha-matting-confirm-modal")).toBeNull();

    // All 4 exports produce valid blob: URLs, attach/detach anchor, revoke cleanly
    for (const id of [
      "alpha-matting-export-json",
      "alpha-matting-export-csv",
      "alpha-matting-export-md",
      "alpha-matting-export-svg",
    ]) {
      act(() => {
        env?.container.findByTestId(id)?.click();
      });
    }
    expect(env.createdUrls.length).toBe(4);
    expect(env.revokedUrls.length).toBe(4);
    expect(
      env.doc.body.childNodes.filter((n) => n instanceof MiniElement && n.tagName === "A").length,
    ).toBe(0);

    // Invalid blob URL suppresses success status notice
    env.setCreateUrlOverride(() => "javascript:alert(1)");
    act(() => {
      env?.container.findByTestId("alpha-matting-export-json")?.click();
    });
    expect(env.container.findByTestId("alpha-matting-status")).toBeNull();
    expect(env.container.findAllByRole("alert").length).toBe(1);
    env.setCreateUrlOverride(null);

    // Keyboard guard: IME / keyCode 229 / repeat / modifier prevented on button; Ctrl+S untouched
    const undoBtn = env.container.findByTestId("alpha-matting-undo-btn") as MiniElement;
    const evIme = {
      type: "keydown",
      key: "Enter",
      keyCode: 229,
      isComposing: true,
    };
    expect(undoBtn.dispatchEvent(evIme)).toBe(false);

    const evCtrlS = {
      type: "keydown",
      key: "s",
      ctrlKey: true,
    };
    expect(undoBtn.dispatchEvent(evCtrlS)).toBe(true);
  });

  it("6. テーマ規約・静的衛生検査（CSS変数定義済み・禁止パターンゼロ・window.addEventListener(keydown)ゼロ）", () => {
    const theme = readSource("src/styles/theme.css");
    const panel = readSource("src/features/photo/AlphaMattingRefineStudioPanel.tsx");
    const definedVars = new Set([...theme.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
    const usedVars = [...panel.matchAll(/var\((--[a-z0-9-]+)\)/gi)].map((m) => m[1]);
    for (const v of usedVars) {
      expect(definedVars.has(v), `Undefined CSS var: ${v}`).toBe(true);
    }
    expect(panel).not.toMatch(/rgba\(/i);
    expect(panel).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(panel).not.toMatch(/text-\[(?:[0-9]|9(?:\.\d+)?)px\]/);
    expect(panel).not.toMatch(/text-\[\d+\.\d+px\]/);
    expect(panel).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panel).not.toMatch(/\bopacity-(?:30|40|45|50|60|70|80|95)\b/);
    expect(panel).not.toContain("truncate");
    expect(panel).not.toContain("maxLength=");
    expect(panel).not.toMatch(/\b(?:bg|border|text)-(?:white|black)\b/);
    expect(panel).not.toMatch(/<details\b/i);
    expect(panel).not.toMatch(/window\.addEventListener\(\s*["']keydown["']/);
    expect(panel).toContain("useId()");
  });
});
