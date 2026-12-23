import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { AutoCutScenePanel } from "../features/timeline/AutoCutScenePanel";
import * as autoCutEngine from "../features/timeline/autoCutSceneEngine";
import { ClipAttributesTagsPanel } from "../features/timeline/ClipAttributesTagsPanel";
import { clipAttributesTagsActions } from "../features/timeline/clipAttributesTagsStore";
import { ImageSequencePanel } from "../features/timeline/ImageSequencePanel";
import { IMAGE_SEQUENCE_LOOP_MAX } from "../features/timeline/imageSequenceEngine";
import {
  getImageSequenceState,
  imageSequenceStoreActions,
} from "../features/timeline/imageSequenceStore";
import { MarkersBeatPanel } from "../features/timeline/MarkersBeatPanel";
import { MulticamSwitcherPanel } from "../features/timeline/MulticamSwitcherPanel";
import type { MulticamGroup } from "../features/timeline/multicamEngine";
import { ProEditsInspectorTab } from "../features/timeline/ProEditsInspectorTab";
import {
  proEditsStoreActions,
  resetProEditsState,
  subscribeProEditsState,
} from "../features/timeline/proEditsStore";
import {
  createDefaultBeatGridConfig,
  type TimelineMarker,
} from "../features/timeline/timelineMarkersBeat";
import type { TimelineClipDto_Serialize, TimelineTrackDto_Serialize } from "../generated/bindings";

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
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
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
    const eventObj: Record<string, unknown> = { ...ev, target, currentTarget: this };
    for (const entry of [...list]) {
      entry.fn(eventObj);
    }
    return !eventObj.defaultPrevented;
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

  focus(): void {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
    this.dispatchEvent({ type: "focus", bubbles: false, target: this });
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
    this.dispatchEvent({ type: "blur", bubbles: false, target: this });
    this.dispatchEvent({ type: "focusout", bubbles: true, target: this });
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
  event = undefined;
  constructor() {
    super(0, "#window", null);
    this.document = new HarnessDocument(this);
  }
  setTimeout(fn: () => void, ms?: number) {
    return globalThis.setTimeout(fn, ms);
  }
  clearTimeout(id: ReturnType<typeof setTimeout>) {
    globalThis.clearTimeout(id);
  }
  setInterval(fn: () => void, ms?: number) {
    return globalThis.setInterval(fn, ms);
  }
  clearInterval(id: ReturnType<typeof setInterval>) {
    globalThis.clearInterval(id);
  }
}

interface MountedHarness {
  window: HarnessWindow;
  document: HarnessDocument;
  container: HarnessElement;
  root: Root;
  rerender: (node: React.ReactElement) => void;
  unmount: () => void;
}

const activeHarnesses: MountedHarness[] = [];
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
  const rec = el as unknown as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    if (k.startsWith("__reactProps$")) {
      return rec[k] as Record<string, unknown>;
    }
  }
  return {};
}

function callHandler(
  el: HarnessElement,
  handlerName: string,
  event: Record<string, unknown> = {},
): { defaultPrevented: boolean; propagationStopped: boolean; result: unknown } {
  const props = getReactProps(el);
  const fn = props[handlerName];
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
  if (handlerName === "onChange" && event.target && typeof event.target === "object") {
    const val = (event.target as Record<string, unknown>).value;
    if (typeof val === "string") {
      el.value = val;
    }
  }
  const result =
    typeof fn === "function" ? (fn as (e: Record<string, unknown>) => unknown)(ev) : undefined;
  return { defaultPrevented, propagationStopped, result };
}

