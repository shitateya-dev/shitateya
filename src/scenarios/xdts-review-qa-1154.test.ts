import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invokeTopModalEscapeHandler } from "../app/useStudioShortcuts";
import {
  CutReviewComparePanel,
  type CutReviewComparePanelProps,
} from "../features/storyboard/CutReviewComparePanel";
import {
  type CutReviewAnnotation,
  createDefaultSharedReferenceMaster,
} from "../features/storyboard/cutReviewEngine";
import {
  createDefaultStoryboardCuts,
  type StoryboardCut,
} from "../features/storyboard/storyboardEngine";
import { XdtsTimesheetStudioModal } from "../features/timesheet/XdtsTimesheetStudioModal";
import { buildSampleXdtsText } from "../features/timesheet/xdtsSample";
import {
  XDTS_EXPORT_FORMAT,
  XDTS_EXPORT_VERSION,
  XDTS_SAVED_PACKS_STORAGE_KEY,
} from "../features/timesheet/xdtsTimesheetExport";

const REPO_ROOT = process.cwd();
const XDTS_MODAL_SRC = resolve(REPO_ROOT, "src/features/timesheet/XdtsTimesheetStudioModal.tsx");
const REVIEW_PANEL_SRC = resolve(REPO_ROOT, "src/features/storyboard/CutReviewComparePanel.tsx");
const FIVE_MB = 5 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Minimal React 19 createRoot + act DOM harness (zero external dependencies)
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
  get parentElement(): TestElement | null {
    return this.parentNode instanceof TestElement ? this.parentNode : null;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(new TestTextNode(v, this.ownerDocument));
  }
  appendChild<T extends TestNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends TestNode>(child: T, ref: TestNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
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
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  contains(other: unknown): boolean {
    if (other === this) return true;
    return this.childNodes.some((c) => c.contains(other));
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
  dispatchListeners(type: string, ev: TestEvent, capture: boolean) {
    const list = [...(this.listeners.get(type) ?? [])];
    for (const entry of list) {
      if (entry.capture !== capture) continue;
      if (ev.immediateStopped) break;
      entry.fn(ev);
    }
  }
  dispatchEvent(ev: TestEvent): boolean {
    ev.target = ev.target ?? this;
    const path: TestNode[] = [];
    let cur: TestNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    const win = this.ownerDocument?.defaultView;
    // Capture phase: window -> root -> target
    if (win) {
      ev.currentTarget = win;
      win.dispatchListeners(ev.type, ev, true);
    }
    for (let i = path.length - 1; i >= 0; i -= 1) {
      if (ev.propagationStopped) break;
      ev.currentTarget = path[i];
      path[i].dispatchListeners(ev.type, ev, true);
    }
    // Bubble phase: target -> root -> window
    for (let i = 0; i < path.length; i += 1) {
      if (ev.propagationStopped) break;
      ev.currentTarget = path[i];
      path[i].dispatchListeners(ev.type, ev, false);
      if (i > 0 && !ev.bubbles) break;
    }
    if (win && ev.bubbles && !ev.propagationStopped) {
      ev.currentTarget = win;
      win.dispatchListeners(ev.type, ev, false);
    }
    return !ev.defaultPrevented;
  }
}

class TestTextNode extends TestNode {
  private _text: string;
  constructor(text: string, doc: TestDocument | null) {
    super(3, "#text", doc);
    this._text = text;
  }
  get textContent(): string {
    return this._text;
  }
  set textContent(v: string) {
    this._text = v;
  }
  get nodeValue(): string {
    return this._text;
  }
  set nodeValue(v: string) {
    this._text = v;
  }
}

class TestCommentNode extends TestNode {
  constructor(doc: TestDocument | null) {
    super(8, "#comment", doc);
  }
}

class TestStyle {
  private map = new Map<string, string>();
  setProperty(k: string, v: string) {
    this.map.set(k, v);
  }
  removeProperty(k: string) {
    this.map.delete(k);
  }
  get cssText() {
    return Array.from(this.map.entries())
      .map(([k, v]) => `${k}: ${v}`)
      .join("; ");
  }
}

class TestEvent {
  type: string;
  bubbles: boolean;
  cancelable: boolean;
  target: unknown = null;
  currentTarget: unknown = null;
  defaultPrevented = false;
  propagationStopped = false;
  immediateStopped = false;
  key?: string;
  code?: string;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  button?: number;
  pointerId?: number;
  clientX?: number;
  clientY?: number;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  open?: boolean;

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
    this.immediateStopped = true;
  }
}

