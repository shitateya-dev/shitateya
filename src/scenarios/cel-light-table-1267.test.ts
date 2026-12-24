import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { CelLightTablePanel } from "../features/cel_timesheet/CelLightTablePanel";
import { CelTimesheetStudioModal } from "../features/cel_timesheet/CelTimesheetStudioModal";
import {
  buildFlipbookSequence,
  CEL_LIGHTTABLE_PACK_SCHEMA,
  CEL_LIGHTTABLE_STORAGE_KEY,
  CEL_LIGHTTABLE_STORE_SCHEMA,
  CEL_LIGHTTABLE_STORE_VERSION,
  CSV_UTF8_BOM,
  computeArcSnap,
  computeOnionOpacityPct,
  computeOnionSkinLayers,
  createDefaultLightTableProjectData,
  createDefaultOnionSkinSettings,
  exportLightTableCsv,
  exportLightTableMarkdown,
  exportLightTablePackJson,
  exportLightTableSvg,
  importLightTablePackJson,
  interpolateShortestRotationDeg,
  MAX_LT_JSON_DEPTH,
  MAX_LT_PACK_BYTES,
  MAX_LT_PACK_NODES,
  MAX_LT_PINS,
  MAX_LT_STORAGE_BYTES,
  scanSafeJsonRaw,
  scanStorageEnvelopeSafety,
  stripLocalPaths,
} from "../features/cel_timesheet/celLightTableEngine";
import {
  celLightTableActions,
  getCelLightTableSnapshot,
  MAX_LT_HISTORY,
} from "../features/cel_timesheet/celLightTableStore";
import {
  celTimesheetActions,
  getCelTimesheetState,
} from "../features/cel_timesheet/celTimesheetStore";

const REPO_ROOT = process.cwd();

// ---------------------------------------------------------------------------
// Zero-dependency React 19 createRoot + <StrictMode> DOM harness (node env)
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
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    if (!ref) return this.appendChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  contains(node: MiniNode | null): boolean {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: boolean | { capture?: boolean },
  ) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: boolean | { capture?: boolean },
  ) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((e) => e.fn === fn && e.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  getListenerCount(type: string): number {
    return (this.listeners.get(type) ?? []).length;
  }
  dispatchListeners(type: string, event: Record<string, unknown>, capture: boolean) {
    const list = (this.listeners.get(type) ?? []).slice();
    for (const entry of list) {
      if (entry.capture === capture) {
        entry.fn(event);
      }
    }
  }
  dispatchEvent(raw: Record<string, unknown>): boolean {
    const type = String(raw.type ?? "");
    let stopped = false;
    let defaultPrevented = false;
    const event: Record<string, unknown> & {
      preventDefault(): void;
      stopPropagation(): void;
      stopImmediatePropagation(): void;
    } = {
      ...raw,
      target: raw.target ?? this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        defaultPrevented = true;
        event.defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      stopImmediatePropagation() {
        stopped = true;
      },
    };
    const path: MiniNode[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    for (let i = path.length - 1; i >= 0 && !stopped; i -= 1) {
      event.currentTarget = path[i];
      path[i].dispatchListeners(type, event, true);
    }
    if (!stopped && raw.bubbles !== false) {
      for (let i = 0; i < path.length && !stopped; i += 1) {
        event.currentTarget = path[i];
        path[i].dispatchListeners(type, event, false);
      }
    } else if (!stopped) {
      event.currentTarget = this;
      this.dispatchListeners(type, event, false);
    }
    return !defaultPrevented;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(this.ownerDocument.createTextNode(v));
    }
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(data: string, doc: MiniDocument) {
    super(3, "#text", doc);
    this.data = data;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = v;
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(v: string) {
    this.data = v;
  }
}

class MiniComment extends MiniNode {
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
  value = "";
  checked = false;
  disabled = false;
  files: Array<{ size: number; name: string }> | null = null;
  href = "";
  download = "";
  clicked = 0;
  selected = false;

  get options(): MiniElement[] {
    return this.querySelectorAll("option");
  }

  constructor(tag: string, doc: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }
  setAttribute(name: string, val: unknown) {
    const s = String(val);
    this.attributes.set(name, s);
    if (name === "value") this.value = s;
    if (name === "disabled") this.disabled = true;
    if (name === "href") this.href = s;
    if (name === "download") this.download = s;
  }
  setAttributeNS(_ns: string | null, name: string, val: unknown) {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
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
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }
  click() {
    this.clicked += 1;
    if (this.disabled) return;
    this.dispatchEvent({ type: "click", bubbles: true, cancelable: true, button: 0 });
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const matches = (el: MiniElement): boolean => {
      const attrMatch = selector.match(/^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/);
      if (attrMatch) return el.getAttribute(attrMatch[1]) === attrMatch[2];
      const attrPresence = selector.match(/^\[([a-zA-Z0-9_-]+)\]$/);
      if (attrPresence) return el.hasAttribute(attrPresence[1]);
      return el.tagName === selector.toUpperCase();
    };
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (matches(child)) out.push(child);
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

class MiniDocument extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: Record<string, unknown> | null = null;
  hidden = false;
  nodeType = 9;

  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this, ns);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(String(text), this);
  }
  createComment(text: string): MiniComment {
    return new MiniComment(String(text), this);
  }
  createEvent() {
    return { initEvent() {} };
  }
  querySelectorAll(selector: string): MiniElement[] {
    return this.body.querySelectorAll(selector);
  }
  querySelector(selector: string): MiniElement | null {
    return this.body.querySelector(selector);
  }
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  failNextSet = false;
  corruptReadBackOnNth: number | null = null;
  getItemCalls = 0;
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    this.getItemCalls += 1;
    const val = this.map.get(key) ?? null;
    if (this.corruptReadBackOnNth !== null && this.getItemCalls === this.corruptReadBackOnNth) {
      this.corruptReadBackOnNth = null;
      return val !== null ? `${val}CORRUPT` : "CORRUPT";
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
    if (this.failNextSet) {
      this.failNextSet = false;
      throw new Error("QuotaExceededError");
    }
    this.map.set(key, String(value));
  }
}

function getReactEventProps(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  return key ? ((el as unknown as Record<string, Record<string, unknown>>)[key] ?? {}) : {};
}

function fireReactChange(el: MiniElement, value: string) {
  el.value = value;
  const props = getReactEventProps(el);
  const onChange = props.onChange as ((e: unknown) => void) | undefined;
  act(() => {
    onChange?.({ target: el, currentTarget: el });
  });
}

function fireReactFocus(el: MiniElement) {
  el.focus();
  const props = getReactEventProps(el);
  const onFocus = props.onFocus as ((e: unknown) => void) | undefined;
  act(() => {
    onFocus?.({ target: el, currentTarget: el });
  });
}

function fireReactBlur(el: MiniElement) {
  el.blur();
  const props = getReactEventProps(el);
  const onBlur = props.onBlur as ((e: unknown) => void) | undefined;
  act(() => {
    onBlur?.({ target: el, currentTarget: el });
  });
}

function fireReactClick(el: MiniElement) {
  const props = getReactEventProps(el);
  const onClick = props.onClick as ((e: unknown) => void) | undefined;
  act(() => {
    if (el.disabled) return;
    if (onClick)
      onClick({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} });
    else el.click();
  });
}

