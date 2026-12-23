import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioAutomationEnvelopePanel } from "../features/audio/AudioAutomationEnvelopePanel";
import { AudioSpatialPitchPanel } from "../features/audio/AudioSpatialPitchPanel";
import { AudioSpectrumPhasePanel } from "../features/audio/AudioSpectrumPhasePanel";
import { createDefaultFairlightChain } from "../features/audio/audioDspTypes";
import { audioSpatialPresetActions } from "../features/audio/audioSpatialPresetStore";
import { FairlightMixerConsole } from "../features/audio/FairlightMixerConsole";
import {
  createDefaultFairlightMixerState,
  type FairlightMixerState,
} from "../features/audio/fairlightMixerModel";
import { LoudnessMasteringPanel } from "../features/audio/LoudnessMasteringPanel";
import { VoiceCleanupPanel } from "../features/audio/VoiceCleanupPanel";
import { voiceCleanupPresetActions } from "../features/audio/voiceCleanupPresetStore";
import { voiceCleanupActions } from "../features/audio/voiceCleanupStore";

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
  set nodeValue(v: string) {
    this.data = String(v);
  }
  get nodeValue(): string {
    return this.data;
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
  selected = false;
  defaultSelected = false;
  selectedIndex = 0;
  disabled = false;
  open = false;
  tabIndex = 0;
  isContentEditable = false;
  blurredCount = 0;
  rect: { left: number; top: number; width: number; height: number } = {
    left: 0,
    top: 0,
    width: 400,
    height: 200,
  };
  captureThrows = false;
  private capturedPointers = new Set<number>();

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
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  getBoundingClientRect() {
    return this.rect;
  }
  setPointerCapture(pointerId: number): void {
    if (this.captureThrows) throw new Error("capture failed");
    this.capturedPointers.add(pointerId);
  }
  hasPointerCapture(pointerId: number): boolean {
    return this.capturedPointers.has(pointerId);
  }
  releasePointerCapture(pointerId: number): void {
    if (this.captureThrows) throw new Error("release failed");
    this.capturedPointers.delete(pointerId);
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

interface DomHarness {
  window: Record<string, unknown>;
  document: TestDocument;
  container: TestElement;
  dispatchWindow: (
    type: string,
    ev: Record<string, unknown>,
  ) => {
    preventDefault: ReturnType<typeof vi.fn>;
    stopPropagation: ReturnType<typeof vi.fn>;
  };
  render: (el: ReturnType<typeof createElement>) => Promise<void>;
  unmount: () => Promise<void>;
  cleanup: () => void;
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
    HTMLElement: TestElement,
    HTMLIFrameElement: TestIFrameElement,
    SVGElement: TestElement,
    Element: TestElement,
    Node: TestNode,
  };
  const mockDocument = new TestDocument(mockWindow);
  mockWindow.document = mockDocument;
  mockWindow.window = mockWindow;
  const container = mockDocument.createElement("div");
  mockDocument.body.appendChild(container);

  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
    HTMLIFrameElement: (globalThis as Record<string, unknown>).HTMLIFrameElement,
    SVGElement: (globalThis as Record<string, unknown>).SVGElement,
    Element: (globalThis as Record<string, unknown>).Element,
    Node: (globalThis as Record<string, unknown>).Node,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
  };

  (globalThis as Record<string, unknown>).window = mockWindow;
  (globalThis as Record<string, unknown>).document = mockDocument;
  (globalThis as Record<string, unknown>).HTMLElement = TestElement;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = TestIFrameElement;
  (globalThis as Record<string, unknown>).SVGElement = TestElement;
  (globalThis as Record<string, unknown>).Element = TestElement;
  (globalThis as Record<string, unknown>).Node = TestNode;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  let root: Root | null = createRoot(container as unknown as Element);

  return {
    window: mockWindow,
    document: mockDocument,
    container,
    dispatchWindow(type, ev) {
      const preventDefault = vi.fn();
      const stopPropagation = vi.fn();
      const fullEv = {
        preventDefault,
        stopPropagation,
        stopImmediatePropagation: stopPropagation,
        ...ev,
      };
      for (const entry of [...(windowListeners.get(type) ?? [])]) {
        if (entry.capture) entry.fn(fullEv);
      }
      for (const entry of [...(windowListeners.get(type) ?? [])]) {
        if (!entry.capture) entry.fn(fullEv);
      }
      return { preventDefault, stopPropagation };
    },
    async render(el) {
      if (!root) root = createRoot(container as unknown as Element);
      await act(async () => {
        root?.render(el);
      });
    },
    async unmount() {
      if (!root) return;
      const prev = root;
      root = null;
      await act(async () => {
        prev.unmount();
      });
    },
    cleanup() {
      (globalThis as Record<string, unknown>).window = prevGlobals.window;
      (globalThis as Record<string, unknown>).document = prevGlobals.document;
      (globalThis as Record<string, unknown>).HTMLElement = prevGlobals.HTMLElement;
      (globalThis as Record<string, unknown>).HTMLIFrameElement = prevGlobals.HTMLIFrameElement;
      (globalThis as Record<string, unknown>).SVGElement = prevGlobals.SVGElement;
      (globalThis as Record<string, unknown>).Element = prevGlobals.Element;
      (globalThis as Record<string, unknown>).Node = prevGlobals.Node;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT =
        prevGlobals.IS_REACT_ACT_ENVIRONMENT;
    },
  };
}