function mountWithHarness(initialNode: React.ReactElement): MountedHarness {
  const win = new HarnessWindow();
  const doc = win.document;
  setGlobal("window", win);
  setGlobal("document", doc);
  setGlobal("HTMLElement", HarnessElement);
  setGlobal("Element", HarnessElement);
  setGlobal("Node", HarnessNode);
  setGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as HTMLElement);
  act(() => {
    root.render(initialNode);
  });

  const handle: MountedHarness = {
    window: win,
    document: doc,
    container,
    root,
    rerender: (node) => {
      act(() => {
        root.render(node);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
    },
  };
  activeHarnesses.push(handle);
  return handle;
}

function must<T>(val: T | null | undefined, label: string): T {
  if (val === null || val === undefined) {
    throw new Error(`Expected ${label} to exist`);
  }
  return val;
}

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

function makeClip(
  id: string,
  name: string,
  startMs = 0,
  durationMs = 4000,
): TimelineClipDto_Serialize {
  return {
    id,
    name,
    sourcePath: `/media/${id}.mp4`,
    kind: "video",
    startMs,
    durationMs,
    sourceInMs: 0,
    speed: 1,
    volumeDb: 0,
    audioGainDb: 0,
    fadeInMs: 0,
    fadeOutMs: 0,
    muted: false,
    blendMode: "normal",
    transform: {
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      rotationDeg: 0,
      opacity: 1,
      cropTop: 0,
      cropBottom: 0,
      cropLeft: 0,
      cropRight: 0,
    },
    adjustment: {
      exposure: 0,
      contrast: 0,
      highlights: 0,
      shadows: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
      sharpness: 0,
    },
    effects: [],
    transitionIn: null,
  } as unknown as TimelineClipDto_Serialize;
}

function makeStudio(
  overrides: Partial<StudioStateController> = {},
  tracks?: TimelineTrackDto_Serialize[],
): StudioStateController {
  const defaultTrack = {
    id: "v1",
    name: "Video 1",
    kind: "video",
    muted: false,
    solo: false,
    visible: true,
    volumeDb: 0,
    clips: [makeClip("clip-1", "Clip 1", 0, 3000), makeClip("clip-2", "Clip 2", 5000, 3000)],
    subtitleCues: [],
  } as unknown as TimelineTrackDto_Serialize;

  return {
    project: { id: "proj-874", name: "QA 874" },
    timeline: {
      projectId: "proj-874",
      width: 1920,
      height: 1080,
      fps: 30,
      totalDurationMs: 10_000,
      tracks: tracks ?? [defaultTrack],
      duckingRules: [],
      revision: 1,
    },
    mediaAssets: [],
    mediaThumbUrls: new Map(),
    playheadMs: 0,
    selectedTrackId: "v1",
    selectedClipId: "clip-1",
    clientMode: "browser",
    selectClip: vi.fn(),
    setPlayheadMs: vi.fn(),
    setSelectedClipTransition: vi.fn().mockResolvedValue(undefined),
    updateSelectedClipAdjustment: vi.fn().mockResolvedValue(undefined),
    updateSelectedClipTransform: vi.fn().mockResolvedValue(undefined),
    addClipEffect: vi.fn().mockResolvedValue(undefined),
    removeClipEffect: vi.fn().mockResolvedValue(undefined),
    moveTimelineClip: vi.fn().mockResolvedValue(undefined),
    splitTimelineClip: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as StudioStateController;
}

afterEach(() => {
  while (activeHarnesses.length > 0) {
    activeHarnesses.pop()?.unmount();
  }
  restoreGlobals();
  resetProEditsState();
  imageSequenceStoreActions.setIpcBridge(null);
  imageSequenceStoreActions.reset(true);
  vi.restoreAllMocks();
});

function MarkersBeatTestHost(props: {
  initialMarkers: TimelineMarker[];
  onChangeMarkers: (next: TimelineMarker[]) => void;
  onChangeBeatConfig: (next: ReturnType<typeof createDefaultBeatGridConfig>) => void;
}) {
  const [markers, setMarkers] = useState(props.initialMarkers);
  const [beatConfig, setBeatConfig] = useState({
    ...createDefaultBeatGridConfig(),
    enabled: true,
    bpm: 120,
    offsetMs: 0,
    snapThresholdMs: 100,
  });
  return createElement(MarkersBeatPanel, {
    markers,
    beatConfig,
    playheadMs: 0,
    totalDurationMs: 60_000,
    onChangeMarkers: (next) => {
      props.onChangeMarkers(next);
      setMarkers(next);
    },
    onChangeBeatConfig: (next) => {
      props.onChangeBeatConfig(next);
      setBeatConfig(next);
    },
    onSeekMs: vi.fn(),
  });
}

describe("Issue #874: タイムライン高度編集6パネル 操作安全性・視認性・狭幅対応シナリオ", () => {
  it("シナリオ 1 & 2: MarkersBeatPanel の下書き数値入力・全角数字・Enter→blur単一確定・IME・LIFO Esc・クリップボード失敗・無効時伝播", async () => {
    const onChangeMarkers = vi.fn();
    const onChangeBeatConfig = vi.fn();
    const initialMarkers: TimelineMarker[] = [
      { id: "m1", timeMs: 1000, name: "導入", note: "", color: "blue", isChapter: true },
      { id: "m2", timeMs: 12000, name: "本編", note: "", color: "green", isChapter: true },
      { id: "m3", timeMs: 25000, name: "まとめ", note: "", color: "red", isChapter: true },
    ];

    const h = mountWithHarness(
      createElement(MarkersBeatTestHost, {
        initialMarkers,
        onChangeMarkers,
        onChangeBeatConfig,
      }),
    );
    const panel = must(h.container.byTestId("markers-beat-panel"), "panel");

    // 1. BPM draft input accepts empty, fullwidth decimal, clamps on commit, zero eager clamping
    const bpmInput = must(h.container.byTestId("beat-bpm-input"), "bpmInput");
    expect(bpmInput.type).toBe("text");
    act(() => {
      callHandler(bpmInput, "onChange", { target: { value: "" } });
    });
    expect(bpmInput.value).toBe("");
    expect(onChangeBeatConfig).not.toHaveBeenCalled();

    act(() => {
      callHandler(bpmInput, "onChange", { target: { value: "１２８．５" } });
    });
    expect(onChangeBeatConfig).not.toHaveBeenCalled();

    // Enter commits ONCE, subsequent blur does NOT double-commit
    act(() => {
      callHandler(bpmInput, "onKeyDown", { key: "Enter" });
      callHandler(bpmInput, "onBlur");
    });
    expect(onChangeBeatConfig).toHaveBeenCalledTimes(1);
    expect(onChangeBeatConfig.mock.calls[0][0].bpm).toBe(128.5);

    // IME composing Escape does NOT discard draft
    act(() => {
      callHandler(bpmInput, "onChange", { target: { value: "999" } });
      const res = callHandler(bpmInput, "onKeyDown", {
        key: "Escape",
        isComposing: true,
        keyCode: 229,
      });
      expect(res.propagationStopped).toBe(false);
    });
    expect(bpmInput.value).toBe("999");

    // Non-composing Escape discards draft and stops propagation
    act(() => {
      const res = callHandler(bpmInput, "onKeyDown", { key: "Escape" });
      expect(res.propagationStopped).toBe(true);
    });
    expect(bpmInput.value).toBe("128.5");
    expect(onChangeBeatConfig).toHaveBeenCalledTimes(1);

    // Invalid '-' commit reverts without firing callback (separate act ticks match real browser flush order)
    act(() => {
      callHandler(bpmInput, "onChange", { target: { value: "-" } });
    });
    expect(bpmInput.value).toBe("-");
    act(() => {
      callHandler(bpmInput, "onBlur");
    });
    expect(bpmInput.value).toBe("128.5");
    expect(onChangeBeatConfig).toHaveBeenCalledTimes(1);

    // 2. Panel M key ignores IME composing and repeat
    act(() => {
      callHandler(panel, "onKeyDown", { key: "m", isComposing: true, keyCode: 229 });
      callHandler(panel, "onKeyDown", { key: "M", repeat: true });
    });
    expect(onChangeMarkers).not.toHaveBeenCalled();

    // 3. Open inline editor + IO drawer -> test exact LIFO Escape order
    const markerSeek = must(
      h.container.findAll((el) => el.getAttribute("data-marker-seek") === "m1")[0],
      "markerSeek",
    );
    const ioToggle = must(h.container.byTestId("marker-batch-io-toggle"), "ioToggle");
    act(() => {
      callHandler(markerSeek, "onClick");
      callHandler(ioToggle, "onClick");
    });
    expect(h.container.byTestId("marker-inline-editor")).not.toBeNull();
    expect(h.container.byTestId("markers-import-export-drawer")).not.toBeNull();

    // Fullwidth marker time edit commits once
    const timeInput = must(h.container.byTestId("marker-edit-time"), "timeInput");
    act(() => {
      callHandler(timeInput, "onChange", { target: { value: "１５００" } });
      callHandler(timeInput, "onKeyDown", { key: "Enter" });
      callHandler(timeInput, "onBlur");
    });
    expect(onChangeMarkers).toHaveBeenCalledTimes(1);
    expect(onChangeMarkers.mock.calls[0][0].find((m: TimelineMarker) => m.id === "m1").timeMs).toBe(
      1500,
    );

    // Shift input accepts "-1200" AND "+1200" / "＋１２００" without eager clamping
    const shiftInput = must(h.container.byTestId("marker-shift-input"), "shiftInput");
    act(() => {
      callHandler(shiftInput, "onChange", { target: { value: "-1200" } });
    });
    expect(shiftInput.value).toBe("-1200");
    act(() => {
      callHandler(shiftInput, "onChange", { target: { value: "＋１２００" } });
    });
    act(() => {
      callHandler(shiftInput, "onKeyDown", { key: "Enter" });
      callHandler(shiftInput, "onBlur");
    });
    expect(shiftInput.value).toBe("1200");

    // Invalid "-" on shift input blurred then Shift button clicked -> alert, NO shift with old value
    const shiftCallsBeforeInvalid = onChangeMarkers.mock.calls.length;
    act(() => {
      callHandler(shiftInput, "onChange", { target: { value: "-" } });
    });
    act(() => {
      callHandler(shiftInput, "onBlur");
    });
    act(() => {
      callHandler(must(h.container.byTestId("marker-shift-apply-btn"), "shiftApply"), "onClick");
    });
    expect(onChangeMarkers.mock.calls.length).toBe(shiftCallsBeforeInvalid);
    expect(must(h.container.byTestId("markers-ops-status"), "opsStatus").getAttribute("role")).toBe(
      "alert",
    );

    // Offset (-100 / +120) and snap threshold (120) + out-of-range BPM clamp
    const offsetInput = must(h.container.byTestId("beat-offset-input"), "offsetInput");
    act(() => {
      callHandler(offsetInput, "onChange", { target: { value: "-100" } });
    });
    act(() => {
      callHandler(offsetInput, "onKeyDown", { key: "Enter" });
      callHandler(offsetInput, "onBlur");
    });
    expect(onChangeBeatConfig.mock.lastCall?.[0].offsetMs).toBe(-100);
    act(() => {
      callHandler(offsetInput, "onChange", { target: { value: "+120" } });
    });
    act(() => {
      callHandler(offsetInput, "onKeyDown", { key: "Enter" });
    });
    expect(onChangeBeatConfig.mock.lastCall?.[0].offsetMs).toBe(120);

    const snapInput = must(h.container.byTestId("beat-snap-threshold"), "snapInput");
    act(() => {
      callHandler(snapInput, "onChange", { target: { value: "120" } });
    });
    act(() => {
      callHandler(snapInput, "onKeyDown", { key: "Enter" });
      callHandler(snapInput, "onBlur");
    });
    expect(onChangeBeatConfig.mock.lastCall?.[0].snapThresholdMs).toBe(120);

    const beatCallsBeforeClamp = onChangeBeatConfig.mock.calls.length;
    act(() => {
      callHandler(bpmInput, "onChange", { target: { value: "999" } });
    });
    act(() => {
      callHandler(bpmInput, "onKeyDown", { key: "Enter" });
    });
    expect(onChangeBeatConfig.mock.lastCall?.[0].bpm).toBe(300);
    // Unchanged re-commit fires 0 extra updates
    const callsAfterClamp = onChangeBeatConfig.mock.calls.length;
    expect(callsAfterClamp).toBe(beatCallsBeforeClamp + 1);
    act(() => {
      callHandler(bpmInput, "onBlur");
    });
    expect(onChangeBeatConfig.mock.calls.length).toBe(callsAfterClamp);

    // Repeat Escape does NOT tear down multiple layers
    const chapterCheckbox = must(h.container.byTestId("marker-edit-chapter"), "chapterChk");
    act(() => {
      const rep = callHandler(panel, "onKeyDown", {
        key: "Escape",
        repeat: true,
        target: chapterCheckbox,
      });
      expect(rep.propagationStopped).toBe(true);
    });
    expect(h.container.byTestId("marker-inline-editor")).not.toBeNull();

    // LIFO Escape from checkbox closes inline editor FIRST (not swallowed as text entry!), IO drawer stays open
    act(() => {
      const r1 = callHandler(panel, "onKeyDown", { key: "Escape", target: chapterCheckbox });
      expect(r1.propagationStopped).toBe(true);
    });
    expect(h.container.byTestId("marker-inline-editor")).toBeNull();
    expect(h.container.byTestId("markers-import-export-drawer")).not.toBeNull();

    // (2) IO drawer closes next
    act(() => {
      const r2 = callHandler(panel, "onKeyDown", { key: "Escape" });
      expect(r2.propagationStopped).toBe(true);
    });
    expect(h.container.byTestId("markers-import-export-drawer")).toBeNull();

    // Clear prior shift alert status before clipboard check
    act(() => {
      const rClear = callHandler(panel, "onKeyDown", { key: "Escape" });
      expect(rClear.propagationStopped).toBe(true);
    });

    // 4. Clipboard missing -> role="alert" & no fake "コピー済み"
    setGlobal("navigator", {});
    const copyChaptersBtn = must(h.container.byTestId("youtube-chapters-copy"), "copyBtn");
    await act(async () => {
      callHandler(copyChaptersBtn, "onClick");
      await Promise.resolve();
    });
    const statusAfterMissing = must(h.container.byTestId("markers-ops-status"), "opsStatus");
    expect(statusAfterMissing.getAttribute("role")).toBe("alert");
    expect(copyChaptersBtn.textContent).not.toContain("コピー済み");

    // Clipboard reject -> role="alert"
    const writeText = vi.fn().mockRejectedValueOnce(new Error("denied"));
    setGlobal("navigator", { clipboard: { writeText } });
    await act(async () => {
      callHandler(copyChaptersBtn, "onClick");
      await Promise.resolve();
    });
    expect(must(h.container.byTestId("markers-ops-status"), "opsStatus").getAttribute("role")).toBe(
      "alert",
    );

    // Clipboard double-click re-entrancy lock (single writeText call while pending)
    let resolveCopy!: () => void;
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((res) => {
          resolveCopy = res;
        }),
    );
    await act(async () => {
      callHandler(copyChaptersBtn, "onClick");
      callHandler(copyChaptersBtn, "onClick");
    });
    expect(writeText).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolveCopy();
      await Promise.resolve();
    });
    expect(must(h.container.byTestId("markers-ops-status"), "opsStatus").getAttribute("role")).toBe(
      "status",
    );
    expect(copyChaptersBtn.textContent).toContain("コピー済み");

    // Re-open IO drawer and test CSV copy rejection -> role="alert"
    act(() => {
      callHandler(ioToggle, "onClick");
    });
    writeText.mockRejectedValueOnce(new Error("csv denied"));
    await act(async () => {
      callHandler(must(h.container.byTestId("marker-copy-csv-btn"), "csvCopy"), "onClick");
      await Promise.resolve();
    });
    expect(must(h.container.byTestId("markers-ops-status"), "opsStatus").getAttribute("role")).toBe(
      "alert",
    );
    act(() => {
      callHandler(panel, "onKeyDown", { key: "Escape" }); // close IO drawer
    });

    // (3) Next Escape clears opsStatus, (4) subsequent Escape propagates
    act(() => {
      const r3 = callHandler(panel, "onKeyDown", { key: "Escape" });
      expect(r3.propagationStopped).toBe(true);
    });
    expect(h.container.byTestId("markers-ops-status")).toBeNull();
    act(() => {
      const r4 = callHandler(panel, "onKeyDown", { key: "Escape" });
      expect(r4.propagationStopped).toBe(false);
    });

    // 5. Filtering out selected marker closes inline editor; disabled removes parent opacity-60 & discards dirty draft
    act(() => {
      callHandler(
        must(
          h.container.findAll((el) => el.getAttribute("data-marker-seek") === "m1")[0],
          "markerSeek2",
        ),
        "onClick",
      );
    });
    expect(h.container.byTestId("marker-inline-editor")).not.toBeNull();
    const filterInput = must(h.container.byTestId("marker-filter-query"), "filter");
    act(() => {
      callHandler(filterInput, "onChange", { target: { value: "zzzzzz" } });
    });
    expect(h.container.byTestId("marker-inline-editor")).toBeNull();

    // Dirty BPM draft discarded on disabled flip
    act(() => {
      callHandler(bpmInput, "onChange", { target: { value: "222" } });
    });
    h.rerender(
      createElement(MarkersBeatPanel, {
        markers: initialMarkers,
        beatConfig: { ...createDefaultBeatGridConfig(), bpm: 140 },
        playheadMs: 0,
        totalDurationMs: 60_000,
        disabled: true,
        onChangeMarkers,
        onChangeBeatConfig,
        onSeekMs: vi.fn(),
      }),
    );
    const disabledPanel = must(h.container.byTestId("markers-beat-panel"), "disabledPanel");
    expect(disabledPanel.getAttribute("class") ?? "").not.toContain("opacity-60");
    expect(must(h.container.byTestId("marker-filter-query"), "search").disabled).toBe(true);
    expect(must(h.container.byTestId("beat-bpm-input"), "bpm").disabled).toBe(true);
    expect(must(h.container.byTestId("beat-bpm-input"), "bpm").value).toBe("140");
  });

  it("シナリオ 3: ProEditsInspectorTab はビート検出連打抑止・失敗alert→成功status置換・無変更抑止・10px SVGラベルを守る", async () => {
    const clip = makeClip("c1", "Main", 0, 5000);
    const studio = makeStudio({ selectedClipId: "c1" });

    let resolveBeat!: (v: {
      sourceName: string;
      estimatedBpm: number;
      beatCount: number;
      downbeatCount: number;
      mode: "bpm_grid";
    }) => void;
    const detectSpy = vi.spyOn(proEditsStoreActions, "detectBeatsToMarkers").mockImplementation(
      () =>
        new Promise((res) => {
          resolveBeat = res;
        }),
    );

    const h = mountWithHarness(createElement(ProEditsInspectorTab, { studio, selectedClip: clip }));
    const detectBtn = must(h.container.byTestId("inspector-detect-beats-btn"), "detectBtn");

    // Double-click synchronously calls detectBeatsToMarkers ONCE
    await act(async () => {
      callHandler(detectBtn, "onClick");
      callHandler(detectBtn, "onClick");
    });
    expect(detectSpy).toHaveBeenCalledTimes(1);
    expect(detectBtn.disabled).toBe(true);

    // Reject path -> role="alert"
    detectSpy.mockRejectedValueOnce(new Error("boom"));
    await act(async () => {
      resolveBeat({
        sourceName: "BGM",
        estimatedBpm: 120,
        beatCount: 4,
        downbeatCount: 1,
        mode: "bpm_grid",
      });
      await Promise.resolve();
    });
    await act(async () => {
      callHandler(detectBtn, "onClick");
      await Promise.resolve();
    });
    expect(
      must(h.container.byTestId("pro-beat-detection-notice"), "notice").getAttribute("role"),
    ).toBe("alert");

    // Subsequent success replaces alert with role="status"
    detectSpy.mockResolvedValueOnce({
      sourceName: "BGM",
      estimatedBpm: 128,
      beatCount: 8,
      downbeatCount: 2,
      mode: "bpm_grid",
    });
    await act(async () => {
      callHandler(detectBtn, "onClick");
      await Promise.resolve();
    });
    expect(
      must(h.container.byTestId("pro-beat-detection-notice"), "notice").getAttribute("role"),
    ).toBe("status");

    // Re-click active beat filter really clicks button and fires 0 subscriber notifications
    act(() => {
      proEditsStoreActions.addManualMarker(500, "Beat", "#38bdf8");
    });
    const beatAllBtn = h.container.byTestId("beat-filter-all");
    const storeListener = vi.fn();
    const unsub = subscribeProEditsState(storeListener);
    if (beatAllBtn) {
      act(() => {
        callHandler(beatAllBtn, "onClick");
      });
    }
    expect(storeListener).not.toHaveBeenCalled();
    unsub();

    // Active transition re-click is a no-op
    const transBtn = must(h.container.byTestId("transition-style-cross_dissolve"), "transBtn");
    const transSpy = studio.setSelectedClipTransition as ReturnType<typeof vi.fn>;
    act(() => {
      callHandler(transBtn, "onClick");
    });
    const afterFirstTrans = transSpy.mock.calls.length;
    expect(afterFirstTrans).toBe(1);
    act(() => {
      callHandler(transBtn, "onClick");
    });
    expect(transSpy).toHaveBeenCalledTimes(afterFirstTrans);

    // Escape on pro-markers-section dismisses beatNotice (then propagates when empty)
    const markersSec = must(h.container.byTestId("pro-markers-section"), "markersSec");
    expect(h.container.byTestId("pro-beat-detection-notice")).not.toBeNull();
    act(() => {
      const r1 = callHandler(markersSec, "onKeyDown", { key: "Escape", repeat: true });
      expect(r1.propagationStopped).toBe(true);
    });
    expect(h.container.byTestId("pro-beat-detection-notice")).not.toBeNull();
    act(() => {
      const r2 = callHandler(markersSec, "onKeyDown", { key: "Escape" });
      expect(r2.propagationStopped).toBe(true);
    });
    expect(h.container.byTestId("pro-beat-detection-notice")).toBeNull();
    act(() => {
      const r3 = callHandler(markersSec, "onKeyDown", { key: "Escape" });
      expect(r3.propagationStopped).toBe(false);
    });

    // Project switch discards stale in-flight beat detection
    let resolveStaleBeat!: (v: {
      sourceName: string;
      estimatedBpm: number;
      beatCount: number;
      downbeatCount: number;
      mode: "bpm_grid";
    }) => void;
    detectSpy.mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolveStaleBeat = res;
        }),
    );
    await act(async () => {
      callHandler(detectBtn, "onClick");
    });
    h.rerender(
      createElement(ProEditsInspectorTab, {
        studio: makeStudio({
          selectedClipId: "c1",
          project: { id: "proj-new", name: "N" } as never,
        }),
        selectedClip: clip,
      }),
    );
    await act(async () => {
      resolveStaleBeat({
        sourceName: "OLD",
        estimatedBpm: 99,
        beatCount: 2,
        downbeatCount: 1,
        mode: "bpm_grid",
      });
      await Promise.resolve();
    });
    expect(h.container.byTestId("pro-beat-detection-notice")).toBeNull();

    // SpeedRampCurveGraph uses fontSize="10" and semantic tokens
    const proSrc = readRepoFile("src/features/timeline/ProEditsInspectorTab.tsx");
    expect(proSrc).not.toContain('fontSize="8"');
    expect(proSrc).not.toContain('fill="#636977"');
    expect(proSrc).not.toContain('fill="#9aa0ad"');
    expect(proSrc).not.toContain("bg-[var(--bg-surface)]/75");
  });

  it("シナリオ 3: MulticamSwitcherPanel はグループ切替リセット・明示区間選択の Esc 解除・狭幅1列切替を保護する", () => {
    const groupA: MulticamGroup = {
      id: "grp-a",
      name: "収録A",
      audioMode: "follow_video",
      referenceAngleId: "cam1",
      cuts: [],
      angles: [
        {
          id: "cam1",
          index: 1,
          label: "Cam 1",
          assetId: "a1",
          assetName: "a1.mp4",
          colorHex: "#3b82f6",
          syncOffsetMs: 0,
          durationMs: 10000,
          audioFollowsVideo: true,
          waveformPeaks: [0.1, 0.9, 0.2, 0.8],
        },
        {
          id: "cam2",
          index: 2,
          label: "Cam 2",
          assetId: "a2",
          assetName: "a2.mp4",
          colorHex: "#10b981",
          syncOffsetMs: 0,
          durationMs: 10000,
          audioFollowsVideo: true,
          waveformPeaks: [0.1, 0.9, 0.2, 0.8],
        },
      ],
    };
    const groupB: MulticamGroup = { ...groupA, id: "grp-b", name: "収録B" };

    const h = mountWithHarness(
      createElement(MulticamSwitcherPanel, {
        group: groupA,
        playheadMs: 0,
        totalDurationMs: 10_000,
        onChangeGroup: vi.fn(),
        onCommitClips: vi.fn(),
      }),
    );
    const panel = must(h.container.byTestId("multicam-switcher-panel"), "panel");

    // No explicit selection -> Escape propagates
    act(() => {
      const r = callHandler(panel, "onKeyDown", { key: "Escape" });
      expect(r.propagationStopped).toBe(false);
    });

    // Click segment 0 explicitly -> Escape clears explicit selection and stops propagation
    const seg0 = must(h.container.byTestId("multicam-segment-0"), "seg0");
    act(() => {
      callHandler(seg0, "onClick");
    });
    act(() => {
      const r = callHandler(panel, "onKeyDown", { key: "Escape" });
      expect(r.propagationStopped).toBe(true);
    });

    // Commit shows badge, switching group.id clears badge & sync status
    const commitBtn = must(h.container.byTestId("multicam-commit-clips-btn"), "commitBtn");
    const syncBtn = must(h.container.byTestId("multicam-auto-sync-btn"), "syncBtn");
    act(() => {
      callHandler(syncBtn, "onClick");
      callHandler(commitBtn, "onClick");
    });
    expect(h.container.byTestId("multicam-committed-badge")).not.toBeNull();
    expect(h.container.byTestId("multicam-sync-status")).not.toBeNull();

    h.rerender(
      createElement(MulticamSwitcherPanel, {
        group: groupB,
        playheadMs: 0,
        totalDurationMs: 10_000,
        onChangeGroup: vi.fn(),
        onCommitClips: vi.fn(),
      }),
    );
    expect(h.container.byTestId("multicam-committed-badge")).toBeNull();
    expect(h.container.byTestId("multicam-sync-status")).toBeNull();

    // Responsive grid uses auto-rows-auto on narrow viewports (zero overlap) & zero translucent accent-focus
    const grid = must(h.container.byTestId("multicam-angle-grid"), "grid");
    expect(grid.getAttribute("class") ?? "").toContain("grid-cols-1");
    expect(grid.getAttribute("class") ?? "").toContain("auto-rows-auto");
    expect(grid.getAttribute("class") ?? "").toContain("sm:grid-cols-2");
    const mcSrc = readRepoFile("src/features/timeline/MulticamSwitcherPanel.tsx");
    expect(mcSrc).not.toMatch(/accent-focus\)\]\//);

    // Same-count angle swap clears committed badge
    h.rerender(
      createElement(MulticamSwitcherPanel, {
        group: groupB,
        playheadMs: 0,
        totalDurationMs: 10_000,
        onChangeGroup: vi.fn(),
        onCommitClips: vi.fn(),
      }),
    );
    act(() => {
      callHandler(must(h.container.byTestId("multicam-commit-clips-btn"), "commit2"), "onClick");
    });
    expect(h.container.byTestId("multicam-committed-badge")).not.toBeNull();
    const groupBNudged: MulticamGroup = {
      ...groupB,
      angles: groupB.angles.map((a, i) => (i === 0 ? { ...a, syncOffsetMs: 250 } : a)),
    };
    h.rerender(
      createElement(MulticamSwitcherPanel, {
        group: groupBNudged,
        playheadMs: 0,
        totalDurationMs: 10_000,
        onChangeGroup: vi.fn(),
        onCommitClips: vi.fn(),
      }),
    );
    expect(h.container.byTestId("multicam-committed-badge")).toBeNull();
  });

  it("シナリオ 3: ClipAttributesTagsPanel はギャップ詰め失敗 alert・作品切替クリア・LIFO Esc を保護する", async () => {
    const moveSpy = vi.fn().mockRejectedValueOnce(new Error("ipc fail"));
    const track = {
      id: "v1",
      name: "V1",
      kind: "video",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      clips: [makeClip("c1", "A", 0, 2000), makeClip("c2", "B", 5000, 2000)],
      subtitleCues: [],
    } as unknown as TimelineTrackDto_Serialize;

    const studioA = makeStudio(
      { moveTimelineClip: moveSpy, project: { id: "proj-a", name: "A" } as never },
      [track],
    );
    clipAttributesTagsActions.setClipTag("proj-a", "c1", "rose");

    const h = mountWithHarness(
      createElement(ClipAttributesTagsPanel, {
        studio: studioA,
        selectedTrack: track,
        selectedClip: track.clips[0],
      }),
    );

    // Gap close rejects -> role="alert"
    const closeBtn = must(h.container.byTestId("clip-gap-close-btn"), "closeBtn");
    await act(async () => {
      callHandler(closeBtn, "onClick");
      await Promise.resolve();
    });
    expect(
      must(h.container.byTestId("clip-attrs-tags-status"), "status").getAttribute("role"),
    ).toBe("alert");

    // Subsequent tag assignment replaces alert with role="status"
    act(() => {
      callHandler(must(h.container.byTestId("clip-tag-dot-teal"), "tealDot"), "onClick");
    });
    expect(
      must(h.container.byTestId("clip-attrs-tags-status"), "status").getAttribute("role"),
    ).toBe("status");

    // Open same-color list -> LIFO Esc closes list first, repeat Escape consumed, then status, then propagates
    act(() => {
      callHandler(
        must(h.container.byTestId("clip-tag-select-same-color-btn"), "sameBtn"),
        "onClick",
      );
    });
    expect(h.container.byTestId("clip-tag-same-color-list")).not.toBeNull();
    const panel = must(h.container.byTestId("clip-attributes-tags-panel"), "panel");
    act(() => {
      const rep = callHandler(panel, "onKeyDown", { key: "Escape", repeat: true });
      expect(rep.propagationStopped).toBe(true);
    });
    expect(h.container.byTestId("clip-tag-same-color-list")).not.toBeNull();
    act(() => {
      const r1 = callHandler(panel, "onKeyDown", { key: "Escape" });
      expect(r1.propagationStopped).toBe(true);
    });
    expect(h.container.byTestId("clip-tag-same-color-list")).toBeNull();
    expect(h.container.byTestId("clip-attrs-tags-status")).not.toBeNull();
    act(() => {
      const r2 = callHandler(panel, "onKeyDown", { key: "Escape" });
      expect(r2.propagationStopped).toBe(true);
    });
    expect(h.container.byTestId("clip-attrs-tags-status")).toBeNull();
    act(() => {
      const r3 = callHandler(panel, "onKeyDown", { key: "Escape" });
      expect(r3.propagationStopped).toBe(false);
    });

    // Double-click gap close keeps synchronous busyRef lock
    let resolveMove!: () => void;
    moveSpy.mockImplementationOnce(
      () =>
        new Promise<void>((res) => {
          resolveMove = res;
        }),
    );
    await act(async () => {
      callHandler(closeBtn, "onClick");
      callHandler(closeBtn, "onClick");
    });
    expect(moveSpy).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolveMove();
      await Promise.resolve();
    });

    // Project switch clears status & list
    const studioB = makeStudio(
      { moveTimelineClip: moveSpy, project: { id: "proj-b", name: "B" } as never },
      [track],
    );
    h.rerender(
      createElement(ClipAttributesTagsPanel, {
        studio: studioB,
        selectedTrack: track,
        selectedClip: track.clips[0],
      }),
    );
    expect(h.container.byTestId("clip-attrs-tags-status")).toBeNull();
  });

  it("シナリオ 1 & 3: ImageSequencePanel はループ回数下書き・空指定画像保護・連番切替初期化・書き出し連打防止と失敗通知・キャンセル保護を行う", async () => {
    imageSequenceStoreActions.importFromPaths(["a_01.png", "a_03.png"], {
      clipId: "seq-a",
      name: "連番A",
    });
    imageSequenceStoreActions.importFromPaths(["b_01.png", "b_02.png"], {
      clipId: "seq-b",
      name: "連番B",
    });
    imageSequenceStoreActions.selectSequence("seq-a");

    const studio = makeStudio({ selectedClipId: "seq-a" });
    const h = mountWithHarness(
      createElement(ImageSequencePanel, {
        studio,
        selectedClip: makeClip("seq-a", "連番A"),
      }),
    );

    // Step preview to frame 1 so we can prove mid-typing loop input does NOT reset previewIndex
    act(() => {
      callHandler(must(h.container.byTestId("image-sequence-step-next-btn"), "next"), "onClick");
    });
    expect(
      must(h.container.byTestId("image-sequence-preview-counter"), "ctr").textContent,
    ).toContain("再生 2/");

    // Loop input draft typing '10' does not eagerly reset previewIndex
    const loopInput = must(h.container.byTestId("image-sequence-loop-input"), "loopInput");
    expect(loopInput.type).toBe("text");
    act(() => {
      callHandler(loopInput, "onChange", { target: { value: "" } });
    });
    expect(loopInput.value).toBe("");
    expect(
      must(h.container.byTestId("image-sequence-preview-counter"), "ctr").textContent,
    ).toContain("再生 2/");
    act(() => {
      callHandler(loopInput, "onChange", { target: { value: "１０" } });
      callHandler(loopInput, "onKeyDown", { key: "Enter" });
      callHandler(loopInput, "onBlur");
    });
    expect(getImageSequenceState().sequences.find((s) => s.clipId === "seq-a")?.loopCount).toBe(10);

    // Substitute path whitespace commit reverts & shows role="alert" instead of throwing
    act(() => {
      callHandler(must(h.container.byTestId("gap-policy-substitute_path"), "subBtn"), "onClick");
    });
    const subInput = must(h.container.byTestId("gap-substitute-path-input"), "subInput");
    act(() => {
      callHandler(subInput, "onChange", { target: { value: "   " } });
      callHandler(subInput, "onKeyDown", { key: "Enter" });
    });
    expect(must(h.container.byTestId("image-sequence-error"), "err").getAttribute("role")).toBe(
      "alert",
    );
    expect(subInput.value.trim().length).toBeGreaterThan(0);

    // Empty files[] preserves prior error
    const fileInput = must(h.container.byTestId("image-sequence-file-input"), "fileInput");
    act(() => {
      callHandler(fileInput, "onChange", { target: { files: [], value: "" } });
    });
    expect(h.container.byTestId("image-sequence-error")).not.toBeNull();

    // Click replace-slot-btn-3 THEN fire native cancel -> preserves error and clears pending replacement
    act(() => {
      callHandler(must(h.container.byTestId("replace-slot-btn-3"), "rep3"), "onClick");
    });
    const replaceInput = must(
      h.container.byTestId("image-sequence-replace-file-input"),
      "replaceInput",
    );
    act(() => {
      replaceInput.dispatchEvent({ type: "cancel", bubbles: false });
    });
    expect(h.container.byTestId("image-sequence-error")).not.toBeNull();

    // Signed + clamp loop test (e.g. "+999" clamps to max, "0" clamps to min)
    act(() => {
      callHandler(loopInput, "onChange", { target: { value: "+999" } });
    });
    act(() => {
      callHandler(loopInput, "onKeyDown", { key: "Enter" });
    });
    expect(getImageSequenceState().sequences.find((s) => s.clipId === "seq-a")?.loopCount).toBe(
      IMAGE_SEQUENCE_LOOP_MAX,
    );

    // Reverse toggle clears localError
    act(() => {
      callHandler(must(h.container.byTestId("image-sequence-reverse-toggle"), "rev"), "onClick");
    });
    expect(h.container.byTestId("image-sequence-error")).toBeNull();

    // Start preview playback -> switching sequence A -> B stops playback & resets previewIndex to 0
    const playBtn = must(h.container.byTestId("image-sequence-preview-play-btn"), "playBtn");
    act(() => {
      callHandler(playBtn, "onClick");
    });
    expect(playBtn.getAttribute("aria-pressed")).toBe("true");
    h.rerender(
      createElement(ImageSequencePanel, {
        studio: makeStudio({ selectedClipId: "seq-b" }),
        selectedClip: makeClip("seq-b", "連番B"),
      }),
    );
    expect(
      must(h.container.byTestId("image-sequence-preview-play-btn"), "playBtnB").getAttribute(
        "aria-pressed",
      ),
    ).toBe("false");
    expect(
      must(h.container.byTestId("image-sequence-preview-counter"), "ctr").textContent,
    ).toContain("再生 1/");
    expect(h.container.byTestId("image-sequence-error")).toBeNull();

    // Export double-click synchronous guard + rejection alert hides stale lastExportSummary
    let rejectExport!: (err: Error) => void;
    const exportSpy = vi
      .spyOn(imageSequenceStoreActions, "exportTransparentSequence")
      .mockImplementation(
        () =>
          new Promise((_res, rej) => {
            rejectExport = rej;
          }),
      );
    const exportBtn = must(h.container.byTestId("png-seq-export-btn"), "exportBtn");
    await act(async () => {
      callHandler(exportBtn, "onClick");
      callHandler(exportBtn, "onClick");
    });
    expect(exportSpy).toHaveBeenCalledTimes(1);
    expect(exportBtn.disabled).toBe(true);
    await act(async () => {
      rejectExport(new Error("disk full"));
      await Promise.resolve();
    });
    expect(must(h.container.byTestId("image-sequence-error"), "err").getAttribute("role")).toBe(
      "alert",
    );
    expect(h.container.byTestId("png-seq-export-summary")).toBeNull();
    expect(exportBtn.disabled).toBe(false);

    // Clear button uses WCAG AA danger hover tokens (no bare --status-danger)
    const imgSrc = readRepoFile("src/features/timeline/ImageSequencePanel.tsx");
    expect(imgSrc).not.toContain("hover:text-[var(--status-danger)]");
  });

  it("シナリオ 3 & 4: AutoCutScenePanel は連打抑止・失敗alert→成功status・stale破棄・checkbox含めたEsc消去を守り、全6パネルが規約を満たす", async () => {
    const clipA = makeClip("c1", "A", 0, 4000);
    const clipB = makeClip("c2", "B", 4000, 4000);
    const extractSpy = vi.spyOn(autoCutEngine, "extractEnvelopeFromMediaUrl");

    // 1. Analyze rejection -> role="alert"
    let rejectAnalyze!: (err: Error) => void;
    extractSpy.mockImplementationOnce(
      () =>
        new Promise((_res, rej) => {
          rejectAnalyze = rej;
        }),
    );
    const h = mountWithHarness(
      createElement(AutoCutScenePanel, {
        studio: makeStudio({ selectedClipId: "c1" }),
        selectedClip: clipA,
        initialOpen: true,
        initialMode: "silence",
      }),
    );
    const analyzeBtn = must(h.container.byTestId("silence-analyze-btn"), "analyzeBtn");
    // Double-click synchronously calls extractEnvelopeFromMediaUrl ONCE
    await act(async () => {
      callHandler(analyzeBtn, "onClick");
      callHandler(analyzeBtn, "onClick");
    });
    expect(extractSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      rejectAnalyze(new Error("decode fail"));
      await Promise.resolve();
    });
    expect(must(h.container.byTestId("auto-cut-scene-feedback"), "fb").getAttribute("role")).toBe(
      "alert",
    );

    // 2. Repeat Escape consumed, single Escape dismisses feedback, next Escape propagates
    const body = must(h.container.byTestId("auto-cut-scene-body"), "body");
    act(() => {
      const rep = callHandler(body, "onKeyDown", { key: "Escape", repeat: true });
      expect(rep.propagationStopped).toBe(true);
    });
    expect(h.container.byTestId("auto-cut-scene-feedback")).not.toBeNull();
    act(() => {
      const r1 = callHandler(body, "onKeyDown", { key: "Escape" });
      expect(r1.propagationStopped).toBe(true);
    });
    expect(h.container.byTestId("auto-cut-scene-feedback")).toBeNull();
    act(() => {
      const r2 = callHandler(body, "onKeyDown", { key: "Escape" });
      expect(r2.propagationStopped).toBe(false);
    });

    // 3. Stale async response discarded after clip switch A -> B
    let resolveStale!: (
      v: Awaited<ReturnType<typeof autoCutEngine.extractEnvelopeFromMediaUrl>>,
    ) => void;
    extractSpy.mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolveStale = res;
        }),
    );
    await act(async () => {
      callHandler(analyzeBtn, "onClick");
    });
    h.rerender(
      createElement(AutoCutScenePanel, {
        studio: makeStudio({ selectedClipId: "c2" }),
        selectedClip: clipB,
        initialOpen: true,
        initialMode: "silence",
      }),
    );
    await act(async () => {
      resolveStale({
        envelope: [{ offsetMs: 0, durationMs: 4000, peak: 0.002, rms: 0.001, db: -55 }],
        sourceMode: "waveform_peaks",
      });
      await Promise.resolve();
    });
    expect(h.container.byTestId("silence-envelope-placeholder")).not.toBeNull();

    // 4. Missing track on apply -> role="alert" (not silent return)
    extractSpy.mockResolvedValueOnce({
      envelope: [
        { offsetMs: 0, durationMs: 1000, peak: 0.5, rms: 0.35, db: -10 },
        { offsetMs: 1000, durationMs: 2000, peak: 0.002, rms: 0.001, db: -55 },
        { offsetMs: 3000, durationMs: 1000, peak: 0.5, rms: 0.35, db: -10 },
      ],
      sourceMode: "waveform_peaks",
    });
    h.rerender(
      createElement(AutoCutScenePanel, {
        studio: makeStudio({ selectedClipId: "c1" }, []),
        selectedClip: clipA,
        initialOpen: true,
        initialMode: "silence",
      }),
    );
    await act(async () => {
      callHandler(must(h.container.byTestId("silence-analyze-btn"), "a2"), "onClick");
      await Promise.resolve();
    });
    await act(async () => {
      callHandler(must(h.container.byTestId("silence-apply-cut-btn"), "applyBtn"), "onClick");
      await Promise.resolve();
    });
    expect(
      must(h.container.byTestId("auto-cut-scene-feedback"), "noTrackAlert").getAttribute("role"),
    ).toBe("alert");

    // Static contract audit across all 6 panels
    const files = [
      "src/features/timeline/ProEditsInspectorTab.tsx",
      "src/features/timeline/MarkersBeatPanel.tsx",
      "src/features/timeline/AutoCutScenePanel.tsx",
      "src/features/timeline/MulticamSwitcherPanel.tsx",
      "src/features/timeline/ClipAttributesTagsPanel.tsx",
      "src/features/timeline/ImageSequencePanel.tsx",
    ];
    for (const f of files) {
      const src = readRepoFile(f);
      expect(src, `${f} sub-10px class`).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
      expect(src, `${f} sub-10px SVG`).not.toMatch(/fontSize="(?:[0-9]|9\.5)"/);
      expect(src, `${f} dim disabled:opacity`).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
      expect(src, `${f} translucent accent-focus`).not.toMatch(/accent-focus\)\]\//);
    }

    const markersSrc = readRepoFile("src/features/timeline/MarkersBeatPanel.tsx");
    expect(markersSrc).not.toMatch(/\bborder-white\b|\bborder-black\b|\bring-white\b/);
    expect(markersSrc).not.toMatch(/pointer-events-none opacity-60/);
  });
});
