import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invokeTopModalEscapeHandler, registerModalEscapeHandler } from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { compoundSequenceStoreActions } from "../features/timeline/compoundSequenceStore";
import { MonitorTransformOverlay } from "../features/timeline/MonitorTransformOverlay";
import { monitorSafeZoneActions } from "../features/timeline/monitorSafeZoneStore";
import { computeSubtitleScreenBox } from "../features/timeline/monitorTransformMath";
import { SafeZoneOverlay, SafeZoneToolbar } from "../features/timeline/SafeZoneOverlay";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import { TitleTemplatesPanel } from "../features/timeline/TitleTemplatesPanel";
import { timelineEditingStoreActions } from "../features/timeline/timelineEditingMath";
import {
  BUILTIN_TITLE_TEMPLATES,
  type TitleTemplateDefinition,
} from "../features/timeline/titleTemplatesEngine";
import type {
  SubtitleCueDto,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

// ---------------------------------------------------------------------------
// Minimal real DOM harness for React 19 createRoot() (no dist/assets needed)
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
    if (idx >= 0) this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  addEventListener(type: string, fn: AnyListener, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: AnyListener, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const next = list.filter((e) => !(e.fn === fn && e.capture === capture));
    if (next.length === 0) this.listeners.delete(type);
    else this.listeners.set(type, next);
  }
  dispatchEvent(ev: Record<string, unknown>): boolean {
    const type = String(ev.type ?? "");
    const event = {
      bubbles: true,
      cancelable: true,
      defaultPrevented: false,
      target: this,
      currentTarget: this,
      stopPropagation() {
        (this as Record<string, unknown>).__stopped = true;
      },
      stopImmediatePropagation() {
        (this as Record<string, unknown>).__stopped = true;
        (this as Record<string, unknown>).__stoppedImmediate = true;
      },
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...ev,
    } as Record<string, unknown>;
    const path: HarnessNode[] = [];
    let cur: HarnessNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    for (let i = path.length - 1; i >= 0; i--) {
      event.currentTarget = path[i];
      for (const l of [...(path[i].listeners.get(type) ?? [])]) {
        if (!l.capture) continue;
        l.fn.call(path[i], event);
        if (event.__stoppedImmediate) return !event.defaultPrevented;
      }
      if (event.__stopped) return !event.defaultPrevented;
    }
    for (let i = 0; i < path.length; i++) {
      event.currentTarget = path[i];
      for (const l of [...(path[i].listeners.get(type) ?? [])]) {
        if (l.capture) continue;
        l.fn.call(path[i], event);
        if (event.__stoppedImmediate) return !event.defaultPrevented;
      }
      if (event.__stopped || !event.bubbles) return !event.defaultPrevented;
    }
    return !event.defaultPrevented;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(new HarnessText(v, this.ownerDocument));
  }
}

class HarnessText extends HarnessNode {
  data: string;
  constructor(data: string, doc: HarnessDocument | null) {
    super(3, "#text", doc);
    this.data = data;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = v;
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(v: string) {
    this.data = v;
  }
}

class HarnessComment extends HarnessNode {
  data: string;
  constructor(data: string, doc: HarnessDocument | null) {
    super(8, "#comment", doc);
    this.data = data;
  }
}

class HarnessElement extends HarnessNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  open = false;
  oninput: unknown = null;
  onchange: unknown = null;
  onkeydown: unknown = null;
  files: unknown[] = [];
  capturedPointers = new Set<number>();
  setPointerCaptureCalls = 0;
  releasePointerCaptureCalls = 0;

  constructor(tag: string, doc: HarnessDocument | null, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }
  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === "value") this.value = str;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
  }
  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  get options(): HarnessElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }
  get selectedOptions(): HarnessElement[] {
    return this.options.filter((opt) => opt.hasAttribute("selected") || opt.value === this.value);
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360, x: 0, y: 0 };
  }
  setPointerCapture(pointerId: number) {
    this.setPointerCaptureCalls += 1;
    this.capturedPointers.add(pointerId);
  }
  hasPointerCapture(pointerId: number) {
    return this.capturedPointers.has(pointerId);
  }
  releasePointerCapture(pointerId: number) {
    if (this.capturedPointers.delete(pointerId)) {
      this.releasePointerCaptureCalls += 1;
    }
  }
  focus() {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
    this.dispatchEvent({ type: "focusin", bubbles: true });
    this.dispatchEvent({ type: "focus", bubbles: false });
  }
  attachEvent() {}
  detachEvent() {}
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
    this.dispatchEvent({ type: "focusout", bubbles: true });
    this.dispatchEvent({ type: "blur", bubbles: false });
  }
  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click", button: 0, bubbles: true });
  }
  findAll(pred: (el: HarnessElement) => boolean): HarnessElement[] {
    const out: HarnessElement[] = [];
    const walk = (n: HarnessNode) => {
      if (n instanceof HarnessElement) {
        if (pred(n)) out.push(n);
        for (const c of n.childNodes) walk(c);
      }
    };
    walk(this);
    return out;
  }
  byTestId(id: string): HarnessElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
  requireByTestId(id: string): HarnessElement {
    const found = this.byTestId(id);
    if (!found) throw new Error(`Missing data-testid="${id}"`);
    return found;
  }
}

