import fs from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DodgeBurnPanel } from "../features/photo/DodgeBurnPanel";
import { createDefaultLayerDodgeBurnState } from "../features/photo/dodgeBurnEngine";
import { dodgeBurnActions, PHOTO_DODGE_BURN_STORAGE_KEY } from "../features/photo/dodgeBurnStore";
import { GroundReflectionPanel } from "../features/photo/GroundReflectionPanel";
import {
  applyGroundReflectionPreset,
  createDefaultGroundReflectionConfig,
} from "../features/photo/groundReflectionEngine";
import { PhotoDetailDehazePanel } from "../features/photo/PhotoDetailDehazePanel";
import {
  createDefaultPhotoDetailDehazeSpec,
  createPhotoDetailSpecFromPreset,
} from "../features/photo/photoDetailDehazeEngine";
import { RetouchHealPanel } from "../features/photo/RetouchHealPanel";
import { createDefaultLayerRetouchHealState } from "../features/photo/retouchHealEngine";
import {
  PHOTO_RETOUCH_HEAL_STORAGE_KEY,
  retouchHealActions,
} from "../features/photo/retouchHealStore";
import { SemanticPaintPanel } from "../features/photo/SemanticPaintPanel";
import {
  getSemanticPaintState,
  resolveProjectSemanticPaint,
  semanticPaintActions,
} from "../features/photo/semanticPaintStore";
import { TextWarpTelopPanel } from "../features/photo/TextWarpTelopPanel";
import {
  applyTelopStylePreset,
  createDefaultTextWarpTelopConfig,
} from "../features/photo/textWarpTelopEngine";

const ROOT = path.resolve(__dirname, "../..");

