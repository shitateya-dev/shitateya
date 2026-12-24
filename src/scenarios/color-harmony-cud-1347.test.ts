import React, { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { ColorHarmonyCudStudioPanel } from "../features/photo/ColorHarmonyCudStudioPanel";
import {
  CHC_CONFUSION_DELTA_E_THRESHOLD,
  CHC_MAX_IMPORT_BYTES,
  CHC_MAX_SINGLE_DEPTH,
  CHC_MAX_SINGLE_NODES,
  CHC_MAX_STORAGE_BYTES,
  CHC_STORAGE_SCHEMA,
  CHC_UNDO_LIMIT,
  COLOR_HARMONY_PRESETS,
  clampOklchToSrgb,
  createDefaultChcConfig,
  evaluateColorHarmony,
  exportChcCsv,
  exportChcJson,
  exportChcMarkdown,
  exportChcSvgSwatchSheet,
  HARMONY_RULE_OPTIONS,
  hexToRgb255,
  importChcPackJson,
  linearRgbToOklab,
  linearToSrgb,
  oklabDeltaE,
  oklabToLinearRgb,
  oklabToOklch,
  oklchToOklab,
  sanitizeCsvCell,
  sanitizeMarkdownText,
  scanStrictChcJson,
  simulateVisionRgb255,
  srgb255ToOklab,
  srgbToLinear,
  VISION_MODE_OPTIONS,
  validateChcConfig,
  validateChcLabel,
} from "../features/photo/colorHarmonyCudEngine";
import {
  CHC_STORAGE_KEY,
  colorHarmonyActions,
  getColorHarmonyStoreDebugState,
  hydrateColorHarmonyFromStorage,
  resetColorHarmonyStoreForTest,
} from "../features/photo/colorHarmonyCudStore";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

/* ============================================================================
 * Zero-Dependency Real DOM Harness (MiniDoc / MiniElement) for React 19
 * ========================================================================== */

type ListenerFn = (event: Record<string, unknown>) => void;

class MiniNode {
  nodeType: number;
  parentNode: MiniElement | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDoc;
  constructor(ownerDocument: MiniDoc, nodeType: number) {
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
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }
  get isConnected(): boolean {
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur === this.ownerDocument.documentElement || cur === this.ownerDocument.body)
        return true;
      cur = cur.parentNode;
    }
    return false;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(_v: string) {
    this.childNodes = [];
  }
}

class MiniText extends MiniNode {
  nodeValue: string;
  constructor(doc: MiniDoc, text: string) {
    super(doc, 3);
    this.nodeValue = String(text);
  }
  override get textContent(): string {
    return this.nodeValue;
  }
  override set textContent(v: string) {
    this.nodeValue = String(v);
  }
}

class MiniComment extends MiniNode {
  nodeValue: string;
  constructor(doc: MiniDoc, data: string) {
    super(doc, 8);
    this.nodeValue = data;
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
  listeners = new Map<string, ListenerFn[]>();
  _value = "";
  _checked = false;
  _disabled = false;
  _files: unknown[] = [];
  clicked = 0;

  constructor(doc: MiniDoc, tagName: string, namespaceURI = "http://www.w3.org/1999/xhtml") {
    super(doc, 1);
    this.namespaceURI = namespaceURI;
    this.tagName = namespaceURI.includes("svg") ? tagName : tagName.toUpperCase();
    this.nodeName = this.tagName;
  }

  get value(): string {
    return this._value;
  }
  set value(v: string) {
    this._value = String(v ?? "");
    this.attributes.set("value", this._value);
  }
  get checked(): boolean {
    return this._checked;
  }
  set checked(v: boolean) {
    this._checked = Boolean(v);
  }
  get disabled(): boolean {
    return this._disabled || this.attributes.has("disabled");
  }
  set disabled(v: boolean) {
    this._disabled = Boolean(v);
    if (this._disabled) this.attributes.set("disabled", "");
    else this.attributes.delete("disabled");
  }
  get files(): unknown[] {
    return this._files;
  }
  set files(f: unknown[]) {
    this._files = f;
  }
  get id(): string {
    return this.attributes.get("id") ?? "";
  }
  set id(v: string) {
    this.attributes.set("id", String(v));
  }
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(v: string) {
    this.attributes.set("class", String(v));
  }
  get href(): string {
    return this.attributes.get("href") ?? "";
  }
  set href(v: string) {
    this.attributes.set("href", String(v));
  }
  get download(): string {
    return this.attributes.get("download") ?? "";
  }
  set download(v: string) {
    this.attributes.set("download", String(v));
  }
  get type(): string {
    return this.attributes.get("type") ?? "";
  }
  set type(v: string) {
    this.attributes.set("type", String(v));
  }

  setAttribute(name: string, value: string): void {
    const s = String(value);
    this.attributes.set(name, s);
    if (name === "value") this._value = s;
    if (name === "disabled") this._disabled = true;
  }
  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this._disabled = false;
  }
  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(newNode: T, refNode: MiniNode | null): T {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    const idx = this.childNodes.indexOf(refNode);
    if (idx < 0) return this.appendChild(newNode);
    newNode.parentNode = this;
    this.childNodes.splice(idx, 0, newNode);
    return newNode;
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
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  override get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  override set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(new MiniText(this.ownerDocument, v));
  }
  addEventListener(type: string, fn: ListenerFn): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: ListenerFn): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev: Record<string, unknown>): boolean {
    const event: Record<string, unknown> = {
      bubbles: true,
      cancelable: true,
      defaultPrevented: false,
      target: this,
      currentTarget: this,
      preventDefault() {
        event.defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {},
      ...ev,
    };
    let cur: MiniElement | null = this;
    while (cur) {
      event.currentTarget = cur;
      const fns = cur.listeners.get(String(event.type));
      if (fns) {
        for (const fn of [...fns]) fn(event);
      }
      if (!event.bubbles) break;
      cur = cur.parentNode;
    }
    return !event.defaultPrevented;
  }
  click(): void {
    this.clicked += 1;
    if (this.ownerDocument.onAnchorClick && this.tagName === "A") {
      this.ownerDocument.onAnchorClick(this);
    }
    this.dispatchEvent({ type: "click", bubbles: true, cancelable: true });
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
    this.dispatchEvent({ type: "focus", bubbles: false });
    this.dispatchEvent({ type: "focusin", bubbles: true });
  }
  blur(): void {
    this.dispatchEvent({ type: "blur", bubbles: false });
    this.dispatchEvent({ type: "focusout", bubbles: true });
  }
  getAll(): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (n: MiniNode) => {
      if (n instanceof MiniElement) {
        out.push(n);
        for (const c of n.childNodes) walk(c);
      }
    };
    for (const c of this.childNodes) walk(c);
    return out;
  }
  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector: string): MiniElement[] {
    const mAttr = selector.match(/^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/);
    if (mAttr) {
      return this.getAll().filter((el) => el.getAttribute(mAttr[1]) === mAttr[2]);
    }
    return this.getAll().filter((el) => el.tagName.toLowerCase() === selector.toLowerCase());
  }
}