class HarnessDocument extends HarnessNode {
  documentElement: HarnessElement;
  head: HarnessElement;
  body: HarnessElement;
  activeElement: HarnessElement | null;
  defaultView: HarnessWindow;
  oninput: unknown = null;
  onchange: unknown = null;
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
  createElement(tag: string) {
    return new HarnessElement(tag, this);
  }
  createElementNS(ns: string, tag: string) {
    return new HarnessElement(tag, this, ns);
  }
  createTextNode(text: string) {
    return new HarnessText(text, this);
  }
  createComment(text: string) {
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
  event = undefined;
  constructor() {
    super(0, "#window", null);
    this.document = new HarnessDocument(this);
  }
  getSelection() {
    return { rangeCount: 0 };
  }
  setTimeout(fn: () => void, ms?: number) {
    return globalThis.setTimeout(fn, ms);
  }
  clearTimeout(id: ReturnType<typeof setTimeout>) {
    globalThis.clearTimeout(id);
  }
}

const origGlobals = new Map<string, PropertyDescriptor | undefined>();
const mountedRoots: Array<{ unmount: () => void }> = [];

function setGlobal(name: string, value: unknown) {
  if (!origGlobals.has(name)) {
    origGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  }
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function restoreGlobals() {
  for (const [name, desc] of origGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, name, desc);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  origGlobals.clear();
}

function mount(node: React.ReactElement) {
  const win = new HarnessWindow();
  setGlobal("window", win);
  setGlobal("document", win.document);
  setGlobal("HTMLElement", HarnessElement);
  setGlobal("SVGElement", HarnessElement);
  setGlobal("Element", HarnessElement);
  setGlobal("Node", HarnessNode);
  setGlobal("Text", HarnessText);
  setGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  let root!: Root;
  act(() => {
    root = createRoot(container as unknown as Element);
    root.render(node);
  });
  const handle = {
    window: win,
    document: win.document,
    container,
    rerender(next: React.ReactElement) {
      act(() => {
        root.render(next);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
    },
  };
  mountedRoots.push(handle);
  return handle;
}

function getReactProps(el: HarnessElement): Record<string, unknown> {
  const rec = el as unknown as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    if (k.startsWith("__reactProps$")) return rec[k] as Record<string, unknown>;
  }
  return {};
}

function callReact(el: HarnessElement, name: string, event: Record<string, unknown> = {}) {
  const fn = getReactProps(el)[name];
  let defaultPrevented = false;
  let propagationStopped = false;
  const ev: Record<string, unknown> = {
    pointerId: 1,
    button: 0,
    target: el,
    currentTarget: el,
    nativeEvent: event,
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault: () => {
      defaultPrevented = true;
    },
    stopPropagation: () => {
      propagationStopped = true;
    },
    isPropagationStopped: () => propagationStopped,
    ...event,
  };
  if (typeof fn === "function") (fn as (e: Record<string, unknown>) => unknown)(ev);
  // Mirror React 19 clearing event.currentTarget after synchronous dispatch returns
  ev.currentTarget = null;
  return { defaultPrevented, propagationStopped };
}

function setInputValue(el: HarnessElement, next: string) {
  el.value = next;
  callReact(el, "onChange", { target: el, currentTarget: el });
}

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function makeClip(overrides: Partial<TimelineClipDto_Serialize> = {}): TimelineClipDto_Serialize {
  return {
    id: "clip-1",
    name: "カットA",
    kind: "video",
    sourcePath: "/tmp/a.mp4",
    startMs: 1000,
    durationMs: 2000,
    inMs: 0,
    outMs: 2000,
    startFrame: 30,
    durationFrames: 60,
    speed: 1,
    volume: 1,
    muted: false,
    blendMode: "normal",
    transform: {
      panX: 0,
      panY: 0,
      zoom: 1,
      rotationDeg: 0,
      opacity: 1,
      cropX: 0,
      cropY: 0,
      cropWidth: 1,
      cropHeight: 1,
    },
    adjustment: {
      exposure: 0,
      contrast: 0,
      highlights: 0,
      shadows: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
    },
    effects: [],
    keyframes: [],
    transitionIn: null,
    parentClipId: null,
    anchorX: 0,
    anchorY: 0,
    compoundClipId: null,
    sceneSettingRefs: null,
    ...overrides,
  } as unknown as TimelineClipDto_Serialize;
}

function makeSubtitleCue(overrides: Partial<SubtitleCueDto> = {}): SubtitleCueDto {
  return {
    id: "cue-1",
    startMs: 0,
    endMs: 3000,
    text: "テスト字幕",
    style: {
      fontFamily: "Noto Sans JP",
      fontSize: 32,
      fontWeight: 700,
      colorHex: "#ffffff",
      outlineColorHex: "#000000",
      outlineWidth: 2,
      backgroundHex: "#111111",
      backgroundOpacity: 0.7,
      position: "bottom",
      offsetX: 0,
      offsetY: 0,
      letterSpacing: 0,
      animation: "none",
      typewriterRevealMs: null,
    },
    karaoke: null,
    ...overrides,
  };
}

function makeStudioStub(
  clips: TimelineClipDto_Serialize[],
  selectedClipId: string | null,
  overrides: Record<string, unknown> = {},
): StudioStateController {
  const timeline: TimelineSnapshotDto_Serialize = {
    projectId: "proj-939",
    fps: 30,
    totalDurationMs: 10000,
    activeMixPreset: "full_mix",
    duckingRules: [],
    tracks: [
      {
        id: "v1",
        name: "V1",
        kind: "video",
        locked: false,
        muted: false,
        visible: true,
        solo: false,
        clips,
        subtitleCues: [],
      },
    ],
  } as unknown as TimelineSnapshotDto_Serialize;
  const noop = async () => undefined;
  return {
    project: { id: "proj-939", name: "QA939", mediaPool: [] },
    timeline,
    density: "desktop",
    playheadMs: 1000,
    selectedTrackId: "v1",
    selectedClipId,
    lastError: null,
    setExportModalOpen: vi.fn(),
    setAudioMixPreset: vi.fn(noop),
    setPlayheadMs: vi.fn(),
    selectClip: vi.fn(),
    clearClipSelection: vi.fn(),
    splitClipAtPlayhead: vi.fn(noop),
    removeSelectedTimelineClip: vi.fn(noop),
    removeTimelineClip: vi.fn(noop),
    moveTimelineClip: vi.fn(noop),
    trimTimelineClip: vi.fn(noop),
    updateSelectedClipTransform: vi.fn(noop),
    updateSelectedClipAdjustment: vi.fn(noop),
    setSelectedClipTransition: vi.fn(noop),
    setClipBlendMode: vi.fn(noop),
    setClipMuted: vi.fn(noop),
    upsertDuckingRule: vi.fn(noop),
    ...overrides,
  } as unknown as StudioStateController;
}

afterEach(() => {
  while (mountedRoots.length > 0) {
    mountedRoots.pop()?.unmount();
  }
  timelineEditingStoreActions.clearClipSelection();
  monitorSafeZoneActions.setAspectMask("none");
  compoundSequenceStoreActions.exitCompoundClip();
  restoreGlobals();
  vi.restoreAllMocks();
});

describe("Issue #939: TimelineInspector / TitleTemplatesPanel / SafeZoneOverlay / MonitorTransformOverlay 品質・操作安全性", () => {
  it("シナリオ 1-1: TimelineInspector の開始コマ・表示コマ数は全角整数を1回確定し、小数・単位・指数・IME・Esc・失敗復元・stale破棄を安全に処理する", async () => {
    let rejectMove: ((err: Error) => void) | null = null;
    const moveTimelineClip = vi.fn(() => new Promise<void>((_res, rej) => (rejectMove = rej)));
    const trimTimelineClip = vi.fn(async () => undefined);
    const clip1 = makeClip({ id: "clip-1", startFrame: 30, durationFrames: 60 });
    const clip2 = makeClip({ id: "clip-2", startFrame: 90, durationFrames: 45 });
    const studio1 = makeStudioStub([clip1, clip2], "clip-1", {
      moveTimelineClip,
      trimTimelineClip,
    });
    const h = mount(createElement(TimelineInspector, { studio: studio1 }));

    const startInput = h.container.requireByTestId("inspector-clip-start-frame-input");
    const durInput = h.container.requireByTestId("inspector-clip-duration-frames-input");

    // 入力途中ではコミットされない
    act(() => {
      startInput.focus();
      setInputValue(startInput, "１");
      setInputValue(startInput, "１２");
    });
    expect(moveTimelineClip).toHaveBeenCalledTimes(0);

    // IME 変換中 Enter は無視
    act(() => {
      startInput.dispatchEvent({ type: "keydown", key: "Enter", isComposing: true });
      startInput.dispatchEvent({ type: "keydown", key: "Enter", keyCode: 229 });
      startInput.dispatchEvent({ type: "keydown", key: "Enter", repeat: true });
    });
    expect(moveTimelineClip).toHaveBeenCalledTimes(0);

    // 小数・単位・指数・非数値は拒否して元値 30 へ戻る
    for (const bad of ["1.5", "１．５", "50px", "1e2", "abc", ""]) {
      act(() => {
        callReact(startInput, "onFocus");
        setInputValue(startInput, bad);
      });
      act(() => {
        callReact(startInput, "onBlur");
      });
      expect(startInput.value).toBe("30");
    }
    expect(moveTimelineClip).toHaveBeenCalledTimes(0);

    // Esc 取消は外枠モーダル Esc を先取りし、React 19 の currentTarget=null 化後もクラッシュせず、直後 blur でも誤コミットしない
    const outerModalEscape = vi.fn();
    const unregOuter = registerModalEscapeHandler(outerModalEscape);
    try {
      act(() => {
        callReact(startInput, "onFocus");
        setInputValue(startInput, "77");
      });
      act(() => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(outerModalEscape).toHaveBeenCalledTimes(0);
      act(() => {
        callReact(startInput, "onBlur");
      });
      expect(startInput.value).toBe("30");
      expect(moveTimelineClip).toHaveBeenCalledTimes(0);
    } finally {
      unregOuter();
    }

    // 正常な全角整数 Enter→Blur は 1 回だけ確定する
    act(() => {
      callReact(durInput, "onFocus");
      setInputValue(durInput, "４５");
    });
    act(() => {
      callReact(durInput, "onKeyDown", { key: "Enter" });
      callReact(durInput, "onBlur");
    });
    expect(trimTimelineClip).toHaveBeenCalledTimes(1);
    expect(trimTimelineClip).toHaveBeenCalledWith("v1", "clip-1", {
      startFrame: 30,
      durationFrames: 45,
    });

    // 負値クランプ（開始コマ -5 -> 0）、さらに reject 時は元値 30 復元 & role="alert"
    act(() => {
      callReact(startInput, "onFocus");
      setInputValue(startInput, "－５");
    });
    act(() => {
      callReact(startInput, "onKeyDown", { key: "Enter" });
    });
    expect(moveTimelineClip).toHaveBeenCalledTimes(1);
    expect(moveTimelineClip).toHaveBeenCalledWith("v1", "clip-1", "v1", 0, 0);

    await act(async () => {
      rejectMove?.(new Error("boom"));
      await Promise.resolve();
    });
    expect(startInput.value).toBe("30");
    expect(h.container.byTestId("inspector-clip-frame-error")?.getAttribute("role")).toBe("alert");

    // stale rejection after clip switch must NOT leak onto clip-2
    act(() => {
      callReact(startInput, "onFocus");
      setInputValue(startInput, "55");
    });
    act(() => {
      callReact(startInput, "onKeyDown", { key: "Enter" });
    });
    const studio2 = makeStudioStub([clip1, clip2], "clip-2", {
      moveTimelineClip,
      trimTimelineClip,
    });
    h.rerender(createElement(TimelineInspector, { studio: studio2 }));
    expect(h.container.byTestId("inspector-clip-frame-error")).toBeNull();
    await act(async () => {
      rejectMove?.(new Error("stale"));
      await Promise.resolve();
    });
    expect(h.container.byTestId("inspector-clip-frame-error")).toBeNull();
    expect(h.container.byTestId("inspector-clip-start-frame-input")?.value).toBe("90");
  });

  it("シナリオ 1-2: TitleTemplatesPanel の表示時間・文字送り完了時間は厳密整数のみ受理し、範囲クランプ・Enter->Blur単一確定・Esc復元する", () => {
    const h = mount(
      createElement(TitleTemplatesPanel, {
        storage: makeMemoryStorage(),
        initialOverrides: { animationIn: "typewriter" },
      }),
    );
    const durInput = h.container.requireByTestId("title-input-duration-ms");
    const twInput = h.container.requireByTestId("title-input-typewriter-reveal-ms");

    // 不正値（小数・単位・指数）は拒否し元の表示時間を維持
    const initialDur = durInput.value;
    for (const bad of ["1.5", "１．５", "3000ms", "1e3", "xyz", ""]) {
      act(() => {
        callReact(durInput, "onFocus");
        setInputValue(durInput, bad);
      });
      act(() => {
        callReact(durInput, "onBlur");
      });
      expect(durInput.value).toBe(initialDur);
    }

    // 範囲外 200 -> 300 へクランプ同期
    act(() => {
      callReact(durInput, "onFocus");
      setInputValue(durInput, "２００");
    });
    act(() => {
      callReact(durInput, "onKeyDown", { key: "Enter" });
      callReact(durInput, "onBlur");
    });
    expect(durInput.value).toBe("300");

    // 正常全角 5000
    act(() => {
      callReact(durInput, "onFocus");
      setInputValue(durInput, "５０００");
    });
    act(() => {
      callReact(durInput, "onKeyDown", { key: "Enter" });
    });
    expect(durInput.value).toBe("5000");

    // Escape で 5000 のまま
    act(() => {
      callReact(durInput, "onFocus");
      setInputValue(durInput, "9000");
    });
    act(() => {
      callReact(durInput, "onKeyDown", { key: "Escape" });
      callReact(durInput, "onBlur");
    });
    expect(durInput.value).toBe("5000");

    // 文字送り完了時間：空欄=自動、全角整数、上限超過クランプ
    act(() => {
      callReact(twInput, "onFocus");
      setInputValue(twInput, "８０００");
    });
    act(() => {
      callReact(twInput, "onBlur");
    });
    expect(twInput.value).toBe("5000");
    // 文字送り完了時間を 3000ms にしてから表示時間を 1000ms へ縮小 → 互換警告 & 挿入ボタン無効化
    act(() => {
      callReact(twInput, "onFocus");
      setInputValue(twInput, "３０００");
      callReact(twInput, "onBlur");
    });
    expect(twInput.value).toBe("3000");
    act(() => {
      callReact(durInput, "onFocus");
      setInputValue(durInput, "１０００");
      callReact(durInput, "onKeyDown", { key: "Enter" });
    });
    expect(durInput.value).toBe("1000");
    expect(h.container.byTestId("title-animation-compatibility-notice")).not.toBeNull();
    expect(h.container.requireByTestId("title-insert-button").disabled).toBe(true);

    // テンプレート切替時は未確定ドラフトを破棄して新テンプレートの値へリセットされる
    act(() => {
      callReact(durInput, "onFocus");
      setInputValue(durInput, "7777");
    });
    const secondCardBtn = h.container.findAll(
      (el) =>
        el.tagName === "BUTTON" &&
        el.getAttribute("aria-pressed") === "false" &&
        !el.hasAttribute("data-favorite-template-id") &&
        !el.hasAttribute("data-delete-custom-template-id") &&
        el.parentElement?.hasAttribute("data-template-id") === true,
    )[0];
    expect(secondCardBtn).toBeDefined();
    act(() => {
      callReact(secondCardBtn, "onClick");
    });
    const resetDuration = durInput.value;
    expect(resetDuration).not.toBe("7777");

    // 再度未確定ドラフトを入力した状態で disabled=true へ切り替えるとドラフトが安全に破棄される
    act(() => {
      callReact(durInput, "onFocus");
      setInputValue(durInput, "8888");
    });
    h.rerender(
      createElement(TitleTemplatesPanel, {
        storage: makeMemoryStorage(),
        disabled: true,
        initialOverrides: { animationIn: "typewriter", durationMs: 5000 },
      }),
    );
    expect(h.container.requireByTestId("title-input-duration-ms").value).toBe(resetDuration);
  });

  it("シナリオ 2-1: SafeZoneToolbar のスライダーは Escape / pointercancel で復元し、マスク解除で中断、非表示ピルは透過する", () => {
    const onOpacityChange = vi.fn();
    monitorSafeZoneActions.setAspectMask("scope_2_39");
    const h = mount(
      createElement(SafeZoneToolbar, {
        activeGuides: ["rule_of_thirds"],
        opacity: 0.7,
        onToggleGuide: vi.fn(),
        onOpacityChange,
      }),
    );

    const slider = h.container.requireByTestId("safe-zone-opacity-slider");
    act(() => {
      slider.dispatchEvent({ type: "pointerdown", pointerId: 1, button: 0 });
      setInputValue(slider, "0.25");
    });
    expect(onOpacityChange).toHaveBeenCalledTimes(0);

    // Escape cancels drag & suppresses trailing change
    act(() => {
      h.window.dispatchEvent({ type: "keydown", key: "Escape" });
      setInputValue(slider, "0.15");
    });
    expect(onOpacityChange).toHaveBeenCalledTimes(0);

    // activeGuides becoming empty cancels active guide opacity slider drag
    act(() => {
      slider.dispatchEvent({ type: "pointerdown", pointerId: 3, button: 0 });
      setInputValue(slider, "0.3");
    });
    h.rerender(
      createElement(SafeZoneToolbar, {
        activeGuides: [],
        opacity: 0.7,
        onToggleGuide: vi.fn(),
        onOpacityChange,
      }),
    );
    act(() => {
      h.window.dispatchEvent({ type: "pointerup", pointerId: 3, button: 0 });
    });
    expect(onOpacityChange).toHaveBeenCalledTimes(0);

    // Mask slider active then switched to none cancels safely
    const maskSlider = h.container.requireByTestId("safe-zone-aspect-mask-opacity");
    act(() => {
      maskSlider.dispatchEvent({ type: "pointerdown", pointerId: 2, button: 0 });
      setInputValue(maskSlider, "40");
      monitorSafeZoneActions.setAspectMask("none");
    });
    h.rerender(
      createElement(SafeZoneToolbar, {
        activeGuides: ["rule_of_thirds"],
        opacity: 0.7,
        onToggleGuide: vi.fn(),
        onOpacityChange,
      }),
    );
    expect(h.container.byTestId("safe-zone-aspect-mask-opacity")).toBeNull();

    // Hidden pill is pointer-events-none
    const hiddenHtml = renderToStaticMarkup(
      createElement(SafeZoneOverlay, {
        width: 1920,
        height: 1080,
        activeGuides: ["rule_of_thirds"],
        visible: false,
        showToolbar: true,
        onToggleGuide: () => {},
        onOpacityChange: () => {},
      }),
    );
    expect(hiddenHtml).toContain('data-testid="safe-zone-hidden-pill"');
    expect(hiddenHtml).toMatch(/data-testid="safe-zone-hidden-pill"[^>]*pointer-events-none/);
  });

  it("シナリオ 2-2: MonitorTransformOverlay は競合ポインタの capture 奪取防止・IME Escape 素通り・LIFO 取消・capture 解放・字幕キーボード操作を満たす", () => {
    const onCommitClip = vi.fn();
    const onCommitSub = vi.fn();
    const onPreviewClip = vi.fn();
    const clip = makeClip({ id: "clip-1" });
    const cue = makeSubtitleCue({ id: "cue-1" });
    const h = mount(
      createElement(MonitorTransformOverlay, {
        enabled: true,
        canvasRect: { left: 0, top: 0, width: 640, height: 360 },
        frameWidth: 1920,
        frameHeight: 1080,
        playheadMs: 1000,
        selectedClip: clip,
        activeSubtitleCues: [cue],
        onPreviewClipTransform: onPreviewClip,
        onCommitClipTransform: onCommitClip,
        onCommitSubtitleCue: onCommitSub,
      }),
    );

    const nw = h.container.requireByTestId("monitor-transform-handle-nw");
    const rotate = h.container.requireByTestId("monitor-transform-handle-rotate");

    // 1st pointer starts drag and actually HOLDS pointer capture
    act(() => {
      nw.dispatchEvent({ type: "pointerdown", pointerId: 10, button: 0, clientX: 0, clientY: 0 });
    });
    expect(nw.setPointerCaptureCalls).toBe(1);
    expect(nw.hasPointerCapture(10)).toBe(true);
    expect(nw.releasePointerCaptureCalls).toBe(0);

    // Competing 2nd pointer does NOT call setPointerCapture
    act(() => {
      rotate.dispatchEvent({
        type: "pointerdown",
        pointerId: 11,
        button: 0,
        clientX: 320,
        clientY: 0,
      });
    });
    expect(rotate.setPointerCaptureCalls).toBe(0);
    expect(nw.hasPointerCapture(10)).toBe(true);

    // IME composing Escape does NOT cancel drag
    act(() => {
      h.window.dispatchEvent({ type: "keydown", key: "Escape", isComposing: true });
    });
    expect(h.container.byTestId("monitor-transform-overlay")?.getAttribute("data-dragging")).toBe(
      "nw",
    );

    // Mismatched pointerId lostpointercapture does NOT cancel 1st pointer
    act(() => {
      nw.dispatchEvent({ type: "lostpointercapture", pointerId: 11 });
    });
    expect(h.container.byTestId("monitor-transform-overlay")?.getAttribute("data-dragging")).toBe(
      "nw",
    );

    // Non-IME Escape cancels via LIFO and releases pointer capture
    act(() => {
      h.window.dispatchEvent({ type: "keydown", key: "Escape" });
    });
    expect(h.container.byTestId("monitor-transform-overlay")?.getAttribute("data-dragging")).toBe(
      "idle",
    );
    expect(nw.hasPointerCapture(10)).toBe(false);
    expect(nw.releasePointerCaptureCalls).toBe(1);
    expect(onCommitClip).toHaveBeenCalledTimes(0);

    // Reset HUD appears on pivot double-click and clears immediately on clip switch
    const pivot = h.container.requireByTestId("monitor-transform-pivot");
    act(() => {
      callReact(pivot, "onDoubleClick");
    });
    expect(h.container.byTestId("monitor-transform-hud")).not.toBeNull();
    h.rerender(
      createElement(MonitorTransformOverlay, {
        enabled: true,
        canvasRect: { left: 0, top: 0, width: 640, height: 360 },
        frameWidth: 1920,
        frameHeight: 1080,
        playheadMs: 1000,
        selectedClip: makeClip({ id: "clip-2" }),
        activeSubtitleCues: [cue],
        onPreviewClipTransform: onPreviewClip,
        onCommitClipTransform: onCommitClip,
        onCommitSubtitleCue: onCommitSub,
      }),
    );
    expect(h.container.byTestId("monitor-transform-hud")).toBeNull();

    // Subtitle slider keyboard navigation: ArrowUp 2%, Shift+ArrowUp 10%, Home (top) < End (bottom)
    const subHandle = h.container.requireByTestId("monitor-subtitle-drag-handle");
    act(() => {
      subHandle.dispatchEvent({ type: "keydown", key: "Home", isComposing: true });
      subHandle.dispatchEvent({ type: "keydown", key: "Home", repeat: true });
    });
    expect(onCommitSub).toHaveBeenCalledTimes(0);

    act(() => {
      subHandle.dispatchEvent({ type: "keydown", key: "ArrowUp" });
    });
    const upCue = onCommitSub.mock.calls.at(-1)?.[0] as SubtitleCueDto;
    expect(upCue.style.offsetY).toBeCloseTo(-0.02, 3);

    act(() => {
      subHandle.dispatchEvent({ type: "keydown", key: "ArrowUp", shiftKey: true });
    });
    const shiftUpCue = onCommitSub.mock.calls.at(-1)?.[0] as SubtitleCueDto;
    expect(shiftUpCue.style.offsetY).toBeCloseTo(-0.1, 3);

    act(() => {
      subHandle.dispatchEvent({ type: "keydown", key: "Home" });
    });
    const homeCue = onCommitSub.mock.calls.at(-1)?.[0] as SubtitleCueDto;
    act(() => {
      subHandle.dispatchEvent({ type: "keydown", key: "End" });
    });
    const endCue = onCommitSub.mock.calls.at(-1)?.[0] as SubtitleCueDto;
    const homeBox = computeSubtitleScreenBox(
      homeCue,
      { left: 0, top: 0, width: 640, height: 360 },
      1000,
    );
    const endBox = computeSubtitleScreenBox(
      endCue,
      { left: 0, top: 0, width: 640, height: 360 },
      1000,
    );
    expect(homeBox.normalizedY).toBeLessThan(endBox.normalizedY);
  });

  it("シナリオ 3-1: TitleTemplatesPanel はコピー失敗時の role='alert'・二重適用ロック・disabled 全要素保護・不正 hex フォールバックを満たす", async () => {
    const customTpl: TitleTemplateDefinition = {
      ...BUILTIN_TITLE_TEMPLATES[0],
      id: "custom_bad_hex",
      name: "テスト見本",
      isCustom: true,
      defaults: {
        ...BUILTIN_TITLE_TEMPLATES[0].defaults,
        accentColor: "#zzzzzz",
        textColor: "bad",
        backgroundColor: "#12345z",
        backgroundOpacity: Number.NaN,
      },
    };
    const writeText = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("denied"));
    setGlobal("navigator", { clipboard: { writeText } });

    let resolveBatch: ((v: { appliedCount: number }) => void) | null = null;
    const onApplyStyleToSubtitles = vi.fn(
      () => new Promise<{ appliedCount: number }>((res) => (resolveBatch = res)),
    );
    const h = mount(
      createElement(TitleTemplatesPanel, {
        storage: makeMemoryStorage(),
        initialCustomTemplates: [customTpl],
        subtitleCount: 2,
        onApplyStyleToSubtitles,
      }),
    );

    // Invalid hex and NaN opacity never yield NaN
    expect(h.container.byTestId("title-input-accent-color")?.value).toMatch(/^#[0-9a-f]{6}$/);
    expect(h.container.byTestId("title-input-text-color")?.value).toMatch(/^#[0-9a-f]{6}$/);
    expect(h.container.byTestId("title-input-bg-opacity")?.value).not.toBe("NaN");
    expect(h.container.textContent).not.toContain("NaN%");

    // Copy success -> status, then copy failure -> alert (replaces ok)
    const copyBtn = h.container.requireByTestId("title-json-copy-btn");
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    expect(h.container.byTestId("title-json-status")?.getAttribute("role")).toBe("status");
    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });
    expect(h.container.byTestId("title-json-status")?.getAttribute("role")).toBe("alert");

    // Batch apply double-click lock
    const batchBtn = h.container.requireByTestId("title-batch-apply-btn");
    act(() => {
      batchBtn.click();
      batchBtn.click();
    });
    expect(onApplyStyleToSubtitles).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveBatch?.({ appliedCount: 2 });
      await Promise.resolve();
    });
    expect(h.container.byTestId("title-status-notice")?.getAttribute("role")).toBe("status");

    // Scenario 3-2b: FileReader onerror / onabort / sync throw / disabled mid-read
    const fileInput = h.container.requireByTestId("title-json-file-input");
    class FakeFileReader {
      static mode: "error" | "abort" | "throw" | "late" = "error";
      static lastInstance: FakeFileReader | null = null;
      result: string | null = '{"templates":[]}';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      constructor() {
        FakeFileReader.lastInstance = this;
      }
      readAsText() {
        if (FakeFileReader.mode === "throw") throw new Error("sync throw");
        if (FakeFileReader.mode === "error") this.onerror?.();
        if (FakeFileReader.mode === "abort") this.onabort?.();
      }
    }
    setGlobal("FileReader", FakeFileReader);
    for (const mode of ["error", "abort", "throw"] as const) {
      FakeFileReader.mode = mode;
      act(() => {
        fileInput.files = [{ name: "bad.json" }];
        fileInput.dispatchEvent({ type: "change", bubbles: true });
      });
      expect(h.container.byTestId("title-json-status")?.getAttribute("role")).toBe("alert");
      expect(fileInput.value).toBe("");
    }
    FakeFileReader.mode = "late";
    act(() => {
      fileInput.files = [{ name: "late.json" }];
      fileInput.dispatchEvent({ type: "change", bubbles: true });
    });
    h.unmount();
    // late onload after unmount must not throw or mutate
    expect(() => FakeFileReader.lastInstance?.onload?.()).not.toThrow();

    // Disabled SSR ensures EVERY interactive control is disabled with explicit tokens
    const disabledHtml = renderToStaticMarkup(
      createElement(TitleTemplatesPanel, {
        storage: makeMemoryStorage(),
        initialCustomTemplates: [customTpl],
        disabled: true,
        subtitleCount: 2,
        onApplyStyleToSubtitles: () => ({ appliedCount: 2 }),
      }),
    );
    for (const m of disabledHtml.matchAll(/<(button|input|select|textarea)\b[^>]*>/g)) {
      const tag = m[0];
      expect(tag, `Missing disabled on: ${tag.slice(0, 120)}`).toContain('disabled=""');
      expect(tag, `Missing disabled:opacity-100 on: ${tag.slice(0, 120)}`).toContain(
        "disabled:opacity-100",
      );
    }
  });

  it("シナリオ 3-2: TimelineInspector 一括削除は途中失敗で選択解除せず role='alert' を表示する", async () => {
    const clip1 = makeClip({ id: "c1", name: "C1" });
    const clip2 = makeClip({ id: "c2", name: "C2" });
    const removeTimelineClip = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("remove failed"));
    const clearClipSelection = vi.fn();
    timelineEditingStoreActions.setSelectedClips([
      { trackId: "v1", clipId: "c1" },
      { trackId: "v1", clipId: "c2" },
    ]);
    const studio = makeStudioStub([clip1, clip2], "c1", {
      removeTimelineClip,
      clearClipSelection,
    });
    const h = mount(createElement(TimelineInspector, { studio }));

    const btn = h.container.requireByTestId("inspector-batch-delete-btn");
    await act(async () => {
      btn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(clearClipSelection).toHaveBeenCalledTimes(0);
    expect(h.container.byTestId("inspector-batch-error")?.getAttribute("role")).toBe("alert");

    // クリップ切替時に batchError がクリアされる
    h.rerender(
      createElement(TimelineInspector, {
        studio: makeStudioStub([clip1, clip2], "c2", { removeTimelineClip, clearClipSelection }),
      }),
    );
    expect(h.container.byTestId("inspector-batch-error")).toBeNull();

    // 一括リップル削除の途中失敗でも選択を保持して role='alert'
    const rippleBtn = h.container.requireByTestId("inspector-batch-ripple-delete-btn");
    removeTimelineClip.mockRejectedValueOnce(new Error("ripple failed"));
    await act(async () => {
      rippleBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(clearClipSelection).toHaveBeenCalledTimes(0);
    expect(h.container.byTestId("inspector-batch-error")?.getAttribute("role")).toBe("alert");
  });

  it("シナリオ 3-3: 複合内素材パス空欄は role='alert'、Esc 復元、updateCompoundNestedClip の null 返却も無言失敗せず alert 表示する", async () => {
    const innerClip = makeClip({ id: "inner-1", name: "Inner", sourcePath: "/tmp/in.mp4" });
    const innerTrack = {
      id: "v1",
      name: "V1",
      kind: "video" as const,
      locked: false,
      muted: false,
      visible: true,
      solo: false,
      clips: [innerClip],
      subtitleCues: [],
    };
    const updateCompoundNestedClip = vi.fn().mockResolvedValueOnce(null);
    const rootTimeline = {
      projectId: "proj-compound-939",
      fps: 30,
      totalDurationMs: 6000,
      activeMixPreset: "full_mix",
      duckingRules: [],
      tracks: [
        {
          ...innerTrack,
          clips: [
            makeClip({
              id: "proxy-1",
              name: "Comp",
              compoundClipId: "comp-1",
              sourcePath: "compound://comp-1",
            }),
          ],
        },
      ],
    } as unknown as TimelineSnapshotDto_Serialize;
    compoundSequenceStoreActions.initFromTimeline(rootTimeline);
    const comp = compoundSequenceStoreActions.nestClipsIntoCompound(
      [{ trackId: "v1", clipId: "proxy-1" }],
      { name: "Comp" },
    );
    expect(comp).not.toBeNull();
    const compId = comp?.id ?? "";
    const openedState = compoundSequenceStoreActions.openCompoundClip(compId);
    const openedTrack =
      openedState.sequences.find((s) => s.id === openedState.activeSequenceId)?.compoundClips[
        compId
      ].nestedTracks[0] ?? innerTrack;
    const openedClip = openedTrack.clips[0];
    const studio = {
      ...makeStudioStub([], openedClip.id, { updateCompoundNestedClip }),
      project: { id: "proj-compound-939", name: "CompTest", mediaPool: [] },
      timeline: rootTimeline,
      selectedTrackId: openedTrack.id,
      selectedClipId: openedClip.id,
      lastError: null,
    } as unknown as StudioStateController;

    const h = mount(createElement(TimelineInspector, { studio }));
    const pathInput = h.container.requireByTestId("nested-clip-source-path-input");
    // Empty path shows alert
    act(() => {
      callReact(pathInput, "onFocus");
      setInputValue(pathInput, "   ");
      callReact(pathInput, "onKeyDown", { key: "Enter" });
    });
    expect(h.container.byTestId("inspector-compound-cycle-error")?.getAttribute("role")).toBe(
      "alert",
    );
    // Non-IME Escape restores draft & clears error
    act(() => {
      callReact(pathInput, "onKeyDown", { key: "Escape" });
    });
    expect(pathInput.value).toBe(openedClip.sourcePath);
    expect(h.container.byTestId("inspector-compound-cycle-error")).toBeNull();
    // updateCompoundNestedClip returning null shows honest alert (not silent)
    act(() => {
      callReact(pathInput, "onFocus");
      setInputValue(pathInput, "/tmp/new-source.mp4");
    });
    await act(async () => {
      callReact(pathInput, "onKeyDown", { key: "Enter" });
      await Promise.resolve();
    });
    expect(h.container.byTestId("inspector-compound-cycle-error")?.getAttribute("role")).toBe(
      "alert",
    );
  });

  it("シナリオ 4: 対象 4 コンポーネントに 10px 未満・hover:brightness-110・disabled:opacity-<100・UI 固定色が存在しない", () => {
    const files = [
      "src/features/timeline/TimelineInspector.tsx",
      "src/features/timeline/TitleTemplatesPanel.tsx",
      "src/features/timeline/SafeZoneOverlay.tsx",
      "src/features/timeline/MonitorTransformOverlay.tsx",
    ];
    const defects: string[] = [];
    for (const file of files) {
      const src = readFileSync(resolve(process.cwd(), file), "utf8");
      const lines = src.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const ln = i + 1;
        for (const m of line.matchAll(/\btext-\[(\d+(?:\.\d+)?)px\]/g)) {
          if (Number(m[1]) < 10) defects.push(`${file}:${ln} text-[${m[1]}px]`);
        }
        for (const m of line.matchAll(/\bdisabled:opacity-(\d+)\b/g)) {
          if (Number(m[1]) < 100) defects.push(`${file}:${ln} disabled:opacity-${m[1]}`);
        }
        if (/\bhover:brightness-110\b/.test(line))
          defects.push(`${file}:${ln} hover:brightness-110`);
        if (/\bhover:opacity-90\b/.test(line)) defects.push(`${file}:${ln} hover:opacity-90`);
        if (/\bhover:text-\[var\(--status-danger\)\]/.test(line)) {
          defects.push(`${file}:${ln} hover:text-[var(--status-danger)]`);
        }
        if (/\bborder-white\/40\b/.test(line)) defects.push(`${file}:${ln} border-white/40`);
        if (/\bbg-black\/65\b/.test(line)) defects.push(`${file}:${ln} bg-black/65`);
        if (/Math\.max\([0-9],\s*Math\.round\(previewFontPx/.test(line)) {
          defects.push(`${file}:${ln} sub-10px previewSubPx`);
        }
        for (const hex of [
          "#a882ff",
          "#c78d36",
          "#f0c05a",
          "#ab87e3",
          "#8b5cf6",
          "#0284c7",
          "#059669",
          "#d97706",
          "#7c3aed",
          "#db2777",
        ]) {
          if (line.toLowerCase().includes(hex)) defects.push(`${file}:${ln} hardcoded ${hex}`);
        }
      }
    }
    expect(defects).toEqual([]);
  });
});
