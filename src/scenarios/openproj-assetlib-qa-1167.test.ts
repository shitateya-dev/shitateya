import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  handleStudioPriorityShortcutKeyDown,
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  assetLibraryActions,
  createBrowserAssetLibraryClient,
  createSeedLibraryEntries,
} from "../features/library";
import {
  AudioAssetPreviewBar,
  type NativeAudioPreviewAdapter,
} from "../features/library/AudioAssetPreviewBar";
import { SharedAssetLibraryModal } from "../features/library/SharedAssetLibraryModal";
import { OpenProjectModal } from "../features/topbar/OpenProjectModal";
import {
  buildDemoProjectHubSnapshot,
  PROJECT_HUB_META_STORAGE_KEY,
  saveProjectHubMeta,
} from "../features/topbar/projectHubModel";
import { PROJECT_HUB_SHARE_SCHEMA } from "../features/topbar/projectHubTemplatesStore";
import type {
  AssetLibraryEntryDto_Serialize,
  NativeAudioStatusDto_Serialize,
} from "../generated/bindings";

const REPO_ROOT = process.cwd();
const OPEN_MODAL_SRC = resolve(REPO_ROOT, "src/features/topbar/OpenProjectModal.tsx");
const LIB_MODAL_SRC = resolve(REPO_ROOT, "src/features/library/SharedAssetLibraryModal.tsx");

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
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((entry) => entry.fn === fn && entry.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchListeners(type: string, ev: unknown, captureOnly?: boolean) {
    const list = [...(this.listeners.get(type) ?? [])];
    for (const entry of list) {
      if (captureOnly !== undefined && entry.capture !== captureOnly) continue;
      entry.fn(ev);
    }
  }
  remove() {
    this.parentNode?.removeChild(this);
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(val: string) {
    this.childNodes = [];
    if (val) {
      const t = new TestText(String(val), this.ownerDocument);
      t.parentNode = this;
      this.childNodes.push(t);
    }
  }
}

class TestText extends TestNode {
  data: string;
  constructor(text: string, doc: TestDocument | null) {
    super(3, "#text", doc);
    this.data = text;
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(val: string) {
    this.data = String(val);
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(val: string) {
    this.data = String(val);
  }
}

class TestComment extends TestNode {
  data: string;
  constructor(text: string, doc: TestDocument | null) {
    super(8, "#comment", doc);
    this.data = text;
  }
}

class TestElement extends TestNode {
  tagName: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  files: File[] | null = null;
  download = "";
  href = "";
  clickCount = 0;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  private _type = "";

  constructor(tag: string, doc: TestDocument | null) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
  }
  get type(): string {
    return this._type || this.attributes.get("type") || "";
  }
  set type(v: string) {
    this._type = String(v);
    this.attributes.set("type", String(v));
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
  get children(): TestElement[] {
    return this.childNodes.filter((c): c is TestElement => c instanceof TestElement);
  }
  get options(): TestElement[] {
    return this.childNodes.filter(
      (c): c is TestElement => c instanceof TestElement && c.tagName === "OPTION",
    );
  }
  selected = false;
  getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, val: string) {
    this.attributes.set(name, String(val));
    if (name === "value") this.value = String(val);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
  select() {
    this.focus();
  }
  click() {
    this.clickCount += 1;
    const props = getReactProps(this);
    if (typeof props.onClick === "function" && !this.disabled) {
      (props.onClick as (ev: unknown) => void)({
        target: this,
        currentTarget: this,
        button: 0,
        preventDefault() {},
        stopPropagation() {},
      });
    }
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 200, bottom: 32, width: 200, height: 32 };
  }
  querySelector(selector: string): TestElement | null {
    const testIdMatch = selector.match(/^\[data-testid="([^"]+)"\]$/);
    if (!testIdMatch) return null;
    return findByTestId(this, testIdMatch[1]);
  }
  querySelectorAll(selector: string): TestElement[] {
    const testIdMatch = selector.match(/^\[data-testid="([^"]+)"\]$/);
    if (!testIdMatch) return [];
    return findAllByTestId(this, testIdMatch[1]);
  }
}

class TestDocument extends TestNode {
  documentElement: TestElement;
  body: TestElement;
  head: TestElement;
  activeElement: TestElement;
  hidden = false;
  defaultView: TestWindow | null = null;
  nodeName = "#document";

  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new TestElement("html", this);
    this.head = new TestElement("head", this);
    this.body = new TestElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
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
  createComment(text: string): TestComment {
    return new TestComment(text, this);
  }
  getElementById(id: string): TestElement | null {
    const walk = (node: TestNode): TestElement | null => {
      if (node instanceof TestElement && node.id === id) return node;
      for (const c of node.childNodes) {
        const hit = walk(c);
        if (hit) return hit;
      }
      return null;
    };
    return walk(this.body);
  }
  querySelector(selector: string): TestElement | null {
    const m = selector.match(/^\[data-testid="([^"]+)"\]$/);
    return m ? findByTestId(this.body, m[1]) : null;
  }
  execCommand = vi.fn(() => false);
}

class TestWindow extends TestNode {
  document: TestDocument;
  location = { search: "", href: "http://localhost/" };
  navigator: { clipboard?: { writeText: (text: string) => Promise<void> } } = {};
  constructor(doc: TestDocument) {
    super(0, "#window", doc);
    this.document = doc;
    doc.defaultView = this;
  }
  override dispatchListeners(type: string, ev: unknown, captureOnly?: boolean) {
    super.dispatchListeners(type, ev, captureOnly);
  }
  setTimeout(fn: (...args: unknown[]) => void, ms?: number) {
    return globalThis.setTimeout(fn, ms);
  }
  clearTimeout(id: number) {
    globalThis.clearTimeout(id);
  }
  setInterval(fn: (...args: unknown[]) => void, ms?: number) {
    return globalThis.setInterval(fn, ms);
  }
  clearInterval(id: number) {
    globalThis.clearInterval(id);
  }
  Event = class {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  };
  HTMLIFrameElement = class {};
}

function getReactProps(el: TestElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  return key ? ((el as unknown as Record<string, unknown>)[key] as Record<string, unknown>) : {};
}

function fireProp(el: TestElement, propName: string, ev: Record<string, unknown> = {}) {
  const fn = getReactProps(el)[propName];
  if (typeof fn !== "function") {
    throw new Error(
      `Missing React prop ${propName} on <${el.tagName}> (${el.getAttribute("data-testid")})`,
    );
  }
  (fn as (event: unknown) => void)({
    target: el,
    currentTarget: el,
    button: 0,
    pointerId: 1,
    preventDefault() {},
    stopPropagation() {},
    ...ev,
  });
}

function findByTestId(root: TestNode, testId: string): TestElement | null {
  if (root instanceof TestElement && root.getAttribute("data-testid") === testId) return root;
  for (const c of root.childNodes) {
    const hit = findByTestId(c, testId);
    if (hit) return hit;
  }
  return null;
}

function findAllByTestId(root: TestNode, testId: string): TestElement[] {
  const hits: TestElement[] = [];
  if (root instanceof TestElement && root.getAttribute("data-testid") === testId) hits.push(root);
  for (const c of root.childNodes) {
    hits.push(...findAllByTestId(c, testId));
  }
  return hits;
}

function findByRole(root: TestNode, role: string): TestElement[] {
  const hits: TestElement[] = [];
  if (root instanceof TestElement && root.getAttribute("role") === role) hits.push(root);
  for (const c of root.childNodes) {
    hits.push(...findByRole(c, role));
  }
  return hits;
}

function requireByTestId(root: TestNode, testId: string): TestElement {
  const found = findByTestId(root, testId);
  if (!found) {
    throw new Error(`Expected element with data-testid="${testId}"`);
  }
  return found;
}

function requireInputByAccept(root: TestNode, acceptSub: string): TestElement {
  const found = findInputByAccept(root, acceptSub);
  if (!found) {
    throw new Error(`Expected file input accepting "${acceptSub}"`);
  }
  return found;
}

function findInputByAccept(root: TestNode, acceptSub: string): TestElement | null {
  if (
    root instanceof TestElement &&
    root.tagName === "INPUT" &&
    root.getAttribute("type") === "file" &&
    (root.getAttribute("accept") ?? "").includes(acceptSub)
  ) {
    return root;
  }
  for (const c of root.childNodes) {
    const hit = findInputByAccept(c, acceptSub);
    if (hit) return hit;
  }
  return null;
}

function setInputVal(el: TestElement, value: string) {
  el.value = value;
  fireProp(el, "onChange", { target: el, currentTarget: el });
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  onload: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onabort: ((ev?: unknown) => void) | null = null;
  aborted = false;
  file: File | null = null;

  constructor() {
    MockFileReader.instances.push(this);
  }
  readAsText(file: File) {
    this.file = file;
  }
  abort() {
    this.aborted = true;
    this.onabort?.({});
  }
  resolveText(text: string | ArrayBuffer | null) {
    this.result = text;
    this.onload?.({});
  }
  fail() {
    this.onerror?.({});
  }
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  };
}

function buildMinimalStudio(overrides: Partial<StudioStateController> = {}): StudioStateController {
  return {
    clientMode: "browser",
    project: {
      id: "proj-1167",
      name: "テスト作品1167",
      width: 1920,
      height: 1080,
      fps: 30,
      createdAt: "2026-12-23T00:00:00Z",
      updatedAt: "2026-12-23T00:00:00Z",
      mediaPool: [],
      layers: [],
    },
    mediaPool: [],
    mediaAssets: [],
    projectHub: buildDemoProjectHubSnapshot(),
    refreshProjectHub: vi.fn(async () => undefined),
    openProject: vi.fn(async () => undefined),
    openProjectFromHub: vi.fn(async () => undefined),
    browseProjectFromOtherLocation: vi.fn(async () => undefined),
    createNewProject: vi.fn(async () => undefined),
    switchWorkspace: vi.fn(async () => undefined),
    setDefaultProjectsDir: vi.fn(async () => undefined),
    addRegisteredProjectFolder: vi.fn(async () => undefined),
    removeRegisteredProjectFolder: vi.fn(async () => undefined),
    addMediaAssetsFromPaths: vi.fn(async () => undefined),
    createProjectSeries: vi.fn(async () => null),
    renameProjectSeries: vi.fn(async () => undefined),
    addSeriesEpisode: vi.fn(async () => null),
    renameSeriesEpisode: vi.fn(async () => undefined),
    reorderSeriesEpisodes: vi.fn(async () => undefined),
    assignProjectFileProduction: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as StudioStateController;
}

describe("Issue #1167: OpenProjectModal & SharedAssetLibraryModal UX・安全性・操作競合 QA", () => {
  let doc: TestDocument;
  let win: TestWindow;
  let container: TestElement;
  let root: Root | null = null;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  let consoleWarnSpy: ReturnType<typeof vi.spyOn>;
  const prevDescriptors: Record<string, PropertyDescriptor | undefined> = {};

  beforeEach(() => {
    MockFileReader.instances = [];
    const keys = [
      "window",
      "document",
      "navigator",
      "HTMLElement",
      "Node",
      "Element",
      "Text",
      "FileReader",
      "localStorage",
      "IS_REACT_ACT_ENVIRONMENT",
      "Audio",
    ];
    for (const k of keys) {
      prevDescriptors[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    }
    doc = new TestDocument();
    win = new TestWindow(doc);
    container = doc.createElement("div");
    doc.body.appendChild(container);
    const storage = createMemoryStorage();

    const patches: Record<string, unknown> = {
      window: win,
      document: doc,
      navigator: win.navigator,
      HTMLElement: TestElement,
      Node: TestNode,
      Element: TestElement,
      Text: TestText,
      FileReader: MockFileReader,
      localStorage: storage,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [k, v] of Object.entries(patches)) {
      Object.defineProperty(globalThis, k, {
        value: v,
        configurable: true,
        writable: true,
      });
    }

    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    // Ensure modal escape stack is completely clean
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
    assetLibraryActions.resetStore();
    for (const [k, desc] of Object.entries(prevDescriptors)) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete (globalThis as Record<string, unknown>)[k];
    }
    consoleErrorSpy.mockRestore();
    consoleWarnSpy.mockRestore();
  });

  function assertNoConsoleNoise() {
    const errors = consoleErrorSpy.mock.calls.map((c: unknown[]) => c.map(String).join(" "));
    const warns = consoleWarnSpy.mock.calls.map((c: unknown[]) => c.map(String).join(" "));
    expect(errors, `unexpected console.error: ${errors.join("\n")}`).toEqual([]);
    const dupKeys = warns.filter((w: string) => /same key|duplicate key/i.test(w));
    expect(dupKeys, `duplicate React key warning: ${dupKeys.join("\n")}`).toEqual([]);
  }

  it("静的契約: 端数/10px未満フォント・enabled:border-transparent・status-danger前景色・window keydown 登録が 0 件", () => {
    for (const filePath of [OPEN_MODAL_SRC, LIB_MODAL_SRC]) {
      const src = readFileSync(filePath, "utf8");
      expect(src).not.toMatch(/text-\[(?:[0-9](?:\.[0-9]+)?|[0-9]+\.[0-9]+)px\]/);
      expect(src).not.toContain("enabled:border-transparent");
      expect(src).not.toMatch(/(?:hover:)?text-\[var\(--status-danger\)\]/);
      expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
      expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
      expect(src).not.toMatch(/window\.addEventListener\(\s*["']keydown["']/);
    }
  });

  it("OpenProjectModal: 制御文字・バイト長上限・整形済み JSON 誤警告ゼロ・0件取り込み下書き保持・FileReader 異常系・逆順世代管理", async () => {
    const studio = buildMinimalStudio();
    const onClose = vi.fn();

    await act(async () => {
      root = createRoot(container as unknown as HTMLElement);
      root.render(createElement(OpenProjectModal, { open: true, studio, onClose }));
    });

    // 1. 検索語に C1 制御文字 → role="alert" 警告表示
    const searchInput = requireByTestId(container, "project-hub-search-input");
    await act(async () => {
      setInputVal(searchInput, "春セール\u0085広告");
    });
    const searchWarn = findByTestId(container, "project-hub-search-warning");
    expect(searchWarn).not.toBeNull();
    expect(searchWarn?.getAttribute("role")).toBe("alert");
    expect(searchWarn?.getAttribute("aria-live")).toBe("assertive");
    await act(async () => {
      setInputVal(searchInput, "");
    });

    // 2. タグ入力に \u2028・UTF-8 超過 → 拒否 + role="alert"
    const tagToggle = requireByTestId(container, "project-hub-tag-toggle-btn");
    await act(async () => {
      tagToggle.click();
    });
    const tagInput = requireByTestId(container, "project-hub-tag-input");
    const tagAdd = requireByTestId(container, "project-hub-tag-add-btn");
    await act(async () => {
      setInputVal(tagInput, "不良\u2028タグ");
    });
    await act(async () => {
      tagAdd.click();
    });
    expect(findByTestId(container, "project-hub-tag-error")?.getAttribute("role")).toBe("alert");
    await act(async () => {
      setInputVal(tagInput, "あ".repeat(41));
    });
    await act(async () => {
      tagAdd.click();
    });
    expect(findByTestId(container, "project-hub-tag-error")?.textContent).toContain("40");

    // 3. 自作テンプレート: C1 制御文字・無言切り詰め前 40 文字超を拒否し下書き保持
    await act(async () => {
      requireByTestId(container, "project-hub-custom-template-toggle-btn").click();
    });
    const tplLabel = requireByTestId(container, "project-hub-tpl-label-input");
    const tplSave = requireByTestId(container, "project-hub-tpl-save-btn");
    await act(async () => {
      setInputVal(tplLabel, "あ".repeat(41));
    });
    await act(async () => {
      tplSave.click();
    });
    expect(findByTestId(container, "project-hub-tpl-error")?.getAttribute("role")).toBe("alert");
    expect(tplLabel.value).toBe("あ".repeat(41));

    // 4. 台帳・共有ドロワー: 整形済み正規 JSON 誤警告ゼロ + 0件取り込み下書き保持 + コピー失敗通知
    await act(async () => {
      requireByTestId(container, "project-hub-share-toggle-btn").click();
    });
    const prettyJson = JSON.stringify(
      {
        schema: PROJECT_HUB_SHARE_SCHEMA,
        version: 1,
        templates: [
          {
            label: "整形正規テスト",
            memo: "1行目\n2行目\tOK",
            defaultTitle: "整形テスト作品",
            width: 1920,
            height: 1080,
            fps: 30,
            purpose: "video",
            favorite: false,
          },
        ],
      },
      null,
      2,
    );
    const importTa = requireByTestId(container, "project-hub-import-textarea");
    await act(async () => {
      setInputVal(importTa, prettyJson);
    });
    await act(async () => {
      requireByTestId(container, "project-hub-import-apply-btn").click();
    });
    expect(findByTestId(container, "project-hub-share-error")).toBeNull();
    expect(findByTestId(container, "project-hub-share-notice")?.textContent).toContain("追加 1");

    // 同じ JSON を skip で再投入 → 0 件反映のため成功扱いにせず下書き保持
    await act(async () => {
      setInputVal(importTa, prettyJson);
    });
    await act(async () => {
      requireByTestId(container, "project-hub-import-apply-btn").click();
    });
    expect(findByTestId(container, "project-hub-share-error")?.getAttribute("role")).toBe("alert");
    expect(importTa.value).toBe(prettyJson);

    // 5. FileReader: 不正拡張子・MIME・サイズ超過・onerror・onabort・非文字列で下書き保持
    const fileInput = requireInputByAccept(container, ".json");
    const sendFile = async (f: File) => {
      fileInput.files = [f];
      await act(async () => {
        fireProp(fileInput, "onChange", { target: fileInput, currentTarget: fileInput });
      });
    };
    await sendFile(new File(["{}"], "bad.txt", { type: "text/plain" }));
    expect(importTa.value).toBe(prettyJson);
    expect(findByTestId(container, "project-hub-share-error")?.textContent).toContain(".json");

    await sendFile(new File(["{}"], "bad.json", { type: "image/png" }));
    expect(importTa.value).toBe(prettyJson);

    const bigFile = new File(["a"], "big.json", { type: "application/json" });
    Object.defineProperty(bigFile, "size", { value: 2 * 1024 * 1024 + 1 });
    await sendFile(bigFile);
    expect(importTa.value).toBe(prettyJson);

    await sendFile(new File(["{}"], "err.json", { type: "application/json" }));
    const rErr = MockFileReader.instances[MockFileReader.instances.length - 1];
    await act(async () => {
      rErr.fail();
    });
    expect(importTa.value).toBe(prettyJson);
    expect(findByTestId(container, "project-hub-share-error")).not.toBeNull();

    await sendFile(new File(["{}"], "non-str.json", { type: "application/json" }));
    const rBin = MockFileReader.instances[MockFileReader.instances.length - 1];
    await act(async () => {
      rBin.resolveText(new ArrayBuffer(4));
    });
    expect(importTa.value).toBe(prettyJson);

    // 非世代上書き onabort（単独中断で下書き保持＋role="alert"）
    await sendFile(new File(["{}"], "abort.json", { type: "application/json" }));
    const rAbort = MockFileReader.instances[MockFileReader.instances.length - 1];
    await act(async () => {
      rAbort.abort();
    });
    expect(importTa.value).toBe(prettyJson);
    expect(findByTestId(container, "project-hub-share-error")?.getAttribute("role")).toBe("alert");
    expect(findByTestId(container, "project-hub-share-error")?.textContent).toContain("中断");

    // onload 後の UTF-8 2MB 再検証（file.size が小さくてもデコード結果が 2MB 超なら拒否＋下書き保持）
    await sendFile(new File(["{}"], "utf8big.json", { type: "application/json" }));
    const rUtf8Big = MockFileReader.instances[MockFileReader.instances.length - 1];
    await act(async () => {
      rUtf8Big.resolveText("あ".repeat(700_000));
    });
    expect(importTa.value).toBe(prettyJson);
    expect(findByTestId(container, "project-hub-share-error")?.textContent).toContain("2MB");

    // 逆順 resolve 世代管理: 先の読込が後から完了しても新しいファイル内容を上書きしない
    await sendFile(new File(['{"old":true}'], "old.json", { type: "application/json" }));
    const rOld = MockFileReader.instances[MockFileReader.instances.length - 1];
    await sendFile(new File(['{"new":true}'], "new.json", { type: "application/json" }));
    const rNew = MockFileReader.instances[MockFileReader.instances.length - 1];
    expect(rOld.aborted).toBe(true);
    await act(async () => {
      rNew.resolveText('{"new":true}');
      rOld.resolveText('{"old":true}');
    });
    expect(importTa.value).toBe('{"new":true}');

    // 6. コピー失敗時は誤成功通知せず role="alert"
    doc.execCommand.mockReturnValue(false);
    win.navigator.clipboard = { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) };
    await act(async () => {
      requireByTestId(container, "project-hub-export-copy-btn").click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(findByTestId(container, "project-hub-share-notice")).toBeNull();
    expect(findByTestId(container, "project-hub-share-error")?.getAttribute("role")).toBe("alert");

    // 7. URL.revokeObjectURL が .remove() 非依存で解放される
    const origCreateUrl = URL.createObjectURL;
    const origRevokeUrl = URL.revokeObjectURL;
    const createSpy = vi.fn(() => "blob:test-ledger-url");
    const revokeSpy = vi.fn();
    URL.createObjectURL = createSpy;
    URL.revokeObjectURL = revokeSpy;
    try {
      await act(async () => {
        requireByTestId(container, "project-hub-export-download-btn").click();
      });
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(revokeSpy).toHaveBeenCalledWith("blob:test-ledger-url");
    } finally {
      URL.createObjectURL = origCreateUrl;
      URL.revokeObjectURL = origRevokeUrl;
    }

    assertNoConsoleNoise();
  });

  it("OpenProjectModal: IME 変換中・Escape 長押し抑止・capture keyup/blur/visibilitychange 解除・LIFO・select 保護・連打二重実行防止", async () => {
    let resolveOpen!: () => void;
    const onOpenPath = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveOpen = res;
        }),
    );
    const onClose = vi.fn();
    const hub = buildDemoProjectHubSnapshot();
    saveProjectHubMeta({
      pinnedPaths: [],
      tagsByPath: { [hub.projects[0].canonicalPath]: ["重複タグ", "重複タグ"] },
      sortOrder: "modified_desc",
    });
    const studio = buildMinimalStudio({ projectHub: hub });

    await act(async () => {
      root = createRoot(container as unknown as HTMLElement);
      root.render(
        createElement(OpenProjectModal, { open: true, studio, snapshot: hub, onClose, onOpenPath }),
      );
    });

    // 重複タグがあっても React key 警告ゼロ
    expect(localStorage.getItem(PROJECT_HUB_META_STORAGE_KEY)).toBeTruthy();

    const triggerEsc = async (repeat = false, target: TestElement = doc.body) => {
      await act(async () => {
        handleStudioPriorityShortcutKeyDown(
          {
            key: "Escape",
            code: "Escape",
            metaKey: false,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            repeat,
            isComposing: false,
            target: target as unknown as EventTarget,
            preventDefault() {},
            stopImmediatePropagation() {},
          },
          studio,
        );
      });
    };

    // IME 変換中（isComposing: true / keyCode: 229）の Enter・Escape は確定/閉鎖しない
    await act(async () => {
      requireByTestId(container, "project-hub-tag-toggle-btn").click();
    });
    const tagInputIme = requireByTestId(container, "project-hub-tag-input");
    await act(async () => {
      setInputVal(tagInputIme, "変換中タグ");
    });
    await act(async () => {
      fireProp(tagInputIme, "onKeyDown", { key: "Enter", isComposing: true });
      fireProp(tagInputIme, "onKeyDown", { key: "Enter", keyCode: 229 });
    });
    expect(findByTestId(container, "project-hub-card-tag")?.textContent).not.toContain(
      "変換中タグ",
    );
    await act(async () => {
      handleStudioPriorityShortcutKeyDown(
        {
          key: "Escape",
          code: "Escape",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          repeat: false,
          isComposing: true,
          target: tagInputIme as unknown as EventTarget,
          preventDefault() {},
          stopImmediatePropagation() {},
        },
        studio,
      );
      handleStudioPriorityShortcutKeyDown(
        {
          key: "Escape",
          code: "Escape",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          repeat: false,
          keyCode: 229,
          target: tagInputIme as unknown as EventTarget,
          preventDefault() {},
          stopImmediatePropagation() {},
        },
        studio,
      );
    });
    expect(findByTestId(container, "project-hub-tag-input")).not.toBeNull();
    await triggerEsc(false);
    expect(findByTestId(container, "project-hub-tag-input")).toBeNull();
    await act(async () => {
      win.dispatchListeners("keyup", { key: "Escape" }, true);
    });

    // サブドロワーを順に開いて Escape 長押し抑止を実順序で確認
    await act(async () => {
      requireByTestId(container, "project-hub-share-toggle-btn").click();
    });
    await act(async () => {
      requireByTestId(container, "project-hub-custom-template-toggle-btn").click();
    });
    expect(findByTestId(container, "project-hub-share-drawer")).not.toBeNull();
    expect(findByTestId(container, "project-hub-custom-template-drawer")).not.toBeNull();

    // 1回目押下 → 最前面 customTemplate のみ閉じる
    await triggerEsc(false);
    expect(findByTestId(container, "project-hub-custom-template-drawer")).toBeNull();
    expect(findByTestId(container, "project-hub-share-drawer")).not.toBeNull();

    // keyup を挟まない repeat: true 長押し → 2段目は閉じない
    await triggerEsc(true);
    expect(findByTestId(container, "project-hub-share-drawer")).not.toBeNull();

    // capture keyup で解除 → 次の押下で shareDrawer が閉じる
    await act(async () => {
      win.dispatchListeners("keyup", { key: "Escape" }, true);
    });
    await triggerEsc(false);
    expect(findByTestId(container, "project-hub-share-drawer")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // ラッチ中（keyup 未送出）は repeat: true 抑止 → visibilitychange(hidden) で確実に解除
    await triggerEsc(true);
    expect(onClose).not.toHaveBeenCalled();
    doc.hidden = true;
    await act(async () => {
      doc.dispatchListeners("visibilitychange", {});
    });
    doc.hidden = false;

    // select フォーカス中は閉じない（ラッチ解除済みでも select 保護が優先）
    const sortSelect = requireByTestId(container, "project-hub-sort-select");
    sortSelect.focus();
    await triggerEsc(false, sortSelect);
    expect(onClose).not.toHaveBeenCalled();

    // フォーカスを body へ戻して 1 回でモーダル閉鎖（visibilitychange 解除が効いている証明）
    doc.body.focus();
    await triggerEsc(false);
    expect(onClose).toHaveBeenCalledTimes(1);

    // window blur でラッチ解除
    await act(async () => {
      win.dispatchListeners("blur", {});
    });

    // 連打二重実行防止（busyRef）＆ busy 処理中の Escape・背景クリック保護
    const openBtn = requireByTestId(container, "project-hub-open-card-btn");
    await act(async () => {
      openBtn.click();
      openBtn.click();
    });
    expect(onOpenPath).toHaveBeenCalledTimes(1);
    const backdropEl = requireByTestId(container, "open-project-modal-backdrop");
    await triggerEsc(false);
    await act(async () => {
      fireProp(backdropEl, "onPointerDown", {
        target: backdropEl,
        currentTarget: backdropEl,
        button: 0,
        pointerId: 11,
      });
      fireProp(backdropEl, "onPointerUp", {
        target: backdropEl,
        currentTarget: backdropEl,
        button: 0,
        pointerId: 11,
      });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveOpen();
    });

    assertNoConsoleNoise();
  });

  it("SharedAssetLibraryModal: 編集タイトル空/制御文字拒否・コピー失敗誤成功ゼロ・重複keyゼロ・Escape LIFO・長押し抑止・音声試聴5契機停止", async () => {
    const seed = createSeedLibraryEntries();
    // 重複タグと重複使用作品を注入して React key 警告ゼロを検証
    const patchedSeed: AssetLibraryEntryDto_Serialize[] = seed.map((entry, idx) =>
      idx === 0
        ? {
            ...entry,
            recipe: { ...entry.recipe, tags: ["定番", "定番", "3Dモデル"] },
            usedInProjects: ["作品A", "作品A"],
          }
        : entry,
    );
    const client = createBrowserAssetLibraryClient({ initialEntries: patchedSeed });
    assetLibraryActions.resetStore(client);
    await assetLibraryActions.loadEntries();

    const studio = buildMinimalStudio();
    const onClose = vi.fn();

    await act(async () => {
      root = createRoot(container as unknown as HTMLElement);
      root.render(createElement(SharedAssetLibraryModal, { open: true, studio, onClose }));
    });

    // 1. コピー成功直後にコピー失敗 → copiedMode（「コピー済み」）がクリアされ role="alert" 表示
    win.navigator.clipboard = { writeText: vi.fn(async () => undefined) };
    await act(async () => {
      requireByTestId(container, "asset-library-copy-handoff-btn").click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requireByTestId(container, "asset-library-copy-handoff-btn").textContent).toContain(
      "コピー済み",
    );

    doc.execCommand.mockReturnValue(false);
    win.navigator.clipboard = {
      writeText: vi.fn(async () => Promise.reject(new Error("blocked"))),
    };
    await act(async () => {
      requireByTestId(container, "asset-library-copy-handoff-btn").click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requireByTestId(container, "asset-library-copy-handoff-btn").textContent).not.toContain(
      "コピー済み",
    );
    const banner = findByTestId(container, "asset-library-status-banner");
    expect(banner?.getAttribute("role")).toBe("alert");
    expect(banner?.getAttribute("aria-live")).toBe("assertive");
    expect(banner?.textContent).toContain("失敗");

    // スクリプト単体コピー失敗も role="alert" + copiedMode 非残存
    if (findByTestId(container, "asset-library-copy-script-btn")) {
      await act(async () => {
        requireByTestId(container, "asset-library-copy-script-btn").click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(findByTestId(container, "asset-library-copy-script-btn")?.textContent).not.toContain(
        "コピー済",
      );
      expect(findByTestId(container, "asset-library-status-banner")?.getAttribute("role")).toBe(
        "alert",
      );
    }

    // 2. 編集タイトルを「空白のみ」および「制御文字」で保存 → 無言フォールバックせず role="alert" 拒否 & 下書き保持
    await act(async () => {
      requireByTestId(container, "asset-library-edit-btn").click();
    });
    const editTitle = requireByTestId(container, "asset-library-edit-title-input");
    await act(async () => {
      setInputVal(editTitle, "    ");
    });
    await act(async () => {
      requireByTestId(container, "asset-library-edit-save-btn").click();
    });
    expect(findByTestId(container, "asset-library-edit-error")?.getAttribute("role")).toBe("alert");
    expect(editTitle.value).toBe("    ");

    await act(async () => {
      setInputVal(editTitle, "   \u0007  ");
    });
    await act(async () => {
      requireByTestId(container, "asset-library-edit-save-btn").click();
    });
    expect(findByTestId(container, "asset-library-edit-error")?.getAttribute("role")).toBe("alert");
    expect(editTitle.value).toBe("   \u0007  ");

    // 2b. handleImportCatalogJsonSafe 検証（整形済み正規 JSON 誤警告ゼロ・制御文字拒否・2MB超拒否）
    await act(async () => {
      requireByTestId(container, "asset-library-exchange-toggle-btn").click();
    });
    await act(async () => {
      requireByTestId(container, "asset-library-exchange-tab-import").click();
    });
    const catTa = requireByTestId(container, "asset-library-import-textarea");
    await act(async () => {
      setInputVal(catTa, JSON.stringify({ entries: [{ title: "NG\u0085" }] }, null, 2));
    });
    await act(async () => {
      requireByTestId(container, "asset-library-import-submit-btn").click();
    });
    expect(findByTestId(container, "asset-library-status-banner")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(findByTestId(container, "asset-library-status-banner")?.textContent).toContain(
      "制御文字",
    );

    await act(async () => {
      setInputVal(catTa, "あ".repeat(700_000));
    });
    await act(async () => {
      requireByTestId(container, "asset-library-import-submit-btn").click();
    });
    expect(findByTestId(container, "asset-library-status-banner")?.textContent).toContain("2MB");

    await act(async () => {
      setInputVal(
        catTa,
        JSON.stringify(
          {
            schema: "shitateya.asset_library_catalog.v1",
            entries: [
              {
                title: "正規整形カタログ",
                kind: "image",
                rating: 4,
                tags: ["背景"],
                styleSummary: "1行目\n2行目\tOK",
                qualityNotes: "改行OK\nタブ\tOK",
              },
            ],
          },
          null,
          2,
        ),
      );
    });
    await act(async () => {
      requireByTestId(container, "asset-library-import-submit-btn").click();
    });
    expect(findByTestId(container, "asset-library-status-banner")?.textContent).not.toContain(
      "制御文字",
    );

    // 3. Escape LIFO: 削除確認 → 台帳入出力 → 編集 → モーダル閉鎖 + 長押し抑止
    await act(async () => {
      requireByTestId(container, "asset-library-delete-btn").click();
    });
    const fireEsc = async (repeat = false) => {
      await act(async () => {
        handleStudioPriorityShortcutKeyDown(
          {
            key: "Escape",
            code: "Escape",
            metaKey: false,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            repeat,
            isComposing: false,
            target: doc.body as unknown as EventTarget,
            preventDefault() {},
            stopImmediatePropagation() {},
          },
          studio,
        );
      });
    };
    const releaseEsc = async () => {
      await act(async () => {
        win.dispatchListeners("keyup", { key: "Escape" }, true);
      });
    };

    // 1段目: 削除確認キャンセル
    await fireEsc();
    expect(findByTestId(container, "asset-library-delete-confirm-btn")).toBeNull();
    // 長押し repeat では台帳入出力は閉じない
    await fireEsc(true);
    expect(findByTestId(container, "asset-library-exchange-panel")).not.toBeNull();
    // 2段目: 台帳入出力閉じる
    await releaseEsc();
    await fireEsc();
    expect(findByTestId(container, "asset-library-exchange-panel")).toBeNull();
    // 3段目: 編集閉じる
    await releaseEsc();
    await fireEsc();
    expect(findByTestId(container, "asset-library-edit-title-input")).toBeNull();
    // 4段目: モーダル閉鎖
    await releaseEsc();
    await fireEsc();
    expect(onClose).toHaveBeenCalledTimes(1);

    // 4. 背景クリック保護: 内側クリックは閉じず誤エラーも出さない + pointercancel + blur + 二重閉鎖防止
    const alertsBefore = findByRole(container, "alert").length;
    const modalInner = requireByTestId(container, "asset-library-modal");
    const backdrop = requireByTestId(container, "asset-library-modal-backdrop");
    await act(async () => {
      fireProp(backdrop, "onMouseDown", { target: modalInner, currentTarget: backdrop, button: 0 });
      fireProp(backdrop, "onMouseUp", { target: backdrop, currentTarget: backdrop, button: 0 });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(findByRole(container, "alert").length).toBe(alertsBefore);

    await act(async () => {
      fireProp(backdrop, "onPointerDown", {
        target: backdrop,
        currentTarget: backdrop,
        button: 0,
        pointerId: 5,
      });
      fireProp(backdrop, "onPointerCancel", {
        target: backdrop,
        currentTarget: backdrop,
        pointerId: 5,
      });
      fireProp(backdrop, "onPointerUp", {
        target: backdrop,
        currentTarget: backdrop,
        button: 0,
        pointerId: 5,
      });
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireProp(backdrop, "onPointerDown", {
        target: backdrop,
        currentTarget: backdrop,
        button: 0,
        pointerId: 6,
      });
      win.dispatchListeners("blur", {});
      fireProp(backdrop, "onPointerUp", {
        target: backdrop,
        currentTarget: backdrop,
        button: 0,
        pointerId: 6,
      });
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // pointerDown + mouseDown → pointerUp + mouseUp で二重閉鎖せず 1 回のみ
    await act(async () => {
      fireProp(backdrop, "onPointerDown", {
        target: backdrop,
        currentTarget: backdrop,
        button: 0,
        pointerId: 7,
      });
      fireProp(backdrop, "onMouseDown", { target: backdrop, currentTarget: backdrop, button: 0 });
      fireProp(backdrop, "onPointerUp", {
        target: backdrop,
        currentTarget: backdrop,
        button: 0,
        pointerId: 7,
      });
      fireProp(backdrop, "onMouseUp", { target: backdrop, currentTarget: backdrop, button: 0 });
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    // 4b. 同期連打ガード（同一 tick 2 回連打で 1 回のみ実行・処理中は Escape 非閉鎖）
    let resolveImport!: () => void;
    const importSpy = vi.spyOn(assetLibraryActions, "importEntryToProject").mockImplementation(
      () =>
        new Promise((res) => {
          resolveImport = () => res(null);
        }),
    );
    const importBtn = requireByTestId(container, "asset-library-import-btn");
    await act(async () => {
      importBtn.click();
      importBtn.click();
    });
    expect(importSpy).toHaveBeenCalledTimes(1);
    await releaseEsc();
    await fireEsc();
    expect(onClose).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolveImport();
    });
    importSpy.mockRestore();

    // 4c. Undo 同期連打ガード（同一 tick 2 回連打で 1 回のみ実行）
    await act(async () => {
      await assetLibraryActions.batchSetRating([patchedSeed[0].id], 3);
    });
    let resolveUndo!: () => void;
    const undoSpy = vi.spyOn(assetLibraryActions, "undoLibraryHistory").mockImplementation(
      () =>
        new Promise((res) => {
          resolveUndo = () => res(true);
        }),
    );
    const undoBtn = requireByTestId(container, "asset-library-undo-btn");
    await act(async () => {
      undoBtn.click();
      undoBtn.click();
    });
    expect(undoSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveUndo();
    });
    undoSpy.mockRestore();

    // 5. 音声試聴プレビュー契約維持（Issue #988: open=false / entry切替 / registerFormOpen / inspectorMode / unmount 全 5 契機停止）
    const audioEntry = seed.find((e) => e.kind === "audio") as AssetLibraryEntryDto_Serialize;
    const otherEntry = seed.find((e) => e.kind !== "audio") as AssetLibraryEntryDto_Serialize;
    const statusOk: NativeAudioStatusDto_Serialize = {
      deviceAvailable: true,
      deviceError: null,
      mode: "library",
      isPlaying: true,
      positionMs: 100,
      durationMs: 5000,
      rate: 1,
      muted: false,
      volume: 1,
      generation: 1,
      underrunCount: 0,
      activeEntryId: audioEntry.id,
      error: null,
      meter: {
        rmsLeft: 0.1,
        rmsRight: 0.1,
        peakLeft: 0.2,
        peakRight: 0.2,
        rmsDbLeft: -20,
        rmsDbRight: -20,
        peakDbLeft: -14,
        peakDbRight: -14,
        clipping: false,
        active: true,
      },
    };
    const adapter: NativeAudioPreviewAdapter = {
      start: vi.fn(async () => statusOk),
      seek: vi.fn(async () => statusOk),
      pause: vi.fn(async () => ({ ...statusOk, isPlaying: false })),
      stop: vi.fn(async () => ({ ...statusOk, isPlaying: false, positionMs: 0 })),
      getStatus: vi.fn(async () => statusOk),
    };
    const stopCount = () => (adapter.stop as ReturnType<typeof vi.fn>).mock.calls.length;

    await act(async () => {
      root?.render(
        createElement(AudioAssetPreviewBar, {
          entry: audioEntry,
          active: true,
          useNativeAudio: true,
          nativeAudioAdapter: adapter,
        }),
      );
    });
    expect(findByTestId(container, "asset-library-audio-time")?.textContent).toContain("--:--");
    await act(async () => {
      requireByTestId(container, "asset-library-audio-play-btn").click();
      await Promise.resolve();
    });
    expect(adapter.start).toHaveBeenCalledTimes(1);

    const sBeforeClose = stopCount();
    await act(async () => {
      root?.render(
        createElement(AudioAssetPreviewBar, {
          entry: audioEntry,
          active: false,
          useNativeAudio: true,
          nativeAudioAdapter: adapter,
        }),
      );
    });
    expect(stopCount()).toBeGreaterThan(sBeforeClose);

    await act(async () => {
      root?.render(
        createElement(AudioAssetPreviewBar, {
          entry: audioEntry,
          active: true,
          useNativeAudio: true,
          nativeAudioAdapter: adapter,
        }),
      );
    });
    const sBeforeSwitch = stopCount();
    await act(async () => {
      root?.render(
        createElement(AudioAssetPreviewBar, {
          entry: otherEntry,
          active: true,
          useNativeAudio: true,
          nativeAudioAdapter: adapter,
        }),
      );
    });
    expect(stopCount()).toBeGreaterThan(sBeforeSwitch);

    // 契機3/4/5: SharedAssetLibraryModal の active 条件契約 + unmount 停止
    const libSrc = readFileSync(LIB_MODAL_SRC, "utf8");
    expect(libSrc).toContain(
      'active={open && !state.registerFormOpen && state.inspectorMode === "detail"}',
    );
    await act(async () => {
      root?.render(
        createElement(AudioAssetPreviewBar, {
          entry: audioEntry,
          active: true,
          useNativeAudio: true,
          nativeAudioAdapter: adapter,
        }),
      );
    });
    const sBeforeUnmount = stopCount();
    await act(async () => {
      root?.unmount();
    });
    root = null;
    expect(stopCount()).toBeGreaterThan(sBeforeUnmount);

    assertNoConsoleNoise();
  });
});
