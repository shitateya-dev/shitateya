import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  handleStudioPriorityShortcutKeyDown,
  hasActiveModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  BIBLE_VERSIONS_STORAGE_KEY,
  BibleVersionPanel,
  bibleVersionActions,
  createEmptyBibleVersionDocument,
  createEmptyShotCastingDocument,
  createEntryRevision,
  ensureBaselineRevision,
  getBibleVersionState,
  getWorldGraphMapState,
  registerEpisodeAdoption,
  shotCastingActions,
  type WorldBibleContext,
  type WorldBibleEntry,
  WorldStageMapPanel,
  worldGraphMapActions,
} from "../features/bible";
import { exportBibleVersionJson } from "../features/bible/bibleVersionExport";
import type { AssetLibraryEntryDto_Serialize } from "../generated/bindings";

const REPO_ROOT = process.cwd();
const MAP_PANEL_SRC_PATH = resolve(REPO_ROOT, "src/features/bible/WorldStageMapPanel.tsx");
const VER_PANEL_SRC_PATH = resolve(REPO_ROOT, "src/features/bible/BibleVersionPanel.tsx");

// ---------------------------------------------------------------------------
// Minimal React 19 createRoot + act DOM harness (zero external deps)
// ---------------------------------------------------------------------------
interface ListenerEntry {
  fn: (ev: unknown) => void;
  capture: boolean;
}

class TestNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: TestDocument | null;
  parentNode: TestNode | null = null;
  childNodes: TestNode[] = [];
  private listeners = new Map<string, ListenerEntry[]>();

  constructor(nodeType: number, nodeName: string, doc: TestDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }
  get firstChild(): TestNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): TestNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): TestNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  get previousSibling(): TestNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }
  appendChild<T extends TestNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild<T extends TestNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  insertBefore<T extends TestNode>(node: T, before: TestNode | null): T {
    if (!before) return this.appendChild(node);
    if (node.parentNode) node.parentNode.removeChild(node);
    const idx = this.childNodes.indexOf(before);
    if (idx < 0) return this.appendChild(node);
    node.parentNode = this;
    this.childNodes.splice(idx, 0, node);
    return node;
  }
  contains(other: TestNode | null): boolean {
    let cur: TestNode | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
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
    opt?: boolean | EventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchListeners(type: string, ev: TestEvent, capturePhase: boolean): boolean {
    const list = this.listeners.get(type);
    if (!list) return false;
    let stoppedImmediate = false;
    for (const entry of [...list]) {
      if (entry.capture !== capturePhase) continue;
      entry.fn(ev);
      if (ev.immediateStopped) {
        stoppedImmediate = true;
        break;
      }
    }
    return stoppedImmediate;
  }
  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(new TestText(String(v), this.ownerDocument));
  }
}

class TestText extends TestNode {
  nodeValue: string;
  constructor(text: string, doc: TestDocument | null) {
    super(3, "#text", doc);
    this.nodeValue = text;
  }
  get data(): string {
    return this.nodeValue;
  }
  set data(v: string) {
    this.nodeValue = v;
  }
  override get textContent(): string {
    return this.nodeValue;
  }
  override set textContent(v: string) {
    this.nodeValue = v;
  }
}

class TestComment extends TestNode {
  data: string;
  constructor(data: string, doc: TestDocument | null) {
    super(8, "#comment", doc);
    this.data = data;
  }
  override get textContent(): string {
    return "";
  }
}

class TestEvent {
  type: string;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented = false;
  propagationStopped = false;
  immediateStopped = false;
  target: TestNode | null = null;
  currentTarget: unknown = null;
  key = "";
  code = "";
  repeat = false;
  isComposing = false;
  keyCode = 0;
  metaKey = false;
  ctrlKey = false;
  shiftKey = false;
  altKey = false;
  clientX = 0;
  clientY = 0;
  nativeEvent?: TestEvent;

  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
    Object.assign(this, init);
  }
  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }
  stopPropagation() {
    this.propagationStopped = true;
  }
  stopImmediatePropagation() {
    this.immediateStopped = true;
    this.propagationStopped = true;
  }
}

function getReactProps(el: TestElement): Record<string, unknown> | null {
  for (const key of Object.keys(el)) {
    if (key.startsWith("__reactProps$")) {
      return (el as unknown as Record<string, Record<string, unknown>>)[key] ?? null;
    }
  }
  return null;
}

function fireReactProp(el: TestElement, propName: string, ev: TestEvent) {
  const props = getReactProps(el);
  const fn = props?.[propName];
  if (typeof fn === "function") {
    ev.target = el;
    ev.currentTarget = el;
    ev.nativeEvent = ev;
    (fn as (e: unknown) => void)(ev);
  }
}

class TestElement extends TestNode {
  tagName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  disabled = false;
  checked = false;
  type = "";
  src = "";
  files: File[] | null = null;
  private _value = "";

