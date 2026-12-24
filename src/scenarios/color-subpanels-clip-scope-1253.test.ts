import { act, createElement, Fragment, StrictMode, useLayoutEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  type ColorMatchWipeConfig,
  ColorMatchWipePanel,
  createDefaultColorMatchWipeConfig,
} from "../features/color/ColorMatchWipePanel";
import { clipColorMatchActions } from "../features/color/clipColorMatchStore";
import { clipLutActions } from "../features/color/clipLutStore";
import { createDefaultLutGradingState, LutBrowserPanel } from "../features/color/LutBrowserPanel";
import { ColorNodeGraphPanel } from "../features/timeline/ColorNodeGraphPanel";
import { ColorWheelsPanel } from "../features/timeline/ColorWheelsPanel";
import { colorCurvesPresetActions } from "../features/timeline/colorCurvesPresetStore";
import {
  buildColorCurvesKey,
  COLOR_CURVES_STORAGE_KEY,
  colorCurvesActions,
  getClipColorCurvesHistoryCounts,
  getColorCurvesStoreSnapshot,
  resolveClipColorCurves,
} from "../features/timeline/colorCurvesStore";
import { createDefaultColorNodeGraph } from "../features/timeline/colorNodeGraphEngine";
import { colorNodeGraphActions } from "../features/timeline/colorNodeGraphStore";
import { FilmLookPanel } from "../features/timeline/FilmLookPanel";
import { createDefaultFilmLookSpec } from "../features/timeline/filmLookEngine";
import { filmLookPresetActions } from "../features/timeline/filmLookPresetStore";
import { filmLookActions } from "../features/timeline/filmLookStore";
import { HslQualifierPanel } from "../features/timeline/HslQualifierPanel";
import { createDefaultHslQualifierConfig } from "../features/timeline/hslQualifierEngine";
import { hslQualifierPresetActions } from "../features/timeline/hslQualifierPresetStore";
import { PowerGradesGalleryPanel } from "../features/timeline/PowerGradesGalleryPanel";
import { PowerWindowPanel } from "../features/timeline/PowerWindowPanel";
import {
  getBuiltInPowerGrades,
  powerGradesStoreActions,
} from "../features/timeline/powerGradesEngine";
import { createDefaultPowerWindowConfig } from "../features/timeline/powerWindowEngine";
import { powerWindowPresetActions } from "../features/timeline/powerWindowPresetStore";
import { proEditsStoreActions } from "../features/timeline/proEditsStore";
import type { TimelineClipDto_Serialize } from "../generated/bindings";

interface ListenerEntry {
  fn: (ev: unknown) => void;
  capture: boolean;
}

class MiniNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: MiniDocument | null;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  private listeners = new Map<string, ListenerEntry[]>();

  constructor(nodeType: number, nodeName: string, doc: MiniDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }
  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    child.parentNode = this;
    if (idx < 0) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
    return child;
  }
  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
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
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(rawEv: Record<string, unknown>): boolean {
    const type = String(rawEv.type ?? "");
    const ev: Record<string, unknown> = {
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        ev.defaultPrevented = true;
      },
      stopPropagation() {
        ev.propagationStopped = true;
      },
      ...rawEv,
      target: rawEv.target ?? this,
    };
    const list = [...(this.listeners.get(type) ?? [])];
    for (const item of list) item.fn(ev);
    return !ev.defaultPrevented;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(new MiniText(v, this.ownerDocument));
  }
  contains(node: MiniNode | null): boolean {
    let cur: MiniNode | null = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(text: string, doc: MiniDocument | null) {
    super(3, "#text", doc);
    this.data = text;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = String(v);
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(v: string) {
    this.data = String(v);
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  open = false;
  files: unknown[] = [];
  private _selected = false;

  get selected(): boolean {
    return this._selected;
  }
  set selected(v: boolean) {
    this._selected = Boolean(v);
    if (this._selected && this.tagName === "OPTION" && this.parentNode) {
      for (const sibling of this.parentNode.childNodes) {
        if (sibling !== this && sibling instanceof MiniElement && sibling.tagName === "OPTION") {
          sibling._selected = false;
        }
      }
    }
  }

  constructor(tag: string, doc: MiniDocument | null, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, String(v));
    if (k === "value") this.value = String(v);
    if (k === "disabled") this.disabled = true;
    if (k === "checked") this.checked = true;
    if (k === "open") this.open = true;
  }
  getAttribute(k: string): string | null {
    if (k === "value") return this.value;
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
    if (k === "disabled") this.disabled = false;
    if (k === "checked") this.checked = false;
    if (k === "open") this.open = false;
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  get options(): MiniElement[] {
    return this.childNodes.filter(
      (c): c is MiniElement => c instanceof MiniElement && c.tagName === "OPTION",
    );
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
    const props = getReactProps(this);
    if (typeof props.onFocus === "function") {
      props.onFocus({ target: this, currentTarget: this });
    }
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
    const props = getReactProps(this);
    if (typeof props.onBlur === "function") {
      props.onBlur({ target: this, currentTarget: this });
    }
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  hasPointerCapture(): boolean {
    return false;
  }
  getContext() {
    return null;
  }
  getBoundingClientRect() {
    return {
      left: 0,
      top: 0,
      width: 240,
      height: 120,
      right: 240,
      bottom: 120,
      x: 0,
      y: 0,
      toJSON() {
        return {};
      },
    };
  }
  findAll(predicate: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (n: MiniNode) => {
      if (n instanceof MiniElement && predicate(n)) out.push(n);
      for (const c of n.childNodes) walk(c);
    };
    walk(this);
    return out;
  }
  findAllByTestId(id: string): MiniElement[] {
    return this.findAll((el) => el.attrs.get("data-testid") === id);
  }
  findByTestId(id: string): MiniElement | null {
    return this.findAllByTestId(id)[0] ?? null;
  }
}

class MiniDocument extends MiniNode {
  activeElement: MiniElement | null = null;
  defaultView: MiniWindow | null = null;
  body: MiniElement;
  documentElement: MiniElement;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this, ns);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }
  createComment(text: string): MiniText {
    return new MiniText(`<!--${text}-->`, this);
  }
}

class MiniIFrameElement extends MiniElement {}
class MiniShadowRoot extends MiniNode {}

class MiniWindow {
  HTMLElement = MiniElement;
  HTMLIFrameElement = MiniIFrameElement;
  SVGElement = MiniElement;
  Element = MiniElement;
  Node = MiniNode;
  ShadowRoot = MiniShadowRoot;
  document: MiniDocument | null = null;
  setTimeout = globalThis.setTimeout.bind(globalThis);
  clearTimeout = globalThis.clearTimeout.bind(globalThis);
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
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(rawEv: Record<string, unknown>): boolean {
    const type = String(rawEv.type ?? "");
    const ev: Record<string, unknown> = {
      defaultPrevented: false,
      preventDefault() {
        ev.defaultPrevented = true;
      },
      stopPropagation() {},
      ...rawEv,
    };
    const list = [...(this.listeners.get(type) ?? [])];
    for (const item of list) item.fn(ev);
    return !ev.defaultPrevented;
  }
}

function getReactProps(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  return key ? ((el as unknown as Record<string, Record<string, unknown>>)[key] ?? {}) : {};
}

function clickEl(el: MiniElement) {
  if (el.disabled) return;
  const props = getReactProps(el);
  if (typeof props.onClick === "function") {
    props.onClick({
      target: el,
      currentTarget: el,
      preventDefault() {},
      stopPropagation() {},
    });
  }
}

function setInputValue(el: MiniElement, nextValue: string) {
  el.value = nextValue;
  const props = getReactProps(el);
  if (typeof props.onChange === "function") {
    props.onChange({
      target: el,
      currentTarget: el,
      preventDefault() {},
      stopPropagation() {},
    });
  }
}

function fireFileChange(el: MiniElement, file: unknown) {
  el.files = [file];
  const props = getReactProps(el);
  if (typeof props.onChange === "function") {
    props.onChange({
      target: el,
      currentTarget: el,
      preventDefault() {},
      stopPropagation() {},
    });
  }
}

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    key(i: number) {
      return [...map.keys()][i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, String(v));
    },
  };
}

