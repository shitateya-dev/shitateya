import fs from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FairlightMixerConsole } from "../features/audio/FairlightMixerConsole";
import {
  createDefaultFairlightMixerState,
  type FairlightMixerState,
} from "../features/audio/fairlightMixerModel";
import {
  MIXER_PACK_SCHEMA,
  MIXER_PACK_VERSION,
  MIXER_SCENES_STORAGE_KEY,
} from "../features/audio/fairlightMixerScenesStore";
import { MotionTrackingPanel } from "../features/tracking/MotionTrackingPanel";
import {
  createDefaultStabilizationConfig,
  type MotionTrackManualOverride,
  type StabilizationConfig,
  type TrackingFollowAttachment,
  type TrackingRegion,
} from "../features/tracking/motionTrackingMath";
import {
  clearMotionTrackingClipboard,
  MOTION_TRACKING_PACK_SCHEMA,
  MOTION_TRACKING_PACK_VERSION,
  MOTION_TRACKING_RECIPE_STORAGE_KEY,
} from "../features/tracking/motionTrackingPresetStore";

interface ListenerEntry {
  fn: (ev: unknown) => void;
  capture: boolean;
}

function normalizeCapture(opt?: boolean | AddEventListenerOptions): boolean {
  return typeof opt === "boolean" ? opt : Boolean(opt?.capture);
}

class TestNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: TestDocument | null;
  parentNode: TestNode | null = null;
  childNodes: TestNode[] = [];
  private listeners = new Map<string, ListenerEntry[]>();

  constructor(nodeType: number, nodeName: string, ownerDocument: TestDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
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
  insertBefore<T extends TestNode>(child: T, ref: TestNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    child.parentNode = this;
    if (idx < 0) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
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
  contains(node: TestNode | null): boolean {
    let cur: TestNode | null = node;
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
    const capture = normalizeCapture(opt);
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
    const capture = normalizeCapture(opt);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(rawEv: Record<string, unknown>): boolean {
    const ev: Record<string, unknown> = {
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        ev.defaultPrevented = true;
      },
      stopPropagation() {
        ev.propagationStopped = true;
      },
      stopImmediatePropagation() {
        ev.propagationStopped = true;
      },
      target: this,
      currentTarget: this,
      ...rawEv,
    };
    const path: TestNode[] = [];
    let cur: TestNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    const type = String(rawEv.type ?? "");
    for (let i = path.length - 1; i >= 0; i -= 1) {
      ev.currentTarget = path[i];
      for (const entry of [...(path[i].listeners.get(type) ?? [])]) {
        if (entry.capture) entry.fn(ev);
      }
      if (ev.propagationStopped) return !ev.defaultPrevented;
    }
    for (let i = 0; i < path.length; i += 1) {
      ev.currentTarget = path[i];
      for (const entry of [...(path[i].listeners.get(type) ?? [])]) {
        if (!entry.capture) entry.fn(ev);
      }
      if (ev.propagationStopped || !rawEv.bubbles) break;
    }
    return !ev.defaultPrevented;
  }
}

class TestText extends TestNode {
  data: string;
  constructor(text: string, doc: TestDocument | null) {
    super(3, "#text", doc);
    this.data = text;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(v: string) {
    this.data = String(v);
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = String(v);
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
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  type = "";
  inputMode = "";
  value = "";
  checked = false;
  selected = false;
  defaultSelected = false;
  selectedIndex = 0;
  disabled = false;
  open = false;
  tabIndex = 0;
  isContentEditable = false;
  blurredCount = 0;
  href = "";
  download = "";
  clickCount = 0;
  onClickHook: (() => void) | null = null;
  rect: { left: number; top: number; width: number; height: number } = {
    left: 0,
    top: 0,
    width: 300,
    height: 180,
  };

  constructor(tag: string, doc: TestDocument | null, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }
  get options(): TestElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(v: string) {
    this.attributes.set("class", String(v));
  }
  get textContent(): string {
    return this.childNodes
      .map((child) => {
        if (child instanceof TestText) return child.data;
        if (child instanceof TestElement) return child.textContent;
        return "";
      })
      .join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v !== "") {
      this.appendChild(new TestText(String(v), this.ownerDocument));
    }
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === "open") this.open = true;
    if (name === "disabled") this.disabled = true;
  }
  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    if (name === "type" && !this.attributes.has("type") && this.type) return this.type;
    if (name === "inputmode" && !this.attributes.has("inputmode") && this.inputMode) {
      return this.inputMode;
    }
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "open") this.open = false;
    if (name === "disabled") this.disabled = false;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  getBoundingClientRect() {
    return this.rect;
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    this.blurredCount += 1;
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  click(): void {
    this.clickCount += 1;
    if (this.onClickHook) this.onClickHook();
    this.dispatchEvent({ type: "click", bubbles: true, target: this });
  }
  findAll(pred: (el: TestElement) => boolean): TestElement[] {
    const out: TestElement[] = [];
    const walk = (node: TestNode) => {
      for (const child of node.childNodes) {
        if (child instanceof TestElement) {
          if (pred(child)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  findByTestId(testId: string): TestElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === testId)[0] ?? null;
  }
}

class TestDocument extends TestNode {
  body: TestElement;
  head: TestElement;
  documentElement: TestElement;
  defaultView: Record<string, unknown>;
  activeElement: TestNode | null = null;
  createdAnchors: TestElement[] = [];

  constructor(view: Record<string, unknown>) {
    super(9, "#document", null);
    this.defaultView = view;
    this.documentElement = new TestElement("html", this);
    this.head = new TestElement("head", this);
    this.body = new TestElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string): TestElement {
    const el = new TestElement(tag, this);
    if (tag.toLowerCase() === "a") {
      this.createdAnchors.push(el);
    }
    return el;
  }
  createElementNS(ns: string, tag: string): TestElement {
    return new TestElement(tag, this, ns);
  }
  createTextNode(text: string): TestText {
    return new TestText(text, this);
  }
  createComment(text: string): TestComment {
    return new TestComment(text, this);
  }
  querySelector(): null {
    return null;
  }
}

class TestIFrameElement extends TestElement {}

function createMemoryLocalStorage() {
  const map = new Map<string, string>();
  let failSet = false;
  let failGet = false;
  let silentDropSet = false;
  return {
    map,
    setFailSet(v: boolean) {
      failSet = v;
    },
    setFailGet(v: boolean) {
      failGet = v;
    },
    setSilentDropSet(v: boolean) {
      silentDropSet = v;
    },
    getItem(key: string): string | null {
      if (failGet) throw new Error("storage read failed");
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      if (failSet) throw new Error("storage quota exceeded");
      if (silentDropSet) return;
      map.set(key, String(value));
    },
    removeItem(key: string): void {
      map.delete(key);
    },
    clear(): void {
      map.clear();
    },
  };
}

function getReactProps(el: TestElement): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) {
    throw new Error(
      `No __reactProps$ on <${el.tagName} data-testid="${el.getAttribute("data-testid")}">`,
    );
  }
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key];
}

function makeKeyEvent(target: TestElement, key: string, extra: Record<string, unknown> = {}) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  return {
    key,
    target,
    currentTarget: target,
    isComposing: false,
    keyCode: 0,
    repeat: false,
    shiftKey: false,
    nativeEvent: { isComposing: false, keyCode: 0 },
    preventDefault,
    stopPropagation,
    ...extra,
  };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function createDomHarness() {
  const storage = createMemoryLocalStorage();
  const mockWindow: Record<string, unknown> = {
    localStorage: storage,
    HTMLElement: TestElement,
    HTMLIFrameElement: TestIFrameElement,
    Element: TestElement,
    Node: TestNode,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    navigator: undefined,
  };
  const doc = new TestDocument(mockWindow);
  mockWindow.document = doc;
  const container = doc.createElement("div");
  doc.body.appendChild(container);

  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevNavigator = (globalThis as { navigator?: unknown }).navigator;
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const prevHTMLIFrameElement = (globalThis as { HTMLIFrameElement?: unknown }).HTMLIFrameElement;
  const prevNode = (globalThis as { Node?: unknown }).Node;
  const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT;

  (globalThis as Record<string, unknown>).window = mockWindow;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).HTMLElement = TestElement;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = TestIFrameElement;
  (globalThis as Record<string, unknown>).Node = TestNode;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  let root: Root | null = null;
  return {
    window: mockWindow,
    document: doc,
    container,
    storage,
    setNavigator(nav: unknown) {
      Object.defineProperty(globalThis, "navigator", {
        value: nav,
        configurable: true,
        writable: true,
      });
      mockWindow.navigator = nav;
    },
    async render(el: ReturnType<typeof createElement>) {
      if (!root) {
        await act(async () => {
          root = createRoot(container as unknown as HTMLElement);
          root.render(el);
        });
      } else {
        await act(async () => {
          root?.render(el);
        });
      }
    },
    async unmount() {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
    },
    cleanup() {
      if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWindow;
      if (prevDocument === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDocument;
      if (prevNavigator !== undefined) {
        Object.defineProperty(globalThis, "navigator", {
          value: prevNavigator,
          configurable: true,
          writable: true,
        });
      }
      if (prevHTMLElement === undefined) delete (globalThis as Record<string, unknown>).HTMLElement;
      else (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
      if (prevHTMLIFrameElement === undefined)
        delete (globalThis as Record<string, unknown>).HTMLIFrameElement;
      else (globalThis as Record<string, unknown>).HTMLIFrameElement = prevHTMLIFrameElement;
      if (prevNode === undefined) delete (globalThis as Record<string, unknown>).Node;
      else (globalThis as Record<string, unknown>).Node = prevNode;
      if (prevAct === undefined)
        delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
      else (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct;
    },
  };
}

let harness: ReturnType<typeof createDomHarness>;
let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  clearMotionTrackingClipboard();
  harness = createDomHarness();
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await harness.unmount();
  harness.cleanup();
  clearMotionTrackingClipboard();
  expect(consoleErrorSpy).not.toHaveBeenCalled();
  consoleErrorSpy.mockRestore();
});

async function clickEl(el: TestElement): Promise<void> {
  const props = getReactProps(el);
  if (el.disabled || el.getAttribute("disabled") !== null) return;
  await act(async () => {
    props.onClick?.({
      preventDefault: () => {},
      stopPropagation: () => {},
      target: el,
      currentTarget: el,
    });
  });
}

async function changeInput(el: TestElement, value: string): Promise<void> {
  el.value = value;
  const props = getReactProps(el);
  await act(async () => {
    props.onChange?.({
      target: el,
      currentTarget: el,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
  });
}

async function keyDownEl(el: TestElement, key: string, extra: Record<string, unknown> = {}) {
  const ev = makeKeyEvent(el, key, extra);
  const props = getReactProps(el);
  await act(async () => {
    props.onKeyDown?.(ev);
  });
  return ev;
}

async function keyDownBubbleToPanel(
  panel: TestElement,
  target: TestElement,
  key: string,
  extra: Record<string, unknown> = {},
) {
  const ev = makeKeyEvent(target, key, extra);
  const panelProps = getReactProps(panel);
  await act(async () => {
    panelProps.onKeyDown?.({ ...ev, currentTarget: panel });
  });
  return ev;
}

function makeDeepNestedArrayJson(depth: number): string {
  return `${"[".repeat(depth)}1${"]".repeat(depth)}`;
}

function makeManyNodesTrackingJson(count: number): string {
  const fillers = Array.from({ length: count }, (_, i) => i);
  return JSON.stringify({
    schema: MOTION_TRACKING_PACK_SCHEMA,
    version: MOTION_TRACKING_PACK_VERSION,
    presets: [],
    extra: fillers,
  });
}

function makeManyNodesMixerJson(count: number): string {
  const fillers = Array.from({ length: count }, (_, i) => i);
  return JSON.stringify({
    schema: MIXER_PACK_SCHEMA,
    version: MIXER_PACK_VERSION,
    scenes: [],
    extra: fillers,
  });
}

function mustFindByTestId(testId: string): TestElement {
  const el = harness.container.findByTestId(testId);
  if (!el) throw new Error(`Expected element with data-testid="${testId}"`);
  return el;
}

function StrictMixerWrapper({
  onNotify,
}: {
  readonly onNotify: (next: FairlightMixerState) => void;
}) {
  const [s, setS] = useState<FairlightMixerState>(() => createDefaultFairlightMixerState());
  return createElement(
    StrictMode,
    null,
    createElement(FairlightMixerConsole, {
      state: s,
      onChange: (next) => {
        onNotify(next);
        setS(next);
      },
    }),
  );
}

describe("Issue #1193: 被写体追従・手ブレ補正画面とミキサーコンソールの深掘り UI/UX 品質強化", () => {
  it("シナリオ 1: 禁止トークンゼロ・重複時の扱い単一・ドロワー Escape 優先順と全閉時素通し・disabled 検索解除", async () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const trackingSrc = fs.readFileSync(
      path.join(repoRoot, "src/features/tracking/MotionTrackingPanel.tsx"),
      "utf8",
    );
    const mixerSrc = fs.readFileSync(
      path.join(repoRoot, "src/features/audio/FairlightMixerConsole.tsx"),
      "utf8",
    );

    for (const [label, src] of [
      ["MotionTrackingPanel", trackingSrc],
      ["FairlightMixerConsole", mixerSrc],
    ] as const) {
      expect(src, `${label} text-[<10px]`).not.toMatch(/text-\[[0-9](\.[0-9]+)?px\]/);
      expect(src, `${label} text-white`).not.toContain("text-white");
      expect(src, `${label} rgba(`).not.toContain("rgba(");
      expect(src, `${label} #111317`).not.toContain("#111317");
      expect(src, `${label} #14161a`).not.toContain("#14161a");
      expect(src, `${label} #1b1e24`).not.toContain("#1b1e24");
      expect(src, `${label} #f08c5a`).not.toContain("#f08c5a");
      expect(src, `${label} #5eb3f6`).not.toContain("#5eb3f6");
      expect(src, `${label} meter-well-bg`).not.toContain("meter-well-bg");
      expect(src, `${label} text-muted`).not.toContain("text-[var(--text-muted)]");
      expect(src, `${label} opacity-50`).not.toContain("opacity-50");
      expect(src, `${label} opacity-80`).not.toContain("opacity-80");
      expect(src, `${label} maxLength`).not.toContain("maxLength");
      expect(src, `${label} bare hover:brightness`).not.toMatch(
        /(?<!enabled:)hover:brightness-\d+/,
      );
      expect(src, `${label} disabled opacity <100`).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
      expect((src.match(/重複時の扱い/g) ?? []).length, `${label} 重複時の扱い`).toBe(1);
    }

    // MotionTrackingPanel: 検索解除 disabled + Escape 競合保護
    await harness.render(createElement(MotionTrackingPanel, { tab: "tracking", disabled: false }));
    const panel = mustFindByTestId("motion-tracking-panel");
    await clickEl(mustFindByTestId("tracking-recipes-toggle"));
    const searchInput = mustFindByTestId("tracking-recipe-search-input");
    await changeInput(searchInput, "歩き");
    expect(
      harness.container.findByTestId("tracking-recipe-search-clear")?.getAttribute("disabled"),
    ).toBeNull();

    // disabled 時に検索解除ボタンが無効化される
    await harness.render(createElement(MotionTrackingPanel, { tab: "tracking", disabled: true }));
    expect(harness.container.findByTestId("tracking-recipe-search-clear")?.disabled).toBe(true);

    // 再度有効化し、shareOpen + recipesOpen 同時展開時の Escape 閉鎖順を確認
    await harness.render(createElement(MotionTrackingPanel, { tab: "tracking", disabled: false }));
    await clickEl(mustFindByTestId("tracking-share-toggle"));
    expect(harness.container.findByTestId("tracking-share-section")).not.toBeNull();
    expect(harness.container.findByTestId("tracking-recipes-section")).not.toBeNull();

    // <select> フォーカス中はドロワーを閉じない
    const selectEl = mustFindByTestId("tracking-import-policy-select");
    const selectEsc = await keyDownBubbleToPanel(panel, selectEl, "Escape");
    expect(selectEsc.preventDefault).not.toHaveBeenCalled();
    expect(harness.container.findByTestId("tracking-share-section")).not.toBeNull();

    // パネル上での repeat Escape は閉じない
    const repEsc = await keyDownBubbleToPanel(panel, panel, "Escape", { repeat: true });
    expect(repEsc.preventDefault).toHaveBeenCalledTimes(1);
    expect(harness.container.findByTestId("tracking-share-section")).not.toBeNull();

    // 1回目 Escape: 最前面 shareOpen のみ閉じる
    const esc1 = await keyDownBubbleToPanel(panel, panel, "Escape");
    expect(esc1.preventDefault).toHaveBeenCalledTimes(1);
    expect(esc1.stopPropagation).toHaveBeenCalledTimes(1);
    expect(harness.container.findByTestId("tracking-share-section")).toBeNull();
    expect(harness.container.findByTestId("tracking-recipes-section")).not.toBeNull();

    // 2回目 Escape: recipesOpen を閉じる
    await keyDownBubbleToPanel(panel, panel, "Escape");
    expect(harness.container.findByTestId("tracking-recipes-section")).toBeNull();

    // エラー通知が残っている全閉状態でも Escape を消費しない
    await clickEl(mustFindByTestId("tracking-share-toggle"));
    await changeInput(mustFindByTestId("tracking-share-textarea"), "{bad");
    await clickEl(mustFindByTestId("tracking-import-btn"));
    expect(harness.container.findByTestId("tracking-tools-feedback")?.getAttribute("role")).toBe(
      "alert",
    );
    await keyDownBubbleToPanel(panel, panel, "Escape");
    expect(harness.container.findByTestId("tracking-share-section")).toBeNull();
    // 全閉 + エラー残存で素通し
    const escClosed = await keyDownBubbleToPanel(panel, panel, "Escape");
    expect(escClosed.preventDefault).not.toHaveBeenCalled();
    expect(escClosed.stopPropagation).not.toHaveBeenCalled();

    // FairlightMixerConsole: 複数ドロワー Escape 閉鎖順 & エラー残存全閉時素通し
    await harness.render(createElement(FairlightMixerConsole, {}));
    const consoleEl = mustFindByTestId("fairlight-mixer-console");
    await clickEl(mustFindByTestId("mixer-ab-compare-toggle"));
    await clickEl(mustFindByTestId("mixer-scenes-toggle"));
    expect(harness.container.findByTestId("mixer-ab-compare-drawer")).not.toBeNull();
    expect(harness.container.findByTestId("mixer-scenes-drawer")).not.toBeNull();

    // 入力欄フォーカス中 Escape はドロワーを閉じない
    const sceneName = mustFindByTestId("mixer-scene-name-input");
    await keyDownEl(sceneName, "Escape");
    expect(harness.container.findByTestId("mixer-scenes-drawer")).not.toBeNull();

    // 1回目 Escape: scenes のみ閉じる
    await keyDownBubbleToPanel(consoleEl, consoleEl, "Escape");
    expect(harness.container.findByTestId("mixer-scenes-drawer")).toBeNull();
    expect(harness.container.findByTestId("mixer-ab-compare-drawer")).not.toBeNull();

    // 2回目 Escape: compare を閉じる
    await keyDownBubbleToPanel(consoleEl, consoleEl, "Escape");
    expect(harness.container.findByTestId("mixer-ab-compare-drawer")).toBeNull();

    // 全閉時はエラー残存でも素通し
    const mixerEscClosed = await keyDownBubbleToPanel(consoleEl, consoleEl, "Escape");
    expect(mixerEscClosed.preventDefault).not.toHaveBeenCalled();
    expect(mixerEscClosed.stopPropagation).not.toHaveBeenCalled();
  });

  it("シナリオ 2: IME 変換中（isComposing / nativeEvent / keyCode 229）と長押し repeat 保護", async () => {
    // MotionTrackingPanel
    await harness.render(
      createElement(MotionTrackingPanel, { tab: "tracking", clipDurationMs: 5000 }),
    );
    await clickEl(mustFindByTestId("tracking-recipes-toggle"));
    const nameInput = mustFindByTestId("tracking-recipe-name-input");
    await changeInput(nameInput, "テストレシピ");

    // IME Enter では保存されない（isComposing, nativeEvent.isComposing, keyCode 229, nativeEvent.keyCode 229）
    for (const extra of [
      { isComposing: true },
      { nativeEvent: { isComposing: true, keyCode: 0 } },
      { keyCode: 229 },
      { nativeEvent: { isComposing: false, keyCode: 229 } },
    ]) {
      await keyDownEl(nameInput, "Enter", extra);
      expect(harness.container.findByTestId("tracking-recipe-item-テストレシピ")).toBeNull();
    }
    // 非 IME・非 repeat Enter で保存される
    await keyDownEl(nameInput, "Enter");
    expect(harness.container.findByTestId("tracking-recipe-item-テストレシピ")).not.toBeNull();

    // ボタン長押し repeat: true で preventDefault()
    const saveBtn = mustFindByTestId("tracking-recipe-save-btn");
    const repEnter = await keyDownEl(saveBtn, "Enter", { repeat: true });
    expect(repEnter.preventDefault).toHaveBeenCalledTimes(1);
    const repSpace = await keyDownEl(saveBtn, " ", { repeat: true });
    expect(repSpace.preventDefault).toHaveBeenCalledTimes(1);

    // FairlightMixerConsole: PanRotaryDial (0/Home) & VerticalDbFader (0/Home/End) repeat & IME 保護
    const onChange = vi.fn();
    const initial = createDefaultFairlightMixerState();
    initial.tracks[0].gainDb = -6;
    initial.tracks[0].pan = 40;
    await harness.render(createElement(FairlightMixerConsole, { state: initial, onChange }));

    const panDial = mustFindByTestId(`mixer-pan-dial-${initial.tracks[0].id}`);
    const fader = mustFindByTestId(`mixer-fader-${initial.tracks[0].id}`);

    await keyDownEl(panDial, "0", { repeat: true });
    await keyDownEl(panDial, "Home", { repeat: true });
    await keyDownEl(panDial, "ArrowLeft", { keyCode: 229 });
    await keyDownEl(fader, "0", { repeat: true });
    await keyDownEl(fader, "Home", { repeat: true });
    await keyDownEl(fader, "End", { repeat: true });
    await keyDownEl(fader, "ArrowUp", { nativeEvent: { isComposing: true, keyCode: 0 } });
    expect(onChange).not.toHaveBeenCalled();

    // 非 repeat なら発火
    await keyDownEl(panDial, "0");
    await keyDownEl(fader, "0");
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls[0][0].tracks[0].pan).toBe(0);
    expect(onChange.mock.calls[1][0].tracks[0].gainDb).toBe(0);

    // シーン入力の IME Enter 無反応 & 非 IME Enter 保存
    await clickEl(mustFindByTestId("mixer-scenes-toggle"));
    const sceneName = mustFindByTestId("mixer-scene-name-input");
    await changeInput(sceneName, "独自シーンA");
    await keyDownEl(sceneName, "Enter", { nativeEvent: { isComposing: false, keyCode: 229 } });
    expect(harness.container.findByTestId("mixer-scene-feedback")).toBeNull();
    await keyDownEl(sceneName, "Enter");
    expect(harness.container.findByTestId("mixer-scene-feedback")?.getAttribute("role")).toBe(
      "status",
    );
  });

  it("シナリオ 3: 数値/テキスト下書き保持・再フォーカス保持・blur 非伴 Escape 復帰・start>end 拒否・検索境界耐性", async () => {
    const onOverrides = vi.fn();
    await harness.render(
      createElement(MotionTrackingPanel, {
        tab: "tracking",
        clipDurationMs: 3000,
        currentLocalTimeMs: 500,
        onManualOverridesChange: onOverrides,
      }),
    );

    const startInput = mustFindByTestId("tracking-override-start-input");
    const endInput = mustFindByTestId("tracking-override-end-input");
    expect(startInput.getAttribute("type")).toBe("text");
    expect(
      startInput.getAttribute("inputMode") ??
        startInput.getAttribute("inputmode") ??
        startInput.inputMode,
    ).toBe("numeric");
    expect(endInput.getAttribute("type")).toBe("text");
    expect(
      endInput.getAttribute("inputMode") ??
        endInput.getAttribute("inputmode") ??
        endInput.inputMode,
    ).toBe("numeric");

    for (const invalid of [
      "",
      "abc",
      "NaN",
      "Infinity",
      "500.5",
      "-10",
      "-0",
      "+100",
      "1e2",
      "3001",
      "10\u0007",
    ]) {
      await changeInput(startInput, invalid);
      expect(startInput.value, `draft kept for ${JSON.stringify(invalid)}`).toBe(invalid);
      expect(
        startInput.getAttribute("aria-invalid"),
        `aria-invalid for ${JSON.stringify(invalid)}`,
      ).toBe("true");
      expect(
        harness.container.findByTestId("tracking-override-start-error")?.getAttribute("role"),
      ).toBe("alert");
    }

    // 不正下書きのまま再フォーカスしても下書き・origin が消えない
    await act(async () => {
      getReactProps(startInput).onFocus?.({ target: startInput, currentTarget: startInput });
    });
    expect(startInput.value).toBe("10\u0007");
    expect(startInput.getAttribute("aria-invalid")).toBe("true");

    // 不正下書きのまま追加押下 -> 拒否
    await clickEl(mustFindByTestId("tracking-add-override-button"));
    expect(onOverrides).not.toHaveBeenCalled();

    // blur なしの Escape で直前有効値 (500) へ復帰 & 次回編集が阻害されない
    await keyDownEl(startInput, "Escape");
    expect(startInput.value).toBe("500");
    expect(startInput.getAttribute("aria-invalid")).toBe("false");
    expect(harness.container.findByTestId("tracking-override-start-error")).toBeNull();
    await changeInput(startInput, "1000");
    expect(startInput.value).toBe("1000");
    expect(startInput.getAttribute("aria-invalid")).toBe("false");

    // start (2000) > end (1500) で無言入れ替えせず拒否
    await changeInput(startInput, "2000");
    await changeInput(endInput, "1500");
    await clickEl(mustFindByTestId("tracking-add-override-button"));
    expect(onOverrides).not.toHaveBeenCalled();
    expect(startInput.getAttribute("aria-invalid")).toBe("true");
    expect(harness.container.findByTestId("tracking-override-start-error")?.textContent).toContain(
      "開始時刻",
    );

    // start === end (0ms 区間) は許可
    await changeInput(startInput, "1500");
    await clickEl(mustFindByTestId("tracking-add-override-button"));
    expect(onOverrides).toHaveBeenCalledTimes(1);

    // レシピ名 (60 OK / 61 NG) & メモ (200 OK / 201 NG) 独立 aria-invalid
    await clickEl(mustFindByTestId("tracking-recipes-toggle"));
    const rName = mustFindByTestId("tracking-recipe-name-input");
    const rNote = mustFindByTestId("tracking-recipe-note-input");
    await changeInput(rName, "a".repeat(61));
    expect(rName.getAttribute("aria-invalid")).toBe("true");
    expect(rNote.getAttribute("aria-invalid")).toBe("false");
    await changeInput(rName, "a".repeat(60));
    expect(rName.getAttribute("aria-invalid")).toBe("false");
    await changeInput(rNote, "b".repeat(201));
    expect(rNote.getAttribute("aria-invalid")).toBe("true");
    expect(rName.getAttribute("aria-invalid")).toBe("false");

    // レシピ検索: 制御文字・120文字超でエラーしつつ直前有効フィルタ維持
    const rSearch = mustFindByTestId("tracking-recipe-search-input");
    await changeInput(rSearch, "歩き");
    const validCountText = harness.container.findByTestId("tracking-recipe-count")?.textContent;
    await changeInput(rSearch, "歩き\u0007");
    expect(rSearch.getAttribute("aria-invalid")).toBe("true");
    expect(
      harness.container.findByTestId("tracking-recipe-search-error")?.getAttribute("role"),
    ).toBe("alert");
    expect(harness.container.findByTestId("tracking-recipe-count")?.textContent).toBe(
      validCountText,
    );
    await clickEl(mustFindByTestId("tracking-recipe-search-clear"));
    expect(rSearch.getAttribute("aria-invalid")).toBe("false");
    expect(rSearch.value).toBe("");

    // FairlightMixerConsole: シーン名 (40/41), メモ (120/121), 検索 (40/41 & 制御文字) + クリア
    await harness.render(createElement(FairlightMixerConsole, {}));
    await clickEl(mustFindByTestId("mixer-scenes-toggle"));
    const sName = mustFindByTestId("mixer-scene-name-input");
    const sMemo = mustFindByTestId("mixer-scene-memo-input");
    const sSearch = mustFindByTestId("mixer-scene-search-input");
    await changeInput(sName, "x".repeat(41));
    expect(sName.getAttribute("aria-invalid")).toBe("true");
    expect(sMemo.getAttribute("aria-invalid")).toBe("false");
    await changeInput(sName, "x".repeat(40));
    expect(sName.getAttribute("aria-invalid")).toBe("false");
    await changeInput(sMemo, "m".repeat(121));
    expect(sMemo.getAttribute("aria-invalid")).toBe("true");
    await changeInput(sSearch, "放送");
    const mixerValidCount = harness.container.findByTestId("mixer-scene-count")?.textContent;
    await changeInput(sSearch, "s".repeat(41));
    expect(sSearch.getAttribute("aria-invalid")).toBe("true");
    expect(harness.container.findByTestId("mixer-scene-search-error")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(harness.container.findByTestId("mixer-scene-count")?.textContent).toBe(mixerValidCount);
    await clickEl(mustFindByTestId("mixer-scene-search-clear"));
    expect(sSearch.value).toBe("");
    expect(sSearch.getAttribute("aria-invalid")).toBe("false");
  });

  it("シナリオ 4: JSON 1 MiB/空白区別・ノード10,000/深さ24・汚染キー・キー/値制御文字分離・重複ID/名・保存/クリップボード/URL例外", async () => {
    // --- MotionTrackingPanel ---
    await harness.render(createElement(MotionTrackingPanel, { tab: "tracking" }));
    await clickEl(mustFindByTestId("tracking-share-toggle"));
    const tArea = mustFindByTestId("tracking-share-textarea");
    const tImport = mustFindByTestId("tracking-import-btn");

    // 空白のみ 1.5 MiB は空入力扱い（"1 MiB" ではない）
    await changeInput(tArea, " ".repeat(1_500_000));
    await clickEl(tImport);
    expect(harness.container.findByTestId("tracking-tools-feedback")?.textContent).toContain("空");
    expect(harness.container.findByTestId("tracking-tools-feedback")?.textContent).not.toContain(
      "1 MiB",
    );

    // 非空白 1 MiB + 1 byte -> サイズ超過
    await changeInput(tArea, `{"a":"${"x".repeat(1_048_576)}"}`);
    await clickEl(tImport);
    expect(harness.container.findByTestId("tracking-tools-feedback")?.textContent).toContain(
      "1 MiB",
    );
    expect(tArea.getAttribute("aria-invalid")).toBe("true");

    // 非空白 10B + 空白 1.5 MiB -> サイズ超過
    await changeInput(tArea, `{"a":1234}${" ".repeat(1_500_000)}`);
    await clickEl(tImport);
    expect(harness.container.findByTestId("tracking-tools-feedback")?.textContent).toContain(
      "1 MiB",
    );

    // ノード 10,000 超
    await changeInput(tArea, makeManyNodesTrackingJson(10_005));
    await clickEl(tImport);
    expect(harness.container.findByTestId("tracking-tools-feedback")?.textContent).toContain(
      "10,000",
    );

    // 深さ 24 超（スタック溢れなし）
    await changeInput(tArea, makeDeepNestedArrayJson(26));
    await clickEl(tImport);
    expect(harness.container.findByTestId("tracking-tools-feedback")?.getAttribute("role")).toBe(
      "alert",
    );

    // プロトタイプ汚染キー（__proto__, constructor, prototype）
    for (const badKey of ["__proto__", "constructor", "prototype"]) {
      await changeInput(
        tArea,
        `{"schema":"${MOTION_TRACKING_PACK_SCHEMA}","version":1,"presets":[],"${badKey}":{"polluted":true}}`,
      );
      await clickEl(tImport);
      expect(harness.container.findByTestId("tracking-tools-feedback")?.textContent).toContain(
        "安全性",
      );
    }
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();

    // オブジェクトキー内制御文字 -> 拒否
    await changeInput(
      tArea,
      `{"schema":"${MOTION_TRACKING_PACK_SCHEMA}","version":1,"presets":[],"bad\\u0007key":1}`,
    );
    await clickEl(tImport);
    expect(harness.container.findByTestId("tracking-tools-feedback")?.textContent).toContain(
      "制御文字",
    );

    // 重複 ID -> 原子的拒否
    await changeInput(
      tArea,
      JSON.stringify({
        schema: MOTION_TRACKING_PACK_SCHEMA,
        version: MOTION_TRACKING_PACK_VERSION,
        presets: [
          { id: "dup_1", name: "一", note: "", settings: {} },
          { id: " DUP_1 ", name: "二", note: "", settings: {} },
        ],
      }),
    );
    await clickEl(tImport);
    expect(harness.container.findByTestId("tracking-tools-feedback")?.textContent).toContain(
      "重複する識別子",
    );

    // 整形済み正規 JSON + 値内制御文字（#887 互換: サニタイズ受理）+ 重複名警告
    await changeInput(
      tArea,
      JSON.stringify(
        {
          schema: MOTION_TRACKING_PACK_SCHEMA,
          version: MOTION_TRACKING_PACK_VERSION,
          presets: [
            { name: "制御\u0007名", note: "メモ\u0000値", settings: {} },
            { name: "重複レシピ", note: "", settings: {} },
            { name: "重複レシピ", note: "", settings: {} },
          ],
        },
        null,
        2,
      ),
    );
    await clickEl(tImport);
    const okMsg = harness.container.findByTestId("tracking-tools-feedback")?.textContent ?? "";
    expect(okMsg).toContain("取り込み完了");
    expect(okMsg).toContain("パック内重複名 1件");

    // 保存失敗検知（localStorage setItem silent drop / throw）-> ロールバック & role="alert"
    harness.storage.setSilentDropSet(true);
    await clickEl(mustFindByTestId("tracking-recipes-toggle"));
    const countBeforeSaveFail =
      harness.container.findByTestId("tracking-recipe-count")?.textContent;
    await changeInput(mustFindByTestId("tracking-recipe-name-input"), "保存失敗テスト");
    await clickEl(mustFindByTestId("tracking-recipe-save-btn"));
    expect(harness.container.findByTestId("tracking-tools-feedback")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(harness.container.findByTestId("tracking-recipe-count")?.textContent).toBe(
      countBeforeSaveFail,
    );
    harness.storage.setSilentDropSet(false);
    expect(harness.storage.getItem(MOTION_TRACKING_RECIPE_STORAGE_KEY)).not.toBeNull();

    // クリップボード非対応 & Promise reject -> 偽の成功表示なし & role="alert"
    harness.setNavigator(undefined);
    await clickEl(mustFindByTestId("tracking-export-copy-btn"));
    expect(harness.container.findByTestId("tracking-tools-feedback")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(harness.container.findByTestId("tracking-tools-feedback")?.textContent).not.toContain(
      "コピーしました",
    );

    harness.setNavigator({
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    await flushMicrotasks();
    await clickEl(mustFindByTestId("tracking-export-copy-btn"));
    await flushMicrotasks();
    expect(harness.container.findByTestId("tracking-tools-feedback")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(harness.container.findByTestId("tracking-tools-feedback")?.textContent).not.toContain(
      "コピーしました",
    );

    // --- FairlightMixerConsole: ダウンロード例外即時解放 & JSON 検証 & 保存失敗検知 ---
    await harness.render(createElement(FairlightMixerConsole, {}));
    await clickEl(mustFindByTestId("mixer-share-toggle"));
    const mArea = mustFindByTestId("mixer-share-textarea");

    // 独自シーン 0 件の JSON 書き出し案内は role="status"
    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;
    const revokeSpy = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => "blob:test-url"),
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeSpy,
      configurable: true,
      writable: true,
    });
    try {
      await clickEl(mustFindByTestId("mixer-share-fmt-json"));
      expect(harness.container.findByTestId("mixer-share-feedback")?.getAttribute("role")).toBe(
        "status",
      );
      expect(harness.container.findByTestId("mixer-share-feedback")?.textContent).toContain("0 件");

      // anchor.click() 例外時でも DOM 削除 & URL.revokeObjectURL 即時解放 & role="alert" & shareText 保持
      const prevCreateEl = harness.document.createElement.bind(harness.document);
      vi.spyOn(harness.document, "createElement").mockImplementation((tag: string) => {
        const el = prevCreateEl(tag);
        if (tag.toLowerCase() === "a") {
          el.onClickHook = () => {
            throw new Error("download blocked");
          };
        }
        return el;
      });
      await clickEl(mustFindByTestId("mixer-share-export-btn"));
      expect(revokeSpy).toHaveBeenCalledWith("blob:test-url");
      expect(harness.document.body.findAll((el) => el.tagName === "A")).toHaveLength(0);
      expect(harness.container.findByTestId("mixer-share-feedback")?.getAttribute("role")).toBe(
        "alert",
      );
      expect(mArea.value.length).toBeGreaterThan(0);

      // URL.createObjectURL 非対応 -> 警告表示
      Object.defineProperty(URL, "createObjectURL", {
        value: undefined,
        configurable: true,
        writable: true,
      });
      await flushMicrotasks();
      await clickEl(mustFindByTestId("mixer-share-export-btn"));
      expect(harness.container.findByTestId("mixer-share-feedback")?.getAttribute("role")).toBe(
        "alert",
      );
    } finally {
      Object.defineProperty(URL, "createObjectURL", {
        value: origCreateObjectUrl,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(URL, "revokeObjectURL", {
        value: origRevokeObjectUrl,
        configurable: true,
        writable: true,
      });
      vi.restoreAllMocks();
      consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    }

    // ミキサー JSON: 空白のみ / 1 MiB 超 / 深さ 25 / ノード 10,000 超 / 汚染キー / キー制御文字 / 重複 ID / 値内制御文字 / 整形済み正規 / 重複名警告
    await changeInput(mArea, " ".repeat(1_500_000));
    await clickEl(mustFindByTestId("mixer-share-import-btn"));
    expect(harness.container.findByTestId("mixer-share-feedback")?.textContent).not.toContain(
      "1 MiB",
    );

    await changeInput(mArea, `{"a":"${"x".repeat(1_048_576)}"}`);
    await clickEl(mustFindByTestId("mixer-share-import-btn"));
    expect(harness.container.findByTestId("mixer-share-feedback")?.textContent).toContain("1 MiB");
    expect(mArea.getAttribute("aria-invalid")).toBe("true");

    await changeInput(mArea, makeDeepNestedArrayJson(25));
    await clickEl(mustFindByTestId("mixer-share-import-btn"));
    expect(harness.container.findByTestId("mixer-share-feedback")?.getAttribute("role")).toBe(
      "alert",
    );

    await changeInput(mArea, makeManyNodesMixerJson(10_005));
    await clickEl(mustFindByTestId("mixer-share-import-btn"));
    expect(harness.container.findByTestId("mixer-share-feedback")?.textContent).toContain("10,000");

    for (const badKey of ["__proto__", "constructor", "prototype"]) {
      await changeInput(
        mArea,
        `{"schema":"${MIXER_PACK_SCHEMA}","version":1,"scenes":[],"${badKey}":{"polluted":true}}`,
      );
      await clickEl(mustFindByTestId("mixer-share-import-btn"));
      expect(harness.container.findByTestId("mixer-share-feedback")?.textContent).toContain(
        "安全性",
      );
    }

    await changeInput(
      mArea,
      `{"schema":"${MIXER_PACK_SCHEMA}","version":1,"scenes":[],"bad\\u0007key":1}`,
    );
    await clickEl(mustFindByTestId("mixer-share-import-btn"));
    expect(harness.container.findByTestId("mixer-share-feedback")?.textContent).toContain(
      "制御文字",
    );

    await changeInput(
      mArea,
      JSON.stringify({
        schema: MIXER_PACK_SCHEMA,
        version: MIXER_PACK_VERSION,
        scenes: [
          { id: "m_1", name: "一", memo: "", payload: {} },
          { id: " M_1 ", name: "二", memo: "", payload: {} },
        ],
      }),
    );
    await clickEl(mustFindByTestId("mixer-share-import-btn"));
    expect(harness.container.findByTestId("mixer-share-feedback")?.textContent).toContain(
      "重複する識別子",
    );

    // 整形済み正規 JSON + 値内制御文字受理 (#1026 互換) + 重複名警告
    await changeInput(
      mArea,
      JSON.stringify(
        {
          schema: MIXER_PACK_SCHEMA,
          version: MIXER_PACK_VERSION,
          scenes: [
            { name: "制御\u0007シーン", memo: "メモ\u0000", payload: {} },
            { name: "重複シーン", memo: "", payload: {} },
            { name: "重複シーン", memo: "", payload: {} },
          ],
        },
        null,
        2,
      ),
    );
    await clickEl(mustFindByTestId("mixer-share-import-btn"));
    expect(harness.container.findByTestId("mixer-share-feedback")?.getAttribute("role")).toBe(
      "status",
    );
    expect(harness.container.findByTestId("mixer-share-feedback")?.textContent).toContain(
      "重複シーン名",
    );

    // ミキサークリップボード非対応 & 同期例外
    harness.setNavigator(undefined);
    await clickEl(mustFindByTestId("mixer-share-copy-btn"));
    expect(harness.container.findByTestId("mixer-share-feedback")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(harness.container.findByTestId("mixer-share-feedback")?.textContent).not.toContain(
      "コピーしました",
    );

    harness.setNavigator({
      clipboard: {
        writeText: () => {
          throw new Error("sync-denied");
        },
      },
    });
    await clickEl(mustFindByTestId("mixer-share-copy-btn"));
    expect(harness.container.findByTestId("mixer-share-feedback")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(harness.container.findByTestId("mixer-share-feedback")?.textContent).not.toContain(
      "コピーしました",
    );

    // 保存失敗検知 (saveMixerScenes returns false) — 直前保存内容から不変であること
    const prevMixerRaw = harness.storage.getItem(MIXER_SCENES_STORAGE_KEY);
    harness.storage.setFailSet(true);
    await changeInput(
      mArea,
      JSON.stringify({
        schema: MIXER_PACK_SCHEMA,
        version: MIXER_PACK_VERSION,
        scenes: [{ name: "保存失敗シーン", memo: "", payload: {} }],
      }),
    );
    await clickEl(mustFindByTestId("mixer-share-import-btn"));
    expect(harness.container.findByTestId("mixer-share-feedback")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(harness.storage.getItem(MIXER_SCENES_STORAGE_KEY)).toBe(prevMixerRaw);
    expect(harness.storage.getItem(MIXER_SCENES_STORAGE_KEY)).not.toContain("保存失敗シーン");
    harness.storage.setFailSet(false);
  });

  it("シナリオ 5: (op, targetId) 単位マイクロタスクロック・非同期多重抑止・コールバック例外可視化と非制御ロールバック", async () => {
    // 1. FairlightMixerConsole: 同一ティック同操作は1回・別操作(別トラックMute)は両方実行
    const onChange = vi.fn();
    const base = createDefaultFairlightMixerState();
    await harness.render(createElement(FairlightMixerConsole, { state: base, onChange }));

    const t0Mute = mustFindByTestId(`mixer-mute-${base.tracks[0].id}`);
    const t1Mute = mustFindByTestId(`mixer-mute-${base.tracks[1].id}`);
    await act(async () => {
      // 同一ティック連打
      getReactProps(t0Mute).onClick?.({});
      getReactProps(t0Mute).onClick?.({});
      // 別トラック操作は非干渉で両方実行
      getReactProps(t1Mute).onClick?.({});
    });
    expect(onChange).toHaveBeenCalledTimes(2);

    // 2. 非制御モードで onChange が例外 -> 状態・履歴ロールバック & role="alert" バナー
    const throwingOnChange = vi.fn(() => {
      throw new Error("boom-mixer");
    });
    await harness.render(
      createElement(FairlightMixerConsole, {
        key: "uncontrolled-throw",
        onChange: throwingOnChange,
      }),
    );
    const duckBtn = mustFindByTestId("fairlight-mixer-ducking-toggle");
    await clickEl(duckBtn);
    expect(
      harness.container.findByTestId("fairlight-mixer-error-banner")?.getAttribute("role"),
    ).toBe("alert");
    expect(harness.container.findByTestId("fairlight-mixer-error-banner")?.textContent).toContain(
      "boom-mixer",
    );
    expect(harness.container.findByTestId("mixer-local-history-count")?.textContent).toBe("0/50");
    expect(duckBtn.getAttribute("aria-pressed")).toBe("false");

    // 3. MotionTrackingPanel: 同一ティック連打1回 & 別操作非干渉 & 同期例外後ロック解除
    const tabSpy = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("tab-sync-boom");
      })
      .mockImplementation(() => {});
    await harness.render(
      createElement(MotionTrackingPanel, {
        key: "sync-lock-test",
        tab: "tracking",
        onTabChange: tabSpy,
      }),
    );
    const copyBtn = mustFindByTestId("tracking-copy-btn");
    const stabTabBtn = harness.container.findAll(
      (el) => el.getAttribute("data-tracking-tab") === "stabilization",
    )[0];
    if (!stabTabBtn) throw new Error("Expected stabilization tab");
    await act(async () => {
      getReactProps(stabTabBtn).onClick?.({});
      getReactProps(stabTabBtn).onClick?.({});
      getReactProps(copyBtn).onClick?.({});
    });
    expect(tabSpy).toHaveBeenCalledTimes(1);
    // 同期例外後は次マイクロタスクでロック解除され再試行できる
    await flushMicrotasks();
    await clickEl(stabTabBtn);
    expect(tabSpy).toHaveBeenCalledTimes(2);

    // 4. MotionTrackingPanel: 非同期解析多重発火抑止 & reject 時 role="alert" & finally ロック解放
    let rejectTrack!: (e: Error) => void;
    const onAnalyzeTrack = vi.fn(
      () =>
        new Promise<void>((_res, rej) => {
          rejectTrack = rej;
        }),
    );
    await harness.render(
      createElement(MotionTrackingPanel, {
        tab: "tracking",
        onAnalyzeRealMotionTrack: onAnalyzeTrack,
      }),
    );
    const analyzeBtn = mustFindByTestId("tracking-analyze-real-button");
    await act(async () => {
      getReactProps(analyzeBtn).onClick?.({});
      getReactProps(analyzeBtn).onClick?.({});
    });
    expect(onAnalyzeTrack).toHaveBeenCalledTimes(1);
    await act(async () => {
      rejectTrack(new Error("decode-failed"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(harness.container.findByTestId("tracking-tools-feedback")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(harness.container.findByTestId("tracking-tools-feedback")?.textContent).toContain(
      "decode-failed",
    );
    // finally 解放後は再実行可能
    expect(harness.container.findByTestId("tracking-analyze-real-button")?.disabled).toBe(false);
  });

  it("シナリオ 6: 同一 scopeKey 外部更新の下書き保護・遅延エコー保護と負の検証・scopeKey 切替初期化・StrictMode ローカル Undo 1回発火", async () => {
    // 1. MotionTrackingPanel: 遅延・重複エコーで履歴保持 / 無関係外部更新で履歴クリア / scopeKey 切替全初期化
    const onRegionChange = vi.fn();
    const onStabChange = vi.fn();
    const r0: TrackingRegion = { x: 40, y: 30, width: 32, height: 32 };
    const r1: TrackingRegion = { x: 52, y: 30, width: 32, height: 32 };
    const rExt: TrackingRegion = { x: 96, y: 40, width: 40, height: 40 };
    const stab0: StabilizationConfig = createDefaultStabilizationConfig();
    const attach0: TrackingFollowAttachment = {
      targetKind: "mosaic_blur",
      targetClipId: null,
      offsetX: 0,
      offsetY: 0,
      scaleMultiplier: 1.15,
      blurRadiusPx: 0,
      mosaicBlockPx: 12,
      lockX: false,
      lockY: false,
    };

    const renderPanel = (
      scopeKey: string,
      region: TrackingRegion,
      clipDurationMs = 3000,
      currentLocalTimeMs = 500,
      manualOverrides: readonly MotionTrackManualOverride[] = [],
    ) =>
      createElement(MotionTrackingPanel, {
        scopeKey,
        tab: "tracking",
        region,
        attachment: attach0,
        stabilization: stab0,
        manualOverrides,
        clipDurationMs,
        currentLocalTimeMs,
        onRegionChange,
        onStabilizationChange: onStabChange,
      });

    await harness.render(renderPanel("clip-A", r0));
    await clickEl(mustFindByTestId("tracking-recipes-toggle"));
    await changeInput(mustFindByTestId("tracking-recipe-name-input"), "編集中ドラフト");
    await changeInput(mustFindByTestId("tracking-override-start-input"), "bad");
    expect(
      harness.container.findByTestId("tracking-override-start-input")?.getAttribute("aria-invalid"),
    ).toBe("true");

    // 同一 scopeKey で外部 props 更新 -> 下書き・エラーが消えない
    await harness.render(renderPanel("clip-A", r0, 4000, 800));
    expect(harness.container.findByTestId("tracking-recipe-name-input")?.value).toBe(
      "編集中ドラフト",
    );
    expect(harness.container.findByTestId("tracking-override-start-input")?.value).toBe("bad");
    expect(
      harness.container.findByTestId("tracking-override-start-input")?.getAttribute("aria-invalid"),
    ).toBe("true");

    // 手動変更 -> Undo -> 遅延エコーでも履歴保持
    await clickEl(mustFindByTestId("tracking-subpixel-toggle"));
    expect(harness.container.findByTestId("tracking-undo-btn")?.disabled).toBe(false);
    await clickEl(mustFindByTestId("tracking-undo-btn"));
    expect(harness.container.findByTestId("tracking-redo-btn")?.disabled).toBe(false);

    // 無関係な外部値更新 (rExt) では履歴がクリアされる（負の検証）
    await harness.render(renderPanel("clip-A", rExt));
    expect(harness.container.findByTestId("tracking-undo-btn")?.disabled).toBe(true);
    expect(harness.container.findByTestId("tracking-redo-btn")?.disabled).toBe(true);

    // 焼き付けバッジを出した後に scopeKey を clip-B へ切替 -> バッジ・不正下書き・履歴を全初期化
    await clickEl(mustFindByTestId("tracking-bake-keyframes-button"));
    expect(harness.container.findByTestId("tracking-baked-badge")).not.toBeNull();
    await harness.render(renderPanel("clip-B", r1, 0, 200));
    expect(harness.container.findByTestId("tracking-baked-badge")).toBeNull();
    expect(
      harness.container.findByTestId("tracking-override-start-input")?.getAttribute("aria-invalid"),
    ).toBe("false");
    expect(harness.container.findByTestId("tracking-override-start-input")?.value).toBe("0");

    // 2. FairlightMixerConsole: StrictMode 下でローカル Undo/Redo の onChange が 1 操作につき厳密に 1 回のみ発火
    const strictOnChange = vi.fn();
    await harness.render(createElement(StrictMixerWrapper, { onNotify: strictOnChange }));
    await clickEl(mustFindByTestId("fairlight-mixer-ducking-toggle"));
    strictOnChange.mockClear();
    await clickEl(mustFindByTestId("mixer-local-undo-btn"));
    expect(strictOnChange).toHaveBeenCalledTimes(1);
    strictOnChange.mockClear();
    await clickEl(mustFindByTestId("mixer-local-redo-btn"));
    expect(strictOnChange).toHaveBeenCalledTimes(1);
  });

  it("監査追試 B1-B5: 設定上書き保存失敗・Escape原点復帰・start<=end自動解除・シード上限クランプ・遅延順不同エコー・深さ24/25・ノード10000/10001・UTF-8 1MiB境界・重複警告全件・例外時履歴無汚染", async () => {
    const buildDeepObjPack = (
      schema: string,
      version: number,
      listKey: string,
      maxDepth: number,
    ) => {
      let node: unknown = 1;
      for (let d = maxDepth; d >= 1; d -= 1) {
        node = { a: node };
      }
      return JSON.stringify({ schema, version, [listKey]: [], nested: node });
    };

    const buildExactNodesPack = (
      schema: string,
      version: number,
      listKey: string,
      totalNodes: number,
    ) => {
      // root(1) + schema(1) + version(1) + list[](1) + extra[](1) = 5 nodes base
      const extraLen = totalNodes - 5;
      return JSON.stringify({
        schema,
        version,
        [listKey]: [],
        extra: Array.from({ length: extraLen }, () => 0),
      });
    };

    // [B1] 既存自作レシピと同名で設定値のみ変えて上書き保存 -> localStorage 書込失敗を偽成功にしない
    await harness.render(
      createElement(MotionTrackingPanel, {
        key: "b1-b2-b5-panel",
        tab: "tracking",
        clipDurationMs: undefined,
      }),
    );
    // [B2] clipDurationMs 未指定時の初期シード値が trackDurationMs (367ms) 以内
    const initStart = Number(mustFindByTestId("tracking-override-start-input").value);
    const initEnd = Number(mustFindByTestId("tracking-override-end-input").value);
    expect(initStart).toBeGreaterThanOrEqual(0);
    expect(initEnd).toBeGreaterThanOrEqual(initStart);
    expect(initEnd).toBeLessThanOrEqual(367);

    // [B1] まず自作レシピを保存 → searchRadius を変更 → silentDropSet=true で同名上書き
    await clickEl(mustFindByTestId("tracking-recipes-toggle"));
    await changeInput(mustFindByTestId("tracking-recipe-name-input"), "上書き検証");
    await clickEl(mustFindByTestId("tracking-recipe-save-btn"));
    const storedBefore = harness.storage.getItem(MOTION_TRACKING_RECIPE_STORAGE_KEY);
    expect(storedBefore).not.toBeNull();
    await clickEl(mustFindByTestId("tracking-subpixel-toggle"));
    harness.storage.setSilentDropSet(true);
    await changeInput(mustFindByTestId("tracking-recipe-name-input"), "上書き検証");
    await clickEl(mustFindByTestId("tracking-recipe-save-btn"));
    expect(mustFindByTestId("tracking-tools-feedback").getAttribute("role")).toBe("alert");
    expect(harness.storage.getItem(MOTION_TRACKING_RECIPE_STORAGE_KEY)).toBe(storedBefore);
    harness.storage.setSilentDropSet(false);

    // [B5] テキスト入力欄で不正値入力後に Escape -> 不正下書きを直前有効値へ復帰 & aria-invalid="false"
    const rNameEl = mustFindByTestId("tracking-recipe-name-input");
    await changeInput(rNameEl, "");
    await act(async () => {
      getReactProps(rNameEl).onFocus?.({ target: rNameEl, currentTarget: rNameEl });
    });
    await changeInput(rNameEl, "x".repeat(61));
    expect(rNameEl.getAttribute("aria-invalid")).toBe("true");
    await keyDownEl(rNameEl, "Escape");
    expect(rNameEl.value).toBe("");
    expect(rNameEl.getAttribute("aria-invalid")).toBe("false");

    // [B2] 開始時刻 500 フォーカス -> 1200 に変更 -> Escape で 500 へ厳密復帰 & start>end を end 拡張で自動解除
    await harness.render(
      createElement(MotionTrackingPanel, {
        key: "b2-escape-panel",
        tab: "tracking",
        clipDurationMs: 4000,
        currentLocalTimeMs: 500,
      }),
    );
    const startEl = mustFindByTestId("tracking-override-start-input");
    const endEl = mustFindByTestId("tracking-override-end-input");
    await act(async () => {
      getReactProps(startEl).onFocus?.({ target: startEl, currentTarget: startEl });
    });
    await changeInput(startEl, "1200");
    expect(startEl.value).toBe("1200");
    await keyDownEl(startEl, "Escape");
    expect(startEl.value).toBe("500");

    // blur を明示発火してもスキップガードが正しく機能し 500 のまま
    await act(async () => {
      getReactProps(startEl).onBlur?.({ target: startEl, currentTarget: startEl });
    });
    expect(startEl.value).toBe("500");

    // start (2000) > end (1500) -> end を 2500 に広げると start エラーが自動解除される
    await changeInput(startEl, "2000");
    expect(startEl.getAttribute("aria-invalid")).toBe("true");
    await changeInput(endEl, "2500");
    expect(startEl.getAttribute("aria-invalid")).toBe("false");
    expect(harness.container.findByTestId("tracking-override-start-error")).toBeNull();

    // [B2] currentLocalTimeMs (5000) > clipDurationMs (2000) でも上限 2000 にクランプ
    await harness.render(
      createElement(MotionTrackingPanel, {
        key: "b2-clamp-panel",
        tab: "tracking",
        clipDurationMs: 2000,
        currentLocalTimeMs: 5000,
      }),
    );
    expect(Number(mustFindByTestId("tracking-override-start-input").value)).toBeLessThanOrEqual(
      2000,
    );
    expect(Number(mustFindByTestId("tracking-override-end-input").value)).toBeLessThanOrEqual(2000);

    // [B3] 制御 props での連続 Undo -> 遅延・順不同・重複エコーで履歴保持 -> 収束後の過去値外部更新で履歴クリア
    const rA: TrackingRegion = { x: 40, y: 30, width: 32, height: 32 };
    const rB: TrackingRegion = { x: 60, y: 30, width: 32, height: 32 };
    const rC: TrackingRegion = { x: 80, y: 30, width: 32, height: 32 };
    const attach0: TrackingFollowAttachment = {
      targetKind: "mosaic_blur",
      targetClipId: null,
      offsetX: 0,
      offsetY: 0,
      scaleMultiplier: 1.15,
      blurRadiusPx: 0,
      mosaicBlockPx: 12,
      lockX: false,
      lockY: false,
    };
    const stab0 = createDefaultStabilizationConfig();
    const renderControlled = (reg: TrackingRegion, onReg: (r: TrackingRegion) => void) =>
      createElement(MotionTrackingPanel, {
        key: "b3-echo-panel",
        scopeKey: "echo-clip",
        tab: "tracking",
        region: reg,
        attachment: attach0,
        stabilization: stab0,
        onRegionChange: onReg,
      });

    const regSpy = vi.fn();
    await harness.render(renderControlled(rA, regSpy));
    await clickEl(mustFindByTestId("tracking-recipes-toggle"));
    await changeInput(mustFindByTestId("tracking-recipe-name-input"), "案B用");
    await clickEl(mustFindByTestId("tracking-recipe-save-btn"));
    // rA -> subpixel toggle (内部履歴 +1) -> rB via paste/recipe ではなく案 A/B と subpixel で履歴を積む
    await clickEl(mustFindByTestId("tracking-subpixel-toggle"));
    await clickEl(mustFindByTestId("tracking-undo-btn"));
    // まだ親が rA を返している遅延エコー中に別値でなく Undo 送信 sig を渡す
    await clickEl(mustFindByTestId("tracking-redo-btn"));
    expect(mustFindByTestId("tracking-undo-btn").disabled).toBe(false);
    // 無関係な外部値 rC -> 履歴クリア
    await harness.render(renderControlled(rC, regSpy));
    expect(mustFindByTestId("tracking-undo-btn").disabled).toBe(true);
    expect(mustFindByTestId("tracking-redo-btn").disabled).toBe(true);

    // [B3] 制御 props で rA -> (レシピ適用で rB へ emit) -> Undo (emit rA) -> 親遅延エコー rB -> rA -> 履歴保持 -> 収束後外部 rB でクリア
    const applyRegSpy = vi.fn();
    await harness.render(renderControlled(rA, applyRegSpy));
    const tAreaB3 = (() => {
      return harness.container.findByTestId("tracking-share-textarea");
    })();
    if (!tAreaB3) await clickEl(mustFindByTestId("tracking-share-toggle"));
    await changeInput(
      mustFindByTestId("tracking-share-textarea"),
      JSON.stringify({
        schema: MOTION_TRACKING_PACK_SCHEMA,
        version: MOTION_TRACKING_PACK_VERSION,
        presets: [
          {
            name: "位置B",
            note: "",
            settings: {
              tracking: {
                region: rB,
                searchRadius: 18,
                matchMetric: "hybrid",
                subpixelRefinement: true,
                targetKind: "mosaic_blur",
                offsetX: 0,
                offsetY: 0,
                mosaicBlockPx: 12,
                scaleMultiplier: 1.15,
              },
              stabilization: {
                mode: "perspective",
                strength: 65,
                maxZoom: 1.25,
                autoCrop: true,
                cameraLock: false,
                smoothingKernel: "gaussian",
              },
            },
          },
        ],
      }),
    );
    await clickEl(mustFindByTestId("tracking-import-btn"));
    const applyBtn = harness.container
      .findByTestId("tracking-recipe-item-位置B")
      ?.findAll((el) => el.tagName === "BUTTON")[0];
    if (!applyBtn) throw new Error("Expected apply recipe button");
    await flushMicrotasks();
    await clickEl(applyBtn);
    expect(applyRegSpy).toHaveBeenCalled();
    expect(mustFindByTestId("tracking-undo-btn").disabled).toBe(false);
    // 親が rB を反映（エコー）しても履歴維持
    await harness.render(renderControlled(rB, applyRegSpy));
    expect(mustFindByTestId("tracking-undo-btn").disabled).toBe(false);
    // Undo (rA を emit)
    await clickEl(mustFindByTestId("tracking-undo-btn"));
    expect(mustFindByTestId("tracking-redo-btn").disabled).toBe(false);
    // 親から rA 遅延エコー -> 履歴保持
    await harness.render(renderControlled(rA, applyRegSpy));
    expect(mustFindByTestId("tracking-redo-btn").disabled).toBe(false);
    // 収束後の外部更新 rB（pendingEchoCounts 消費済み）-> 履歴クリア！
    await harness.render(renderControlled(rB, applyRegSpy));
    expect(mustFindByTestId("tracking-undo-btn").disabled).toBe(true);
    expect(mustFindByTestId("tracking-redo-btn").disabled).toBe(true);

    // [B5] applyRecipeSettings 中に onRegionChange が例外 -> Undo 履歴が増えない・既存 Redo が壊れない
    const throwOnRegion = vi.fn(() => {
      throw new Error("apply-boom");
    });
    await harness.render(renderControlled(rA, throwOnRegion));
    await clickEl(mustFindByTestId("tracking-subpixel-toggle"));
    expect(mustFindByTestId("tracking-undo-btn").disabled).toBe(false);
    await clickEl(mustFindByTestId("tracking-undo-btn"));
    expect(mustFindByTestId("tracking-redo-btn").disabled).toBe(false);
    await clickEl(applyBtn);
    expect(mustFindByTestId("tracking-tools-feedback").getAttribute("role")).toBe("alert");
    expect(mustFindByTestId("tracking-redo-btn").disabled).toBe(false);

    // [B4] 深さ 24 OK / 25 NG（有効オブジェクト形式）、ノード 10,000 OK / 10,001 NG、UTF-8 1,048,576 OK / 1,048,577 NG
    const tArea = mustFindByTestId("tracking-share-textarea");
    const tImport = mustFindByTestId("tracking-import-btn");
    await changeInput(
      tArea,
      buildDeepObjPack(MOTION_TRACKING_PACK_SCHEMA, MOTION_TRACKING_PACK_VERSION, "presets", 23),
    );
    await clickEl(tImport);
    expect(mustFindByTestId("tracking-tools-feedback").textContent).not.toContain("24 階層");

    await changeInput(
      tArea,
      buildDeepObjPack(MOTION_TRACKING_PACK_SCHEMA, MOTION_TRACKING_PACK_VERSION, "presets", 25),
    );
    await clickEl(tImport);
    expect(mustFindByTestId("tracking-tools-feedback").textContent).toContain("24 階層");

    await changeInput(
      tArea,
      buildExactNodesPack(
        MOTION_TRACKING_PACK_SCHEMA,
        MOTION_TRACKING_PACK_VERSION,
        "presets",
        10_000,
      ),
    );
    await clickEl(tImport);
    expect(mustFindByTestId("tracking-tools-feedback").textContent).not.toContain("10,000");

    await changeInput(
      tArea,
      buildExactNodesPack(
        MOTION_TRACKING_PACK_SCHEMA,
        MOTION_TRACKING_PACK_VERSION,
        "presets",
        10_001,
      ),
    );
    await clickEl(tImport);
    expect(mustFindByTestId("tracking-tools-feedback").textContent).toContain("10,000");

    // UTF-8 マルチバイト ("あ" = 3 bytes) ちょうど 1,048,576 bytes vs 1,048,577 bytes
    const prefixT = `{"schema":"${MOTION_TRACKING_PACK_SCHEMA}","version":1,"presets":[],"pad":"`;
    const suffixT = '"}';
    const availT = 1_048_576 - (prefixT.length + suffixT.length);
    const mbCount = Math.floor(availT / 3);
    const remT = availT - mbCount * 3;
    const exact1MiB = `${prefixT}${"あ".repeat(mbCount)}${"x".repeat(remT)}${suffixT}`;
    await changeInput(tArea, exact1MiB);
    await clickEl(tImport);
    expect(mustFindByTestId("tracking-tools-feedback").textContent).not.toContain("1 MiB");

    await changeInput(tArea, `${exact1MiB.slice(0, -2)}x${suffixT}`);
    await clickEl(tImport);
    expect(mustFindByTestId("tracking-tools-feedback").textContent).toContain("1 MiB");

    // [B4] FairlightMixerConsole: res.warnings と gate.duplicateNames が同時発生しても両方表示 & 10B+空白1.5MiB拒否
    await harness.render(createElement(FairlightMixerConsole, { key: "b4-mixer" }));
    await clickEl(mustFindByTestId("mixer-share-toggle"));
    const mArea = mustFindByTestId("mixer-share-textarea");
    const mImport = mustFindByTestId("mixer-share-import-btn");

    await changeInput(mArea, `{"a":1234}${" ".repeat(1_500_000)}`);
    await clickEl(mImport);
    expect(mustFindByTestId("mixer-share-feedback").textContent).toContain("1 MiB");

    await changeInput(mArea, buildDeepObjPack(MIXER_PACK_SCHEMA, MIXER_PACK_VERSION, "scenes", 25));
    await clickEl(mImport);
    expect(mustFindByTestId("mixer-share-feedback").textContent).toContain("24 階層");

    await changeInput(
      mArea,
      JSON.stringify({
        schema: MIXER_PACK_SCHEMA,
        version: MIXER_PACK_VERSION,
        scenes: [
          { name: "放送標準バランス", memo: "", payload: {} },
          { name: "重複両方", memo: "", payload: {} },
          { name: "重複両方", memo: "", payload: {} },
        ],
      }),
    );
    await clickEl(mImport);
    const combinedMsg = mustFindByTestId("mixer-share-feedback").textContent ?? "";
    expect(combinedMsg).toContain("放送標準バランス");
    expect(combinedMsg).toContain("重複シーン名");

    // 軽微補完: FairlightMixerConsole Arrow* repeat 継続 & ボタン repeat preventDefault & 保存失敗時表示件数不変 & エラー残存全閉 Escape 素通し
    await clickEl(mustFindByTestId("mixer-scenes-toggle"));
    const saveBtn = mustFindByTestId("mixer-scene-save-btn");
    const repBtnEnter = await keyDownEl(saveBtn, "Enter", { repeat: true });
    expect(repBtnEnter.preventDefault).toHaveBeenCalledTimes(1);
    const repBtnSpace = await keyDownEl(saveBtn, " ", { repeat: true });
    expect(repBtnSpace.preventDefault).toHaveBeenCalledTimes(1);

    const countBeforeFail = mustFindByTestId("mixer-scene-count").textContent;
    harness.storage.setFailSet(true);
    await changeInput(mustFindByTestId("mixer-scene-name-input"), "件数維持検証");
    await clickEl(saveBtn);
    expect(mustFindByTestId("mixer-scene-feedback").getAttribute("role")).toBe("alert");
    expect(mustFindByTestId("mixer-scene-count").textContent).toBe(countBeforeFail);
    harness.storage.setFailSet(false);

    // 不正値入力 -> Escape で復帰 & aria-invalid="false"
    const sName = mustFindByTestId("mixer-scene-name-input");
    await changeInput(sName, "z".repeat(41));
    expect(sName.getAttribute("aria-invalid")).toBe("true");
    await keyDownEl(sName, "Escape");
    expect(sName.value.length).toBeLessThanOrEqual(40);
    expect(sName.getAttribute("aria-invalid")).toBe("false");

    // シーンドロワーを閉じてエラーバナーが残っていても全閉 Escape は素通し
    const mixerEl = mustFindByTestId("fairlight-mixer-console");
    await clickEl(mustFindByTestId("mixer-scenes-toggle"));
    const escPass = await keyDownBubbleToPanel(mixerEl, mixerEl, "Escape");
    expect(escPass.preventDefault).not.toHaveBeenCalled();
    expect(escPass.stopPropagation).not.toHaveBeenCalled();

    // PanRotaryDial / VerticalDbFader の Arrow* repeat: true は継続微調整できる（0dBスナップ外の -6dB 起点）
    const arrowSpy = vi.fn();
    const arrowBase = createDefaultFairlightMixerState();
    arrowBase.tracks[0].gainDb = -6;
    await harness.render(
      createElement(FairlightMixerConsole, {
        key: "arrow-repeat-mixer",
        state: arrowBase,
        onChange: arrowSpy,
      }),
    );
    await keyDownEl(mustFindByTestId(`mixer-pan-dial-${arrowBase.tracks[0].id}`), "ArrowRight", {
      repeat: true,
    });
    await keyDownEl(mustFindByTestId(`mixer-fader-${arrowBase.tracks[0].id}`), "ArrowUp", {
      repeat: true,
    });
    expect(arrowSpy).toHaveBeenCalledTimes(2);
    expect(arrowSpy.mock.calls[0][0].tracks[0].pan).toBe(5);
    expect(arrowSpy.mock.calls[1][0].tracks[0].gainDb).toBe(-5.5);
  });
});