class MiniDoc {
  nodeType = 9;
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: Record<string, unknown> = {};
  onAnchorClick: ((a: MiniElement) => void) | null = null;
  listeners = new Map<string, ListenerFn[]>();

  constructor() {
    this.documentElement = new MiniElement(this, "html");
    this.head = new MiniElement(this, "head");
    this.body = new MiniElement(this, "body");
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string): MiniElement {
    return new MiniElement(this, tag);
  }
  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(this, tag, ns);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(this, text);
  }
  createComment(data: string): MiniComment {
    return new MiniComment(this, data);
  }
  addEventListener(type: string, fn: ListenerFn): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: ListenerFn): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  getElementById(id: string): MiniElement | null {
    return this.documentElement.getAll().find((el) => el.id === id) ?? null;
  }
  querySelector(sel: string): MiniElement | null {
    return this.body.querySelector(sel);
  }
  querySelectorAll(sel: string): MiniElement[] {
    return this.body.querySelectorAll(sel);
  }
}

class MemoryStorage implements Storage {
  map = new Map<string, string>();
  setItemCalls = 0;
  failNextSetItem = false;
  readbackMismatchOnce = false;
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.readbackMismatchOnce) {
      this.readbackMismatchOnce = false;
      return "__MISMATCHED__";
    }
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.setItemCalls += 1;
    if (this.failNextSetItem) {
      this.failNextSetItem = false;
      throw new Error("QuotaExceededError");
    }
    this.map.set(key, String(value));
  }
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;
  lastFile: { name?: string; size?: number; content?: string } | null = null;

  constructor() {
    MockFileReader.instances.push(this);
  }
  readAsText(file: { name?: string; size?: number; content?: string }): void {
    this.lastFile = file;
  }
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
  triggerLoad(content: string | ArrayBuffer): void {
    this.result = content;
    this.onload?.();
  }
  triggerError(): void {
    this.onerror?.();
  }
}

function must<T>(val: T | null | undefined, label = "expected value"): T {
  if (val === null || val === undefined) throw new Error(`Missing ${label}`);
  return val;
}

function getReactProps(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  return key ? ((el as unknown as Record<string, unknown>)[key] as Record<string, unknown>) : {};
}

function fireChange(el: MiniElement, value: string): void {
  el.value = value;
  const props = getReactProps(el);
  if (typeof props.onChange === "function") {
    (props.onChange as (ev: Record<string, unknown>) => void)({
      target: el,
      currentTarget: el,
    });
  }
}

function fireFileChange(
  el: MiniElement,
  file: { name: string; size: number; content?: string },
): void {
  el.files = [file];
  el.value = `C:\\fakepath\\${file.name}`;
  const props = getReactProps(el);
  if (typeof props.onChange === "function") {
    (props.onChange as (ev: Record<string, unknown>) => void)({
      target: el,
      currentTarget: el,
    });
  }
}

function fireClick(el: MiniElement, extra?: Record<string, unknown>): void {
  const props = getReactProps(el);
  if (typeof props.onClick === "function") {
    (props.onClick as (ev: Record<string, unknown>) => void)({
      currentTarget: el,
      target: el,
      preventDefault() {},
      stopPropagation() {},
      nativeEvent: extra?.nativeEvent ?? {},
      ...extra,
    });
  }
}

function fireKeyDown(
  el: MiniElement,
  key: string,
  extra?: {
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    repeat?: boolean;
    isComposing?: boolean;
    keyCode?: number;
  },
): { defaultPrevented: boolean } {
  let defaultPrevented = false;
  const props = getReactProps(el);
  if (typeof props.onKeyDown === "function") {
    (props.onKeyDown as (ev: Record<string, unknown>) => void)({
      key,
      code: key,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 0,
      target: el,
      currentTarget: el,
      nativeEvent: { isComposing: Boolean(extra?.isComposing), keyCode: extra?.keyCode ?? 0 },
      preventDefault() {
        defaultPrevented = true;
      },
      ...extra,
    });
  }
  return { defaultPrevented };
}

function fireBlur(el: MiniElement): void {
  const props = getReactProps(el);
  if (typeof props.onBlur === "function") {
    (props.onBlur as (ev: Record<string, unknown>) => void)({
      target: el,
      currentTarget: el,
    });
  }
}

const origDescriptors = {
  document: Object.getOwnPropertyDescriptor(globalThis, "document"),
  window: Object.getOwnPropertyDescriptor(globalThis, "window"),
  localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
  FileReader: Object.getOwnPropertyDescriptor(globalThis, "FileReader"),
  URL: Object.getOwnPropertyDescriptor(globalThis, "URL"),
  HTMLElement: Object.getOwnPropertyDescriptor(globalThis, "HTMLElement"),
  Node: Object.getOwnPropertyDescriptor(globalThis, "Node"),
  Event: Object.getOwnPropertyDescriptor(globalThis, "Event"),
};

