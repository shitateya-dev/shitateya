import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { StyleConsistencyPanel } from "../features/library/StyleConsistencyPanel";
import { STYLE_CONSISTENCY_PACK_SCHEMA } from "../features/library/styleConsistencyExport";
import {
  getStyleConsistencyState,
  STYLE_CONSISTENCY_STORAGE_KEY,
  styleConsistencyActions,
} from "../features/library/styleConsistencyStore";
import { RenderQueuePanel } from "../features/topbar/RenderQueuePanel";
import { createPresetRenderJob, type RenderQueueJob } from "../features/topbar/renderQueueEngine";
import { RENDER_QUEUE_TEMPLATE_SCHEMA } from "../features/topbar/renderQueueExchangeEngine";
import {
  DEFAULT_QUEUE_POLICY_STORAGE_KEY,
  QUEUE_POLICY_PACK_SCHEMA,
  QUEUE_POLICY_PACK_VERSION,
} from "../features/topbar/renderQueuePolicyStore";

// ---------------------------------------------------------------------------
// Minimal real DOM harness for React 19 createRoot() + act()
// ---------------------------------------------------------------------------

type AnyListener = (ev: Record<string, unknown>) => void;

class HarnessNode {
  nodeType: number;
  nodeName: string;
  parentNode: HarnessNode | null = null;
  childNodes: HarnessNode[] = [];
  ownerDocument: HarnessDocument | null;
  protected listeners = new Map<string, Array<{ fn: AnyListener; capture: boolean }>>();

  constructor(nodeType: number, nodeName: string, doc: HarnessDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }

  get firstChild(): HarnessNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): HarnessNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): HarnessNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  get previousSibling(): HarnessNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }
  get parentElement(): HarnessElement | null {
    return this.parentNode instanceof HarnessElement ? this.parentNode : null;
  }

  appendChild<T extends HarnessNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends HarnessNode>(child: T, ref: HarnessNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    if (!ref) {
      this.childNodes.push(child);
      return child;
    }
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
    return child;
  }

  removeChild<T extends HarnessNode>(child: T): T {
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

  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.childNodes) {
      if (c === other || c.contains(other)) return true;
    }
    return false;
  }

  addEventListener(type: string, fn: AnyListener, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(
    type: string,
    fn: AnyListener,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((entry) => entry.fn !== fn || entry.capture !== capture),
    );
  }

  dispatchEvent(ev: Record<string, unknown>): boolean {
    const type = String(ev.type);
    const list = this.listeners.get(type) ?? [];
    const target = ev.target ?? this;
    let defaultPrevented = false;
    let stopped = false;
    const eventObj: Record<string, unknown> = {
      ...ev,
      target,
      currentTarget: this,
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault: () => {
        defaultPrevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
      stopImmediatePropagation: () => {
        stopped = true;
      },
    };
    for (const entry of [...list]) {
      entry.fn(eventObj);
      if (stopped) break;
    }
    return !defaultPrevented;
  }
}

class HarnessText extends HarnessNode {
  data: string;
  constructor(data: string, doc: HarnessDocument) {
    super(3, "#text", doc);
    this.data = data;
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

class HarnessComment extends HarnessNode {
  data: string;
  constructor(data: string, doc: HarnessDocument) {
    super(8, "#comment", doc);
    this.data = data;
  }
}

class HarnessElement extends HarnessNode {
  tagName: string;
  namespaceURI: string | null;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  files: unknown[] | null = null;
  open = false;
  type = "";
  href = "";
  download = "";

  constructor(tag: string, doc: HarnessDocument, ns: string | null = null) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
    if (this.tagName === "INPUT") this.type = "text";
  }

  get options(): HarnessElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }

  get textContent(): string {
    return this.childNodes
      .map((c) => (c instanceof HarnessText || c instanceof HarnessElement ? c.textContent : ""))
      .join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v.length > 0 && this.ownerDocument) {
      this.appendChild(this.ownerDocument.createTextNode(v));
    }
  }

  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === "value") this.value = str;
    if (name === "checked") this.checked = true;
    if (name === "disabled") this.disabled = true;
    if (name === "open") this.open = true;
    if (name === "type") this.type = str;
  }
  setAttributeNS(_ns: string, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "checked") this.checked = false;
    if (name === "disabled") this.disabled = false;
    if (name === "open") this.open = false;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 320, height: 176, right: 320, bottom: 176, x: 0, y: 0 };
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click", bubbles: true, target: this });
  }
  findAll(pred: (el: HarnessElement) => boolean): HarnessElement[] {
    const out: HarnessElement[] = [];
    const walk = (node: HarnessNode) => {
      if (node instanceof HarnessElement) {
        if (pred(node)) out.push(node);
        for (const c of node.childNodes) walk(c);
      }
    };
    walk(this);
    return out;
  }
  byTestId(id: string): HarnessElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
  byId(id: string): HarnessElement | null {
    return this.findAll((el) => el.getAttribute("id") === id)[0] ?? null;
  }
  byAriaLabel(label: string): HarnessElement | null {
    return this.findAll((el) => el.getAttribute("aria-label") === label)[0] ?? null;
  }
}

