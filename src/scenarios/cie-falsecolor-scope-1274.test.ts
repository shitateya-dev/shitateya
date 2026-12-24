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
import {
  analyzeCieFalseColor,
  buildCieCsvReport,
  buildCieJsonPack,
  buildCieMarkdownReport,
  buildCieSvgReport,
  CIE_D65_WHITE_POINT,
  COLOR_SPACE_SPECS,
  classifyFalseColorBand,
  escapeCsvCell,
  FALSE_COLOR_BANDS,
  importCieJsonPack,
  linearRgbToXyz,
  MAX_CIE_JSON_DEPTH,
  MAX_CIE_PACK_BYTES,
  MAX_CIE_PACK_NODES,
  parseStrictCieJson,
  pointInGamutTriangle,
  rgbToCieXy,
  stripLocalPaths,
  xyzToXy,
} from "../features/scopes/cieFalseColorEngine";
import {
  buildCieProjectNamespaceKey,
  CIE_SCOPE_STORAGE_KEY,
  createCieFalseColorStore,
  DEFAULT_CIE_SCOPE_SETTINGS,
  MAX_CIE_SCOPE_HISTORY,
} from "../features/scopes/cieFalseColorStore";
import { VideoScopesPanel } from "../features/scopes/VideoScopesPanel";

const REPO_ROOT = process.cwd();

// Ensure React act() works cleanly in Node Vitest without jsdom
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// ---------------------------------------------------------------------------
// Zero-dependency MiniDoc / MiniElement DOM harness for real React 19 testing
// ---------------------------------------------------------------------------
type MiniListener = (ev: MiniEvent) => void;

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
  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
  }
  appendChild(child: MiniNode): MiniNode {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(newNode: MiniNode, refNode: MiniNode | null): MiniNode {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    const idx = this.childNodes.indexOf(refNode);
    if (idx < 0) return this.appendChild(newNode);
    newNode.parentNode = this;
    this.childNodes.splice(idx, 0, newNode);
    return newNode;
  }
  removeChild(child: MiniNode): MiniNode {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (v) this.appendChild(new MiniTextNode(this.ownerDocument, String(v)));
  }
  contains(other: MiniNode | null): boolean {
    let cur: MiniNode | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

class MiniTextNode extends MiniNode {
  data: string;
  constructor(ownerDocument: MiniDocument, data: string) {
    super(ownerDocument, 3);
    this.data = data;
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

class MiniCommentNode extends MiniNode {
  data: string;
  constructor(ownerDocument: MiniDocument, data: string) {
    super(ownerDocument, 8);
    this.data = data;
  }
  override get textContent(): string {
    return "";
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  nodeName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  listeners = new Map<string, Set<MiniListener>>();
  value = "";
  checked = false;
  disabled = false;
  type = "";
  files: Array<{ name: string; size: number; type: string }> | null = null;
  href = "";
  download = "";
  clickedCount = 0;

  constructor(
    ownerDocument: MiniDocument,
    tagName: string,
    namespaceURI = "http://www.w3.org/1999/xhtml",
  ) {
    super(ownerDocument, 1);
    this.tagName = namespaceURI === "http://www.w3.org/2000/svg" ? tagName : tagName.toUpperCase();
    this.nodeName = this.tagName;
    this.namespaceURI = namespaceURI;
  }
  setAttribute(name: string, val: string) {
    const s = String(val);
    this.attributes.set(name, s);
    if (name === "value") this.value = s;
    if (name === "type") this.type = s;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
    if (name === "href") this.href = s;
    if (name === "download") this.download = s;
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
    if (name === "checked") this.checked = false;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  addEventListener(type: string, fn: MiniListener) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: MiniListener) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: MiniEvent): boolean {
    ev.target = ev.target ?? this;
    const path: MiniNode[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    for (const node of path) {
      if (node instanceof MiniElement) {
        ev.currentTarget = node;
        const set = node.listeners.get(ev.type);
        if (set) {
          for (const fn of [...set]) fn(ev);
        }
      }
      if (ev.propagationStopped || !ev.bubbles) break;
    }
    return !ev.defaultPrevented;
  }
  click() {
    this.clickedCount += 1;
    this.dispatchEvent(new MiniEvent("click", { bubbles: true, cancelable: true }));
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
  getContext(): null {
    return null;
  }
  querySelectorAll(match: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const visit = (n: MiniNode) => {
      if (n instanceof MiniElement && match(n)) out.push(n);
      for (const c of n.childNodes) visit(c);
    };
    visit(this);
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
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  listeners = new Map<string, Set<MiniListener>>();
  defaultView: MiniWindow | null = null;
  createdAnchors: MiniElement[] = [];
  constructor() {
    this.documentElement = new MiniElement(this, "html");
    this.body = new MiniElement(this, "body");
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string): MiniElement {
    const el = new MiniElement(this, tag);
    if (tag.toLowerCase() === "a") this.createdAnchors.push(el);
    return el;
  }
  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(this, tag, ns);
  }
  createTextNode(text: string): MiniTextNode {
    return new MiniTextNode(this, text);
  }
  createComment(text: string): MiniCommentNode {
    return new MiniCommentNode(this, text);
  }
  addEventListener(type: string, fn: MiniListener) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: MiniListener) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchKey(init: Record<string, unknown>) {
    const ev = new MiniEvent("keydown", init);
    const set = this.listeners.get("keydown");
    if (set) {
      for (const fn of [...set]) fn(ev);
    }
    return ev;
  }
  get listenerCount(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }
}

class MiniWindow {
  document: MiniDocument;
  HTMLIFrameElement = class MiniIframe {};
  HTMLElement = MiniElement;
  Node = MiniNode;
  SVGElement = MiniElement;
  listeners = new Map<string, Set<MiniListener>>();
  constructor(doc: MiniDocument) {
    this.document = doc;
    doc.defaultView = this;
  }
  addEventListener(type: string, fn: MiniListener) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: MiniListener) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: MiniEvent) {
    const set = this.listeners.get(ev.type);
    if (set) {
      for (const fn of [...set]) fn(ev);
    }
  }
  dispatchKey(init: Record<string, unknown>) {
    const ev = new MiniEvent("keydown", init);
    const set = this.listeners.get("keydown");
    if (set) {
      for (const fn of [...set]) fn(ev);
    }
    return ev;
  }
  get listenerCount(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }
}

interface FakeReaderRecord {
  aborted: boolean;
  readStarted: boolean;
  file: { name: string; size: number; type: string } | null;
  onload: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  result: string | null;
  triggerLoad: (text: string) => void;
  triggerError: () => void;
}

class MemoryStorage {
  map = new Map<string, string>();
  setCalls = 0;
  removeCalls = 0;
  failNextSet = false;
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.setCalls += 1;
    if (this.failNextSet) {
      this.failNextSet = false;
      throw new Error("QuotaExceededError");
    }
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.removeCalls += 1;
    this.map.delete(k);
  }
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  clear() {
    this.map.clear();
  }
}

function makeSolidFrame(width: number, height: number, r: number, g: number, b: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const o = i * 4;
    data[o] = r;
    data[o + 1] = g;
    data[o + 2] = b;
    data[o + 3] = 255;
  }
  return { width, height, data };
}

function reactProps(el: MiniElement): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  return key
    ? ((el as unknown as Record<string, unknown>)[key] as Record<
        string,
        (...args: unknown[]) => unknown
      >)
    : {};
}

