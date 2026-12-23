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
  getShotCastingState,
  getWorldBibleState,
  shotCastingActions,
  type WorldBibleContext,
  WorldBibleEditor,
  type WorldBibleEntry,
  WorldBibleWorkspace,
  worldBibleActions,
} from "../features/bible";
import {
  assetLibraryActions,
  createBrowserAssetLibraryClient,
  createSeedLibraryEntries,
  getAssetLibraryState,
} from "../features/library";
import type { AssetLibraryEntryDto_Serialize } from "../generated/bindings";

const REPO_ROOT = process.cwd();
const WORKSPACE_SRC_PATH = resolve(REPO_ROOT, "src/features/bible/WorldBibleWorkspace.tsx");
const EDITOR_SRC_PATH = resolve(REPO_ROOT, "src/features/bible/WorldBibleEditor.tsx");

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
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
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
    for (let i = path.length - 1; i >= 0; i--) {
      const node = path[i];
      if (!node) continue;
      ev.currentTarget = node;
      if (node.dispatchListeners(ev.type, ev, true)) return !ev.defaultPrevented;
      if (ev.propagationStopped) return !ev.defaultPrevented;
    }
    for (let i = 0; i < path.length; i++) {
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
      }
    }
    return !ev.defaultPrevented;
  }
  querySelectorAll(selector: string): TestElement[] {
    const out: TestElement[] = [];
    const match = (el: TestElement): boolean => {
      if (selector.startsWith("[data-testid=")) {
        const expected = selector.slice('[data-testid="'.length, -2);
        return el.getAttribute("data-testid") === expected;
      }
      if (selector.startsWith("[role=")) {
        const expected = selector.slice('[role="'.length, -2);
        return el.getAttribute("role") === expected;
      }
      if (selector.startsWith("#")) {
        return el.id === selector.slice(1);
      }
      return el.tagName.toLowerCase() === selector.toLowerCase();
    };
    const walk = (node: TestNode) => {
      for (const ch of node.childNodes) {
        if (ch instanceof TestElement) {
          if (match(ch)) out.push(ch);
          walk(ch);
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
  private listeners = new Map<string, ListenerEntry[]>();
  Element = TestElement;
  HTMLElement = TestElement;
  HTMLIFrameElement = class HTMLIFrameElement extends TestElement {};
  Node = TestNode;
  navigator: { clipboard?: { writeText: (text: string) => Promise<void> } } = {};
  setTimeout = (...args: Parameters<typeof globalThis.setTimeout>) =>
    globalThis.setTimeout(...args);
  clearTimeout = (...args: Parameters<typeof globalThis.clearTimeout>) =>
    globalThis.clearTimeout(...args);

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
    ev.target = null;
    ev.currentTarget = this;
    if (this.dispatchListeners(ev.type, ev, true)) return !ev.defaultPrevented;
    this.dispatchListeners(ev.type, ev, false);
    return !ev.defaultPrevented;
  }
}

class TestDocument extends TestNode {
  defaultView: TestWindow;
  body: TestElement;
  documentElement: TestElement;
  activeElement: TestElement;
  constructor(win: TestWindow) {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.defaultView = win;
    this.documentElement = new TestElement("html", this);
    this.body = new TestElement("body", this);
    this.activeElement = this.body;
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string) {
    return new TestElement(tag, this);
  }
  createElementNS(_ns: string, tag: string) {
    return new TestElement(tag, this);
  }
  createTextNode(text: string) {
    return new TestText(text, this);
  }
  createComment(data: string) {
    return new TestComment(data, this);
  }
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(idx: number) {
      return Array.from(map.keys())[idx] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function getReactProps(el: TestElement): Record<string, unknown> | null {
  const rec = el as unknown as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (key.startsWith("__reactProps$")) {
      return rec[key] as Record<string, unknown>;
    }
  }
  return null;
}

function fireReactProp(el: TestElement, propName: string, ev: TestEvent) {
  let cur: TestNode | null = el;
  while (cur) {
    if (cur instanceof TestElement) {
      const props = getReactProps(cur);
      const fn = props?.[propName];
      if (typeof fn === "function") {
        ev.currentTarget = cur;
        fn(ev);
        if (ev.propagationStopped) return;
      }
    }
    if (!ev.bubbles) break;
    cur = cur.parentNode;
  }
}

function setReactInputValue(el: TestElement, value: string) {
  el.value = value;
  const ev = new TestEvent("change", { bubbles: true, cancelable: true });
  ev.target = el;
  fireReactProp(el, "onChange", ev);
}

function dispatchKeyDown(el: TestElement, init: Record<string, unknown>) {
  const ev = new TestEvent("keydown", { bubbles: true, cancelable: true, ...init });
  ev.target = el;
  const winObj = el.ownerDocument?.defaultView;
  if (winObj) {
    ev.currentTarget = winObj;
    if (winObj.dispatchListeners("keydown", ev, true)) return ev;
  }
  if (!ev.immediateStopped && !ev.propagationStopped) {
    fireReactProp(el, "onKeyDown", ev);
  }
  return ev;
}

function getByTestId(root: TestElement, testId: string): TestElement {
  const el = root.querySelector(`[data-testid="${testId}"]`);
  if (!el) throw new Error(`Element with data-testid="${testId}" not found`);
  return el;
}

const CONTEXT_A: WorldBibleContext = {
  projectId: "proj_qa_a",
  projectTitle: "QA作品A",
  seriesId: "series_qa_1",
  seriesTitle: "QAシリーズ1",
  sharedScopeId: "scope_qa_1",
  episodeId: "ep_1",
  episodeTitle: "第1話",
  episodeNumber: 1,
};

const CONTEXT_B: WorldBibleContext = {
  projectId: "proj_qa_b",
  projectTitle: "QA作品B",
  seriesId: "series_qa_2",
  seriesTitle: "QAシリーズ2",
  sharedScopeId: "scope_qa_2",
  episodeId: "ep_2",
  episodeTitle: "第2話",
  episodeNumber: 2,
};

const REAL_CONSOLE_ERROR = console.error;
let win: TestWindow;
let doc: TestDocument;
let container: TestElement;
let root: Root;
let consoleErrors: string[];

function setupDom() {
  win = new TestWindow();
  doc = new TestDocument(win);
  container = doc.createElement("div");
  doc.body.appendChild(container);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("HTMLElement", TestElement);
  vi.stubGlobal("HTMLIFrameElement", win.HTMLIFrameElement);
  vi.stubGlobal("Element", TestElement);
  vi.stubGlobal("Node", TestNode);
  vi.stubGlobal("Text", TestText);
  vi.stubGlobal("Event", TestEvent);
  vi.stubGlobal("navigator", win.navigator);
  vi.stubGlobal("localStorage", createMemoryStorage());
  consoleErrors = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    consoleErrors.push(args.map(String).join(" "));
    REAL_CONSOLE_ERROR.apply(console, args);
  });
  root = createRoot(container as unknown as HTMLElement);
}

function makeMockStudioForEscape(): StudioStateController {
  return {
    exportModalOpen: false,
    setExportModalOpen: vi.fn(),
  } as unknown as StudioStateController;
}

function installStudioCaptureEscape() {
  const studio = makeMockStudioForEscape();
  const listener = (ev: unknown) => {
    handleStudioPriorityShortcutKeyDown(ev as KeyboardEvent, studio, {
      activeStudioMode: "bible",
    });
  };
  win.addEventListener("keydown", listener, true);
  return () => win.removeEventListener("keydown", listener, true);
}

function makeEntry(overrides: Partial<WorldBibleEntry> = {}): WorldBibleEntry {
  return {
    entryId: "wb_test_1",
    kind: "character",
    title: "主人公 アオイ",
    disambiguationTag: "第1話",
    scope: "series",
    seriesId: "series_qa_1",
    sharedScopeId: "scope_qa_1",
    projectId: null,
    summary: "落ち着いた性格。",
    rules: ["A", "B", "A"],
    details: "背景メモ。",
    tags: ["主要"],
    linkedSamples: [],
    createdAtIso: "2026-12-23T00:00:00.000Z",
    updatedAtIso: "2026-12-23T00:00:00.000Z",
    ...overrides,
  };
}

describe("設定資料ワークスペース・項目編集画面 全面QA (Issue #1104)", () => {
  beforeEach(() => {
    worldBibleActions.resetAllForTests();
    shotCastingActions.resetAllForTests();
    assetLibraryActions.resetStore(
      createBrowserAssetLibraryClient({ initialEntries: createSeedLibraryEntries() }),
    );
    setupDom();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
    const warnings = consoleErrors.filter(
      (msg) =>
        msg.includes("same key") ||
        msg.includes("not wrapped in act") ||
        msg.includes('unique "key"'),
    );
    expect(warnings).toEqual([]);
    worldBibleActions.resetAllForTests();
    shotCastingActions.resetAllForTests();
    assetLibraryActions.resetStore();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("シナリオ 1-3 / 1-4: 対象2ファイルの静的スタイル・統一無効ボタンスタイル監査", () => {
    for (const filePath of [WORKSPACE_SRC_PATH, EDITOR_SRC_PATH]) {
      const src = readFileSync(filePath, "utf-8");
      // 端数・微小フォントサイズゼロ
      expect(src).not.toMatch(/text-\[(?:[0-9](?:\.[0-9]+)?|10\.5|11\.5)px\]/);
      // brightness 依存ホバーゼロ
      expect(src).not.toContain("brightness-110");
      // 半透明 disabled ゼロ
      expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
      // Tailwind 固定パレット直書きゼロ
      expect(src).not.toMatch(
        /\b(?:bg|text|border|fill)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}\b/,
      );
      // 固定 hex / rgba 直書きゼロ
      expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(src).not.toMatch(/rgba?\(/);
      // disabled を持つ全ボタンが統一無効スタイル（border 予約含む）を持つ
      expect(src).toContain("disabled:border-[var(--select-border-disabled)]");
      expect(src).toContain("disabled:bg-[var(--select-bg-disabled)]");
      expect(src).toContain("disabled:text-[var(--select-fg-disabled)]");
      expect(src).toContain("disabled:opacity-100");
    }
    const workspaceSrc = readFileSync(WORKSPACE_SRC_PATH, "utf-8");
    expect(workspaceSrc).toContain("min-h-[36px]");
    expect(workspaceSrc).toContain("flex-wrap");
    expect(workspaceSrc).toContain("overflow-x-auto");
    expect(workspaceSrc).toContain("md:flex-row");
  });

  it("シナリオ 1-5: 見本サムネ失敗時に3箇所すべてで代替画像へフォールバックし無限ループしない", async () => {
    const library = createSeedLibraryEntries();
    const first = library[0] as AssetLibraryEntryDto_Serialize;
    const second = library[1] as AssetLibraryEntryDto_Serialize;
    const entry = makeEntry({
      linkedSamples: [
        {
          assetId: first.id,
          roleLabel: "正本",
          capturedTitle: first.title,
          capturedKind: first.kind,
          note: "",
          linkedAtIso: "2026-12-23T00:00:00.000Z",
        },
        {
          assetId: "missing_asset_x",
          roleLabel: "欠損見本",
          capturedTitle: "旧見本",
          capturedKind: "image",
          note: "",
          linkedAtIso: "2026-12-23T00:00:00.000Z",
        },
      ],
    });

    await act(async () => {
      root.render(
        createElement(WorldBibleEditor, {
          entry,
          context: CONTEXT_A,
          isDuplicateTitle: false,
          sameTitleEntries: [entry],
          libraryEntries: library,
          resolveAssetThumbUrl: () => "https://invalid.example.invalid/broken.png",
          onUpdateEntry: vi.fn(),
          onRemoveEntry: vi.fn(),
          onSelectEntry: vi.fn(),
          onLinkSample: vi.fn(),
          onUpdateSampleMeta: vi.fn(),
          onUnlinkSample: vi.fn(),
          onRebindSample: vi.fn(),
          onOpenLibraryAsset: vi.fn(),
          onCreateEntry: vi.fn(),
        }),
      );
    });

    // 1. 紐づけカード画像
    const cardImg = getByTestId(container, `world-bible-sample-card-${first.id}`).querySelector(
      "img",
    );
    expect(cardImg).not.toBeNull();
    cardImg?.dispatchEvent(new TestEvent("error"));
    expect(cardImg?.src.startsWith("data:image/svg+xml")).toBe(true);
    const fallbackSrc = cardImg?.src;
    if (cardImg) cardImg.src = "https://still-broken.example.invalid";
    cardImg?.dispatchEvent(new TestEvent("error"));
    expect(cardImg?.src).toBe("https://still-broken.example.invalid");
    expect(fallbackSrc).toBeTruthy();

    // 2. 見本ピッカー画像
    await act(async () => {
      getByTestId(container, "world-bible-toggle-sample-picker-btn").click();
    });
    const pickerImg = getByTestId(container, `world-bible-picker-asset-${second.id}`).querySelector(
      "img",
    );
    pickerImg?.dispatchEvent(new TestEvent("error"));
    expect(pickerImg?.src.startsWith("data:image/svg+xml")).toBe(true);

    // 3. 付け替えピッカー画像
    await act(async () => {
      getByTestId(container, "world-bible-rebind-open-missing_asset_x").click();
    });
    const rebindImg = getByTestId(
      container,
      `world-bible-rebind-choose-${second.id}`,
    ).querySelector("img");
    rebindImg?.dispatchEvent(new TestEvent("error"));
    expect(rebindImg?.src.startsWith("data:image/svg+xml")).toBe(true);
  });

  it("シナリオ 2: 空白・制御文字・長文・重複・上限を拒否し下書きを保持して role=alert と aria-invalid を出す", async () => {
    const onUpdateEntry = vi.fn();
    const onLinkSample = vi.fn();
    const onUpdateSampleMeta = vi.fn();
    const library = createSeedLibraryEntries();
    const first = library[0] as AssetLibraryEntryDto_Serialize;
    const entry = makeEntry({
      linkedSamples: [
        {
          assetId: first.id,
          roleLabel: "正本",
          capturedTitle: first.title,
          capturedKind: first.kind,
          note: "基準",
          linkedAtIso: "2026-12-23T00:00:00.000Z",
        },
      ],
    });

    await act(async () => {
      root.render(
        createElement(WorldBibleEditor, {
          entry,
          context: CONTEXT_A,
          isDuplicateTitle: false,
          sameTitleEntries: [entry],
          libraryEntries: library,
          resolveAssetThumbUrl: () => "data:image/svg+xml,<svg/>",
          onUpdateEntry,
          onRemoveEntry: vi.fn(),
          onSelectEntry: vi.fn(),
          onLinkSample,
          onUpdateSampleMeta,
          onUnlinkSample: vi.fn(),
          onRebindSample: vi.fn(),
          onOpenLibraryAsset: vi.fn(),
          onCreateEntry: vi.fn(),
        }),
      );
    });

    // 名称: 空白・制御文字・161文字拒否 + blur 後も下書き保持
    const titleInput = getByTestId(container, "world-bible-title-input");
    await act(async () => {
      setReactInputValue(titleInput, "   ");
    });
    expect(onUpdateEntry).not.toHaveBeenCalled();
    expect(titleInput.value).toBe("   ");
    expect(titleInput.getAttribute("aria-invalid")).toBe("true");
    expect(titleInput.getAttribute("aria-describedby")).toBe("world-bible-editor-feedback");
    expect(getByTestId(container, "world-bible-editor-feedback").getAttribute("role")).toBe(
      "alert",
    );
    await act(async () => {
      win.dispatchEvent(new TestEvent("blur"));
    });
    expect(titleInput.value).toBe("   ");
    await act(async () => {
      setReactInputValue(titleInput, "不正\x00文字");
    });
    expect(onUpdateEntry).not.toHaveBeenCalled();
    await act(async () => {
      setReactInputValue(titleInput, "あ".repeat(161));
    });
    expect(onUpdateEntry).not.toHaveBeenCalled();
    await act(async () => {
      setReactInputValue(titleInput, "正常な名称");
    });
    expect(onUpdateEntry).toHaveBeenCalledWith(
      entry.entryId,
      { title: "正常な名称" },
      "設定名称を変更",
    );
    expect(titleInput.getAttribute("aria-invalid")).toBeNull();

    // タグ: maxLength なし、空白・25文字・重複・25件目拒否
    const tagInput = getByTestId(container, "world-bible-tag-input");
    expect(tagInput.hasAttribute("maxlength")).toBe(false);
    await act(async () => {
      setReactInputValue(tagInput, "   ");
    });
    await act(async () => {
      getByTestId(container, "world-bible-tag-add-btn").click();
    });
    expect(getByTestId(container, "world-bible-editor-feedback").getAttribute("role")).toBe(
      "alert",
    );
    await act(async () => {
      setReactInputValue(tagInput, "あ".repeat(25));
    });
    await act(async () => {
      getByTestId(container, "world-bible-tag-add-btn").click();
    });
    expect(getByTestId(container, "world-bible-editor-feedback").textContent).toContain(
      "24文字以内",
    );
    await act(async () => {
      setReactInputValue(tagInput, "主要");
    });
    await act(async () => {
      getByTestId(container, "world-bible-tag-add-btn").click();
    });
    expect(getByTestId(container, "world-bible-editor-feedback").textContent).toContain(
      "すでに追加",
    );
    expect(onUpdateEntry).toHaveBeenCalledTimes(1);

    // タグ上限 24 件超過拒否
    const fullTagsEntry = makeEntry({
      tags: Array.from({ length: 24 }, (_, i) => `T${i + 1}`),
    });
    await act(async () => {
      root.render(
        createElement(WorldBibleEditor, {
          entry: fullTagsEntry,
          context: CONTEXT_A,
          isDuplicateTitle: false,
          sameTitleEntries: [fullTagsEntry],
          libraryEntries: library,
          resolveAssetThumbUrl: () => "data:image/svg+xml,<svg/>",
          onUpdateEntry,
          onRemoveEntry: vi.fn(),
          onSelectEntry: vi.fn(),
          onLinkSample,
          onUpdateSampleMeta,
          onUnlinkSample: vi.fn(),
          onRebindSample: vi.fn(),
          onOpenLibraryAsset: vi.fn(),
          onCreateEntry: vi.fn(),
        }),
      );
    });
    await act(async () => {
      setReactInputValue(getByTestId(container, "world-bible-tag-input"), "T25");
    });
    await act(async () => {
      getByTestId(container, "world-bible-tag-add-btn").click();
    });
    expect(getByTestId(container, "world-bible-editor-feedback").textContent).toContain("最大24件");

    // 決まり追加: Enter での空白拒否・制御文字拒否（ボタンは disabled 維持）
    const addRuleBtn = getByTestId(container, "world-bible-add-rule-btn");
    const addRuleInput = getByTestId(container, "world-bible-add-rule-input");
    expect(addRuleBtn.disabled).toBe(true);
    await act(async () => {
      setReactInputValue(addRuleInput, "   ");
    });
    await act(async () => {
      dispatchKeyDown(addRuleInput, { key: "Enter" });
    });
    expect(getByTestId(container, "world-bible-editor-feedback").getAttribute("role")).toBe(
      "alert",
    );

    // 要点・詳細: 改行/タブは許可、他制御文字は拒否
    const summaryInput = getByTestId(container, "world-bible-summary-input");
    await act(async () => {
      setReactInputValue(summaryInput, "1行目\n2行目\tOK");
    });
    expect(summaryInput.getAttribute("aria-invalid")).toBeNull();
    await act(async () => {
      setReactInputValue(summaryInput, "NG\x07文字");
    });
    expect(summaryInput.getAttribute("aria-invalid")).toBe("true");
    // 複数エラー時に片方修正しても残存エラーの aria-describedby が切れない
    const disambigInput = getByTestId(container, "world-bible-disambig-input");
    await act(async () => {
      setReactInputValue(disambigInput, "NG\n改行");
    });
    expect(disambigInput.getAttribute("aria-invalid")).toBe("true");
    await act(async () => {
      setReactInputValue(disambigInput, "OK");
    });
    expect(disambigInput.getAttribute("aria-invalid")).toBeNull();
    expect(getByTestId(container, "world-bible-editor-feedback").getAttribute("role")).toBe(
      "alert",
    );
    expect(summaryInput.getAttribute("aria-describedby")).toBe("world-bible-editor-feedback");
  });

  it("シナリオ 3: IME / repeat 保護、capture phase Escape 検索クリア優先、複数オーバーレイ LIFO、entry=null 解除", async () => {
    const removeCapture = installStudioCaptureEscape();
    try {
      const missingRef = {
        assetId: "missing_99",
        roleLabel: "旧",
        capturedTitle: "旧見本",
        capturedKind: "image",
        note: "",
        linkedAtIso: "2026-12-23T00:00:00.000Z",
      };
      const entry = makeEntry({ linkedSamples: [missingRef] });
      worldBibleActions.resetAllForTests();
      worldBibleActions.syncContext(CONTEXT_A, { seedIfEmpty: false });
      const created = worldBibleActions.addEntry({
        kind: "character",
        title: entry.title,
        scope: "series",
      });
      worldBibleActions.linkSample(created.entryId, {
        asset: { id: "missing_99", title: "旧見本", kind: "image" },
        roleLabel: "旧",
      });
      await assetLibraryActions.loadEntries();

      await act(async () => {
        root.render(createElement(WorldBibleWorkspace, { context: CONTEXT_A }));
      });

      // IME / repeat ではタグ追加・決まり追加が誤発火しない
      const tagInput = getByTestId(container, "world-bible-tag-input");
      await act(async () => {
        setReactInputValue(tagInput, "変換中タグ");
      });
      await act(async () => {
        dispatchKeyDown(tagInput, { key: "Enter", isComposing: true });
        dispatchKeyDown(tagInput, { key: "Enter", keyCode: 229 });
        dispatchKeyDown(tagInput, { key: "Enter", repeat: true });
      });
      expect(getWorldBibleState().entries[0]?.tags ?? []).toEqual([]);

      // 複数オーバーレイを同時オープン: pickerOpen -> rebindingAssetId -> confirmDelete -> exchangeOpen
      await act(async () => {
        getByTestId(container, "world-bible-toggle-sample-picker-btn").click();
      });
      const searchInput = getByTestId(container, "world-bible-picker-search-input");
      await act(async () => {
        setReactInputValue(searchInput, "スピーカー");
        searchInput.focus();
      });
      await act(async () => {
        getByTestId(container, "world-bible-rebind-open-missing_99").click();
      });
      await act(async () => {
        getByTestId(container, "world-bible-delete-entry-btn").click();
      });
      await act(async () => {
        getByTestId(container, "world-bible-exchange-btn").click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);
      expect(container.querySelector('[data-testid="world-bible-exchange-modal"]')).not.toBeNull();

      // Issue #1158: 入出力モーダル内で非同期コピーが保留中のときは Escape が親側へ貫通せず閉じない
      let resolveCopy!: () => void;
      const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: () =>
            new Promise<void>((resolve) => {
              resolveCopy = resolve;
            }),
        },
      });
      try {
        await act(async () => {
          getByTestId(container, "world-bible-export-md-btn").click();
        });
        await act(async () => {
          getByTestId(container, "world-bible-export-copy-btn").click();
        });
        await act(async () => {
          dispatchKeyDown(searchInput, { key: "Escape" });
        });
        expect(
          container.querySelector('[data-testid="world-bible-exchange-modal"]'),
        ).not.toBeNull();
        await act(async () => {
          resolveCopy();
          await Promise.resolve();
        });
      } finally {
        if (originalClipboard) {
          Object.defineProperty(navigator, "clipboard", originalClipboard);
        } else {
          delete (navigator as unknown as Record<string, unknown>).clipboard;
        }
      }

      // Escape 1: 非処理中になったため exchangeOpen のみ閉じる
      await act(async () => {
        dispatchKeyDown(searchInput, { key: "Escape" });
      });
      expect(container.querySelector('[data-testid="world-bible-exchange-modal"]')).toBeNull();
      expect(
        container.querySelector('[data-testid="world-bible-confirm-delete-btn"]'),
      ).not.toBeNull();

      // Escape 2: confirmDelete のみ閉じる
      await act(async () => {
        dispatchKeyDown(searchInput, { key: "Escape" });
      });
      expect(container.querySelector('[data-testid="world-bible-confirm-delete-btn"]')).toBeNull();
      expect(
        container.querySelector('[data-testid="world-bible-rebind-picker-missing_99"]'),
      ).not.toBeNull();

      // Escape 3: rebindingAssetId のみ閉じる
      await act(async () => {
        dispatchKeyDown(searchInput, { key: "Escape" });
      });
      expect(
        container.querySelector('[data-testid="world-bible-rebind-picker-missing_99"]'),
      ).toBeNull();
      expect(container.querySelector('[data-testid="world-bible-sample-picker"]')).not.toBeNull();

      // Escape 4 (capture phase 経由!): 検索欄が非空のため検索語クリアのみ実行し、ピッカーは維持
      await act(async () => {
        searchInput.focus();
        dispatchKeyDown(searchInput, { key: "Escape" });
      });
      expect(getByTestId(container, "world-bible-picker-search-input").value).toBe("");
      expect(container.querySelector('[data-testid="world-bible-sample-picker"]')).not.toBeNull();

      // Escape 5: 空になった検索欄からの Escape でピッカーが閉じる
      await act(async () => {
        dispatchKeyDown(searchInput, { key: "Escape" });
      });
      expect(container.querySelector('[data-testid="world-bible-sample-picker"]')).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // タブ roving tabIndex & 矢印キーラップアラウンド & initialTab 追従
      const articlesTab = getByTestId(container, "world-bible-tab-articles");
      expect(articlesTab.getAttribute("tabindex")).toBe("0");
      expect(getByTestId(container, "world-bible-tab-graph").getAttribute("tabindex")).toBe("-1");
      await act(async () => {
        dispatchKeyDown(articlesTab, { key: "ArrowLeft" });
      });
      expect(getShotCastingState().activeTab).toBe("sync");
      expect(getByTestId(container, "world-bible-tab-sync").getAttribute("tabindex")).toBe("0");
      // Undo / Redo は sync / versions タブでは disabled かつ、ハンドラ直接呼び出しでも別タブ履歴を操作しない
      const historyBeforePast = getWorldBibleState().past.length;
      const historyBeforeFuture = getWorldBibleState().future.length;
      for (const tabId of ["sync", "versions"] as const) {
        await act(async () => {
          getByTestId(container, `world-bible-tab-${tabId}`).click();
        });
        const undoBtn = getByTestId(container, "world-bible-undo-btn");
        const redoBtn = getByTestId(container, "world-bible-redo-btn");
        expect(undoBtn.disabled).toBe(true);
        expect(redoBtn.disabled).toBe(true);
        await act(async () => {
          const undoProps = getReactProps(undoBtn);
          const redoProps = getReactProps(redoBtn);
          if (typeof undoProps?.onClick === "function") undoProps.onClick({});
          if (typeof redoProps?.onClick === "function") redoProps.onClick({});
        });
        expect(getWorldBibleState().past.length).toBe(historyBeforePast);
        expect(getWorldBibleState().future.length).toBe(historyBeforeFuture);
      }

      await act(async () => {
        root.render(
          createElement(WorldBibleWorkspace, { context: CONTEXT_A, initialTab: "articles" }),
        );
      });
      expect(getShotCastingState().activeTab).toBe("articles");

      // entry 参照更新後でも Escape LIFO 順（pickerOpen -> exchangeOpen）が崩れない
      await act(async () => {
        getByTestId(container, "world-bible-toggle-sample-picker-btn").click();
      });
      await act(async () => {
        getByTestId(container, "world-bible-exchange-btn").click();
      });
      await act(async () => {
        worldBibleActions.updateEntry(created.entryId, { summary: "LIFO維持確認" });
      });
      await act(async () => {
        dispatchKeyDown(container, { key: "Escape" });
      });
      expect(container.querySelector('[data-testid="world-bible-exchange-modal"]')).toBeNull();
      expect(container.querySelector('[data-testid="world-bible-sample-picker"]')).not.toBeNull();
      await act(async () => {
        dispatchKeyDown(container, { key: "Escape" });
      });
      expect(container.querySelector('[data-testid="world-bible-sample-picker"]')).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // entry === null (全記事削除) になった直後に Escape ハンドラ残留ゼロ
      await act(async () => {
        getByTestId(container, "world-bible-toggle-sample-picker-btn").click();
        getByTestId(container, "world-bible-delete-entry-btn").click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);
      await act(async () => {
        getByTestId(container, "world-bible-confirm-delete-btn").click();
      });
      expect(container.querySelector('[data-testid="world-bible-editor-empty"]')).not.toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);
    } finally {
      removeCapture();
    }
  });

  it("シナリオ 4 / 5-1: 記事・作品切替時の下書き・削除確認リセット、コピー失敗通知・排他ロック即解除・遅延応答遮断", async () => {
    const entryA = makeEntry({ entryId: "wb_a", title: "記事A" });
    const entryB = makeEntry({ entryId: "wb_b", title: "記事B" });

    let resolveCopy!: () => void;
    const writeTextMock = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCopy = resolve;
        }),
    );
    win.navigator.clipboard = { writeText: writeTextMock };

    await act(async () => {
      root.render(
        createElement(WorldBibleEditor, {
          entry: entryA,
          context: CONTEXT_A,
          isDuplicateTitle: false,
          sameTitleEntries: [entryA],
          libraryEntries: createSeedLibraryEntries(),
          resolveAssetThumbUrl: () => "data:image/svg+xml,<svg/>",
          onUpdateEntry: vi.fn(),
          onRemoveEntry: vi.fn(),
          onSelectEntry: vi.fn(),
          onLinkSample: vi.fn(),
          onUpdateSampleMeta: vi.fn(),
          onUnlinkSample: vi.fn(),
          onRebindSample: vi.fn(),
          onOpenLibraryAsset: vi.fn(),
          onCreateEntry: vi.fn(),
        }),
      );
    });

    // 記事Aで削除確認とコピー開始（待機中）＋ピッカー開放＋多重クリック抑止
    await act(async () => {
      getByTestId(container, "world-bible-admin-info-toggle").click();
      getByTestId(container, "world-bible-delete-entry-btn").click();
      getByTestId(container, "world-bible-toggle-sample-picker-btn").click();
      setReactInputValue(getByTestId(container, "world-bible-tag-input"), "A用タグ");
    });
    await act(async () => {
      getByTestId(container, "world-bible-copy-admin-id-btn").click();
      getByTestId(container, "world-bible-copy-admin-id-btn").click();
    });
    expect(writeTextMock).toHaveBeenCalledTimes(1);
    expect(getByTestId(container, "world-bible-copy-admin-id-btn").disabled).toBe(true);

    // 記事Bへ切替 -> 削除確認・ピッカー・下書きリセット＆コピー排他ロック即解除
    await act(async () => {
      root.render(
        createElement(WorldBibleEditor, {
          entry: entryB,
          context: CONTEXT_B,
          isDuplicateTitle: false,
          sameTitleEntries: [entryB],
          libraryEntries: createSeedLibraryEntries(),
          resolveAssetThumbUrl: () => "data:image/svg+xml,<svg/>",
          onUpdateEntry: vi.fn(),
          onRemoveEntry: vi.fn(),
          onSelectEntry: vi.fn(),
          onLinkSample: vi.fn(),
          onUpdateSampleMeta: vi.fn(),
          onUnlinkSample: vi.fn(),
          onRebindSample: vi.fn(),
          onOpenLibraryAsset: vi.fn(),
          onCreateEntry: vi.fn(),
        }),
      );
    });
    expect(container.querySelector('[data-testid="world-bible-confirm-delete-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="world-bible-sample-picker"]')).toBeNull();
    expect(getByTestId(container, "world-bible-tag-input").value).toBe("");
    const copyBtnB = getByTestId(container, "world-bible-copy-admin-id-btn");
    expect(copyBtnB.disabled).toBe(false);

    // 旧記事Aのコピー Promise が遅延 resolve しても記事Bを汚染しない
    await act(async () => {
      resolveCopy();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="world-bible-editor-feedback"]')).toBeNull();
    expect(copyBtnB.textContent).toBe("コピー");

    // 記事Bでコピー待機中に記事Aへ戻り、旧記事Bの遅延 reject が起きても新記事を汚染しない
    let rejectCopyB!: (err: Error) => void;
    win.navigator.clipboard = {
      writeText: vi.fn(
        () =>
          new Promise<void>((_, reject) => {
            rejectCopyB = reject;
          }),
      ),
    };
    await act(async () => {
      copyBtnB.click();
    });
    await act(async () => {
      root.render(
        createElement(WorldBibleEditor, {
          entry: entryA,
          context: CONTEXT_A,
          isDuplicateTitle: false,
          sameTitleEntries: [entryA],
          libraryEntries: createSeedLibraryEntries(),
          resolveAssetThumbUrl: () => "data:image/svg+xml,<svg/>",
          onUpdateEntry: vi.fn(),
          onRemoveEntry: vi.fn(),
          onSelectEntry: vi.fn(),
          onLinkSample: vi.fn(),
          onUpdateSampleMeta: vi.fn(),
          onUnlinkSample: vi.fn(),
          onRebindSample: vi.fn(),
          onOpenLibraryAsset: vi.fn(),
          onCreateEntry: vi.fn(),
        }),
      );
    });
    await act(async () => {
      rejectCopyB(new Error("late reject"));
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="world-bible-editor-feedback"]')).toBeNull();

    // 記事Aでコピー成功時は role="status" + 「コピー済み」を表示し、タイマーで解除・フィードバック閉じで aria-describedby 非ダングリング
    vi.useFakeTimers();
    try {
      const clearTimeoutSpy = vi.spyOn(win, "clearTimeout");
      win.navigator.clipboard = { writeText: vi.fn(async () => {}) };
      const copyBtnA = getByTestId(container, "world-bible-copy-admin-id-btn");
      await act(async () => {
        copyBtnA.click();
        await Promise.resolve();
      });
      expect(getByTestId(container, "world-bible-editor-feedback").getAttribute("role")).toBe(
        "status",
      );
      expect(copyBtnA.textContent).toBe("コピー済み");
      await act(async () => {
        copyBtnA.click();
        await Promise.resolve();
      });
      expect(clearTimeoutSpy).toHaveBeenCalled();
      await act(async () => {
        vi.advanceTimersByTime(1600);
      });
      expect(copyBtnA.textContent).toBe("コピー");
    } finally {
      vi.useRealTimers();
    }

    // 記事Aで clipboard 未対応環境 -> role=alert（コピー済みと誤表示しない）
    const copyBtn = getByTestId(container, "world-bible-copy-admin-id-btn");
    win.navigator.clipboard = undefined;
    await act(async () => {
      copyBtn.click();
    });
    expect(getByTestId(container, "world-bible-editor-feedback").getAttribute("role")).toBe(
      "alert",
    );
    expect(copyBtn.textContent).toBe("コピー");

    // 記事Aで writeText reject -> role=alert & role="status" と同時表示ゼロ
    win.navigator.clipboard = {
      writeText: vi.fn(() => Promise.reject(new Error("denied"))),
    };
    await act(async () => {
      copyBtn.click();
    });
    expect(getByTestId(container, "world-bible-editor-feedback").getAttribute("role")).toBe(
      "alert",
    );
    expect(copyBtn.textContent).toBe("コピー");
    expect(container.querySelectorAll('[role="status"]').length).toBe(0);

    // フィードバック「閉じる」後に aria-describedby がダングリングしない
    await act(async () => {
      setReactInputValue(getByTestId(container, "world-bible-title-input"), "   ");
    });
    expect(getByTestId(container, "world-bible-title-input").getAttribute("aria-describedby")).toBe(
      "world-bible-editor-feedback",
    );
    await act(async () => {
      getByTestId(container, "world-bible-editor-feedback-close-btn").click();
    });
    expect(container.querySelector('[data-testid="world-bible-editor-feedback"]')).toBeNull();
    expect(
      getByTestId(container, "world-bible-title-input").getAttribute("aria-describedby"),
    ).toBeNull();
  });

  it("シナリオ 5-2 / 5-3: ライブラリー読込エラー（内部 catch + direct reject）・世代遮断・再試行ロック・通知排他", async () => {
    let rejectList!: (err: Error) => void;
    const failingClient = createBrowserAssetLibraryClient({ initialEntries: [] });
    failingClient.listEntries = vi.fn(
      () =>
        new Promise<AssetLibraryEntryDto_Serialize[]>((_, reject) => {
          rejectList = reject;
        }),
    );
    assetLibraryActions.resetStore(failingClient);

    await act(async () => {
      root.render(createElement(WorldBibleWorkspace, { context: CONTEXT_A }));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    // 作品Bへ切り替えた後に旧作品Aの listEntries が失敗しても誤汚染しない
    await act(async () => {
      root.render(createElement(WorldBibleWorkspace, { context: CONTEXT_B }));
    });
    await act(async () => {
      rejectList(new Error("旧作品の通信断"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getAssetLibraryState().error).toContain("旧作品の通信断");
    expect(container.querySelector('[data-testid="world-bible-workspace-alert"]')).toBeNull();

    // 実経路: listEntries 失敗で resolve + libraryState.error が立つ場合も role=alert & 再読み込み表示
    failingClient.listEntries = vi.fn(async () => {
      throw new Error("保存先読込エラー");
    });
    await act(async () => {
      assetLibraryActions.resetStore(failingClient);
      root.render(createElement(WorldBibleWorkspace, { context: CONTEXT_A }));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const alertBanner = getByTestId(container, "world-bible-workspace-alert");
    expect(alertBanner.getAttribute("role")).toBe("alert");
    expect(alertBanner.textContent).toContain("保存先読込エラー");
    // role="alert" 表示中は role="status" を出さない（排他）
    expect(container.querySelectorAll('[role="status"]').length).toBe(0);

    // 「閉じる」は 1 クリックで必ず閉じる
    await act(async () => {
      getByTestId(container, "world-bible-workspace-alert-close-btn").click();
    });
    expect(container.querySelector('[data-testid="world-bible-workspace-alert"]')).toBeNull();

    // 確定済みエラーがある状態で A -> B -> C と切り替えても旧作品のエラーが復活しない
    const contextC: WorldBibleContext = {
      projectId: "proj_qa_c",
      projectTitle: "QA作品C",
      seriesId: "series_qa_3",
      seriesTitle: "QAシリーズ3",
      sharedScopeId: "scope_qa_3",
    };
    await act(async () => {
      root.render(createElement(WorldBibleWorkspace, { context: CONTEXT_B }));
    });
    expect(container.querySelector('[data-testid="world-bible-workspace-alert"]')).toBeNull();
    await act(async () => {
      root.render(createElement(WorldBibleWorkspace, { context: contextC }));
    });
    expect(container.querySelector('[data-testid="world-bible-workspace-alert"]')).toBeNull();

    // 直接 reject した場合も握りつぶさず、処理中ロックで多重起動しない
    // まず確定エラー状態を作って「再読み込み」ボタンを表示させる
    await act(async () => {
      assetLibraryActions.resetStore(failingClient);
      root.render(createElement(WorldBibleWorkspace, { context: CONTEXT_A }));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="world-bible-retry-library-btn"]')).not.toBeNull();

    let rejectManualLoad!: (err: Error) => void;
    const manualSpy = vi.spyOn(assetLibraryActions, "loadEntries").mockImplementation(
      () =>
        new Promise<AssetLibraryEntryDto_Serialize[]>((_, reject) => {
          rejectManualLoad = reject;
        }),
    );
    await act(async () => {
      const retryBtn = getByTestId(container, "world-bible-retry-library-btn");
      retryBtn.click();
      retryBtn.click();
    });
    expect(manualSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      rejectManualLoad(new Error("予期せぬ拒否"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getByTestId(container, "world-bible-workspace-alert").textContent).toContain(
      "予期せぬ拒否",
    );

    // runSafely による同期操作例外（設定追加）の捕捉と role="alert" 表示
    vi.spyOn(worldBibleActions, "addEntry").mockImplementationOnce(() => {
      throw new Error("保存容量上限");
    });
    await act(async () => {
      getByTestId(container, "world-bible-toolbar-add-btn").click();
    });
    expect(getByTestId(container, "world-bible-workspace-alert").textContent).toContain(
      "保存容量上限",
    );
    manualSpy.mockRestore();
  });

  it("シナリオ 5-4: 同一文言決まり [A, B, A] の先頭・中間削除で行キーと一時下書きがズレず重複 key 警告ゼロ", async () => {
    const library = createSeedLibraryEntries();
    const first = library[0] as AssetLibraryEntryDto_Serialize;
    let currentEntry = makeEntry({
      rules: ["A", "B", "A"],
      linkedSamples: [
        // 破損データ想定で同一 assetId が 2 件混入していても重複 key 警告ゼロ
        {
          assetId: first.id,
          roleLabel: "正本1",
          capturedTitle: first.title,
          capturedKind: first.kind,
          note: "",
          linkedAtIso: "2026-12-23T00:00:00.000Z",
        },
        {
          assetId: first.id,
          roleLabel: "正本2",
          capturedTitle: first.title,
          capturedKind: first.kind,
          note: "",
          linkedAtIso: "2026-12-23T00:00:00.000Z",
        },
      ],
    });

    const rerender = async () => {
      await act(async () => {
        root.render(
          createElement(WorldBibleEditor, {
            entry: currentEntry,
            context: CONTEXT_A,
            isDuplicateTitle: false,
            sameTitleEntries: [currentEntry],
            libraryEntries: library,
            resolveAssetThumbUrl: () => "data:image/svg+xml,<svg/>",
            onUpdateEntry: (_id, patch) => {
              currentEntry = { ...currentEntry, ...patch };
              void rerender();
            },
            onRemoveEntry: vi.fn(),
            onSelectEntry: vi.fn(),
            onLinkSample: vi.fn(),
            onUpdateSampleMeta: vi.fn(),
            onUnlinkSample: vi.fn(),
            onRebindSample: vi.fn(),
            onOpenLibraryAsset: vi.fn(),
            onCreateEntry: vi.fn(),
          }),
        );
      });
    };

    await rerender();
    const key1Before = getByTestId(container, "world-bible-rule-input-1").getAttribute(
      "data-row-key",
    );
    const key2Before = getByTestId(container, "world-bible-rule-input-2").getAttribute(
      "data-row-key",
    );

    // 2行目(B)へ不正下書きを入力してから先頭(0行目: A)を削除
    await act(async () => {
      setReactInputValue(getByTestId(container, "world-bible-rule-input-1"), "B\x00不正");
    });
    await act(async () => {
      getByTestId(container, "world-bible-rule-remove-0").click();
    });

    const row0After = getByTestId(container, "world-bible-rule-input-0");
    const row1After = getByTestId(container, "world-bible-rule-input-1");
    expect(row0After.getAttribute("data-row-key")).toBe(key1Before);
    expect(row0After.value).toBe("B\x00不正");
    expect(row1After.getAttribute("data-row-key")).toBe(key2Before);
    expect(row1After.value).toBe("A");

    // 紐づけ済み見本へ不正役割を入力 -> 解除 -> 警告消去 -> 同じ assetId を再紐づけしても aria-invalid が残らない
    const sampleCard = getByTestId(container, `world-bible-sample-card-${first.id}`);
    const roleInput = sampleCard.querySelector("input");
    expect(roleInput).not.toBeNull();
    await act(async () => {
      if (roleInput) setReactInputValue(roleInput, "あ".repeat(81));
    });
    expect(roleInput?.getAttribute("aria-invalid")).toBe("true");
    // 残存していた決まりエラーも外してから見本を解除する
    await act(async () => {
      setReactInputValue(getByTestId(container, "world-bible-rule-input-0"), "B");
    });
    currentEntry = { ...currentEntry, linkedSamples: [] };
    await rerender();
    expect(container.querySelector('[data-testid="world-bible-editor-feedback"]')).toBeNull();
    currentEntry = {
      ...currentEntry,
      linkedSamples: [
        {
          assetId: first.id,
          roleLabel: "正本復元",
          capturedTitle: first.title,
          capturedKind: first.kind,
          note: "",
          linkedAtIso: "2026-12-23T00:00:00.000Z",
        },
      ],
    };
    await rerender();
    const relinkedRoleInput = getByTestId(
      container,
      `world-bible-sample-card-${first.id}`,
    ).querySelector("input");
    expect(relinkedRoleInput?.getAttribute("aria-invalid")).toBeNull();
  });
});