function makeClip(id: string, name: string): TimelineClipDto_Serialize {
  return {
    id,
    name,
    assetId: `asset_${id}`,
    kind: "video",
    startMs: 0,
    durationMs: 5000,
    inPointMs: 0,
    speed: 1,
    opacity: 1,
    muted: false,
    blendMode: "normal",
    transform: {
      scaleX: 1,
      scaleY: 1,
      positionX: 0,
      positionY: 0,
      rotationDeg: 0,
      anchorX: 0.5,
      anchorY: 0.5,
      flipH: false,
      flipV: false,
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
  } as unknown as TimelineClipDto_Serialize;
}

function makeStudio(
  projectId: string | undefined,
  tracks: { id: string; name: string; clips: TimelineClipDto_Serialize[] }[],
  selectedClipId: string | null,
  overrides: Record<string, unknown> = {},
): StudioStateController {
  return {
    project:
      projectId === undefined
        ? null
        : {
            id: projectId,
            name: `Project ${projectId}`,
            canvas: { width: 1920, height: 1080 },
          },
    timeline: {
      id: "tl_1253",
      name: "Main",
      fpsNum: 30,
      fpsDen: 1,
      totalDurationMs: 15000,
      audioMixPreset: "standard",
      tracks: tracks.map((t) => ({
        id: t.id,
        name: t.name,
        kind: "video",
        muted: false,
        solo: false,
        hidden: false,
        locked: false,
        clips: t.clips,
        subtitleCues: [],
        defaultSubtitleStyle: null,
      })),
      markers: [],
      beatMarkersMs: [],
    },
    workspace: "timeline",
    activeStudioMode: "timeline",
    density: "laptop",
    exportModalOpen: false,
    selectedTrackId: tracks[0]?.id ?? null,
    selectedClipId,
    updateSelectedClipAdjustment: vi.fn(async () => undefined),
    batchUpdateClipAdjustments: vi.fn(async () => undefined),
    syncClipAdvancedColor: vi.fn(async () => undefined),
    upsertCustomLut: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as StudioStateController;
}

function createHarness() {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevLS = (globalThis as Record<string, unknown>).localStorage;
  const prevSS = (globalThis as Record<string, unknown>).sessionStorage;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevHTMLIFrameElement = (globalThis as Record<string, unknown>).HTMLIFrameElement;
  const prevSVGElement = (globalThis as Record<string, unknown>).SVGElement;
  const prevElement = (globalThis as Record<string, unknown>).Element;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevShadowRoot = (globalThis as Record<string, unknown>).ShadowRoot;
  const prevFileReader = (globalThis as Record<string, unknown>).FileReader;
  const prevCreateImageBitmap = (globalThis as Record<string, unknown>).createImageBitmap;

  const doc = new MiniDocument();
  const win = new MiniWindow();
  doc.defaultView = win;
  win.document = doc;
  const storage = makeMemoryStorage();
  const container = doc.createElement("div");
  doc.body.appendChild(container);

  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).localStorage = storage;
  (globalThis as Record<string, unknown>).sessionStorage = storage;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as Record<string, unknown>).HTMLElement = MiniElement;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = MiniIFrameElement;
  (globalThis as Record<string, unknown>).SVGElement = MiniElement;
  (globalThis as Record<string, unknown>).Element = MiniElement;
  (globalThis as Record<string, unknown>).Node = MiniNode;
  (globalThis as Record<string, unknown>).ShadowRoot = MiniShadowRoot;

  let root: Root | null = null;
  return {
    doc,
    win,
    storage,
    container,
    async render(el: ReturnType<typeof createElement>) {
      if (!root) root = createRoot(container as unknown as Element);
      await act(async () => {
        root?.render(createElement(StrictMode, null, el));
      });
    },
    async cleanup() {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).localStorage = prevLS;
      (globalThis as Record<string, unknown>).sessionStorage = prevSS;
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
      (globalThis as Record<string, unknown>).HTMLIFrameElement = prevHTMLIFrameElement;
      (globalThis as Record<string, unknown>).SVGElement = prevSVGElement;
      (globalThis as Record<string, unknown>).Element = prevElement;
      (globalThis as Record<string, unknown>).Node = prevNode;
      (globalThis as Record<string, unknown>).ShadowRoot = prevShadowRoot;
      (globalThis as Record<string, unknown>).FileReader = prevFileReader;
      (globalThis as Record<string, unknown>).createImageBitmap = prevCreateImageBitmap;
      if (prevNavDesc) {
        Object.defineProperty(globalThis, "navigator", prevNavDesc);
      }
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct;
    },
  };
}

function LayoutEffectProbe({ trigger, onCommit }: { trigger: boolean; onCommit: () => void }) {
  useLayoutEffect(() => {
    if (trigger) onCommit();
  }, [trigger, onCommit]);
  return null;
}

function ScopeBounceHarness({
  initialScope,
  bounceScope,
  onRegisterSetter,
  onBounce,
  renderChild,
}: {
  initialScope: string;
  bounceScope: string;
  onRegisterSetter: (setter: (s: string) => void) => void;
  onBounce: () => void;
  renderChild: (scope: string) => ReturnType<typeof createElement>;
}) {
  const [scope, setScope] = useState(initialScope);
  onRegisterSetter(setScope);
  return createElement(
    Fragment,
    null,
    renderChild(scope),
    createElement(LayoutEffectProbe, {
      trigger: scope === bounceScope,
      onCommit: () => {
        setScope(initialScope);
        onBounce();
      },
    }),
  );
}

class FakeFileReader {
  static instances: FakeFileReader[] = [];
  static throwOnAbort = false;
  result: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;
  readStarted = false;
  constructor() {
    FakeFileReader.instances.push(this);
  }
  readAsText() {
    this.readStarted = true;
  }
  abort() {
    this.aborted = true;
    if (FakeFileReader.throwOnAbort) {
      throw new Error("abort boom");
    }
  }
}

function makeBlobWithoutText(name: string): Blob & { name: string } {
  const b = new Blob(["dummy"], { type: "application/json" }) as Blob & {
    name: string;
    text?: () => Promise<string>;
  };
  Object.defineProperty(b, "text", { value: undefined, configurable: true });
  b.name = name;
  return b;
}

function resetAllStores() {
  colorCurvesActions.resetAll({ clearStorage: true });
  colorCurvesPresetActions.resetAllForTests();
  colorNodeGraphActions.resetAll();
  filmLookActions.resetAll();
  filmLookPresetActions.resetStoreForTests(true);
  powerWindowPresetActions.resetStoreForTests(true);
  hslQualifierPresetActions.resetAllForTests();
  powerGradesStoreActions.resetPowerGradesState();
  proEditsStoreActions.resetPowerWindow("clip_a");
  proEditsStoreActions.resetPowerWindow("clip_b");
  proEditsStoreActions.resetHslQualifier("clip_a");
  proEditsStoreActions.resetHslQualifier("clip_b");
  clipLutActions.resetClipLutState({ clearStorage: true });
  clipColorMatchActions.resetClipColorMatchState({ clearStorage: true });
}