function installDomHarness(storage: MemoryStorage) {
  const doc = new MiniDocument();
  const win = new MiniWindow(doc);
  const container = doc.createElement("div");
  doc.body.appendChild(container);

  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  let urlSeq = 0;
  let throwOnCreateUrl = false;
  const readers: FakeReaderRecord[] = [];

  const prev = {
    document: (globalThis as Record<string, unknown>).document,
    window: (globalThis as Record<string, unknown>).window,
    localStorage: (globalThis as Record<string, unknown>).localStorage,
    FileReader: (globalThis as Record<string, unknown>).FileReader,
    HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
    Node: (globalThis as Record<string, unknown>).Node,
    SVGElement: (globalThis as Record<string, unknown>).SVGElement,
    HTMLInputElement: (globalThis as Record<string, unknown>).HTMLInputElement,
    HTMLIFrameElement: (globalThis as Record<string, unknown>).HTMLIFrameElement,
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
  };

  class FakeFileReader {
    onload: ((ev: unknown) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    result: string | null = null;
    record: FakeReaderRecord;
    constructor() {
      this.record = {
        aborted: false,
        readStarted: false,
        file: null,
        onload: null,
        onerror: null,
        result: null,
        triggerLoad: (text: string) => {
          this.result = text;
          this.record.result = text;
          this.onload?.({ target: this });
        },
        triggerError: () => {
          this.onerror?.({ target: this });
        },
      };
      readers.push(this.record);
    }
    readAsText(file: { name: string; size: number; type: string }) {
      this.record.readStarted = true;
      this.record.file = file;
    }
    abort() {
      this.record.aborted = true;
    }
  }

  Object.assign(globalThis, {
    document: doc,
    window: win,
    localStorage: storage,
    FileReader: FakeFileReader,
    HTMLElement: MiniElement,
    Node: MiniNode,
    SVGElement: MiniElement,
    HTMLInputElement: MiniElement,
    HTMLIFrameElement: class MiniIframe {},
  });

  URL.createObjectURL = ((_blob: Blob) => {
    if (throwOnCreateUrl) throw new Error("Blob URL failed");
    const u = `blob:cie-test-${++urlSeq}`;
    createdUrls.push(u);
    return u;
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = ((u: string) => {
    revokedUrls.push(u);
  }) as typeof URL.revokeObjectURL;

  const root: Root = createRoot(container as unknown as Element);

  return {
    doc,
    win,
    container,
    readers,
    createdUrls,
    revokedUrls,
    setThrowOnCreateUrl: (v: boolean) => {
      throwOnCreateUrl = v;
    },
    async render(node: React.ReactNode) {
      await act(async () => {
        root.render(node);
      });
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
    },
    restore() {
      URL.createObjectURL = prev.createObjectURL;
      URL.revokeObjectURL = prev.revokeObjectURL;
      Object.assign(globalThis, {
        document: prev.document,
        window: prev.window,
        localStorage: prev.localStorage,
        FileReader: prev.FileReader,
        HTMLElement: prev.HTMLElement,
        Node: prev.Node,
        SVGElement: prev.SVGElement,
        HTMLInputElement: prev.HTMLInputElement,
        HTMLIFrameElement: prev.HTMLIFrameElement,
      });
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Issue #1274: フォルスカラー露出計・デュアルゼブラ・CIE 1931 xy 色度図＆ガマット検品", () => {
  it("シナリオ 1: 12 帯域 IRE フォルスカラーの半開/閉区間排他分類・単一帯域 100%・0 画素/不正配列安全", () => {
    expect(FALSE_COLOR_BANDS).toHaveLength(12);
    expect(classifyFalseColorBand(0).id).toBe("black-crush");
    expect(classifyFalseColorBand(1.99).id).toBe("black-crush");
    expect(classifyFalseColorBand(2).id).toBe("deep-shadow");
    expect(classifyFalseColorBand(10).id).toBe("shadow");
    expect(classifyFalseColorBand(20).id).toBe("low-mid");
    expect(classifyFalseColorBand(38).id).toBe("mid-gray");
    expect(classifyFalseColorBand(45).id).toBe("skin-dark");
    expect(classifyFalseColorBand(56).id).toBe("skin-bright");
    expect(classifyFalseColorBand(68).id).toBe("high-mid");
    expect(classifyFalseColorBand(78).id).toBe("highlight");
    expect(classifyFalseColorBand(88).id).toBe("warn-highlight");
    expect(classifyFalseColorBand(95).id).toBe("near-clip");
    expect(classifyFalseColorBand(99).id).toBe("white-clip");
    expect(classifyFalseColorBand(100).id).toBe("white-clip");
    // Clamp negative / overflow / non-finite
    expect(classifyFalseColorBand(-12).id).toBe("black-crush");
    expect(classifyFalseColorBand(120).id).toBe("white-clip");
    expect(classifyFalseColorBand(Number.NaN).id).toBe("black-crush");

    // Single-band solid mid-gray-ish frame (128,128,128 -> ~50.2 IRE -> skin-dark)
    const skinFrame = makeSolidFrame(4, 4, 128, 128, 128);
    const res = analyzeCieFalseColor(skinFrame, DEFAULT_CIE_SCOPE_SETTINGS);
    expect(res.hasData).toBe(true);
    const totalPct = res.bands.reduce((acc, b) => acc + b.percent, 0);
    expect(Math.abs(totalPct - 100)).toBeLessThanOrEqual(0.2);
    const hitBand = res.bands.find((b) => b.id === "skin-dark");
    expect(hitBand?.percent).toBeCloseTo(100, 1);
    expect(res.bands.filter((b) => b.id !== "skin-dark").every((b) => b.percent === 0)).toBe(true);
    expect(res.qc.skinExposureRate).toBeCloseTo(100, 1);

    // Zero pixels & malformed array length -> no_data, never "pass", no NaN
    const emptyRes = analyzeCieFalseColor(
      { width: 0, height: 0, data: new Uint8ClampedArray(0) },
      DEFAULT_CIE_SCOPE_SETTINGS,
    );
    expect(emptyRes.hasData).toBe(false);
    expect(emptyRes.qc.status).toBe("no_data");
    expect(Number.isFinite(emptyRes.qc.outOfGamutRate)).toBe(true);

    const shortRes = analyzeCieFalseColor(
      { width: 4, height: 4, data: new Uint8ClampedArray(10) },
      DEFAULT_CIE_SCOPE_SETTINGS,
    );
    expect(shortRes.hasData).toBe(false);
    expect(shortRes.qc.status).toBe("no_data");
  });

  it("シナリオ 2: デュアルゼブラ警告（上限/下限/肌域）独立率・優先順・肌域逆転拒否", () => {
    // 4 pixels: 0 IRE, 50.2 IRE, 95 IRE, 100 IRE
    const data = new Uint8ClampedArray([
      0, 0, 0, 255, 128, 128, 128, 255, 242, 242, 242, 255, 255, 255, 255, 255,
    ]);
    const res = analyzeCieFalseColor(
      { width: 4, height: 1, data },
      {
        ...DEFAULT_CIE_SCOPE_SETTINGS,
        zebraHighEnabled: true,
        zebraHighIre: 90,
        zebraLowEnabled: true,
        zebraLowIre: 5,
        zebraSkinEnabled: true,
        zebraSkinLowIre: 45,
        zebraSkinHighIre: 68,
      },
    );
    expect(res.zebra.highRate).toBeCloseTo(50, 1);
    expect(res.zebra.lowRate).toBeCloseTo(25, 1);
    expect(res.zebra.skinRate).toBeCloseTo(25, 1);
    // Priority: high (3) > low (2) > skin (1) > none (0)
    const overlap = analyzeCieFalseColor(
      { width: 1, height: 1, data: new Uint8ClampedArray([128, 128, 128, 255]) },
      {
        ...DEFAULT_CIE_SCOPE_SETTINGS,
        zebraHighEnabled: true,
        zebraHighIre: 40,
        zebraLowEnabled: true,
        zebraLowIre: 60,
        zebraSkinEnabled: true,
        zebraSkinLowIre: 45,
        zebraSkinHighIre: 68,
      },
    );
    expect(overlap.zebra.highRate).toBe(100);
    expect(overlap.zebra.lowRate).toBe(100);
    expect(overlap.zebra.skinRate).toBe(100);
    expect(overlap.zebra.overlayCodes[0]).toBe(3);
  });

  it("シナリオ 3: CIE 1931 xy 色度図 D65・原色誤差 ±0.002・辺/頂点色域内・黒画素安全スキップ・全黒不合格", () => {
    const whiteXyz = linearRgbToXyz(1, 1, 1, "rec709");
    const whiteXy = xyzToXy(whiteXyz.x, whiteXyz.y, whiteXyz.z);
    expect(whiteXy).not.toBeNull();
    expect(Math.abs((whiteXy?.x ?? 0) - CIE_D65_WHITE_POINT.x)).toBeLessThanOrEqual(0.002);
    expect(Math.abs((whiteXy?.y ?? 0) - CIE_D65_WHITE_POINT.y)).toBeLessThanOrEqual(0.002);

    // Primaries match Rec.709 / Display P3 / Rec.2020 within ±0.002
    for (const space of ["rec709", "display_p3", "rec2020"] as const) {
      const rXyz = linearRgbToXyz(1, 0, 0, space);
      const rXy = xyzToXy(rXyz.x, rXyz.y, rXyz.z);
      if (!rXy) throw new Error(`Expected valid xy for ${space}`);
      expect(Math.abs(rXy.x - COLOR_SPACE_SPECS[space].red.x)).toBeLessThanOrEqual(0.002);
      expect(Math.abs(rXy.y - COLOR_SPACE_SPECS[space].red.y)).toBeLessThanOrEqual(0.002);
      // Vertex and edge must be considered in-gamut
      expect(pointInGamutTriangle(rXy.x, rXy.y, space)).toBe(true);
      const midX = (COLOR_SPACE_SPECS[space].red.x + COLOR_SPACE_SPECS[space].green.x) / 2;
      const midY = (COLOR_SPACE_SPECS[space].red.y + COLOR_SPACE_SPECS[space].green.y) / 2;
      expect(pointInGamutTriangle(midX, midY, space)).toBe(true);
    }

    // Display P3 pure green is outside Rec.709 but inside Display P3 and Rec.2020
    const p3GreenXy = rgbToCieXy(0, 255, 0, "display_p3");
    if (!p3GreenXy) throw new Error("Expected valid Display P3 green xy");
    expect(pointInGamutTriangle(p3GreenXy.x, p3GreenXy.y, "rec709")).toBe(false);
    expect(pointInGamutTriangle(p3GreenXy.x, p3GreenXy.y, "display_p3")).toBe(true);
    expect(pointInGamutTriangle(p3GreenXy.x, p3GreenXy.y, "rec2020")).toBe(true);

    const p3Frame = makeSolidFrame(2, 2, 0, 255, 0);
    const inRec709 = analyzeCieFalseColor(p3Frame, {
      ...DEFAULT_CIE_SCOPE_SETTINGS,
      sourceColorSpace: "display_p3",
      targetGamut: "rec709",
    });
    const inRec2020 = analyzeCieFalseColor(p3Frame, {
      ...DEFAULT_CIE_SCOPE_SETTINGS,
      sourceColorSpace: "display_p3",
      targetGamut: "rec2020",
    });
    expect(inRec709.qc.outOfGamutRate).toBeCloseTo(100, 1);
    expect(inRec2020.qc.outOfGamutRate).toBe(0);

    // Black pixel (X+Y+Z <= 1e-9) safely skipped -> valid=0, outOfGamut=0%, shadow=100%, fail
    expect(xyzToXy(0, 0, 0)).toBeNull();
    expect(xyzToXy(1e-10, 1e-10, 1e-10)).toBeNull();
    const blackRes = analyzeCieFalseColor(
      makeSolidFrame(4, 4, 0, 0, 0),
      DEFAULT_CIE_SCOPE_SETTINGS,
    );
    expect(blackRes.chromaticity.validPixels).toBe(0);
    expect(blackRes.qc.outOfGamutRate).toBe(0);
    expect(blackRes.qc.shadowClipRate).toBeCloseTo(100, 1);
    expect(blackRes.qc.status).toBe("fail");
  });

  it("シナリオ 4: 作品分離(境界衝突回避)・非破壊読込・破損作品隔離・50段Undo/Redo・hydrate保護・4点ロールバック", () => {
    // Delimiter collision avoidance
    expect(buildCieProjectNamespaceKey("a:b/c")).not.toBe(buildCieProjectNamespaceKey("a:b_c"));
    expect(buildCieProjectNamespaceKey("a/b")).not.toBe(buildCieProjectNamespaceKey("a%2Fb"));

    const storage = new MemoryStorage();
    const store = createCieFalseColorStore(storage);

    // Separate projects
    store.updateSettings("proj-a", { targetGamut: "rec2020" });
    store.updateSettings("proj-b", { targetGamut: "display_p3" });
    expect(store.getState("proj-a").settings.targetGamut).toBe("rec2020");
    expect(store.getState("proj-b").settings.targetGamut).toBe("display_p3");

    // 50-step Undo/Redo + duplicate suppression
    for (let i = 0; i < MAX_CIE_SCOPE_HISTORY + 5; i += 1) {
      const next = 60 + (i % 35);
      store.updateSettings("proj-a", { zebraHighIre: next });
      store.updateSettings("proj-a", { zebraHighIre: next }); // duplicate ignored
    }
    expect(store.getState("proj-a").past.length).toBe(MAX_CIE_SCOPE_HISTORY);
    const beforeUndo = store.getState("proj-a").settings.zebraHighIre;
    store.undo("proj-a");
    expect(store.getState("proj-a").settings.zebraHighIre).not.toBe(beforeUndo);
    store.redo("proj-a");
    expect(store.getState("proj-a").settings.zebraHighIre).toBe(beforeUndo);

    // Save failure rolls back UI state, history, cache, and storage
    const snapBeforeFail = store.getState("proj-a");
    storage.failNextSet = true;
    const failRes = store.updateSettings("proj-a", { zebraHighIre: 98 });
    expect(failRes.ok).toBe(false);
    const snapAfterFail = store.getState("proj-a");
    expect(snapAfterFail.settings.zebraHighIre).toBe(snapBeforeFail.settings.zebraHighIre);
    expect(snapAfterFail.past.length).toBe(snapBeforeFail.past.length);

    // Fresh store hydrates before mutation directly (pre-hydrate defaults must NOT enter Undo stack)
    const freshStore = createCieFalseColorStore(storage);
    const savedHigh = store.getState("proj-a").settings.zebraHighIre;
    freshStore.updateSettings("proj-a", { zebraLowIre: 8 });
    expect(freshStore.getState("proj-a").settings.zebraHighIre).toBe(savedHigh);
    expect(freshStore.getState("proj-a").past.length).toBe(1);
    expect(freshStore.getState("proj-a").past[0].zebraHighIre).toBe(savedHigh);

    // Invalid patch returns ok: false and leaves state untouched
    const badPatch = freshStore.updateSettings("proj-a", {
      zebraSkinLowIre: 80,
      zebraSkinHighIre: 40,
    });
    expect(badPatch.ok).toBe(false);
    expect(freshStore.getState("proj-a").settings.zebraSkinLowIre).toBe(
      DEFAULT_CIE_SCOPE_SETTINGS.zebraSkinLowIre,
    );

    // Missing storage (SSR) must NOT lock hydrated=true; later storage availability hydrates properly
    const prevLs = (globalThis as Record<string, unknown>).localStorage;
    try {
      (globalThis as Record<string, unknown>).localStorage = undefined;
      const globalSsrStore = createCieFalseColorStore();
      expect(globalSsrStore.getState("proj-a").settings.targetGamut).toBe("rec709");
      (globalThis as Record<string, unknown>).localStorage = storage;
      expect(globalSsrStore.getState("proj-a").settings.targetGamut).toBe("rec2020");
    } finally {
      (globalThis as Record<string, unknown>).localStorage = prevLs;
    }

    // Non-destructive read + per-project quarantine without polluting other project
    const corruptStorage = new MemoryStorage();
    corruptStorage.map.set(
      CIE_SCOPE_STORAGE_KEY,
      JSON.stringify({
        schema: "shitateya.cie-falsecolor-storage",
        version: 1,
        projects: {
          [buildCieProjectNamespaceKey("good-proj")]: {
            settings: { ...DEFAULT_CIE_SCOPE_SETTINGS, targetGamut: "rec2020" },
          },
          [buildCieProjectNamespaceKey("bad-proj")]: {
            settings: { targetGamut: "invalid-gamut" },
          },
        },
      }),
    );
    const qStore = createCieFalseColorStore(corruptStorage);
    const setBefore = corruptStorage.setCalls;
    const remBefore = corruptStorage.removeCalls;
    const badState1 = qStore.getState("bad-proj");
    const badState2 = qStore.getState("bad-proj");
    expect(badState1.corrupted).toBe(true);
    expect(badState2.corrupted).toBe(true);
    expect(corruptStorage.setCalls).toBe(setBefore);
    expect(corruptStorage.removeCalls).toBe(remBefore);
    expect(qStore.getState("good-proj").settings.targetGamut).toBe("rec2020");
    expect(qStore.getState("good-proj").corrupted).toBe(false);

    // Separate storage limit (4 MiB allowed > 1 MiB pack limit)
    const bigButUnder4MiB = new MemoryStorage();
    const pad = "あ".repeat(400_000); // ~1.2 MiB UTF-8
    bigButUnder4MiB.map.set(
      CIE_SCOPE_STORAGE_KEY,
      JSON.stringify({
        schema: "shitateya.cie-falsecolor-storage",
        version: 1,
        projects: {
          [buildCieProjectNamespaceKey("p1")]: {
            settings: { ...DEFAULT_CIE_SCOPE_SETTINGS, targetGamut: "display_p3" },
            note: pad,
          },
        },
      }),
    );
    const bigStore = createCieFalseColorStore(bigButUnder4MiB);
    expect(bigStore.getState("p1").settings.targetGamut).toBe("display_p3");
    expect(bigStore.getState("p1").corrupted).toBe(false);
  });

  it("シナリオ 5: 厳格 JSON・4 形式書き出し安全（CSV単一BOM/数式防御/ローカルパス除去/MD非有限/SVG HEX・XML）", () => {
    const analysis = analyzeCieFalseColor(
      makeSolidFrame(4, 4, 128, 128, 128),
      DEFAULT_CIE_SCOPE_SETTINGS,
    );
    const pack = buildCieJsonPack(DEFAULT_CIE_SCOPE_SETTINGS, analysis, "案件<A>&\"'1");
    const roundtrip = importCieJsonPack(pack);
    expect(roundtrip.ok).toBe(true);
    expect(roundtrip.settings).toEqual(DEFAULT_CIE_SCOPE_SETTINGS);

    // Strict JSON direct parser verification (no false-positive schema rejection masking)
    expect(parseStrictCieJson("").ok).toBe(false);
    expect(parseStrictCieJson("   ").ok).toBe(false);
    expect(parseStrictCieJson(`${pack} trailing`).error).toContain("末尾");
    expect(parseStrictCieJson('{"__proto__":{"polluted":true}}').error).toContain("__proto__");
    expect(parseStrictCieJson('{"constructor":{}}').error).toContain("constructor");
    expect(parseStrictCieJson('{"prototype":{}}').error).toContain("prototype");
    // Duplicate decoded key (including unicode escape)
    expect(
      parseStrictCieJson(
        '{"schema":"shitateya.cie-falsecolor-pack","\\u0073chema":"shitateya.cie-falsecolor-pack"}',
      ).error,
    ).toContain("重複");
    // Control char & 0x7F
    expect(parseStrictCieJson('{"a":"\u0001"}').error).toContain("制御文字");
    expect(parseStrictCieJson('{"a":"\u007f"}').error).toContain("0x7F");
    // Raw & escaped lone surrogate
    expect(parseStrictCieJson('{"a":"\ud800"}').error).toContain("サロゲート");
    expect(parseStrictCieJson('{"a":"\\uD800"}').error).toContain("サロゲート");
    // Depth 16 allowed, depth 17 rejected (array & object)
    const depth16Arr = `${"[".repeat(MAX_CIE_JSON_DEPTH)}${"]".repeat(MAX_CIE_JSON_DEPTH)}`;
    const depth17Arr = `${"[".repeat(MAX_CIE_JSON_DEPTH + 1)}${"]".repeat(MAX_CIE_JSON_DEPTH + 1)}`;
    expect(parseStrictCieJson(depth16Arr).ok).toBe(true);
    expect(parseStrictCieJson(depth17Arr).error).toContain("深さ上限");
    const depth16Obj = `${'{"a":'.repeat(MAX_CIE_JSON_DEPTH)}1${"}".repeat(MAX_CIE_JSON_DEPTH)}`;
    const depth17Obj = `${'{"a":'.repeat(MAX_CIE_JSON_DEPTH + 1)}1${"}".repeat(MAX_CIE_JSON_DEPTH + 1)}`;
    expect(parseStrictCieJson(depth16Obj).ok).toBe(true);
    expect(parseStrictCieJson(depth17Obj).error).toContain("深さ上限");
    // Nodes 10,000 allowed (1 array root + 9,999 elements), 10,001 rejected
    expect(parseStrictCieJson(`[${"0,".repeat(MAX_CIE_PACK_NODES - 2)}0]`).ok).toBe(true);
    expect(parseStrictCieJson(`[${"0,".repeat(MAX_CIE_PACK_NODES - 1)}0]`).error).toContain(
      "ノード数上限",
    );
    // Non-finite overflow number (1e309)
    expect(parseStrictCieJson('{"x":1e309}').error).toContain("非有限数");
    // Exact UTF-8 1 MiB vs 1 MiB + 1 byte (multibyte safe)
    const exactPack = `${pack}${" ".repeat(MAX_CIE_PACK_BYTES - new TextEncoder().encode(pack).length)}`;
    expect(importCieJsonPack(exactPack).ok).toBe(true);
    expect(importCieJsonPack(`${exactPack} `).ok).toBe(false);
    const overMbMulti = `${pack}${"あ".repeat(Math.ceil((MAX_CIE_PACK_BYTES + 3) / 3))}`;
    expect(importCieJsonPack(overMbMulti).ok).toBe(false);

    // CSV single BOM, formula injection guard with leading whitespace/NBSP/fullwidth/BOM, path stripping
    const csv = buildCieCsvReport(analysis, DEFAULT_CIE_SCOPE_SETTINGS, "\uFEFF=SUM(A1)");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1).includes("\uFEFF")).toBe(false);
    expect(escapeCsvCell(" \u00A0\n\uFEFF=1+1")).toMatch(/^"'/);
    expect(escapeCsvCell("\u3000=SUM(A1)")).toMatch(/^"'/);
    expect(escapeCsvCell("+cmd")).toMatch(/^"'/);
    expect(escapeCsvCell("-1")).toMatch(/^"'/);
    expect(escapeCsvCell("@foo")).toMatch(/^"'/);
    expect(escapeCsvCell("\tfoo")).toMatch(/^"'/);
    expect(escapeCsvCell("\rfoo")).toMatch(/^"'/);
    expect(stripLocalPaths("file:///Users/alice/test.mov v1.0 1/2")).not.toContain("/Users/alice");
    expect(stripLocalPaths("file:///Users/alice/test.mov v1.0 1/2")).toContain("v1.0");
    expect(stripLocalPaths("file:///Users/alice/test.mov v1.0 1/2")).toContain("1/2");

    // Markdown single-pass escape, multiline label collapse & non-finite -> "—"
    const nanAnalysis = {
      ...analysis,
      qc: {
        ...analysis.qc,
        outOfGamutRate: Number.NaN,
        highlightClipRate: Number.POSITIVE_INFINITY,
      },
    };
    const md = buildCieMarkdownReport(nanAnalysis, DEFAULT_CIE_SCOPE_SETTINGS, "a|b<c>\n# fake");
    expect(md).not.toContain("NaN");
    expect(md).not.toContain("Infinity");
    expect(md).toContain("—");
    expect(md).toContain("\\|");
    expect(md).not.toContain("\n# fake");

    // SVG resolved HEX (no var(--...)) & XML escaping
    const svg = buildCieSvgReport(analysis, DEFAULT_CIE_SCOPE_SETTINGS, "案件<A>&\"'");
    expect(svg).not.toContain("var(--");
    expect(svg).toContain("#");
    expect(svg).toContain("&lt;A&gt;&amp;&quot;&apos;");
    expect(svg).not.toContain("<A>");
  });

  it("シナリオ 5b/6: 本物の React 19 createRoot + StrictMode で Alert/FileReader/Modal/Escape/Blob を検証", async () => {
    const storage = new MemoryStorage();
    // Seed corrupt entry for "p-corrupt"
    storage.map.set(
      CIE_SCOPE_STORAGE_KEY,
      JSON.stringify({
        schema: "shitateya.cie-falsecolor-storage",
        version: 1,
        projects: {
          [buildCieProjectNamespaceKey("p-corrupt")]: { settings: { targetGamut: "broken" } },
        },
      }),
    );

    const h = installDomHarness(storage);
    try {
      const outerEscSpy = vi.fn();
      const unregOuter = registerModalEscapeHandler(outerEscSpy);

      await h.render(
        createElement(
          StrictMode,
          null,
          createElement(CieFalseColorScopePanel, {
            projectId: "p-corrupt",
            frame: makeSolidFrame(4, 4, 128, 128, 128),
            onClose: vi.fn(),
          }),
        ),
      );

      // Single role="alert" under StrictMode & corruption
      const alerts = h.container.findAllByRole("alert");
      expect(alerts.length).toBe(1);

      // Temporary empty input sets aria-invalid="true" without corrupting store
      const skinLowInput = h.container.findByTestId("cie-zebra-skin-low-input");
      if (!skinLowInput) throw new Error("Missing skin low input");
      await act(async () => {
        reactProps(skinLowInput).onChange?.({ target: { value: "" } });
      });
      expect(skinLowInput.getAttribute("aria-invalid")).toBe("true");
      expect(skinLowInput.value).toBe("");

      // Skin range inversion rejected (skinLow 80 > skinHigh 68) with aria-invalid="true"
      await act(async () => {
        reactProps(skinLowInput).onChange?.({ target: { value: "80" } });
      });
      expect(skinLowInput.getAttribute("aria-invalid")).toBe("true");
      expect(skinLowInput.value).toBe("80");

      // guardButtonKey blocks IME / activation key modifiers & repeat, allows Ctrl+S / Alt+1 shortcuts
      const presetBtn = h.container.findByTestId("cie-preset-cinema_p3");
      if (!presetBtn) throw new Error("Missing preset button");
      const makeKeyEv = (init: Record<string, unknown>) => {
        let prevented = false;
        reactProps(presetBtn).onKeyDown?.({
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
      expect(makeKeyEv({ key: "Enter", ctrlKey: true })).toBe(true);
      expect(makeKeyEv({ key: "s", ctrlKey: true })).toBe(false);
      expect(makeKeyEv({ key: "1", altKey: true })).toBe(false);

      // FileReader 1,048,577 pre-reject, 1,048,576 accepted, empty file error, abort + late ignore
      const fileInput = h.container.findByTestId("cie-import-file-input");
      if (!fileInput) throw new Error("Missing file input");
      await act(async () => {
        reactProps(fileInput).onChange?.({
          target: {
            files: [
              { name: "too-big.json", size: MAX_CIE_PACK_BYTES + 1, type: "application/json" },
            ],
            value: "x",
          },
        });
      });
      expect(h.readers.length).toBe(0);
      expect(h.container.findAllByRole("alert").length).toBe(1);

      await act(async () => {
        reactProps(fileInput).onChange?.({
          target: {
            files: [{ name: "empty.json", size: 0, type: "application/json" }],
            value: "x",
          },
        });
      });
      expect(h.readers.length).toBe(0);

      await act(async () => {
        reactProps(fileInput).onChange?.({
          target: {
            files: [{ name: "ok1.json", size: MAX_CIE_PACK_BYTES, type: "application/json" }],
            value: "x",
          },
        });
      });
      expect(h.readers.length).toBe(1);
      const r1 = h.readers[0];

      // Competing second selection aborts r1 and ignores late load
      await act(async () => {
        reactProps(fileInput).onChange?.({
          target: {
            files: [{ name: "ok2.json", size: 128, type: "application/json" }],
            value: "x",
          },
        });
      });
      expect(r1.aborted).toBe(true);
      expect(h.readers.length).toBe(2);
      const r2 = h.readers[1];
      await act(async () => {
        r1.triggerLoad(
          buildCieJsonPack(
            { ...DEFAULT_CIE_SCOPE_SETTINGS, targetGamut: "rec2020" },
            analyzeCieFalseColor(makeSolidFrame(2, 2, 128, 128, 128), DEFAULT_CIE_SCOPE_SETTINGS),
            "stale",
          ),
        );
      });
      expect(h.container.findByTestId("cie-import-confirm-modal")).toBeNull();

      // Valid r2 opens confirmation modal; parent re-render with NEW inline onClose must NOT invert LIFO
      const validPack = buildCieJsonPack(
        { ...DEFAULT_CIE_SCOPE_SETTINGS, targetGamut: "display_p3" },
        analyzeCieFalseColor(makeSolidFrame(2, 2, 128, 128, 128), DEFAULT_CIE_SCOPE_SETTINGS),
        "valid",
      );
      await act(async () => {
        r2.triggerLoad(validPack);
      });
      expect(h.container.findByTestId("cie-import-confirm-modal")).not.toBeNull();

      const panelCloseSpy = vi.fn();
      await h.render(
        createElement(
          StrictMode,
          null,
          createElement(CieFalseColorScopePanel, {
            projectId: "p-corrupt",
            frame: makeSolidFrame(4, 4, 128, 128, 128),
            onClose: () => panelCloseSpy(),
          }),
        ),
      );
      // LIFO step 1: modal closes first, panelCloseSpy NOT called
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(h.container.findByTestId("cie-import-confirm-modal")).toBeNull();
      expect(panelCloseSpy).not.toHaveBeenCalled();

      // LIFO step 2: panel closes next, outerEscSpy NOT called
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(panelCloseSpy).toHaveBeenCalledTimes(1);
      expect(outerEscSpy).not.toHaveBeenCalled();

      // Re-open via paste & verify Cancel leaves state untouched, Confirm applies
      const pasteInput = h.container.findByTestId("cie-import-paste-input");
      const pasteBtn = h.container.findByTestId("cie-import-paste-btn");
      if (!pasteInput || !pasteBtn) throw new Error("Missing paste controls");
      await act(async () => {
        reactProps(pasteInput).onChange?.({ target: { value: validPack } });
      });
      await act(async () => {
        pasteBtn.click();
      });
      expect(h.container.findByTestId("cie-import-confirm-modal")).not.toBeNull();
      const cancelBtn = h.container.findByTestId("cie-import-cancel-btn");
      if (!cancelBtn) throw new Error("Missing cancel button");
      await act(async () => {
        cancelBtn.click();
      });
      expect(h.container.findByTestId("cie-import-confirm-modal")).toBeNull();
      expect(h.container.findByTestId("cie-gamut-btn-rec709")?.getAttribute("aria-pressed")).toBe(
        "true",
      );

      // Confirm applies display_p3
      await act(async () => {
        pasteBtn.click();
      });
      const confirmBtn = h.container.findByTestId("cie-import-confirm-btn");
      if (!confirmBtn) throw new Error("Missing confirm button");
      await act(async () => {
        confirmBtn.click();
      });
      expect(
        h.container.findByTestId("cie-gamut-btn-display_p3")?.getAttribute("aria-pressed"),
      ).toBe("true");

      // Export tracks blob URL and revokes on normal path AND on post-createObjectURL exception (try/finally)
      const exportBtn = h.container.findByTestId("cie-export-csv-btn");
      const svgExportBtn = h.container.findByTestId("cie-export-svg-btn");
      if (!exportBtn || !svgExportBtn) throw new Error("Missing export buttons");
      await act(async () => {
        exportBtn.click();
      });
      expect(h.createdUrls.length).toBe(1);
      expect(h.revokedUrls.length).toBe(1);

      const origCreateEl = h.doc.createElement.bind(h.doc);
      h.doc.createElement = (tag: string) => {
        const el = origCreateEl(tag);
        if (tag.toLowerCase() === "a") {
          el.click = () => {
            throw new Error("anchor click failed");
          };
        }
        return el;
      };
      await act(async () => {
        svgExportBtn.click();
      });
      h.doc.createElement = origCreateEl;
      expect(h.createdUrls.length).toBe(2);
      expect(h.revokedUrls.length).toBe(2);
      expect(h.container.findAllByRole("alert").length).toBe(1);

      // Unmount cleans up Escape handler stack & all tracked blob URLs
      unregOuter();
      await h.unmount();
      expect(h.revokedUrls.length).toBe(h.createdUrls.length);
      expect(hasActiveModalEscapeHandler()).toBe(false);
    } finally {
      h.restore();
    }
  });

  it("シナリオ 6: TSX 直色/rgba/10px未満ゼロ・disabled:opacity-100維持・VideoScopesPanel最小配線非退行", () => {
    const panelSrc = readFileSync(
      resolve(REPO_ROOT, "src/features/scopes/CieFalseColorScopePanel.tsx"),
      "utf-8",
    );
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    expect(panelSrc).not.toContain("rgba(");
    expect(panelSrc).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelSrc).toContain("disabled:opacity-100");
    expect(panelSrc).not.toContain("text-[var(--text-muted)]");

    const scopesSrc = readFileSync(
      resolve(REPO_ROOT, "src/features/scopes/VideoScopesPanel.tsx"),
      "utf-8",
    );
    expect((scopesSrc.match(/gain=\{displayGain\}/g) ?? []).length).toBe(6);
    expect((scopesSrc.match(/重複時の扱い/g) ?? []).length).toBe(1);
    expect(scopesSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);

    const html = renderToStaticMarkup(
      createElement(VideoScopesPanel, { initialMode: "quad", defaultCieScopeOpen: true }),
    );
    expect(html).toContain('data-testid="scopes-cie-studio-toggle"');
    expect(html).toContain('data-testid="cie-falsecolor-scope-panel"');
    expect(html).toContain('data-testid="cie-gamut-svg"');
  });
});
