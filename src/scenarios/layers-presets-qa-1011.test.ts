import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createBrowserStudioClient,
  getStudioSessionBridgeForClient,
  setActiveStudioSessionBridge,
} from "../app/studioClient";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { LayersPanel, validateLayerEntityName } from "../features/layers/LayersPanel";
import { layerGroupActions } from "../features/layers/layerGroupStore";
import {
  clearBrowserCustomScenePresetsStorage,
  createBrowserScenePresetsClient,
  scenePresetsStoreActions,
} from "../features/presets";
import {
  normalizePresetNumericText,
  parseStrictPresetNumber,
  SceneCompositionPresetsPanel,
  validateScenePresetText,
} from "../features/presets/SceneCompositionPresetsPanel";
import type {
  LayerDto_Serialize,
  MediaAssetDto_Serialize,
  ProjectSnapshotDto_Serialize,
} from "../generated/bindings";

const REPO_ROOT = process.cwd();
const LAYERS_SRC_PATH = resolve(REPO_ROOT, "src/features/layers/LayersPanel.tsx");
const SCENE_SRC_PATH = resolve(REPO_ROOT, "src/features/presets/SceneCompositionPresetsPanel.tsx");

// ---------------------------------------------------------------------------
// Minimal React 19 createRoot + act DOM harness (zero external deps, no dist/assets)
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
  defaultView: Record<string, unknown> | null = null;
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
  HTMLIFrameElement = class {};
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
  dispatchEvent(type: string, ev: unknown = {}) {
    const list = [...(this.listeners.get(type) ?? [])];
    for (const item of list) {
      if (item.capture) item.fn(ev);
    }
    for (const item of list) {
      if (!item.capture) item.fn(ev);
    }
  }
}

function getReactProps(el: TestElement): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key];
}