function makePointerEvent(currentTarget: TestElement, overrides: Record<string, unknown> = {}) {
  return {
    button: 0,
    pointerId: 1,
    clientX: 100,
    clientY: 100,
    target: currentTarget,
    currentTarget,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides,
  };
}

function makeKeyEvent(currentTarget: TestElement, overrides: Record<string, unknown> = {}) {
  return {
    key: "Escape",
    keyCode: 27,
    isComposing: false,
    nativeEvent: { isComposing: false, keyCode: 27 },
    currentTarget,
    target: currentTarget,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides,
  };
}

describe("Issue #768: Fairlight 音声 6 パネルの直接操作・IME・非同期・明暗視認性・狭幅品質保証", () => {
  let harness: DomHarness | null = null;

  beforeEach(() => {
    voiceCleanupActions.resetStoreForTests(true);
    voiceCleanupPresetActions.resetStoreForTests(true);
    audioSpatialPresetActions.resetAllForTests();
  });

  afterEach(async () => {
    if (harness) {
      await harness.unmount();
      harness.cleanup();
      harness = null;
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("シナリオ 1: ミキサーコンソールのフェーダー／パン／スライダーがドラフト追従・解放時 1 回確定・Escape 復元 0 コミット・同値 0 コミット・不透明無効を守る", async () => {
    const h = createDomHarness();
    harness = h;
    const initial: FairlightMixerState = createDefaultFairlightMixerState();
    const trackId = initial.tracks[0].id;
    const changes: FairlightMixerState[] = [];

    await h.render(
      createElement(FairlightMixerConsole, {
        state: initial,
        onChange: (next) => changes.push(next),
      }),
    );

    const fader = h.container.findByTestId(`mixer-fader-${trackId}`);
    if (!fader) throw new Error("fader missing");
    fader.rect = { left: 0, top: 0, width: 28, height: 200 };
    fader.captureThrows = true;

    // すでに 0 dB の状態でダブルクリック・0 キー -> 0 コミット
    await act(async () => {
      getReactProps(fader).onDoubleClick({});
      getReactProps(fader).onKeyDown(makeKeyEvent(fader, { key: "0", keyCode: 48 }));
    });
    expect(changes).toHaveLength(0);

    // 右クリックは無視
    await act(async () => {
      getReactProps(fader).onPointerDown(makePointerEvent(fader, { button: 2, clientY: 160 }));
      getReactProps(fader).onPointerMove(makePointerEvent(fader, { pointerId: 1, clientY: 180 }));
      getReactProps(fader).onPointerUp(makePointerEvent(fader, { pointerId: 1, clientY: 180 }));
    });
    expect(changes).toHaveLength(0);

    // ドラッグ中はドラフト更新のみで onChange 0 回、Escape 取消後も 0 回で元値へ戻る
    await act(async () => {
      getReactProps(fader).onPointerDown(makePointerEvent(fader, { pointerId: 7, clientY: 50 }));
      getReactProps(fader).onPointerMove(makePointerEvent(fader, { pointerId: 7, clientY: 150 }));
      // 別 pointerId の release は無視
      getReactProps(fader).onPointerUp(makePointerEvent(fader, { pointerId: 99, clientY: 150 }));
    });
    expect(changes).toHaveLength(0);
    expect(Number(fader.getAttribute("data-gain-db"))).not.toBe(0);

    await act(async () => {
      h.dispatchWindow("keydown", { key: "Escape", keyCode: 27 });
    });
    expect(changes).toHaveLength(0);
    expect(Number(fader.getAttribute("data-gain-db"))).toBe(0);

    // 取消後の再ドラッグ -> captureThrows=true 環境で window pointermove / pointerup フォールバックが 1 回だけ確定
    await act(async () => {
      getReactProps(fader).onPointerDown(makePointerEvent(fader, { pointerId: 8, clientY: 50 }));
      h.dispatchWindow("pointermove", { pointerId: 8, clientY: 120 });
      h.dispatchWindow("pointerup", { pointerId: 8, clientY: 120 });
    });
    expect(changes).toHaveLength(1);
    expect(changes[0].tracks[0].gainDb).toBeLessThan(0);

    // captureThrows=true 環境での window pointercancel -> 0 コミット復元
    changes.length = 0;
    await act(async () => {
      getReactProps(fader).onPointerDown(makePointerEvent(fader, { pointerId: 9, clientY: 50 }));
      h.dispatchWindow("pointermove", { pointerId: 9, clientY: 160 });
      h.dispatchWindow("pointercancel", { pointerId: 9, clientY: 160 });
    });
    expect(changes).toHaveLength(0);

    // パンダイヤルの Escape キャンセル & 0 時ダブルクリック 0 コミット
    changes.length = 0;
    const panDial = h.container.findByTestId(`mixer-pan-dial-${trackId}`);
    if (!panDial) throw new Error("pan dial missing");
    await act(async () => {
      getReactProps(panDial).onDoubleClick({});
      getReactProps(panDial).onPointerDown(
        makePointerEvent(panDial, { pointerId: 2, clientX: 50, clientY: 50 }),
      );
      getReactProps(panDial).onPointerMove(
        makePointerEvent(panDial, { pointerId: 2, clientX: 110, clientY: 50 }),
      );
    });
    expect(changes).toHaveLength(0);
    await act(async () => {
      h.dispatchWindow("blur", {});
    });
    expect(changes).toHaveLength(0);
    expect(Number(panDial.getAttribute("data-pan-value"))).toBe(0);

    // 送信量・ダッキングスライダーがドラフト制御＋Escape で後続 change 抑止
    const duckDepth = h.container.findByTestId("fairlight-mixer-ducking-depth");
    if (!duckDepth) throw new Error("duck depth slider missing");
    await act(async () => {
      getReactProps(duckDepth).onPointerDown(makePointerEvent(duckDepth, { pointerId: 3 }));
      getReactProps(duckDepth).onChange({ target: { value: "20" } });
    });
    expect(changes).toHaveLength(0);
    await act(async () => {
      h.dispatchWindow("keydown", { key: "Escape", keyCode: 27 });
      getReactProps(duckDepth).onChange({ target: { value: "22" } });
    });
    expect(changes).toHaveLength(0);

    // 不透明無効トークン & opacity-50 / opacity-80 除去
    const mixerHtml = renderToStaticMarkup(
      createElement(FairlightMixerConsole, { state: initial }),
    );
    expect(mixerHtml).not.toContain("opacity-50");
    expect(mixerHtml).not.toContain("opacity-80");
    expect(mixerHtml).toContain("disabled:opacity-100");
  });

  it("シナリオ 2: 音量オートメーションの点ドラッグが最新座標で 1 回確定・pointercancel/Escape/disabled 遷移で 0 コミット復元・捕捉例外耐性・IME 保護を満たす", async () => {
    const h = createDomHarness();
    harness = h;
    const volumeChanges: Array<{
      points: Array<{ id: string; timeMs: number; gainDb: number }>;
      enabled: boolean;
      immediate?: boolean;
    }> = [];
    const initialPoints = [
      { id: "p1", timeMs: 0, gainDb: 0 },
      { id: "p2", timeMs: 5_000, gainDb: 0 },
      { id: "p3", timeMs: 10_000, gainDb: 0 },
    ];

    const renderPanel = (disabled = false) =>
      h.render(
        createElement(AudioAutomationEnvelopePanel, {
          durationMs: 10_000,
          volumeEnabled: true,
          volumePoints: initialPoints,
          disabled,
          onVolumeChange: (points, enabled, meta) => {
            volumeChanges.push({ points, enabled, immediate: meta?.immediate });
          },
        }),
      );

    await renderPanel(false);
    const svg = harness.container.findByTestId("fairlight-automation-svg");
    const pt2Group = harness.container.findAll(
      (el) => el.getAttribute("data-automation-point-id") === "p2",
    )[0];
    if (!svg || !pt2Group) throw new Error("automation svg or point missing");
    svg.rect = { left: 0, top: 0, width: 560, height: 156 };
    svg.captureThrows = true;

    // 移動なしクリック（選択のみ）-> 0 コミット
    await act(async () => {
      getReactProps(pt2Group).onPointerDown(
        makePointerEvent(pt2Group, { pointerId: 10, clientX: 280, clientY: 40 }),
      );
      getReactProps(svg).onPointerUp(
        makePointerEvent(svg, { pointerId: 10, clientX: 280, clientY: 40 }),
      );
    });
    expect(volumeChanges).toHaveLength(0);

    // 連続移動後に pointercancel -> 確定せず 0 コミット
    await act(async () => {
      getReactProps(pt2Group).onPointerDown(
        makePointerEvent(pt2Group, { pointerId: 11, clientX: 280, clientY: 40 }),
      );
      getReactProps(svg).onPointerMove(
        makePointerEvent(svg, { pointerId: 11, clientX: 350, clientY: 90 }),
      );
      getReactProps(svg).onPointerCancel(
        makePointerEvent(svg, { pointerId: 11, clientX: 350, clientY: 90 }),
      );
    });
    expect(volumeChanges).toHaveLength(0);

    // 連続移動 -> captureThrows=true 環境でも window フォールバックの最新座標で 1 回確定（古い値にならない）
    await act(async () => {
      getReactProps(pt2Group).onPointerDown(
        makePointerEvent(pt2Group, { pointerId: 12, clientX: 280, clientY: 40 }),
      );
      h.dispatchWindow("pointermove", { pointerId: 12, clientX: 300, clientY: 80 });
      h.dispatchWindow("pointermove", { pointerId: 12, clientX: 400, clientY: 120 });
      h.dispatchWindow("pointerup", { pointerId: 12, clientX: 400, clientY: 120 });
    });
    expect(volumeChanges).toHaveLength(1);
    expect(volumeChanges[0].immediate).toBe(true);
    const movedP2 = volumeChanges[0].points.find((p) => p.id === "p2");
    expect(movedP2).toBeDefined();
    expect(movedP2?.timeMs).toBeGreaterThan(6_000);
    expect(movedP2?.gainDb).toBeLessThan(-10);

    // ドラッグ中に disabled へ遷移 -> 0 コミットで解除
    volumeChanges.length = 0;
    await act(async () => {
      getReactProps(pt2Group).onPointerDown(
        makePointerEvent(pt2Group, { pointerId: 13, clientX: 280, clientY: 40 }),
      );
      getReactProps(svg).onPointerMove(
        makePointerEvent(svg, { pointerId: 13, clientX: 350, clientY: 100 }),
      );
    });
    await renderPanel(true);
    await act(async () => {
      getReactProps(svg).onPointerUp(
        makePointerEvent(svg, { pointerId: 13, clientX: 350, clientY: 100 }),
      );
    });
    expect(volumeChanges).toHaveLength(0);

    // 右クリック・NaN 座標の空領域クリック -> 0 コミット
    await renderPanel(false);
    await act(async () => {
      getReactProps(svg).onPointerDown(
        makePointerEvent(svg, { button: 2, clientX: 150, clientY: 60 }),
      );
      getReactProps(svg).onPointerDown(
        makePointerEvent(svg, { button: 0, clientX: Number.NaN, clientY: 60 }),
      );
    });
    expect(volumeChanges).toHaveLength(0);

    // 数値入力の IME 保護 & Escape 離脱
    const timeInput = harness.container.findByTestId("automation-point-time-input");
    if (!timeInput) throw new Error("time input missing");
    const imeEsc = makeKeyEvent(timeInput, {
      key: "Escape",
      keyCode: 229,
      isComposing: true,
      nativeEvent: { isComposing: true, keyCode: 229 },
    });
    getReactProps(timeInput).onKeyDown(imeEsc);
    expect(imeEsc.preventDefault).not.toHaveBeenCalled();
    expect(imeEsc.stopPropagation).not.toHaveBeenCalled();
    expect(timeInput.blurredCount).toBe(0);

    const realEsc = makeKeyEvent(timeInput, { key: "Escape", keyCode: 27 });
    getReactProps(timeInput).onKeyDown(realEsc);
    expect(realEsc.preventDefault).toHaveBeenCalledTimes(1);
    expect(realEsc.stopPropagation).toHaveBeenCalledTimes(1);
    expect(timeInput.blurredCount).toBe(1);

    // SVG 暗面背景 & fontSize="10"
    const html = renderToStaticMarkup(
      createElement(AudioAutomationEnvelopePanel, {
        durationMs: 10_000,
        volumeEnabled: true,
        volumePoints: initialPoints,
        onVolumeChange: () => {},
      }),
    );
    expect(html).toContain('fill="var(--meter-well-bg)"');
    expect(html).not.toMatch(/font-size="[789](\.\d+)?"/);
  });

  it("シナリオ 3: スペクトラム解析・位相計の針がテーマ連動トークン・全文字 10px 以上・非有限値安全", () => {
    const chain = createDefaultFairlightChain();
    const html = renderToStaticMarkup(
      createElement(AudioSpectrumPhasePanel, {
        chain,
        defaultOpen: true,
        livePhaseResult: {
          correlation: Number.NaN,
          balanceLR: Number.POSITIVE_INFINITY,
          midEnergyDb: Number.NaN,
          sideEnergyDb: Number.NEGATIVE_INFINITY,
          monoStatus: "モノラル良好",
          isSilent: false,
        },
        liveSpectrumBands: Array.from({ length: 31 }, (_, i) => ({
          index: i,
          centerHz: 20 * 1.25 ** i,
          lowHz: 18 * 1.25 ** i,
          highHz: 22 * 1.25 ** i,
          label: `${Math.round(20 * 1.25 ** i)}`,
          normalizedX: i / 30,
          level: i === 0 ? Number.NaN : 0.25,
          levelDb: i === 0 ? Number.NaN : -24,
        })),
      }),
    );
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("Infinity");
    expect(html).toContain(
      'data-testid="phase-correlation-needle" class="absolute inset-y-0 w-[2px] -translate-x-1/2 bg-[var(--text-primary)]"',
    );
    expect(html).toContain(
      'data-testid="stereo-balance-indicator" class="absolute inset-y-0 w-[2px] -translate-x-1/2 bg-[var(--text-primary)]"',
    );
    expect(html).toContain('fill="var(--meter-well-bg)"');
    expect(html).not.toMatch(/text-\[(?:8|8\.5|9|9\.5)px\]/);
    expect(html).not.toMatch(/font-size="[789](\.\d+)?"/);
  });

  it("シナリオ 4: 空間リバーブ・エコー・音程・左右定位がドラフト取消・右クリック除外・IME 保護・クリップボード非対応エラー表示を守る", async () => {
    const h = createDomHarness();
    harness = h;
    vi.stubGlobal("navigator", { clipboard: undefined });

    const chain = createDefaultFairlightChain();
    const emitted: Array<{ chain: typeof chain; immediate?: boolean }> = [];

    await h.render(
      createElement(AudioSpatialPitchPanel, {
        chain,
        durationMs: 10_000,
        defaultOpen: true,
        defaultExchangeOpen: true,
        onChangeChain: (next, opts) => emitted.push({ chain: next, immediate: opts?.immediate }),
      }),
    );

    // 残響ミックススライダー: ドラッグ中は 0 コミット、Escape で復元 & 後続 change 抑止
    const wetSlider = h.container.findByTestId("spatial-reverb-wet-slider");
    if (!wetSlider) throw new Error("reverb wet slider missing");
    await act(async () => {
      getReactProps(wetSlider).onPointerDown(makePointerEvent(wetSlider, { pointerId: 4 }));
      getReactProps(wetSlider).onChange({ target: { value: "75" } });
    });
    expect(emitted).toHaveLength(0);
    await act(async () => {
      h.dispatchWindow("keydown", { key: "Escape", keyCode: 27 });
      getReactProps(wetSlider).onChange({ target: { value: "80" } });
    });
    expect(emitted).toHaveLength(0);

    // disabled 遷移時の後続 change 抑止 & emit ガード -> 0 コミット
    await act(async () => {
      getReactProps(wetSlider).onPointerDown(makePointerEvent(wetSlider, { pointerId: 5 }));
      getReactProps(wetSlider).onChange({ target: { value: "68" } });
    });
    await h.render(
      createElement(AudioSpatialPitchPanel, {
        chain,
        durationMs: 10_000,
        disabled: true,
        defaultOpen: true,
        defaultExchangeOpen: true,
        onChangeChain: (next, opts) => emitted.push({ chain: next, immediate: opts?.immediate }),
      }),
    );
    await act(async () => {
      getReactProps(wetSlider).onChange({ target: { value: "90" } });
      getReactProps(wetSlider).onPointerUp(makePointerEvent(wetSlider, { pointerId: 5 }));
    });
    expect(emitted).toHaveLength(0);

    // pan SVG の右クリック & NaN 座標は 0 コミット (disabled 復帰)
    await h.render(
      createElement(AudioSpatialPitchPanel, {
        chain,
        durationMs: 10_000,
        defaultOpen: true,
        defaultExchangeOpen: true,
        onChangeChain: (next, opts) => emitted.push({ chain: next, immediate: opts?.immediate }),
      }),
    );
    const panSvg = harness.container.findByTestId("spatial-pan-svg");
    if (!panSvg) throw new Error("pan svg missing");
    panSvg.rect = { left: 0, top: 0, width: 640, height: 104 };
    await act(async () => {
      getReactProps(panSvg).onPointerDown(
        makePointerEvent(panSvg, { button: 2, clientX: 200, clientY: 50 }),
      );
      getReactProps(panSvg).onPointerDown(
        makePointerEvent(panSvg, { button: 0, clientX: Number.NaN, clientY: 50 }),
      );
    });
    expect(emitted).toHaveLength(0);

    // IME 変換中（keyCode === 229）の Enter で保存されない
    const nameInput = harness.container.findByTestId("spatial-preset-name-input");
    if (!nameInput) throw new Error("spatial name input missing");
    const imeEnter = makeKeyEvent(nameInput, {
      key: "Enter",
      keyCode: 229,
      isComposing: false,
      nativeEvent: { isComposing: false, keyCode: 229 },
    });
    await act(async () => {
      getReactProps(nameInput).onKeyDown(imeEnter);
    });
    expect(imeEnter.preventDefault).not.toHaveBeenCalled();

    // 非対応クリップボードは成功扱いせず role="alert" のエラー表示
    await act(async () => {
      audioSpatialPresetActions.savePreset({
        name: "テスト空間",
        note: "",
        chain,
        durationMs: 10_000,
      });
    });
    const exportBtn = harness.container.findByTestId("spatial-export-json-btn");
    const copyBtn = harness.container.findByTestId("spatial-copy-json-btn");
    if (!exportBtn || !copyBtn) throw new Error("export/copy button missing");
    await act(async () => {
      getReactProps(exportBtn).onClick({});
    });
    await act(async () => {
      await getReactProps(copyBtn).onClick({});
    });
    const feedback = harness.container.findByTestId("spatial-exchange-feedback");
    expect(feedback?.getAttribute("role")).toBe("alert");

    // disabled 時に pan toggle / SVG へ適切なスタイル & SVG fontSize >= 10
    const disabledHtml = renderToStaticMarkup(
      createElement(AudioSpatialPitchPanel, {
        chain,
        durationMs: 10_000,
        defaultOpen: true,
        disabled: true,
        onChangeChain: () => {},
      }),
    );
    expect(disabledHtml).toContain('fill="var(--meter-well-bg)"');
    expect(disabledHtml).toContain("disabled:opacity-100");
    expect(disabledHtml).not.toMatch(/font-size="[789](\.\d+)?"/);
  });

  it("シナリオ 5: ラウドネス計器・マスタリングが複製失敗エラー表示・IME 保護・QC 余白・不透明無効・10px 以上を守る", async () => {
    harness = createDomHarness();
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn().mockRejectedValue(new Error("denied")),
      },
    });
    const chain = createDefaultFairlightChain();

    await harness.render(
      createElement(LoudnessMasteringPanel, {
        chain,
        standardId: "youtube",
        onSelectStandard: () => {},
        activeMasteringPresetId: null,
        onApplyMasteringPreset: () => {},
        abCompareMode: "mastered",
        onToggleAbCompare: () => {},
        onAutoNormalize: () => {},
      }),
    );

    const copyReportBtn = harness.container.findByTestId("loudness-report-copy-btn");
    if (!copyReportBtn) throw new Error("copy report button missing");
    await act(async () => {
      getReactProps(copyReportBtn).onClick({});
      await Promise.resolve();
      await Promise.resolve();
    });
    const notice = harness.container.findByTestId("loudness-qc-notice");
    expect(notice?.getAttribute("role")).toBe("alert");

    // IME 保護 & Escape 離脱
    const specName = harness.container.findByTestId("loudness-spec-name");
    if (!specName) throw new Error("spec name input missing");
    const imeEsc = makeKeyEvent(specName, {
      key: "Escape",
      keyCode: 229,
      isComposing: true,
      nativeEvent: { isComposing: true, keyCode: 229 },
    });
    getReactProps(specName).onKeyDown(imeEsc);
    expect(imeEsc.preventDefault).not.toHaveBeenCalled();

    const realEsc = makeKeyEvent(specName, { key: "Escape", keyCode: 27 });
    getReactProps(specName).onKeyDown(realEsc);
    expect(realEsc.stopPropagation).toHaveBeenCalledTimes(1);
    expect(specName.blurredCount).toBe(1);

    // FileReader error / 連続選択 abort 耐性
    const readers: Array<{
      abort: ReturnType<typeof vi.fn>;
      readAsText: ReturnType<typeof vi.fn>;
      onload: (() => void) | null;
      onerror: (() => void) | null;
      onabort: (() => void) | null;
      result: string | null;
    }> = [];
    vi.stubGlobal(
      "FileReader",
      class MockFileReader {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        result: string | null = null;
        abort = vi.fn(() => this.onabort?.());
        readAsText = vi.fn();
        constructor() {
          readers.push(this);
        }
      },
    );
    const fileInput = harness.container.findAll(
      (el) => el.tagName === "INPUT" && (el.type === "file" || el.getAttribute("type") === "file"),
    )[0];
    if (!fileInput) throw new Error("file input missing");
    await act(async () => {
      getReactProps(fileInput).onChange({ target: { files: [{ name: "a.json" }], value: "a" } });
      getReactProps(fileInput).onChange({ target: { files: [{ name: "b.json" }], value: "b" } });
    });
    expect(readers).toHaveLength(2);
    expect(readers[0].abort).toHaveBeenCalledTimes(1);
    await act(async () => {
      readers[1].onerror?.();
    });
    expect(harness.container.findByTestId("loudness-qc-notice")?.getAttribute("role")).toBe(
      "alert",
    );

    // 余白・不透明無効・10px 以上
    const html = renderToStaticMarkup(
      createElement(LoudnessMasteringPanel, {
        chain,
        standardId: "youtube",
        onSelectStandard: () => {},
        activeMasteringPresetId: null,
        onApplyMasteringPreset: () => {},
        abCompareMode: "mastered",
        onToggleAbCompare: () => {},
        onAutoNormalize: () => {},
      }),
    );
    expect(html).toContain('data-testid="loudness-qc-section"');
    expect(html).toContain("px-2.5 pb-2.5 pt-2");
    expect(html).not.toContain("disabled:opacity-45");
    expect(html).toContain("disabled:opacity-100");
    expect(html).not.toMatch(/text-\[(?:7\.5|8|8\.5|9|9\.5)px\]/);
  });

  it("シナリオ 6: 音声クリア化・ノイズ除去がスライダードラフト／pointercancel 復元・無変更履歴抑止・有効化区別・SVG のみ暗面を守る", async () => {
    harness = createDomHarness();
    const changes: Array<unknown> = [];

    await harness.render(
      createElement(VoiceCleanupPanel, {
        projectId: "proj-768",
        trackId: "trk-1",
        defaultOpen: true,
        onVoiceCleanupChange: (_id, next) => changes.push(next),
      }),
    );

    // 初期状態でのリセット押下は 0 コミット
    const resetBtn = harness.container.findByTestId("voice-cleanup-reset-btn");
    if (!resetBtn) throw new Error("reset button missing");
    await act(async () => {
      getReactProps(resetBtn).onClick({});
    });
    expect(changes).toHaveLength(0);

    // 未有効状態でのハム 50Hz 押下は「有効化」なので 1 回通知
    const hum50Btn = harness.container.findByTestId("voice-cleanup-hum-50hz_east_jp");
    if (!hum50Btn) throw new Error("hum 50hz btn missing");
    await act(async () => {
      getReactProps(hum50Btn).onClick({});
    });
    expect(changes).toHaveLength(1);

    // すでに有効＋同値のハム 50Hz 再押下は 0 コミット
    changes.length = 0;
    await act(async () => {
      getReactProps(hum50Btn).onClick({});
    });
    expect(changes).toHaveLength(0);

    // スライダー: ドラッグ中は 0 コミット、pointercancel で復元 0 コミット、通常解放で 1 回確定
    const isoSlider = harness.container.findByTestId("voice-cleanup-isolation-slider");
    if (!isoSlider) throw new Error("isolation slider missing");
    await act(async () => {
      getReactProps(isoSlider).onPointerDown(makePointerEvent(isoSlider, { pointerId: 21 }));
      getReactProps(isoSlider).onChange({ target: { value: "88" } });
    });
    expect(changes).toHaveLength(0);
    await act(async () => {
      getReactProps(isoSlider).onPointerCancel(makePointerEvent(isoSlider, { pointerId: 21 }));
    });
    expect(changes).toHaveLength(0);

    await act(async () => {
      getReactProps(isoSlider).onPointerDown(makePointerEvent(isoSlider, { pointerId: 22 }));
      getReactProps(isoSlider).onChange({ target: { value: "72" } });
      getReactProps(isoSlider).onPointerUp(makePointerEvent(isoSlider, { pointerId: 22 }));
    });
    expect(changes).toHaveLength(1);

    // トラック切替中のドラッグは取消・ドラフト非漏洩（0 コミット）
    changes.length = 0;
    await act(async () => {
      getReactProps(isoSlider).onPointerDown(makePointerEvent(isoSlider, { pointerId: 23 }));
      getReactProps(isoSlider).onChange({ target: { value: "95" } });
    });
    await harness.render(
      createElement(VoiceCleanupPanel, {
        projectId: "proj-768",
        trackId: "trk-2",
        defaultOpen: true,
        onVoiceCleanupChange: (_id, next) => changes.push(next),
      }),
    );
    expect(harness.container.findByTestId("voice-cleanup-isolation-value")?.textContent).not.toBe(
      "95%",
    );
    await act(async () => {
      getReactProps(isoSlider).onChange({ target: { value: "96" } });
      getReactProps(isoSlider).onPointerUp(makePointerEvent(isoSlider, { pointerId: 23 }));
    });
    expect(changes).toHaveLength(0);

    // IME 保護
    const saveName = harness.container.findByTestId("voice-cleanup-save-name-input");
    if (!saveName) throw new Error("save name missing");
    const imeEnter = makeKeyEvent(saveName, {
      key: "Enter",
      keyCode: 229,
      isComposing: true,
      nativeEvent: { isComposing: true, keyCode: 229 },
    });
    getReactProps(saveName).onKeyDown(imeEnter);
    expect(imeEnter.preventDefault).not.toHaveBeenCalled();

    // 暗面背景は SVG <rect> のみに適用され、外枠 HTML には付かない
    const html = renderToStaticMarkup(createElement(VoiceCleanupPanel, { defaultOpen: true }));
    expect(html).not.toContain("bg-[var(--meter-well-bg)]");
    expect(html).toContain('fill="var(--meter-well-bg)"');
    expect(html).not.toContain("rgba(148, 163, 184, 0.72)");
  });
});