// Capture real native URL class BEFORE any test stubs globalThis.URL
const NativeURL = globalThis.URL;

function restoreGlobals(): void {
  for (const [k, desc] of Object.entries(origDescriptors)) {
    if (desc) Object.defineProperty(globalThis, k, desc);
    else delete (globalThis as Record<string, unknown>)[k];
  }
}

function installDomEnv(storage: MemoryStorage) {
  const doc = new MiniDoc();
  const winListeners = new Map<string, ListenerFn[]>();
  const win: Record<string, unknown> = {
    document: doc,
    localStorage: storage,
    addEventListener(t: string, fn: ListenerFn) {
      const list = winListeners.get(t) ?? [];
      list.push(fn);
      winListeners.set(t, list);
    },
    removeEventListener(t: string, fn: ListenerFn) {
      const list = winListeners.get(t);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    winListeners,
    HTMLIFrameElement: class {},
  };
  doc.defaultView = win;

  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  let nextBlobUrl = () => `blob:http://localhost/chc-${createdUrls.length + 1}`;
  class MockURL extends NativeURL {
    static override createObjectURL(_blob: Blob): string {
      const u = nextBlobUrl();
      createdUrls.push(u);
      return u;
    }
    static override revokeObjectURL(url: string): void {
      revokedUrls.push(url);
    }
  }

  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "FileReader", {
    value: MockFileReader,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "URL", { value: MockURL, configurable: true, writable: true });
  Object.defineProperty(globalThis, "HTMLElement", {
    value: MiniElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "Node", {
    value: MiniNode,
    configurable: true,
    writable: true,
  });

  return {
    doc,
    win,
    winListeners,
    createdUrls,
    revokedUrls,
    setNextBlobUrl(fn: () => string) {
      nextBlobUrl = fn;
    },
  };
}

describe("Issue #1347: 知覚均等 OKLab/OkLCH 配色ハーモニー＆色覚多様性＆WCAG スタジオ", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
    MockFileReader.instances = [];
    resetColorHarmonyStoreForTest();
    installDomEnv(storage);
  });

  afterEach(() => {
    resetColorHarmonyStoreForTest();
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
    restoreGlobals();
    vi.useRealTimers();
  });

  it("1. OKLab/OkLCH 往復精度 < 1e-4・ガマットクランプ色相保持 < 1.0°・決定論性を満たす", () => {
    const samples = [
      "#000000",
      "#FFFFFF",
      "#E63946",
      "#2A9D8F",
      "#1D3557",
      "#F4A261",
      "#FFD600",
      "#7C3AED",
    ];
    for (const hex of samples) {
      const rgb = hexToRgb255(hex);
      const rLin = srgbToLinear(rgb.r / 255);
      const gLin = srgbToLinear(rgb.g / 255);
      const bLin = srgbToLinear(rgb.b / 255);
      const lab = linearRgbToOklab(rLin, gLin, bLin);
      const backLin = oklabToLinearRgb(lab.L, lab.a, lab.b);
      const backR = linearToSrgb(backLin[0]);
      const backG = linearToSrgb(backLin[1]);
      const backB = linearToSrgb(backLin[2]);
      expect(Math.abs(backR - rgb.r / 255)).toBeLessThan(1e-4);
      expect(Math.abs(backG - rgb.g / 255)).toBeLessThan(1e-4);
      expect(Math.abs(backB - rgb.b / 255)).toBeLessThan(1e-4);
    }

    // Out-of-gamut chroma clamping preserves hue within < 1.0 degree
    const clamped = clampOklchToSrgb({ L: 0.7, C: 0.35, h: 145 });
    expect(clamped.wasClamped).toBe(true);
    const roundLch = oklabToOklch(srgb255ToOklab(clamped.rgb));
    const hueDiff = Math.min(Math.abs(roundLch.h - 145), 360 - Math.abs(roundLch.h - 145));
    expect(hueDiff).toBeLessThan(1.0);

    // Determinism & OkLCH <-> OKLab roundtrip
    const lch = { L: 0.65, C: 0.14, h: 210 };
    const lab2 = oklchToOklab(lch);
    const lchBack = oklabToOklch(lab2);
    expect(Math.abs(lchBack.L - lch.L)).toBeLessThan(1e-6);
    expect(Math.abs(lchBack.C - lch.C)).toBeLessThan(1e-6);
    expect(Math.abs(lchBack.h - lch.h)).toBeLessThan(1e-4);
  });

  it("2. 6種見本・6種配色ルール・広がり角・濃淡幅・色覚射影定量基準（赤緑接近＆CUD維持＆灰階等値）", () => {
    expect(COLOR_HARMONY_PRESETS).toHaveLength(6);
    expect(HARMONY_RULE_OPTIONS).toHaveLength(6);
    expect(VISION_MODE_OPTIONS).toHaveLength(5);

    // Monochromatic rule shares base hue across chromatic swatches
    const monoEval = evaluateColorHarmony({
      ...createDefaultChcConfig(),
      harmonyRule: "monochromatic",
      baseChroma: 0.12,
      baseHueDeg: 220,
    });
    for (const sw of monoEval.palette) {
      if (sw.clampedLch.C > 0.01) {
        const diff = Math.min(
          Math.abs(sw.clampedLch.h - 220),
          360 - Math.abs(sw.clampedLch.h - 220),
        );
        expect(diff).toBeLessThan(1.5);
      }
    }

    // Distinct harmony rules produce distinct hue layouts
    const huesByRule = HARMONY_RULE_OPTIONS.map((r) =>
      evaluateColorHarmony({ ...createDefaultChcConfig(), harmonyRule: r.id })
        .palette.map((p) => Math.round(p.clampedLch.h))
        .join(","),
    );
    expect(new Set(huesByRule).size).toBe(6);

    // spreadDeg & toneContrastPct move geometry/luminance monotonically
    const narrow = evaluateColorHarmony({
      ...createDefaultChcConfig(),
      harmonyRule: "analogous",
      spreadDeg: 12,
      toneContrastPct: 15,
    });
    const wide = evaluateColorHarmony({
      ...createDefaultChcConfig(),
      harmonyRule: "analogous",
      spreadDeg: 55,
      toneContrastPct: 95,
    });
    const lumSpanNarrow = Math.abs(narrow.toneRamp[0].luminance - narrow.toneRamp[4].luminance);
    const lumSpanWide = Math.abs(wide.toneRamp[0].luminance - wide.toneRamp[4].luminance);
    expect(lumSpanWide).toBeGreaterThan(lumSpanNarrow);
    expect(wide.pairs).toHaveLength(10);

    // Red #E63946 vs Green #2A9D8F drops clearly in OKLab DeltaE under Protanopia / Deuteranopia
    const red = hexToRgb255("#E63946");
    const green = hexToRgb255("#2A9D8F");
    const dENormal = oklabDeltaE(srgb255ToOklab(red), srgb255ToOklab(green));
    const dEProtan = oklabDeltaE(
      srgb255ToOklab(simulateVisionRgb255(red, "protanopia")),
      srgb255ToOklab(simulateVisionRgb255(green, "protanopia")),
    );
    const dEDeutan = oklabDeltaE(
      srgb255ToOklab(simulateVisionRgb255(red, "deuteranopia")),
      srgb255ToOklab(simulateVisionRgb255(green, "deuteranopia")),
    );
    expect(dEProtan).toBeLessThan(dENormal * 0.65);
    expect(dEDeutan).toBeLessThan(dENormal * 0.65);

    // CUD preset preserves minPairDeltaE >= 0.08 across all 3 deficiency types
    const cudPreset = must(
      COLOR_HARMONY_PRESETS.find((p) => p.id === "cud_universal_alert"),
      "cud preset",
    );
    const cudEval = evaluateColorHarmony(cudPreset.config);
    for (const s of cudEval.deficiencySummaries) {
      expect(s.minPairDeltaE).toBeGreaterThanOrEqual(CHC_CONFUSION_DELTA_E_THRESHOLD);
      expect(s.confusionRiskCount).toBe(0);
    }

    // Achromatopsia produces equal R=G=B across all swatches
    const grayEval = evaluateColorHarmony({ ...cudPreset.config, visionMode: "achromatopsia" });
    for (const sw of grayEval.palette) {
      expect(sw.simulatedRgb.r).toBe(sw.simulatedRgb.g);
      expect(sw.simulatedRgb.g).toBe(sw.simulatedRgb.b);
    }
  });

  it("3. 厳格 JSON スキャナ＆ラベル検証（1 MiB / 深さ 16-17 / 10,000 ノード / 汚染キー / 短縮エスケープ / サロゲート）", () => {
    const exact1M = `"${"a".repeat(CHC_MAX_IMPORT_BYTES - 2)}"`;
    expect(Buffer.byteLength(exact1M, "utf8")).toBe(CHC_MAX_IMPORT_BYTES);
    expect(
      scanStrictChcJson(exact1M, { maxBytes: CHC_MAX_IMPORT_BYTES, maxNodes: 100, maxDepth: 4 }).ok,
    ).toBe(true);
    const over1M = `"${"a".repeat(CHC_MAX_IMPORT_BYTES - 1)}"`;
    expect(
      scanStrictChcJson(over1M, { maxBytes: CHC_MAX_IMPORT_BYTES, maxNodes: 100, maxDepth: 4 }).ok,
    ).toBe(false);

    // Exact UTF-8 1 MiB check BEFORE BOM stripping: BOM (3 bytes) + string (1,048,574 bytes) = 1,048,577 bytes -> reject
    const bomOver1M = `\uFEFF"${"a".repeat(CHC_MAX_IMPORT_BYTES - 4)}"`;
    expect(Buffer.byteLength(bomOver1M, "utf8")).toBe(CHC_MAX_IMPORT_BYTES + 1);
    expect(
      scanStrictChcJson(bomOver1M, { maxBytes: CHC_MAX_IMPORT_BYTES, maxNodes: 100, maxDepth: 4 })
        .ok,
    ).toBe(false);

    // Depth 16 WITH scalar leaf passes; depth 17 fails
    const depth16 = `${"[".repeat(CHC_MAX_SINGLE_DEPTH)}1${"]".repeat(CHC_MAX_SINGLE_DEPTH)}`;
    const depth17 = `${"[".repeat(CHC_MAX_SINGLE_DEPTH + 1)}1${"]".repeat(CHC_MAX_SINGLE_DEPTH + 1)}`;
    expect(
      scanStrictChcJson(depth16, {
        maxBytes: CHC_MAX_IMPORT_BYTES,
        maxNodes: 100,
        maxDepth: CHC_MAX_SINGLE_DEPTH,
      }).ok,
    ).toBe(true);
    expect(
      scanStrictChcJson(depth17, {
        maxBytes: CHC_MAX_IMPORT_BYTES,
        maxNodes: 100,
        maxDepth: CHC_MAX_SINGLE_DEPTH,
      }).ok,
    ).toBe(false);

    // Single pack 10,000 nodes passes, 10,001 fails
    const nodes10k = `[${Array(CHC_MAX_SINGLE_NODES - 1)
      .fill("0")
      .join(",")}]`;
    const nodes10k1 = `[${Array(CHC_MAX_SINGLE_NODES).fill("0").join(",")}]`;
    expect(
      scanStrictChcJson(nodes10k, {
        maxBytes: CHC_MAX_IMPORT_BYTES,
        maxNodes: CHC_MAX_SINGLE_NODES,
        maxDepth: 4,
      }).ok,
    ).toBe(true);
    expect(
      scanStrictChcJson(nodes10k1, {
        maxBytes: CHC_MAX_IMPORT_BYTES,
        maxNodes: CHC_MAX_SINGLE_NODES,
        maxDepth: 4,
      }).ok,
    ).toBe(false);

    // Forbidden/escaped keys, duplicates, overflows, BOM-only, lone surrogates
    expect(scanStrictChcJson("", { maxBytes: 1000, maxNodes: 100, maxDepth: 4 }).ok).toBe(false);
    expect(scanStrictChcJson("\uFEFF   ", { maxBytes: 1000, maxNodes: 100, maxDepth: 4 }).ok).toBe(
      false,
    );
    expect(
      scanStrictChcJson('{"__proto__":{}}', { maxBytes: 1000, maxNodes: 100, maxDepth: 4 }).ok,
    ).toBe(false);
    expect(
      scanStrictChcJson('{"\\u005f\\u005fquarantined":true}', {
        maxBytes: 1000,
        maxNodes: 100,
        maxDepth: 4,
      }).ok,
    ).toBe(false);
    expect(
      scanStrictChcJson('{"a\\nb":1}', { maxBytes: 1000, maxNodes: 100, maxDepth: 4 }).ok,
    ).toBe(false);
    expect(
      scanStrictChcJson('{"a\\tb":1}', { maxBytes: 1000, maxNodes: 100, maxDepth: 4 }).ok,
    ).toBe(false);
    expect(
      scanStrictChcJson('{"a":1,"\\u0061":2}', { maxBytes: 1000, maxNodes: 100, maxDepth: 4 }).ok,
    ).toBe(false);
    expect(
      scanStrictChcJson('{"x":1e309}', { maxBytes: 1000, maxNodes: 100, maxDepth: 4 }).ok,
    ).toBe(false);
    expect(
      scanStrictChcJson('{"x":-1e309}', { maxBytes: 1000, maxNodes: 100, maxDepth: 4 }).ok,
    ).toBe(false);
    expect(
      scanStrictChcJson('{"x":"\\uD800"}', { maxBytes: 1000, maxNodes: 100, maxDepth: 4 }).ok,
    ).toBe(false);
    expect(
      scanStrictChcJson(123 as unknown as string, { maxBytes: 1000, maxNodes: 100, maxDepth: 4 })
        .ok,
    ).toBe(false);

    // Label rejects control / lone surrogate BEFORE trim
    expect(validateChcLabel("\tテスト").ok).toBe(false);
    expect(validateChcLabel("テスト\uD800").ok).toBe(false);
    expect(validateChcLabel("  正常ラベル  ").ok).toBe(true);
    expect(validateChcConfig({ ...createDefaultChcConfig(), baseLightness: Number.NaN }).ok).toBe(
      false,
    );
    expect(validateChcConfig({ ...createDefaultChcConfig(), baseHueDeg: 361 }).ok).toBe(false);
  });

  it("4. 4形式書き出しセキュリティ（JSON往復・CSV数式防御・Markdownサロゲート遮断・SVG HEX解決）", () => {
    const cfg = createDefaultChcConfig();
    const ev = evaluateColorHarmony(cfg);

    // JSON round-trip
    const jsonRes = exportChcJson(cfg);
    expect(jsonRes.ok).toBe(true);
    if (jsonRes.ok) {
      const imp = importChcPackJson(jsonRes.value);
      expect(imp.ok).toBe(true);
      if (imp.ok) expect(imp.value).toEqual(cfg);
    }

    // CSV BOM + invisible prefix + non-skipped tab/CR/LF + pure negative + path strip keeping https & v1.0/1/2
    const csvRes = exportChcCsv(ev);
    expect(csvRes.ok).toBe(true);
    if (csvRes.ok) {
      expect(csvRes.value.startsWith("\uFEFF")).toBe(true);
      expect(csvRes.value.slice(1).includes("\uFEFF")).toBe(false);
    }
    expect(sanitizeCsvCell("\u3000\t").startsWith("\"'")).toBe(true);
    expect(sanitizeCsvCell("\u00A0\rfoo").startsWith("\"'")).toBe(true);
    expect(sanitizeCsvCell("\t").startsWith("\"'")).toBe(true);
    expect(sanitizeCsvCell("-12.5")).toBe("-12.5");
    expect(sanitizeCsvCell("\u3000=SUM(A1)")).toBe("'\u3000=SUM(A1)");
    const pathCleaned = sanitizeCsvCell(
      "https://example.com/a file:///Users/alice/x.png /Users/bob/p v1.0 1/2",
    );
    expect(pathCleaned).toContain("https://example.com/a");
    expect(pathCleaned).not.toContain("/Users/");
    expect(pathCleaned).not.toContain("file://");
    expect(pathCleaned).toContain("v1.0 1/2");

    // Markdown HTML entity + surrogate bypass + '<' escape + non-finite '—'
    expect(sanitizeMarkdownText("java&#xD800;script:alert(1)").ok).toBe(false);
    expect(sanitizeMarkdownText("java&#57343;script:alert(1)").ok).toBe(false);
    expect(sanitizeMarkdownText("java&tab;script:alert(1)").ok).toBe(false);
    expect(sanitizeMarkdownText("java&amp;#x09;script:alert(1)").ok).toBe(false);
    expect(sanitizeMarkdownText("data&#0;:text/html,x").ok).toBe(false);
    const mdSafe = sanitizeMarkdownText("<img src=x> /Users/alice/a.png");
    expect(mdSafe.ok).toBe(true);
    if (mdSafe.ok) {
      expect(mdSafe.value).toContain("\\<img");
      expect(mdSafe.value).not.toContain("/Users/alice");
    }
    expect(sanitizeMarkdownText(Number.NaN)).toEqual({ ok: true, value: "—" });
    expect(exportChcMarkdown(ev).ok).toBe(true);

    // SVG resolved HEX only, XML escape, no var(-- / url( / clipPath, local path removed
    const svgRes = exportChcSvgSwatchSheet(
      evaluateColorHarmony({ ...cfg, label: "A<B>&C /Users/alice/secret.png" }),
    );
    expect(svgRes.ok).toBe(true);
    if (svgRes.ok) {
      expect(svgRes.value).not.toContain("var(--");
      expect(svgRes.value).not.toContain("url(");
      expect(svgRes.value).not.toContain("<clipPath");
      expect(svgRes.value).not.toContain("/Users/alice");
      expect(svgRes.value).toContain("A&lt;B&gt;&amp;C");
      expect(svgRes.value).toMatch(/viewBox="0 0 \d+ \d+"/);
    }
  });

  it("5. ストア永続化・汚染キー6種・50段Undo/Redo・混在隔離・3点ロールバック・プロトタイプ継承storage", () => {
    // Prototype-inherited localStorage detection
    const protoStorage = new MemoryStorage();
    const prevDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    delete (globalThis as Record<string, unknown>).localStorage;
    Object.setPrototypeOf(globalThis, { localStorage: protoStorage });
    try {
      resetColorHarmonyStoreForTest();
      expect(colorHarmonyActions.updateConfig("p1", "l1", { baseHueDeg: 180 }).ok).toBe(true);
      expect(protoStorage.setItemCalls).toBe(1);
    } finally {
      Object.setPrototypeOf(globalThis, Object.prototype);
      if (prevDesc) Object.defineProperty(globalThis, "localStorage", prevDesc);
    }

    resetColorHarmonyStoreForTest();
    // 6 prototype-polluting scope names survive serialize -> rehydrate
    const protoNames = [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "valueOf",
      "hasOwnProperty",
    ];
    for (let i = 0; i < protoNames.length; i += 1) {
      expect(
        colorHarmonyActions.updateConfig(protoNames[i], protoNames[i], { baseHueDeg: 20 * (i + 1) })
          .ok,
      ).toBe(true);
    }
    hydrateColorHarmonyFromStorage();
    for (let i = 0; i < protoNames.length; i += 1) {
      const snap = colorHarmonyActions.getSnapshot(protoNames[i], protoNames[i]);
      expect(snap.config.baseHueDeg).toBe(20 * (i + 1));
    }

    // 50-step Undo/Redo cap + redo clear on new change + scope isolation
    for (let i = 1; i <= CHC_UNDO_LIMIT + 5; i += 1) {
      expect(colorHarmonyActions.updateConfig("proj", "layerA", { baseHueDeg: i * 5 }).ok).toBe(
        true,
      );
    }
    expect(colorHarmonyActions.getSnapshot("proj", "layerA").undoCount).toBe(CHC_UNDO_LIMIT);
    expect(colorHarmonyActions.getSnapshot("proj", "layerB").undoCount).toBe(0);
    expect(colorHarmonyActions.undo("proj", "layerA").ok).toBe(true);
    expect(colorHarmonyActions.getSnapshot("proj", "layerA").redoCount).toBe(1);
    expect(colorHarmonyActions.updateConfig("proj", "layerA", { spreadDeg: 45 }).ok).toBe(true);
    expect(colorHarmonyActions.getSnapshot("proj", "layerA").redoCount).toBe(0);

    // 3-point rollback preserves prevLastError === null unconditionally on write failure
    storage.failNextSetItem = true;
    const beforeHue = colorHarmonyActions.getSnapshot("proj", "layerA").config.baseHueDeg;
    const failRes = colorHarmonyActions.updateConfig("proj", "layerA", { baseHueDeg: 333 });
    expect(failRes.ok).toBe(false);
    expect(colorHarmonyActions.getSnapshot("proj", "layerA").config.baseHueDeg).toBe(beforeHue);
    expect(getColorHarmonyStoreDebugState().lastError).toBeNull();

    // Mixed normal/quarantined entry keys -> isolated while healthy scope stays intact
    const mixedRaw = JSON.stringify({
      schema: CHC_STORAGE_SCHEMA,
      version: 1,
      entries: [
        {
          scopeKey: "p2:ok|l2:ok",
          config: createDefaultChcConfig(),
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
        {
          scopeKey: "p3:bad|l3:bad",
          config: createDefaultChcConfig(),
          updatedAt: "2026-12-24T00:00:00.000Z",
          raw: "x",
          reason: "y",
        },
      ],
    });
    storage.setItem(CHC_STORAGE_KEY, mixedRaw);
    hydrateColorHarmonyFromStorage();
    expect(colorHarmonyActions.getSnapshot("ok", "ok").quarantined).toBe(false);
    expect(colorHarmonyActions.getSnapshot("bad", "bad").quarantined).toBe(true);
    expect(colorHarmonyActions.updateConfig("bad", "bad", { baseHueDeg: 90 }).ok).toBe(false);

    // Duplicate scopeKey -> top-level corruption + readback mismatch restores prevRawCache
    const dupRaw = JSON.stringify({
      schema: CHC_STORAGE_SCHEMA,
      version: 1,
      entries: [
        { scopeKey: "p2:ok|l2:ok", config: createDefaultChcConfig(), updatedAt: "x" },
        { scopeKey: "p2:ok|l2:ok", config: createDefaultChcConfig(), updatedAt: "y" },
      ],
    });
    storage.setItem(CHC_STORAGE_KEY, dupRaw);
    hydrateColorHarmonyFromStorage();
    expect(getColorHarmonyStoreDebugState().storageCorrupted).toBe(true);
    storage.readbackMismatchOnce = true;
    const clearFail = colorHarmonyActions.clearTopLevelCorruption();
    expect(clearFail.ok).toBe(false);
    expect(getColorHarmonyStoreDebugState().storageCorrupted).toBe(true);
    expect(getColorHarmonyStoreDebugState().corruptedRawCache).toBe(dupRaw);

    // Unhydrated protection: storage holds corrupted data / another scope without prior hydrate
    resetColorHarmonyStoreForTest();
    storage.clear();
    storage.setItem(CHC_STORAGE_KEY, "{broken-before-hydrate");
    const callsBeforeUnhydrated = storage.setItemCalls;
    expect(colorHarmonyActions.updateConfig("p_new", "l_new", { baseHueDeg: 200 }).ok).toBe(false);
    expect(storage.setItemCalls).toBe(callsBeforeUnhydrated);
    expect(getColorHarmonyStoreDebugState().storageCorrupted).toBe(true);

    resetColorHarmonyStoreForTest();
    storage.clear();
    const otherPayload = JSON.stringify({
      schema: CHC_STORAGE_SCHEMA,
      version: 1,
      entries: [
        {
          scopeKey: "p5:other|l5:layer",
          config: { ...createDefaultChcConfig(), baseHueDeg: 210 },
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
      ],
    });
    storage.setItem(CHC_STORAGE_KEY, otherPayload);
    expect(colorHarmonyActions.updateConfig("p_new", "l_new", { baseHueDeg: 100 }).ok).toBe(true);
    hydrateColorHarmonyFromStorage();
    expect(colorHarmonyActions.getSnapshot("other", "layer").config.baseHueDeg).toBe(210);
    expect(colorHarmonyActions.getSnapshot("p_new", "l_new").config.baseHueDeg).toBe(100);

    // Remaining 3-point rollback paths: undo / redo / clearScopeQuarantine
    expect(colorHarmonyActions.updateConfig("rb", "l1", { baseHueDeg: 70 }).ok).toBe(true);
    expect(colorHarmonyActions.updateConfig("rb", "l1", { baseHueDeg: 130 }).ok).toBe(true);
    storage.failNextSetItem = true;
    expect(colorHarmonyActions.undo("rb", "l1").ok).toBe(false);
    expect(colorHarmonyActions.getSnapshot("rb", "l1").config.baseHueDeg).toBe(130);
    expect(colorHarmonyActions.getSnapshot("rb", "l1").undoCount).toBe(2);
    expect(colorHarmonyActions.getSnapshot("rb", "l1").redoCount).toBe(0);
    expect(getColorHarmonyStoreDebugState().lastError).toBeNull();

    expect(colorHarmonyActions.undo("rb", "l1").ok).toBe(true);
    storage.readbackMismatchOnce = true;
    expect(colorHarmonyActions.redo("rb", "l1").ok).toBe(false);
    expect(colorHarmonyActions.getSnapshot("rb", "l1").config.baseHueDeg).toBe(70);
    expect(colorHarmonyActions.getSnapshot("rb", "l1").redoCount).toBe(1);
    expect(getColorHarmonyStoreDebugState().lastError).toBeNull();

    storage.setItem(
      CHC_STORAGE_KEY,
      JSON.stringify({
        schema: CHC_STORAGE_SCHEMA,
        version: 1,
        entries: [{ scopeKey: "p1:q|l1:l", __quarantined: true, raw: { bad: 1 }, reason: "bad" }],
      }),
    );
    hydrateColorHarmonyFromStorage();
    storage.failNextSetItem = true;
    expect(colorHarmonyActions.clearScopeQuarantine("q", "l").ok).toBe(false);
    expect(colorHarmonyActions.getSnapshot("q", "l").quarantined).toBe(true);
    expect(getColorHarmonyStoreDebugState().lastError).toBeNull();

    // True pre-write 4 MiB check: hydrate just under 4 MiB, then a new scope write exceeds 4 MiB
    const nearLimitPayload = JSON.stringify({
      schema: CHC_STORAGE_SCHEMA,
      version: 1,
      entries: [
        {
          scopeKey: "p4:huge|l4:huge",
          __quarantined: true,
          raw: "x".repeat(CHC_MAX_STORAGE_BYTES - 260),
          reason: "near-limit",
        },
      ],
    });
    expect(Buffer.byteLength(nearLimitPayload, "utf8")).toBeLessThan(CHC_MAX_STORAGE_BYTES);
    storage.setItem(CHC_STORAGE_KEY, nearLimitPayload);
    hydrateColorHarmonyFromStorage();
    expect(getColorHarmonyStoreDebugState().storageCorrupted).toBe(false);
    const setCallsBefore4M = storage.setItemCalls;
    const overWriteRes = colorHarmonyActions.updateConfig("extra_scope", "extra_layer", {
      baseHueDeg: 250,
    });
    expect(overWriteRes.ok).toBe(false);
    expect(storage.setItemCalls).toBe(setCallsBefore4M);
    expect(colorHarmonyActions.getSnapshot("extra_scope", "extra_layer").config.baseHueDeg).toBe(
      52,
    );
    expect(getColorHarmonyStoreDebugState().lastError).toBeNull();
  });

  it("6. 実 DOM + React 19 <StrictMode>: 初期折りたたみ0書込・破損可視解除・単一role=alert・LIFO Escape・FileReader・Confirm・Blob・Keyboard", async () => {
    const env = installDomEnv(storage);
    const container = env.doc.createElement("div");
    env.doc.body.appendChild(container);
    let root: Root | null = createRoot(container as unknown as Element);

    const renderPanel = async (
      props?: Partial<{ projectId: string; layerName: string; disabled: boolean }>,
    ) => {
      await act(async () => {
        must(root).render(
          React.createElement(
            StrictMode,
            null,
            React.createElement(ColorHarmonyCudStudioPanel, {
              projectId: props?.projectId ?? "projA",
              layerName: props?.layerName ?? "layer1",
              disabled: props?.disabled ?? false,
            }),
          ),
        );
      });
    };

    // Initial collapsed render triggers ZERO setItem writes
    await renderPanel();
    expect(storage.setItemCalls).toBe(0);
    expect(container.querySelector('[data-testid="chc-body"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Expand panel, verify drafts & onBlur commit/restore + scope switch reset
    const toggle = must(container.querySelector('[data-testid="chc-toggle"]'));
    await act(async () => {
      fireClick(toggle);
    });
    expect(container.querySelector('[data-testid="chc-body"]')).not.toBeNull();

    const hueInput = must(container.querySelector('[data-testid="chc-num-baseHueDeg"]'));
    await act(async () => {
      fireChange(hueInput, "0.");
    });
    expect(hueInput.value).toBe("0.");
    await act(async () => {
      fireChange(hueInput, "999");
      fireBlur(hueInput);
    });
    expect(hueInput.value).toBe("52"); // restored to valid prior value
    await act(async () => {
      fireChange(hueInput, "140");
      fireBlur(hueInput);
    });
    expect(colorHarmonyActions.getSnapshot("projA", "layer1").config.baseHueDeg).toBe(140);

    // Scope switch resets numeric drafts and closes modal
    await act(async () => {
      fireClick(must(container.querySelector('[data-testid="chc-reset-open"]')));
    });
    expect(container.querySelector('[data-testid="chc-confirm-dialog"]')).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await renderPanel({ projectId: "projB", layerName: "layer2" });
    expect(container.querySelector('[data-testid="chc-confirm-dialog"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(must(container.querySelector('[data-testid="chc-num-baseHueDeg"]')).value).toBe("52");

    // LIFO Escape: outer modal stays open when inner confirm dialog closes
    const outerClose = vi.fn();
    const unregOuter = registerModalEscapeHandler(outerClose);
    await act(async () => {
      fireClick(must(container.querySelector('[data-testid="chc-reset-open"]')));
    });
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(container.querySelector('[data-testid="chc-confirm-dialog"]')).toBeNull();
    expect(outerClose).not.toHaveBeenCalled();
    unregOuter();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Confirm double-click (two distinct nativeEvent objects) executes ONCE
    const callsBeforeReset = storage.setItemCalls;
    await act(async () => {
      fireClick(must(container.querySelector('[data-testid="chc-preset-anime_vivid_triad"]')));
    });
    const afterPreset = storage.setItemCalls;
    expect(afterPreset).toBe(callsBeforeReset + 1);
    await act(async () => {
      fireClick(must(container.querySelector('[data-testid="chc-reset-open"]')));
    });
    const okBtn = must(container.querySelector('[data-testid="chc-confirm-ok"]'));
    await act(async () => {
      fireClick(okBtn, { nativeEvent: { id: 1 } });
      fireClick(okBtn, { nativeEvent: { id: 2 } });
    });
    expect(storage.setItemCalls).toBe(afterPreset + 1);

    // Blob export 3-point validation: all 4 formats succeed + invalid blob URL fails without status notice
    for (const fmt of ["json", "csv", "md", "svg"] as const) {
      const btn = must(container.querySelector(`[data-testid="chc-export-${fmt}"]`));
      await act(async () => {
        fireClick(btn);
      });
      expect(container.querySelector('[data-testid="chc-status-notice"]')).not.toBeNull();
      expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0);
    }
    expect(env.createdUrls).toHaveLength(4);
    expect(env.revokedUrls).toHaveLength(4);

    env.setNextBlobUrl(() => "javascript:alert(1)");
    await act(async () => {
      fireClick(must(container.querySelector('[data-testid="chc-export-json"]')));
    });
    expect(container.querySelector('[data-testid="chc-status-notice"]')).toBeNull();
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);

    // FileReader: abort in-flight reader BEFORE 0B check and ignore late onload
    const fileInput = must(container.querySelector('[data-testid="chc-import-input"]'));
    await act(async () => {
      fireFileChange(fileInput, { name: "first.json", size: 100 });
    });
    expect(fileInput.value).toBe("");
    const firstReader = MockFileReader.instances[MockFileReader.instances.length - 1];
    await act(async () => {
      fireFileChange(fileInput, { name: "empty.json", size: 0 });
    });
    expect(firstReader.aborted).toBe(true);
    const validJson = (exportChcJson(createDefaultChcConfig()) as { ok: true; value: string })
      .value;
    await act(async () => {
      firstReader.triggerLoad(validJson);
    });
    expect(container.querySelector('[data-testid="chc-confirm-dialog"]')).toBeNull();

    // Button keyboard guard: IME / repeat / Ctrl+S / Alt+1 / Cmd+S do not trigger accidental block/activation
    expect(fireKeyDown(toggle, "Enter", { isComposing: true, keyCode: 229 }).defaultPrevented).toBe(
      true,
    );
    expect(fireKeyDown(toggle, " ", { repeat: true }).defaultPrevented).toBe(true);
    expect(fireKeyDown(toggle, "s", { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(fireKeyDown(toggle, "1", { altKey: true }).defaultPrevented).toBe(false);
    expect(fireKeyDown(toggle, "s", { metaKey: true }).defaultPrevented).toBe(false);

    // Collapse closes body-scoped modal; corrupted banner + clear modal stay visible while collapsed
    await act(async () => {
      fireClick(must(container.querySelector('[data-testid="chc-reset-open"]')));
    });
    await act(async () => {
      fireClick(toggle);
    });
    expect(container.querySelector('[data-testid="chc-confirm-dialog"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    storage.setItem(CHC_STORAGE_KEY, "{broken-json");
    await act(async () => {
      hydrateColorHarmonyFromStorage();
    });
    await renderPanel();
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    const openClearBtn = must(container.querySelector('[data-testid="chc-open-clear-corruption"]'));
    await act(async () => {
      fireClick(openClearBtn);
    });
    expect(container.querySelector('[data-testid="chc-confirm-dialog"]')).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // Failed clear rollback keeps alert + allows re-opening and succeeding
    storage.readbackMismatchOnce = true;
    await act(async () => {
      fireClick(must(container.querySelector('[data-testid="chc-confirm-ok"]')));
    });
    expect(getColorHarmonyStoreDebugState().storageCorrupted).toBe(true);
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    await act(async () => {
      fireClick(must(container.querySelector('[data-testid="chc-open-clear-corruption"]')));
    });
    await act(async () => {
      fireClick(must(container.querySelector('[data-testid="chc-confirm-ok"]')));
    });
    expect(getColorHarmonyStoreDebugState().storageCorrupted).toBe(false);
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(container.querySelector('[data-testid="chc-status-notice"]')).not.toBeNull();

    // Unmount cleans up Escape handler
    await act(async () => {
      must(root).unmount();
      root = null;
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
    // No window keydown listeners registered by studio
    expect(env.winListeners.get("keydown")?.length ?? 0).toBe(0);
  });
});
