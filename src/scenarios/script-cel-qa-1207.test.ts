import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { CelTimesheetStudioModal } from "../features/cel_timesheet/CelTimesheetStudioModal";
import {
  CEL_PACK_SCHEMA,
  CEL_PACK_VERSION,
  CEL_RECIPE_STORAGE_KEY,
} from "../features/cel_timesheet/celTimesheetExport";
import {
  celTimesheetActions,
  getCelTimesheetState,
} from "../features/cel_timesheet/celTimesheetStore";
import { celTimesheetToXdts } from "../features/cel_timesheet/celXdtsBridge";
import {
  ScriptStoryboardPanel,
  type ScriptStoryboardPanelProps,
} from "../features/storyboard/ScriptStoryboardPanel";
import {
  createDefaultScriptDocument,
  parseJapaneseScriptText,
  type ScriptDocument,
} from "../features/storyboard/scriptStoryboardEngine";
import { SCRIPT_BREAKDOWN_PACK_SCHEMA } from "../features/storyboard/scriptStoryboardExport";
import { createDefaultStoryboardCuts } from "../features/storyboard/storyboardEngine";

const REPO_ROOT = process.cwd();
const SCRIPT_SRC = readFileSync(
  resolve(REPO_ROOT, "src/features/storyboard/ScriptStoryboardPanel.tsx"),
  "utf8",
);
const CEL_SRC = readFileSync(
  resolve(REPO_ROOT, "src/features/cel_timesheet/CelTimesheetStudioModal.tsx"),
  "utf8",
);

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
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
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
    opt?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((item) => !(item.fn === fn && item.capture === capture)),
    );
  }
  dispatchListeners(type: string, ev: unknown) {
    const list = [...(this.listeners.get(type) ?? [])];
    for (const item of list) {
      if (item.capture) item.fn(ev);
    }
    for (const item of list) {
      if (!item.capture) item.fn(ev);
    }
  }
}

class TestText extends TestNode {
  data: string;
  constructor(text: string, doc: TestDocument) {
    super(3, "#text", doc);
    this.data = text;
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

function getReactProps(el: TestElement): Record<string, unknown> | null {
  for (const key of Object.keys(el)) {
    if (key.startsWith("__reactProps$")) {
      return (el as unknown as Record<string, Record<string, unknown>>)[key] ?? null;
    }
  }
  return null;
}

function fireReactProp(el: TestElement, name: string, ev: Record<string, unknown>) {
  const props = getReactProps(el);
  const fn = props?.[name];
  if (typeof fn === "function") {
    (fn as (e: unknown) => void)({
      target: el,
      currentTarget: el,
      preventDefault: () => {},
      stopPropagation: () => {},
      nativeEvent: ev,
      ...ev,
    });
  }
}

class TestElement extends TestNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  type = "";
  tabIndex = 0;
  className = "";
  id = "";
  href = "";
  download = "";
  files: unknown[] = [];
  scrollTop = 0;
  isContentEditable = false;

  constructor(tag: string, doc: TestDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ns === "http://www.w3.org/2000/svg" ? tag : tag.toUpperCase(), doc);
    this.tagName = ns === "http://www.w3.org/2000/svg" ? tag : tag.toUpperCase();
    this.namespaceURI = ns;
  }
  setAttribute(name: string, val: string) {
    const s = String(val);
    this.attributes.set(name, s);
    if (name === "id") this.id = s;
    if (name === "class") this.className = s;
    if (name === "type") this.type = s;
    if (name === "value") this.value = s;
    if (name === "tabindex") this.tabIndex = Number(s);
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
  }
  setAttributeNS(_ns: string | null, name: string, val: string) {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? (this.attributes.get(name) ?? null) : null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => (c instanceof TestText ? c.data : c instanceof TestElement ? c.textContent : ""))
      .join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(new TestText(String(v), this.ownerDocument));
    }
  }
  get options(): TestElement[] {
    return this.querySelectorAll("option");
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 240, bottom: 36, width: 240, height: 36, x: 0, y: 0 };
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
    fireReactProp(this, "onFocus", {});
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
    fireReactProp(this, "onBlur", {});
  }
  select() {}
  click() {
    if (this.disabled) return;
    fireReactProp(this, "onClick", { button: 0 });
  }
  querySelectorAll(selector: string): TestElement[] {
    const out: TestElement[] = [];
    const match = (el: TestElement): boolean => {
      const tagAttr = selector.match(
        /^([a-zA-Z0-9_-]+)?\[([a-zA-Z0-9_-]+)(?:([$^]?=)"([^"]*)")?\]$/,
      );
      if (tagAttr) {
        const [, tag, attr, op, expected] = tagAttr;
        if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
        const val =
          attr === "type" ? (el.getAttribute(attr) ?? (el.type || null)) : el.getAttribute(attr);
        if (val === null) return false;
        if (!op) return true;
        if (op === "=") return val === expected;
        if (op === "$=") return val.endsWith(expected);
        if (op === "^=") return val.startsWith(expected);
        return false;
      }
      if (selector.startsWith("#")) return el.id === selector.slice(1);
      return el.tagName.toLowerCase() === selector.toLowerCase();
    };
    const walk = (node: TestNode) => {
      for (const child of node.childNodes) {
        if (child instanceof TestElement) {
          if (match(child)) out.push(child);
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

class TestDocument extends TestNode {
  activeElement: TestElement | null = null;
  body: TestElement;
  documentElement: TestElement;
  defaultView: TestWindow | null = null;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new TestElement("html", this);
    this.body = new TestElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string) {
    return new TestElement(tag, this);
  }
  createElementNS(ns: string, tag: string) {
    return new TestElement(tag, this, ns);
  }
  createTextNode(text: string) {
    return new TestText(text, this);
  }
  createComment(text: string) {
    return new TestText(text, this);
  }
  querySelector(selector: string) {
    return this.body.querySelector(selector);
  }
  querySelectorAll(selector: string) {
    return this.body.querySelectorAll(selector);
  }
}

class TestWindow {
  innerWidth = 1280;
  innerHeight = 720;
  location = { search: "", href: "http://127.0.0.1/" };
  document: TestDocument | null = null;
  event: unknown = undefined;
  localStorage: Storage;
  HTMLIFrameElement = class {};
  private listeners = new Map<string, ListenerEntry[]>();

  constructor(storage: Storage) {
    this.localStorage = storage;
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
    this.listeners.set(
      type,
      list.filter((item) => !(item.fn === fn && item.capture === capture)),
    );
  }
  dispatchKey(ev: Record<string, unknown>) {
    this.dispatchListeners("keydown", ev);
  }
  dispatchListeners(type: string, ev: unknown) {
    const list = [...(this.listeners.get(type) ?? [])];
    for (const item of list) {
      if (item.capture) item.fn(ev);
    }
    for (const item of list) {
      if (!item.capture) item.fn(ev);
    }
  }
  setInterval = globalThis.setInterval.bind(globalThis);
  clearInterval = globalThis.clearInterval.bind(globalThis);
  setTimeout = globalThis.setTimeout.bind(globalThis);
  clearTimeout = globalThis.clearTimeout.bind(globalThis);
}

class MemoryStorage implements Storage {
  map = new Map<string, string>();
  throwOnGet = false;
  throwOnSet = false;
  corruptNextRead: string | null = null;
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.throwOnGet) throw new Error("getItem boom");
    if (this.corruptNextRead !== null) {
      const v = this.corruptNextRead;
      this.corruptNextRead = null;
      return v;
    }
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.throwOnSet) throw new Error("QuotaExceededError");
    this.map.set(key, String(value));
  }
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  onload: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onabort: ((ev: unknown) => void) | null = null;
  aborted = false;
  lastFile: unknown = null;
  constructor() {
    MockFileReader.instances.push(this);
  }
  readAsText(file: unknown) {
    this.lastFile = file;
  }
  abort() {
    this.aborted = true;
    this.onabort?.({});
  }
  emitLoad(text: string) {
    this.result = text;
    this.onload?.({});
  }
  emitError() {
    this.onerror?.({});
  }
}