function fireReactKeyDown(el: MiniElement, init: Record<string, unknown>) {
  const props = getReactEventProps(el);
  const onKeyDown = props.onKeyDown as ((e: unknown) => void) | undefined;
  let prevented = false;
  let stopped = false;
  const ev = {
    key: "",
    repeat: false,
    isComposing: false,
    keyCode: 0,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...init,
    target: el,
    currentTarget: el,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
  };
  act(() => {
    onKeyDown?.(ev);
  });
  return { prevented, stopped };
}

function fireReactFileChange(el: MiniElement, file: { size: number; name: string }) {
  el.value = file.name;
  el.files = [file];
  const props = getReactEventProps(el);
  const onChange = props.onChange as ((e: unknown) => void) | undefined;
  act(() => {
    onChange?.({ target: el, currentTarget: el });
  });
}

// ---------------------------------------------------------------------------
// Global harness setup
// ---------------------------------------------------------------------------
let storage: MemoryStorage;
let doc: MiniDocument;
let rafCallbacks: Map<number, FrameRequestCallback>;
let nextRafId = 1;
let cancelledRafIds: number[];
let activeFileReaders: MockFileReader[];
let createdBlobUrls: string[];
let revokedBlobUrls: string[];
let throwOnAnchorClick = false;
const origGlobals = new Map<string, PropertyDescriptor | undefined>();