class TestElement extends TestNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style = new TestStyle();
  private _value = "";
  private _checked = false;
  disabled = false;
  open = false;
  files: File[] | null = null;
  download = "";
  href = "";
  clickedCount = 0;

  constructor(tag: string, doc: TestDocument | null, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }
  get options(): TestElement[] {
    return this.querySelectorAll((el) => el.tagName === "OPTION");
  }
  get selectedOptions(): TestElement[] {
    return this.options.filter((opt) => opt.selected);
  }
  selected = false;
  defaultSelected = false;
  get value(): string {
    return this._value;
  }
  set value(v: string) {
    this._value = String(v);
  }
  get checked(): boolean {
    return this._checked;
  }
  set checked(v: boolean) {
    this._checked = Boolean(v);
  }
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(v: string) {
    this.attributes.set("class", v);
  }
  get type(): string {
    return this.attributes.get("type") ?? (this.tagName === "INPUT" ? "text" : "");
  }
  set type(v: string) {
    this.attributes.set("type", v);
  }
  setAttribute(k: string, v: string) {
    this.attributes.set(k, String(v));
    if (k === "value") this._value = String(v);
    if (k === "disabled") this.disabled = true;
    if (k === "open") this.open = true;
  }
  setAttributeNS(_ns: string | null, k: string, v: string) {
    this.setAttribute(k, v);
  }
  removeAttribute(k: string) {
    this.attributes.delete(k);
    if (k === "disabled") this.disabled = false;
    if (k === "open") this.open = false;
  }
  getAttribute(k: string): string | null {
    return this.attributes.has(k) ? (this.attributes.get(k) ?? null) : null;
  }
  getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
  }
  hasAttribute(k: string): boolean {
    return this.attributes.has(k);
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
  click() {
    this.clickedCount += 1;
    this.dispatchEvent(new TestEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 400, bottom: 225, width: 400, height: 225 };
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  hasPointerCapture() {
    return false;
  }
  querySelectorAll(predicate?: (el: TestElement) => boolean): TestElement[] {
    const out: TestElement[] = [];
    const walk = (node: TestNode) => {
      for (const child of node.childNodes) {
        if (child instanceof TestElement) {
          if (!predicate || predicate(child)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  queryByTestId(id: string): TestElement | null {
    return this.querySelectorAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
  queryAllByTestId(id: string): TestElement[] {
    return this.querySelectorAll((el) => el.getAttribute("data-testid") === id);
  }
}

class TestWindow {
  private listeners = new Map<string, ListenerEntry[]>();
  timeouts = new Map<number, () => void>();
  private nextTimer = 1;
  document!: TestDocument;
  HTMLIFrameElement = class {};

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
  dispatchListeners(type: string, ev: TestEvent, capture: boolean) {
    const list = [...(this.listeners.get(type) ?? [])];
    for (const entry of list) {
      if (entry.capture !== capture) continue;
      if (ev.immediateStopped) break;
      entry.fn(ev);
    }
  }
  dispatchEvent(ev: TestEvent) {
    this.dispatchListeners(ev.type, ev, true);
    if (!ev.propagationStopped) this.dispatchListeners(ev.type, ev, false);
    return !ev.defaultPrevented;
  }
  setTimeout(fn: () => void, _ms?: number): number {
    const id = this.nextTimer++;
    this.timeouts.set(id, fn);
    return id;
  }
  clearTimeout(id: number) {
    this.timeouts.delete(id);
  }
  flushTimeouts() {
    const entries = Array.from(this.timeouts.entries());
    this.timeouts.clear();
    for (const [, fn] of entries) fn();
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
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
  }
  createElement(tag: string) {
    return new TestElement(tag, this);
  }
  createElementNS(ns: string, tag: string) {
    return new TestElement(tag, this, ns);
  }
  createTextNode(text: string) {
    return new TestTextNode(text, this);
  }
  createComment(_text: string) {
    return new TestCommentNode(this);
  }
  getElementById(id: string): TestElement | null {
    return this.body.querySelectorAll((el) => el.getAttribute("id") === id)[0] ?? null;
  }
  queryByTestId(id: string): TestElement | null {
    return this.body.queryByTestId(id);
  }
  queryAllByTestId(id: string): TestElement[] {
    return this.body.queryAllByTestId(id);
  }
}

class TestStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
}

function getReactProps(el: TestElement): Record<string, ((ev: unknown) => void) | undefined> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return (el as unknown as Record<string, Record<string, ((ev: unknown) => void) | undefined>>)[
    key
  ];
}

function setReactInputValue(el: TestElement, value: string) {
  el.value = value;
  const props = getReactProps(el);
  if (props.onChange) {
    props.onChange({
      type: "change",
      target: el,
      currentTarget: el,
      preventDefault() {},
      stopPropagation() {},
    });
    return;
  }
  el.dispatchEvent(new TestEvent("input", { bubbles: true }));
}

function dispatchClick(el: TestElement) {
  el.click();
}

function dispatchKeyDown(el: TestElement, init: Record<string, unknown>) {
  const ev = new TestEvent("keydown", { bubbles: true, cancelable: true, ...init });
  ev.target = el;
  ev.currentTarget = el;
  const props = getReactProps(el);
  if (props.onKeyDown) {
    props.onKeyDown(ev);
    if (ev.propagationStopped) return ev;
  }
  const win = el.ownerDocument?.defaultView;
  if (win) {
    win.dispatchEvent(ev);
  }
  return ev;
}

function dispatchPointer(el: TestElement, type: string, init: Record<string, unknown> = {}) {
  const ev = new TestEvent(type, { bubbles: true, cancelable: true, ...init });
  ev.target = el;
  ev.currentTarget = el;
  el.dispatchEvent(ev);
  return ev;
}

function dispatchFileChange(el: TestElement, file: File) {
  el.files = [file];
  const props = getReactProps(el);
  if (props.onChange) {
    props.onChange({
      type: "change",
      target: el,
      currentTarget: el,
      preventDefault() {},
      stopPropagation() {},
    });
    return;
  }
  el.dispatchEvent(new TestEvent("change", { bubbles: true }));
}

function makeDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  onload: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onabort: ((ev: unknown) => void) | null = null;
  mode: "text" | "dataUrl" = "text";
  lastFile: File | null = null;

  constructor() {
    MockFileReader.instances.push(this);
  }
  readAsText(file: File) {
    this.mode = "text";
    this.lastFile = file;
  }
  readAsDataURL(file: File) {
    this.mode = "dataUrl";
    this.lastFile = file;
  }
  triggerLoad(result: string | ArrayBuffer | null) {
    this.result = result;
    this.onload?.({});
  }
  triggerError() {
    this.onerror?.({});
  }
  triggerAbort() {
    this.onabort?.({});
  }
}

let win!: TestWindow;
let doc!: TestDocument;
let container!: TestElement;
let root: Root | null = null;
let storage!: TestStorage;
let consoleErrors: string[] = [];
let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

const HTMLInputElement = class {};
const HTMLTextAreaElement = class {};

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  win = new TestWindow();
  doc = new TestDocument(win);
  win.document = doc;
  container = doc.createElement("div");
  doc.body.appendChild(container);
  storage = new TestStorage();
  MockFileReader.instances = [];

  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("HTMLElement", TestElement);
  vi.stubGlobal("Node", TestNode);
  vi.stubGlobal("Event", TestEvent);
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("FileReader", MockFileReader);
  vi.stubGlobal("HTMLInputElement", HTMLInputElement);
  vi.stubGlobal("HTMLTextAreaElement", HTMLTextAreaElement);
  vi.stubGlobal("HTMLIFrameElement", class {});
  vi.stubGlobal("SVGElement", TestElement);
  vi.stubGlobal("navigator", {
    clipboard: {
      writeText: vi.fn().mockResolvedValue(undefined),
    },
  });

  consoleErrors = [];
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    consoleErrors.push(args.map((a) => String(a)).join(" "));
  });

  root = createRoot(container as unknown as Element);
});