class HarnessDocument extends HarnessNode {
  documentElement: HarnessElement;
  head: HarnessElement;
  body: HarnessElement;
  activeElement: HarnessElement | null;
  defaultView: HarnessWindow;
  constructor(win: HarnessWindow) {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.defaultView = win;
    this.documentElement = new HarnessElement("html", this);
    this.head = new HarnessElement("head", this);
    this.body = new HarnessElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
  }
  createElement(tag: string): HarnessElement {
    return new HarnessElement(tag, this);
  }
  createElementNS(ns: string, tag: string): HarnessElement {
    return new HarnessElement(tag, this, ns);
  }
  createTextNode(text: string): HarnessText {
    return new HarnessText(text, this);
  }
  createComment(text: string): HarnessComment {
    return new HarnessComment(text, this);
  }
}

class HarnessWindow extends HarnessNode {
  document: HarnessDocument;
  HTMLIFrameElement = class {};
  HTMLElement = HarnessElement;
  SVGElement = HarnessElement;
  Element = HarnessElement;
  Node = HarnessNode;
  Text = HarnessText;
  localStorage: Storage;
  event = undefined;
  constructor(storage: Storage) {
    super(0, "#window", null);
    this.document = new HarnessDocument(this);
    this.localStorage = storage;
  }
}

function createMemoryStorage(): Storage & { failSetItem: boolean } {
  const map = new Map<string, string>();
  return {
    failSetItem: false,
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(idx: number) {
      return [...map.keys()][idx] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, val: string) {
      if (this.failSetItem) throw new Error("QuotaExceededError");
      map.set(key, val);
    },
  };
}