class MockFileReader {
  result: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;
  readStarted = false;
  constructor() {
    activeFileReaders.push(this);
  }
  readAsText(_file: unknown, _enc?: string) {
    this.readStarted = true;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  triggerLoad(text: string) {
    this.result = text;
    this.onload?.();
  }
  triggerError() {
    this.onerror?.();
  }
}

function installDomEnv() {
  const g = globalThis as Record<string, unknown>;
  const keys = [
    "IS_REACT_ACT_ENVIRONMENT",
    "localStorage",
    "document",
    "window",
    "HTMLElement",
    "HTMLIFrameElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "Element",
    "Node",
    "Text",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "FileReader",
    "navigator",
  ];
  for (const k of keys) {
    if (!origGlobals.has(k)) origGlobals.set(k, Object.getOwnPropertyDescriptor(g, k));
  }

  storage = new MemoryStorage();
  doc = new MiniDocument();
  rafCallbacks = new Map();
  cancelledRafIds = [];
  nextRafId = 1;
  activeFileReaders = [];
  createdBlobUrls = [];
  revokedBlobUrls = [];
  throwOnAnchorClick = false;

  class MiniIFrame extends MiniElement {}
  const win: Record<string, unknown> = {
    document: doc,
    localStorage: storage,
    event: undefined,
    HTMLElement: MiniElement,
    HTMLIFrameElement: MiniIFrame,
    HTMLInputElement: MiniElement,
    HTMLTextAreaElement: MiniElement,
    HTMLSelectElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
    Text: MiniText,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  doc.defaultView = win;

  const origCreateEl = doc.createElement.bind(doc);
  doc.createElement = (tag: string) => {
    const el = origCreateEl(tag);
    if (tag.toLowerCase() === "a") {
      const origClick = el.click.bind(el);
      el.click = () => {
        if (throwOnAnchorClick) throw new Error("download click boom");
        origClick();
      };
    }
    return el;
  };

  Object.defineProperty(g, "IS_REACT_ACT_ENVIRONMENT", {
    value: true,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, "localStorage", { value: storage, configurable: true, writable: true });
  Object.defineProperty(g, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(g, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(g, "HTMLElement", {
    value: MiniElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, "HTMLIFrameElement", {
    value: class MiniIFrame extends MiniElement {},
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, "HTMLInputElement", {
    value: MiniElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, "HTMLTextAreaElement", {
    value: MiniElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, "HTMLSelectElement", {
    value: MiniElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, "Element", { value: MiniElement, configurable: true, writable: true });
  Object.defineProperty(g, "Node", { value: MiniNode, configurable: true, writable: true });
  Object.defineProperty(g, "Text", { value: MiniText, configurable: true, writable: true });
  Object.defineProperty(g, "requestAnimationFrame", {
    value: (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, "cancelAnimationFrame", {
    value: (id: number) => {
      cancelledRafIds.push(id);
      rafCallbacks.delete(id);
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(g, "FileReader", {
    value: MockFileReader,
    configurable: true,
    writable: true,
  });

  vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
    const u = `blob:mock-${createdBlobUrls.length + 1}`;
    createdBlobUrls.push(u);
    return u;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((u: string) => {
    revokedBlobUrls.push(u);
  });
}

function restoreDomEnv() {
  vi.restoreAllMocks();
  const g = globalThis as Record<string, unknown>;
  for (const [k, desc] of origGlobals.entries()) {
    if (desc) Object.defineProperty(g, k, desc);
    else delete g[k];
  }
}

function flushRaf(timestamp: number) {
  const entries = Array.from(rafCallbacks.entries());
  rafCallbacks.clear();
  act(() => {
    for (const [, cb] of entries) cb(timestamp);
  });
}

function must<T>(value: T | null | undefined, label = "expected value"): T {
  if (value === null || value === undefined) {
    throw new Error(`Missing ${label}`);
  }
  return value;
}

function mountStrict(node: ReturnType<typeof createElement>): {
  root: Root;
  container: MiniElement;
} {
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as HTMLElement);
  act(() => {
    root.render(createElement(StrictMode, null, node));
  });
  return { root, container };
}

function unmountRoot(root: Root, container: MiniElement) {
  act(() => {
    root.unmount();
  });
  container.remove();
}

describe("Issue #1267: 2Dアニメ・ライトテーブル＆多段オニオンスキン＆パラパラめくり検品スタジオ", () => {
  beforeEach(() => {
    installDomEnv();
    celTimesheetActions.resetForTest();
    celLightTableActions.resetForTest();
  });

  afterEach(() => {
    vi.useRealTimers();
    restoreDomEnv();
  });

  it("S1: 多段オニオンスキン減衰（線形/指数）・原画抽出・ループ折り返し・前後色分け・非破壊", () => {
    // Verify exponential <= linear and monotonic decrease for all ranges 1..8 and d 1..range
    for (let range = 1; range <= 8; range += 1) {
      let prevLin = 101;
      let prevExp = 101;
      for (let d = 1; d <= range; d += 1) {
        const lin = computeOnionOpacityPct(d, range, 80, "linear");
        const exp = computeOnionOpacityPct(d, range, 80, "exponential");
        expect(exp).toBeLessThanOrEqual(lin);
        expect(lin).toBeLessThan(prevLin);
        expect(exp).toBeLessThan(prevExp);
        prevLin = lin;
        prevExp = exp;
      }
    }

    const sheetBefore = JSON.stringify(getCelTimesheetState().layers);
    const layers = getCelTimesheetState().layers;

    // Loop wrap OFF at frame 0 -> only next frames appear
    const noWrap = computeOnionSkinLayers(layers, 120, 0, {
      ...createDefaultOnionSkinSettings(),
      beforeCount: 2,
      afterCount: 2,
      loopWrap: false,
      tintEnabled: true,
    });
    expect(noWrap.every((s) => s.direction === "next")).toBe(true);
    expect(noWrap.map((s) => s.sourceFrame)).toEqual([2, 1]);

    // Loop wrap ON at frame 0 -> prev frames wrap to 119, 118
    const wrapped = computeOnionSkinLayers(layers, 120, 0, {
      ...createDefaultOnionSkinSettings(),
      beforeCount: 2,
      afterCount: 2,
      loopWrap: true,
      tintEnabled: false,
    });
    expect(wrapped.some((s) => s.sourceFrame === 119 && s.direction === "prev")).toBe(true);
    expect(wrapped.some((s) => s.sourceFrame === 118 && s.direction === "prev")).toBe(true);
    expect(wrapped.every((s) => s.tintRole === "neutral")).toBe(true);

    // Keyframes mode extracts only non-empty exposure start frames (e.g. frame 6, 10, 12 exist; frame 8, 9 skipped)
    const kfOnly = computeOnionSkinLayers(layers, 120, 10, {
      ...createDefaultOnionSkinSettings(),
      beforeCount: 5,
      afterCount: 3,
      filterMode: "keyframes",
    });
    expect(kfOnly.map((s) => s.sourceFrame).sort((a, b) => a - b)).toEqual([6, 12]);
    // Distance keeps real frame delta (|6-10| = 4)
    const kf6 = kfOnly.find((s) => s.sourceFrame === 6);
    expect(kf6?.distance).toBe(4);

    // Non-destructive guarantee
    expect(JSON.stringify(getCelTimesheetState().layers)).toBe(sheetBefore);
  });

  it("S2: ピン上限12・ロック保護・最短円弧中間軌跡スナップ(1/3,1/2,2/3)・一括リセット空Undo回避・削除確認モーダル", () => {
    const pid = "proj-s2";
    const sheetBefore = JSON.stringify(getCelTimesheetState().layers);

    // Shortest arc rotation across +-180° boundary
    expect(interpolateShortestRotationDeg(-170, 170, 0.5)).toBe(-180);
    expect(interpolateShortestRotationDeg(170, -170, 0.5)).toBe(180);
    expect(interpolateShortestRotationDeg(10, 50, 0.5)).toBe(30);

    const aRes = celLightTableActions.addPin(pid, {
      sourceFrame: 0,
      label: "原画A",
      totalFrames: 120,
    });
    const bRes = celLightTableActions.addPin(pid, {
      sourceFrame: 12,
      label: "原画B",
      totalFrames: 120,
    });
    expect(aRes.ok && bRes.ok).toBe(true);
    const idA = must(aRes.pinId, "pinA id");
    const idB = must(bRes.pinId, "pinB id");

    celLightTableActions.updatePin(pid, idA, {
      offsetX: -60,
      offsetY: 0,
      rotationDeg: -170,
      scalePct: 90,
    });
    celLightTableActions.updatePin(pid, idB, {
      offsetX: 60,
      offsetY: 30,
      rotationDeg: 170,
      scalePct: 120,
    });

    const snapHalf = computeArcSnap(
      getCelLightTableSnapshot(pid).pins[0],
      getCelLightTableSnapshot(pid).pins[1],
      0.5,
      120,
    );
    expect(snapHalf.ok).toBe(true);
    if (snapHalf.ok) {
      expect(snapHalf.data.sourceFrame).toBe(6);
      expect(snapHalf.data.offsetX).toBe(0);
      expect(snapHalf.data.offsetY).toBe(15);
      expect(snapHalf.data.scalePct).toBe(105);
      expect(Math.abs(snapHalf.data.rotationDeg)).toBe(180);
    }

    // Create 1/3, 1/2, 2/3 pins
    expect(
      celLightTableActions.createArcSnapPin(pid, {
        pinAId: idA,
        pinBId: idB,
        ratio: 1 / 3,
        totalFrames: 120,
      }).ok,
    ).toBe(true);
    expect(
      celLightTableActions.createArcSnapPin(pid, {
        pinAId: idA,
        pinBId: idB,
        ratio: 1 / 2,
        totalFrames: 120,
      }).ok,
    ).toBe(true);
    expect(
      celLightTableActions.createArcSnapPin(pid, {
        pinAId: idA,
        pinBId: idB,
        ratio: 2 / 3,
        totalFrames: 120,
      }).ok,
    ).toBe(true);

    // Same pin rejected
    expect(
      celLightTableActions.createArcSnapPin(pid, {
        pinAId: idA,
        pinBId: idA,
        ratio: 0.5,
        totalFrames: 120,
      }).ok,
    ).toBe(false);

    // Lock protection: locked pin blocks transform/label/delete, allows visible & lock toggle
    celLightTableActions.updatePin(pid, idA, { locked: true });
    expect(celLightTableActions.updatePin(pid, idA, { offsetX: 10 }).ok).toBe(false);
    expect(celLightTableActions.updatePin(pid, idA, { label: "変更" }).ok).toBe(false);
    expect(celLightTableActions.deletePin(pid, idA).ok).toBe(false);
    expect(celLightTableActions.updatePin(pid, idA, { visible: false }).ok).toBe(true);

    // Bulk reset skips locked pin A and preserves opacity/tint/visible
    const beforeReset = getCelLightTableSnapshot(pid).undoCount;
    const resetRes = celLightTableActions.resetAllTransforms(pid);
    expect(resetRes.ok).toBe(true);
    expect(resetRes.protectedCount).toBe(1);
    expect(getCelLightTableSnapshot(pid).undoCount).toBe(beforeReset + 1);
    expect(getCelLightTableSnapshot(pid).pins.find((p) => p.pinId === idA)?.offsetX).toBe(-60);
    expect(getCelLightTableSnapshot(pid).pins.find((p) => p.pinId === idB)?.offsetX).toBe(0);

    // Second reset with 0 changes must NOT push empty Undo entry!
    const undoAfterReset = getCelLightTableSnapshot(pid).undoCount;
    const noopReset = celLightTableActions.resetAllTransforms(pid);
    expect(noopReset.changedCount).toBe(0);
    expect(getCelLightTableSnapshot(pid).undoCount).toBe(undoAfterReset);

    // Max 12 pins enforcement
    while (getCelLightTableSnapshot(pid).pins.length < MAX_LT_PINS) {
      expect(celLightTableActions.addPin(pid, { sourceFrame: 2, totalFrames: 120 }).ok).toBe(true);
    }
    expect(celLightTableActions.addPin(pid, { sourceFrame: 3, totalFrames: 120 }).ok).toBe(false);
    expect(
      celLightTableActions.createArcSnapPin(pid, {
        pinAId: idA,
        pinBId: idB,
        ratio: 0.5,
        totalFrames: 120,
      }).ok,
    ).toBe(false);

    // Non-destructive guarantee against celTimesheetStore
    expect(JSON.stringify(getCelTimesheetState().layers)).toBe(sheetBefore);
  });

  it("S3: パラパラめくりシーケンス（往復/巡回・非表示除外・rAF・visibilitychange停止・アンマウント解放）", () => {
    const pid = "proj-flip";
    celLightTableActions.addPin(pid, { sourceFrame: 0, label: "A", totalFrames: 120 });
    const h = celLightTableActions.addPin(pid, {
      sourceFrame: 4,
      label: "Hidden",
      totalFrames: 120,
    });
    celLightTableActions.updatePin(pid, must(h.pinId, "hidden pin id"), { visible: false });
    celLightTableActions.addPin(pid, { sourceFrame: 12, label: "B", totalFrames: 120 });

    const pins = getCelLightTableSnapshot(pid).pins;
    const pingpong = buildFlipbookSequence(pins, 6, 120, "pingpong");
    expect(pingpong.map((s) => s.sourceFrame)).toEqual([0, 6, 12, 6]);
    const roll = buildFlipbookSequence(pins, 6, 120, "roll");
    expect(roll.map((s) => s.sourceFrame)).toEqual([0, 6, 12]);

    // Mount real React 19 + StrictMode panel and exercise rAF + visibilitychange
    const { root, container } = mountStrict(
      createElement(CelLightTablePanel, {
        projectId: pid,
        layers: getCelTimesheetState().layers,
        totalFrames: 120,
        currentSourceFrame: 6,
      }),
    );

    const frameBefore = getCelTimesheetState().currentFrame;
    const playBtn = must(
      container.querySelector('[data-testid="cel-lt-flip-play-btn"]'),
      "flip play button",
    );
    fireReactClick(playBtn);
    expect(rafCallbacks.size).toBeGreaterThan(0);

    // Simulate rAF ticks including large resume delta clamped to 250ms
    flushRaf(1000);
    flushRaf(5000); // > 250ms delta clamped -> advances at most 1 step
    expect(getCelTimesheetState().currentFrame).toBe(frameBefore); // never mutates sheet currentFrame!
    expect(container.querySelector('[data-testid="cel-lt-flip-hud"]')).not.toBeNull();

    // Hide document -> must immediately cancel rAF and stop playback
    doc.hidden = true;
    act(() => {
      doc.dispatchEvent({ type: "visibilitychange", bubbles: false });
    });
    expect(rafCallbacks.size).toBe(0);
    expect(cancelledRafIds.length).toBeGreaterThan(0);
    expect(doc.getListenerCount("visibilitychange")).toBe(0);

    // Start again and unmount -> listener & rAF must be cleaned up with zero leak
    doc.hidden = false;
    fireReactClick(playBtn);
    expect(rafCallbacks.size).toBeGreaterThan(0);
    unmountRoot(root, container);
    expect(rafCallbacks.size).toBe(0);
    expect(doc.getListenerCount("visibilitychange")).toBe(0);
  });

  it("S4: 50段Undo/Redo・未ハイドレート保護・3点ロールバック・上限分離(1MiB vs 4MiB)・作品単位破損隔離＆A->B->A維持", () => {
    // 1) 55 edits -> keeps 50 Undo entries
    const pid = "proj-hist";
    for (let i = 0; i < 55; i += 1) {
      celLightTableActions.updateSettings(pid, { baseOpacityPct: 20 + (i % 70) });
    }
    expect(getCelLightTableSnapshot(pid).undoCount).toBe(MAX_LT_HISTORY);
    for (let i = 0; i < 50; i += 1) {
      expect(celLightTableActions.undo(pid).ok).toBe(true);
    }
    expect(celLightTableActions.undo(pid).ok).toBe(false);
    expect(getCelLightTableSnapshot(pid).redoCount).toBe(MAX_LT_HISTORY);

    // 2) 3-point rollback on write exception AND read-back mismatch (including prevRaw === null)
    celLightTableActions.resetForTest();
    storage.failNextSet = true;
    expect(celLightTableActions.addPin("rb-null", { sourceFrame: 1, totalFrames: 120 }).ok).toBe(
      false,
    );
    expect(storage.getItem(CEL_LIGHTTABLE_STORAGE_KEY)).toBeNull();
    expect(getCelLightTableSnapshot("rb-null").pins.length).toBe(0);

    expect(celLightTableActions.addPin("rb-ok", { sourceFrame: 1, totalFrames: 120 }).ok).toBe(
      true,
    );
    const savedBefore = storage.getItem(CEL_LIGHTTABLE_STORAGE_KEY);
    // Corrupt the read-back getItem call (2nd getItem inside commitWithRollback: 1st is prevRaw, 2nd is readBack)
    storage.getItemCalls = 0;
    storage.corruptReadBackOnNth = 2;
    expect(celLightTableActions.addPin("rb-ok", { sourceFrame: 2, totalFrames: 120 }).ok).toBe(
      false,
    );
    expect(storage.getItem(CEL_LIGHTTABLE_STORAGE_KEY)).toBe(savedBefore);
    expect(getCelLightTableSnapshot("rb-ok").pins.length).toBe(1);

    // 3) Unhydrated write protection: seed storage while store is reset (unhydrated), then mutate project B -> project A preserved!
    celLightTableActions.resetForTest();
    const seededA = {
      ...createDefaultLightTableProjectData(),
      pins: [
        {
          pinId: "seed_1",
          sourceFrame: 3,
          label: "既存A",
          offsetX: 10,
          offsetY: 0,
          rotationDeg: 0,
          scalePct: 100,
          opacityPct: 70,
          tintRole: "prev" as const,
          visible: true,
          locked: false,
        },
      ],
      selectedPinId: "seed_1",
    };
    storage.setItem(
      CEL_LIGHTTABLE_STORAGE_KEY,
      JSON.stringify({
        schema: CEL_LIGHTTABLE_STORE_SCHEMA,
        version: CEL_LIGHTTABLE_STORE_VERSION,
        projects: { "proj-A": seededA },
      }),
    );
    expect(
      celLightTableActions.addPin("proj-B", { sourceFrame: 5, label: "新規B", totalFrames: 120 })
        .ok,
    ).toBe(true);
    expect(getCelLightTableSnapshot("proj-A").pins[0]?.label).toBe("既存A");
    expect(getCelLightTableSnapshot("proj-B").pins[0]?.label).toBe("新規B");

    // 4) Strict single-pack rejection vs combined storage 4 MiB allowance
    expect(
      scanSafeJsonRaw(`${JSON.stringify({ schema: CEL_LIGHTTABLE_PACK_SCHEMA })} trailing`).ok,
    ).toBe(false);
    expect(scanSafeJsonRaw(`[]`).ok).toBe(false);
    expect(scanSafeJsonRaw(`{"\\u005f_proto__":{}}`).ok).toBe(false);
    expect(scanSafeJsonRaw(`{"a":1,"\\u0061":2}`).ok).toBe(false);
    expect(scanSafeJsonRaw(`{"x":"\\uD800"}`).ok).toBe(false);
    expect(scanSafeJsonRaw(`{"x":"\uD800"}`).ok).toBe(false);
    expect(scanSafeJsonRaw(`{"x":"\u0007"}`).ok).toBe(false);
    expect(scanSafeJsonRaw(`{"x":1e999}`).ok).toBe(false);
    expect(
      scanSafeJsonRaw(`${"{".repeat(MAX_LT_JSON_DEPTH + 1)}${"}".repeat(MAX_LT_JSON_DEPTH + 1)}`)
        .ok,
    ).toBe(false);
    // Exact node limit 10,000 vs 10,001
    const okNodes = `{"a":[${Array.from({ length: MAX_LT_PACK_NODES - 2 }, () => "1").join(",")}]}`;
    const overNodes = `{"a":[${Array.from({ length: MAX_LT_PACK_NODES - 1 }, () => "1").join(",")}]}`;
    expect(scanSafeJsonRaw(okNodes).ok).toBe(true);
    expect(scanSafeJsonRaw(overNodes).ok).toBe(false);
    // Wrong schema / version rejected
    expect(
      importLightTablePackJson(
        JSON.stringify({
          schema: "wrong",
          version: 1,
          settings: createDefaultOnionSkinSettings(),
          pins: [],
        }),
      ).ok,
    ).toBe(false);
    expect(
      importLightTablePackJson(
        JSON.stringify({
          schema: CEL_LIGHTTABLE_PACK_SCHEMA,
          version: 2,
          settings: createDefaultOnionSkinSettings(),
          pins: [],
        }),
      ).ok,
    ).toBe(false);

    // Combined storage > 1 MiB and <= 4 MiB succeeds!
    const validSlice = JSON.stringify(seededA);
    const bigProjects: Record<string, string> = {};
    // Build envelope > 1.1 MiB with many clean projects using repeated 60-char labels? Keep under 100k nodes
    const paddedBase = createDefaultLightTableProjectData();
    const bigLabel = "あ".repeat(60); // 180 UTF-8 bytes
    const bigPins = Array.from({ length: 12 }, (_, idx) => ({
      pinId: `p_${idx}`,
      sourceFrame: idx,
      label: bigLabel,
      offsetX: 0,
      offsetY: 0,
      rotationDeg: 0,
      scalePct: 100,
      opacityPct: 70,
      tintRole: "prev" as const,
      visible: true,
      locked: false,
    }));
    const entryJson = JSON.stringify({ ...paddedBase, pins: bigPins, selectedPinId: "p_0" });
    const countNeeded = Math.ceil((MAX_LT_PACK_BYTES + 150_000) / entryJson.length);
    for (let i = 0; i < countNeeded; i += 1) {
      bigProjects[`p${i}`] = entryJson;
    }
    const bigRaw = `{"schema":"${CEL_LIGHTTABLE_STORE_SCHEMA}","version":1,"projects":{${Object.entries(
      bigProjects,
    )
      .map(([k, v]) => `"${k}":${v}`)
      .join(",")}}}`;
    expect(Buffer.byteLength(bigRaw, "utf8")).toBeGreaterThan(MAX_LT_PACK_BYTES);
    expect(Buffer.byteLength(bigRaw, "utf8")).toBeLessThan(MAX_LT_STORAGE_BYTES);
    expect(scanStorageEnvelopeSafety(bigRaw).envelopeOk).toBe(true);

    // Over 4 MiB rejected
    const tooBig = `${bigRaw}${" ".repeat(MAX_LT_STORAGE_BYTES - Buffer.byteLength(bigRaw, "utf8") + 10)}`;
    expect(scanStorageEnvelopeSafety(tooBig).envelopeOk).toBe(false);

    // 5) Direct pollution key / duplicate key under `projects` -> whole envelope quarantine
    const directPollutedRaw = `{"schema":"${CEL_LIGHTTABLE_STORE_SCHEMA}","version":1,"projects":{"__proto__":{},"good":${validSlice}}}`;
    expect(scanStorageEnvelopeSafety(directPollutedRaw).envelopeOk).toBe(false);
    const dupProjKeyRaw = `{"schema":"${CEL_LIGHTTABLE_STORE_SCHEMA}","version":1,"projects":{"good":${validSlice},"good":${validSlice}}}`;
    expect(scanStorageEnvelopeSafety(dupProjKeyRaw).envelopeOk).toBe(false);
    const unknownRootRaw = `{"schema":"${CEL_LIGHTTABLE_STORE_SCHEMA}","version":1,"extra":1,"projects":{"good":${validSlice}}}`;
    expect(scanStorageEnvelopeSafety(unknownRootRaw).envelopeOk).toBe(false);
    const emptyValRaw = `{"schema":"${CEL_LIGHTTABLE_STORE_SCHEMA}","version":1,"projects":{"bad":,"good":${validSlice}}}`;
    expect(scanStorageEnvelopeSafety(emptyValRaw).envelopeOk).toBe(false);

    // Valid emoji surrogate-pair projectId key must NOT be falsely quarantined!
    const emojiRaw = `{"schema":"${CEL_LIGHTTABLE_STORE_SCHEMA}","version":1,"projects":{"🎬案A":${validSlice}}}`;
    const emojiScan = scanStorageEnvelopeSafety(emojiRaw);
    expect(emojiScan.envelopeOk).toBe(true);
    expect(emojiScan.projects.get("🎬案A")?.valid).toBe(true);

    // Per-project corruption isolation: bad VALUE has duplicate inner key + raw control char;
    // writing clean sibling `good` preserves bad's EXACT verbatim raw slice (no silent repair / no drop / no __proto__ re-insert)!
    celLightTableActions.resetForTest();
    const badSliceVerbatim = `{"settings":{},"pins":[],"pins":[],"bad":"a\x07b","num":1e999}`;
    const isolatedRaw = `{"schema":"${CEL_LIGHTTABLE_STORE_SCHEMA}","version":1,"projects":{"bad":${badSliceVerbatim},"good":${validSlice}}}`;
    storage.setItem(CEL_LIGHTTABLE_STORAGE_KEY, isolatedRaw);

    // Read twice consecutively (must stay loadCorrupted: true!)
    expect(getCelLightTableSnapshot("bad").loadCorrupted).toBe(true);
    expect(getCelLightTableSnapshot("bad").loadCorrupted).toBe(true);
    expect(getCelLightTableSnapshot("good").loadCorrupted).toBe(false);
    expect(getCelLightTableSnapshot("good").pins[0]?.label).toBe("既存A");

    // Normal edit on bad rejected; normal edit on good succeeds without erasing/repairing bad!
    expect(celLightTableActions.addPin("bad", { sourceFrame: 1, totalFrames: 120 }).ok).toBe(false);
    expect(
      celLightTableActions.addPin("good", { sourceFrame: 7, label: "追加B", totalFrames: 120 }).ok,
    ).toBe(true);
    expect(getCelLightTableSnapshot("bad").loadCorrupted).toBe(true);
    const afterSiblingWrite = storage.getItem(CEL_LIGHTTABLE_STORAGE_KEY) ?? "";
    expect(afterSiblingWrite).toContain(`"bad":${badSliceVerbatim}`);
    expect(afterSiblingWrite).not.toContain('"__proto__"');

    // Resetting ONLY corrupted project `bad` recovers without pushing an empty Undo entry & preserves `good`!
    celLightTableActions.resetProject("bad");
    expect(getCelLightTableSnapshot("bad").loadCorrupted).toBe(false);
    expect(getCelLightTableSnapshot("bad").undoCount).toBe(0);
    expect(getCelLightTableSnapshot("good").pins.length).toBe(2);

    // Fast-path schema-corrupted project must also be preserved verbatim when a clean sibling writes!
    celLightTableActions.resetForTest();
    const schemaBadSlice = `{"settings":{"enabled":"broken"},"pins":[]}`;
    const fastPathIsolatedRaw = `{"schema":"${CEL_LIGHTTABLE_STORE_SCHEMA}","version":1,"projects":{"bad":${schemaBadSlice},"good":${validSlice}}}`;
    storage.setItem(CEL_LIGHTTABLE_STORAGE_KEY, fastPathIsolatedRaw);
    expect(getCelLightTableSnapshot("bad").loadCorrupted).toBe(true);
    expect(
      celLightTableActions.addPin("good", { sourceFrame: 8, label: "追加C", totalFrames: 120 }).ok,
    ).toBe(true);
    expect(getCelLightTableSnapshot("bad").loadCorrupted).toBe(true);
    expect(storage.getItem(CEL_LIGHTTABLE_STORAGE_KEY) ?? "").toContain(`"bad":${schemaBadSlice}`);

    // No-op updateSettings / updatePin must NOT push empty Undo or clear Redo!
    const preNoopUndo = getCelLightTableSnapshot("good").undoCount;
    celLightTableActions.updateSettings("good", {
      baseOpacityPct: getCelLightTableSnapshot("good").settings.baseOpacityPct,
    });
    expect(getCelLightTableSnapshot("good").undoCount).toBe(preNoopUndo);
    expect(celLightTableActions.undo("good").ok).toBe(true);
    expect(getCelLightTableSnapshot("good").redoCount).toBe(1);
    celLightTableActions.updateSettings("good", {
      baseOpacityPct: getCelLightTableSnapshot("good").settings.baseOpacityPct,
    });
    expect(getCelLightTableSnapshot("good").redoCount).toBe(1);

    // Re-seed corrupted `bad` for StrictMode single role="alert" + A->B->A test
    celLightTableActions.resetForTest();
    storage.setItem(CEL_LIGHTTABLE_STORAGE_KEY, isolatedRaw);

    // Mount StrictMode on bad -> single role="alert" rendered
    const { root, container } = mountStrict(
      createElement(CelLightTablePanel, {
        projectId: "bad",
        layers: getCelTimesheetState().layers,
        totalFrames: 120,
        currentSourceFrame: 0,
      }),
    );
    expect(container.querySelectorAll('[role="alert"]').length).toBe(1);
    // Switch bad -> good -> bad keeps bad corrupted & single alert
    act(() => {
      root.render(
        createElement(
          StrictMode,
          null,
          createElement(CelLightTablePanel, {
            projectId: "good",
            layers: getCelTimesheetState().layers,
            totalFrames: 120,
            currentSourceFrame: 0,
          }),
        ),
      );
    });
    expect(container.querySelectorAll('[role="alert"]').length).toBe(0);
    act(() => {
      root.render(
        createElement(
          StrictMode,
          null,
          createElement(CelLightTablePanel, {
            projectId: "bad",
            layers: getCelTimesheetState().layers,
            totalFrames: 120,
            currentSourceFrame: 0,
          }),
        ),
      );
    });
    expect(container.querySelectorAll('[role="alert"]').length).toBe(1);
    unmountRoot(root, container);
  });

  it("S5: JSON/CSV/Markdown/SVG 書き出し安全防御＆FileReader境界/abort/blob追跡解放", () => {
    // Path stripping keeps normal fractions & dates intact
    expect(stripLocalPaths("file://localhost/Users/alice/my scene.json 1/2 2026/12/24")).toBe(
      "[local-path] 1/2 2026/12/24",
    );
    expect(stripLocalPaths("file:///Users/alice/my pack.json 正面/引き 1/3")).toBe(
      "[local-path] 正面/引き 1/3",
    );
    expect(stripLocalPaths("参照: file:///Users/alice/my scene.json。確認済")).toBe(
      "参照: [local-path]。確認済",
    );
    expect(stripLocalPaths("\\\\server\\share\\dir\\file.json 確認済")).toBe("[local-path] 確認済");

    const data = {
      settings: createDefaultOnionSkinSettings(),
      pins: [
        {
          pinId: "p1",
          sourceFrame: 0,
          label: "\u00A0=CMD|' /C calc'!A0 file:///Users/a/b c.json 1/2",
          offsetX: -120,
          offsetY: Number.NaN, // non-finite guard test!
          rotationDeg: 15,
          scalePct: 100,
          opacityPct: 70,
          tintRole: "prev" as const,
          visible: true,
          locked: false,
        },
      ],
      selectedPinId: "p1",
    };
    const layers = getCelTimesheetState().layers;

    // CSV: single BOM, NBSP+formula neutralized, numeric negative column kept raw, non-finite empty
    const csv = exportLightTableCsv(data, layers, 120);
    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(csv.slice(1).includes(CSV_UTF8_BOM)).toBe(false);
    expect(csv).toContain(`"'\u00A0=CMD|`);
    expect(csv).toContain(",-120,"); // numeric column not prefixed with '
    expect(csv).not.toContain("NaN");
    expect(csv).not.toContain("/Users/");
    expect(csv).toContain("1/2");

    // Markdown: zero NaN leak, finite fallback "—", `<` escaped
    const md = exportLightTableMarkdown(
      { ...data, pins: [{ ...data.pins[0], label: "<script>alert(1)</script>" }] },
      layers,
      120,
      0,
    );
    expect(md).not.toContain("NaN");
    expect(md).not.toContain("/Users/");
    expect(md).not.toContain("<script>");
    expect(md).toContain("\\<script\\>");
    expect(md).toContain("—");

    // SVG: standalone HEX colors (no var(--...)), XML escaped, no NaN
    const svg = exportLightTableSvg(data, layers, 120, 0, null);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).not.toContain("var(--");
    expect(svg).not.toContain("NaN");
    expect(svg).not.toContain("/Users/");

    // JSON round-trip
    const pack = exportLightTablePackJson({ ...data, pins: [{ ...data.pins[0], offsetY: 12 }] });
    expect(importLightTablePackJson(pack).ok).toBe(true);

    // Mount panel and test FileReader boundary (1,048,576 allowed / 1,048,577 rejected), empty, abort, blob try/finally & unmount cleanup
    vi.useFakeTimers();
    const { root, container } = mountStrict(
      createElement(CelLightTablePanel, {
        projectId: "io-proj",
        layers,
        totalFrames: 120,
        currentSourceFrame: 0,
      }),
    );
    fireReactClick(
      must(container.querySelector('[data-testid="cel-lt-share-toggle"]'), "share toggle"),
    );
    const fileInput = must(
      container.querySelector('[data-testid="cel-lt-import-file"]'),
      "import file input",
    );

    // 1,048,577 rejected pre-read
    fireReactFileChange(fileInput, { size: MAX_LT_PACK_BYTES + 1, name: "big.json" });
    expect(activeFileReaders.length).toBe(0);
    expect(container.querySelectorAll('[role="alert"]').length).toBe(1);

    // 1,048,576 allowed -> starts FileReader
    fireReactFileChange(fileInput, { size: MAX_LT_PACK_BYTES, name: "exact.json" });
    expect(activeFileReaders.length).toBe(1);
    const reader1 = activeFileReaders[0];

    // Race / second import aborts first & ignores stale load
    fireReactFileChange(fileInput, { size: 100, name: "second.json" });
    expect(reader1.aborted).toBe(true);
    const reader2 = activeFileReaders[1];
    act(() => {
      reader1.triggerLoad(pack); // stale!
    });
    expect(getCelLightTableSnapshot("io-proj").pins.length).toBe(0);

    // Empty content rejected cleanly
    act(() => {
      reader2.triggerLoad("   ");
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("空");
    expect(fileInput.value).toBe("");

    // Toggle button closing share drawer MUST abort active FileReader!
    fireReactFileChange(fileInput, { size: 120, name: "toggle-abort.json" });
    const reader3 = activeFileReaders[2];
    fireReactClick(
      must(container.querySelector('[data-testid="cel-lt-share-toggle"]'), "share toggle close"),
    );
    expect(reader3.aborted).toBe(true);
    act(() => {
      reader3.triggerLoad(pack);
    });
    expect(getCelLightTableSnapshot("io-proj").pins.length).toBe(0);
    // Re-open share drawer for download tests
    fireReactClick(
      must(container.querySelector('[data-testid="cel-lt-share-toggle"]'), "share toggle reopen"),
    );

    // Blob download tracking + exception try/finally immediate revoke
    const dlBtn = must(container.querySelector('[data-testid="cel-lt-download-btn"]'), "dl btn");
    throwOnAnchorClick = true;
    fireReactClick(dlBtn);
    expect(createdBlobUrls.length).toBe(1);
    expect(revokedBlobUrls.length).toBe(1); // immediately revoked in finally!

    // Normal download revoked on unmount before 1000ms timer fires
    throwOnAnchorClick = false;
    fireReactClick(dlBtn);
    expect(createdBlobUrls.length).toBe(2);
    expect(revokedBlobUrls.length).toBe(1);
    unmountRoot(root, container);
    expect(revokedBlobUrls.length).toBe(2); // cleaned up on unmount!
  });

  it("S6: 3タブ配線・LIFO Escape・確認モーダル消失クリア・IME/repeat/alt/ctrlガード・テーマトークン静的検査", () => {
    const onClose = vi.fn();
    const { root, container } = mountStrict(
      createElement(CelTimesheetStudioModal, {
        open: true,
        onClose,
        projectId: "tab-proj",
      }),
    );

    // Switch to lighttable tab
    fireReactClick(
      must(container.querySelector('[data-testid="cel-tab-lighttable"]'), "lighttable tab"),
    );
    expect(container.querySelector('[data-testid="cel-lighttable-panel"]')).not.toBeNull();

    // Add pin via UI
    const labelInput = must(
      container.querySelector('[data-testid="cel-lt-pin-label-input"]'),
      "label input",
    );
    // Draft revert via Escape when focused
    fireReactFocus(labelInput);
    fireReactChange(labelInput, "途中入力");
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(labelInput.value).toBe("");
    expect(onClose).not.toHaveBeenCalled();

    // IME composition Enter must NOT submit
    fireReactFocus(labelInput);
    fireReactChange(labelInput, "IME原画");
    fireReactKeyDown(labelInput, { key: "Enter", isComposing: true });
    expect(getCelLightTableSnapshot("tab-proj").pins.length).toBe(0);
    // Repeat Enter must NOT submit
    fireReactKeyDown(labelInput, { key: "Enter", repeat: true });
    expect(getCelLightTableSnapshot("tab-proj").pins.length).toBe(0);
    // altKey / ctrlKey Enter must NOT submit
    fireReactKeyDown(labelInput, { key: "Enter", altKey: true });
    fireReactKeyDown(labelInput, { key: "Enter", ctrlKey: true });
    expect(getCelLightTableSnapshot("tab-proj").pins.length).toBe(0);
    // Normal Enter submits
    fireReactKeyDown(labelInput, { key: "Enter" });
    expect(getCelLightTableSnapshot("tab-proj").pins.length).toBe(1);
    const pinId = getCelLightTableSnapshot("tab-proj").pins[0].pinId;

    // Header Undo/Redo operates ONLY on lighttable state
    expect(getCelTimesheetState().undoCount).toBe(0);
    fireReactClick(must(container.querySelector('[data-testid="cel-undo-btn"]'), "undo btn"));
    expect(getCelLightTableSnapshot("tab-proj").pins.length).toBe(0);
    fireReactClick(must(container.querySelector('[data-testid="cel-redo-btn"]'), "redo btn"));
    expect(getCelLightTableSnapshot("tab-proj").pins.length).toBe(1);

    // Open share drawer + delete confirm -> LIFO Escape closes confirm -> share -> modal
    fireReactClick(
      must(container.querySelector('[data-testid="cel-lt-share-toggle"]'), "share toggle"),
    );
    fireReactClick(
      must(container.querySelector(`[data-testid="cel-lt-pin-del-${pinId}"]`), "del btn"),
    );
    expect(container.querySelector('[data-testid="cel-lt-delete-confirm"]')).not.toBeNull();

    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(container.querySelector('[data-testid="cel-lt-delete-confirm"]')).toBeNull();
    expect(container.querySelector('[data-testid="cel-lt-share-drawer"]')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(container.querySelector('[data-testid="cel-lt-share-drawer"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Open delete confirm, lock pin externally, confirm -> modal closes & alert is visible
    fireReactClick(
      must(container.querySelector(`[data-testid="cel-lt-pin-del-${pinId}"]`), "del btn lock"),
    );
    expect(container.querySelector('[data-testid="cel-lt-delete-confirm"]')).not.toBeNull();
    act(() => {
      celLightTableActions.updatePin("tab-proj", pinId, { locked: true });
    });
    fireReactClick(
      must(container.querySelector('[data-testid="cel-lt-delete-confirm-btn"]'), "del confirm btn"),
    );
    expect(container.querySelector('[data-testid="cel-lt-delete-confirm"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("ロック");
    act(() => {
      celLightTableActions.updatePin("tab-proj", pinId, { locked: false });
    });

    // Focus then blur releases activeDraftField Escape layer immediately
    fireReactFocus(labelInput);
    fireReactBlur(labelInput);

    // Open delete confirm, then delete pin externally -> confirm modal auto-clears!
    fireReactClick(
      must(container.querySelector(`[data-testid="cel-lt-pin-del-${pinId}"]`), "del btn 2"),
    );
    expect(container.querySelector('[data-testid="cel-lt-delete-confirm"]')).not.toBeNull();
    act(() => {
      celLightTableActions.deletePin("tab-proj", pinId);
    });
    expect(container.querySelector('[data-testid="cel-lt-delete-confirm"]')).toBeNull();

    // Since labelInput already blurred, the VERY NEXT Escape closes parent modal directly!
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    unmountRoot(root, container);
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Theme token static check on CelLightTablePanel.tsx
    const themeCss = readFileSync(resolve(REPO_ROOT, "src/styles/theme.css"), "utf-8");
    const panelSrc = readFileSync(
      resolve(REPO_ROOT, "src/features/cel_timesheet/CelLightTablePanel.tsx"),
      "utf-8",
    );
    const definedVars = new Set(
      Array.from(themeCss.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g), (m) => m[1]),
    );
    const usedVars = new Set(
      Array.from(panelSrc.matchAll(/var\((--[a-zA-Z0-9-]+)\)/g), (m) => m[1]),
    );
    for (const v of usedVars) {
      expect(definedVars.has(v), `Undefined CSS var: ${v}`).toBe(true);
    }
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toContain("rgba(");
    expect(panelSrc).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
  });
});