afterEach(() => {
  if (root) {
    const activeRoot = root;
    root = null;
    act(() => {
      activeRoot.unmount();
    });
  }
  consoleErrorSpy.mockRestore();
  vi.unstubAllGlobals();

  const actWarnings = consoleErrors.filter((m) => /act\(/i.test(m));
  const dupKeyWarnings = consoleErrors.filter((m) => /same key|duplicate key/i.test(m));
  expect(actWarnings, `React act() 警告: ${actWarnings.join("\n")}`).toEqual([]);
  expect(dupKeyWarnings, `重複 React key 警告: ${dupKeyWarnings.join("\n")}`).toEqual([]);
  expect(consoleErrors, `予期しない console.error: ${consoleErrors.join("\n")}`).toEqual([]);
});

function renderNode(node: ReturnType<typeof createElement>) {
  act(() => {
    root?.render(node);
  });
}

function makeFakeFile(name: string, size: number, type = "text/plain"): File {
  return { name, size, type } as unknown as File;
}

function makeReviewProps(
  overrides: Partial<CutReviewComparePanelProps> = {},
): CutReviewComparePanelProps {
  const cuts = createDefaultStoryboardCuts();
  const c0 = cuts[0];
  const c1 = cuts[1] ?? cuts[0];
  const annotations: CutReviewAnnotation[] = [
    {
      annotationId: "ann_qa_1",
      cutId: c0.cutId,
      localFrameIndex: 10,
      targetVersionId: c0.activeVersionId,
      locationPin: { x: 0.4, y: 0.4 },
      markup: { kind: "arrow", fromX: 0.3, fromY: 0.3, toX: 0.6, toY: 0.5 },
      assignee: "作画・佐藤",
      status: "open",
      instruction: "目線を調整してください",
      replies: [
        {
          replyId: "rep_dup",
          author: "演出",
          body: "返信 1",
          createdAt: "2026-12-23T00:00:00.000Z",
        },
        {
          replyId: "rep_dup",
          author: "作画",
          body: "返信 2",
          createdAt: "2026-12-23T00:01:00.000Z",
        },
      ],
      createdAt: "2026-12-23T00:00:00.000Z",
      updatedAt: "2026-12-23T00:01:00.000Z",
    },
    {
      annotationId: "ann_qa_2",
      cutId: c1.cutId,
      localFrameIndex: 5,
      targetVersionId: c1.activeVersionId,
      locationPin: { x: 0.5, y: 0.5 },
      assignee: "仕上・高橋",
      status: "open",
      instruction: "ハイライトを確認",
      replies: [],
      createdAt: "2026-12-23T00:00:00.000Z",
      updatedAt: "2026-12-23T00:00:00.000Z",
    },
  ];
  return {
    cuts,
    selectedCutId: c0.cutId,
    playheadMs: 0,
    fps: 30,
    annotations,
    sharedReferenceMaster: createDefaultSharedReferenceMaster(),
    onSelectCut: vi.fn(),
    onSetPlayheadMs: vi.fn(),
    onRegisterCutVersion: vi.fn(() => null),
    onAdoptCutVersion: vi.fn(),
    onRollbackCutVersion: vi.fn(),
    onSetCutVersionStatus: vi.fn(),
    onAddAnnotation: vi.fn(() => null),
    onEditAnnotationInstruction: vi.fn(() => true),
    onAddAnnotationReply: vi.fn(() => null),
    onSetAnnotationStatus: vi.fn(),
    onRemoveAnnotation: vi.fn(),
    onJumpToAnnotation: vi.fn(() => null),
    ...overrides,
  };
}

describe("Issue #1154: タイムシート編集画面・カット版比較レビュー画面 全面 UX・安全性 QA", () => {
  it("シナリオ 1: ポータル最前面 z-[90]、固定色/maxLength 排除、画像破損フォールバックの片側分離と同一 versionId URL 変更時リセット", () => {
    const xdtsSrc = readFileSync(XDTS_MODAL_SRC, "utf-8");
    const reviewSrc = readFileSync(REVIEW_PANEL_SRC, "utf-8");
    expect(xdtsSrc).not.toContain("bg-black");
    expect(xdtsSrc).not.toContain("maxLength");
    expect(xdtsSrc).not.toMatch(/(?<![a-z]:)hover:brightness-\d+/);
    expect(xdtsSrc).not.toMatch(/text-\[\d+\.\d+px\]/);
    expect(xdtsSrc).not.toMatch(/text-\[[0-9]px\]/);
    expect(reviewSrc).not.toContain("bg-black");
    expect(reviewSrc).not.toContain("text-white");
    expect(reviewSrc).not.toContain("maxLength");
    expect(reviewSrc).not.toMatch(/text-\[\d+\.\d+px\]/);
    expect(reviewSrc).not.toMatch(/text-\[[0-9]px\]/);
    expect(reviewSrc).not.toMatch(/window\.addEventListener\(\s*["']keydown["']/);

    // タイムシートモーダルが document.body 直下へポータル描画され z-[90] を持つこと
    renderNode(
      createElement(XdtsTimesheetStudioModal, {
        open: true,
        onClose: () => {},
        storage,
        initialText: buildSampleXdtsText(),
      }),
    );
    const backdrop = doc.queryByTestId("xdts-modal-backdrop");
    expect(backdrop).not.toBeNull();
    expect(backdrop?.parentNode).toBe(doc.body);
    expect(backdrop?.className).toContain("z-[90]");

    // カット版比較: 左のみ画像破損で右は正常表示のまま、同一 versionId の mediaUrl 変更で再試行されること
    const cuts: StoryboardCut[] = createDefaultStoryboardCuts();
    const c1 = cuts[1]; // C-002 has v1 and v2
    const props = makeReviewProps({ cuts, selectedCutId: c1.cutId });
    renderNode(createElement(CutReviewComparePanel, props));

    const leftPane = doc.queryByTestId("cut-review-compare-left");
    const rightPane = doc.queryByTestId("cut-review-compare-right");
    const leftImg = leftPane?.querySelectorAll((el) => el.tagName === "IMG")[0];
    const rightImg = rightPane?.querySelectorAll((el) => el.tagName === "IMG")[0];
    expect(leftImg).toBeDefined();
    expect(rightImg).toBeDefined();

    act(() => {
      leftImg?.dispatchEvent(new TestEvent("error", { bubbles: false }));
    });
    expect(doc.queryByTestId("review-image-fallback-left")).not.toBeNull();
    expect(doc.queryByTestId("review-image-fallback-right")).toBeNull();
    expect(rightPane?.querySelectorAll((el) => el.tagName === "IMG").length).toBe(1);

    // 同一 versionId のまま mediaUrl を差し替えるとフォールバックが解除され再描画される
    const updatedCuts = cuts.map((cut) =>
      cut.cutId !== c1.cutId
        ? cut
        : {
            ...cut,
            versions: cut.versions.map((v, i) =>
              i === 0 ? { ...v, mediaUrl: "data:image/svg+xml,<svg/>" } : v,
            ),
          },
    );
    renderNode(createElement(CutReviewComparePanel, { ...props, cuts: updatedCuts }));
    expect(doc.queryByTestId("review-image-fallback-left")).toBeNull();
    expect(leftPane?.querySelectorAll((el) => el.tagName === "IMG").length).toBe(1);

    // split（split-left / split-right）と flip の破損フォールバック分離と URL 変更時リセット
    act(() => {
      dispatchClick(doc.queryByTestId("compare-mode-split-btn") as TestElement);
    });
    const splitWrap = doc.queryByTestId("cut-review-compare-split");
    const splitImgs = splitWrap?.querySelectorAll((el) => el.tagName === "IMG") ?? [];
    expect(splitImgs.length).toBe(2);
    act(() => {
      splitImgs[1].dispatchEvent(new TestEvent("error", { bubbles: false }));
    });
    expect(doc.queryByTestId("review-image-fallback-split-left")).not.toBeNull();
    expect(doc.queryByTestId("review-image-fallback-split-right")).toBeNull();

    const updatedCuts2 = updatedCuts.map((cut) =>
      cut.cutId !== c1.cutId
        ? cut
        : {
            ...cut,
            versions: cut.versions.map((v, i) =>
              i === 0 ? { ...v, mediaUrl: "data:image/svg+xml,<svg data-v='2'/>" } : v,
            ),
          },
    );
    renderNode(createElement(CutReviewComparePanel, { ...props, cuts: updatedCuts2 }));
    expect(doc.queryByTestId("review-image-fallback-split-left")).toBeNull();

    // flip モード破損フォールバック＆別版切替リセット
    act(() => {
      dispatchClick(doc.queryByTestId("compare-mode-flip-btn") as TestElement);
    });
    const flipWrap = doc.queryByTestId("cut-review-compare-flip");
    const flipImg = flipWrap?.querySelectorAll((el) => el.tagName === "IMG")[0];
    expect(flipImg).toBeDefined();
    act(() => {
      flipImg?.dispatchEvent(new TestEvent("error", { bubbles: false }));
    });
    expect(doc.queryByTestId("review-image-fallback-flip")).not.toBeNull();
    act(() => {
      dispatchClick(doc.queryByTestId("cut-review-flip-toggle-btn") as TestElement);
    });
    expect(doc.queryByTestId("review-image-fallback-flip")).toBeNull();
  });

  it("シナリオ 2: 5 MB UTF-8 境界（日本語マルチバイト含む）、FileReader 異常系、無効のみ取込時の savedPacks 非汚染、role='alert' 排他と訂正解除", async () => {
    const onClose = vi.fn();
    renderNode(createElement(XdtsTimesheetStudioModal, { open: true, onClose, storage }));

    const loadTa = doc.queryByTestId("xdts-load-textarea") as TestElement;
    const loadBtn = doc.queryByTestId("xdts-load-btn") as TestElement;

    // 空白のみ拒否 + 下書き保持 + role="alert"
    act(() => {
      setReactInputValue(loadTa, "   ");
    });
    act(() => {
      dispatchClick(loadBtn);
    });
    const blankErr = doc.queryByTestId("xdts-load-error");
    expect(blankErr?.getAttribute("role")).toBe("alert");
    expect(loadTa.value).toBe("   ");

    // 入力開始で role="alert" 解除
    act(() => {
      setReactInputValue(loadTa, "x");
    });
    expect(doc.queryByTestId("xdts-load-error")).toBeNull();

    // 制御文字拒否 + 下書き保持
    act(() => {
      setReactInputValue(loadTa, "valid\u0007text");
    });
    act(() => {
      dispatchClick(loadBtn);
    });
    expect(doc.queryByTestId("xdts-load-error")?.textContent).toContain("制御文字");
    expect(loadTa.value).toBe("valid\u0007text");

    // 5 MB UTF-8 正確境界: 日本語 3 バイト文字で 5,242,880 バイトはサイズ超過にならず形式エラー、5,242,881 はサイズ超過
    const exactFiveMb = `${"あ".repeat(Math.floor(FIVE_MB / 3))}ab`; // 3 * 1747626 + 2 = 5242880
    expect(new TextEncoder().encode(exactFiveMb).byteLength).toBe(FIVE_MB);
    act(() => {
      setReactInputValue(loadTa, exactFiveMb);
    });
    act(() => {
      dispatchClick(loadBtn);
    });
    expect(doc.queryByTestId("xdts-load-error")?.textContent).not.toContain("上限（5 MB）");

    const overFiveMb = `${exactFiveMb}c`;
    expect(new TextEncoder().encode(overFiveMb).byteLength).toBe(FIVE_MB + 1);
    act(() => {
      setReactInputValue(loadTa, overFiveMb);
    });
    act(() => {
      dispatchClick(loadBtn);
    });
    expect(doc.queryByTestId("xdts-load-error")?.textContent).toContain("上限（5 MB）");

    // 5 MB UTF-8 ちょうど（5,242,880 バイト）の有効 XDTS はサイズ超過せず読み込み成功する
    const sampleXdts = buildSampleXdtsText();
    const padLen = FIVE_MB - new TextEncoder().encode(sampleXdts).byteLength;
    expect(padLen).toBeGreaterThan(0);
    const exactValidXdts = `${sampleXdts}${" ".repeat(padLen)}`;
    expect(new TextEncoder().encode(exactValidXdts).byteLength).toBe(FIVE_MB);
    act(() => {
      setReactInputValue(loadTa, exactValidXdts);
    });
    act(() => {
      dispatchClick(loadBtn);
    });
    expect(doc.queryByTestId("xdts-load-error")).toBeNull();
    expect(doc.queryByTestId("xdts-grid")).not.toBeNull();
    act(() => {
      dispatchClick(doc.queryByTestId("xdts-discard-btn") as TestElement);
    });

    // FileReader 事前サイズ超過 & onerror & onabort & 非文字列結果
    const fileInput = doc.queryByTestId("xdts-file-input") as TestElement;
    await act(async () => {
      dispatchFileChange(fileInput, makeFakeFile("big.xdts", FIVE_MB + 1));
    });
    expect(doc.queryByTestId("xdts-load-error")?.textContent).toContain("上限（5 MB）");

    await act(async () => {
      dispatchFileChange(fileInput, makeFakeFile("bad.xdts", 100));
    });
    await act(async () => {
      MockFileReader.instances[MockFileReader.instances.length - 1]?.triggerError();
    });
    expect(doc.queryByTestId("xdts-load-error")?.textContent).toContain("エラー");

    await act(async () => {
      dispatchFileChange(fileInput, makeFakeFile("abort.xdts", 100));
    });
    await act(async () => {
      MockFileReader.instances[MockFileReader.instances.length - 1]?.triggerAbort();
    });
    expect(doc.queryByTestId("xdts-load-error")?.textContent).toContain("中断");

    await act(async () => {
      dispatchFileChange(fileInput, makeFakeFile("bin.xdts", 100));
    });
    await act(async () => {
      MockFileReader.instances[MockFileReader.instances.length - 1]?.triggerLoad(
        new ArrayBuffer(8),
      );
    });
    expect(doc.queryByTestId("xdts-load-error")?.textContent).toContain("文字列");

    // 正常ロード後: 用意済みの絵の複数列警告分離 + コマ番号テキスト検証 + 無効のみ JSON 取込で savedPacks 非汚染
    act(() => {
      dispatchClick(doc.queryByTestId("xdts-sample-btn") as TestElement);
    });
    const avail0 = doc.queryByTestId("xdts-available-0") as TestElement;
    const avail1 = doc.queryByTestId("xdts-available-1") as TestElement;
    act(() => {
      setReactInputValue(avail0, "9-2");
      setReactInputValue(avail1, "bad\u0007");
    });
    const availErr = doc.queryByTestId("xdts-available-error");
    expect(availErr?.getAttribute("role")).toBe("alert");
    expect(availErr?.textContent).toContain("体");
    expect(availErr?.textContent).toContain("目");
    act(() => {
      setReactInputValue(avail0, "1-3");
    });
    expect(doc.queryByTestId("xdts-available-error")?.textContent).not.toContain("「体」列");
    expect(doc.queryByTestId("xdts-available-error")?.textContent).toContain("「目」列");

    // コマ番号入力は type="text" で無効入力時に role="alert"、修正で解除
    act(() => {
      const cellBtn = doc
        .queryByTestId("xdts-cell-0-12")
        ?.querySelectorAll((el) => el.tagName === "BUTTON")[0];
      if (cellBtn) dispatchClick(cellBtn);
    });
    const moveInput = doc.queryByTestId("xdts-move-input") as TestElement;
    expect(moveInput.type).toBe("text");
    act(() => {
      setReactInputValue(moveInput, "12abc");
    });
    act(() => {
      dispatchClick(doc.queryByTestId("xdts-move-apply") as TestElement);
    });
    expect(doc.queryByTestId("xdts-notice")?.getAttribute("role")).toBe("alert");
    expect(moveInput.value).toBe("12abc");
    act(() => {
      setReactInputValue(moveInput, "14");
    });
    expect(doc.queryByTestId("xdts-notice")).toBeNull();

    // 無効エントリのみの共有 JSON 取込は role="alert" になり savedPacks を汚染しない
    const importTa = doc.queryByTestId("xdts-import-textarea") as TestElement;
    act(() => {
      setReactInputValue(
        importTa,
        JSON.stringify({
          format: XDTS_EXPORT_FORMAT,
          version: XDTS_EXPORT_VERSION,
          titleJa: "汚染案",
          totalFrames: 48,
          tracks: [
            {
              label: "存在しない列",
              roleLabel: "その他",
              switches: [
                { startFrame: 1, lengthFrames: 6, cellLabel: "1" },
                { startFrame: 7, lengthFrames: 6, cellLabel: "2" },
              ],
            },
          ],
          diffs: [],
          missing: [],
        }),
      );
    });
    act(() => {
      dispatchClick(doc.queryByTestId("xdts-import-apply-btn") as TestElement);
    });
    expect(doc.queryByTestId("xdts-share-feedback")?.getAttribute("role")).toBe("alert");
    expect(storage.getItem(XDTS_SAVED_PACKS_STORAGE_KEY)).toBeNull();

    // タイムシート検索欄: 制御文字 & 120 文字超過警告 + 下書き保持
    const xdtsSearch = doc.queryByTestId("xdts-search-input") as TestElement;
    act(() => {
      setReactInputValue(xdtsSearch, "目\u0007");
    });
    expect(doc.queryByTestId("xdts-search-error")?.getAttribute("role")).toBe("alert");
    expect(xdtsSearch.value).toBe("目\u0007");
    const longSearch = "あ".repeat(121);
    act(() => {
      setReactInputValue(xdtsSearch, longSearch);
    });
    expect(doc.queryByTestId("xdts-search-error")?.textContent).toContain("120 文字以内");
    expect(xdtsSearch.value).toBe(longSearch);
    act(() => {
      setReactInputValue(xdtsSearch, "");
    });
    expect(doc.queryByTestId("xdts-search-error")).toBeNull();

    // 共有 JSON FileReader 異常系（onerror / onabort / 非文字列結果 / 5 MB 超過）
    const importFileInput = doc.queryByTestId("xdts-import-file-input") as TestElement;
    await act(async () => {
      dispatchFileChange(
        importFileInput,
        makeFakeFile("huge.json", FIVE_MB + 1, "application/json"),
      );
    });
    expect(doc.queryByTestId("xdts-share-feedback")?.getAttribute("role")).toBe("alert");
    expect(doc.queryByTestId("xdts-share-feedback")?.textContent).toContain("上限（5 MB）");

    await act(async () => {
      dispatchFileChange(importFileInput, makeFakeFile("err.json", 50, "application/json"));
    });
    await act(async () => {
      MockFileReader.instances[MockFileReader.instances.length - 1]?.triggerError();
    });
    expect(doc.queryByTestId("xdts-share-feedback")?.textContent).toContain("エラー");

    await act(async () => {
      dispatchFileChange(importFileInput, makeFakeFile("abort.json", 50, "application/json"));
    });
    await act(async () => {
      MockFileReader.instances[MockFileReader.instances.length - 1]?.triggerAbort();
    });
    expect(doc.queryByTestId("xdts-share-feedback")?.textContent).toContain("中断");

    await act(async () => {
      dispatchFileChange(importFileInput, makeFakeFile("bin.json", 50, "application/json"));
    });
    await act(async () => {
      MockFileReader.instances[MockFileReader.instances.length - 1]?.triggerLoad(
        new ArrayBuffer(4),
      );
    });
    expect(doc.queryByTestId("xdts-share-feedback")?.textContent).toContain("文字列");

    // 比較画面: 共有 JSON の 5 MB 超過・制御文字拒否 + 全件 null 時 role="alert"（無言成功防止）
    const reviewPropsAllNull = makeReviewProps({ onAddAnnotation: vi.fn(() => null) });
    renderNode(createElement(CutReviewComparePanel, reviewPropsAllNull));
    act(() => {
      dispatchClick(doc.queryByTestId("review-exchange-toggle-btn") as TestElement);
    });
    const exTa = doc.queryByTestId("review-exchange-textarea") as TestElement;
    act(() => {
      setReactInputValue(exTa, "x\u0007y");
    });
    act(() => {
      dispatchClick(doc.queryByTestId("review-import-json-btn") as TestElement);
    });
    expect(doc.queryByTestId("review-exchange-feedback")?.getAttribute("role")).toBe("alert");
    expect(doc.queryByTestId("review-exchange-feedback")?.textContent).toContain("制御文字");

    act(() => {
      setReactInputValue(exTa, "a".repeat(FIVE_MB + 1));
    });
    act(() => {
      dispatchClick(doc.queryByTestId("review-import-json-btn") as TestElement);
    });
    expect(doc.queryByTestId("review-exchange-feedback")?.textContent).toContain("上限（5 MB）");

    act(() => {
      setReactInputValue(
        exTa,
        JSON.stringify({
          schema: "shitateya.cutReviewAnnotations.v1",
          fps: 30,
          annotations: [
            {
              cutCode: reviewPropsAllNull.cuts[0].cutCode,
              versionLabel: "v1",
              localFrameIndex: 0,
              pinX: 0.5,
              pinY: 0.5,
              assignee: "作画",
              status: "open",
              instruction: "新規反映失敗テスト",
              replies: [],
            },
          ],
        }),
      );
    });
    act(() => {
      dispatchClick(doc.queryByTestId("review-import-json-btn") as TestElement);
    });
    expect(doc.queryByTestId("review-exchange-feedback")?.getAttribute("role")).toBe("alert");
    expect(doc.queryByTestId("review-exchange-feedback")?.textContent).not.toContain("取込完了");

    // 新版画像ファイル読込: 非画像 MIME / 空 MIME 不正拡張子 / 5 MB 超過 / FileReader 異常系 / 正常添付後の無効ファイルで保持 / 画像解除
    act(() => {
      dispatchClick(doc.queryByTestId("cut-review-open-new-version-btn") as TestElement);
    });
    const imgInput = doc.queryByTestId("new-version-file-input") as TestElement;
    await act(async () => {
      dispatchFileChange(imgInput, makeFakeFile("notes.txt", 100, "text/plain"));
    });
    expect(doc.queryByTestId("new-version-error")?.getAttribute("role")).toBe("alert");
    await act(async () => {
      dispatchFileChange(imgInput, makeFakeFile("unknown.bin", 100, ""));
    });
    expect(doc.queryByTestId("new-version-error")?.getAttribute("role")).toBe("alert");
    await act(async () => {
      dispatchFileChange(imgInput, makeFakeFile("huge.png", FIVE_MB + 1, "image/png"));
    });
    expect(doc.queryByTestId("new-version-error")?.textContent).toContain("上限（5 MB）");
    await act(async () => {
      dispatchFileChange(imgInput, makeFakeFile("ok.png", 200, "image/png"));
    });
    await act(async () => {
      MockFileReader.instances[MockFileReader.instances.length - 1]?.triggerLoad(
        "data:image/png;base64,AAAA",
      );
    });
    expect(doc.queryByTestId("new-version-error")).toBeNull();
    expect(doc.queryByTestId("new-version-file-clear-btn")).not.toBeNull();
    await act(async () => {
      dispatchFileChange(imgInput, makeFakeFile("broken.png", 100, "image/png"));
    });
    await act(async () => {
      MockFileReader.instances[MockFileReader.instances.length - 1]?.triggerError();
    });
    expect(doc.queryByTestId("new-version-error")?.getAttribute("role")).toBe("alert");
    expect(doc.queryByTestId("new-version-file-clear-btn")).not.toBeNull();
    act(() => {
      dispatchClick(doc.queryByTestId("new-version-file-clear-btn") as TestElement);
    });
    expect(doc.queryByTestId("new-version-file-clear-btn")).toBeNull();
  });

  it("シナリオ 3: IME（isComposing / keyCode 229）・repeat 保護、Escape LIFO、背景クリック厳密ガード、比較画面の各検証・下書き分離", () => {
    // 実アプリと同じく useStudioShortcuts が先に window capture 登録して stopImmediatePropagation() する順序を再現
    const appPriorityEscape = (ev: unknown) => {
      const k = ev as TestEvent;
      if (k.key !== "Escape") return;
      if (k.isComposing || k.keyCode === 229) return;
      if (k.target instanceof TestElement && k.target.tagName === "SELECT") return;
      if (invokeTopModalEscapeHandler()) {
        k.preventDefault();
        k.stopImmediatePropagation();
      }
    };
    win.addEventListener("keydown", appPriorityEscape, true);

    const onClose = vi.fn();
    renderNode(
      createElement(XdtsTimesheetStudioModal, {
        open: true,
        onClose,
        storage,
        initialText: buildSampleXdtsText(),
      }),
    );

    const searchInput = doc.queryByTestId("xdts-search-input") as TestElement;
    const shareDrawer = doc.queryByTestId("xdts-share-drawer") as TestElement;
    const policySelect = doc.queryByTestId("xdts-import-policy") as TestElement;
    act(() => {
      setReactInputValue(searchInput, "目");
      shareDrawer.open = true;
      shareDrawer.dispatchEvent(new TestEvent("toggle", { bubbles: false }));
    });
    searchInput.focus();

    // IME 変換中（isComposing / keyCode 229）Escape は何も起きない
    act(() => {
      dispatchKeyDown(searchInput, { key: "Escape", isComposing: true });
      dispatchKeyDown(searchInput, { key: "Escape", keyCode: 229 });
    });
    expect(searchInput.value).toBe("目");
    expect(onClose).not.toHaveBeenCalled();

    // <select> フォーカス時はネイティブ操作を妨げずモーダルも閉じない
    policySelect.focus();
    act(() => {
      dispatchKeyDown(policySelect, { key: "Escape" });
    });
    expect(shareDrawer.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // 1回目 Escape（検索欄フォーカス中かつ検索語あり）-> 検索クリア、続けて repeat: true は escapeKeyHeldRef で抑止される
    searchInput.focus();
    act(() => {
      dispatchKeyDown(searchInput, { key: "Escape", repeat: false });
      dispatchKeyDown(searchInput, { key: "Escape", repeat: true });
      dispatchKeyDown(searchInput, { key: "Escape", repeat: true });
    });
    expect(searchInput.value).toBe("");
    expect(doc.activeElement === searchInput).toBe(true);
    expect(shareDrawer.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // keyup 後に 2回目 = フォーカス解除、3回目 = 共有ドロワー閉鎖、4回目 = モーダル閉鎖
    act(() => {
      win.dispatchEvent(new TestEvent("keyup", { key: "Escape" }));
      dispatchKeyDown(searchInput, { key: "Escape" });
    });
    expect(doc.activeElement !== searchInput).toBe(true);
    expect(shareDrawer.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      win.dispatchEvent(new TestEvent("keyup", { key: "Escape" }));
      dispatchKeyDown(doc.body, { key: "Escape" });
    });
    expect(shareDrawer.open).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      win.dispatchEvent(new TestEvent("keyup", { key: "Escape" }));
      dispatchKeyDown(doc.body, { key: "Escape" });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    win.removeEventListener("keydown", appPriorityEscape, true);

    // 背景クリック厳密ガード（内側押下→背景解放・右クリック・pointercancel・window blur・別 pointerId は不閉鎖、直後の正常クリックで閉じる）
    onClose.mockClear();
    const backdrop = doc.queryByTestId("xdts-modal-backdrop") as TestElement;
    const modal = doc.queryByTestId("xdts-modal") as TestElement;
    act(() => {
      backdrop.dispatchEvent(new TestEvent("pointerdown", { pointerId: 1, button: 0 }));
      backdrop.dispatchEvent(new TestEvent("pointercancel", { pointerId: 1 }));
      backdrop.dispatchEvent(new TestEvent("pointerup", { pointerId: 1, button: 0 }));
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      modal.dispatchEvent(new TestEvent("pointerdown", { pointerId: 2, button: 0 }));
      backdrop.dispatchEvent(new TestEvent("pointerup", { pointerId: 2, button: 0 }));
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      backdrop.dispatchEvent(new TestEvent("pointerdown", { pointerId: 3, button: 2 }));
      backdrop.dispatchEvent(new TestEvent("pointerup", { pointerId: 3, button: 0 }));
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      backdrop.dispatchEvent(new TestEvent("pointerdown", { pointerId: 4, button: 0 }));
      win.dispatchEvent(new TestEvent("blur"));
      backdrop.dispatchEvent(new TestEvent("pointerup", { pointerId: 4, button: 0 }));
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      backdrop.dispatchEvent(new TestEvent("pointerdown", { pointerId: 5, button: 0 }));
      backdrop.dispatchEvent(new TestEvent("pointerup", { pointerId: 9, button: 0 }));
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      backdrop.dispatchEvent(new TestEvent("pointercancel", { pointerId: 5 }));
    });
    // キャンセル直後に固着せず正常クリックで閉じる
    act(() => {
      backdrop.dispatchEvent(new TestEvent("pointerdown", { pointerId: 6, button: 0 }));
      backdrop.dispatchEvent(new TestEvent("pointerup", { pointerId: 6, button: 0 }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // 比較画面: 再生位置変更後のステージクリックで draftLocalFrameText が同期され最新コマ番号で登録される
    const onAdd = vi.fn(() => null);
    const onRegisterVer = vi.fn(() => null);
    const reviewProps = makeReviewProps({
      playheadMs: 1_000, // 30fps -> 30f
      onAddAnnotation: onAdd,
      onRegisterCutVersion: onRegisterVer,
    });
    renderNode(createElement(CutReviewComparePanel, reviewProps));
    const frameInput = doc.queryByTestId("annotation-form-frame-input") as TestElement;
    expect(frameInput.getAttribute("max")).toBe("119");
    const instInput = doc.queryByTestId("annotation-form-instruction-input") as TestElement;

    act(() => {
      setReactInputValue(frameInput, "12.5");
      setReactInputValue(instInput, "指示テスト");
    });
    act(() => {
      dispatchClick(doc.queryByTestId("annotation-form-submit-btn") as TestElement);
    });
    expect(doc.queryByTestId("annotation-form-error")?.getAttribute("role")).toBe("alert");
    expect(frameInput.value).toBe("12.5");

    const stageBtn = doc
      .queryByTestId("cut-review-compare-left")
      ?.querySelectorAll(
        (el) => el.getAttribute("aria-label")?.includes("修正箇所を指定") ?? false,
      )[0];
    expect(stageBtn !== undefined).toBe(true);
    act(() => {
      if (stageBtn) {
        dispatchPointer(stageBtn, "pointerdown", {
          pointerId: 1,
          button: 0,
          clientX: 100,
          clientY: 100,
        });
      }
    });
    expect(frameInput.value).toBe("30");
    act(() => {
      dispatchClick(doc.queryByTestId("annotation-form-submit-btn") as TestElement);
    });
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ localFrameIndex: 30 }));

    // IME / repeat Enter 抑止
    onAdd.mockClear();
    act(() => {
      setReactInputValue(instInput, "IMEテスト");
    });
    act(() => {
      dispatchKeyDown(instInput, { key: "Enter", isComposing: true });
      dispatchKeyDown(instInput, { key: "Enter", keyCode: 229 });
      dispatchKeyDown(instInput, { key: "Enter", repeat: true });
    });
    expect(onAdd).not.toHaveBeenCalled();

    // 比較画面検索欄: Escape クリア（IME/repeat は無視）
    const reviewSearch = doc.queryByTestId("review-search-input") as TestElement;
    act(() => {
      setReactInputValue(reviewSearch, "目線");
    });
    act(() => {
      dispatchKeyDown(reviewSearch, { key: "Escape", isComposing: true });
      dispatchKeyDown(reviewSearch, { key: "Escape", repeat: true });
    });
    expect(reviewSearch.value).toBe("目線");
    act(() => {
      dispatchKeyDown(reviewSearch, { key: "Escape" });
    });
    expect(reviewSearch.value).toBe("");

    // 新版登録: 空白のみは拒否、完全空文字 "" は既定値で正常登録
    act(() => {
      dispatchClick(doc.queryByTestId("cut-review-open-new-version-btn") as TestElement);
    });
    const titleInput = doc.queryByTestId("new-version-title-input") as TestElement;
    act(() => {
      setReactInputValue(titleInput, "   ");
    });
    act(() => {
      dispatchClick(doc.queryByTestId("new-version-submit-btn") as TestElement);
    });
    expect(doc.queryByTestId("new-version-error")?.getAttribute("role")).toBe("alert");
    expect(titleInput.value).toBe("   ");
    expect(onRegisterVer).not.toHaveBeenCalled();

    act(() => {
      setReactInputValue(titleInput, "");
    });
    act(() => {
      dispatchClick(doc.queryByTestId("new-version-submit-btn") as TestElement);
    });
    // onRegisterVer が null の場合はエラー通知を出し、1 回呼ばれていること
    expect(onRegisterVer).toHaveBeenCalledTimes(1);
    expect(doc.queryByTestId("new-version-error")?.getAttribute("role")).toBe("alert");

    // インライン編集 Escape は元文面を維持して閉じる
    act(() => {
      dispatchClick(doc.queryByTestId("annotation-edit-btn-ann_qa_1") as TestElement);
    });
    const editInput = doc.queryByTestId("annotation-edit-input-ann_qa_1") as TestElement;
    act(() => {
      setReactInputValue(editInput, "途中編集");
    });
    act(() => {
      dispatchKeyDown(editInput, { key: "Escape" });
    });
    expect(doc.queryByTestId("annotation-edit-input-ann_qa_1")).toBeNull();
    expect(doc.queryByTestId("review-annotation-card-ann_qa_1")?.textContent).toContain(
      "目線を調整してください",
    );

    // 返信欄切替で下書きが別指示へ残留しない
    act(() => {
      dispatchClick(doc.queryByTestId("annotation-reply-toggle-ann_qa_1") as TestElement);
    });
    const rep1 = doc.queryByTestId("annotation-reply-input-ann_qa_1") as TestElement;
    act(() => {
      setReactInputValue(rep1, "指示1だけの返信下書き");
    });
    act(() => {
      dispatchClick(doc.queryByTestId("annotation-reply-toggle-ann_qa_2") as TestElement);
    });
    const rep2 = doc.queryByTestId("annotation-reply-input-ann_qa_2") as TestElement;
    expect(rep2.value).toBe("");
    // Escape で返信欄を閉じる
    act(() => {
      dispatchKeyDown(rep2, { key: "Escape" });
    });
    expect(doc.queryByTestId("annotation-reply-form-ann_qa_2")).toBeNull();
  });

  it("シナリオ 4: クリップボード 3 障害＋遅延競合、一時 URL 遅延解放・2 回連続・二重解放防止・例外通知", async () => {
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    let urlSeq = 0;
    const fakeUrl = {
      createObjectURL: vi.fn(() => {
        const u = `blob:qa-${++urlSeq}`;
        createdUrls.push(u);
        return u;
      }),
      revokeObjectURL: vi.fn((u: string) => {
        revokedUrls.push(u);
      }),
    };
    vi.stubGlobal("URL", fakeUrl);

    // 1) navigator.clipboard 未定義
    vi.stubGlobal("navigator", {});
    renderNode(
      createElement(XdtsTimesheetStudioModal, {
        open: true,
        onClose: () => {},
        storage,
        initialText: buildSampleXdtsText(),
      }),
    );
    await act(async () => {
      dispatchClick(doc.queryByTestId("xdts-export-copy-btn") as TestElement);
    });
    expect(doc.queryByTestId("xdts-share-feedback")?.getAttribute("role")).toBe("alert");

    // 2) writeText 非関数
    vi.stubGlobal("navigator", { clipboard: { writeText: "not-a-fn" } });
    await act(async () => {
      dispatchClick(doc.queryByTestId("xdts-export-copy-btn") as TestElement);
    });
    expect(doc.queryByTestId("xdts-share-feedback")?.getAttribute("role")).toBe("alert");

    // 3) 世代分離: 1 回目（遅延 reject）→ 2 回目（先行 resolve）後に 1 回目を reject しても ok 表示を維持
    const d1 = makeDeferred<void>();
    const d2 = makeDeferred<void>();
    const writeText = vi.fn().mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await act(async () => {
      dispatchClick(doc.queryByTestId("xdts-export-copy-btn") as TestElement);
      dispatchClick(doc.queryByTestId("xdts-export-copy-btn") as TestElement);
    });
    await act(async () => {
      d2.resolve(undefined);
    });
    expect(doc.queryByTestId("xdts-share-feedback")?.getAttribute("role")).toBe("status");
    await act(async () => {
      d1.reject(new Error("stale failure"));
    });
    expect(doc.queryByTestId("xdts-share-feedback")?.getAttribute("role")).toBe("status");

    // 4) 一時 URL 遅延解放（クリック直後は未解放、2 回連続書出後に 1 回ずつ解放、タイマー発火後アンマウントで二重解放なし）
    act(() => {
      dispatchClick(doc.queryByTestId("xdts-export-download-btn") as TestElement);
    });
    expect(createdUrls).toEqual(["blob:qa-1"]);
    expect(revokedUrls).toEqual([]);
    act(() => {
      dispatchClick(doc.queryByTestId("xdts-export-btn") as TestElement);
    });
    expect(createdUrls).toEqual(["blob:qa-1", "blob:qa-2"]);
    expect(revokedUrls).toEqual([]);
    act(() => {
      win.flushTimeouts();
    });
    expect(revokedUrls).toEqual(["blob:qa-1", "blob:qa-2"]);

    // createObjectURL 未定義時は成功誤表示しない
    vi.stubGlobal("URL", {});
    act(() => {
      dispatchClick(doc.queryByTestId("xdts-export-btn") as TestElement);
    });
    expect(doc.queryByTestId("xdts-notice")?.getAttribute("role")).toBe("alert");
    expect(doc.queryByTestId("xdts-notice")?.textContent).toContain("失敗");
    vi.stubGlobal("URL", fakeUrl);

    // 5) link.click() 例外時も一時 URL が 1 回だけ解放され role="alert" が出ること
    const origCreateEl = doc.createElement.bind(doc);
    const throwingCreateEl = (tag: string) => {
      const el = origCreateEl(tag);
      if (tag.toLowerCase() === "a") {
        el.click = () => {
          throw new Error("download blocked");
        };
      }
      return el;
    };
    doc.createElement = throwingCreateEl;
    act(() => {
      dispatchClick(doc.queryByTestId("xdts-export-download-btn") as TestElement);
    });
    doc.createElement = origCreateEl;
    expect(doc.queryByTestId("xdts-share-feedback")?.getAttribute("role")).toBe("alert");
    expect(revokedUrls).toEqual(["blob:qa-1", "blob:qa-2", "blob:qa-3"]);

    // 6) ファイル読込遅延競合 (A 遅延 -> B 先行 -> A 後着で B の結果が保持される)
    act(() => {
      dispatchClick(doc.queryByTestId("xdts-discard-btn") as TestElement);
    });
    const loadInput = doc.queryByTestId("xdts-file-input") as TestElement;
    const beforeReaders = MockFileReader.instances.length;
    await act(async () => {
      dispatchFileChange(loadInput, makeFakeFile("A.xdts", 100));
      dispatchFileChange(loadInput, makeFakeFile("B.xdts", 100));
    });
    const readerA = MockFileReader.instances[beforeReaders];
    const readerB = MockFileReader.instances[beforeReaders + 1];
    await act(async () => {
      readerB.triggerLoad(buildSampleXdtsText());
    });
    expect(doc.queryByTestId("xdts-grid")).not.toBeNull();
    await act(async () => {
      readerA.triggerLoad("broken-stale-A");
    });
    expect(doc.queryByTestId("xdts-load-error")).toBeNull();
    expect(doc.queryByTestId("xdts-grid")).not.toBeNull();

    // 7) 比較画面クリップボード 3 障害 + 世代分離
    vi.stubGlobal("navigator", {});
    renderNode(createElement(CutReviewComparePanel, makeReviewProps()));
    await act(async () => {
      dispatchClick(doc.queryByTestId("review-copy-summary-btn") as TestElement);
    });
    expect(doc.queryByTestId("review-exchange-feedback")?.getAttribute("role")).toBe("alert");

    const r1 = makeDeferred<void>();
    const r2 = makeDeferred<void>();
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn().mockReturnValueOnce(r1.promise).mockReturnValueOnce(r2.promise),
      },
    });
    await act(async () => {
      dispatchClick(doc.queryByTestId("review-copy-summary-btn") as TestElement);
      dispatchClick(doc.queryByTestId("review-copy-summary-btn") as TestElement);
    });
    await act(async () => {
      r2.resolve(undefined);
    });
    expect(doc.queryByTestId("review-exchange-feedback")?.getAttribute("role")).toBe("status");
    await act(async () => {
      r1.reject(new Error("stale review copy"));
    });
    expect(doc.queryByTestId("review-exchange-feedback")?.getAttribute("role")).toBe("status");

    // 8) 2 回連続作成後にタイマー発火前のアンマウントで両方が 1 回ずつ解放されること
    vi.stubGlobal("URL", fakeUrl);
    renderNode(
      createElement(XdtsTimesheetStudioModal, {
        open: true,
        onClose: () => {},
        storage,
        initialText: buildSampleXdtsText(),
      }),
    );
    act(() => {
      dispatchClick(doc.queryByTestId("xdts-export-download-btn") as TestElement);
      dispatchClick(doc.queryByTestId("xdts-export-btn") as TestElement);
    });
    const activeRoot = root;
    root = null;
    act(() => {
      activeRoot?.unmount();
    });
    expect(revokedUrls).toEqual(["blob:qa-1", "blob:qa-2", "blob:qa-3", "blob:qa-4", "blob:qa-5"]);
  });

  it("シナリオ 5: 同一版比較の SVG marker ID 一意性、selfMutationPendingRef 両方向整合、重複 replyId / savedPacks キー非衝突", () => {
    // 1) 重複 titleJa を持つ保存パックがあっても重複 key 警告ゼロ
    storage.setItem(
      XDTS_SAVED_PACKS_STORAGE_KEY,
      JSON.stringify([
        {
          titleJa: "同名案",
          totalFrames: 48,
          trackCount: 3,
          diffCount: 0,
          missingCount: 0,
          savedAtIso: "2026-12-23 12:00",
        },
        {
          titleJa: "同名案",
          totalFrames: 48,
          trackCount: 3,
          diffCount: 1,
          missingCount: 0,
          savedAtIso: "2026-12-23 12:01",
        },
      ]),
    );
    renderNode(
      createElement(XdtsTimesheetStudioModal, {
        open: true,
        onClose: () => {},
        storage,
        initialText: buildSampleXdtsText(),
      }),
    );
    expect(doc.queryByTestId("xdts-saved-packs-list")).not.toBeNull();

    // 2) 比較 A・B が同一版（C-001 は 1 版のみ）でも SVG marker ID が重複せず markerEnd が自ペイン ID を参照
    const props = makeReviewProps();
    renderNode(createElement(CutReviewComparePanel, props));
    const markers = doc.body.querySelectorAll((el) => el.tagName === "MARKER");
    const markerIds = markers
      .map((m) => m.getAttribute("id"))
      .filter((v): v is string => Boolean(v));
    expect(markerIds.length).toBeGreaterThanOrEqual(8);
    expect(new Set(markerIds).size).toBe(markerIds.length);
    const lines = doc.body.querySelectorAll(
      (el) => el.tagName === "LINE" && Boolean(el.getAttribute("marker-end")),
    );
    expect(lines.length).toBe(2);
    for (const line of lines) {
      const refId = line.getAttribute("marker-end")?.replace(/^url\(#|\)$/g, "") ?? "";
      expect(markerIds).toContain(refId);
    }

    // split モード同一版比較でも SVG marker ID 重複ゼロ・markerEnd 一致
    act(() => {
      dispatchClick(doc.queryByTestId("compare-mode-split-btn") as TestElement);
    });
    const splitMarkers = doc.body.querySelectorAll((el) => el.tagName === "MARKER");
    const splitMarkerIds = splitMarkers
      .map((m) => m.getAttribute("id"))
      .filter((v): v is string => Boolean(v));
    expect(splitMarkerIds.length).toBeGreaterThanOrEqual(8);
    expect(new Set(splitMarkerIds).size).toBe(splitMarkerIds.length);
    const splitLines = doc.body.querySelectorAll(
      (el) => el.tagName === "LINE" && Boolean(el.getAttribute("marker-end")),
    );
    expect(splitLines.length).toBe(2);
    for (const line of splitLines) {
      const refId = line.getAttribute("marker-end")?.replace(/^url\(#|\)$/g, "") ?? "";
      expect(splitMarkerIds).toContain(refId);
    }

    // 3) selfMutationPendingRef 両方向:
    //    (a) 登録失敗 (null) 後の外部差し替えは履歴をリセット
    //    (b) 正常自己更新 (追加→編集) では Undo が有効なまま維持される
    const addedAnn: CutReviewAnnotation = {
      ...props.annotations[0],
      annotationId: "ann_new_ok",
      instruction: "新規指示",
    };
    const onAddOk = vi.fn(() => addedAnn);
    renderNode(createElement(CutReviewComparePanel, { ...props, onAddAnnotation: onAddOk }));
    act(() => {
      setReactInputValue(
        doc.queryByTestId("annotation-form-instruction-input") as TestElement,
        "新規指示",
      );
    });
    act(() => {
      dispatchClick(doc.queryByTestId("annotation-form-submit-btn") as TestElement);
    });
    expect(doc.queryByTestId("review-undo-btn")?.disabled).toBe(false);
    // 正常自己更新を親が反映しても Undo が維持されること
    renderNode(
      createElement(CutReviewComparePanel, {
        ...props,
        onAddAnnotation: onAddOk,
        annotations: [...props.annotations, addedAnn],
      }),
    );
    expect(doc.queryByTestId("review-undo-btn")?.disabled).toBe(false);

    // 編集コールバックが false を返した直後の外部差し替えでは Undo がリセットされること
    const onEditFail = vi.fn(() => false);
    renderNode(
      createElement(CutReviewComparePanel, {
        ...props,
        onEditAnnotationInstruction: onEditFail,
        annotations: [...props.annotations, addedAnn],
      }),
    );
    act(() => {
      dispatchClick(doc.queryByTestId("annotation-edit-btn-ann_qa_1") as TestElement);
    });
    act(() => {
      setReactInputValue(
        doc.queryByTestId("annotation-edit-input-ann_qa_1") as TestElement,
        "変更案",
      );
    });
    act(() => {
      dispatchClick(doc.queryByTestId("annotation-edit-save-ann_qa_1") as TestElement);
    });
    expect(doc.queryByTestId("annotation-edit-error-ann_qa_1")?.getAttribute("role")).toBe("alert");
    renderNode(
      createElement(CutReviewComparePanel, {
        ...props,
        onEditAnnotationInstruction: onEditFail,
        annotations: [props.annotations[1]],
      }),
    );
    expect(doc.queryByTestId("review-undo-btn")?.disabled).toBe(true);

    // 4) JSON 一括取込（複数件が 1 レンダー反映）後の外部差し替えでも selfMutationPendingRef が残留しない
    const batchAdd = vi.fn((input) => ({
      ...props.annotations[0],
      annotationId: `ann_batch_${input.localFrameIndex}`,
      localFrameIndex: input.localFrameIndex,
      instruction: input.instruction,
    }));
    renderNode(
      createElement(CutReviewComparePanel, {
        ...props,
        onAddAnnotation: batchAdd,
        onRemoveAnnotation: vi.fn(),
      }),
    );
    act(() => {
      dispatchClick(doc.queryByTestId("review-exchange-toggle-btn") as TestElement);
    });
    const exTa = doc.queryByTestId("review-exchange-textarea") as TestElement;
    act(() => {
      setReactInputValue(
        exTa,
        JSON.stringify({
          schema: "shitateya.cutReviewAnnotations.v1",
          fps: 30,
          annotations: [
            {
              cutCode: props.cuts[0].cutCode,
              versionLabel: "v1",
              localFrameIndex: 1,
              pinX: 0.2,
              pinY: 0.2,
              assignee: "作画",
              status: "open",
              instruction: "一括1",
              replies: [],
            },
            {
              cutCode: props.cuts[0].cutCode,
              versionLabel: "v1",
              localFrameIndex: 2,
              pinX: 0.3,
              pinY: 0.3,
              assignee: "作画",
              status: "open",
              instruction: "一括2",
              replies: [],
            },
          ],
        }),
      );
    });
    act(() => {
      dispatchClick(doc.queryByTestId("review-import-json-btn") as TestElement);
    });
    expect(batchAdd).toHaveBeenCalledTimes(2);
    const nextAnns = [...props.annotations, { ...props.annotations[0], annotationId: "ann_b1" }];
    renderNode(
      createElement(CutReviewComparePanel, {
        ...props,
        onAddAnnotation: batchAdd,
        annotations: nextAnns,
      }),
    );
    act(() => {
      setReactInputValue(
        doc.queryByTestId("annotation-form-instruction-input") as TestElement,
        "追加1",
      );
    });
    act(() => {
      dispatchClick(doc.queryByTestId("annotation-form-submit-btn") as TestElement);
    });
    expect(doc.queryByTestId("review-undo-btn")?.disabled).toBe(false);
    const afterSelf = [...nextAnns, { ...props.annotations[0], annotationId: "ann_b2" }];
    renderNode(
      createElement(CutReviewComparePanel, {
        ...props,
        onAddAnnotation: batchAdd,
        annotations: afterSelf,
      }),
    );
    expect(doc.queryByTestId("review-undo-btn")?.disabled).toBe(false);
    renderNode(
      createElement(CutReviewComparePanel, {
        ...props,
        onAddAnnotation: batchAdd,
        annotations: [props.annotations[1]],
      }),
    );
    expect(doc.queryByTestId("review-undo-btn")?.disabled).toBe(true);
  });
});