const origGlobals = new Map<string, PropertyDescriptor | undefined>();
function setGlobal(name: string, value: unknown): void {
  if (!origGlobals.has(name)) {
    origGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  }
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
function restoreGlobals(): void {
  for (const [name, desc] of origGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, name, desc);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  origGlobals.clear();
}

function getReactProps(el: HarnessElement): Record<string, unknown> {
  for (const key of Object.keys(el)) {
    if (key.startsWith("__reactProps$")) {
      return (el as unknown as Record<string, Record<string, unknown>>)[key];
    }
  }
  return {};
}

async function clickEl(el: HarnessElement | null): Promise<void> {
  if (!el) throw new Error("clickEl: element not found");
  await act(async () => {
    const props = getReactProps(el);
    if (typeof props.onClick === "function") {
      (props.onClick as (e: Record<string, unknown>) => void)({
        preventDefault: () => {},
        stopPropagation: () => {},
        target: el,
        currentTarget: el,
      });
    }
  });
}

async function changeEl(el: HarnessElement | null, value: string): Promise<void> {
  if (!el) throw new Error("changeEl: element not found");
  await act(async () => {
    el.value = value;
    const props = getReactProps(el);
    if (typeof props.onChange === "function") {
      (props.onChange as (e: Record<string, unknown>) => void)({
        target: el,
        currentTarget: el,
      });
    }
  });
}

async function blurEl(el: HarnessElement | null): Promise<void> {
  if (!el) throw new Error("blurEl: element not found");
  await act(async () => {
    const props = getReactProps(el);
    if (typeof props.onBlur === "function") {
      (props.onBlur as (e: Record<string, unknown>) => void)({
        target: el,
        currentTarget: el,
      });
    }
  });
}

async function keyDownEl(
  el: HarnessElement | null,
  init: {
    key: string;
    isComposing?: boolean;
    keyCode?: number;
    repeat?: boolean;
  },
): Promise<{ stopped: boolean; prevented: boolean }> {
  if (!el) throw new Error("keyDownEl: element not found");
  let stopped = false;
  let prevented = false;
  await act(async () => {
    const props = getReactProps(el);
    if (typeof props.onKeyDown === "function") {
      (props.onKeyDown as (e: Record<string, unknown>) => void)({
        key: init.key,
        isComposing: init.isComposing ?? false,
        keyCode: init.keyCode ?? 0,
        repeat: init.repeat ?? false,
        nativeEvent: {
          isComposing: init.isComposing ?? false,
          keyCode: init.keyCode ?? 0,
        },
        target: el,
        currentTarget: el,
        preventDefault: () => {
          prevented = true;
        },
        stopPropagation: () => {
          stopped = true;
        },
      });
    }
  });
  return { stopped, prevented };
}

function makeSampleJob(overrides: Partial<RenderQueueJob> = {}): RenderQueueJob {
  const base = createPresetRenderJob({
    presetId: "youtube_1080p",
    projectId: "proj-a",
    baseFileName: "demo",
    durationMs: 12000,
  });
  return { ...base, ...overrides };
}

const activeHarnesses: Array<{ unmount: () => Promise<void> }> = [];
function mountHarness(options: { strict?: boolean } = {}) {
  const storage = createMemoryStorage();
  const win = new HarnessWindow(storage);
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  setGlobal("window", win);
  setGlobal("document", win.document);
  setGlobal("HTMLElement", HarnessElement);
  setGlobal("SVGElement", HarnessElement);
  setGlobal("Element", HarnessElement);
  setGlobal("Node", HarnessNode);
  setGlobal("Text", HarnessText);
  setGlobal("localStorage", storage);
  setGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const root: Root = createRoot(container as unknown as HTMLElement);
  const render = async (node: ReturnType<typeof createElement>) => {
    await act(async () => {
      root.render(options.strict ? createElement(StrictMode, null, node) : node);
    });
  };
  let unmounted = false;
  const unmount = async () => {
    if (unmounted) return;
    unmounted = true;
    await act(async () => {
      root.unmount();
    });
  };
  activeHarnesses.push({ unmount });
  return { win, doc: win.document, container, storage, render, unmount };
}

function assertNoDanglingDescribedBy(root: HarnessElement): void {
  const els = root.findAll((el) => el.hasAttribute("aria-describedby"));
  for (const el of els) {
    const refId = el.getAttribute("aria-describedby") ?? "";
    for (const id of refId.split(/\s+/).filter(Boolean)) {
      expect(root.byId(id), `dangling aria-describedby="${id}"`).not.toBeNull();
    }
  }
}

describe("Issue #1202: レンダーキュー管理画面と見本統一・整合性評価パネルの深掘り UI/UX QA", () => {
  let consoleErrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleErrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    styleConsistencyActions.resetStore();
    while (hasActiveModalEscapeHandler()) invokeTopModalEscapeHandler();
  });

  afterEach(async () => {
    while (activeHarnesses.length > 0) {
      const item = activeHarnesses.pop();
      if (item) await item.unmount();
    }
    while (hasActiveModalEscapeHandler()) invokeTopModalEscapeHandler();
    consoleErrSpy.mockRestore();
    restoreGlobals();
    vi.restoreAllMocks();
  });

  it("シナリオ 1: 静的品質規約（端数px・10px未満・truncate・直色・半透明修飾・maxLength・disabled契約）を完全遵守する", () => {
    const rqSrc = readFileSync(
      resolve(process.cwd(), "src/features/topbar/RenderQueuePanel.tsx"),
      "utf8",
    );
    const scSrc = readFileSync(
      resolve(process.cwd(), "src/features/library/StyleConsistencyPanel.tsx"),
      "utf8",
    );

    for (const [name, src] of [
      ["RenderQueuePanel.tsx", rqSrc],
      ["StyleConsistencyPanel.tsx", scSrc],
    ] as const) {
      expect(src, `${name} 10px未満/端数px`).not.toMatch(/text-\[(?:[0-9](?:\.\d+)?|\d+\.\d+)px\]/);
      expect(src, `${name} truncate`).not.toMatch(/\btruncate\b/);
      expect(src, `${name} --text-muted`).not.toContain("--text-muted");
      expect(src, `${name} text-white`).not.toContain("text-white");
      expect(src, `${name} 直色 hex`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(src, `${name} hover:opacity-`).not.toContain("hover:opacity-");
      expect(src, `${name} 裸 hover:brightness-`).not.toMatch(/(?<!enabled:)hover:brightness-/);
      expect(src, `${name} maxLength`).not.toMatch(/\bmaxLength\b/);
      expect(src, `${name} 半透明トークン`).not.toMatch(/\]\/\d+/);
      expect(src, `${name} window keydown 新規禁止`).not.toContain('addEventListener("keydown"');
    }

    // 既存契約差分: RQ は disabled:opacity-100 統一、Style は disabled:opacity-* 全面禁止
    expect(rqSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(rqSrc).toContain("disabled:opacity-100");
    expect(scSrc).not.toMatch(/disabled:opacity-\d+/);
    expect((rqSrc.match(/方針重複時の扱い/g) ?? []).length).toBe(1);
    expect((scSrc.match(/重複時:/g) ?? []).length).toBe(1);
    expect((scSrc.match(/重複時の扱い/g) ?? []).length).toBe(0);
  });

  it("シナリオ 2: IME 保護・長押し保護・Escape 非消費＆LIFO 1枚閉鎖・入力下書き復帰", async () => {
    const h = mountHarness();
    const job = makeSampleJob({ id: "j1", outputPath: "ok_cut.01.mp4" });
    await h.render(
      createElement(RenderQueuePanel, {
        jobs: [job],
        projectId: "proj-a",
        baseFileName: "demo",
        durationMs: 12000,
        isRunning: false,
        onChangeJobs: () => {},
        onStartBatch: () => {},
        onCancelBatch: () => {},
      }),
    );

    // 閉状態では Escape スタックに登録していない（非消費）
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // 方針ドロワーを開く → Escape スタックに登録される
    await clickEl(h.container.byTestId("rq-drawer-policies-btn"));
    expect(h.container.byTestId("rq-policies-drawer")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // IME 変換中（isComposing / keyCode 229）は Enter/Escape で保存・閉鎖しない
    const nameInput = h.container.byTestId("rq-policy-name-input");
    await changeEl(nameInput, "テスト方針");
    const imeRes = await keyDownEl(nameInput, { key: "Enter", isComposing: true });
    expect(imeRes.stopped).toBe(true);
    expect(h.container.byTestId("rq-policy-notice")).toBeNull();

    const imeEsc229 = await keyDownEl(nameInput, { key: "Escape", keyCode: 229 });
    expect(imeEsc229.stopped).toBe(true);
    expect(h.container.byTestId("rq-policies-drawer")).not.toBeNull();
    expect(nameInput?.value).toBe("テスト方針");

    // 通常 Escape は入力下書き復帰のみ実行し stopPropagation でドロワー閉鎖と同時発火しない
    const escInput = await keyDownEl(nameInput, { key: "Escape" });
    expect(escInput.stopped).toBe(true);
    expect(nameInput?.value).toBe("");
    expect(h.container.byTestId("rq-policies-drawer")).not.toBeNull();

    // repeat=true の長押し Escape は消費せず抑止
    const repEsc = await keyDownEl(h.container.byTestId("render-queue-panel"), {
      key: "Escape",
      repeat: true,
    });
    expect(repEsc.prevented).toBe(true);
    expect(h.container.byTestId("rq-policies-drawer")).not.toBeNull();

    // 交換パネルも開く → LIFO 順で 1 枚ずつ閉じる
    await clickEl(h.container.byTestId("render-queue-exchange-toggle-btn"));
    expect(h.container.byTestId("render-queue-exchange-panel")).not.toBeNull();
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(h.container.byTestId("render-queue-exchange-panel")).toBeNull();
    expect(h.container.byTestId("rq-policies-drawer")).not.toBeNull();
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(h.container.byTestId("rq-policies-drawer")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    await h.unmount();
  });

  it("シナリオ 3: 生文字列下書き・全角正規化・トークン超過拒否・出力名境界・blur誤送信防止", async () => {
    const h = mountHarness();
    const onChangeJobs = vi.fn();
    const job = makeSampleJob({ id: "j1", outputPath: "cut.01.mp4" });
    await h.render(
      createElement(RenderQueuePanel, {
        jobs: [job],
        projectId: "proj-a",
        baseFileName: "demo",
        durationMs: 12000,
        isRunning: false,
        onChangeJobs,
        onStartBatch: () => {},
        onCancelBatch: () => {},
      }),
    );

    // 出力名: 相対パス内の単ドットファイル名は許可、../ と絶対パス・制御文字は拒否
    const pathInput = h.container.byTestId("render-queue-path-input-j1");
    await changeEl(pathInput, "../escape.mp4");
    expect(pathInput?.getAttribute("aria-invalid")).toBe("true");
    assertNoDanglingDescribedBy(h.container);
    expect(onChangeJobs).not.toHaveBeenCalled();

    await changeEl(pathInput, "/etc/passwd");
    expect(pathInput?.getAttribute("aria-invalid")).toBe("true");
    expect(onChangeJobs).not.toHaveBeenCalled();

    await changeEl(pathInput, "bad\u0007name.mp4");
    expect(pathInput?.getAttribute("aria-invalid")).toBe("true");
    expect(onChangeJobs).not.toHaveBeenCalled();

    // blur で直前有効値へ復帰
    await blurEl(pathInput);
    expect(pathInput?.value).toBe("cut.01.mp4");
    expect(pathInput?.getAttribute("aria-invalid")).toBeNull();

    // 一括命名: 80文字超になるトークン追記は無言切り詰めせず拒否
    const namingInput = h.container.byTestId("render-queue-naming-input");
    await changeEl(namingInput, "a".repeat(78));
    await clickEl(h.container.byTestId("render-queue-token-project"));
    expect(namingInput?.getAttribute("aria-invalid")).toBe("true");
    expect(namingInput?.value.length).toBe(78);

    // 検索欄制御文字拒否
    const searchInput = h.container.byTestId("render-queue-search-input");
    await changeEl(searchInput, "abc\u0000");
    expect(searchInput?.getAttribute("aria-invalid")).toBe("true");
    assertNoDanglingDescribedBy(h.container);

    // StyleConsistencyPanel: 評価数値欄の生文字列下書き・blur 無言復帰禁止（誤送信防止）
    await h.render(createElement(StyleConsistencyPanel, {}));
    await clickEl(h.container.byTestId("style-consistency-tab-evaluation"));
    const evalCountBefore = getStyleConsistencyState().document.evaluationRecords.length;
    const basePrep = h.container.byTestId("style-eval-input-baselinePrepMinutes");
    expect(basePrep?.type).toBe("text");

    await changeEl(basePrep, "12.5");
    expect(basePrep?.value).toBe("12.5");
    expect(basePrep?.getAttribute("aria-invalid")).toBe("true");
    // blur が先に起きても不正値を維持し、直後の送信クリックで拒否される
    await blurEl(basePrep);
    expect(basePrep?.value).toBe("12.5");
    await clickEl(h.container.byTestId("style-eval-submit-btn"));
    expect(getStyleConsistencyState().document.evaluationRecords.length).toBe(evalCountBefore);
    expect(h.container.byTestId("style-consistency-banner")?.getAttribute("role")).toBe("alert");

    // 明示 Escape で直前有効値へ復帰
    await keyDownEl(basePrep, { key: "Escape" });
    expect(basePrep?.value).toBe("40");
    expect(basePrep?.getAttribute("aria-invalid")).toBeNull();

    // 全角数字は正規化されて正当整数として受理される
    await changeEl(basePrep, "５０");
    expect(basePrep?.getAttribute("aria-invalid")).toBeNull();
    await clickEl(h.container.byTestId("style-eval-submit-btn"));
    expect(getStyleConsistencyState().document.evaluationRecords.length).toBe(evalCountBefore + 1);
    await h.unmount();
  });

  it("シナリオ 4: JSON 厳密検証・BOM・1MiB・プロトタイプ汚染・キー制御文字・重複警告連結・0件保持・永続化失敗ロールバック・コピー/Blob防御", async () => {
    const h = mountHarness();
    const job = makeSampleJob({ id: "j1", outputPath: "ok.mp4" });
    const onChangeJobs = vi.fn();
    await h.render(
      createElement(RenderQueuePanel, {
        jobs: [job],
        projectId: "proj-a",
        baseFileName: "demo",
        durationMs: 12000,
        isRunning: false,
        onChangeJobs,
        onStartBatch: () => {},
        onCancelBatch: () => {},
      }),
    );

    await clickEl(h.container.byTestId("render-queue-exchange-toggle-btn"));
    await clickEl(h.container.byTestId("render-queue-exchange-tab-import"));
    const ta = h.container.byTestId("render-queue-import-textarea");

    // プロトタイプ汚染キー拒否
    await changeEl(ta, '{"__proto__":{"polluted":true}}');
    await clickEl(h.container.byTestId("render-queue-import-submit-btn"));
    expect(ta?.getAttribute("aria-invalid")).toBe("true");
    expect(ta?.value).toContain("__proto__");

    // オブジェクトキー制御文字拒否
    await changeEl(ta, '{"bad\\u0007key":1}');
    await clickEl(h.container.byTestId("render-queue-import-submit-btn"));
    expect(ta?.getAttribute("aria-invalid")).toBe("true");

    // 1 MiB 超過拒否
    await changeEl(ta, `"${"x".repeat(1_048_600)}"`);
    await clickEl(h.container.byTestId("render-queue-import-submit-btn"));
    expect(ta?.getAttribute("aria-invalid")).toBe("true");

    // 0 件取込 + 重複警告全件連結 + 下書き保持
    const zeroDupJson = JSON.stringify({
      schema: RENDER_QUEUE_TEMPLATE_SCHEMA,
      exportedAtIso: "2026-12-24T00:00:00.000Z",
      jobs: [
        { outputPath: "ok.mp4", label: "a", presetId: "youtube_1080p", format: "mp4_h264" },
        { outputPath: "ok.mp4", label: "b", presetId: "youtube_1080p", format: "mp4_h264" },
      ],
    });
    await changeEl(ta, `\uFEFF${zeroDupJson}`);
    await clickEl(h.container.byTestId("render-queue-import-submit-btn"));
    expect(ta?.getAttribute("aria-invalid")).toBe("true");
    expect(ta?.value).toContain("ok.mp4");
    const noticeMsg = h.container.byTestId("render-queue-naming-notice")?.textContent ?? "";
    expect(noticeMsg).toContain("重複出力名");
    expect(noticeMsg).toContain("0 件");

    // 運用方針パック: 永続化失敗時はロールバックし下書き保持
    await clickEl(h.container.byTestId("rq-drawer-policies-btn"));
    h.storage.failSetItem = true;
    const pName = h.container.byTestId("rq-policy-name-input");
    await changeEl(pName, "保存失敗テスト");
    await clickEl(h.container.byTestId("rq-policy-save-btn"));
    expect(pName?.value).toBe("保存失敗テスト");
    expect(h.container.byTestId("rq-policy-notice")?.getAttribute("role")).toBe("alert");
    expect(h.container.byTestId("rq-policy-item-保存失敗テスト")).toBeNull();
    h.storage.failSetItem = false;

    // ダウンロード例外時: link.remove() + 即 revokeObjectURL
    const revokeSpy = vi.fn();
    setGlobal("URL", {
      createObjectURL: () => "blob:test-err",
      revokeObjectURL: revokeSpy,
    });
    const origCreateEl = h.doc.createElement.bind(h.doc);
    vi.spyOn(h.doc, "createElement").mockImplementation((tag: string) => {
      const el = origCreateEl(tag);
      if (tag === "a") {
        el.click = () => {
          throw new Error("download blocked");
        };
      }
      return el;
    });
    await clickEl(h.container.byTestId("render-queue-exchange-tab-export"));
    await clickEl(h.container.byTestId("render-queue-exchange-download-btn"));
    expect(revokeSpy).toHaveBeenCalledWith("blob:test-err");
    expect(h.doc.body.findAll((el) => el.tagName === "A")).toHaveLength(0);
    expect(h.container.byTestId("render-queue-naming-notice")?.getAttribute("role")).toBe("alert");

    // クリップボード非対応時: 失敗アラート
    setGlobal("navigator", {});
    await clickEl(h.container.byTestId("render-queue-exchange-copy-btn"));
    expect(h.container.byTestId("render-queue-naming-notice")?.getAttribute("role")).toBe("alert");

    // StyleConsistencyPanel: 外部送信の onCopyText 例外時は送信記録を維持しつつ警告表示
    const copyThrow = vi.fn(() => {
      throw new Error("clipboard denied");
    });
    await h.render(createElement(StyleConsistencyPanel, { onCopyText: copyThrow }));
    await clickEl(h.container.byTestId("style-consistency-tab-inspect_consent"));
    const logBefore = getStyleConsistencyState().document.externalHandoffLog.length;
    await clickEl(h.container.byTestId("style-consent-checkbox"));
    // checkbox uses onChange
    const cb = h.container.byTestId("style-consent-checkbox");
    await act(async () => {
      if (cb) {
        cb.checked = true;
        const props = getReactProps(cb);
        (props.onChange as (e: Record<string, unknown>) => void)({
          target: cb,
          currentTarget: cb,
        });
      }
    });
    await clickEl(h.container.byTestId("style-execute-handoff-btn"));
    expect(copyThrow).toHaveBeenCalledTimes(1);
    expect(getStyleConsistencyState().document.externalHandoffLog.length).toBe(logBefore + 1);
    expect(h.container.byTestId("style-consistency-banner")?.textContent).toContain("コピーに失敗");

    // JSON 取込の永続化失敗時はロールバックされ Undo 汚染なし
    await clickEl(h.container.byTestId("style-exchange-toggle-btn"));
    const validStyleJson = JSON.stringify({
      schema: STYLE_CONSISTENCY_PACK_SCHEMA,
      scenes: [
        {
          sceneTitle: "永続化失敗チェック場面",
          subjectName: "アオイ",
          category: "character_flashback",
          adoptionReason: "test",
          aspectChecks: {},
        },
      ],
      evaluationRecords: [],
    });
    const styleTa = h.container.byTestId("style-exchange-textarea");
    await changeEl(styleTa, validStyleJson);
    h.storage.failSetItem = true;
    const scenesBefore = getStyleConsistencyState().document.scenes.length;
    await clickEl(h.container.byTestId("style-import-json-btn"));
    expect(getStyleConsistencyState().document.scenes.length).toBe(scenesBefore);
    expect(styleTa?.getAttribute("aria-invalid")).toBe("true");
    h.storage.failSetItem = false;

    await h.unmount();
    // Unused storage key constants referenced to assert exact keys
    expect(DEFAULT_QUEUE_POLICY_STORAGE_KEY.length).toBeGreaterThan(0);
    expect(STYLE_CONSISTENCY_STORAGE_KEY.length).toBeGreaterThan(0);
    expect(QUEUE_POLICY_PACK_SCHEMA.length).toBeGreaterThan(0);
    expect(QUEUE_POLICY_PACK_VERSION).toBe(1);
  });

  it("シナリオ 5: マイクロタスクロック・例外ロールバック・StrictMode Undo/Redo・重複keyゼロ・切替リセット", async () => {
    const h = mountHarness({ strict: true });
    let jobsState = [
      makeSampleJob({ id: "dup", label: "A" }),
      makeSampleJob({ id: "dup", label: "B" }),
    ];
    let shouldThrow = false;
    const onChangeJobs = vi.fn((next: RenderQueueJob[]) => {
      if (shouldThrow) throw new Error("save failed");
      jobsState = next;
    });

    await h.render(
      createElement(RenderQueuePanel, {
        jobs: jobsState,
        projectId: "proj-1",
        baseFileName: "demo",
        durationMs: 12000,
        isRunning: false,
        onChangeJobs,
        onStartBatch: () => {},
        onCancelBatch: () => {},
      }),
    );

    // 重複 ID でも console.error に React duplicate key 警告が出ない
    const keyWarnings = consoleErrSpy.mock.calls.filter((args: unknown[]) =>
      String(args[0] ?? "").includes("same key"),
    );
    expect(keyWarnings).toHaveLength(0);

    // 同一ティック連打はマイクロタスクロックで 1 回のみ実行される
    const addBtn = h.container.findAll(
      (el) => el.getAttribute("data-deliver-preset") === "youtube_1080p",
    )[0];
    await act(async () => {
      const p = getReactProps(addBtn);
      const click = p.onClick as () => void;
      click();
      click();
    });
    expect(onChangeJobs).toHaveBeenCalledTimes(1);

    // 例外発生時はロールバック＆role="alert"、恒久ロックしない
    shouldThrow = true;
    await clickEl(addBtn);
    expect(h.container.byTestId("render-queue-naming-notice")?.getAttribute("role")).toBe("alert");
    shouldThrow = false;
    await h.render(
      createElement(RenderQueuePanel, {
        jobs: jobsState,
        projectId: "proj-1",
        baseFileName: "demo",
        durationMs: 12000,
        isRunning: false,
        onChangeJobs,
        onStartBatch: () => {},
        onCancelBatch: () => {},
      }),
    );

    // projectId 切替で方針ドロワー・下書きが完全リセット
    await clickEl(h.container.byTestId("rq-drawer-policies-btn"));
    await changeEl(h.container.byTestId("rq-policy-name-input"), "旧プロジェクト方針");
    await h.render(
      createElement(RenderQueuePanel, {
        jobs: jobsState,
        projectId: "proj-2",
        baseFileName: "demo2",
        durationMs: 12000,
        isRunning: false,
        onChangeJobs,
        onStartBatch: () => {},
        onCancelBatch: () => {},
      }),
    );
    expect(h.container.byTestId("rq-policies-drawer")).toBeNull();
    await clickEl(h.container.byTestId("rq-drawer-policies-btn"));
    expect(h.container.byTestId("rq-policy-name-input")?.value).toBe("");

    // StyleConsistencyPanel: <StrictMode> で拒否操作の履歴非汚染 + Undo/Redo 完全復元
    await h.render(createElement(StyleConsistencyPanel, {}));
    await clickEl(h.container.byTestId("style-consistency-tab-evaluation"));
    await changeEl(h.container.byTestId("style-eval-input-license"), "unlicensed");
    await clickEl(h.container.byTestId("style-eval-submit-btn"));
    // 未許可拒否なので Undo ボタンは無効のまま（履歴非汚染）
    expect(h.container.byTestId("style-undo-btn")?.disabled).toBe(true);

    // 正当採用 → Undo → Redo が StrictMode でも動作する（送信先も完全復元）
    await clickEl(h.container.byTestId("style-consistency-tab-inspect_consent"));
    await clickEl(h.container.byTestId("style-dest-external_image_ai"));
    await clickEl(h.container.byTestId("style-adopt-scene-btn"));
    expect(h.container.byTestId("style-undo-btn")?.disabled).toBe(false);
    expect(h.container.byTestId("style-active-scene-adoption-status")?.textContent).toContain(
      "採用済み",
    );
    await clickEl(h.container.byTestId("style-undo-btn"));
    expect(h.container.byTestId("style-active-scene-adoption-status")?.textContent).toContain(
      "未採用",
    );
    expect(h.container.byTestId("style-redo-btn")?.disabled).toBe(false);
    await clickEl(h.container.byTestId("style-redo-btn"));
    expect(h.container.byTestId("style-active-scene-adoption-status")?.textContent).toContain(
      "採用済み",
    );
    expect(h.container.byTestId("style-dest-external_image_ai")?.getAttribute("aria-pressed")).toBe(
      "true",
    );

    // 複数インスタンス同時マウントでも useId() が重複しない
    await h.render(
      createElement(
        "div",
        null,
        createElement(StyleConsistencyPanel, { key: "p1" }),
        createElement(StyleConsistencyPanel, { key: "p2" }),
      ),
    );
    const idSet = new Set<string>();
    const dupIds: string[] = [];
    for (const el of h.container.findAll((node) => node.hasAttribute("id"))) {
      const id = el.getAttribute("id") ?? "";
      if (idSet.has(id)) dupIds.push(id);
      idSet.add(id);
    }
    expect(dupIds).toHaveLength(0);

    await h.unmount();
  });

  it("シナリオ 6: 監査指摘回帰（capture Escape・不可視フィードバック非消費・下書きクリア・一括命名例外・読込世代・JSON上限・評価テキストEscape復帰）", async () => {
    const h = mountHarness();
    let jobsState = [makeSampleJob({ id: "j1", outputPath: "initial.mp4" })];
    let throwOnChange = false;
    const onChangeJobs = vi.fn((next: RenderQueueJob[]) => {
      if (throwOnChange) throw new Error("disk full");
      jobsState = next;
    });

    await h.render(
      createElement(RenderQueuePanel, {
        jobs: jobsState,
        projectId: "proj-q",
        baseFileName: "demo",
        durationMs: 12000,
        isRunning: false,
        onChangeJobs,
        onStartBatch: () => {},
        onCancelBatch: () => {},
      }),
    );

    // 1) window capture 経路相当（invokeTopModalEscapeHandler + activeElement）で入力下書き復帰のみ先に走る
    await clickEl(h.container.byTestId("rq-drawer-policies-btn"));
    const pName = h.container.byTestId("rq-policy-name-input");
    await changeEl(pName, "未確定方針");
    pName?.focus();
    // repeat=true の Escape は抑止される
    (h.win as unknown as { event?: { repeat?: boolean } }).event = { repeat: true };
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(pName?.value).toBe("未確定方針");
    expect(h.container.byTestId("rq-policies-drawer")).not.toBeNull();
    // 通常 Escape 1回目: 下書き復帰のみ（ドロワー維持）
    (h.win as unknown as { event?: { repeat?: boolean } }).event = { repeat: false };
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(pName?.value).toBe("");
    expect(h.container.byTestId("rq-policies-drawer")).not.toBeNull();
    // 通常 Escape 2回目: ドロワー閉鎖
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(h.container.byTestId("rq-policies-drawer")).toBeNull();
    (h.win as unknown as { event?: { repeat?: boolean } }).event = undefined;

    // 2) 有効な jobPath コミット後に Undo / 一括命名が下書きで覆われないこと
    await changeEl(h.container.byTestId("render-queue-path-input-j1"), "renamed.mp4");
    await h.render(
      createElement(RenderQueuePanel, {
        jobs: jobsState,
        projectId: "proj-q",
        baseFileName: "demo",
        durationMs: 12000,
        isRunning: false,
        onChangeJobs,
        onStartBatch: () => {},
        onCancelBatch: () => {},
      }),
    );
    expect(h.container.byTestId("render-queue-path-input-j1")?.value).toBe("renamed.mp4");
    await clickEl(h.container.byTestId("render-queue-undo-btn"));
    await h.render(
      createElement(RenderQueuePanel, {
        jobs: jobsState,
        projectId: "proj-q",
        baseFileName: "demo",
        durationMs: 12000,
        isRunning: false,
        onChangeJobs,
        onStartBatch: () => {},
        onCancelBatch: () => {},
      }),
    );
    expect(h.container.byTestId("render-queue-path-input-j1")?.value).toBe("initial.mp4");

    // 3) 一括命名ルール: 制御文字入り時のトークン追記でもエラー維持、onChangeJobs例外で偽成功上書きなし
    const namingInput = h.container.byTestId("render-queue-naming-input");
    await changeEl(namingInput, "bad\u0007");
    await clickEl(h.container.byTestId("render-queue-token-project"));
    expect(namingInput?.getAttribute("aria-invalid")).toBe("true");
    await changeEl(namingInput, "{project}_{seq}");
    throwOnChange = true;
    await clickEl(h.container.byTestId("render-queue-apply-naming-btn"));
    expect(h.container.byTestId("render-queue-naming-notice")?.getAttribute("role")).toBe("alert");
    expect(h.container.byTestId("render-queue-naming-notice")?.textContent).not.toContain(
      "更新しました",
    );
    throwOnChange = false;

    // 4) ファイル読込世代トークン: 遅延解決中に非 .json 拒否が挟まると旧結果を破棄
    await clickEl(h.container.byTestId("render-queue-exchange-toggle-btn"));
    await clickEl(h.container.byTestId("render-queue-exchange-tab-import"));
    const fileInput = h.container.findAll((el) => el.tagName === "INPUT" && el.type === "file")[0];
    let resolveSlowFile!: (txt: string) => void;
    const slowFile = {
      name: "slow.json",
      type: "application/json",
      size: 20,
      text: () =>
        new Promise<string>((resolveFn) => {
          resolveSlowFile = resolveFn;
        }),
    };
    const badFile = { name: "bad.txt", type: "text/plain", size: 10, text: async () => "x" };
    await act(async () => {
      fileInput.files = [slowFile];
      (getReactProps(fileInput).onChange as (e: Record<string, unknown>) => void)({
        currentTarget: fileInput,
      });
    });
    await act(async () => {
      fileInput.files = [badFile];
      (getReactProps(fileInput).onChange as (e: Record<string, unknown>) => void)({
        currentTarget: fileInput,
      });
    });
    await act(async () => {
      resolveSlowFile('{"schema":"x"}');
      await Promise.resolve();
    });
    expect(h.container.byTestId("render-queue-import-textarea")?.value).toBe("");
    expect(h.container.byTestId("render-queue-import-textarea")?.getAttribute("aria-invalid")).toBe(
      "true",
    );

    // 5) JSON 深さ65超・ノード10,000超・非有限数値(1e309)拒否
    const ta = h.container.byTestId("render-queue-import-textarea");
    await changeEl(ta, `${"[".repeat(66)}0${"]".repeat(66)}`);
    await clickEl(h.container.byTestId("render-queue-import-submit-btn"));
    expect(h.container.byTestId("render-queue-naming-notice")?.textContent).toContain("入れ子");
    await changeEl(ta, JSON.stringify(Array.from({ length: 10_005 }, () => 1)));
    await clickEl(h.container.byTestId("render-queue-import-submit-btn"));
    expect(h.container.byTestId("render-queue-naming-notice")?.textContent).toContain("要素数");
    await changeEl(ta, '{"n":1e309}');
    await clickEl(h.container.byTestId("render-queue-import-submit-btn"));
    expect(h.container.byTestId("render-queue-naming-notice")?.textContent).toContain("非有限");

    // 6) 同一ティックで別 targetId（preset 追加 2 種）は非干渉で両方通る
    const addYt = h.container.findAll(
      (el) => el.getAttribute("data-deliver-preset") === "youtube_1080p",
    )[0];
    const addThumb = h.container.findAll(
      (el) => el.getAttribute("data-deliver-preset") === "thumbnail_png",
    )[0];
    const callsBefore = onChangeJobs.mock.calls.length;
    await act(async () => {
      (getReactProps(addYt).onClick as () => void)();
      (getReactProps(addThumb).onClick as () => void)();
    });
    expect(onChangeJobs.mock.calls.length).toBe(callsBefore + 2);

    // 7) StyleConsistencyPanel: 不可視 exchangeFeedback が Escape を消費しない + タブ切替リセット + 評価テキストEscape復帰
    await h.render(createElement(StyleConsistencyPanel, {}));
    await clickEl(h.container.byTestId("style-consistency-tab-inspect_consent"));
    await clickEl(h.container.byTestId("style-adopt-scene-btn"));
    await clickEl(h.container.byTestId("style-undo-btn"));
    // バナー 1 回 Escape で閉じ、その後に不可視フィードバックが Escape ハンドラを残さない
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(h.container.byTestId("style-consistency-banner")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // 評価フォーム 3 テキスト欄の Escape 復帰 + 拒否操作で redoStack が消えないこと
    await clickEl(h.container.byTestId("style-consistency-tab-evaluation"));
    expect(h.container.byTestId("style-redo-btn")?.disabled).toBe(false);
    await changeEl(h.container.byTestId("style-eval-input-license"), "unlicensed");
    await clickEl(h.container.byTestId("style-eval-submit-btn"));
    expect(h.container.byTestId("style-redo-btn")?.disabled).toBe(false);

    const evalTitle = h.container.byAriaLabel("場面名");
    const origTitle = evalTitle?.value ?? "";
    await changeEl(evalTitle, "不正\u0007タイトル");
    expect(evalTitle?.getAttribute("aria-invalid")).toBe("true");
    await keyDownEl(evalTitle, { key: "Escape" });
    expect(evalTitle?.value).toBe(origTitle);
    expect(evalTitle?.getAttribute("aria-invalid")).toBeNull();

    // 不正 aspectNote 下書きがタブ切替でリセットされること
    await clickEl(h.container.byTestId("style-consistency-tab-inspect_consent"));
    const noteInput = h.container.byTestId("style-aspect-note-face_form");
    await changeEl(noteInput, "bad\u0007memo");
    expect(noteInput?.getAttribute("aria-invalid")).toBe("true");
    await clickEl(h.container.byTestId("style-consistency-tab-compare_brief"));
    await clickEl(h.container.byTestId("style-consistency-tab-inspect_consent"));
    expect(
      h.container.byTestId("style-aspect-note-face_form")?.getAttribute("aria-invalid"),
    ).toBeNull();

    // 空 sceneTitle の評価記録が重複していても空文字重複警告が出ないこと
    await clickEl(h.container.byTestId("style-exchange-toggle-btn"));
    const emptyEvalJson = JSON.stringify({
      schema: STYLE_CONSISTENCY_PACK_SCHEMA,
      scenes: [],
      evaluationRecords: [
        { category: "character_flashback", sceneTitle: "" },
        { category: "character_flashback", sceneTitle: "" },
      ],
    });
    await changeEl(h.container.byTestId("style-exchange-textarea"), emptyEvalJson);
    await clickEl(h.container.byTestId("style-import-json-btn"));
    expect(h.container.byTestId("style-exchange-feedback")?.textContent).not.toContain(
      "重複評価記録「」",
    );

    // 場面切替時に文書単位の exchangeText は保持され、場面固有の adoptionReasonInput はリセット
    await changeEl(h.container.byTestId("style-adoption-reason-input"), "場面固有メモ");
    await clickEl(h.container.byTestId("style-scene-btn-character_flashback"));
    expect(h.container.byTestId("style-adoption-reason-input")?.value).toBe("");
    expect(h.container.byTestId("style-exchange-textarea")?.value).toBe(emptyEvalJson);

    await h.unmount();
  });
});