  constructor(tag: string, doc: TestDocument | null) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
  }
  get value(): string {
    return this._value;
  }
  set value(v: string) {
    this._value = String(v);
  }
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(v: string) {
    this.attributes.set("class", String(v));
  }
  get id(): string {
    return this.attributes.get("id") ?? "";
  }
  set id(v: string) {
    this.attributes.set("id", String(v));
  }
  get options(): TestElement[] {
    return this.querySelectorAll("option");
  }
  get children(): TestElement[] {
    return this.childNodes.filter((c): c is TestElement => c instanceof TestElement);
  }
  getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
  }
  setAttributeNS(_ns: string | null, name: string, value: string) {
    this.setAttribute(name, value);
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 780, bottom: 480, width: 780, height: 480, x: 0, y: 0 };
  }
  setAttribute(name: string, value: string) {
    const k = name.toLowerCase();
    const str = String(value);
    this.attributes.set(k, str);
    if (k === "id") this.id = str;
    if (k === "class") this.className = str;
    if (k === "type") this.type = str;
    if (k === "src") this.src = str;
    if (k === "disabled") this.disabled = true;
    if (k === "checked") this.checked = true;
    if (k === "value") this._value = str;
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }
  removeAttribute(name: string) {
    const k = name.toLowerCase();
    this.attributes.delete(k);
    if (k === "disabled") this.disabled = false;
  }
  focus() {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
    fireReactProp(this, "onBlur", new TestEvent("blur", { bubbles: false, cancelable: false }));
  }
  click() {
    if (this.disabled) return;
    fireReactProp(this, "onClick", new TestEvent("click", { bubbles: true, cancelable: true }));
  }
  dispatchEvent(ev: TestEvent): boolean {
    ev.target = this;
    const path: TestNode[] = [];
    let cur: TestNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    const win = this.ownerDocument?.defaultView;
    if (win) {
      ev.currentTarget = win;
      if (win.dispatchListeners(ev.type, ev, true)) return !ev.defaultPrevented;
    }
    for (let i = path.length - 1; i >= 0; i -= 1) {
      const node = path[i];
      if (!node) continue;
      ev.currentTarget = node;
      if (node.dispatchListeners(ev.type, ev, true)) return !ev.defaultPrevented;
      if (ev.propagationStopped) return !ev.defaultPrevented;
    }
    for (let i = 0; i < path.length; i += 1) {
      const node = path[i];
      if (!node) continue;
      ev.currentTarget = node;
      if (node.dispatchListeners(ev.type, ev, false)) return !ev.defaultPrevented;
      if (ev.propagationStopped || (!ev.bubbles && i === 0)) return !ev.defaultPrevented;
    }
    if (win && ev.bubbles) {
      ev.currentTarget = win;
      win.dispatchListeners(ev.type, ev, false);
    }
    if (!ev.immediateStopped && !ev.propagationStopped) {
      if (ev.type === "keydown") {
        fireReactProp(this, "onKeyDown", ev);
      } else if (ev.type === "error") {
        fireReactProp(this, "onError", ev);
      } else if (ev.type === "pointercancel") {
        fireReactProp(this, "onPointerCancel", ev);
      } else if (ev.type === "pointerdown") {
        fireReactProp(this, "onPointerDown", ev);
      } else if (ev.type === "pointermove") {
        fireReactProp(this, "onPointerMove", ev);
      } else if (ev.type === "pointerup") {
        fireReactProp(this, "onPointerUp", ev);
      }
    }
    return !ev.defaultPrevented;
  }
  matches(selector: string): boolean {
    const trimmed = selector.trim();
    if (trimmed.includes("[")) {
      const m = trimmed.match(/^([a-z0-9_-]*)\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
      if (m) {
        const [, tag, attr, val] = m;
        if (tag && this.tagName !== tag.toUpperCase()) return false;
        if (!this.hasAttribute(attr)) return false;
        if (val !== undefined && this.getAttribute(attr) !== val) return false;
        return true;
      }
    }
    if (trimmed.startsWith("#")) return this.id === trimmed.slice(1);
    return this.tagName === trimmed.toUpperCase();
  }
  querySelectorAll(selector: string): TestElement[] {
    const out: TestElement[] = [];
    const walk = (node: TestNode) => {
      for (const child of node.childNodes) {
        if (child instanceof TestElement) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): TestElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class TestWindow {
  HTMLIFrameElement = class {};
  HTMLElement = TestElement;
  setTimeout = (...args: Parameters<typeof globalThis.setTimeout>) =>
    globalThis.setTimeout(...args);
  clearTimeout = (...args: Parameters<typeof globalThis.clearTimeout>) =>
    globalThis.clearTimeout(...args);
  private listeners = new Map<string, ListenerEntry[]>();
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
    opt?: boolean | EventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchListeners(type: string, ev: TestEvent, capturePhase: boolean): boolean {
    const list = this.listeners.get(type);
    if (!list) return false;
    for (const entry of [...list]) {
      if (entry.capture !== capturePhase) continue;
      entry.fn(ev);
      if (ev.immediateStopped) return true;
    }
    return false;
  }
  dispatchEvent(ev: TestEvent): boolean {
    ev.currentTarget = this;
    this.dispatchListeners(ev.type, ev, true);
    if (!ev.immediateStopped) {
      this.dispatchListeners(ev.type, ev, false);
    }
    return !ev.defaultPrevented;
  }
}

class TestDocument extends TestNode {
  defaultView: TestWindow;
  documentElement: TestElement;
  head: TestElement;
  body: TestElement;
  activeElement: TestElement;

  constructor(win: TestWindow) {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.defaultView = win;
    this.documentElement = new TestElement("html", this);
    this.head = new TestElement("head", this);
    this.body = new TestElement("body", this);
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }
  createElement(tag: string): TestElement {
    return new TestElement(tag, this);
  }
  createElementNS(_ns: string, tag: string): TestElement {
    return new TestElement(tag, this);
  }
  createTextNode(text: string): TestText {
    return new TestText(text, this);
  }
  createComment(data: string): TestComment {
    return new TestComment(data, this);
  }
  querySelector(selector: string): TestElement | null {
    return this.body.querySelector(selector);
  }
  querySelectorAll(selector: string): TestElement[] {
    return this.body.querySelectorAll(selector);
  }
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  failSetItem: Error | null = null;
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.failSetItem) throw this.failSetItem;
    this.map.set(key, String(value));
  }
}

class FakeFileReader {
  static instances: FakeFileReader[] = [];
  static throwOnRead: Error | null = null;
  onload: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onabort: ((ev: unknown) => void) | null = null;
  result: string | ArrayBuffer | null = null;
  aborted = false;
  readStarted = false;

  constructor() {
    FakeFileReader.instances.push(this);
  }
  readAsDataURL(_blob: Blob) {
    if (FakeFileReader.throwOnRead) throw FakeFileReader.throwOnRead;
    this.readStarted = true;
  }
  abort() {
    this.aborted = true;
    this.onabort?.({ type: "abort" });
  }
  triggerLoad(result: string | ArrayBuffer | null) {
    this.result = result;
    this.onload?.({ type: "load" });
  }
  triggerError() {
    this.onerror?.({ type: "error" });
  }
  triggerUnexpectedAbort() {
    this.onabort?.({ type: "abort" });
  }
}

function setInputValue(el: TestElement, value: string) {
  el.value = value;
  const ev = new TestEvent("change", { bubbles: true, cancelable: true });
  fireReactProp(el, "onChange", ev);
}

function pressKey(el: TestElement, init: Record<string, unknown>) {
  const ev = new TestEvent("keydown", { bubbles: true, cancelable: true, ...init });
  ev.target = el;
  const win = el.ownerDocument?.defaultView;
  if (win) {
    ev.currentTarget = win;
    win.dispatchListeners("keydown", ev, true);
    if (ev.immediateStopped) return ev;
  }
  if (!ev.propagationStopped) {
    fireReactProp(el, "onKeyDown", ev);
  }
  if (win && ev.bubbles && !ev.immediateStopped && !ev.propagationStopped) {
    ev.currentTarget = win;
    win.dispatchListeners("keydown", ev, false);
  }
  return ev;
}

function makeFakeStudioController(): StudioStateController {
  return {
    exportModalOpen: false,
    setExportModalOpen: vi.fn(),
    workspace: "photo",
    activeStudioMode: "bible",
    isDirty: false,
    project: null,
    saveCurrentProject: vi.fn(),
    openExistingProject: vi.fn(),
    switchWorkspace: vi.fn(),
  } as unknown as StudioStateController;
}

function makeAsset(id: string, title: string): AssetLibraryEntryDto_Serialize {
  return {
    id,
    kind: "image",
    title,
    sourcePath: `assets/${id}.png`,
    tags: [],
    styleSummary: "",
    qualityNotes: "",
    rating: 4,
    createdAtIso: "2026-12-23T00:00:00.000Z",
    updatedAtIso: "2026-12-23T00:00:00.000Z",
  } as unknown as AssetLibraryEntryDto_Serialize;
}

function makeLocationEntry(
  entryId: string,
  title: string,
  overrides: Partial<WorldBibleEntry> = {},
): WorldBibleEntry {
  return {
    entryId,
    scope: "project",
    kind: "location",
    title,
    disambiguationTag: "",
    seriesId: null,
    sharedScopeId: null,
    projectId: "proj_a",
    summary: "海沿いの街角",
    rules: ["夜撮影は照明必須"],
    details: "詳細",
    tags: [],
    linkedSamples: [],
    createdAtIso: "2026-12-23T00:00:00.000Z",
    updatedAtIso: "2026-12-23T00:00:00.000Z",
    ...overrides,
  };
}

function makeCostumeEntry(
  entryId: string,
  title: string,
  overrides: Partial<WorldBibleEntry> = {},
): WorldBibleEntry {
  return {
    entryId,
    scope: "series",
    kind: "costume",
    title,
    disambiguationTag: "標準",
    seriesId: "ser_1",
    sharedScopeId: "shared_1",
    projectId: "proj_a",
    summary: "紺色のジャケット",
    rules: ["ボタンは金色"],
    details: "基本衣装",
    tags: [],
    linkedSamples: [],
    createdAtIso: "2026-12-23T00:00:00.000Z",
    updatedAtIso: "2026-12-23T00:00:00.000Z",
    ...overrides,
  };
}

const CTX_A: WorldBibleContext = {
  projectId: "proj_a",
  projectTitle: "作品A",
  seriesId: "ser_1",
  seriesTitle: "シリーズ1",
  sharedScopeId: undefined,
  episodeId: "ep_1",
  episodeTitle: "第1話",
  episodeNumber: 1,
};

const CTX_A_NULL_SCOPE: WorldBibleContext = {
  ...CTX_A,
  sharedScopeId: null,
};

const CTX_A_STR_SCOPE: WorldBibleContext = {
  ...CTX_A,
  sharedScopeId: "shared_x",
};

const CTX_B: WorldBibleContext = {
  projectId: "proj_b",
  projectTitle: "作品B",
  seriesId: "ser_2",
  seriesTitle: "シリーズ2",
  sharedScopeId: "shared_2",
  episodeId: "ep_2",
  episodeTitle: "第2話",
  episodeNumber: 2,
};

describe("Issue #1149: 舞台地図画面と設定資料・版管理画面 QA シナリオ", () => {
  let win: TestWindow;
  let doc: TestDocument;
  let container: TestElement;
  let root: Root | null = null;
  let storage: MemoryStorage;
  let errorLogs: string[];
  let warnLogs: string[];
  let origWindow: unknown;
  let origDocument: unknown;
  let origHTMLElement: unknown;
  let origLocalStorage: unknown;
  let origFileReader: unknown;
  let origNavigator: unknown;
  let origActEnv: unknown;
  let errSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    origWindow = (globalThis as Record<string, unknown>).window;
    origDocument = (globalThis as Record<string, unknown>).document;
    origHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
    origLocalStorage = (globalThis as Record<string, unknown>).localStorage;
    origFileReader = (globalThis as Record<string, unknown>).FileReader;
    origNavigator = (globalThis as Record<string, unknown>).navigator;
    origActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

    win = new TestWindow();
    doc = new TestDocument(win);
    container = doc.createElement("div");
    doc.body.appendChild(container);
    storage = new MemoryStorage();

    FakeFileReader.instances = [];
    FakeFileReader.throwOnRead = null;

    Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
    Object.defineProperty(globalThis, "document", {
      value: doc,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "HTMLElement", {
      value: TestElement,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "FileReader", {
      value: FakeFileReader,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: {},
      configurable: true,
      writable: true,
    });
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

    errorLogs = [];
    warnLogs = [];
    errSpy = vi.spyOn(console, "error").mockImplementation((...args) => {
      errorLogs.push(args.map(String).join(" "));
    });
    warnSpy = vi.spyOn(console, "warn").mockImplementation((...args) => {
      warnLogs.push(args.map(String).join(" "));
    });

    worldGraphMapActions.resetAllForTests();
    bibleVersionActions.resetAllForTests();
    shotCastingActions.resetAllForTests();
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    vi.useRealTimers();
    errSpy.mockRestore();
    warnSpy.mockRestore();

    const restore = (key: string, val: unknown) => {
      if (val === undefined) {
        delete (globalThis as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
      }
    };
    restore("window", origWindow);
    restore("document", origDocument);
    restore("HTMLElement", origHTMLElement);
    restore("localStorage", origLocalStorage);
    restore("FileReader", origFileReader);
    restore("navigator", origNavigator);
    restore("IS_REACT_ACT_ENVIRONMENT", origActEnv);

    // Anti-false-green checks across EVERY test case
    const allLogs = [...errorLogs, ...warnLogs].join("\n");
    expect(allLogs, `Unexpected act warning:\n${allLogs}`).not.toMatch(/not wrapped in act/i);
    expect(allLogs, `Duplicate React key warning:\n${allLogs}`).not.toMatch(/same key/i);
    expect(errorLogs, `Unexpected console.error:\n${errorLogs.join("\n")}`).toEqual([]);
    expect(warnLogs, `Unexpected console.warn:\n${warnLogs.join("\n")}`).toEqual([]);
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  function mount(node: ReturnType<typeof createElement>) {
    if (!root) {
      root = createRoot(container as unknown as HTMLElement);
    }
    act(() => {
      root?.render(node);
    });
  }

  function installStudioCaptureEscape() {
    const studio = makeFakeStudioController();
    const handler = (ev: unknown) => {
      handleStudioPriorityShortcutKeyDown(ev as KeyboardEvent, studio);
    };
    win.addEventListener("keydown", handler, true);
    return handler;
  }

  function mountMapPanel(props: Partial<Parameters<typeof WorldStageMapPanel>[0]> = {}) {
    const context = props.context ?? CTX_A;
    act(() => {
      worldGraphMapActions.syncContext(context);
    });
    const locA = makeLocationEntry("loc_a", "旧港の石畳");
    const locB = makeLocationEntry("loc_b", "赤レンガ倉庫");
    const baseProps: Parameters<typeof WorldStageMapPanel>[0] = {
      context,
      visibleEntries: [locA, locB],
      libraryEntries: [],
      castingDocument: createEmptyShotCastingDocument(),
      resolveAssetThumbUrl: () => "",
      onOpenLibraryAsset: vi.fn(),
      onJumpToArticle: vi.fn(),
      onJumpToGraphNode: vi.fn(),
      onJumpToCastingCut: vi.fn(),
      onJumpToCastingScene: vi.fn(),
      onCreateEntry: vi.fn(),
      ...props,
    };
    mount(createElement(WorldStageMapPanel, baseProps));
    return baseProps;
  }

  function mountVersionPanel(props: Partial<Parameters<typeof BibleVersionPanel>[0]> = {}) {
    const context = props.context ?? CTX_A;
    act(() => {
      bibleVersionActions.syncContext(context);
    });
    const entryA = makeCostumeEntry("ent_a", "主人公の衣装");
    const entryB = makeCostumeEntry("ent_b", "王家の紋章");
    const baseProps: Parameters<typeof BibleVersionPanel>[0] = {
      context,
      entries: [entryA, entryB],
      selectedEntry: entryA,
      libraryEntries: [],
      resolveAssetThumbUrl: () => "",
      onSelectEntry: vi.fn(),
      ...props,
    };
    mount(createElement(BibleVersionPanel, baseProps));
    return baseProps;
  }

  // -------------------------------------------------------------------------
  // シナリオ 1：静的スタイル衛生・トークン・disabled border 予約・select
  // -------------------------------------------------------------------------
  it("シナリオ 1: 両画面ファイルが端数フォント・brightnessホバー・固定色・半透明disabled・maxLengthを持たない", () => {
    for (const filePath of [MAP_PANEL_SRC_PATH, VER_PANEL_SRC_PATH]) {
      const src = readFileSync(filePath, "utf8");
      // No fractional or <10px text size classes
      const textSizes = Array.from(src.matchAll(/text-\[([0-9]+(?:\.[0-9]+)?)px\]/g));
      for (const m of textSizes) {
        const val = Number(m[1]);
        expect(val, `${filePath} tiny/fractional ${m[0]}`).toBeGreaterThanOrEqual(10);
        expect(Number.isInteger(val), `${filePath} fractional ${m[0]}`).toBe(true);
      }
      expect(src).not.toMatch(/brightness-/);
      expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
      expect(src).not.toMatch(/\b(?:bg-black|bg-white|text-white|text-black)\b/);
      expect(src).not.toMatch(
        /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+/,
      );
      const codeOnly = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "")
        .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
      expect(codeOnly).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(codeOnly).not.toMatch(/rgba?\(/);
      expect(src).not.toMatch(/\bmaxLength\b/);
      expect(src).not.toMatch(/type="search"/);
      // Every disabled control uses unified disabled token class with border reserved
      expect(src).toContain("disabled:border-[var(--select-border-disabled)]");
      expect(src).toContain("disabled:bg-[var(--select-bg-disabled)]");
      expect(src).toContain("disabled:text-[var(--select-fg-disabled)]");
      // Responsive stacking classes present
      expect(src).toContain("flex-col");
      expect(src).toContain("md:flex-row");
    }

    const mapSrc = readFileSync(MAP_PANEL_SRC_PATH, "utf8");
    const verSrc = readFileSync(VER_PANEL_SRC_PATH, "utf8");
    // WorldStageMapPanel omits disabled:opacity-100 to satisfy existing world-stage-map-tools-824.test.ts:257
    expect(mapSrc).not.toMatch(/disabled:opacity-\d+/);
    expect(verSrc).toContain("disabled:opacity-100");
    expect(mapSrc).toContain("border-[var(--select-border)] bg-[var(--select-bg)]");
    expect(mapSrc).toContain("m-auto");
    expect(mapSrc).toContain("onPointerCancel={clearDragState}");
    expect(mapSrc).not.toMatch(
      /<img[^>]+src=\{mapView\.mapConfig\.backgroundImageUrl\}(?!.*onError)/s,
    );
  });

  // -------------------------------------------------------------------------
  // シナリオ 2 & 4 & 5: 舞台地図画面（WorldStageMapPanel）
  // -------------------------------------------------------------------------
  it("シナリオ 2 (舞台地図): 地図タイトル・検索・地理メモ検証と下書き保持・Undo再同期", () => {
    worldGraphMapActions.syncContext(CTX_A);
    const locA = makeLocationEntry("loc_a", "旧港の石畳");
    const locB = makeLocationEntry("loc_b", "赤レンガ倉庫");
    const pinA = worldGraphMapActions.placePin({
      locationEntryId: locA.entryId,
      xPercent: 25,
      yPercent: 30,
      color: "emerald",
      regionNote: "初期メモA",
    });
    worldGraphMapActions.placePin({
      locationEntryId: locB.entryId,
      xPercent: 60,
      yPercent: 55,
      color: "sky",
      regionNote: "初期メモB",
    });
    mountMapPanel({ visibleEntries: [locA, locB] });

    // Map title: whitespace keeps draft and does NOT overwrite store with "舞台地図"
    const titleInput = doc.querySelector('[data-testid="world-map-title-input"]') as TestElement;
    act(() => {
      setInputValue(titleInput, "   ");
    });
    expect(titleInput.value).toBe("   ");
    expect(titleInput.getAttribute("aria-invalid")).toBe("true");
    expect(doc.querySelector('[role="alert"]')).not.toBeNull();
    expect(doc.querySelector('[role="status"]')).toBeNull();
    act(() => {
      titleInput.blur();
    });
    expect(titleInput.value).toBe("   ");
    expect(getWorldGraphMapState().document.mapsByScopeKey["series:ser_1"]?.mapTitle).not.toBe(
      "舞台地図",
    );

    // Control char and >100 chars rejected
    act(() => {
      setInputValue(titleInput, "港町\n不正");
    });
    expect(titleInput.getAttribute("aria-invalid")).toBe("true");
    act(() => {
      setInputValue(titleInput, "あ".repeat(101));
    });
    expect(titleInput.getAttribute("aria-invalid")).toBe("true");

    // Valid title commits and clears alert
    act(() => {
      setInputValue(titleInput, "港町マップ");
    });
    expect(titleInput.getAttribute("aria-invalid")).toBeNull();
    expect(doc.querySelector('[role="alert"]')).toBeNull();

    // Search validation
    const searchInput = doc.querySelector('[data-testid="world-map-search-input"]') as TestElement;
    expect(searchInput.type).toBe("text");
    act(() => {
      setInputValue(searchInput, "港\t町");
    });
    expect(searchInput.getAttribute("aria-invalid")).toBe("true");
    act(() => {
      setInputValue(searchInput, "x".repeat(161));
    });
    expect(searchInput.getAttribute("aria-invalid")).toBe("true");
    const clearSearchBtn = doc.querySelector(
      '[data-testid="world-map-search-clear-btn"]',
    ) as TestElement;
    act(() => {
      clearSearchBtn.click();
    });
    expect(searchInput.value).toBe("");
    expect(searchInput.getAttribute("aria-invalid")).toBeNull();
    expect(doc.querySelector('[role="alert"]')).toBeNull();

    // Pin note draft preserves spaces & rejects invalid without undo spam
    expect(pinA).not.toBeNull();
    act(() => {
      if (pinA) worldGraphMapActions.selectPin(pinA.pinId);
    });
    const pastBeforeNote = getWorldGraphMapState().past.length;
    const noteInput = doc.querySelector('[data-testid="world-map-pin-note-input"]') as TestElement;
    act(() => {
      setInputValue(noteInput, "北門 から ");
    });
    expect(noteInput.value).toBe("北門 から ");
    expect(getWorldGraphMapState().past.length).toBe(pastBeforeNote);

    // Invalid note stays in draft on blur/save, restoring original valid value + blur clears alert
    act(() => {
      setInputValue(noteInput, "不正\x07メモ");
    });
    expect(noteInput.getAttribute("aria-invalid")).toBe("true");
    expect(doc.querySelector('[role="alert"]')).not.toBeNull();
    act(() => {
      noteInput.blur();
    });
    expect(noteInput.value).toBe("不正\x07メモ");
    act(() => {
      setInputValue(noteInput, "初期メモA");
    });
    act(() => {
      noteInput.blur();
    });
    expect(noteInput.getAttribute("aria-invalid")).toBeNull();
    expect(doc.querySelector('[role="alert"]')).toBeNull();

    // Switching pin A -> B clears invalid draft and syncs to B
    const pinBEl = doc.querySelector('[data-testid="world-map-pin-loc_b"]') as TestElement;
    act(() => {
      pinBEl.click();
    });
    expect(noteInput.value).toBe("初期メモB");
    expect(noteInput.getAttribute("aria-invalid")).toBeNull();

    // Valid save commits once
    act(() => {
      setInputValue(noteInput, "倉庫裏の駐車場");
    });
    const saveNoteBtn = doc.querySelector(
      '[data-testid="world-map-pin-note-save-btn"]',
    ) as TestElement;
    act(() => {
      saveNoteBtn.click();
    });
    expect(getWorldGraphMapState().past.length).toBe(pastBeforeNote + 1);
    expect(doc.querySelector('[role="status"]')?.textContent).toContain("保存しました");

    // Undo re-syncs regionNote draft
    act(() => {
      worldGraphMapActions.undo();
    });
    expect(noteInput.value).toBe("初期メモB");

    // Exchange feedback testid is ALWAYS visible even when exchange drawer is closed
    expect(doc.querySelector('[data-testid="world-map-exchange-drawer"]')).toBeNull();
    expect(doc.querySelector('[data-testid="world-map-exchange-feedback"]')).not.toBeNull();
  });

  it("シナリオ 2 & 4 (舞台地図): FileReader全異常系・最新優先A→B→A遮断・背景imgエラー復帰・サムネA→Bリセット", () => {
    const assetA = makeAsset("asset_a", "壊れた見本");
    const assetB = makeAsset("asset_b", "正常な見本");
    const locA = makeLocationEntry("loc_a", "旧港", {
      linkedSamples: [
        {
          assetId: "asset_a",
          roleLabel: "正面",
          capturedTitle: "壊れた見本",
          capturedKind: "image",
          note: "",
          linkedAtIso: "2026-12-23T00:00:00Z",
        },
      ],
    });
    const locB = makeLocationEntry("loc_b", "倉庫", {
      linkedSamples: [
        {
          assetId: "asset_b",
          roleLabel: "正面",
          capturedTitle: "正常な見本",
          capturedKind: "image",
          note: "",
          linkedAtIso: "2026-12-23T00:00:00Z",
        },
      ],
    });

    worldGraphMapActions.syncContext(CTX_A);
    worldGraphMapActions.placePin({
      locationEntryId: "loc_a",
      xPercent: 25,
      yPercent: 30,
      color: "emerald",
    });
    worldGraphMapActions.placePin({
      locationEntryId: "loc_b",
      xPercent: 60,
      yPercent: 60,
      color: "amber",
    });

    mountMapPanel({
      visibleEntries: [locA, locB],
      libraryEntries: [assetA, assetB],
      resolveAssetThumbUrl: (a) => `https://example.invalid/${a.id}.png`,
    });

    const uploadInput = doc.querySelector(
      '[data-testid="world-map-upload-image-input"]',
    ) as TestElement;
    const uploadFile = (file: File) => {
      uploadInput.files = [file];
      act(() => {
        fireReactProp(uploadInput, "onChange", new TestEvent("change"));
      });
    };

    // Non-image rejected
    uploadFile(new File(["hello"], "note.txt", { type: "text/plain" }));
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("画像ファイル");

    // Empty file rejected
    uploadFile(new File([], "empty.png", { type: "image/png" }));
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("空");

    // >5MB rejected
    const big = new File([new Uint8Array(5 * 1024 * 1024 + 1)], "huge.png", { type: "image/png" });
    uploadFile(big);
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("5 MB");

    // Sync throw on readAsDataURL
    FakeFileReader.throwOnRead = new Error("sync boom");
    uploadFile(new File(["abc"], "sync.png", { type: "image/png" }));
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("sync boom");
    FakeFileReader.throwOnRead = null;

    const getLastReader = (): FakeFileReader => {
      const r = FakeFileReader.instances[FakeFileReader.instances.length - 1];
      if (!r) throw new Error("Expected FakeFileReader instance");
      return r;
    };

    // reader.onerror
    uploadFile(new File(["abc"], "err.png", { type: "image/png" }));
    const errReader = getLastReader();
    act(() => {
      errReader.triggerError();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("失敗");

    // Unexpected current-gen abort -> alert
    uploadFile(new File(["abc"], "abort.png", { type: "image/png" }));
    const abortReader = getLastReader();
    act(() => {
      abortReader.triggerUnexpectedAbort();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("中断");

    // Invalid result prefix (non data:image/)
    uploadFile(new File(["abc"], "badres.png", { type: "image/png" }));
    const badResReader = getLastReader();
    act(() => {
      badResReader.triggerLoad("data:text/plain;base64,YWJj");
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("形式が正しくない");

    // Latest-wins re-upload A -> B: A is aborted and ignored
    uploadFile(new File(["a"], "first.png", { type: "image/png" }));
    const r1 = getLastReader();
    uploadFile(new File(["b"], "second.png", { type: "image/png" }));
    const r2 = getLastReader();
    expect(r1.aborted).toBe(true);
    act(() => {
      r1.triggerLoad("data:image/png;base64,AAAA");
    });
    expect(
      getWorldGraphMapState().document.mapsByScopeKey["series:ser_1"]?.backgroundImageName,
    ).toBeFalsy();
    act(() => {
      r2.triggerLoad("data:image/png;base64,BBBB");
    });
    expect(
      getWorldGraphMapState().document.mapsByScopeKey["series:ser_1"]?.backgroundImageName,
    ).toBe("second.png");

    // Background <img> onError recovers to built-in grid + alert
    const bgImg = doc.querySelector('[data-testid="world-map-background-image"]') as TestElement;
    expect(bgImg).not.toBeNull();
    act(() => {
      bgImg.dispatchEvent(new TestEvent("error"));
    });
    expect(doc.querySelector('[data-testid="world-map-background-image"]')).toBeNull();
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("内蔵グリッド");

    // ABA context switch blocks stale reader completion
    uploadFile(new File(["x"], "aba.png", { type: "image/png" }));
    const rAba = getLastReader();
    mountMapPanel({
      context: CTX_B,
      visibleEntries: [locA, locB],
      libraryEntries: [assetA, assetB],
    });
    expect(rAba.aborted).toBe(true);
    mountMapPanel({
      context: CTX_A,
      visibleEntries: [locA, locB],
      libraryEntries: [assetA, assetB],
      resolveAssetThumbUrl: (a) => `https://example.invalid/${a.id}.png`,
    });
    act(() => {
      rAba.triggerLoad("data:image/png;base64,STALE");
    });
    expect(
      getWorldGraphMapState().document.mapsByScopeKey["series:ser_1"]?.backgroundImageName,
    ).not.toBe("aba.png");

    // Sample thumbnail fallback resets on pin switch A -> B
    const pinAEl = doc.querySelector('[data-testid="world-map-pin-loc_a"]') as TestElement;
    act(() => {
      pinAEl.click();
    });
    const samplesCard = doc.querySelector('[data-testid="world-map-pin-samples"]') as TestElement;
    const thumbImgA = samplesCard.querySelector("img") as TestElement;
    expect(thumbImgA.src).toContain("asset_a.png");
    act(() => {
      thumbImgA.dispatchEvent(new TestEvent("error"));
    });
    const thumbFallbackOrData = samplesCard.querySelector("img");
    if (thumbFallbackOrData) {
      act(() => {
        thumbFallbackOrData.dispatchEvent(new TestEvent("error"));
      });
    }
    expect(
      samplesCard.querySelector('[data-testid="world-map-sample-thumb-fallback"]'),
    ).not.toBeNull();
    const pinBEl = doc.querySelector('[data-testid="world-map-pin-loc_b"]') as TestElement;
    act(() => {
      pinBEl.click();
    });
    const thumbImgB = samplesCard.querySelector("img") as TestElement;
    expect(thumbImgB).not.toBeNull();
    expect(thumbImgB.src).toContain("asset_b.png");
  });

  it("シナリオ 2 & 4 (舞台地図): クリップボード異常/排他/ABA遮断・5MB UTF-8境界・0件取込警告", async () => {
    vi.useFakeTimers();
    const locA = makeLocationEntry("loc_a", "旧港の石畳");
    worldGraphMapActions.syncContext(CTX_A);
    worldGraphMapActions.placePin({
      locationEntryId: "loc_a",
      xPercent: 25,
      yPercent: 30,
      color: "emerald",
    });

    const props = mountMapPanel({ visibleEntries: [locA], defaultExchangeOpen: true });

    // Export JSON first so copy button is enabled
    act(() => {
      (doc.querySelector('[data-testid="world-map-export-json-btn"]') as TestElement).click();
    });
    const copyBtn = doc.querySelector('[data-testid="world-map-copy-export-btn"]') as TestElement;

    // 1. clipboard undefined -> alert (NOT fake success)
    Object.defineProperty(globalThis, "navigator", {
      value: {},
      configurable: true,
      writable: true,
    });
    await act(async () => {
      copyBtn.click();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("クリップボード");
    expect(copyBtn.textContent).not.toContain("複製済み");

    // 2. writeText non-function -> alert
    Object.defineProperty(globalThis, "navigator", {
      value: { clipboard: { writeText: "not-a-fn" } },
      configurable: true,
      writable: true,
    });
    await act(async () => {
      copyBtn.click();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("クリップボード");

    // 3. writeText reject -> alert
    Object.defineProperty(globalThis, "navigator", {
      value: { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } },
      configurable: true,
      writable: true,
    });
    await act(async () => {
      copyBtn.click();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("複製できませんでした");

    // 4. Rapid double-click lock & ABA stale resolve guard
    let resolveCopy!: () => void;
    const writeMock = vi.fn().mockImplementation(
      () =>
        new Promise<void>((res) => {
          resolveCopy = res;
        }),
    );
    Object.defineProperty(globalThis, "navigator", {
      value: { clipboard: { writeText: writeMock } },
      configurable: true,
      writable: true,
    });
    act(() => {
      copyBtn.click();
      copyBtn.click();
    });
    expect(writeMock).toHaveBeenCalledTimes(1);
    mountMapPanel({ ...props, context: CTX_B });
    mountMapPanel({ ...props, context: CTX_A });
    await act(async () => {
      resolveCopy();
    });
    expect(doc.querySelector('[role="status"]')).toBeNull();

    // Re-export and verify image upload during pending clipboard copy does NOT deadlock copyLockRef
    act(() => {
      (doc.querySelector('[data-testid="world-map-export-json-btn"]') as TestElement).click();
    });
    let resolvePendingCopy!: () => void;
    const splitGenWrite = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((res) => {
            resolvePendingCopy = res;
          }),
      )
      .mockResolvedValueOnce(undefined);
    Object.defineProperty(globalThis, "navigator", {
      value: { clipboard: { writeText: splitGenWrite } },
      configurable: true,
      writable: true,
    });
    act(() => {
      (doc.querySelector('[data-testid="world-map-copy-export-btn"]') as TestElement).click();
    });
    const imgInput = doc.querySelector(
      '[data-testid="world-map-upload-image-input"]',
    ) as TestElement;
    imgInput.files = [new File(["x"], "during-copy.png", { type: "image/png" })];
    act(() => {
      fireReactProp(imgInput, "onChange", new TestEvent("change"));
    });
    await act(async () => {
      resolvePendingCopy();
    });
    await act(async () => {
      (doc.querySelector('[data-testid="world-map-copy-export-btn"]') as TestElement).click();
    });
    expect(splitGenWrite).toHaveBeenCalledTimes(2);
    expect(doc.querySelector('[data-testid="world-map-copy-export-btn"]')?.textContent).toContain(
      "複製済み",
    );
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(
      doc.querySelector('[data-testid="world-map-copy-export-btn"]')?.textContent,
    ).not.toContain("複製済み");

    // 5. 5 MB UTF-8 exact boundary & multibyte Japanese check
    const importTextarea = doc.querySelector(
      '[data-testid="world-map-import-textarea"]',
    ) as TestElement;
    const importBtn = doc.querySelector('[data-testid="world-map-import-json-btn"]') as TestElement;

    const exactBytes = "a".repeat(5 * 1024 * 1024);
    act(() => {
      setInputValue(importTextarea, exactBytes);
    });
    act(() => {
      importBtn.click();
    });
    // Exact 5MB passes size guard and fails JSON syntax instead
    expect(doc.querySelector('[role="alert"]')?.textContent).not.toContain("5 MB 上限");

    const overBytes = "a".repeat(5 * 1024 * 1024 + 1);
    act(() => {
      setInputValue(importTextarea, overBytes);
    });
    act(() => {
      importBtn.click();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("5 MB 上限");

    // Multibyte Japanese: ~1.8M chars (~1.8M UTF-16 length < 5MB) yet ~5.4MB UTF-8!
    const jpOver = "あ".repeat(1_800_000);
    expect(jpOver.length).toBeLessThan(5 * 1024 * 1024);
    act(() => {
      setInputValue(importTextarea, jpOver);
    });
    act(() => {
      importBtn.click();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("5 MB 上限");

    // 6. 0-item valid JSON warns with role="alert" (NOT green success)
    act(() => {
      setInputValue(
        importTextarea,
        '{\n\t"schema": "shitateya.world-stage-map",\n\t"version": 1,\n\t"pins": []\n}',
      );
    });
    act(() => {
      importBtn.click();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain(
      "取り込める地点がありません",
    );
    expect(doc.querySelector('[role="status"]')).toBeNull();
  });

  it("シナリオ 3 & 5 (舞台地図): window capture phase Escape検索優先・LIFO・IME/repeat・重複keyゼロ・外枠オーバーレイ", () => {
    const studioHandler = installStudioCaptureEscape();
    const locDup = makeLocationEntry("loc_dup", "重複テスト場所", {
      rules: ["同じルール", "同じルール"],
      linkedSamples: [
        {
          assetId: "dup_asset",
          roleLabel: "正面",
          capturedTitle: "見本A",
          capturedKind: "image",
          note: "",
          linkedAtIso: "2026-12-23T00:00:00Z",
        },
        {
          assetId: "dup_asset",
          roleLabel: "背面",
          capturedTitle: "見本B",
          capturedKind: "image",
          note: "",
          linkedAtIso: "2026-12-23T00:00:00Z",
        },
      ],
    });
    const locUnpinned = makeLocationEntry("loc_unp", "未配置場所");

    mountMapPanel({ visibleEntries: [locDup, locUnpinned] });

    // Empty overlay sits OUTSIDE scrolling board (viewport-anchored)
    const board = doc.querySelector('[data-testid="world-stage-map-canvas"]') as TestElement;
    expect(board.querySelector('[data-testid="world-map-empty-overlay"]')).toBeNull();
    expect(doc.querySelector('[data-testid="world-map-empty-overlay"]')).not.toBeNull();

    // Place pin with duplicate rules & samples -> zero duplicate key warnings
    act(() => {
      worldGraphMapActions.placePin({
        locationEntryId: "loc_dup",
        xPercent: 40,
        yPercent: 40,
        color: "emerald",
      });
    });

    // Open exchange drawer, then placing mode
    act(() => {
      (doc.querySelector('[data-testid="world-map-exchange-toggle"]') as TestElement).click();
    });
    act(() => {
      (doc.querySelector('[data-testid="world-map-place-mode-loc_unp"]') as TestElement).click();
    });
    expect(doc.querySelector('[data-testid="world-map-exchange-drawer"]')).not.toBeNull();
    expect(doc.querySelector('[data-testid="world-map-cancel-place-btn"]')).not.toBeNull();

    // Focus search AFTER opening overlays, enter query
    const searchInput = doc.querySelector('[data-testid="world-map-search-input"]') as TestElement;
    act(() => {
      searchInput.focus();
      setInputValue(searchInput, "重複");
    });

    // IME composing & keyCode 229 must NOT clear or close even via window capture phase
    act(() => {
      pressKey(searchInput, { key: "Escape", isComposing: true });
      pressKey(searchInput, { key: "Escape", keyCode: 229 });
    });
    expect(searchInput.value).toBe("重複");
    expect(doc.querySelector('[data-testid="world-map-cancel-place-btn"]')).not.toBeNull();

    // Panel-level capture guard blocks event.repeat: true (with out-of-scope studio handler detached)
    win.removeEventListener("keydown", studioHandler, true);
    let repeatEv!: TestEvent;
    act(() => {
      repeatEv = pressKey(searchInput, { key: "Escape", repeat: true });
    });
    expect(repeatEv.defaultPrevented).toBe(true);
    expect(repeatEv.immediateStopped).toBe(true);
    expect(searchInput.value).toBe("重複");
    expect(doc.querySelector('[data-testid="world-map-cancel-place-btn"]')).not.toBeNull();
    win.addEventListener("keydown", studioHandler, true);

    // Non-IME Escape via window capture clears search ONLY, overlays stay open
    act(() => {
      pressKey(searchInput, { key: "Escape" });
    });
    expect(searchInput.value).toBe("");
    expect(doc.querySelector('[data-testid="world-map-cancel-place-btn"]')).not.toBeNull();
    expect(doc.querySelector('[data-testid="world-map-exchange-drawer"]')).not.toBeNull();

    // Re-enter search, blur away (NOT focused) -> Escape closes top overlay (place mode) and preserves search!
    act(() => {
      searchInput.focus();
      setInputValue(searchInput, "残す語");
    });
    act(() => {
      searchInput.blur();
      win.dispatchEvent(new TestEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(searchInput.value).toBe("残す語");
    expect(doc.querySelector('[data-testid="world-map-cancel-place-btn"]')).toBeNull();
    expect(doc.querySelector('[data-testid="world-map-exchange-drawer"]')).not.toBeNull();

    // Next Escape closes exchange drawer, search still preserved, handler stack empty
    act(() => {
      win.dispatchEvent(new TestEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(doc.querySelector('[data-testid="world-map-exchange-drawer"]')).toBeNull();
    expect(searchInput.value).toBe("残す語");
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // With all overlays closed, Escape on focused non-empty search clears search via onKeyDown
    act(() => {
      searchInput.focus();
      pressKey(searchInput, { key: "Escape" });
    });
    expect(searchInput.value).toBe("");

    // window blur preserves title draft
    const titleInput = doc.querySelector('[data-testid="world-map-title-input"]') as TestElement;
    act(() => {
      setInputValue(titleInput, "   ");
      win.dispatchEvent(new TestEvent("blur"));
    });
    expect(titleInput.value).toBe("   ");

    // sharedScopeId null / undefined / string separation clears invalid draft
    mountMapPanel({ context: CTX_A_NULL_SCOPE, visibleEntries: [locDup, locUnpinned] });
    expect(titleInput.getAttribute("aria-invalid")).toBeNull();
    mountMapPanel({ context: CTX_A_STR_SCOPE, visibleEntries: [locDup, locUnpinned] });
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Real pointerdown -> pointermove -> pointercancel must NOT commit movePin or push undo history
    const targetPinEl = doc.querySelector('[data-testid="world-map-pin-loc_dup"]') as TestElement;
    const beforeCancelPin = getWorldGraphMapState().document.pins.find(
      (p) => p.locationEntryId === "loc_dup",
    );
    const pastBeforeCancel = getWorldGraphMapState().past.length;
    act(() => {
      fireReactProp(
        targetPinEl,
        "onPointerDown",
        new TestEvent("pointerdown", { clientX: 100, clientY: 100, bubbles: true }),
      );
    });
    act(() => {
      fireReactProp(
        board,
        "onPointerMove",
        new TestEvent("pointermove", { clientX: 400, clientY: 320, bubbles: true }),
      );
    });
    act(() => {
      fireReactProp(board, "onPointerCancel", new TestEvent("pointercancel", { bubbles: true }));
    });
    // Subsequent pointerup after cancel must NOT commit the canceled drag
    act(() => {
      fireReactProp(board, "onPointerUp", new TestEvent("pointerup", { bubbles: true }));
    });
    const afterCancelPin = getWorldGraphMapState().document.pins.find(
      (p) => p.locationEntryId === "loc_dup",
    );
    expect(afterCancelPin?.xPercent).toBe(beforeCancelPin?.xPercent);
    expect(afterCancelPin?.yPercent).toBe(beforeCancelPin?.yPercent);
    expect(getWorldGraphMapState().past.length).toBe(pastBeforeCancel);
  });

  // -------------------------------------------------------------------------
  // シナリオ 2, 3, 4, 5: 版管理画面（BibleVersionPanel）
  // -------------------------------------------------------------------------
  it("シナリオ 2 & 4 (版管理): 入力検証・無言return解消・同一tick連打排他・5MB境界・保存失敗保護・selfMutationRef非残留", async () => {
    const entryA = makeCostumeEntry("ent_a", "主人公の衣装");
    mountVersionPanel({ entries: [entryA], selectedEntry: entryA });

    // Open composer
    act(() => {
      (doc.querySelector('[data-testid="bible-version-open-composer-btn"]') as TestElement).click();
    });
    const draftTitle = doc.querySelector(
      '[data-testid="bible-version-draft-title"]',
    ) as TestElement;
    const submitRev = doc.querySelector(
      '[data-testid="bible-version-create-submit-btn"]',
    ) as TestElement;

    // Blank title rejected (NO silent fallback to activeEntry.title!)
    act(() => {
      setInputValue(draftTitle, "   ");
    });
    act(() => {
      submitRev.click();
    });
    expect(draftTitle.getAttribute("aria-invalid")).toBe("true");
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("改訂後の名称");
    expect(doc.querySelector('[data-testid="bible-version-composer"]')).not.toBeNull();

    // Valid composer submit: same-tick double-click creates ONLY 1 revision
    act(() => {
      setInputValue(draftTitle, "夏服仕様");
    });
    act(() => {
      submitRev.click();
      submitRev.click();
    });
    expect(getBibleVersionState().document.revisionsByEntry.ent_a?.length).toBe(2);
    expect(doc.querySelector('[data-testid="bible-version-composer"]')).toBeNull();
    await Promise.resolve();

    // Add scope form: blank title rejected (no silent return!)
    act(() => {
      (doc.querySelector('[data-testid="bible-version-add-scope-btn"]') as TestElement).click();
    });
    const scopeTitle = doc.querySelector(
      '[data-testid="bible-version-new-scope-title"]',
    ) as TestElement;
    const scopeSubmit = doc.querySelector(
      '[data-testid="bible-version-new-scope-submit"]',
    ) as TestElement;
    act(() => {
      setInputValue(scopeTitle, "   ");
    });
    act(() => {
      scopeSubmit.click();
    });
    expect(scopeTitle.getAttribute("aria-invalid")).toBe("true");
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("対象名");

    // Confirm failed registration did NOT pollute undo stack or selfMutationRef
    const undoBtn = doc.querySelector('[data-testid="bible-version-undo-btn"]') as TestElement;
    expect(undoBtn.disabled).toBe(false); // 1 step from revision creation

    // Valid scope register (same-tick double click -> 1 scope)
    act(() => {
      setInputValue(scopeTitle, "第3話");
    });
    act(() => {
      scopeSubmit.click();
      scopeSubmit.click();
    });
    expect(getBibleVersionState().document.adoptions.length).toBe(1);
    await Promise.resolve();

    // Apply reason invalid control char refuses apply and keeps draft
    const applyReason = doc.querySelector(
      '[data-testid="bible-version-apply-reason-input"]',
    ) as TestElement;
    act(() => {
      setInputValue(applyReason, "不正\x07理由");
    });
    act(() => {
      (
        doc.querySelector('[data-testid="bible-version-apply-selected-btn"]') as TestElement
      ).click();
    });
    expect(applyReason.getAttribute("aria-invalid")).toBe("true");
    expect(applyReason.value).toBe("不正\x07理由");

    // Share drawer: 5 MB UTF-8 exact boundary, multibyte JP, 0-item warning, storage error protection
    act(() => {
      (doc.querySelector('[data-testid="bible-version-share-toggle-btn"]') as TestElement).click();
    });
    const shareTa = doc.querySelector(
      '[data-testid="bible-version-share-textarea"]',
    ) as TestElement;
    const importBtn = doc.querySelector(
      '[data-testid="bible-version-import-json-btn"]',
    ) as TestElement;

    act(() => {
      setInputValue(shareTa, "a".repeat(5 * 1024 * 1024));
    });
    act(() => {
      importBtn.click();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).not.toContain("5 MB 上限");

    act(() => {
      setInputValue(shareTa, "あ".repeat(1_800_000));
    });
    act(() => {
      importBtn.click();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("5 MB 上限");

    // 0-item valid pack -> role="alert" warning (NOT role="status")
    act(() => {
      setInputValue(
        shareTa,
        JSON.stringify({
          schema: "shitateya.bibleVersionReport.v1",
          revisions: [],
          adoptions: [],
        }),
      );
    });
    act(() => {
      importBtn.click();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain(
      "取り込める新規・更新データがありません",
    );
    expect(doc.querySelector('[role="status"]')).toBeNull();

    // Storage failure on Undo -> alert, NO fake success, doc unchanged
    const docBeforeFail = getBibleVersionState().document;
    storage.failSetItem = new Error("quota exceeded");
    act(() => {
      undoBtn.click();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("quota exceeded");
    expect(doc.querySelector('[role="status"]')).toBeNull();
    expect(getBibleVersionState().document).toBe(docBeforeFail);
    await Promise.resolve();

    // Storage failure on JSON import -> alert, NO fake success, doc unchanged
    const validPack = exportBibleVersionJson({ entry: entryA, doc: docBeforeFail });
    const mutatedPack = validPack.replace("夏服仕様", "別仕様").replace("v2 改訂", "共有取込v3");
    act(() => {
      setInputValue(shareTa, mutatedPack);
    });
    act(() => {
      importBtn.click();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("quota exceeded");
    expect(getBibleVersionState().document).toBe(docBeforeFail);
    storage.failSetItem = null;

    // External doc mutation resets undo stack (verifies selfMutationRef was NOT left dirty by failed ops)
    act(() => {
      bibleVersionActions.createRevision(entryA, { changeReason: "外部改訂" });
    });
    expect(
      (doc.querySelector('[data-testid="bible-version-undo-btn"]') as TestElement).disabled,
    ).toBe(true);
  });

  it("シナリオ 3 & 4 & 5 (版管理): Escape LIFO・entry切替shareText清掃・通知排他・重複keyゼロ・サムネA→Bリセット", async () => {
    installStudioCaptureEscape();
    const assetA = makeAsset("v_asset_a", "壊れた立絵");
    const assetB = makeAsset("v_asset_b", "正常な立絵");
    const entryA = makeCostumeEntry("ent_a", "衣装A", {
      rules: ["同じ決まり", "同じ決まり"],
      linkedSamples: [
        {
          assetId: "v_asset_a",
          roleLabel: "正面",
          capturedTitle: "壊れた立絵",
          capturedKind: "image",
          note: "",
          linkedAtIso: "2026-12-23T00:00:00Z",
        },
        {
          assetId: "v_asset_a",
          roleLabel: "背面",
          capturedTitle: "壊れた立絵2",
          capturedKind: "image",
          note: "",
          linkedAtIso: "2026-12-23T00:00:00Z",
        },
      ],
    });
    const entryB = makeCostumeEntry("ent_b", "衣装B", {
      linkedSamples: [
        {
          assetId: "v_asset_b",
          roleLabel: "正面",
          capturedTitle: "正常な立絵",
          capturedKind: "image",
          note: "",
          linkedAtIso: "2026-12-23T00:00:00Z",
        },
      ],
    });

    // Seed baseline + revision with duplicate rules/samples
    let seed = ensureBaselineRevision(createEmptyBibleVersionDocument(), entryA).document;
    seed = ensureBaselineRevision(seed, entryB).document;
    seed = createEntryRevision(seed, entryA, {
      changeReason: "改訂2",
      snapshotPatch: { rules: ["同じ決まり", "同じ決まり", "追加決まり"] },
    }).document;
    const rev1A = seed.revisionsByEntry.ent_a?.[0];
    if (!rev1A) throw new Error("Expected seeded rev1A");
    seed = registerEpisodeAdoption(seed, {
      entryId: "ent_a",
      scopeKind: "episode",
      scopeId: "ep_01",
      scopeTitle: "第1話",
      adoptedVersionId: rev1A.versionId,
      pinned: true,
      approved: true,
    }).document;
    storage.setItem(BIBLE_VERSIONS_STORAGE_KEY, JSON.stringify(seed));
    bibleVersionActions.reloadFromStorage();

    mountVersionPanel({
      entries: [entryA, entryB],
      selectedEntry: entryA,
      libraryEntries: [assetA, assetB],
      resolveAssetThumbUrl: (a) => `https://example.invalid/${a.id}.png`,
    });

    // Verify notification exclusivity & mutual precedence:
    // 1. store danger alert -> share MD export (showOk) clears old storeAlert and shows role="status"
    act(() => {
      (doc.querySelector('[data-testid="bible-version-delete-btn-v1"]') as TestElement).click();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("削除できません");
    expect(doc.querySelector('[role="status"]')).toBeNull();

    act(() => {
      (doc.querySelector('[data-testid="bible-version-share-toggle-btn"]') as TestElement).click();
    });
    act(() => {
      (doc.querySelector('[data-testid="bible-version-export-md-btn"]') as TestElement).click();
    });
    expect(doc.querySelector('[role="status"]')?.textContent).toContain("Markdown");
    expect(doc.querySelector('[role="alert"]')).toBeNull();

    // 2. toolFeedback(error) from invalid search -> clear search removes role="alert"
    const verSearch = doc.querySelector(
      '[data-testid="bible-version-search-input"]',
    ) as TestElement;
    act(() => {
      setInputValue(verSearch, "不正\t語");
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("検索語");
    act(() => {
      (doc.querySelector('[data-testid="bible-version-search-clear-btn"]') as TestElement).click();
    });
    expect(doc.querySelector('[role="alert"]')).toBeNull();

    // 3. toolFeedback(error) (empty JSON import) -> protected delete click shows NEW storeAlert (not stale import error)
    await Promise.resolve();
    act(() => {
      setInputValue(
        doc.querySelector('[data-testid="bible-version-share-textarea"]') as TestElement,
        "",
      );
    });
    act(() => {
      (doc.querySelector('[data-testid="bible-version-import-json-btn"]') as TestElement).click();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("空です");
    await Promise.resolve();
    act(() => {
      (doc.querySelector('[data-testid="bible-version-delete-btn-v1"]') as TestElement).click();
    });
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain("削除できません");
    expect(doc.querySelector('[role="status"]')).toBeNull();

    // Close share drawer before subsequent LIFO test
    act(() => {
      (doc.querySelector('[data-testid="bible-version-share-toggle-btn"]') as TestElement).click();
    });

    // Thumbnail fallback A -> B reset on external selectedEntry prop change
    const diffCard = doc.querySelector('[data-testid="bible-version-diff-before"]') as TestElement;
    const imgA = diffCard.querySelector("img") as TestElement;
    expect(imgA.src).toContain("v_asset_a.png");
    act(() => {
      imgA.dispatchEvent(new TestEvent("error"));
    });
    const nextImg = diffCard.querySelector("img");
    if (nextImg) {
      act(() => {
        nextImg.dispatchEvent(new TestEvent("error"));
      });
    }
    expect(
      diffCard.querySelector('[data-testid="bible-version-sample-thumb-fallback"]'),
    ).not.toBeNull();

    // Open share, composer, add-scope sequentially (separate user interactions => LIFO order)
    act(() => {
      (doc.querySelector('[data-testid="bible-version-share-toggle-btn"]') as TestElement).click();
    });
    act(() => {
      (doc.querySelector('[data-testid="bible-version-open-composer-btn"]') as TestElement).click();
    });
    act(() => {
      (doc.querySelector('[data-testid="bible-version-add-scope-btn"]') as TestElement).click();
    });
    const shareTa = doc.querySelector(
      '[data-testid="bible-version-share-textarea"]',
    ) as TestElement;
    act(() => {
      setInputValue(shareTa, '{"prev":"entryA"}');
    });

    // Escape LIFO with search-clear-first via window capture phase
    const searchInput = doc.querySelector(
      '[data-testid="bible-version-search-input"]',
    ) as TestElement;
    act(() => {
      searchInput.focus();
      setInputValue(searchInput, "衣装");
    });
    act(() => {
      pressKey(searchInput, { key: "Escape", isComposing: true });
    });
    expect(searchInput.value).toBe("衣装");
    act(() => {
      pressKey(searchInput, { key: "Escape" });
    });
    expect(searchInput.value).toBe("");
    expect(doc.querySelector('[data-testid="bible-version-add-scope-form"]')).not.toBeNull();

    act(() => {
      win.dispatchEvent(new TestEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(doc.querySelector('[data-testid="bible-version-add-scope-form"]')).toBeNull();
    expect(doc.querySelector('[data-testid="bible-version-composer"]')).not.toBeNull();

    act(() => {
      win.dispatchEvent(new TestEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(doc.querySelector('[data-testid="bible-version-composer"]')).toBeNull();
    expect(doc.querySelector('[data-testid="bible-version-share-drawer"]')).not.toBeNull();

    // External selectedEntry switch A -> B clears shareText and resets thumbnail fallback
    mountVersionPanel({
      entries: [entryA, entryB],
      selectedEntry: entryB,
      libraryEntries: [assetA, assetB],
      resolveAssetThumbUrl: (a) => `https://example.invalid/${a.id}.png`,
    });
    const shareTaAfterSwitch = doc.querySelector(
      '[data-testid="bible-version-share-textarea"]',
    ) as TestElement;
    expect(shareTaAfterSwitch.value).toBe("");
    // Old storeAlert from entry A must also be cleared on entry A -> B switch
    expect(doc.querySelector('[role="alert"]')).toBeNull();
    const diffCardB = doc.querySelector('[data-testid="bible-version-diff-before"]') as TestElement;
    expect(diffCardB.querySelector("img")?.src).toContain("v_asset_b.png");

    // sharedScopeId switch closes share drawer & clears escape handlers
    mountVersionPanel({
      context: CTX_A_NULL_SCOPE,
      entries: [entryA, entryB],
      selectedEntry: entryB,
      libraryEntries: [assetA, assetB],
    });
    expect(doc.querySelector('[data-testid="bible-version-share-drawer"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Empty entries clears any handlers safely
    mountVersionPanel({ entries: [], selectedEntry: null });
    expect(doc.querySelector('[data-testid="bible-version-empty"]')).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });
});