const TARGET_PANEL_FILES = [
  "src/features/photo/DodgeBurnPanel.tsx",
  "src/features/photo/RetouchHealPanel.tsx",
  "src/features/photo/SemanticPaintPanel.tsx",
  "src/features/photo/TextWarpTelopPanel.tsx",
  "src/features/photo/GroundReflectionPanel.tsx",
  "src/features/photo/PhotoDetailDehazePanel.tsx",
] as const;

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();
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
    this.map.set(key, value);
  }
}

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
  insertBefore<T extends TestNode>(child: T, ref: TestNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    for (const c of this.childNodes) {
      if (c.contains(node)) return true;
    }
    return false;
  }
  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ): void {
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
  ): void {
    const capture = normalizeCapture(opt);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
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
  value = "";
  checked = false;
  disabled = false;
  open = false;
  isContentEditable = false;
  private capturedPointers = new Set<number>();

  constructor(tag: string, doc: TestDocument | null, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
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
  setPointerCapture(pointerId: number): void {
    this.capturedPointers.add(pointerId);
  }
  hasPointerCapture(pointerId: number): boolean {
    return this.capturedPointers.has(pointerId);
  }
  releasePointerCapture(pointerId: number): void {
    this.capturedPointers.delete(pointerId);
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }
  findAll(pred: (el: TestElement) => boolean): TestElement[] {
    const out: TestElement[] = [];
    const walk = (node: TestNode) => {
      for (const c of node.childNodes) {
        if (c instanceof TestElement) {
          if (pred(c)) out.push(c);
          walk(c);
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
    return new TestElement(tag, this);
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

function getReactProps(el: TestElement): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) {
    throw new Error(
      `No __reactProps$ on <${el.tagName} data-testid="${el.getAttribute("data-testid")}">`,
    );
  }
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key];
}

interface DomHarness {
  window: Record<string, unknown>;
  document: TestDocument;
  container: TestElement;
  listenerCount: (type: string) => number;
  dispatchWindow: (
    type: string,
    ev?: Record<string, unknown>,
  ) => {
    preventDefault: ReturnType<typeof vi.fn>;
    stopPropagation: ReturnType<typeof vi.fn>;
    defaultPrevented: boolean;
  };
  render: (el: ReturnType<typeof createElement>) => Promise<void>;
  unmount: () => Promise<void>;
  cleanup: () => void;
}

function createDomHarness(): DomHarness {
  const windowListeners = new Map<string, ListenerEntry[]>();
  const mockWindow: Record<string, unknown> = {
    addEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opt?: boolean | AddEventListenerOptions,
    ) {
      const capture = normalizeCapture(opt);
      const list = windowListeners.get(type) ?? [];
      if (!list.some((item) => item.fn === fn && item.capture === capture)) {
        list.push({ fn, capture });
        windowListeners.set(type, list);
      }
    },
    removeEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opt?: boolean | AddEventListenerOptions,
    ) {
      const capture = normalizeCapture(opt);
      const list = windowListeners.get(type);
      if (!list) return;
      const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
      if (idx >= 0) list.splice(idx, 1);
    },
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setTimeout,
    clearTimeout,
    HTMLIFrameElement: TestIFrameElement,
  };

  const doc = new TestDocument(mockWindow);
  const container = doc.createElement("div");
  doc.body.appendChild(container);

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  const prevIFrame = (globalThis as Record<string, unknown>).HTMLIFrameElement;

  Object.defineProperty(globalThis, "window", { value: mockWindow, configurable: true });
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
  Object.defineProperty(globalThis, "HTMLIFrameElement", {
    value: TestIFrameElement,
    configurable: true,
  });
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  let root: Root | null = null;

  return {
    window: mockWindow,
    document: doc,
    container,
    listenerCount(type: string) {
      return windowListeners.get(type)?.length ?? 0;
    },
    dispatchWindow(type: string, ev: Record<string, unknown> = {}) {
      const preventDefault = vi.fn(() => {
        fullEvent.defaultPrevented = true;
      });
      const stopPropagation = vi.fn();
      const fullEvent = {
        type,
        defaultPrevented: false,
        preventDefault,
        stopPropagation,
        ...ev,
      };
      const entries = [...(windowListeners.get(type) ?? [])];
      for (const e of entries.filter((item) => item.capture)) e.fn(fullEvent);
      for (const e of entries.filter((item) => !item.capture)) e.fn(fullEvent);
      return { preventDefault, stopPropagation, defaultPrevented: fullEvent.defaultPrevented };
    },
    async render(el) {
      if (!root) {
        await act(async () => {
          root = createRoot(container as unknown as Element);
        });
      }
      await act(async () => {
        root?.render(el);
      });
    },
    async unmount() {
      if (root) {
        const r = root;
        root = null;
        await act(async () => {
          r.unmount();
        });
      }
    },
    cleanup() {
      Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
      Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
      Object.defineProperty(globalThis, "HTMLIFrameElement", {
        value: prevIFrame,
        configurable: true,
      });
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    },
  };
}

function pointerEvent(el: TestElement, pointerId: number, button = 0) {
  return {
    pointerId,
    button,
    currentTarget: el,
    target: el,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

function changeEvent(el: TestElement, value: string | boolean) {
  if (typeof value === "boolean") {
    el.checked = value;
  } else {
    el.value = value;
  }
  return {
    currentTarget: el,
    target: el,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

function keyEvent(
  el: TestElement,
  key: string,
  extra: { isComposing?: boolean; keyCode?: number } = {},
) {
  const evt = {
    key,
    keyCode: extra.keyCode ?? 0,
    isComposing: Boolean(extra.isComposing),
    nativeEvent: {
      isComposing: Boolean(extra.isComposing),
      keyCode: extra.keyCode ?? 0,
    },
    currentTarget: el,
    target: el,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
  return evt;
}

function clickEl(el: TestElement) {
  if (el.disabled || el.hasAttribute("disabled")) return;
  const props = getReactProps(el);
  props.onClick?.({
    currentTarget: el,
    target: el,
    button: 0,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  });
}

function dblClickEl(el: TestElement) {
  if (el.disabled || el.hasAttribute("disabled")) return;
  const props = getReactProps(el);
  props.onDoubleClick?.({
    currentTarget: el,
    target: el,
    button: 0,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  });
}

function createTwoPocketLineArt(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.fill(255);
  const drawBox = (x0: number, y0: number, w: number, h: number) => {
    for (let x = x0; x < x0 + w; x += 1) {
      for (const y of [y0, y0 + h - 1]) {
        const i = (y * width + x) * 4;
        rgba[i] = 0;
        rgba[i + 1] = 0;
        rgba[i + 2] = 0;
        rgba[i + 3] = 255;
      }
    }
    for (let y = y0; y < y0 + h; y += 1) {
      for (const x of [x0, x0 + w - 1]) {
        const i = (y * width + x) * 4;
        rgba[i] = 0;
        rgba[i + 1] = 0;
        rgba[i + 2] = 0;
        rgba[i + 3] = 255;
      }
    }
  };
  drawBox(6, 6, 26, 26);
  drawBox(42, 6, 26, 26);
  drawBox(6, 40, 26, 26);
  drawBox(42, 40, 26, 26);
  return rgba;
}

describe("Issue #806: 写真レタッチ・部位塗り・文字装飾・接地影・質感調整 6 パネル QA", () => {
  let harness: DomHarness;
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });
    dodgeBurnActions.resetAllForTests();
    retouchHealActions.resetAllForTests();
    semanticPaintActions.resetStore({ clearStorage: true });
    harness = createDomHarness();
  });

  afterEach(async () => {
    await harness.unmount();
    harness.cleanup();
    vi.restoreAllMocks();
  });

  it("シナリオ 1A: DodgeBurnPanel の全スライダーがドラフト追従→単一確定、Escape/blur/pointercancel/lostpointercapture 取消、抑止復帰、右クリック・別 pointerId 拒否、同値・disabled 遷移を守る", async () => {
    const onUpdate = vi.fn();
    const baseState = createDefaultLayerDodgeBurnState();

    const renderPanel = (override: Partial<typeof baseState> = {}, disabled = false) =>
      harness.render(
        createElement(DodgeBurnPanel, {
          state: { ...baseState, ...override },
          layerName: "人物写真",
          paintActive: false,
          disabled,
          onSetMode: vi.fn(),
          onSetRange: vi.fn(),
          onUpdateBrushParams: onUpdate,
          onTogglePaintActive: vi.fn(),
          onToggleEnabled: vi.fn(),
          onToggleShowBeforeOriginal: vi.fn(),
          onUndoLastStroke: vi.fn(),
          onClearStrokes: vi.fn(),
        }),
      );

    await renderPanel();
    const slider = harness.container.findByTestId("dodge-burn-exposure-slider");
    const valueEl = harness.container.findByTestId("dodge-burn-exposure-slider-value");
    expect(slider).not.toBeNull();
    expect(valueEl?.textContent).toBe("50%");
    if (!slider || !valueEl) return;

    // 1. 右クリック / 別 pointerId は無視
    await act(async () => {
      getReactProps(slider).onPointerDown(pointerEvent(slider, 1, 2));
    });
    expect(onUpdate).toHaveBeenCalledTimes(0);

    // 2. 主ボタン押下 → ドラフト追従・確定 0 回 → Escape 取消復元 + trailing change 抑止
    await act(async () => {
      getReactProps(slider).onPointerDown(pointerEvent(slider, 1, 0));
      getReactProps(slider).onChange(changeEvent(slider, "82"));
    });
    expect(valueEl.textContent).toBe("82%");
    expect(onUpdate).toHaveBeenCalledTimes(0);

    // 別 pointerId の pointerUp では確定しない
    await act(async () => {
      getReactProps(slider).onPointerUp(pointerEvent(slider, 99, 0));
    });
    expect(onUpdate).toHaveBeenCalledTimes(0);
    expect(valueEl.textContent).toBe("82%");

    // Escape で取消・元値復元・0 コミット
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape" });
    });
    expect(valueEl.textContent).toBe("50%");
    expect(onUpdate).toHaveBeenCalledTimes(0);

    // 追従 change イベント抑止
    await act(async () => {
      getReactProps(slider).onChange(changeEvent(slider, "90"));
    });
    expect(onUpdate).toHaveBeenCalledTimes(0);
    expect(valueEl.textContent).toBe("50%");

    // 3. 復帰：次のキーボード操作が固着せず確定する
    await act(async () => {
      getReactProps(slider).onKeyDown(keyEvent(slider, "ArrowRight"));
      getReactProps(slider).onChange(changeEvent(slider, "51"));
    });
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenLastCalledWith({ exposurePct: 51 });

    // 4. 正常ドラッグ：解放時 1 回確定 + NaN 無視 + 同値解放 0 回
    onUpdate.mockClear();
    await act(async () => {
      getReactProps(slider).onPointerDown(pointerEvent(slider, 2, 0));
      getReactProps(slider).onChange(changeEvent(slider, "NaN"));
      getReactProps(slider).onChange(changeEvent(slider, "75"));
      getReactProps(slider).onPointerUp(pointerEvent(slider, 2, 0));
    });
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenLastCalledWith({ exposurePct: 75 });

    onUpdate.mockClear();
    await act(async () => {
      getReactProps(slider).onPointerDown(pointerEvent(slider, 3, 0));
      getReactProps(slider).onChange(changeEvent(slider, "50"));
      getReactProps(slider).onPointerUp(pointerEvent(slider, 3, 0));
    });
    expect(onUpdate).toHaveBeenCalledTimes(0);

    // 5. blur / pointercancel / lostpointercapture 取消
    for (const cancelKind of ["blur", "pointercancel", "lostpointercapture"] as const) {
      await act(async () => {
        getReactProps(slider).onPointerDown(pointerEvent(slider, 4, 0));
        getReactProps(slider).onChange(changeEvent(slider, "88"));
      });
      expect(valueEl.textContent).toBe("88%");
      await act(async () => {
        if (cancelKind === "blur") {
          harness.dispatchWindow("blur");
        } else if (cancelKind === "pointercancel") {
          getReactProps(slider).onPointerCancel(pointerEvent(slider, 4, 0));
        } else {
          getReactProps(slider).onLostPointerCapture(pointerEvent(slider, 4, 0));
        }
      });
      expect(valueEl.textContent).toBe("50%");
      expect(onUpdate).toHaveBeenCalledTimes(0);
    }

    // 6. ドラッグ中の disabled 遷移で下書き破棄・リークなし
    await act(async () => {
      getReactProps(slider).onPointerDown(pointerEvent(slider, 5, 0));
      getReactProps(slider).onChange(changeEvent(slider, "95"));
    });
    await renderPanel({}, true);
    expect(harness.container.findByTestId("dodge-burn-exposure-slider-value")?.textContent).toBe(
      "50%",
    );
    expect(onUpdate).toHaveBeenCalledTimes(0);
    expect(harness.listenerCount("keydown")).toBe(0);
  });

  it("シナリオ 1B: RetouchHealPanel でなじませ強さドラッグ中にコピースタンプ切替でアンマウントされても下書き・リスナーが残らない", async () => {
    const onUpdate = vi.fn();
    const baseState = createDefaultLayerRetouchHealState();

    const mount = (activeMode: "spot_heal" | "clone_stamp") =>
      harness.render(
        createElement(RetouchHealPanel, {
          state: { ...baseState, activeMode },
          layerName: "商品写真",
          paintActive: false,
          pickingCloneSource: false,
          onSetMode: vi.fn(),
          onUpdateBrushParams: onUpdate,
          onTogglePaintActive: vi.fn(),
          onStartPickCloneSource: vi.fn(),
          onToggleEnabled: vi.fn(),
          onToggleShowBeforeOriginal: vi.fn(),
          onUndoLastStroke: vi.fn(),
          onClearStrokes: vi.fn(),
          onQuickDemoHeal: vi.fn(),
        }),
      );

    await mount("spot_heal");
    const blend = harness.container.findByTestId("retouch-blend-strength-slider");
    expect(blend).not.toBeNull();
    if (!blend) return;

    await act(async () => {
      getReactProps(blend).onPointerDown(pointerEvent(blend, 10, 0));
      getReactProps(blend).onChange(changeEvent(blend, "20"));
    });
    expect(harness.container.findByTestId("retouch-blend-strength-slider-value")?.textContent).toBe(
      "20%",
    );
    expect(onUpdate).toHaveBeenCalledTimes(0);

    // モード切替でアンマウント → リスナー 0・確定 0
    await mount("clone_stamp");
    expect(harness.container.findByTestId("retouch-blend-strength-slider")).toBeNull();
    expect(onUpdate).toHaveBeenCalledTimes(0);
    expect(harness.listenerCount("keydown")).toBe(0);
    expect(harness.listenerCount("blur")).toBe(0);

    // スポット修復へ戻しても元値 85% のまま
    await mount("spot_heal");
    expect(harness.container.findByTestId("retouch-blend-strength-slider-value")?.textContent).toBe(
      "85%",
    );
  });

  it("シナリオ 1C: TextWarpTelopPanel の bendPercent 二重表示とグラデーション角度見本がドラフト追従し、同名別レイヤー切替（値外部変化）で下書き破棄される", async () => {
    const onChange = vi.fn();
    const initial = applyTelopStylePreset("youtube_shock_gold");

    const mount = (config = initial, layerName = "見出し") =>
      harness.render(
        createElement(TextWarpTelopPanel, {
          config,
          layerName,
          isTextLayer: true,
          onChange,
        }),
      );

    await mount();
    const bend = harness.container.findByTestId("telop-warp-bend-slider");
    const bendHeader = harness.container.findByTestId("telop-warp-bend-header-value");
    const bendLabel = harness.container.findByTestId("telop-warp-bend-value");
    expect(bend && bendHeader && bendLabel).toBeTruthy();
    if (!bend || !bendHeader || !bendLabel) return;

    await act(async () => {
      getReactProps(bend).onPointerDown(pointerEvent(bend, 11, 0));
      getReactProps(bend).onChange(changeEvent(bend, "60"));
    });
    expect(bendHeader.textContent).toBe("+60%");
    expect(bendLabel.textContent).toBe("60%");
    expect(onChange).toHaveBeenCalledTimes(0);

    // 同名別レイヤーへ切替（layerName は同じ「見出し」だが bendPercent が外部変更）
    const otherLayerCfg = {
      ...initial,
      warp: { ...initial.warp, bendPercent: -15 },
    };
    await mount(otherLayerCfg, "見出し");
    expect(bendHeader.textContent).toBe("-15%");
    expect(bendLabel.textContent).toBe("-15%");
    expect(onChange).toHaveBeenCalledTimes(0);

    // グラデーション角度ドラフトでヘッダー・ラベル・プレビューバーが追従し Escape で復元
    const gradSlider = harness.container.findByTestId("telop-gradient-angle-slider");
    const gradHeader = harness.container.findByTestId("telop-gradient-angle-header-value");
    const gradValue = harness.container.findByTestId("telop-gradient-angle-value");
    const gradBar = harness.container.findByTestId("telop-gradient-preview-bar");
    expect(gradSlider && gradHeader && gradValue && gradBar).toBeTruthy();
    if (!gradSlider || !gradHeader || !gradValue || !gradBar) return;

    const initialBg = gradBar.style.background;
    await act(async () => {
      getReactProps(gradSlider).onPointerDown(pointerEvent(gradSlider, 12, 0));
      getReactProps(gradSlider).onChange(changeEvent(gradSlider, "215"));
    });
    expect(gradHeader.textContent).toBe("215°");
    expect(gradValue.textContent).toBe("215°");
    expect(gradBar.style.background).not.toBe(initialBg);
    expect(gradBar.style.background).toContain("305deg");
    expect(onChange).toHaveBeenCalledTimes(0);

    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape" });
    });
    expect(gradBar.style.background).toBe(initialBg);
    expect(onChange).toHaveBeenCalledTimes(0);
  });

  it("シナリオ 1D: GroundReflectionPanel のダブルクリック初期値戻しは非初期値のみ 1 回確定し、studio_product の groundOffsetPx===0 を含め初期値では 0 回（presetId 保持）", async () => {
    const onChange = vi.fn();
    const presetCfg = applyGroundReflectionPreset("studio_product");
    expect(presetCfg.groundOffsetPx).toBe(0);

    await harness.render(
      createElement(GroundReflectionPanel, {
        config: presetCfg,
        layerName: "商品",
        onChange,
      }),
    );

    const offsetBadge = harness.container.findByTestId("ground-reflection-ground-offset-value");
    const offsetSlider = harness.container.findByTestId("ground-reflection-ground-offset");
    const skewBadge = harness.container.findByTestId("ground-reflection-shadow-skew-value");
    expect(offsetBadge && offsetSlider && skewBadge).toBeTruthy();
    if (!offsetBadge || !offsetSlider || !skewBadge) return;

    // 初期値と一致する groundOffsetPx=0 はバッジ・input どちらも 0 回
    await act(async () => {
      dblClickEl(offsetBadge);
      dblClickEl(offsetSlider);
    });
    expect(onChange).toHaveBeenCalledTimes(0);

    // 非初期値（studio_product は shadowSkewDeg=24, 初期値=22）のダブルクリックは 1 回確定
    await act(async () => {
      dblClickEl(skewBadge);
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].shadowSkewDeg).toBe(22);

    // ドラッグ → Escape → 0 回
    onChange.mockClear();
    await act(async () => {
      getReactProps(offsetSlider).onPointerDown(pointerEvent(offsetSlider, 20, 0));
      getReactProps(offsetSlider).onChange(changeEvent(offsetSlider, "30"));
    });
    expect(offsetBadge.textContent).toBe("+30px");
    expect(onChange).toHaveBeenCalledTimes(0);
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape" });
    });
    expect(offsetBadge.textContent).toBe("0px");
    expect(onChange).toHaveBeenCalledTimes(0);
  });

  it("シナリオ 1E & 2: PhotoDetailDehazePanel の無効/比較中境界・全パネル無変更再選択抑止と再有効化の区別（ストア永続化 0 回確認）", async () => {
    // 1. DodgeBurnPanel & RetouchHealPanel: store + localStorage.setItem 0 回
    dodgeBurnActions.setMode("l1", "dodge", "p1");
    dodgeBurnActions.setRange("l1", "midtones", "p1");
    retouchHealActions.setMode("l1", "spot_heal", "p1");
    const setItemSpy = vi.spyOn(storage, "setItem");

    const dbState = dodgeBurnActions.setBrushParams("l1", { exposurePct: 50 }, "p1");
    setItemSpy.mockClear();
    await harness.render(
      createElement(DodgeBurnPanel, {
        state: dbState,
        paintActive: false,
        onSetMode: (m) => dodgeBurnActions.setMode("l1", m, "p1"),
        onSetRange: (r) => dodgeBurnActions.setRange("l1", r, "p1"),
        onUpdateBrushParams: (p) => dodgeBurnActions.setBrushParams("l1", p, "p1"),
        onTogglePaintActive: vi.fn(),
        onToggleEnabled: vi.fn(),
        onToggleShowBeforeOriginal: vi.fn(),
        onUndoLastStroke: vi.fn(),
        onClearStrokes: vi.fn(),
      }),
    );
    await act(async () => {
      const dodgeBtn = harness.container.findByTestId("dodge-burn-mode-dodge");
      const midBtn = harness.container.findByTestId("dodge-burn-range-midtones");
      const cb = harness.container.findByTestId("dodge-burn-protect-tones-checkbox");
      if (dodgeBtn) clickEl(dodgeBtn);
      if (midBtn) clickEl(midBtn);
      if (cb) getReactProps(cb).onChange(changeEvent(cb, dbState.protectTones));
    });
    expect(setItemSpy).toHaveBeenCalledTimes(0);

    const rhState = retouchHealActions.setBrushParams("l1", { radiusPx: 28 }, "p1");
    setItemSpy.mockClear();
    await harness.render(
      createElement(RetouchHealPanel, {
        state: { ...rhState, activeMode: "clone_stamp" },
        paintActive: false,
        pickingCloneSource: false,
        onSetMode: (m) => retouchHealActions.setMode("l1", m, "p1"),
        onUpdateBrushParams: (p) => retouchHealActions.setBrushParams("l1", p, "p1"),
        onTogglePaintActive: vi.fn(),
        onStartPickCloneSource: vi.fn(),
        onToggleEnabled: vi.fn(),
        onToggleShowBeforeOriginal: vi.fn(),
        onUndoLastStroke: vi.fn(),
        onClearStrokes: vi.fn(),
        onQuickDemoHeal: vi.fn(),
      }),
    );
    await act(async () => {
      const cloneBtn = harness.container.findByTestId("retouch-mode-clone-stamp");
      const aligned = harness.container.findByTestId("retouch-aligned-checkbox");
      if (cloneBtn) clickEl(cloneBtn);
      if (aligned) getReactProps(aligned).onChange(changeEvent(aligned, rhState.aligned));
    });
    expect(setItemSpy).toHaveBeenCalledTimes(0);
    expect(PHOTO_DODGE_BURN_STORAGE_KEY).toBeTruthy();
    expect(PHOTO_RETOUCH_HEAL_STORAGE_KEY).toBeTruthy();

    // 2. PhotoDetailDehazePanel: 有効・非比較中の同プリセット再押下 = 0 回、無効/比較中 = 選択中非表示 & 再押下 OK
    const onUpdateDehaze = vi.fn();
    const onApplyPreset = vi.fn();
    const activePresetSpec = createPhotoDetailSpecFromPreset("landscape_dehaze");

    await harness.render(
      createElement(PhotoDetailDehazePanel, {
        spec: activePresetSpec,
        onUpdateParams: onUpdateDehaze,
        onApplyPreset,
        onToggleEnabled: vi.fn(),
        onToggleShowBeforeOriginal: vi.fn(),
        onReset: vi.fn(),
      }),
    );
    const landscapeBtn = harness.container.findByTestId("photo-detail-preset-landscape_dehaze");
    expect(landscapeBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(landscapeBtn?.textContent).toContain("選択中");
    await act(async () => {
      if (landscapeBtn) clickEl(landscapeBtn);
    });
    expect(onApplyPreset).toHaveBeenCalledTimes(0);

    // 無効状態：選択中表示が消え、再クリックで有効化を受け付け、異値スライダー解放で自動有効化、同値解放で 0 回
    await harness.render(
      createElement(PhotoDetailDehazePanel, {
        spec: { ...activePresetSpec, enabled: false },
        onUpdateParams: onUpdateDehaze,
        onApplyPreset,
        onToggleEnabled: vi.fn(),
        onToggleShowBeforeOriginal: vi.fn(),
        onReset: vi.fn(),
      }),
    );
    const disabledPresetBtn = harness.container.findByTestId(
      "photo-detail-preset-landscape_dehaze",
    );
    expect(disabledPresetBtn?.getAttribute("aria-pressed")).toBe("false");
    expect(disabledPresetBtn?.textContent).not.toContain("選択中");
    await act(async () => {
      if (disabledPresetBtn) clickEl(disabledPresetBtn);
    });
    expect(onApplyPreset).toHaveBeenCalledTimes(1);

    const claritySlider = harness.container.findByTestId("photo-detail-clarity-slider");
    expect(claritySlider).not.toBeNull();
    if (claritySlider) {
      await act(async () => {
        getReactProps(claritySlider).onPointerDown(pointerEvent(claritySlider, 30, 0));
        getReactProps(claritySlider).onChange(changeEvent(claritySlider, "28"));
        getReactProps(claritySlider).onPointerUp(pointerEvent(claritySlider, 30, 0));
      });
      expect(onUpdateDehaze).toHaveBeenCalledTimes(0);
      await act(async () => {
        getReactProps(claritySlider).onPointerDown(pointerEvent(claritySlider, 31, 0));
        getReactProps(claritySlider).onChange(changeEvent(claritySlider, "42"));
        getReactProps(claritySlider).onPointerUp(pointerEvent(claritySlider, 31, 0));
      });
      expect(onUpdateDehaze).toHaveBeenCalledTimes(1);
      expect(onUpdateDehaze).toHaveBeenLastCalledWith({ clarity: 42 });
    }

    // 比較中状態：選択中表示が消え、再クリックを受け付ける
    onApplyPreset.mockClear();
    await harness.render(
      createElement(PhotoDetailDehazePanel, {
        spec: { ...activePresetSpec, showBeforeOriginal: true },
        onUpdateParams: onUpdateDehaze,
        onApplyPreset,
        onToggleEnabled: vi.fn(),
        onToggleShowBeforeOriginal: vi.fn(),
        onReset: vi.fn(),
      }),
    );
    const comparingPresetBtn = harness.container.findByTestId(
      "photo-detail-preset-landscape_dehaze",
    );
    expect(comparingPresetBtn?.getAttribute("aria-pressed")).toBe("false");
    expect(comparingPresetBtn?.textContent).not.toContain("選択中");
    await act(async () => {
      if (comparingPresetBtn) clickEl(comparingPresetBtn);
    });
    expect(onApplyPreset).toHaveBeenCalledTimes(1);

    // 3. TextWarpTelopPanel & GroundReflectionPanel: 同値抑止 vs 無効/比較中からの再有効化
    const onTelopChange = vi.fn();
    const activeTelop = applyTelopStylePreset("youtube_shock_gold");
    await harness.render(
      createElement(TextWarpTelopPanel, {
        config: activeTelop,
        onChange: onTelopChange,
      }),
    );
    await act(async () => {
      const p = harness.container.findByTestId("telop-preset-youtube_shock_gold");
      if (p) clickEl(p);
      const w = harness.container.findByTestId(`telop-warp-kind-${activeTelop.warp.kind}`);
      if (w) clickEl(w);
      const outlineColor = harness.container.findByTestId("telop-outline-color-inner");
      if (outlineColor) {
        getReactProps(outlineColor).onChange(
          changeEvent(outlineColor, activeTelop.outlines[0].color),
        );
      }
      const gradColor = harness.container.findByTestId("telop-grad-start");
      if (gradColor) {
        getReactProps(gradColor).onChange(
          changeEvent(gradColor, activeTelop.gradientFill.stops[0].color),
        );
      }
    });
    expect(onTelopChange).toHaveBeenCalledTimes(0);

    // enabled: false → 同じプリセット・同じワープ形状で再有効化
    await harness.render(
      createElement(TextWarpTelopPanel, {
        config: { ...activeTelop, enabled: false },
        onChange: onTelopChange,
      }),
    );
    await act(async () => {
      const p = harness.container.findByTestId("telop-preset-youtube_shock_gold");
      if (p) clickEl(p);
    });
    expect(onTelopChange).toHaveBeenCalledTimes(1);
    expect(onTelopChange.mock.calls[0][0].enabled).toBe(true);

    onTelopChange.mockClear();
    await act(async () => {
      const w = harness.container.findByTestId(`telop-warp-kind-${activeTelop.warp.kind}`);
      if (w) clickEl(w);
    });
    expect(onTelopChange).toHaveBeenCalledTimes(1);
    expect(onTelopChange.mock.calls[0][0].enabled).toBe(true);

    // warp.kind === "none" の再クリック = 0 回
    onTelopChange.mockClear();
    await harness.render(
      createElement(TextWarpTelopPanel, {
        config: createDefaultTextWarpTelopConfig(),
        onChange: onTelopChange,
      }),
    );
    await act(async () => {
      const wNone = harness.container.findByTestId("telop-warp-kind-none");
      if (wNone) clickEl(wNone);
    });
    expect(onTelopChange).toHaveBeenCalledTimes(0);

    // 個別オフ（outline/shadow/gradient）の色変更は自動有効化する
    const offSubCfg = {
      ...activeTelop,
      outlines: [
        { ...activeTelop.outlines[0], enabled: false },
        activeTelop.outlines[1],
        activeTelop.outlines[2],
      ] as const,
      shadow: { ...activeTelop.shadow, enabled: false },
      gradientFill: { ...activeTelop.gradientFill, enabled: false },
    };
    await harness.render(
      createElement(TextWarpTelopPanel, {
        config: offSubCfg,
        onChange: onTelopChange,
      }),
    );
    await act(async () => {
      const outlineColor = harness.container.findByTestId("telop-outline-color-inner");
      if (outlineColor) {
        getReactProps(outlineColor).onChange(
          changeEvent(outlineColor, offSubCfg.outlines[0].color),
        );
      }
      const shadowColor = harness.container.findByTestId("telop-shadow-color");
      if (shadowColor) {
        getReactProps(shadowColor).onChange(changeEvent(shadowColor, offSubCfg.shadow.color));
      }
      const gradColor = harness.container.findByTestId("telop-grad-start");
      if (gradColor) {
        getReactProps(gradColor).onChange(
          changeEvent(gradColor, offSubCfg.gradientFill.stops[0].color),
        );
      }
    });
    expect(onTelopChange).toHaveBeenCalledTimes(3);

    const onReflChange = vi.fn();
    const activeRefl = applyGroundReflectionPreset("glossy_table");
    await harness.render(
      createElement(GroundReflectionPanel, {
        config: activeRefl,
        layerName: "商品",
        onChange: onReflChange,
      }),
    );
    await act(async () => {
      const p = harness.container.findByTestId("ground-reflection-preset-glossy_table");
      if (p) clickEl(p);
      const sc = harness.container.findByTestId("ground-reflection-shadow-color");
      if (sc) getReactProps(sc).onChange(changeEvent(sc, activeRefl.shadowColorHex));
    });
    expect(onReflChange).toHaveBeenCalledTimes(0);

    // ドラッグ中の同名別レイヤー切替（外部値変化）で下書き破棄
    const reflOpacity = harness.container.findByTestId("ground-reflection-opacity");
    const reflOpacityVal = harness.container.findByTestId("ground-reflection-opacity-value");
    if (reflOpacity && reflOpacityVal) {
      await act(async () => {
        getReactProps(reflOpacity).onPointerDown(pointerEvent(reflOpacity, 40, 0));
        getReactProps(reflOpacity).onChange(changeEvent(reflOpacity, "0.9"));
      });
      expect(reflOpacityVal.textContent).toBe("90%");
      await harness.render(
        createElement(GroundReflectionPanel, {
          config: { ...activeRefl, reflectionOpacity: 0.2 },
          layerName: "商品",
          onChange: onReflChange,
        }),
      );
      expect(reflOpacityVal.textContent).toBe("20%");
      expect(onReflChange).toHaveBeenCalledTimes(0);
    }

    // bypassed: true / enabled: false からのプリセット再有効化
    await harness.render(
      createElement(GroundReflectionPanel, {
        config: { ...activeRefl, bypassed: true },
        layerName: "商品",
        onChange: onReflChange,
      }),
    );
    await act(async () => {
      const p = harness.container.findByTestId("ground-reflection-preset-glossy_table");
      if (p) clickEl(p);
    });
    expect(onReflChange).toHaveBeenCalledTimes(1);
    expect(onReflChange.mock.calls[0][0].bypassed).toBe(false);

    onReflChange.mockClear();
    await harness.render(
      createElement(GroundReflectionPanel, {
        config: { ...activeRefl, enabled: false },
        layerName: "商品",
        onChange: onReflChange,
      }),
    );
    await act(async () => {
      const p = harness.container.findByTestId("ground-reflection-preset-glossy_table");
      if (p) clickEl(p);
    });
    expect(onReflChange).toHaveBeenCalledTimes(1);
    expect(onReflChange.mock.calls[0][0].enabled).toBe(true);
  });

  it("シナリオ 3 & 4A: SemanticPaintPanel の IME/Escape 保護（全 5 入力欄）、下書き同期、空資料名誤解除防止、alert→status 復帰、無効時の補助 6 ボタン完全遮断", async () => {
    const projectId = "sem-p1";
    const layerId = "sem-l1";
    const sampleData = createTwoPocketLineArt(80, 72);
    const sample = { data: sampleData, width: 80, height: 72 };

    // 前提状態：設定資料リンク・個別色上書き・検査候補 2 件以上・除外 1 件
    semanticPaintActions.linkSettingDocument("第1話 色指定書", "採用版 v2", projectId);
    const initialProj = resolveProjectSemanticPaint(getSemanticPaintState(), projectId);
    const activeColorId = initialProj.palette.activeColorId;
    semanticPaintActions.setLayerCutColorOverride(
      layerId,
      activeColorId,
      { hex: "#884422", label: "夕景用" },
      projectId,
    );
    const found = semanticPaintActions.runUnpaintedInspection(
      { layerId, sourceRgba: sampleData, width: 80, height: 72, gapClosePx: 2 },
      projectId,
    );
    expect(found.length).toBeGreaterThanOrEqual(3);
    semanticPaintActions.excludeUnpaintedCandidate(
      { layerId, candidate: found[0], width: 80, height: 72, reason: "意図した透明" },
      projectId,
    );
    expect(getSemanticPaintState().inspection.candidates.length).toBeGreaterThanOrEqual(2);

    const parentKeySpy = vi.fn();
    const mountSemantic = (pId: string | null, lId: string | null, disabled = false) =>
      harness.render(
        createElement(
          "div",
          { onKeyDown: parentKeySpy },
          createElement(SemanticPaintPanel, {
            projectId: pId,
            layerId: lId,
            layerName: "線画",
            disabled,
            onCaptureLayerBaseRgba: () => sample,
          }),
        ),
      );

    await mountSemantic(projectId, layerId, false);

    // 0. 初回マウント直後のカット個別色下書き同期（Blocking #1 回帰防止）と「設定」保存一致
    expect(harness.container.findByTestId("semantic-cut-override-hex")?.value).toBe("#884422");
    expect(harness.container.findByTestId("semantic-cut-override-label")?.value).toBe("夕景用");
    const cutApplyBtn = harness.container.findByTestId("semantic-cut-override-apply-btn");
    const semSetItemSpy = vi.spyOn(storage, "setItem");
    semSetItemSpy.mockClear();
    await act(async () => {
      if (cutApplyBtn) clickEl(cutApplyBtn);
      const grpAll = harness.container.findByTestId("semantic-group-filter-すべて");
      if (grpAll) clickEl(grpAll);
      const selActive = harness.container.findByTestId(`semantic-swatch-select-${activeColorId}`);
      if (selActive) clickEl(selActive);
      const colActive = harness.container.findByTestId(`semantic-swatch-color-${activeColorId}`);
      if (colActive) {
        getReactProps(colActive).onChange(
          changeEvent(colActive, initialProj.palette.swatches[0].hex),
        );
      }
      const preserveCb = harness.container.findByTestId("semantic-paint-preserve-lines");
      if (preserveCb) {
        getReactProps(preserveCb).onChange(changeEvent(preserveCb, initialProj.preserveLineArt));
      }
      const linkBtnNoop = harness.container.findByTestId("semantic-setting-link-btn");
      if (linkBtnNoop) clickEl(linkBtnNoop);
    });
    expect(semSetItemSpy).toHaveBeenCalledTimes(0);

    // 0B. SemanticPaintPanel スライダー（gapClosePx / expandPx）ドラフト追従→Escape復元→解放時1回確定→作品切替破棄
    const gapSlider = harness.container.findByTestId("semantic-paint-gap-slider");
    const gapVal = harness.container.findByTestId("semantic-paint-gap-value");
    const expandSlider = harness.container.findByTestId("semantic-paint-expand-slider");
    const expandVal = harness.container.findByTestId("semantic-paint-expand-value");
    if (gapSlider && gapVal && expandSlider && expandVal) {
      semSetItemSpy.mockClear();
      await act(async () => {
        getReactProps(gapSlider).onPointerDown(pointerEvent(gapSlider, 50, 0));
        getReactProps(gapSlider).onChange(changeEvent(gapSlider, "6"));
      });
      expect(gapVal.textContent).toBe("6px");
      expect(semSetItemSpy).toHaveBeenCalledTimes(0);
      await act(async () => {
        harness.dispatchWindow("keydown", { key: "Escape" });
      });
      expect(gapVal.textContent).toBe("3px");
      expect(semSetItemSpy).toHaveBeenCalledTimes(0);

      await act(async () => {
        getReactProps(expandSlider).onKeyDown(keyEvent(expandSlider, "ArrowRight"));
        getReactProps(expandSlider).onPointerDown(pointerEvent(expandSlider, 51, 0));
        getReactProps(expandSlider).onChange(changeEvent(expandSlider, "2"));
        getReactProps(expandSlider).onPointerUp(pointerEvent(expandSlider, 51, 0));
      });
      expect(resolveProjectSemanticPaint(getSemanticPaintState(), projectId).expandPx).toBe(2);
      expect(semSetItemSpy).toHaveBeenCalledTimes(1);

      // 作品切替時にアクティブドラッグ下書き破棄
      semSetItemSpy.mockClear();
      await act(async () => {
        getReactProps(gapSlider).onPointerDown(pointerEvent(gapSlider, 52, 0));
        getReactProps(gapSlider).onChange(changeEvent(gapSlider, "5"));
      });
      await mountSemantic("sem-p2", "sem-l2", false);
      expect(harness.container.findByTestId("semantic-paint-gap-value")?.textContent).toBe("3px");
      expect(semSetItemSpy).toHaveBeenCalledTimes(0);
      await mountSemantic(projectId, layerId, false);
    }

    // 1. 全 5 入力欄で IME 中 Enter/Escape が伝播せず・blur せず、非変換 Escape が値保持 blur + 伝播停止、通常 Enter も伝播停止
    const textInputIds = [
      "semantic-add-group-input",
      "semantic-add-part-input",
      "semantic-cut-override-label",
      "semantic-setting-doc-input",
      "semantic-setting-rev-input",
    ] as const;

    for (const id of textInputIds) {
      const input = harness.container.findByTestId(id);
      expect(input, `missing ${id}`).not.toBeNull();
      if (!input) continue;

      parentKeySpy.mockClear();
      input.focus();
      const origValue = input.value;
      const imeEnter = keyEvent(input, "Enter", { isComposing: true });
      const imeEsc = keyEvent(input, "Escape", { keyCode: 229 });
      await act(async () => {
        getReactProps(input).onKeyDown(imeEnter);
        getReactProps(input).onKeyDown(imeEsc);
      });
      expect(harness.document.activeElement).toBe(input);
      expect(imeEnter.stopPropagation).toHaveBeenCalled();
      expect(imeEsc.stopPropagation).toHaveBeenCalled();
      expect(parentKeySpy).toHaveBeenCalledTimes(0);

      const plainEsc = keyEvent(input, "Escape");
      const plainEnter = keyEvent(input, "Enter");
      await act(async () => {
        getReactProps(input).onKeyDown(plainEnter);
        getReactProps(input).onKeyDown(plainEsc);
      });
      expect(plainEnter.stopPropagation).toHaveBeenCalled();
      expect(harness.document.activeElement).not.toBe(input);
      expect(input.value).toBe(origValue);
      expect(plainEsc.stopPropagation).toHaveBeenCalled();
      expect(plainEsc.preventDefault).toHaveBeenCalled();
    }

    // 2. 空の設定資料名で「採用版を紐づけ」→ 誤解除せず role="alert" 表示、再入力・復元でクリア、同一資料名＋空白リビジョン正規化抑止
    const docInput = harness.container.findByTestId("semantic-setting-doc-input");
    const revInput = harness.container.findByTestId("semantic-setting-rev-input");
    const linkBtn = harness.container.findByTestId("semantic-setting-link-btn");
    const notice = harness.container.findByTestId("semantic-paint-status-notice");
    expect(docInput && revInput && linkBtn && notice).toBeTruthy();
    if (!docInput || !revInput || !linkBtn || !notice) return;

    await act(async () => {
      getReactProps(docInput).onChange(changeEvent(docInput, "   "));
    });
    await act(async () => {
      clickEl(linkBtn);
    });
    expect(
      resolveProjectSemanticPaint(getSemanticPaintState(), projectId).palette.settingDocTitle,
    ).toBe("第1話 色指定書");
    expect(notice.getAttribute("role")).toBe("alert");
    expect(notice.textContent).toContain("設定資料名を入力してください");

    // 同一プロジェクト再レンダーで入力中の下書きが勝手に消えない
    await mountSemantic(projectId, layerId, false);
    expect(docInput.value).toBe("   ");

    // 元の資料名へ戻してリンク → 既存 alert が消え、空白リビジョンは "採用版 v1" へ正規化
    await act(async () => {
      getReactProps(docInput).onChange(changeEvent(docInput, "第1話 色指定書"));
      getReactProps(revInput).onChange(changeEvent(revInput, "   "));
    });
    await act(async () => {
      clickEl(linkBtn);
    });
    expect(
      resolveProjectSemanticPaint(getSemanticPaintState(), projectId).palette.settingRevision,
    ).toBe("採用版 v1");
    expect(revInput.value).toBe("採用版 v1");
    expect(notice.getAttribute("role")).toBe("status");

    // 通常の追加成功で status 通知 → 別色見本切替で status 通知が消えて「選択中: ...」へ戻る（Blocking #2 回帰防止）
    await act(async () => {
      const addBtn = harness.container.findByTestId("semantic-add-swatch-btn");
      if (addBtn) clickEl(addBtn);
    });
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.textContent).toContain("を追加しました");
    await act(async () => {
      const origSel = harness.container.findByTestId(`semantic-swatch-select-${activeColorId}`);
      if (origSel) clickEl(origSel);
    });
    expect(notice.textContent).toContain("選択中:");

    // 塗り残し検査失敗（layerId=null）→ role="alert" → 戻して検査候補除外 → role="status" 復帰
    await mountSemantic(projectId, null, false);
    await act(async () => {
      const runBtn = harness.container.findByTestId("semantic-inspect-run-btn");
      if (runBtn) {
        getReactProps(runBtn).onClick();
      }
    });
    expect(
      harness.container.findByTestId("semantic-paint-status-notice")?.getAttribute("role"),
    ).toBe("alert");
    await mountSemantic(projectId, layerId, false);
    await act(async () => {
      const excludeBtn = harness.container.findByTestId("semantic-inspect-exclude-btn");
      if (excludeBtn) clickEl(excludeBtn);
    });
    expect(
      harness.container.findByTestId("semantic-paint-status-notice")?.getAttribute("role"),
    ).toBe("status");

    // 3. 作品切替時に notice と設定資料下書きがリセット/同期される
    await mountSemantic("sem-p2", "sem-l2", false);
    expect(harness.container.findByTestId("semantic-setting-doc-input")?.value).toBe(
      "第1話 キャラクター色指定",
    );
    expect(
      harness.container.findByTestId("semantic-paint-status-notice")?.getAttribute("role"),
    ).toBe("status");

    // 4. 条件付き補助ボタン 6 箇所を含む disabled={true} 遮断確認（個別色を持つ元の色見本と 2 件以上の検査候補を確保）
    await act(async () => {
      semanticPaintActions.setActiveColorId(activeColorId, projectId);
      semanticPaintActions.runUnpaintedInspection(
        { layerId, sourceRgba: sampleData, width: 80, height: 72, gapClosePx: 2 },
        projectId,
      );
    });
    expect(getSemanticPaintState().inspection.candidates.length).toBeGreaterThanOrEqual(2);
    await mountSemantic(projectId, layerId, true);
    expect(harness.container.findByTestId("semantic-cut-override-hex")?.value).toBe("#884422");
    expect(harness.container.findByTestId("semantic-cut-override-label")?.value).toBe("夕景用");
    const mustBeDisabled = [
      `semantic-group-filter-すべて`,
      `semantic-swatch-select-${activeColorId}`,
      "semantic-inspect-close-btn",
      "semantic-inspect-prev-btn",
      "semantic-inspect-next-btn",
      "semantic-cut-override-clear-btn",
    ];
    for (const tid of mustBeDisabled) {
      const btn = harness.container.findByTestId(tid);
      expect(btn, `expected ${tid} in DOM`).not.toBeNull();
      expect(btn?.disabled || btn?.hasAttribute("disabled"), `${tid} must be disabled`).toBe(true);
    }

    // bucketPaintActive 中もボタンが disabled になる
    await act(async () => {
      semanticPaintActions.setBucketPaintActive(true);
    });
    await mountSemantic(projectId, layerId, true);
    expect(harness.container.findByTestId("semantic-paint-bucket-toggle")?.disabled).toBe(true);

    // 5. 無効 → 有効復帰で再び操作可能
    await mountSemantic(projectId, layerId, false);
    expect(harness.container.findByTestId("semantic-inspect-close-btn")?.disabled).toBe(false);
    expect(harness.container.findByTestId("semantic-cut-override-clear-btn")?.disabled).toBe(false);
  });

  it("シナリオ 4B: 全 6 パネルの 10px 以上・不透明無効トークン・ベース border 予約・透過ラッパー禁止・併用禁止配色ゼロ・明暗コントラストを維持する", () => {
    for (const rel of TARGET_PANEL_FILES) {
      const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
      const classes = [
        ...Array.from(src.matchAll(/className="([^"]+)"/g), (m) => m[1]),
        ...Array.from(src.matchAll(/className=\{`([\s\S]*?)`\}/g), (m) => m[1]),
      ];
      for (const cls of classes) {
        expect(cls, `${rel} sub-10px`).not.toMatch(/text-\[(?:[6-9](?:\.\d+)?px)\]/);
        expect(cls, `${rel} disabled:opacity<100`).not.toMatch(/disabled:opacity-(?!100\b)\S+/);
        expect(cls, `${rel} opacity wrapper`).not.toMatch(
          /\bopacity-(?:30|40|45|50|60|70|80|95)\b/,
        );
        expect(cls, `${rel} accent-focus/20`).not.toContain("bg-[var(--accent-focus)]/20");
        expect(cls, `${rel} accent-focus/25`).not.toContain("bg-[var(--accent-focus)]/25");
        if (/disabled:border-/.test(cls)) {
          const flat = cls.replace(/\$\{[\s\S]*?\}/g, " ").replace(/\s+/g, " ");
          expect(flat, `${rel} missing base border: ${flat}`).toMatch(/(?:^|\s)border(?:\s|$)/);
        }
      }
    }

    // 既存契約スナップショット：TextWarpTelopPanel 単一「リセット」、PhotoDetailDehazePanel disabled track fill
    const telopHtml = renderToStaticMarkup(
      createElement(TextWarpTelopPanel, {
        config: createDefaultTextWarpTelopConfig(),
        disabled: true,
        onChange: () => {},
      }),
    );
    expect(telopHtml.match(/>リセット</g) ?? []).toHaveLength(1);
    const dehazeHtml = renderToStaticMarkup(
      createElement(PhotoDetailDehazePanel, {
        spec: createDefaultPhotoDetailDehazeSpec(),
        disabled: true,
        onUpdateParams: () => {},
        onApplyPreset: () => {},
        onToggleEnabled: () => {},
        onToggleShowBeforeOriginal: () => {},
        onReset: () => {},
      }),
    );
    expect(dehazeHtml).toContain("bg-[var(--select-fg-disabled)]");
    expect(
      renderToStaticMarkup(
        createElement(GroundReflectionPanel, {
          config: createDefaultGroundReflectionConfig(),
          disabled: true,
          onChange: () => {},
        }),
      ),
    ).toContain("disabled:opacity-100");
  });
});