interface Harness {
  doc: TestDocument;
  win: TestWindow;
  storage: MemoryStorage;
  container: TestElement;
  root: Root;
  cleanup: () => Promise<void>;
}

const savedGlobals: Record<string, unknown> = {};

function installDom(): Harness {
  const storage = new MemoryStorage();
  const doc = new TestDocument();
  const win = new TestWindow(storage);
  win.document = doc;
  doc.defaultView = win;
  const container = doc.createElement("div");
  doc.body.appendChild(container);

  savedGlobals.window = (globalThis as Record<string, unknown>).window;
  savedGlobals.document = (globalThis as Record<string, unknown>).document;
  savedGlobals.HTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  savedGlobals.Node = (globalThis as Record<string, unknown>).Node;
  savedGlobals.Text = (globalThis as Record<string, unknown>).Text;
  savedGlobals.Element = (globalThis as Record<string, unknown>).Element;
  savedGlobals.localStorage = (globalThis as Record<string, unknown>).localStorage;
  savedGlobals.FileReader = (globalThis as Record<string, unknown>).FileReader;
  savedGlobals.IS_REACT_ACT_ENVIRONMENT = (
    globalThis as Record<string, unknown>
  ).IS_REACT_ACT_ENVIRONMENT;

  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).HTMLElement = TestElement;
  (globalThis as Record<string, unknown>).Node = TestNode;
  (globalThis as Record<string, unknown>).Text = TestText;
  (globalThis as Record<string, unknown>).Element = TestElement;
  (globalThis as Record<string, unknown>).localStorage = storage;
  (globalThis as Record<string, unknown>).FileReader = MockFileReader;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  MockFileReader.instances = [];
  const root = createRoot(container as unknown as Element);

  return {
    doc,
    win,
    storage,
    container,
    root,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      for (const [k, v] of Object.entries(savedGlobals)) {
        if (v === undefined) delete (globalThis as Record<string, unknown>)[k];
        else (globalThis as Record<string, unknown>)[k] = v;
      }
    },
  };
}

function setInputValue(el: TestElement, value: string) {
  el.value = value;
  fireReactProp(el, "onChange", { target: el, currentTarget: el });
}

function keyDownOn(
  el: TestElement,
  key: string,
  extra: Record<string, unknown> = {},
): { stopped: boolean; prevented: boolean } {
  let stopped = false;
  let prevented = false;
  fireReactProp(el, "onKeyDown", {
    key,
    repeat: false,
    isComposing: false,
    keyCode: key === "Enter" ? 13 : key === "Escape" ? 27 : 0,
    ...extra,
    stopPropagation: () => {
      stopped = true;
    },
    preventDefault: () => {
      prevented = true;
    },
  });
  return { stopped, prevented };
}