describe("Issue #1253: 色調補助調整 7 画面のクリップ別スコープ完全分離と colorCurvesStore キー衝突解消", () => {
  let harness: ReturnType<typeof createHarness>;

  beforeEach(() => {
    FakeFileReader.instances = [];
    FakeFileReader.throwOnAbort = false;
    harness = createHarness();
    resetAllStores();
  });

  afterEach(async () => {
    await harness.cleanup();
    resetAllStores();
  });

  it("シナリオ 1 & 2: ColorWheelsPanel 経由で補助調整 7 画面の A/B 控え・下書き・検索・絞り込み・共有ドロワー・一時通知・PowerGrades履歴が完全分離される", async () => {
    const clipA = makeClip("clip_a", "Clip A");
    const clipB = makeClip("clip_b", "Clip B");
    const studioA = makeStudio(
      "proj_1",
      [{ id: "v1", name: "V1", clips: [clipA, clipB] }],
      "clip_a",
    );
    const studioB = makeStudio(
      "proj_1",
      [{ id: "v1", name: "V1", clips: [clipA, clipB] }],
      "clip_b",
    );

    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: studioA,
        selectedClip: clipA,
        initialColorMatchOpen: true,
        initialLutOpen: true,
        initialPowerWindowOpen: true,
        initialHslQualifierOpen: true,
        initialNodeGraphOpen: true,
        initialFilmLookOpen: true,
        initialPowerGradesOpen: true,
      }),
    );

    await act(async () => {
      // 1) ColorMatchWipePanel
      clickEl(harness.container.findByTestId("color-match-capture-slot-a") as MiniElement);
      setInputValue(
        harness.container.findByTestId("color-match-preset-name-input") as MiniElement,
        "CM名A",
      );
      setInputValue(
        harness.container.findByTestId("color-match-preset-note-input") as MiniElement,
        "CMメモA",
      );
      setInputValue(
        harness.container.findByTestId("color-match-preset-search-input") as MiniElement,
        "CM検索A",
      );
      clickEl(harness.container.findByTestId("color-match-preset-fav-filter") as MiniElement);
      clickEl(harness.container.findByTestId("color-match-share-toggle") as MiniElement);

      // 2) LutBrowserPanel
      clickEl(harness.container.findByTestId("lut-ab-capture-a-btn") as MiniElement);
      setInputValue(harness.container.findByTestId("lut-search-input") as MiniElement, "LUT検索A");
      clickEl(harness.container.findByTestId("lut-filter-favorites-btn") as MiniElement);
      clickEl(harness.container.findByTestId("lut-collection-toggle-btn") as MiniElement);

      // 3) PowerWindowPanel
      clickEl(harness.container.findByTestId("power-window-ab-capture-a-btn") as MiniElement);
      setInputValue(
        harness.container.findByTestId("power-window-save-name-input") as MiniElement,
        "PW名A",
      );
      setInputValue(
        harness.container.findByTestId("power-window-save-note-input") as MiniElement,
        "PWメモA",
      );
      setInputValue(
        harness.container.findByTestId("power-window-preset-search") as MiniElement,
        "PW検索A",
      );
      clickEl(harness.container.findByTestId("power-window-favorites-filter-btn") as MiniElement);
      clickEl(harness.container.findByTestId("power-window-share-toggle-btn") as MiniElement);

      // 4) HslQualifierPanel
      clickEl(harness.container.findByTestId("hsl-qualifier-save-a-btn") as MiniElement);
      setInputValue(
        harness.container.findByTestId("hsl-qualifier-preset-name-input") as MiniElement,
        "HSL名A",
      );
      setInputValue(
        harness.container.findByTestId("hsl-qualifier-preset-note-input") as MiniElement,
        "HSLメモA",
      );
      clickEl(
        harness.container.findByTestId("hsl-qualifier-preset-draft-fav-toggle") as MiniElement,
      );
      setInputValue(
        harness.container.findByTestId("hsl-qualifier-preset-search-input") as MiniElement,
        "HSL検索A",
      );
      clickEl(harness.container.findByTestId("hsl-qualifier-preset-fav-filter") as MiniElement);
      clickEl(harness.container.findByTestId("hsl-qualifier-exchange-toggle") as MiniElement);

      // 5) FilmLookPanel
      clickEl(harness.container.findByTestId("film-look-ab-capture-a-btn") as MiniElement);
      setInputValue(
        harness.container.findByTestId("film-look-save-name-input") as MiniElement,
        "FL名A",
      );
      setInputValue(
        harness.container.findByTestId("film-look-save-note-input") as MiniElement,
        "FLメモA",
      );
      setInputValue(
        harness.container.findByTestId("film-look-recipe-search") as MiniElement,
        "FL検索A",
      );
      clickEl(harness.container.findByTestId("film-look-favorites-filter-btn") as MiniElement);
      clickEl(harness.container.findByTestId("film-look-share-toggle-btn") as MiniElement);

      // 6) ColorNodeGraphPanel
      setInputValue(
        harness.container.findByTestId("color-node-preset-name") as MiniElement,
        "N名A",
      );
      setInputValue(
        harness.container.findByTestId("color-node-preset-memo") as MiniElement,
        "NメモA",
      );
      setInputValue(
        harness.container.findByTestId("color-node-preset-search") as MiniElement,
        "N検索A",
      );
      clickEl(harness.container.findByTestId("color-node-fav-filter") as MiniElement);
      clickEl(harness.container.findByTestId("color-node-json-toggle") as MiniElement);

      // 7) PowerGradesGalleryPanel
      setInputValue(
        harness.container.findByTestId("powergrades-still-name-input") as MiniElement,
        "PG名A",
      );
      setInputValue(
        harness.container.findByTestId("powergrades-search-input") as MiniElement,
        "PG検索A",
      );
      clickEl(harness.container.findByTestId("powergrades-share-toggle-btn") as MiniElement);
      // Save still so PowerGrades feedback appears and apply first still to build historyState
      clickEl(harness.container.findByTestId("powergrades-grab-still-btn") as MiniElement);
    });

    // Apply first built-in still to push PowerGrades historyState
    const pgApplyBtn = harness.container.findAll((el) =>
      (el.getAttribute("data-testid") ?? "").startsWith("powergrades-apply-"),
    )[0];
    if (pgApplyBtn) {
      await act(async () => {
        clickEl(pgApplyBtn);
      });
    }
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // Switch to Clip B (same default state)
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: studioB,
        selectedClip: clipB,
        initialColorMatchOpen: true,
        initialLutOpen: true,
        initialPowerWindowOpen: true,
        initialHslQualifierOpen: true,
        initialNodeGraphOpen: true,
        initialFilmLookOpen: true,
        initialPowerGradesOpen: true,
      }),
    );

    // Assert ALL 7 panels reset cleanly
    // 1) ColorMatch
    expect(harness.container.findByTestId("color-match-ab-toggle")?.disabled).toBe(true);
    expect(
      (harness.container.findByTestId("color-match-preset-name-input") as MiniElement).value,
    ).toBe("");
    expect(
      (harness.container.findByTestId("color-match-preset-note-input") as MiniElement).value,
    ).toBe("");
    expect(
      (harness.container.findByTestId("color-match-preset-search-input") as MiniElement).value,
    ).toBe("");
    expect(
      harness.container.findByTestId("color-match-preset-fav-filter")?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(harness.container.findByTestId("color-match-share-drawer")).toBeNull();
    expect(harness.container.findByTestId("color-match-feedback")).toBeNull();

    // 2) LutBrowser
    expect(harness.container.findByTestId("lut-ab-toggle-btn")?.disabled).toBe(true);
    expect((harness.container.findByTestId("lut-search-input") as MiniElement).value).toBe("");
    expect(
      harness.container.findByTestId("lut-filter-favorites-btn")?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(harness.container.findByTestId("lut-collection-panel")).toBeNull();
    expect(harness.container.findByTestId("lut-export-notice")).toBeNull();

    // 3) PowerWindow
    expect(harness.container.findByTestId("power-window-ab-switch-btn")?.disabled).toBe(true);
    expect(
      (harness.container.findByTestId("power-window-save-name-input") as MiniElement).value,
    ).toBe("");
    expect(
      (harness.container.findByTestId("power-window-save-note-input") as MiniElement).value,
    ).toBe("");
    expect(
      (harness.container.findByTestId("power-window-preset-search") as MiniElement).value,
    ).toBe("");
    expect(
      harness.container
        .findByTestId("power-window-favorites-filter-btn")
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(harness.container.findByTestId("power-window-exchange-drawer")).toBeNull();
    expect(harness.container.findByTestId("power-window-feedback")).toBeNull();

    // 4) HslQualifier
    expect(harness.container.findByTestId("hsl-qualifier-ab-toggle")?.disabled).toBe(true);
    expect(
      (harness.container.findByTestId("hsl-qualifier-preset-name-input") as MiniElement).value,
    ).toBe("");
    expect(
      (harness.container.findByTestId("hsl-qualifier-preset-note-input") as MiniElement).value,
    ).toBe("");
    expect(
      harness.container
        .findByTestId("hsl-qualifier-preset-draft-fav-toggle")
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(
      (harness.container.findByTestId("hsl-qualifier-preset-search-input") as MiniElement).value,
    ).toBe("");
    expect(
      harness.container
        .findByTestId("hsl-qualifier-preset-fav-filter")
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(harness.container.findByTestId("hsl-qualifier-exchange-drawer")).toBeNull();
    expect(harness.container.findByTestId("hsl-qualifier-preset-feedback")).toBeNull();

    // 5) FilmLook
    expect(harness.container.findByTestId("film-look-ab-switch-btn")?.disabled).toBe(true);
    expect((harness.container.findByTestId("film-look-save-name-input") as MiniElement).value).toBe(
      "",
    );
    expect((harness.container.findByTestId("film-look-save-note-input") as MiniElement).value).toBe(
      "",
    );
    expect((harness.container.findByTestId("film-look-recipe-search") as MiniElement).value).toBe(
      "",
    );
    expect(
      harness.container
        .findByTestId("film-look-favorites-filter-btn")
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(harness.container.findByTestId("film-look-exchange-drawer")).toBeNull();
    expect(harness.container.findByTestId("film-look-feedback")).toBeNull();

    // 6) ColorNodeGraph
    expect((harness.container.findByTestId("color-node-preset-name") as MiniElement).value).toBe(
      "",
    );
    expect((harness.container.findByTestId("color-node-preset-memo") as MiniElement).value).toBe(
      "",
    );
    expect((harness.container.findByTestId("color-node-preset-search") as MiniElement).value).toBe(
      "",
    );
    expect(
      harness.container.findByTestId("color-node-fav-filter")?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(harness.container.findByTestId("color-node-json-drawer")).toBeNull();
    expect(harness.container.findByTestId("color-node-feedback")).toBeNull();

    // 7) PowerGradesGallery (drafts/feedback/historyState reset)
    expect(
      (harness.container.findByTestId("powergrades-still-name-input") as MiniElement).value,
    ).toBe("");
    expect((harness.container.findByTestId("powergrades-search-input") as MiniElement).value).toBe(
      "",
    );
    expect(harness.container.findByTestId("powergrades-share-drawer")).toBeNull();
    expect(harness.container.findByTestId("powergrades-status")).toBeNull();
    expect(harness.container.findByTestId("powergrades-undo-btn")?.disabled).toBe(true);

    // Scenario 5: No orphaned Escape handler
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(invokeTopModalEscapeHandler()).toBe(false);
  });

  it("シナリオ 3-1: FileReader 進行中のクリップ切替で abort() が呼ばれ、遅着 onload/onerror/onabort と abort 例外がすべて無視される（3 パネル）", async () => {
    (globalThis as Record<string, unknown>).FileReader = FakeFileReader;

    // 1) LutBrowserPanel
    const onLutImport = vi.fn();
    const onLutChange = vi.fn();
    await harness.render(
      createElement(LutBrowserPanel, {
        ...createDefaultLutGradingState(),
        scopeKey: "scope-A",
        onChange: onLutChange,
        onImportLut: onLutImport,
      }),
    );
    await act(async () => {
      const fileInput = harness.container.findByTestId("lut-file-input") as MiniElement;
      fireFileChange(fileInput, makeBlobWithoutText("slow.cube"));
    });
    expect(FakeFileReader.instances.length).toBeGreaterThanOrEqual(1);
    const lutReader = FakeFileReader.instances[FakeFileReader.instances.length - 1];
    expect(lutReader.readStarted).toBe(true);
    FakeFileReader.throwOnAbort = true;
    await harness.render(
      createElement(LutBrowserPanel, {
        ...createDefaultLutGradingState(),
        scopeKey: "scope-B",
        onChange: onLutChange,
        onImportLut: onLutImport,
      }),
    );
    expect(lutReader.aborted).toBe(true);
    FakeFileReader.throwOnAbort = false;
    await act(async () => {
      lutReader.result =
        "TITLE Slow\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1";
      lutReader.onload?.();
      lutReader.onerror?.();
      lutReader.onabort?.();
      await Promise.resolve();
    });
    expect(onLutImport).not.toHaveBeenCalled();
    expect(onLutChange).not.toHaveBeenCalled();
    expect(harness.container.findByTestId("lut-import-error")).toBeNull();

    // 1b) LutBrowserPanel collection JSON FileReader abort
    await harness.render(
      createElement(LutBrowserPanel, {
        ...createDefaultLutGradingState(),
        scopeKey: "lut-col-A",
        onChange: onLutChange,
        onImportLut: onLutImport,
      }),
    );
    await act(async () => {
      clickEl(harness.container.findByTestId("lut-collection-toggle-btn") as MiniElement);
    });
    await act(async () => {
      clickEl(harness.container.findByTestId("lut-collection-tab-import") as MiniElement);
    });
    const colFileInput = harness.container.findAll(
      (el) => el.tagName === "INPUT" && el.getAttribute("accept") === ".json,application/json",
    )[0];
    expect(colFileInput).toBeTruthy();
    await act(async () => {
      fireFileChange(colFileInput, makeBlobWithoutText("collection.json"));
    });
    const colReader = FakeFileReader.instances[FakeFileReader.instances.length - 1];
    expect(colReader.readStarted).toBe(true);
    await harness.render(
      createElement(LutBrowserPanel, {
        ...createDefaultLutGradingState(),
        scopeKey: "lut-col-B",
        onChange: onLutChange,
        onImportLut: onLutImport,
      }),
    );
    expect(colReader.aborted).toBe(true);
    await act(async () => {
      colReader.result = '{"customLuts":[]}';
      colReader.onload?.();
      await Promise.resolve();
    });
    expect(harness.container.findByTestId("lut-export-notice")).toBeNull();
    expect(harness.container.findByTestId("lut-import-error")).toBeNull();

    // 2) ColorNodeGraphPanel
    const onNodeUpdate = vi.fn();
    const nodeBaseProps = {
      graph: createDefaultColorNodeGraph(),
      liveStatus: {
        primaryModified: false,
        hslEnabled: false,
        powerWindowEnabled: false,
        lutActive: false,
      },
      defaultShareOpen: true,
      onSelectNode: vi.fn(),
      onToggleNodeBypass: vi.fn(),
      onResetNode: vi.fn(),
      onAddSerialNode: vi.fn(),
      onRemoveNode: vi.fn(),
      onSetTopology: vi.fn(),
      onApplyTemplate: vi.fn(),
      onUpdateSerialGrade: onNodeUpdate,
    };
    await harness.render(
      createElement(ColorNodeGraphPanel, { ...nodeBaseProps, clipScopeKey: "scope-A" }),
    );
    const nodeFileInput = harness.container.findAll(
      (el) => el.tagName === "INPUT" && el.getAttribute("accept") === ".json,application/json",
    )[0];
    expect(nodeFileInput).toBeTruthy();
    await act(async () => {
      fireFileChange(nodeFileInput, makeBlobWithoutText("nodes.json"));
    });
    const nodeReader = FakeFileReader.instances[FakeFileReader.instances.length - 1];
    expect(nodeReader).not.toBe(lutReader);
    expect(nodeReader.readStarted).toBe(true);
    await harness.render(
      createElement(ColorNodeGraphPanel, { ...nodeBaseProps, clipScopeKey: "scope-B" }),
    );
    expect(nodeReader.aborted).toBe(true);
    await act(async () => {
      nodeReader.result = "{invalid";
      nodeReader.onload?.();
      await Promise.resolve();
    });
    expect(harness.container.findByTestId("color-node-feedback")).toBeNull();
    expect((harness.container.findByTestId("color-node-json-textarea") as MiniElement).value).toBe(
      "",
    );

    // 3) PowerGradesGalleryPanel
    const onPgImport = vi.fn(() => ({ ok: true }));
    const pgBaseProps = {
      selectedClip: makeClip("a", "A"),
      trackClipCount: 1,
      stills: [],
      pasteMask: { wheels: true, tone: true, whiteBalance: true, lut: true },
      onGrabStill: vi.fn(),
      onBatchApplyCurrentToTrack: vi.fn(),
      onApplyStill: vi.fn(),
      onApplyStillToTrack: vi.fn(),
      onDuplicateStill: vi.fn(),
      onDeleteStill: vi.fn(),
      onImportJsonText: onPgImport,
    };
    await harness.render(
      createElement(PowerGradesGalleryPanel, { ...pgBaseProps, clipScopeKey: "scope-A" }),
    );
    const pgFileInput = harness.container.findByTestId(
      "powergrades-import-file-input",
    ) as MiniElement;
    await act(async () => {
      fireFileChange(pgFileInput, makeBlobWithoutText("pg.json"));
    });
    const pgReader = FakeFileReader.instances[FakeFileReader.instances.length - 1];
    expect(pgReader).not.toBe(nodeReader);
    expect(pgReader.readStarted).toBe(true);
    await harness.render(
      createElement(PowerGradesGalleryPanel, { ...pgBaseProps, clipScopeKey: "scope-B" }),
    );
    expect(pgReader.aborted).toBe(true);
    await act(async () => {
      pgReader.result = '{"stills":[]}';
      pgReader.onload?.();
      await Promise.resolve();
    });
    expect(onPgImport).not.toHaveBeenCalled();
    expect(harness.container.findByTestId("powergrades-status")).toBeNull();
  });

  it("シナリオ 3-3: 非同期 clipboard.writeText 遅着が切替先クリップへ漏洩せず、未対応時は誤成功にならない", async () => {
    // Unsupported clipboard in HslQualifierPanel & PowerGradesGalleryPanel
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {},
    });

    const defaultHsl = createDefaultHslQualifierConfig();
    hslQualifierPresetActions.savePreset({
      name: "テスト",
      note: "",
      config: {
        ...defaultHsl,
        enabled: true,
        hueCenterDeg: 180,
        hueWidthDeg: 40,
        hueSoftnessDeg: 20,
        satMin: 0.2,
        satMax: 1,
        lumMin: 0.1,
        lumMax: 0.9,
        grade: { ...defaultHsl.grade, exposure: 0.1, saturation: 0.1 },
      },
    });

    await harness.render(
      createElement(HslQualifierPanel, {
        config: defaultHsl,
        clipScopeKey: "A",
        defaultExchangeOpen: true,
        onChange: vi.fn(),
        onReset: vi.fn(),
      }),
    );
    await act(async () => {
      clickEl(harness.container.findByTestId("hsl-qualifier-export-json-btn") as MiniElement);
    });
    await act(async () => {
      clickEl(harness.container.findByTestId("hsl-qualifier-copy-json-btn") as MiniElement);
    });
    expect(
      harness.container.findByTestId("hsl-qualifier-exchange-feedback")?.textContent,
    ).toContain("複製できません");

    // Delayed clipboard resolve must NOT leak into Clip B (HslQualifierPanel)
    let resolveCopy!: () => void;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          writeText: vi.fn(
            () =>
              new Promise<void>((resolve) => {
                resolveCopy = resolve;
              }),
          ),
        },
      },
    });
    await act(async () => {
      clickEl(harness.container.findByTestId("hsl-qualifier-copy-json-btn") as MiniElement);
    });
    await harness.render(
      createElement(HslQualifierPanel, {
        config: defaultHsl,
        clipScopeKey: "B",
        defaultExchangeOpen: true,
        onChange: vi.fn(),
        onReset: vi.fn(),
      }),
    );
    await act(async () => {
      resolveCopy();
      await Promise.resolve();
    });
    expect(harness.container.findByTestId("hsl-qualifier-exchange-feedback")).toBeNull();

    // Unsupported clipboard in PowerGradesGalleryPanel must NOT show fake success
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {},
    });
    await harness.render(
      createElement(PowerGradesGalleryPanel, {
        selectedClip: makeClip("a", "A"),
        trackClipCount: 1,
        stills: getBuiltInPowerGrades(),
        pasteMask: { wheels: true, tone: true, whiteBalance: true, lut: true },
        clipScopeKey: "pg-A",
        onGrabStill: vi.fn(),
        onBatchApplyCurrentToTrack: vi.fn(),
        onApplyStill: vi.fn(),
        onApplyStillToTrack: vi.fn(),
        onDuplicateStill: vi.fn(),
        onDeleteStill: vi.fn(),
        onImportJsonText: vi.fn(() => ({ ok: true })),
      }),
    );
    await act(async () => {
      clickEl(harness.container.findByTestId("powergrades-share-toggle-btn") as MiniElement);
    });
    await act(async () => {
      clickEl(harness.container.findByTestId("powergrades-share-copy-btn") as MiniElement);
    });
    expect(harness.container.findByTestId("powergrades-import-error")?.textContent).toContain(
      "対応していません",
    );
    expect(harness.container.findByTestId("powergrades-status")).toBeNull();
  });

  it("シナリオ 3-2 & 3-4: createImageBitmap・wipeDragRef・pendingApplyRef の render〜effect 窓と A→B→A 復帰での非漏洩", async () => {
    // 1) ColorMatchWipePanel: createImageBitmap stale resolve calls bitmap.close() & never commits
    let resolveBitmap!: (bm: ImageBitmap) => void;
    const closeSpy = vi.fn();
    (globalThis as Record<string, unknown>).createImageBitmap = vi.fn(
      () =>
        new Promise<ImageBitmap>((resolve) => {
          resolveBitmap = resolve;
        }),
    );
    const onCmChange = vi.fn();
    const cmCfg: ColorMatchWipeConfig = createDefaultColorMatchWipeConfig();

    await harness.render(
      createElement(ColorMatchWipePanel, {
        config: cmCfg,
        scopeKey: "scope-A",
        onChange: onCmChange,
      }),
    );
    const refInput = harness.container.findByTestId(
      "shot-match-reference-file-input",
    ) as MiniElement;
    await act(async () => {
      fireFileChange(refInput, makeBlobWithoutText("ref.png"));
    });
    await harness.render(
      createElement(
        Fragment,
        null,
        createElement(ColorMatchWipePanel, {
          config: cmCfg,
          scopeKey: "scope-B",
          onChange: onCmChange,
        }),
        createElement(LayoutEffectProbe, {
          trigger: true,
          onCommit: () => {
            resolveBitmap({ close: closeSpy } as unknown as ImageBitmap);
          },
        }),
      ),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(onCmChange).not.toHaveBeenCalled();

    // 2) PowerWindowPanel & FilmLookPanel: slider pointerup inside render-to-effect window pushes NO undo
    const pwConfig = createDefaultPowerWindowConfig();
    await harness.render(
      createElement(PowerWindowPanel, {
        config: pwConfig,
        clipScopeKey: "scope-A",
        onChange: vi.fn(),
        onReset: vi.fn(),
      }),
    );
    await harness.render(
      createElement(
        Fragment,
        null,
        createElement(PowerWindowPanel, {
          config: { ...pwConfig, centerX: 0.8, enabled: true },
          clipScopeKey: "scope-B",
          onChange: vi.fn(),
          onReset: vi.fn(),
        }),
        createElement(LayoutEffectProbe, {
          trigger: true,
          onCommit: () => {
            harness.win.dispatchEvent({ type: "pointerup" });
          },
        }),
      ),
    );
    expect(harness.container.findByTestId("power-window-undo-btn")?.disabled).toBe(true);

    const flSpec = createDefaultFilmLookSpec();
    await harness.render(
      createElement(FilmLookPanel, {
        spec: flSpec,
        clipScopeKey: "scope-A",
        onChange: vi.fn(),
        onReset: vi.fn(),
      }),
    );
    await harness.render(
      createElement(
        Fragment,
        null,
        createElement(FilmLookPanel, {
          spec: { ...flSpec, grainAmount: 0.5, enabled: true },
          clipScopeKey: "scope-B",
          onChange: vi.fn(),
          onReset: vi.fn(),
        }),
        createElement(LayoutEffectProbe, {
          trigger: true,
          onCommit: () => {
            harness.win.dispatchEvent({ type: "pointerup" });
          },
        }),
      ),
    );
    expect(harness.container.findByTestId("film-look-undo-btn")?.disabled).toBe(true);

    // 3) ColorNodeGraphPanel: pendingApplyRef cancelled on clip switch (no further step calls on Clip B)
    const onNodeToggleBypass = vi.fn();
    const onNodeSetTopo = vi.fn();
    const onNodeAddSerial = vi.fn();
    const baseNodeGraph = createDefaultColorNodeGraph();
    const nodeProps = {
      graph: baseNodeGraph,
      liveStatus: {
        primaryModified: false,
        hslEnabled: false,
        powerWindowEnabled: false,
        lutActive: false,
      },
      onSelectNode: vi.fn(),
      onToggleNodeBypass: onNodeToggleBypass,
      onResetNode: vi.fn(),
      onAddSerialNode: onNodeAddSerial,
      onRemoveNode: vi.fn(),
      onSetTopology: onNodeSetTopo,
      onApplyTemplate: vi.fn(),
      onUpdateSerialGrade: vi.fn(),
    };
    await harness.render(
      createElement(ColorNodeGraphPanel, { ...nodeProps, clipScopeKey: "node-A" }),
    );
    await act(async () => {
      clickEl(harness.container.findByTestId("color-node-copy-btn") as MiniElement);
    });
    const parallelGraph = {
      ...baseNodeGraph,
      topology: "parallel" as const,
      nodes: [
        ...baseNodeGraph.nodes,
        {
          id: "serial_extra",
          kind: "serial_custom" as const,
          label: "Extra",
          bypassed: false,
          removable: true,
          gradeDelta: { exposure: 0.2, contrast: 0, saturation: 0, temperature: 0, tint: 0 },
        },
      ],
    };
    await harness.render(
      createElement(ColorNodeGraphPanel, {
        ...nodeProps,
        graph: parallelGraph,
        clipScopeKey: "node-A",
      }),
    );
    await act(async () => {
      clickEl(harness.container.findByTestId("color-node-copy-btn") as MiniElement);
    });
    // Switch back to base graph on node-B, paste to start multi-step apply, then immediately switch to node-C
    await harness.render(
      createElement(ColorNodeGraphPanel, {
        ...nodeProps,
        graph: baseNodeGraph,
        clipScopeKey: "node-B",
      }),
    );
    await act(async () => {
      clickEl(harness.container.findByTestId("color-node-paste-btn") as MiniElement);
    });
    const callsBeforeSwitch =
      onNodeSetTopo.mock.calls.length +
      onNodeAddSerial.mock.calls.length +
      onNodeToggleBypass.mock.calls.length;
    expect(callsBeforeSwitch).toBeGreaterThanOrEqual(1);
    onNodeSetTopo.mockClear();
    onNodeAddSerial.mockClear();
    onNodeToggleBypass.mockClear();
    // Switch to node-C with updated graph prop: must NOT continue applying Clip B's pending queue!
    await harness.render(
      createElement(ColorNodeGraphPanel, {
        ...nodeProps,
        graph: { ...baseNodeGraph, topology: "parallel" as const },
        clipScopeKey: "node-C",
      }),
    );
    expect(onNodeSetTopo).not.toHaveBeenCalled();
    expect(onNodeAddSerial).not.toHaveBeenCalled();
    expect(onNodeToggleBypass).not.toHaveBeenCalled();
  });

  it("シナリオ 4: colorCurvesStore の :: / : / v2 / 空白衝突解消と非正規キー拒否・旧 v1 キー保持", () => {
    // 1) Backward compatible clean keys
    expect(buildColorCurvesKey("proj-A", "clip-9")).toBe("proj-A::clip-9");

    // 2) Collision-free keys for ::, :, v2, and trimmed " v2 "
    const k1 = buildColorCurvesKey("p::t", "c");
    const k2 = buildColorCurvesKey("p", "t::c");
    const k3 = buildColorCurvesKey("a:", "b");
    const k4 = buildColorCurvesKey("a", ":b");
    const k5 = buildColorCurvesKey("v2", '["p","c"]');
    const k6 = buildColorCurvesKey("p", "c");
    const k7 = buildColorCurvesKey(" v2 ", "x");
    const k8 = buildColorCurvesKey("v2", "x");
    expect(k1).not.toBe(k2);
    expect(k3).not.toBe(k4);
    expect(k5).not.toBe(k6);
    expect(k7).toBe(k8);
    expect(k7?.startsWith("v2::")).toBe(true);

    // 3) Independent state & Undo/Redo across colliding pairs
    colorCurvesActions.applyPreset("p::t", "c", "teal_orange_cinema");
    colorCurvesActions.applyPreset("p", "t::c", "clean_neutral_blacks");
    expect(resolveClipColorCurves(getColorCurvesStoreSnapshot(), "p::t", "c").presetId).toBe(
      "teal_orange_cinema",
    );
    expect(resolveClipColorCurves(getColorCurvesStoreSnapshot(), "p", "t::c").presetId).toBe(
      "clean_neutral_blacks",
    );
    colorCurvesActions.undo("p::t", "c");
    expect(resolveClipColorCurves(getColorCurvesStoreSnapshot(), "p::t", "c").presetId).toBeNull();
    expect(resolveClipColorCurves(getColorCurvesStoreSnapshot(), "p", "t::c").presetId).toBe(
      "clean_neutral_blacks",
    );
    expect(
      getClipColorCurvesHistoryCounts(getColorCurvesStoreSnapshot(), "p", "t::c").undoCount,
    ).toBe(1);

    // 4) Persist & hydrate rejects spoofed/non-canonical v2:: keys while preserving valid v2:: & legacy v1 keys
    const rawPayload = {
      version: 1,
      specsByKey: {
        "p::t::c": { enabled: true, presetId: "clean_neutral_blacks" },
        "a:x::b": { enabled: true, presetId: "teal_orange_cinema" },
        [k2 as string]: { enabled: true, presetId: "clean_neutral_blacks" },
        [k1 as string]: "CORRUPTED_VALUE",
        'v2::["p","c"]': { enabled: true, presetId: "spoof" },
        'v2::[" p:1 ","c"]': { enabled: true, presetId: "spoof" },
        'v2::["p:1",""]': { enabled: true, presetId: "spoof" },
        'v2::["a:1","b","extra"]': { enabled: true, presetId: "spoof" },
        'v2::[123,"b"]': { enabled: true, presetId: "spoof" },
        "v2::{broken": { enabled: true, presetId: "spoof" },
      },
    };
    harness.storage.setItem(COLOR_CURVES_STORAGE_KEY, JSON.stringify(rawPayload));
    colorCurvesActions.hydrateFromStorage();
    const snap = getColorCurvesStoreSnapshot();
    expect(snap.specsByKey["p::t::c"]).toBeDefined();
    expect(snap.specsByKey["a:x::b"]).toBeDefined();
    expect(snap.specsByKey[k2 as string]?.presetId).toBe("clean_neutral_blacks");
    expect(snap.specsByKey[k1 as string]).toBeDefined();
    expect(snap.specsByKey[k1 as string]?.enabled).toBe(false);
    expect(snap.specsByKey['v2::["p","c"]']).toBeUndefined();
    expect(snap.specsByKey['v2::[" p:1 ","c"]']).toBeUndefined();
    expect(snap.specsByKey['v2::["p:1",""]']).toBeUndefined();
    expect(snap.specsByKey['v2::["a:1","b","extra"]']).toBeUndefined();
    expect(snap.specsByKey['v2::[123,"b"]']).toBeUndefined();
    expect(snap.specsByKey["v2::{broken"]).toBeUndefined();
  });

  it("監査補強 A: stale blur 非上書き（ColorMatchWipePanel / LutBrowserPanel）・wipeDragRef 遮断・A→B→A スライダードラッグ真検証", async () => {
    // 1) ColorMatchWipePanel stale blur (WP "050" and errored preset name) after switch A->B must NOT overwrite Clip B
    const onCmChange = vi.fn();
    const cmCfg = createDefaultColorMatchWipeConfig();
    await harness.render(
      createElement(ColorMatchWipePanel, {
        config: cmCfg,
        scopeKey: "cm-A",
        onChange: onCmChange,
      }),
    );
    const wpRBefore = harness.container.findByTestId("wb-white-point-r") as MiniElement;
    const cmNameBefore = harness.container.findByTestId(
      "color-match-preset-name-input",
    ) as MiniElement;
    let staleWpBlur!: () => void;
    let staleNameBlur!: () => void;
    await act(async () => {
      wpRBefore.focus();
      setInputValue(wpRBefore, "050");
      staleWpBlur = getReactProps(wpRBefore).onBlur as () => void;
    });
    onCmChange.mockClear();
    await harness.render(
      createElement(ColorMatchWipePanel, {
        config: cmCfg,
        scopeKey: "cm-B",
        onChange: onCmChange,
      }),
    );
    await act(async () => {
      staleWpBlur();
    });
    expect((harness.container.findByTestId("wb-white-point-r") as MiniElement).value).toBe("255");
    expect(onCmChange).not.toHaveBeenCalled();

    // Errored preset name stale blur
    await harness.render(
      createElement(ColorMatchWipePanel, {
        config: cmCfg,
        scopeKey: "cm-A2",
        onChange: onCmChange,
      }),
    );
    await act(async () => {
      cmNameBefore.focus();
      setInputValue(
        harness.container.findByTestId("color-match-preset-name-input") as MiniElement,
        "x".repeat(60),
      );
      staleNameBlur = getReactProps(
        harness.container.findByTestId("color-match-preset-name-input") as MiniElement,
      ).onBlur as () => void;
    });
    await harness.render(
      createElement(ColorMatchWipePanel, {
        config: cmCfg,
        scopeKey: "cm-B2",
        onChange: onCmChange,
      }),
    );
    await act(async () => {
      staleNameBlur();
    });
    expect(harness.container.findByTestId("color-match-preset-name-error")).toBeNull();

    // 2) ColorMatchWipePanel wipeDragRef render-to-effect race window
    onCmChange.mockClear();
    const stage = harness.container.findByTestId("wipe-preview-stage") as MiniElement;
    await act(async () => {
      const pd = getReactProps(stage).onPointerDown as
        | ((e: Record<string, unknown>) => void)
        | undefined;
      pd?.({
        pointerId: 7,
        button: 0,
        isPrimary: true,
        clientX: 40,
        clientY: 20,
        currentTarget: stage,
        preventDefault() {},
        stopPropagation() {},
      });
    });
    await harness.render(
      createElement(
        Fragment,
        null,
        createElement(ColorMatchWipePanel, {
          config: cmCfg,
          scopeKey: "cm-C2",
          onChange: onCmChange,
        }),
        createElement(LayoutEffectProbe, {
          trigger: true,
          onCommit: () => {
            harness.win.dispatchEvent({
              type: "pointermove",
              pointerId: 7,
              clientX: 200,
              clientY: 20,
            });
            harness.win.dispatchEvent({
              type: "pointerup",
              pointerId: 7,
              clientX: 200,
              clientY: 20,
            });
          },
        }),
      ),
    );
    expect(onCmChange).not.toHaveBeenCalled();

    // 3) PowerWindowPanel & FilmLookPanel real pointerDownCapture + A->B->A synchronous bounce
    const pwCfg = createDefaultPowerWindowConfig();
    await harness.render(
      createElement(PowerWindowPanel, {
        config: pwCfg,
        clipScopeKey: "pw-A",
        onChange: vi.fn(),
        onReset: vi.fn(),
      }),
    );
    const pwSliderDiv = harness.container.findAll(
      (el) => typeof getReactProps(el).onPointerDownCapture === "function",
    )[0];
    expect(pwSliderDiv).toBeTruthy();
    await act(async () => {
      (getReactProps(pwSliderDiv).onPointerDownCapture as () => void)();
    });
    // Bounce A -> B -> A inside layout effect before passive effect runs
    let pwSetScope!: (s: string) => void;
    await harness.render(
      createElement(ScopeBounceHarness, {
        initialScope: "pw-A",
        bounceScope: "pw-B",
        onRegisterSetter: (s) => {
          pwSetScope = s;
        },
        onBounce: () => {
          harness.win.dispatchEvent({ type: "pointerup" });
        },
        renderChild: (scope) =>
          createElement(PowerWindowPanel, {
            config: scope === "pw-A" ? { ...pwCfg, centerX: 0.9, enabled: true } : pwCfg,
            clipScopeKey: scope,
            onChange: vi.fn(),
            onReset: vi.fn(),
          }),
      }),
    );
    const pwSliderBounce = harness.container.findAll(
      (el) => typeof getReactProps(el).onPointerDownCapture === "function",
    )[0];
    await act(async () => {
      (getReactProps(pwSliderBounce).onPointerDownCapture as () => void)();
    });
    await act(async () => {
      pwSetScope("pw-B");
    });
    expect(harness.container.findByTestId("power-window-undo-btn")?.disabled).toBe(true);

    const flSpec = createDefaultFilmLookSpec();
    let flSetScope!: (s: string) => void;
    await harness.render(
      createElement(ScopeBounceHarness, {
        initialScope: "fl-A",
        bounceScope: "fl-B",
        onRegisterSetter: (s) => {
          flSetScope = s;
        },
        onBounce: () => {
          harness.win.dispatchEvent({ type: "pointerup" });
        },
        renderChild: (scope) =>
          createElement(FilmLookPanel, {
            spec: scope === "fl-A" ? { ...flSpec, grainAmount: 0.7, enabled: true } : flSpec,
            clipScopeKey: scope,
            onChange: vi.fn(),
            onReset: vi.fn(),
          }),
      }),
    );
    const flSliderBounce = harness.container.findAll(
      (el) => typeof getReactProps(el).onPointerDownCapture === "function",
    )[0];
    await act(async () => {
      (getReactProps(flSliderBounce).onPointerDownCapture as () => void)();
    });
    await act(async () => {
      flSetScope("fl-B");
    });
    expect(harness.container.findByTestId("film-look-undo-btn")?.disabled).toBe(true);
  });

  it("監査補強 B: file.text() 遅着・<StrictMode> 正常読込・4パネル clipboard 遅着・ColorWheelsPanel 親通知タグ化・A→未選択→A・プロジェクト／トラック／::切替・グローバル設定維持", async () => {
    // 1) LutBrowserPanel file.text() delayed resolve does NOT leak & does NOT clobber Clip B lock + StrictMode normal read works
    let resolveCubeA!: (s: string) => void;
    const cubeFileA = {
      name: "slow-a.cube",
      text: () =>
        new Promise<string>((resolve) => {
          resolveCubeA = resolve;
        }),
    } as unknown as File;
    const cubeFileB = {
      name: "fast-b.cube",
      text: async () =>
        "TITLE FastB\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1",
    } as unknown as File;
    const onLutImport = vi.fn();
    await harness.render(
      createElement(LutBrowserPanel, {
        ...createDefaultLutGradingState(),
        scopeKey: "ft-A",
        onChange: vi.fn(),
        onImportLut: onLutImport,
      }),
    );
    await act(async () => {
      fireFileChange(harness.container.findByTestId("lut-file-input") as MiniElement, cubeFileA);
    });
    await harness.render(
      createElement(LutBrowserPanel, {
        ...createDefaultLutGradingState(),
        scopeKey: "ft-B",
        onChange: vi.fn(),
        onImportLut: onLutImport,
      }),
    );
    await act(async () => {
      resolveCubeA(
        "TITLE SlowA\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1",
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onLutImport).not.toHaveBeenCalled();
    // Normal read on Clip B under <StrictMode> MUST succeed (not spuriously aborted)
    await act(async () => {
      fireFileChange(harness.container.findByTestId("lut-file-input") as MiniElement, cubeFileB);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onLutImport).toHaveBeenCalledTimes(1);

    // 2) Delayed clipboard.writeText across ColorMatch / LutBrowser / ColorNodeGraph / PowerGrades
    let resolveClip!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveClip = resolve;
        }),
    );
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { writeText } },
    });

    // LutBrowserPanel
    await harness.render(
      createElement(LutBrowserPanel, {
        ...createDefaultLutGradingState(),
        scopeKey: "cb-A",
        onChange: vi.fn(),
      }),
    );
    await act(async () => {
      clickEl(harness.container.findByTestId("lut-collection-toggle-btn") as MiniElement);
    });
    await act(async () => {
      clickEl(harness.container.findByTestId("lut-collection-copy-btn") as MiniElement);
    });
    await harness.render(
      createElement(LutBrowserPanel, {
        ...createDefaultLutGradingState(),
        scopeKey: "cb-B",
        onChange: vi.fn(),
      }),
    );
    await act(async () => {
      resolveClip();
      await Promise.resolve();
    });
    expect(harness.container.findByTestId("lut-export-notice")).toBeNull();

    // PowerGradesGalleryPanel delayed clipboard + unsupported clears previous localFeedback
    await harness.render(
      createElement(PowerGradesGalleryPanel, {
        selectedClip: makeClip("pg1", "PG1"),
        trackClipCount: 1,
        stills: getBuiltInPowerGrades(),
        pasteMask: { wheels: true, tone: true, whiteBalance: true, lut: true },
        clipScopeKey: "pgcb-A",
        onGrabStill: vi.fn(),
        onBatchApplyCurrentToTrack: vi.fn(),
        onApplyStill: vi.fn(),
        onApplyStillToTrack: vi.fn(),
        onDuplicateStill: vi.fn(),
        onDeleteStill: vi.fn(),
        onImportJsonText: vi.fn(() => ({ ok: true })),
      }),
    );
    await act(async () => {
      clickEl(harness.container.findByTestId("powergrades-share-toggle-btn") as MiniElement);
      clickEl(harness.container.findByTestId("powergrades-grab-still-btn") as MiniElement);
    });
    expect(harness.container.findByTestId("powergrades-status")).not.toBeNull();
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {},
    });
    await act(async () => {
      clickEl(harness.container.findByTestId("powergrades-share-copy-btn") as MiniElement);
    });
    expect(harness.container.findByTestId("powergrades-import-error")).not.toBeNull();
    expect(harness.container.findByTestId("powergrades-status")).toBeNull();

    // 3) Parent ColorWheelsPanel: tagged powerGradesFeedback & delayed updateSelectedClipAdjustment A->B->A + project/track/:: switch
    let resolveAdjA!: () => void;
    const updateAdjMock = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveAdjA = resolve;
        }),
    );
    const clipX = makeClip("c", "Clip C");
    const clipY = makeClip("t::c", "Clip T::C");
    const sP1 = makeStudio("p::t", [{ id: "v1", name: "V1", clips: [clipX] }], "c", {
      updateSelectedClipAdjustment: updateAdjMock,
    });
    const sP2 = makeStudio("p", [{ id: "v1", name: "V1", clips: [clipY] }], "t::c", {
      updateSelectedClipAdjustment: updateAdjMock,
    });
    const sTrack2 = makeStudio("p::t", [{ id: "v2", name: "V2", clips: [clipX] }], "c", {
      updateSelectedClipAdjustment: updateAdjMock,
    });
    const sNone = makeStudio("p::t", [{ id: "v1", name: "V1", clips: [clipX] }], null);

    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: sP1,
        selectedClip: clipX,
        initialPowerGradesOpen: true,
      }),
    );
    await act(async () => {
      setInputValue(
        harness.container.findByTestId("powergrades-still-name-input") as MiniElement,
        "PG下書きP1",
      );
      clickEl(harness.container.findByTestId("powergrades-grab-still-btn") as MiniElement);
      // Apply first built-in still (triggers delayed updateSelectedClipAdjustment)
      const applyBtn = harness.container.findAll((el) =>
        (el.getAttribute("data-testid") ?? "").startsWith("powergrades-apply-"),
      )[0];
      if (applyBtn) clickEl(applyBtn);
    });
    // Switch A -> None -> A (and colliding :: project switch + track move)
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: sNone,
        selectedClip: null,
        initialPowerGradesOpen: true,
      }),
    );
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: sP2,
        selectedClip: clipY,
        initialPowerGradesOpen: true,
      }),
    );
    expect(harness.container.findByTestId("powergrades-status")).toBeNull();
    expect(
      (harness.container.findByTestId("powergrades-still-name-input") as MiniElement).value,
    ).toBe("");
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: sTrack2,
        selectedClip: clipX,
        initialPowerGradesOpen: true,
      }),
    );
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: sP1,
        selectedClip: clipX,
        initialPowerGradesOpen: true,
      }),
    );
    await act(async () => {
      resolveAdjA?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(harness.container.findByTestId("powergrades-status")).toBeNull();

    // 4) PowerGrades global favoriteIds preserved across clip switch
    const firstBuiltIn = getBuiltInPowerGrades()[0];
    await act(async () => {
      clickEl(harness.container.findByTestId(`powergrade-fav-${firstBuiltIn.id}`) as MiniElement);
    });
    expect(
      harness.container
        .findByTestId(`powergrade-fav-${firstBuiltIn.id}`)
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: sP2,
        selectedClip: clipY,
        initialPowerGradesOpen: true,
      }),
    );
    expect(
      harness.container
        .findByTestId(`powergrade-fav-${firstBuiltIn.id}`)
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
  });
});