function fireReactProp(el: TestElement, propName: string, extra: Record<string, unknown> = {}) {
  let defaultPrevented = false;
  let stopped = false;
  const ev: Record<string, unknown> = {
    type: propName.slice(2).toLowerCase(),
    target: el,
    currentTarget: el,
    isComposing: false,
    keyCode: 0,
    repeat: false,
    button: 0,
    altKey: false,
    clientX: 100,
    clientY: 20,
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault() {
      defaultPrevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    nativeEvent: null as unknown,
    ...extra,
  };
  ev.nativeEvent = ev;
  const fn = getReactProps(el)[propName];
  if (typeof fn === "function") fn(ev);
  return { defaultPrevented, stopped, ev };
}

function setInputValue(el: TestElement, nextValue: string) {
  el.value = nextValue;
  fireReactProp(el, "onChange", { target: el, currentTarget: el });
}

function mustQuery(root: TestElement, selector: string): TestElement {
  const el = root.querySelector(selector);
  if (!el) {
    throw new Error(`Expected element matching "${selector}" to exist`);
  }
  return el;
}

function mustFindButtonByAria(root: TestElement, label: string): TestElement {
  return mustQuery(root, `button[aria-label="${label}"]`);
}

function makeLayer(
  id: string,
  name: string,
  overrides: Partial<LayerDto_Serialize> = {},
): LayerDto_Serialize {
  return {
    id,
    name,
    kind: "image",
    visible: true,
    locked: false,
    opacity: 1,
    blendMode: "normal",
    maskInverted: false,
    brushStrokes: [],
    effects: [],
    transform: {
      offsetX: 0,
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
      rotationDeg: 0,
      flipX: false,
      flipY: false,
    },
    ...overrides,
  } as LayerDto_Serialize;
}

function makeProject(
  id: string,
  layers: LayerDto_Serialize[],
  revision = 1,
): ProjectSnapshotDto_Serialize {
  return {
    id,
    name: `Project ${id}`,
    revision,
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#101216" },
    layers,
    mediaPool: [],
  } as unknown as ProjectSnapshotDto_Serialize;
}

function makeStudio(
  project: ProjectSnapshotDto_Serialize | null,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  return {
    project,
    timeline: null,
    clientMode: "browser",
    selectedLayerId: project?.layers[project.layers.length - 1]?.id ?? null,
    mediaThumbUrls: new Map(),
    loadedImages: new Map(),
    mediaAssets: [],
    setSelectedLayerId: vi.fn(),
    updateLayer: vi.fn().mockResolvedValue(undefined),
    moveLayerOrder: vi.fn().mockResolvedValue(undefined),
    addLayerOfKind: vi.fn().mockResolvedValue(undefined),
    duplicateLayer: vi.fn().mockResolvedValue(undefined),
    removeLayer: vi.fn().mockResolvedValue(undefined),
    importPsdViaDialog: vi.fn().mockResolvedValue(undefined),
    importPsdFromFile: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as StudioStateController;
}

function makeDataTransfer(payload: string) {
  const store = new Map<string, string>([["text/plain", payload]]);
  return {
    effectAllowed: "move",
    dropEffect: "move",
    setData: (k: string, v: string) => store.set(k, v),
    getData: (k: string) => store.get(k) ?? "",
  };
}

let savedWindow: unknown;
let savedDocument: unknown;
let savedHtmlElement: unknown;
let savedNode: unknown;
let savedActFlag: unknown;
let testWindow: TestWindow;
let testDoc: TestDocument;
let container: TestElement;
let root: Root | null = null;
let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

function installDom() {
  savedWindow = (globalThis as Record<string, unknown>).window;
  savedDocument = (globalThis as Record<string, unknown>).document;
  savedHtmlElement = (globalThis as Record<string, unknown>).HTMLElement;
  savedNode = (globalThis as Record<string, unknown>).Node;
  savedActFlag = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  testWindow = new TestWindow();
  testDoc = new TestDocument();
  testWindow.document = testDoc;
  testDoc.defaultView = testWindow as unknown as Record<string, unknown>;
  (globalThis as Record<string, unknown>).window = testWindow;
  (globalThis as Record<string, unknown>).document = testDoc;
  (globalThis as Record<string, unknown>).HTMLElement = TestElement;
  (globalThis as Record<string, unknown>).Node = TestNode;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  container = testDoc.createElement("div");
  testDoc.body.appendChild(container);
  root = createRoot(container as unknown as Element);
}

function teardownDom() {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  while (hasActiveModalEscapeHandler()) {
    invokeTopModalEscapeHandler();
  }
  (globalThis as Record<string, unknown>).window = savedWindow;
  (globalThis as Record<string, unknown>).document = savedDocument;
  (globalThis as Record<string, unknown>).HTMLElement = savedHtmlElement;
  (globalThis as Record<string, unknown>).Node = savedNode;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = savedActFlag;
}

describe("Issue #1011: LayersPanel & SceneCompositionPresetsPanel 全面 QA", () => {
  beforeEach(() => {
    clearBrowserCustomScenePresetsStorage();
    setActiveStudioSessionBridge(null);
    scenePresetsStoreActions.resetForTests(createBrowserScenePresetsClient());
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    installDom();
  });

  afterEach(() => {
    teardownDom();
    clearBrowserCustomScenePresetsStorage();
    setActiveStudioSessionBridge(null);
    const actWarnings = consoleErrorSpy.mock.calls.filter((args: unknown[]) =>
      String(args[0] ?? "").includes("not wrapped in act"),
    );
    consoleErrorSpy.mockRestore();
    expect(actWarnings, "React act() 警告が発生してはいけません").toEqual([]);
  });

  it("シナリオ 1: LayersPanel の名称変更検証・同ティック同期・IME/repeat・LIFO Escape・window blur 非消去・クリッピング保護", async () => {
    expect(validateLayerEntityName("   ", "レイヤー名").ok).toBe(false);
    expect(validateLayerEntityName("a\u0007b", "レイヤー名").ok).toBe(false);
    expect(validateLayerEntityName("あ".repeat(81), "レイヤー名").ok).toBe(false);
    expect(validateLayerEntityName("  見出し  ", "レイヤー名")).toEqual({
      ok: true,
      value: "見出し",
    });

    const bottom = makeLayer("l_bottom", "背景");
    const top = makeLayer("l_top", "前景");
    const locked = makeLayer("l_locked", "固定", { locked: true });
    const studio = makeStudio(makeProject("p1", [bottom, top, locked]), {
      selectedLayerId: "l_top",
    });

    await act(async () => {
      root?.render(createElement(LayersPanel, { studio, initialFilterOpen: true }));
    });

    // 最背面とロック中はクリッピングボタンが disabled
    expect(mustQuery(container, '[data-layer-clip-toggle="l_bottom"]').disabled).toBe(true);
    expect(mustQuery(container, '[data-layer-clip-toggle="l_locked"]').disabled).toBe(true);
    expect(mustQuery(container, '[data-layer-clip-toggle="l_top"]').disabled).toBe(false);

    // 検索欄: フォーカス中のみ LIFO Escape 登録、window blur では検索語を消去しない
    const searchInput = mustQuery(container, 'input[aria-label="レイヤー検索"]');
    await act(async () => {
      searchInput.focus();
      setInputValue(searchInput, "前景");
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      testWindow.dispatchEvent("blur", {});
    });
    expect(searchInput.value).toBe("前景");
    // IME 変換中・repeat の Escape で消去されない
    await act(async () => {
      fireReactProp(searchInput, "onKeyDown", { key: "Escape", isComposing: true });
      fireReactProp(searchInput, "onKeyDown", { key: "Escape", keyCode: 229 });
      fireReactProp(searchInput, "onKeyDown", { key: "Escape", repeat: true });
    });
    expect(searchInput.value).toBe("前景");
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(searchInput.value).toBe("");
    await act(async () => {
      searchInput.blur();
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // インライン名称変更: ダブルクリック → 空白のみで拒否 + role="alert"
    const rowBtn = mustQuery(container, '[data-layer-row="l_top"]').querySelector("button[title]");
    const nameBtn = mustQuery(container, '[data-layer-row="l_top"]')
      .querySelectorAll("button")
      .find((b) => b.textContent.includes("前景"));
    expect(nameBtn || rowBtn).toBeTruthy();
    await act(async () => {
      fireReactProp(nameBtn ?? mustQuery(container, "button"), "onDoubleClick", {});
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    const renameInput = mustQuery(container, 'input[aria-label="レイヤー名を編集"]');
    await act(async () => {
      setInputValue(renameInput, "   ");
      fireReactProp(renameInput, "onKeyDown", { key: "Enter" });
      fireReactProp(renameInput, "onBlur", {});
    });
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("空白のみ");
    expect(studio.updateLayer).not.toHaveBeenCalled();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // 同ティック変更＋Enter で最新 ref 値確定 & 二重確定防止
    await act(async () => {
      fireReactProp(
        mustQuery(container, '[data-layer-row="l_top"]')
          .querySelectorAll("button")
          .find((b) => b.textContent.includes("前景")) ?? mustQuery(container, "button"),
        "onDoubleClick",
        {},
      );
    });
    const renameInput2 = mustQuery(container, 'input[aria-label="レイヤー名を編集"]');
    await act(async () => {
      setInputValue(renameInput2, "新タイトル");
      // IME Enter は無視
      fireReactProp(renameInput2, "onKeyDown", { key: "Enter", keyCode: 229 });
      expect(studio.updateLayer).not.toHaveBeenCalled();
      // 非変換 Enter → 直後 blur
      fireReactProp(renameInput2, "onKeyDown", { key: "Enter" });
      fireReactProp(renameInput2, "onBlur", {});
    });
    expect(studio.updateLayer).toHaveBeenCalledTimes(1);
    expect(studio.updateLayer).toHaveBeenCalledWith("l_top", { name: "新タイトル" });

    // 上位モーダルがある場合の LIFO Escape 優先順位
    const upperCalls: string[] = [];
    await act(async () => {
      fireReactProp(
        mustQuery(container, '[data-layer-row="l_top"]')
          .querySelectorAll("button")
          .find((b) => b.textContent.includes("前景")) ?? mustQuery(container, "button"),
        "onDoubleClick",
        {},
      );
    });
    const unregisterUpper = registerModalEscapeHandler(() => upperCalls.push("upper"));
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(upperCalls).toEqual(["upper"]);
    expect(container.querySelector('input[aria-label="レイヤー名を編集"]')).not.toBeNull();
    unregisterUpper();
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(container.querySelector('input[aria-label="レイヤー名を編集"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // 検索フォーカス中に comps タブへ切替 → 検索 LIFO Escape 解除
    await act(async () => {
      mustQuery(container, 'input[aria-label="レイヤー検索"]').focus();
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      mustQuery(container, '[data-testid="layers-panel-tab-comps"]').click();
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  it("シナリオ 2: LayersPanel のドラッグ中断・不正IDドロップ拒否・PSD同期参照・ブレンドモード失敗ロールバック・ソロ復元・作品切替清掃", async () => {
    const l1 = makeLayer("l1", "背景");
    const l2 = makeLayer("l2", "被写体");
    const lLocked = makeLayer("l_lock", "保護", { locked: true });
    const updateLayer = vi.fn().mockRejectedValueOnce(new Error("通信エラー"));
    const importPsdFromFile = vi.fn().mockRejectedValueOnce(new Error("破損PSD"));
    const onReorderLayers = vi.fn();
    const studio = makeStudio(makeProject("proj_a", [l1, l2, lLocked]), {
      selectedLayerId: "l2",
      updateLayer,
      importPsdFromFile,
    });

    await act(async () => {
      root?.render(createElement(LayersPanel, { studio, onReorderLayers }));
    });

    // グループ作成 → 不正ID / ロック中ID のドロップは無視
    await act(async () => {
      mustQuery(container, '[data-testid="create-layer-group-btn"]').click();
    });
    const groupRow = mustQuery(container, "li[data-layer-group-row]");
    const groupId = groupRow.getAttribute("data-layer-group-row") ?? "";
    expect(groupId).not.toBe("");
    await act(async () => {
      fireReactProp(groupRow, "onDrop", { dataTransfer: makeDataTransfer("ghost_id") });
      fireReactProp(groupRow, "onDrop", { dataTransfer: makeDataTransfer("l_lock") });
    });
    expect(mustQuery(container, `[data-group-member-count="${groupId}"]`).textContent).toBe("0");

    // ドラッグ中に Escape で中断 & hasActiveModalEscapeHandler() 解除
    const row2 = mustQuery(container, '[data-layer-row="l2"]');
    await act(async () => {
      fireReactProp(row2, "onDragStart", { dataTransfer: makeDataTransfer("l2") });
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
    // 不正 ID 行ドロップも拒否
    await act(async () => {
      fireReactProp(mustQuery(container, '[data-layer-row="l1"]'), "onDrop", {
        dataTransfer: makeDataTransfer("nonexistent"),
      });
      fireReactProp(mustQuery(container, '[data-layer-row="l1"]'), "onDrop", {
        dataTransfer: makeDataTransfer("l_lock"),
      });
    });
    expect(onReorderLayers).not.toHaveBeenCalled();

    // ブレンドモード変更失敗 → role="alert" 表示 + override ロールバック
    const blendSelect = mustQuery(container, '[data-testid="layer-blend-mode-select"]');
    await act(async () => {
      blendSelect.value = "multiply";
      fireReactProp(blendSelect, "onChange", { target: blendSelect, currentTarget: blendSelect });
    });
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("ブレンドモード");
    const row2AfterRollback = mustQuery(container, '[data-layer-row="l2"]');
    expect(
      mustQuery(row2AfterRollback, "[data-layer-blend-mode]").getAttribute("data-layer-blend-mode"),
    ).toBe("normal");
    expect(getReactProps(blendSelect).value).toBe("normal");

    // PSD 読込失敗 → event.currentTarget 同期確保 + value リセット + role="alert"
    const psdInput = mustQuery(container, 'input[type="file"]');
    const fakeFile = { name: "bad.psd" };
    psdInput.files = [fakeFile];
    psdInput.value = "C:\\fakepath\\bad.psd";
    await act(async () => {
      fireReactProp(psdInput, "onChange", { currentTarget: psdInput, target: psdInput });
    });
    expect(psdInput.value).toBe("");
    expect(importPsdFromFile).toHaveBeenCalledWith(fakeFile);
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("PSD");

    // ソロ表示失敗 → soloState を復元 + role="alert"
    updateLayer.mockRejectedValueOnce(new Error("ソロ失敗"));
    await act(async () => {
      const eyeBtn = mustFindButtonByAria(container, "被写体 の表示切替");
      fireReactProp(eyeBtn, "onClick", { altKey: true });
    });
    expect(container.querySelector('[data-layer-solo-badge="l2"]')).toBeNull();
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("単独表示");

    // 作品切替 → 編集・通知・ソロ・グループ状態が清掃され、project=null でフッター disabled
    const studioNull = makeStudio(null, { selectedLayerId: null });
    await act(async () => {
      root?.render(createElement(LayersPanel, { studio: studioNull }));
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(mustFindButtonByAria(container, "調整レイヤーを追加").disabled).toBe(true);
    expect(mustFindButtonByAria(container, "テキストレイヤーを追加").disabled).toBe(true);
    expect(mustFindButtonByAria(container, "シェイプレイヤーを追加").disabled).toBe(true);
    expect(mustQuery(container, 'input[type="file"]').disabled).toBe(true);

    // テスト後のグループ掃除
    layerGroupActions.removeGroup("proj_a", groupId);
  });

  it("シナリオ 3: SceneCompositionPresetsPanel の全角/厳密数値検証・ー非許可・IME/LIFO Escape・不正途中入力時の Escape 閉鎖で誤 alert ゼロ", async () => {
    // 純粋検証関数チェック
    expect(normalizePresetNumericText("－１２．５")).toBe("-12.5");
    expect(normalizePresetNumericText("−０．５")).toBe("-0.5");
    expect(normalizePresetNumericText("ー５")).toBe("ー5"); // 長音符は変換しない
    expect(
      parseStrictPresetNumber("ー５", { label: "X", min: -1, max: 1, allowNegative: true }).ok,
    ).toBe(false);
    expect(parseStrictPresetNumber("1e2", { label: "尺", min: 0.5, max: 3600 }).ok).toBe(false);
    expect(parseStrictPresetNumber("0x10", { label: "尺", min: 0.5, max: 3600 }).ok).toBe(false);
    expect(parseStrictPresetNumber("2abc", { label: "尺", min: 0.5, max: 3600 }).ok).toBe(false);
    expect(parseStrictPresetNumber("-0", { label: "開始", min: 0, max: 100 }).ok).toBe(false);
    expect(parseStrictPresetNumber("1.5", { label: "Z", min: 0, max: 99, integer: true }).ok).toBe(
      false,
    );
    expect(validateScenePresetText("   ", "プリセット名", 80).ok).toBe(false);
    expect(validateScenePresetText("あ".repeat(81), "プリセット名", 80).ok).toBe(false);

    const media: MediaAssetDto_Serialize[] = [
      {
        id: "m1",
        name: "photo1.png",
        kind: "image",
        path: "/demo/p1.png",
        durationMs: 0,
        width: 1920,
        height: 1080,
      } as unknown as MediaAssetDto_Serialize,
    ];

    await act(async () => {
      root?.render(
        createElement(SceneCompositionPresetsPanel, {
          projectIdOverride: "proj_scene_1",
          mediaPoolOverride: media,
          timelineOverride: null,
        }),
      );
    });

    // 区間プリセット化フォームを開く → 全角正常受け入れ・不正文字列復元・逆転区間拒否
    await act(async () => {
      mustQuery(container, '[data-testid="scene-preset-capture-toggle-btn"]').click();
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    const startInput = mustQuery(container, '[data-testid="scene-capture-start-input"]');
    const endInput = mustQuery(container, '[data-testid="scene-capture-end-input"]');
    await act(async () => {
      setInputValue(startInput, "２．５");
      fireReactProp(startInput, "onBlur", {});
    });
    expect(startInput.value).toBe("2.5");
    await act(async () => {
      setInputValue(endInput, "1.0");
      fireReactProp(endInput, "onBlur", {});
    });
    await act(async () => {
      mustQuery(container, '[data-testid="scene-preset-capture-submit-btn"]').click();
    });
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("0.1 秒以上");

    // 通知を閉じた後、不正途中入力のまま LIFO Escape 閉鎖 → 後続 blur で誤 alert が起きないこと
    await act(async () => {
      mustQuery(container, 'button[aria-label="通知を閉じる"]').click();
    });
    await act(async () => {
      setInputValue(startInput, "2abc");
      invokeTopModalEscapeHandler();
      fireReactProp(startInput, "onBlur", {});
    });
    expect(container.querySelector('[data-testid="scene-preset-capture-form"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // ビルダー起動 → 不正数値復元 + Enter後の再入力blur検証 + 未確定スロット数値保存拒否 + 空白ラベル拒否 + Escape 解除
    await act(async () => {
      mustQuery(container, '[data-testid="scene-preset-new-btn"]').click();
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    const zInput = mustQuery(container, '[data-testid="scene-builder-slot-z-input"]');
    await act(async () => {
      setInputValue(zInput, "2");
      fireReactProp(zInput, "onKeyDown", { key: "Enter" });
      // Enter 後でも再編集して blur した不正入力が握りつぶされないこと
      setInputValue(zInput, "1.5");
      fireReactProp(zInput, "onBlur", {});
    });
    expect(zInput.value).toBe("2");
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("整数");

    // onBlur を経ずスロット数値欄に不正途中入力したまま保存 → 拒否 + alert
    await act(async () => {
      mustQuery(container, 'button[aria-label="通知を閉じる"]').click();
      setInputValue(zInput, "99abc");
      mustQuery(container, '[data-testid="scene-builder-save-btn"]').click();
    });
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("整数");

    await act(async () => {
      mustQuery(container, 'button[aria-label="通知を閉じる"]').click();
      setInputValue(mustQuery(container, '[data-testid="scene-builder-slot-label"]'), "   ");
      mustQuery(container, '[data-testid="scene-builder-save-btn"]').click();
    });
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("空白のみ");

    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(container.querySelector('[data-testid="scene-preset-builder"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  it("シナリオ 4: SceneCompositionPresetsPanel の bridge 不在・空追加 alert・仮 ID 非使用・syncLiveStudio 古い応答破棄・projectIdOverride 切替清掃", async () => {
    // bridge 不在 + projectIdOverride 未指定 → サンプル追加と字幕既定が暗黙 proj_001 を使わず alert
    await act(async () => {
      root?.render(createElement(SceneCompositionPresetsPanel, {}));
    });
    await act(async () => {
      mustQuery(container, '[data-testid="scene-preset-seed-demo-media-btn"]').click();
    });
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("スタジオ接続");

    await act(async () => {
      mustQuery(container, '[data-testid="scene-subtitle-default-apply-btn"]').click();
    });
    expect(mustQuery(container, '[role="alert"]').textContent).toContain(
      "プロジェクトが読み込まれていません",
    );

    // syncLiveStudio 連番トークン（同一 key のまま切替）: 旧作品の遅延応答が新作品を上書きしない
    let resolveOldProj: (v: unknown) => void = () => {};
    let currentProjId = "old_proj";
    let callCount = 0;
    const baseClient = createBrowserStudioClient();
    const baseBridge = getStudioSessionBridgeForClient(baseClient);
    const dynamicBridge = {
      ...baseBridge,
      getProjectId: () => currentProjId,
      getProject: () => {
        callCount += 1;
        if (callCount === 1) {
          return new Promise((res) => {
            resolveOldProj = res;
          });
        }
        return Promise.resolve({
          id: "new_proj",
          name: "New",
          mediaPool: [
            {
              id: "new_m1",
              name: "new_asset.png",
              kind: "image",
              path: "/new.png",
              durationMs: 0,
              width: 100,
              height: 100,
            },
          ],
        });
      },
      getTimeline: () => Promise.resolve(null),
      addMediaAssets: vi.fn().mockResolvedValue([]),
    };

    await act(async () => {
      setActiveStudioSessionBridge(dynamicBridge as unknown as typeof baseBridge);
      root?.render(createElement(SceneCompositionPresetsPanel, { key: "sync-same-instance" }));
      await Promise.resolve();
    });
    // 同一インスタンスのまま新作品へセッション切替
    await act(async () => {
      currentProjId = "new_proj";
      setActiveStudioSessionBridge({ ...dynamicBridge } as unknown as typeof baseBridge);
      await Promise.resolve();
    });
    expect(container.textContent).toContain("new_asset.png");
    // 旧作品の遅延応答を解決しても新作品を上書きしないこと
    await act(async () => {
      resolveOldProj({
        id: "old_proj",
        name: "Old",
        mediaPool: [
          {
            id: "old_m1",
            name: "old_stale.png",
            kind: "image",
            path: "/old.png",
            durationMs: 0,
            width: 100,
            height: 100,
          },
        ],
      });
      await Promise.resolve();
    });
    expect(container.textContent).toContain("new_asset.png");
    expect(container.textContent).not.toContain("old_stale.png");

    // 同一インスタンスを override モードへ切替 → 以降テスト
    await act(async () => {
      root?.render(
        createElement(SceneCompositionPresetsPanel, {
          key: "override-switch",
          projectIdOverride: "p_next",
          mediaPoolOverride: [],
        }),
      );
      await Promise.resolve();
    });

    // addMediaAssets が空配列 [] の場合も alert 表示
    await act(async () => {
      mustQuery(container, '[data-testid="scene-preset-seed-demo-media-btn"]').click();
      await Promise.resolve();
    });
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("追加に失敗しました");

    // projectIdOverride 変更時に開いていたフォームとエラーが清掃され、直後の展開欄 blur 検証が活きること
    await act(async () => {
      mustQuery(container, '[data-testid="scene-preset-capture-toggle-btn"]').click();
    });
    expect(container.querySelector('[data-testid="scene-preset-capture-form"]')).not.toBeNull();
    await act(async () => {
      root?.render(
        createElement(SceneCompositionPresetsPanel, {
          key: "override-switch",
          projectIdOverride: "p_another",
          mediaPoolOverride: [],
        }),
      );
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="scene-preset-capture-form"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    const insertInput = mustQuery(container, '[data-testid="scene-apply-insert-sec"]');
    await act(async () => {
      setInputValue(insertInput, "2abc");
      fireReactProp(insertInput, "onBlur", {});
    });
    expect(insertInput.value).toBe("0");
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("数値");
    await act(async () => {
      setActiveStudioSessionBridge(null);
      await Promise.resolve();
    });
  });

  it("シナリオ 5: 明暗テーマ禁止クラスゼロと既存契約（onDragLeave・固定色 Tailwind 禁止・hover:brightness 排除）", () => {
    const layersSrc = readFileSync(LAYERS_SRC_PATH, "utf8");
    const sceneSrc = readFileSync(SCENE_SRC_PATH, "utf8");

    for (const [name, src] of [
      ["LayersPanel.tsx", layersSrc],
      ["SceneCompositionPresetsPanel.tsx", sceneSrc],
    ] as const) {
      expect(src, `${name} に hover:brightness- が残存`).not.toMatch(/hover:brightness-/);
      expect(src, `${name} に hover:text-[var(--status-danger)] が残存`).not.toContain(
        "hover:text-[var(--status-danger)]",
      );
      expect(src, `${name} に hover:bg-black/20 が残存`).not.toContain("hover:bg-black/20");
      expect(src, `${name} に 10.5px 文字が残存`).not.toContain("text-[10.5px]");
      expect(src, `${name} に var(--...)/<alpha> が残存`).not.toMatch(
        /(?:bg|border|border-l)-\[var\(--[^)]+\)\]\//,
      );
      const fixedTailwind =
        src.match(
          /(?:bg|text|border|fill)-(?:(?:slate|zinc|neutral|gray|stone|black|white|amber|red|green|blue|emerald|cyan|purple|rose|sky|yellow)-[0-9]+|\[#[0-9a-fA-F]{3,8}\])/g,
        ) ?? [];
      expect(fixedTailwind, `${name} に固定色 Tailwind クラスが残存`).toEqual([]);
    }
    expect(layersSrc).not.toContain("rgba(");
    expect(layersSrc).toContain("isImeComposingKeyEvent");
    expect(layersSrc).toContain("suppressLayerBlurRef");
    expect(layersSrc).toContain("suppressGroupBlurRef");
  });
});