function makeScriptProps(
  overrides: Partial<ScriptStoryboardPanelProps> = {},
): ScriptStoryboardPanelProps {
  const doc = createDefaultScriptDocument();
  const cuts = createDefaultStoryboardCuts();
  return {
    scriptDocument: doc,
    cuts,
    selectedCutId: cuts[0]?.cutId ?? null,
    bibleEntries: [],
    highlightedTarget: null,
    onImportScriptText: vi.fn(),
    onReviseScriptText: vi.fn(),
    onEditBeatText: vi.fn(),
    onEditSceneMeta: vi.fn(),
    onBindLocation: vi.fn(),
    onBindCharacter: vi.fn(),
    onAutoBindBible: vi.fn(),
    onAssignBeatsToNewCut: vi.fn(),
    onAssignBeatsToExistingCut: vi.fn(),
    onUnassignBeatFromCut: vi.fn(),
    onSetCutDialogueApproved: vi.fn(),
    onApplyRevisionDecisions: vi.fn(),
    onSelectCut: vi.fn(),
    onJumpToCutSource: vi.fn(),
    onClearHighlight: vi.fn(),
    ...overrides,
  };
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("Issue #1207: 脚本コンテ変換パネル・セル・タイムシート編集画面の深掘り UI/UX 品質強化", () => {
  let harness: Harness | null = null;

  beforeEach(() => {
    celTimesheetActions.resetForTest();
  });

  afterEach(async () => {
    if (harness) {
      await harness.cleanup();
      harness = null;
    }
    celTimesheetActions.resetForTest();
    vi.restoreAllMocks();
  });

  it("S1: 狭幅折返し・端数/極小フォント・truncate・半透明修飾・既存契約差の維持", () => {
    // ScriptStoryboardPanel 契約
    expect(SCRIPT_SRC).toContain("flex-col");
    expect(SCRIPT_SRC).toContain("lg:flex-row");
    expect(SCRIPT_SRC).toContain("min-h-[32px]");
    expect(SCRIPT_SRC).not.toContain("truncate");
    expect(SCRIPT_SRC).not.toContain("line-clamp-1");
    expect(SCRIPT_SRC).not.toMatch(/disabled:opacity-\d+/);
    expect(SCRIPT_SRC).not.toMatch(/text-\[(?:\d+\.\d+|[0-9])px\]/);
    expect(SCRIPT_SRC).not.toContain("text-white");
    expect(SCRIPT_SRC).not.toMatch(/bg-\[var\(--status-(?:warn|danger|ok)\)\]\/(?:10|12|15)/);
    expect((SCRIPT_SRC.match(/重複時:/g) ?? []).length).toBe(1);
    expect((SCRIPT_SRC.match(/重複時の扱い/g) ?? []).length).toBe(0);

    // CelTimesheetStudioModal 契約
    expect(CEL_SRC).not.toContain("truncate");
    expect(CEL_SRC).not.toContain("line-clamp-1");
    expect(CEL_SRC).not.toMatch(/text-\[10\.5px\]/);
    expect(CEL_SRC).not.toMatch(/text-\[(?:\d+\.\d+|[0-9])px\]/);
    expect(CEL_SRC).toContain("disabled:opacity-100");
    expect(CEL_SRC).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(CEL_SRC).not.toContain("text-white");
    expect((CEL_SRC.match(/重複時の扱い/g) ?? []).length).toBe(1);

    const celHtml = renderToStaticMarkup(
      createElement(CelTimesheetStudioModal, { open: true, onClose: () => {} }),
    );
    expect(celHtml).not.toContain("M_a");
    expect(celHtml).not.toContain("E_blink");
    expect(celHtml).not.toContain("SYMBOL_NULL_CELL");
  });

  it("S2: ScriptStoryboardPanel の IME/repeat 保護と capture 経路 Escape LIFO・不可視フィードバック非消費", async () => {
    harness = installDom();
    const onEditBeatText = vi.fn();
    const props = makeScriptProps({ onEditBeatText });
    const firstBeat = props.scriptDocument?.scenes[0]?.beats[0];
    expect(firstBeat).toBeDefined();
    if (!firstBeat) return;

    await act(async () => {
      harness?.root.render(createElement(ScriptStoryboardPanel, props));
    });

    // クリーン状態ではグローバル Escape スタックへ登録しない
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // 共有ドロワーを開く → 不可視ではないので Escape 登録される
    const toggleBtn = harness.container.querySelector('[data-testid="script-exchange-toggle-btn"]');
    expect(toggleBtn).not.toBeNull();
    await act(async () => {
      toggleBtn?.click();
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // 空 JSON 読込でエラーフィードバック発生後、Escape でドロワーを閉じたあとは不可視フィードバックで Escape を消費しない
    const importBtn = harness.container.querySelector('[data-testid="script-import-json-btn"]');
    await act(async () => {
      importBtn?.click();
    });
    expect(
      harness.container
        .querySelector('[data-testid="script-exchange-feedback"]')
        ?.getAttribute("role"),
    ).toBe("alert");

    // まずインラインビート編集を開き、IME Enter/Escape 保護と capture Escape LIFO 順を検証
    const editBtn = harness.container.querySelector(
      `[data-testid="script-beat-edit-btn-${firstBeat.beatId}"]`,
    );
    await act(async () => {
      editBtn?.click();
    });
    const inlineInput = harness.container.querySelector(
      `[data-testid="script-beat-inline-input-${firstBeat.beatId}"]`,
    );
    expect(inlineInput).not.toBeNull();
    if (!inlineInput) return;

    await act(async () => {
      inlineInput.focus();
      setInputValue(inlineInput, "編集中テキスト");
    });

    // IME 変換中 Enter/Escape は確定・キャンセルせず stopPropagation
    const imeEnter = keyDownOn(inlineInput, "Enter", { isComposing: true });
    expect(imeEnter.stopped).toBe(true);
    expect(onEditBeatText).not.toHaveBeenCalled();

    const ime229Esc = keyDownOn(inlineInput, "Escape", { keyCode: 229 });
    expect(ime229Esc.stopped).toBe(true);
    expect(
      harness.container.querySelector(
        `[data-testid="script-beat-inline-input-${firstBeat.beatId}"]`,
      ),
    ).not.toBeNull();

    // window.event.repeat === true のときは capture Escape を抑止
    harness.win.event = { repeat: true };
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    harness.win.event = undefined;
    expect(inlineInput.value).toBe("編集中テキスト");

    // 1 回目 capture Escape: 編集中下書き復帰（stale closure ゼロ）
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(inlineInput.value).toBe(firstBeat.text);

    // 2 回目 capture Escape: インライン編集モード終了
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(
      harness.container.querySelector(
        `[data-testid="script-beat-inline-input-${firstBeat.beatId}"]`,
      ),
    ).toBeNull();

    // 3 回目 capture Escape: 共有ドロワー閉鎖
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(harness.container.querySelector('[data-testid="script-exchange-drawer"]')).toBeNull();
    // ドロワー閉後の不可視フィードバックでは Escape ハンドラが登録解除されていること
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  it("S2: CelTimesheetStudioModal の capture 経路 LIFO 閉鎖（下書き復帰→share→recipes→onClose）と Ctrl+Z repeat 抑止", async () => {
    harness = installDom();
    const onClose = vi.fn();

    await act(async () => {
      harness?.root.render(createElement(CelTimesheetStudioModal, { open: true, onClose }));
    });

    // recipes → share の順で開く
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-recipes-toggle"]')?.click();
    });
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-share-toggle"]')?.click();
    });

    // 開始コマ欄へ不正入力（フォーカス中）
    const startInput = harness.container.querySelector('[data-testid="cel-edit-start"]');
    expect(startInput).not.toBeNull();
    if (!startInput) return;
    await act(async () => {
      startInput.focus();
      setInputValue(startInput, "999.5");
    });

    // repeat=true の Escape は無視
    harness.win.event = { repeat: true };
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    harness.win.event = undefined;
    expect(startInput.value).toBe("999.5");
    expect(onClose).not.toHaveBeenCalled();

    // 1 回目: フォーカス中不正下書き復帰＋blur
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(startInput.value).toBe("1");
    expect(harness.container.querySelector('[data-testid="cel-share-drawer"]')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // 2 回目: 後から開いた share ドロワーのみ閉鎖
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(harness.container.querySelector('[data-testid="cel-share-drawer"]')).toBeNull();
    expect(harness.container.querySelector('[data-testid="cel-recipes-drawer"]')).not.toBeNull();

    // 3 回目: recipes ドロワー閉鎖
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(harness.container.querySelector('[data-testid="cel-recipes-drawer"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // 4 回目: モーダル本体閉鎖
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Ctrl+Z repeat 保護
    await act(async () => {
      celTimesheetActions.updateCellLabel("mouth", "M_a", "口A（1）");
      celTimesheetActions.updateCellLabel("mouth", "M_a", "口A（2）");
    });
    const undoBefore = getCelTimesheetState().undoCount;
    await act(async () => {
      harness?.win.dispatchKey({
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        repeat: true,
        defaultPrevented: false,
        target: harness.container,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    });
    expect(getCelTimesheetState().undoCount).toBe(undoBefore);
  });

  it("S3: 生文字列下書き・全角正規化・1始まり尺上限境界・汚染キー拒否・不正追加拒否・コミット後下書きクリア", async () => {
    harness = installDom();
    await act(async () => {
      harness?.root.render(
        createElement(CelTimesheetStudioModal, { open: true, onClose: () => {} }),
      );
    });

    const startInput = harness.container.querySelector('[data-testid="cel-edit-start"]');
    const durInput = harness.container.querySelector('[data-testid="cel-edit-duration"]');
    const newKeyInput = harness.container.querySelector('[data-testid="cel-edit-new-key"]');
    const newLabelInput = harness.container.querySelector('[data-testid="cel-edit-new-label"]');
    const applyBtn = harness.container.querySelector('[data-testid="cel-edit-apply-btn"]');
    const addBtn = harness.container.querySelector('[data-testid="cel-add-btn"]');
    expect(startInput?.type || startInput?.getAttribute("type")).toBe("text");
    expect(startInput?.getAttribute("maxlength")).toBeNull();
    if (!startInput || !durInput || !newKeyInput || !newLabelInput || !applyBtn || !addBtn) return;

    // 小数入力は生文字列のまま保持し aria-invalid + role="alert"
    await act(async () => {
      setInputValue(durInput, "2.5");
    });
    await act(async () => {
      applyBtn.click();
    });
    expect(durInput.value).toBe("2.5");
    expect(durInput.getAttribute("aria-invalid")).toBe("true");
    expect(
      harness.container.querySelector('[data-testid="cel-feedback"]')?.getAttribute("role"),
    ).toBe("alert");

    // 追加ボタンでも不正な尺を || 2 で無言補正しない
    const countBeforeAdd =
      getCelTimesheetState().layers.find((l) => l.id === "mouth")?.exposures.length ?? 0;
    await act(async () => {
      addBtn.click();
    });
    expect(getCelTimesheetState().layers.find((l) => l.id === "mouth")?.exposures.length).toBe(
      countBeforeAdd,
    );

    // 新規絵番号 __proto__ 汚染拒否
    await act(async () => {
      setInputValue(startInput, "１");
      setInputValue(durInput, "３");
      setInputValue(newKeyInput, "__proto__");
      setInputValue(newLabelInput, "悪意");
    });
    await act(async () => {
      applyBtn.click();
    });
    expect(newKeyInput.getAttribute("aria-invalid")).toBe("true");

    // 絵名のみ・番号空を拒否
    await act(async () => {
      setInputValue(newKeyInput, "  ");
      setInputValue(newLabelInput, "ラベルだけ");
    });
    await act(async () => {
      applyBtn.click();
    });
    expect(newKeyInput.getAttribute("aria-invalid")).toBe("true");

    // 1始まり境界 start=120, duration=1（重なりチェックは別区間なしのため受理可、bg 等 1..120 ではテスト用に 1, 120 の前に 120, 1 相当を別区間検証）
    // mouth の末尾空領域: 120, 1 は正当範囲内
    await act(async () => {
      setInputValue(newKeyInput, "");
      setInputValue(newLabelInput, "");
      setInputValue(startInput, "１２０");
      setInputValue(durInput, "１");
    });
    await act(async () => {
      applyBtn.click();
    });
    expect(startInput.getAttribute("aria-invalid")).toBeNull();
    expect(durInput.getAttribute("aria-invalid")).toBeNull();
    expect(
      getCelTimesheetState()
        .layers.find((l) => l.id === "mouth")
        ?.exposures.some((r) => r.id === "m_0" && r.startFrame === 119 && r.durationFrames === 1),
    ).toBe(true);

    // コミット後 Undo したら下書きが覆い隠さず 1 に戻る
    await act(async () => {
      celTimesheetActions.undo();
    });
    expect(startInput.value).toBe("1");
  });

  it("S4: JSON 1MiB/非再帰深さ/汚染キー/キー制御文字/非有限/0件保持・XDTS ヘッダー除去・FileReader 世代管理・永続化ロールバック", async () => {
    harness = installDom();
    const onRevise = vi.fn();
    const props = makeScriptProps({ onReviseScriptText: onRevise });
    await act(async () => {
      harness?.root.render(createElement(ScriptStoryboardPanel, props));
    });

    // ドロワー閉時に過大ファイルを読み込んでも常時可視 role="alert" が表示される
    const fileInput = harness.container.querySelector('input[type="file"]');
    expect(fileInput).not.toBeNull();
    if (fileInput) {
      fileInput.files = [{ name: "huge.txt", size: 1_048_577 }];
      await act(async () => {
        fireReactProp(fileInput, "onChange", { target: fileInput, currentTarget: fileInput });
      });
      expect(
        harness.container
          .querySelector('[data-testid="script-global-alert"]')
          ?.getAttribute("role"),
      ).toBe("alert");

      // 連続選択で古い FileReader.onload を破棄
      fileInput.files = [{ name: "first.txt", size: 100 }];
      await act(async () => {
        fireReactProp(fileInput, "onChange", { target: fileInput, currentTarget: fileInput });
      });
      const firstReader = MockFileReader.instances[0];
      fileInput.files = [{ name: "second.txt", size: 100 }];
      await act(async () => {
        fireReactProp(fileInput, "onChange", { target: fileInput, currentTarget: fileInput });
      });
      const secondReader = MockFileReader.instances[1];
      expect(firstReader.aborted).toBe(true);
      await act(async () => {
        firstReader.emitLoad("○ 古い場面\nアオイ「無視」");
      });
      expect(props.onImportScriptText).not.toHaveBeenCalled();
      await act(async () => {
        secondReader.emitLoad("○ 新しい場面\nアオイ「採用」");
      });
      expect(props.onImportScriptText).toHaveBeenCalledTimes(1);
    }

    // 共有 JSON: 汚染キー・深さ超過・キー制御文字・非有限数値・0件保持
    await act(async () => {
      harness?.container.querySelector('[data-testid="script-exchange-toggle-btn"]')?.click();
    });
    const exArea = harness.container.querySelector('[data-testid="script-exchange-textarea"]');
    const exImport = harness.container.querySelector('[data-testid="script-import-json-btn"]');
    if (!exArea || !exImport) return;

    const badPayloads = [
      `{"schema":"${SCRIPT_BREAKDOWN_PACK_SCHEMA}","__proto__":{"polluted":1},"scenes":[]}`,
      `{"schema":"${SCRIPT_BREAKDOWN_PACK_SCHEMA}","bad\u0007key":1,"scenes":[]}`,
      `{"schema":"${SCRIPT_BREAKDOWN_PACK_SCHEMA}","num":1e309,"scenes":[]}`,
      `${"[".repeat(26)}1${"]".repeat(26)}`,
    ];
    for (const payload of badPayloads) {
      await act(async () => {
        setInputValue(exArea, payload);
      });
      await act(async () => {
        exImport.click();
      });
      expect(exArea.getAttribute("aria-invalid")).toBe("true");
      expect(exArea.value).toBe(payload);
      expect(
        harness.container
          .querySelector('[data-testid="script-exchange-feedback"]')
          ?.getAttribute("role"),
      ).toBe("alert");
    }

    // 重複のみ skip (0件) も role="alert" + aria-invalid + 下書き保持
    const firstLoc = props.scriptDocument?.scenes[0]?.locationName ?? "喫茶店";
    const dupOnly = JSON.stringify({
      schema: SCRIPT_BREAKDOWN_PACK_SCHEMA,
      title: "重複のみ",
      scenes: [
        {
          sceneCode: "S01",
          heading: firstLoc,
          locationName: firstLoc,
          beats: [{ kind: "action", text: "保持" }],
        },
      ],
    });
    await act(async () => {
      setInputValue(exArea, dupOnly);
    });
    await act(async () => {
      exImport.click();
    });
    expect(exArea.getAttribute("aria-invalid")).toBe("true");
    expect(exArea.value).toBe(dupOnly);
    expect(onRevise).not.toHaveBeenCalled();

    // CelTimesheetStudioModal: XDTS ヘッダー付き正当データ受理・汚染 XDTS 拒否・永続化失敗ロールバック・クリップボード失敗検知
    await harness.cleanup();
    harness = installDom();
    await act(async () => {
      harness?.root.render(
        createElement(CelTimesheetStudioModal, { open: true, onClose: () => {} }),
      );
    });
    const xdtsArea = harness.container.querySelector('[data-testid="cel-xdts-textarea"]');
    const xdtsImport = harness.container.querySelector('[data-testid="cel-xdts-import-btn"]');
    expect(xdtsArea && xdtsImport).toBeTruthy();
    if (xdtsArea && xdtsImport) {
      const validXdts = celTimesheetToXdts(getCelTimesheetState());
      await act(async () => {
        setInputValue(xdtsArea, validXdts);
      });
      await act(async () => {
        xdtsImport.click();
      });
      expect(xdtsArea.getAttribute("aria-invalid")).toBeNull();

      await act(async () => {
        setInputValue(xdtsArea, 'exchangeDigitalTimeSheet Save Data\n{"bad\u0001k":1}');
      });
      await act(async () => {
        xdtsImport.click();
      });
      expect(xdtsArea.getAttribute("aria-invalid")).toBe("true");
      expect(
        harness.container.querySelector('[data-testid="cel-xdts-status"]')?.getAttribute("role"),
      ).toBe("alert");
    }

    // 永続化失敗ロールバック（元が null なら removeItem、読み戻し失敗ならロールバック）
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-recipes-toggle"]')?.click();
    });
    const recipeName = harness.container.querySelector('[data-testid="cel-recipe-name-input"]');
    const recipeSave = harness.container.querySelector('[data-testid="cel-recipe-save-btn"]');
    if (recipeName && recipeSave) {
      harness.storage.corruptNextRead = null;
      harness.storage.throwOnSet = true;
      await act(async () => {
        setInputValue(recipeName, "失敗レシピ");
      });
      await act(async () => {
        recipeSave.click();
      });
      harness.storage.throwOnSet = false;
      expect(harness.storage.getItem(CEL_RECIPE_STORAGE_KEY)).toBeNull();
      expect(
        harness.container.querySelector('[data-testid="cel-tools-feedback"]')?.getAttribute("role"),
      ).toBe("alert");
      expect(
        harness.container.querySelector('[data-testid="cel-recipe-item-失敗レシピ"]'),
      ).toBeNull();

      // getItem 例外時も失敗扱い
      harness.storage.throwOnGet = true;
      await act(async () => {
        recipeSave.click();
      });
      harness.storage.throwOnGet = false;
      expect(
        harness.container.querySelector('[data-testid="cel-tools-feedback"]')?.getAttribute("role"),
      ).toBe("alert");
    }

    // 進行表 JSON 0件拒否 & クリップボード拒否で誤成功しない
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-share-toggle"]')?.click();
    });
    const shareArea = harness.container.querySelector('[data-testid="cel-share-textarea"]');
    const shareImport = harness.container.querySelector('[data-testid="cel-share-import-btn"]');
    const shareCopy = harness.container.querySelector('[data-testid="cel-share-copy-btn"]');
    if (shareArea && shareImport && shareCopy) {
      const emptyPack = JSON.stringify({
        schema: CEL_PACK_SCHEMA,
        version: CEL_PACK_VERSION,
        fps: 24,
        totalFrames: 120,
        layers: [],
        recipes: [],
      });
      await act(async () => {
        setInputValue(shareArea, emptyPack);
      });
      await act(async () => {
        shareImport.click();
      });
      expect(shareArea.getAttribute("aria-invalid")).toBe("true");
      expect(shareArea.value).toBe(emptyPack);

      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: {
          clipboard: {
            writeText: vi.fn().mockRejectedValue(new Error("denied")),
          },
        },
      });
      await act(async () => {
        shareCopy.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(
        harness.container.querySelector('[data-testid="cel-tools-feedback"]')?.getAttribute("role"),
      ).toBe("alert");
      expect(
        harness.container.querySelector('[data-testid="cel-tools-feedback"]')?.textContent,
      ).not.toContain("コピーしました");
    }
  });

  it("S5: (op, targetId) マイクロタスクロック・例外時ロールバック・StrictMode Undo/Redo 耐性", async () => {
    harness = installDom();
    let shouldThrow = false;
    const onCreateCut = vi.fn(() => {
      if (shouldThrow) throw new Error("カット作成失敗");
    });
    const onSelectCut = vi.fn();
    const props = makeScriptProps({
      onAssignBeatsToNewCut: onCreateCut,
      onSelectCut,
    });
    const beatId = props.scriptDocument?.scenes[0]?.beats[0]?.beatId ?? "";

    await act(async () => {
      harness?.root.render(
        createElement(StrictMode, null, createElement(ScriptStoryboardPanel, props)),
      );
    });

    const createBtn = harness.container.querySelector(
      `[data-testid="script-beat-create-cut-${beatId}"]`,
    );
    expect(createBtn).not.toBeNull();

    // 同一ティック二重クリックは 1 回に抑止、別操作は干渉しない
    await act(async () => {
      createBtn?.click();
      createBtn?.click();
    });
    expect(onCreateCut).toHaveBeenCalledTimes(1);

    await flushMicrotasks();

    // 例外発生時はロック即解放＆role="alert" 可視化
    shouldThrow = true;
    await act(async () => {
      createBtn?.click();
    });
    expect(
      harness.container.querySelector('[data-testid="script-global-alert"]')?.textContent,
    ).toContain("カット作成失敗");
    shouldThrow = false;
    await act(async () => {
      createBtn?.click();
    });
    expect(onCreateCut).toHaveBeenCalledTimes(3);

    // CelTimesheetStudioModal StrictMode Undo/Redo 1回のみ進行
    await harness.cleanup();
    harness = installDom();
    celTimesheetActions.updateCellLabel("mouth", "M_a", "口A（1）");
    celTimesheetActions.updateCellLabel("mouth", "M_a", "口A（2）");
    await act(async () => {
      harness?.root.render(
        createElement(
          StrictMode,
          null,
          createElement(CelTimesheetStudioModal, { open: true, onClose: () => {} }),
        ),
      );
    });
    const undoBtn = harness.container.querySelector('[data-testid="cel-undo-btn"]');
    await act(async () => {
      undoBtn?.click();
      undoBtn?.click();
    });
    expect(getCelTimesheetState().layers.find((l) => l.id === "mouth")?.cellLabels.M_a).toBe(
      "口A（1）",
    );
  });

  it("S6: useId() 一意化・脚本切替/null 遷移リセット・同一対象外部更新下書き保護・削除再アンカー・リセット全初期化", async () => {
    harness = installDom();
    const docA: ScriptDocument = parseJapaneseScriptText("○ 喫茶店・朝\nアオイ「おはよう」", {
      title: "脚本A",
      bibleEntries: [],
    });
    const docB: ScriptDocument = parseJapaneseScriptText("○ 駅・夜\nレン「おつかれ」", {
      title: "脚本B",
      bibleEntries: [],
    });

    // 2 インスタンス同時マウントで ID 衝突ゼロ
    await act(async () => {
      harness?.root.render(
        createElement(
          "div",
          null,
          createElement(ScriptStoryboardPanel, makeScriptProps({ scriptDocument: docA })),
          createElement(ScriptStoryboardPanel, makeScriptProps({ scriptDocument: docB })),
        ),
      );
    });
    const ids = harness.container
      .querySelectorAll("[id]")
      .map((el) => el.id)
      .filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);

    // 同一 scriptId 外部更新では dirty 下書きを保護し、別 scriptId / null 遷移で全初期化
    await act(async () => {
      harness?.root.render(
        createElement(ScriptStoryboardPanel, makeScriptProps({ scriptDocument: docA })),
      );
    });
    await act(async () => {
      harness?.container.querySelector('[data-testid="script-submode-raw-btn"]')?.click();
    });
    const titleInput = harness.container.querySelector('[data-testid="script-title-input"]');
    if (titleInput) {
      await act(async () => {
        titleInput.focus();
        setInputValue(titleInput, "未保存タイトル");
      });
    }
    const docAUpdated: ScriptDocument = { ...docA, title: "外部更新タイトル" };
    await act(async () => {
      harness?.root.render(
        createElement(ScriptStoryboardPanel, makeScriptProps({ scriptDocument: docAUpdated })),
      );
    });
    expect(titleInput?.value).toBe("未保存タイトル");

    await act(async () => {
      harness?.root.render(
        createElement(ScriptStoryboardPanel, makeScriptProps({ scriptDocument: docB })),
      );
    });
    expect(titleInput?.value).toBe("脚本B");

    await act(async () => {
      harness?.root.render(
        createElement(ScriptStoryboardPanel, makeScriptProps({ scriptDocument: null })),
      );
    });
    expect(titleInput?.value).toBe("本編脚本");

    // CelTimesheetStudioModal: 削除再アンカー & リセット全初期化
    await harness.cleanup();
    harness = installDom();
    await act(async () => {
      harness?.root.render(
        createElement(CelTimesheetStudioModal, { open: true, onClose: () => {} }),
      );
    });
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-delete-btn"]')?.click();
    });
    const startAfterDel = harness.container.querySelector('[data-testid="cel-edit-start"]');
    expect(startAfterDel?.value).toBe("4");

    const filterInput = harness.container.querySelector('[data-testid="cel-filter-search-input"]');
    const newKeyInput = harness.container.querySelector('[data-testid="cel-edit-new-key"]');
    if (filterInput && newKeyInput) {
      await act(async () => {
        setInputValue(filterInput, "口");
        setInputValue(newKeyInput, "TMP");
      });
    }
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-reset-btn"]')?.click();
    });
    expect(filterInput?.value).toBe("");
    expect(newKeyInput?.value).toBe("");
  });

  it("監査回帰 (B1〜B6・M1〜M3): Escape 誤コミット防止・空白絵番号拒否・検索 alert/describedby・onabort・異層貼付同期・消失場面エラー掃除・例外保護", async () => {
    harness = installDom();
    const onEditSceneMeta = vi.fn();
    const baseDoc = createDefaultScriptDocument();
    const s0 = baseDoc.scenes[0];
    const props = makeScriptProps({ scriptDocument: baseDoc, onEditSceneMeta });
    await act(async () => {
      harness?.root.render(createElement(ScriptStoryboardPanel, props));
    });

    // B1: 場所欄の有効下書き・不正下書きを Escape したとき onBlur による誤コミット／エラー再点灯が起きない
    const locInput = harness.container.querySelector(`input[aria-label="${s0.sceneCode} の場所"]`);
    expect(locInput).not.toBeNull();
    if (locInput) {
      await act(async () => {
        locInput.focus();
        setInputValue(locInput, "一時変更場所");
      });
      await act(async () => {
        keyDownOn(locInput, "Escape");
      });
      expect(onEditSceneMeta).not.toHaveBeenCalled();
      expect(locInput.value).toBe(s0.locationName);

      // repeat Delete は stopPropagation される (M1)
      const repDel = keyDownOn(locInput, "Delete", { repeat: true });
      expect(repDel.stopped).toBe(true);

      // 制御文字入力 → Escape 復帰後に aria-invalid が再点灯しない
      await act(async () => {
        locInput.focus();
        setInputValue(locInput, "壊れ\u0007");
      });
      await act(async () => {
        locInput.blur();
      });
      expect(locInput.getAttribute("aria-invalid")).toBe("true");
      await act(async () => {
        locInput.focus();
      });
      await act(async () => {
        invokeTopModalEscapeHandler();
      });
      expect(locInput.getAttribute("aria-invalid")).toBeNull();
      expect(locInput.value).toBe(s0.locationName);
    }

    // B6: 同一 scriptId 外部更新で消失した場面のエラーが掃除される
    const locInput2 = harness.container.querySelector(`input[aria-label="${s0.sceneCode} の場所"]`);
    if (locInput2) {
      await act(async () => {
        locInput2.focus();
        setInputValue(locInput2, "消える\u0007");
      });
      await act(async () => {
        locInput2.blur();
      });
      expect(locInput2.getAttribute("aria-invalid")).toBe("true");
    }
    const shrunkDoc: ScriptDocument = {
      ...baseDoc,
      scenes: baseDoc.scenes.slice(1),
    };
    await act(async () => {
      harness?.root.render(
        createElement(
          ScriptStoryboardPanel,
          makeScriptProps({ scriptDocument: shrunkDoc, onEditSceneMeta }),
        ),
      );
    });
    expect(harness.container.querySelector('[role="alert"]')).toBeNull();

    // B4: FileReader.onabort 時に role="alert" を通知
    const fileInput = harness.container.querySelector('input[type="file"]');
    if (fileInput) {
      const beforeCount = MockFileReader.instances.length;
      fileInput.files = [{ name: "abort.txt", size: 50 }];
      await act(async () => {
        fireReactProp(fileInput, "onChange", { target: fileInput, currentTarget: fileInput });
      });
      const abortReader = MockFileReader.instances[beforeCount];
      await act(async () => {
        abortReader?.abort();
      });
      expect(
        harness.container.querySelector('[data-testid="script-global-alert"]')?.textContent,
      ).toContain("中断");
    }

    // CelTimesheetStudioModal: B2 / B3 / B5 / saveXdtsSession & triggerDownload 例外 / mouth 消失再アンカー
    await harness.cleanup();
    harness = installDom();
    await act(async () => {
      harness?.root.render(
        createElement(CelTimesheetStudioModal, { open: true, onClose: () => {} }),
      );
    });

    // B2: 空白のみ cel-edit-new-key（ラベル空時）を拒否
    const newKey = harness.container.querySelector('[data-testid="cel-edit-new-key"]');
    const newLabel = harness.container.querySelector('[data-testid="cel-edit-new-label"]');
    const applyBtn = harness.container.querySelector('[data-testid="cel-edit-apply-btn"]');
    if (newKey && newLabel && applyBtn) {
      await act(async () => {
        setInputValue(newKey, "   ");
        setInputValue(newLabel, "");
      });
      await act(async () => {
        applyBtn.click();
      });
      expect(newKey.getAttribute("aria-invalid")).toBe("true");
    }

    // B3: cel-filter-search-input / cel-recipe-search-input の aria-describedby + role="alert"
    const filterInput = harness.container.querySelector('[data-testid="cel-filter-search-input"]');
    if (filterInput) {
      await act(async () => {
        setInputValue(filterInput, "a\u0007b");
      });
      const descId = filterInput.getAttribute("aria-describedby");
      expect(descId).toBeTruthy();
      expect(harness.container.querySelector(`#${descId}`)?.getAttribute("role")).toBe("alert");
    }
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-recipes-toggle"]')?.click();
    });
    const recSearch = harness.container.querySelector('[data-testid="cel-recipe-search-input"]');
    if (recSearch) {
      await act(async () => {
        setInputValue(recSearch, "r\u0001s");
      });
      const recDescId = recSearch.getAttribute("aria-describedby");
      expect(recDescId).toBeTruthy();
      expect(harness.container.querySelector(`#${recDescId}`)?.getAttribute("role")).toBe("alert");
    }

    // B5: 異層コピー → mouth 貼付時に editCellChoice が空セルへズレない
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-run-e_1"]')?.click();
    });
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-copy-btn"]')?.click();
    });
    const pasteLayer = harness.container.querySelector('[data-testid="cel-paste-layer"]');
    const pasteStart = harness.container.querySelector('[data-testid="cel-paste-start"]');
    if (pasteLayer && pasteStart) {
      await act(async () => {
        setInputValue(pasteLayer, "mouth");
        setInputValue(pasteStart, "80");
      });
    }
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-paste-btn"]')?.click();
    });
    const cellSelect = harness.container.querySelector('[data-testid="cel-edit-cell-select"]');
    expect(cellSelect?.value).not.toBe("__BLANK__");

    // saveXdtsSession 例外時に成功表示しない
    harness.storage.throwOnSet = true;
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-xdts-open-studio-btn"]')?.click();
    });
    harness.storage.throwOnSet = false;
    expect(
      harness.container.querySelector('[data-testid="cel-xdts-status"]')?.getAttribute("role"),
    ).toBe("alert");

    // triggerDownloadSafe: createObjectURL 例外時に role="alert" を出す
    const origUrl = globalThis.URL;
    const fakeRevoke = vi.fn();
    Object.defineProperty(globalThis, "URL", {
      configurable: true,
      value: {
        createObjectURL: () => "blob:test-1207",
        revokeObjectURL: fakeRevoke,
      },
    });
    const origCreate = harness.doc.createElement.bind(harness.doc);
    vi.spyOn(harness.doc, "createElement").mockImplementation((tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "a") {
        el.click = () => {
          throw new Error("download click boom");
        };
      }
      return el;
    });
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-xdts-download-btn"]')?.click();
    });
    expect(fakeRevoke).toHaveBeenCalledWith("blob:test-1207");
    expect(
      harness.container.querySelector('[data-testid="cel-xdts-status"]')?.getAttribute("role"),
    ).toBe("alert");
    Object.defineProperty(globalThis, "URL", { configurable: true, value: origUrl });

    // 外部 XDTS 取込で mouth 層消失時に pasteLayerId が実在層へ再アンカーされる
    const noMouthXdts = celTimesheetToXdts({
      fps: 24,
      totalFrames: 24,
      layers: [
        {
          id: "bg_only",
          name: "背景のみ",
          zOrder: 0,
          cellLabels: { BG: "空" },
          exposures: [{ id: "bg0", startFrame: 0, durationFrames: 24, cellKey: "BG", hold: true }],
        },
      ],
    });
    await act(async () => {
      const imp = celTimesheetActions.importFromXdtsText(noMouthXdts);
      expect(imp.ok).toBe(true);
    });
    const updatedPasteLayer = harness.container.querySelector('[data-testid="cel-paste-layer"]');
    expect(updatedPasteLayer).not.toBeNull();
    const pasteProps = updatedPasteLayer ? getReactProps(updatedPasteLayer) : null;
    expect(pasteProps?.value).toBe("bg_only");
    expect(updatedPasteLayer?.querySelectorAll("option").map((o) => o.value)).toEqual(["bg_only"]);
  });
});
