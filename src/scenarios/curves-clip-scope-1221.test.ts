import { act, createElement, Fragment, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { ColorCurvesPanel } from "../features/timeline/ColorCurvesPanel";
import { ColorWheelsPanel } from "../features/timeline/ColorWheelsPanel";
import {
  type ColorCurvesSpec,
  createDefaultColorCurvesSpec,
} from "../features/timeline/colorCurvesEngine";
import { colorCurvesPresetActions } from "../features/timeline/colorCurvesPresetStore";
import {
  colorCurvesActions,
  getClipColorCurvesHistoryCounts,
  getColorCurvesStoreSnapshot,
  resolveClipColorCurves,
} from "../features/timeline/colorCurvesStore";
import { colorNodeGraphActions } from "../features/timeline/colorNodeGraphStore";
import { powerGradesStoreActions } from "../features/timeline/powerGradesEngine";
import type { TimelineClipDto_Serialize } from "../generated/bindings";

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
    for (const item of list) {
      item.fn(ev);
    }
    return !ev.defaultPrevented;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(new TestText(v, this.ownerDocument));
  }
  contains(node: TestNode | null): boolean {
    let cur: TestNode | null = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

class TestText extends TestNode {
  data: string;
  constructor(text: string, doc: TestDocument | null) {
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

class TestElement extends TestNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  open = false;
  private _selected = false;

  get selected(): boolean {
    return this._selected;
  }
  set selected(v: boolean) {
    this._selected = Boolean(v);
    if (this._selected && this.tagName === "OPTION" && this.parentNode) {
      for (const sibling of this.parentNode.childNodes) {
        if (sibling !== this && sibling instanceof TestElement && sibling.tagName === "OPTION") {
          sibling._selected = false;
        }
      }
    }
  }

  constructor(tag: string, doc: TestDocument | null, ns = "http://www.w3.org/1999/xhtml") {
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
  get options(): TestElement[] {
    return this.childNodes.filter(
      (c): c is TestElement => c instanceof TestElement && c.tagName === "OPTION",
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
  findAllByTestId(id: string): TestElement[] {
    const out: TestElement[] = [];
    const walk = (n: TestNode) => {
      if (n instanceof TestElement && n.attrs.get("data-testid") === id) out.push(n);
      for (const c of n.childNodes) walk(c);
    };
    walk(this);
    return out;
  }
  findByTestId(id: string): TestElement | null {
    return this.findAllByTestId(id)[0] ?? null;
  }
}

class TestDocument extends TestNode {
  activeElement: TestElement | null = null;
  defaultView: TestWindow | null = null;
  body: TestElement;
  documentElement: TestElement;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new TestElement("html", this);
    this.body = new TestElement("body", this);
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
  createComment(text: string): TestText {
    return new TestText(`<!--${text}-->`, this);
  }
}

class TestIFrameElement extends TestElement {}
class TestShadowRoot extends TestNode {}

class TestWindow {
  HTMLElement = TestElement;
  HTMLIFrameElement = TestIFrameElement;
  SVGElement = TestElement;
  Element = TestElement;
  Node = TestNode;
  ShadowRoot = TestShadowRoot;
  document: TestDocument | null = null;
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
    for (const item of list) {
      item.fn(ev);
    }
    return !ev.defaultPrevented;
  }
}

function getReactProps(el: TestElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  return key ? ((el as unknown as Record<string, Record<string, unknown>>)[key] ?? {}) : {};
}

function clickEl(el: TestElement) {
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

function setInputValue(el: TestElement, nextValue: string) {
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

function setSelectValue(el: TestElement, nextValue: string) {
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
      id: "tl_1221",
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

  const doc = new TestDocument();
  const win = new TestWindow();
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
  (globalThis as Record<string, unknown>).HTMLElement = TestElement;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = TestIFrameElement;
  (globalThis as Record<string, unknown>).SVGElement = TestElement;
  (globalThis as Record<string, unknown>).Element = TestElement;
  (globalThis as Record<string, unknown>).Node = TestNode;
  (globalThis as Record<string, unknown>).ShadowRoot = TestShadowRoot;

  let root: Root | null = null;
  return {
    doc,
    win,
    storage,
    container,
    async render(el: ReturnType<typeof createElement>) {
      if (!root) root = createRoot(container as unknown as Element);
      await act(async () => {
        root?.render(el);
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

describe("Issue #1221: クリップ切替時の色相・彩度・輝度カーブ画面の状態分離シナリオ", () => {
  let harness: ReturnType<typeof createHarness>;

  beforeEach(() => {
    colorCurvesActions.resetAll({ clearStorage: true });
    colorCurvesPresetActions.resetAllForTests();
    powerGradesStoreActions.resetPowerGradesState();
    colorNodeGraphActions.resetAll();
    harness = createHarness();
  });

  afterEach(async () => {
    await harness.cleanup();
    colorCurvesActions.resetAll({ clearStorage: true });
    colorCurvesPresetActions.resetAllForTests();
    powerGradesStoreActions.resetPowerGradesState();
    colorNodeGraphActions.resetAll();
  });

  it("シナリオ 1 & 2: 同一スペック A→B 切替での A/B 控え・下書き・favDraft・検索・共有ドロワー・通知・Escape 登録・非同期複製通知の完全分離", async () => {
    let resolveClipCopy!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveClipCopy = resolve;
        }),
    );
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { writeText } },
    });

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
        initialColorCurvesOpen: true,
      }),
    );

    // クリップAでプリセット適用 → 案A保存 → 別 act() で全体リセット（disabled 解除後に押下してクリップBと同じデフォルト仕様へ戻す）
    await act(async () => {
      clickEl(
        harness.container.findByTestId("color-curves-preset-teal_orange_cinema") as TestElement,
      );
    });
    expect(harness.container.findByTestId("color-curves-reset-all-btn")?.disabled).toBe(false);
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-save-a-btn") as TestElement);
      clickEl(harness.container.findByTestId("color-curves-reset-all-btn") as TestElement);
    });
    expect(harness.container.findByTestId("color-curves-reset-all-btn")?.disabled).toBe(true);
    expect(
      resolveClipColorCurves(getColorCurvesStoreSnapshot(), "proj_1", "clip_a").presetId,
    ).toBeNull();
    expect(resolveClipColorCurves(getColorCurvesStoreSnapshot(), "proj_1", "clip_a").enabled).toBe(
      false,
    );
    expect(harness.container.findByTestId("color-curves-ab-toggle")?.disabled).toBe(false);
    expect(
      harness.container.findByTestId("color-curves-save-a-btn")?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(harness.container.findByTestId("color-curves-save-a-btn")?.textContent).toContain("済");
    const abDiffBadgeA = harness.container.findByTestId("color-curves-ab-diff-badge");
    expect(abDiffBadgeA).not.toBeNull();
    expect(abDiffBadgeA?.textContent).toContain("差分");

    // 自作ルックを 1 件保存して書き出し可能にしてから、下書き・favDraft・検索・お気に入り絞り込み・共有ドロワー・JSON 下書き・重複ポリシーを設定
    await act(async () => {
      setInputValue(
        harness.container.findByTestId("color-curves-preset-name-input") as TestElement,
        "保存用ルック",
      );
    });
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-preset-save-btn") as TestElement);
    });
    await act(async () => {
      setInputValue(
        harness.container.findByTestId("color-curves-preset-name-input") as TestElement,
        "Aのルック名",
      );
      setInputValue(
        harness.container.findByTestId("color-curves-preset-note-input") as TestElement,
        "Aの用途メモ",
      );
      clickEl(
        harness.container.findByTestId("color-curves-preset-draft-fav-toggle") as TestElement,
      );
      setInputValue(
        harness.container.findByTestId("color-curves-preset-search-input") as TestElement,
        "検索A",
      );
      clickEl(harness.container.findByTestId("color-curves-preset-fav-filter") as TestElement);
      clickEl(harness.container.findByTestId("color-curves-exchange-toggle") as TestElement);
    });
    expect(harness.container.findByTestId("color-curves-exchange-drawer")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // 書出 → 非同期クリップボード複製を開始（保留中のまま切替）
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-export-json-btn") as TestElement);
      setInputValue(
        harness.container.findByTestId("color-curves-import-json-textarea") as TestElement,
        '{"draft":"A"}',
      );
      setSelectValue(
        harness.container.findByTestId("color-curves-import-policy-select") as TestElement,
        "overwrite",
      );
    });
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-copy-json-btn") as TestElement);
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    const policyBeforeSwitch = harness.container.findByTestId(
      "color-curves-import-policy-select",
    ) as TestElement;
    const selectedBefore = policyBeforeSwitch.options.find(
      (opt) => (opt as unknown as { selected?: boolean }).selected,
    );
    expect(selectedBefore?.getAttribute("value")).toBe("overwrite");

    // 同一スペック（デフォルト）のクリップBへ切替
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: studioB,
        selectedClip: clipB,
        initialColorCurvesOpen: true,
      }),
    );

    // A/B 控え・差分バッジ・「・済」/ aria-pressed・通知が完全に初期化されていること
    const abToggle = harness.container.findByTestId("color-curves-ab-toggle") as TestElement;
    expect(abToggle.disabled).toBe(true);
    expect(abToggle.textContent).toContain("未保存");
    expect(harness.container.findByTestId("color-curves-ab-diff-badge")).toBeNull();
    expect(
      harness.container.findByTestId("color-curves-save-a-btn")?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(harness.container.findByTestId("color-curves-save-a-btn")?.textContent).not.toContain(
      "済",
    );
    expect(
      harness.container.findByTestId("color-curves-save-b-btn")?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(harness.container.findByTestId("color-curves-save-b-btn")?.textContent).not.toContain(
      "済",
    );
    expect(harness.container.findByTestId("color-curves-preset-feedback")).toBeNull();

    // 全下書き・favDraft・検索・お気に入り絞り込み・共有ドロワー・Escape 登録が初期化されていること
    expect(
      (harness.container.findByTestId("color-curves-preset-name-input") as TestElement).value,
    ).toBe("");
    expect(
      (harness.container.findByTestId("color-curves-preset-note-input") as TestElement).value,
    ).toBe("");
    expect(
      harness.container
        .findByTestId("color-curves-preset-draft-fav-toggle")
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(
      (harness.container.findByTestId("color-curves-preset-search-input") as TestElement).value,
    ).toBe("");
    expect(
      harness.container
        .findByTestId("color-curves-preset-fav-filter")
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(harness.container.findByTestId("color-curves-exchange-drawer")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(invokeTopModalEscapeHandler()).toBe(false);

    // 切替後に保留中だったクリップAの clipboard.writeText が完了しても B の exchangeFeedback に漏れないこと
    await act(async () => {
      resolveClipCopy();
      await Promise.resolve();
    });
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-exchange-toggle") as TestElement);
    });
    expect(harness.container.findByTestId("color-curves-exchange-feedback")).toBeNull();
    expect(harness.container.findByTestId("color-curves-export-json-textarea")).toBeNull();
    expect(
      (harness.container.findByTestId("color-curves-import-json-textarea") as TestElement).value,
    ).toBe("");
    const policySelect = harness.container.findByTestId(
      "color-curves-import-policy-select",
    ) as TestElement;
    const selectedPolicy = policySelect.options.find(
      (opt) => (opt as unknown as { selected?: boolean }).selected,
    );
    expect(selectedPolicy?.getAttribute("value")).toBe("skip");

    // A→B→A 復帰時の保留中 clipboard.writeText reject も scopeEpochRef により漏れないこと
    let rejectCopyA!: (err: Error) => void;
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectCopyA = reject;
        }),
    );
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: studioA,
        selectedClip: clipA,
        initialColorCurvesOpen: true,
      }),
    );
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-exchange-toggle") as TestElement);
    });
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-export-json-btn") as TestElement);
    });
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-copy-json-btn") as TestElement);
    });
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: studioB,
        selectedClip: clipB,
        initialColorCurvesOpen: true,
      }),
    );
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: studioA,
        selectedClip: clipA,
        initialColorCurvesOpen: true,
      }),
    );
    await act(async () => {
      rejectCopyA(new Error("clipboard denied"));
      await Promise.resolve();
    });
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-exchange-toggle") as TestElement);
    });
    expect(harness.container.findByTestId("color-curves-exchange-feedback")).toBeNull();
  });

  it("シナリオ 2 (blur 非誤コミット): クリップAで有効な精密数値下書きをフォーカス中にBへ切り替えて blur しても B の spec へ誤コミットされない", async () => {
    const clipA = makeClip("clip_a", "Clip A");
    const clipB = makeClip("clip_b", "Clip B");
    const studioA = makeStudio(
      "proj_blur",
      [{ id: "v1", name: "V1", clips: [clipA, clipB] }],
      "clip_a",
    );
    const studioB = makeStudio(
      "proj_blur",
      [{ id: "v1", name: "V1", clips: [clipA, clipB] }],
      "clip_b",
    );

    // クリップAとBに同じ 2 点カーブを入れておき、Aで有効な下書き "240" を入力したままBへ切替 → blur
    const seedSpec: ColorCurvesSpec = {
      ...createDefaultColorCurvesSpec(),
      enabled: true,
      hue_vs_hue: [
        { x: 0.25, y: 0.2 },
        { x: 0.5, y: -0.1 },
      ],
    };
    colorCurvesActions.setClipColorCurves("proj_blur", "clip_a", seedSpec);
    colorCurvesActions.setClipColorCurves("proj_blur", "clip_b", seedSpec);

    let blurFiredInLayout = false;
    let ptXInputRef: TestElement | null = null;
    const fireBlurInLayout = () => {
      if (!blurFiredInLayout && ptXInputRef) {
        blurFiredInLayout = true;
        ptXInputRef.blur();
      }
    };

    await harness.render(
      createElement(
        Fragment,
        null,
        createElement(ColorWheelsPanel, {
          studio: studioA,
          selectedClip: clipA,
          initialColorCurvesOpen: true,
        }),
        createElement(LayoutEffectProbe, { trigger: false, onCommit: fireBlurInLayout }),
      ),
    );

    const pt0 = harness.container.findByTestId("color-curve-point-0") as TestElement;
    await act(async () => {
      const p = getReactProps(pt0);
      (p.onPointerDown as (e: unknown) => void)({
        button: 0,
        pointerId: 1,
        clientX: 60,
        clientY: 60,
        stopPropagation() {},
      });
      harness.win.dispatchEvent({ type: "pointerup", pointerId: 1 });
    });

    const ptXInput = harness.container.findByTestId("color-curves-point-x-input") as TestElement;
    ptXInputRef = ptXInput;
    await act(async () => {
      ptXInput.focus();
      setInputValue(ptXInput, "240");
    });

    // クリップBへ切替えた直後・useEffect 実行前のレース窓（useLayoutEffect）で古い入力要素の blur が走るケースを検証
    await harness.render(
      createElement(
        Fragment,
        null,
        createElement(ColorWheelsPanel, {
          studio: studioB,
          selectedClip: clipB,
          initialColorCurvesOpen: true,
        }),
        createElement(LayoutEffectProbe, { trigger: true, onCommit: fireBlurInLayout }),
      ),
    );
    expect(blurFiredInLayout).toBe(true);

    const bAfter = resolveClipColorCurves(getColorCurvesStoreSnapshot(), "proj_blur", "clip_b");
    expect(bAfter.hue_vs_hue[0].x).toBeCloseTo(0.25, 3);
    expect(harness.container.findByTestId("color-curves-point-x-input")).toBeNull();
  });

  it("シナリオ 3: 実配線経路（ColorWheelsPanel 経由 A→B→A でストア設定・履歴保持＋UI一時状態初期化）および単体専用履歴（A→B→A で空維持）", async () => {
    const clipA = makeClip("clip_a", "Clip A");
    const clipB = makeClip("clip_b", "Clip B");
    const studioA = makeStudio(
      "proj_hist",
      [{ id: "v1", name: "V1", clips: [clipA, clipB] }],
      "clip_a",
    );
    const studioB = makeStudio(
      "proj_hist",
      [{ id: "v1", name: "V1", clips: [clipA, clipB] }],
      "clip_b",
    );

    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: studioA,
        selectedClip: clipA,
        initialColorCurvesOpen: true,
      }),
    );
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-preset-warm_skin_glow") as TestElement);
      clickEl(harness.container.findByTestId("color-curves-save-a-btn") as TestElement);
      setInputValue(
        harness.container.findByTestId("color-curves-preset-name-input") as TestElement,
        "一時下書きA",
      );
    });
    expect(harness.container.findByTestId("color-curves-undo-btn")?.disabled).toBe(false);
    expect(harness.container.findByTestId("color-curves-ab-toggle")?.disabled).toBe(false);

    // クリップBへ切替
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: studioB,
        selectedClip: clipB,
        initialColorCurvesOpen: true,
      }),
    );
    expect(harness.container.findByTestId("color-curves-undo-btn")?.disabled).toBe(true);
    expect(harness.container.findByTestId("color-curves-redo-btn")?.disabled).toBe(true);
    expect(harness.container.findByTestId("color-curves-ab-toggle")?.disabled).toBe(true);
    expect(
      (harness.container.findByTestId("color-curves-preset-name-input") as TestElement).value,
    ).toBe("");

    // クリップBを編集 → 別 act() で Undo 有効化を確認してから Undo してもクリップAに影響しない
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-preset-deep_sky_blue") as TestElement);
    });
    expect(harness.container.findByTestId("color-curves-undo-btn")?.disabled).toBe(false);
    expect(
      resolveClipColorCurves(getColorCurvesStoreSnapshot(), "proj_hist", "clip_b").presetId,
    ).toBe("deep_sky_blue");
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-undo-btn") as TestElement);
    });
    expect(
      resolveClipColorCurves(getColorCurvesStoreSnapshot(), "proj_hist", "clip_b").presetId,
    ).toBeNull();
    expect(harness.container.findByTestId("color-curves-redo-btn")?.disabled).toBe(false);
    expect(
      getClipColorCurvesHistoryCounts(getColorCurvesStoreSnapshot(), "proj_hist", "clip_a")
        .undoCount,
    ).toBe(1);
    expect(
      resolveClipColorCurves(getColorCurvesStoreSnapshot(), "proj_hist", "clip_a").presetId,
    ).toBe("warm_skin_glow");

    // クリップAへ戻す: 一時 UI 状態（A/B 控え・下書き）は初期化されたまま、確定値・メモリ内 Undo 履歴は保持
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: studioA,
        selectedClip: clipA,
        initialColorCurvesOpen: true,
      }),
    );
    expect(harness.container.findByTestId("color-curves-ab-toggle")?.disabled).toBe(true);
    expect(
      (harness.container.findByTestId("color-curves-preset-name-input") as TestElement).value,
    ).toBe("");
    expect(harness.container.findByTestId("color-curves-undo-btn")?.disabled).toBe(false);
    expect(harness.container.findByTestId("timeline-color-curves-badge")?.textContent).toContain(
      "肌色グロー",
    );

    // 単体経路（onUndo / onRedo 未指定）: A で専用履歴積載 → B 切替で空 → A 復帰でも空維持
    let standaloneSpec = createDefaultColorCurvesSpec();
    const onChangeStandalone = vi.fn((next: ColorCurvesSpec) => {
      standaloneSpec = next;
    });
    await harness.render(
      createElement(ColorCurvesPanel, {
        spec: standaloneSpec,
        clipScopeKey: "sa",
        onChange: onChangeStandalone,
        onResetAll: () => {},
      }),
    );
    await act(async () => {
      clickEl(
        harness.container.findByTestId("color-curves-preset-teal_orange_cinema") as TestElement,
      );
    });
    await harness.render(
      createElement(ColorCurvesPanel, {
        spec: standaloneSpec,
        clipScopeKey: "sa",
        onChange: onChangeStandalone,
        onResetAll: () => {},
      }),
    );
    expect(harness.container.findByTestId("color-curves-undo-btn")?.disabled).toBe(false);

    await harness.render(
      createElement(ColorCurvesPanel, {
        spec: createDefaultColorCurvesSpec(),
        clipScopeKey: "sb",
        onChange: onChangeStandalone,
        onResetAll: () => {},
      }),
    );
    expect(harness.container.findByTestId("color-curves-undo-btn")?.disabled).toBe(true);
    expect(harness.container.findByTestId("color-curves-redo-btn")?.disabled).toBe(true);

    await harness.render(
      createElement(ColorCurvesPanel, {
        spec: standaloneSpec,
        clipScopeKey: "sa",
        onChange: onChangeStandalone,
        onResetAll: () => {},
      }),
    );
    expect(harness.container.findByTestId("color-curves-undo-btn")?.disabled).toBe(true);
    expect(harness.container.findByTestId("color-curves-redo-btn")?.disabled).toBe(true);
  });

  it("シナリオ 4: 区切り文字 :: 衝突時の UI 分離・空白 project.id 正規化・未選択遷移・同一 clip.id のトラック移動", async () => {
    const clipC = makeClip("c", "Clip C");
    const clipTC = makeClip("t::c", "Clip TC");

    // 1. project.id="p::t" + clip.id="c" vs project.id="p" + clip.id="t::c" で UI 一時状態と通知が衝突しないこと
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: makeStudio("p::t", [{ id: "v1", name: "V1", clips: [clipC] }], "c"),
        selectedClip: clipC,
        initialColorCurvesOpen: true,
      }),
    );
    await act(async () => {
      clickEl(harness.container.findByTestId("color-grade-copy-btn") as TestElement);
      clickEl(harness.container.findByTestId("color-curves-save-a-btn") as TestElement);
      setInputValue(
        harness.container.findByTestId("color-curves-preset-name-input") as TestElement,
        "衝突A",
      );
    });
    expect(harness.container.findByTestId("color-wheels-status")).not.toBeNull();
    expect(harness.container.findByTestId("color-curves-ab-toggle")?.disabled).toBe(false);

    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: makeStudio("p", [{ id: "v1", name: "V1", clips: [clipTC] }], "t::c"),
        selectedClip: clipTC,
        initialColorCurvesOpen: true,
      }),
    );
    expect(harness.container.findByTestId("color-wheels-status")).toBeNull();
    expect(harness.container.findByTestId("color-curves-ab-toggle")?.disabled).toBe(true);
    expect(
      (harness.container.findByTestId("color-curves-preset-name-input") as TestElement).value,
    ).toBe("");
    expect(harness.container.findByTestId("color-curves-preset-feedback")).toBeNull();

    // 2. 空白のみの project.id と未設定 (null) が同じく "default" に正規化されること
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: makeStudio("   ", [{ id: "v1", name: "V1", clips: [clipC] }], "c"),
        selectedClip: clipC,
        initialColorCurvesOpen: true,
      }),
    );
    await act(async () => {
      clickEl(
        harness.container.findByTestId("color-curves-preset-teal_orange_cinema") as TestElement,
      );
    });
    expect(resolveClipColorCurves(getColorCurvesStoreSnapshot(), "default", "c").presetId).toBe(
      "teal_orange_cinema",
    );

    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: makeStudio(undefined, [{ id: "v1", name: "V1", clips: [clipC] }], "c"),
        selectedClip: clipC,
        initialColorCurvesOpen: true,
      }),
    );
    expect(harness.container.findByTestId("timeline-color-curves-badge")?.textContent).toContain(
      "ティール＆オレンジ",
    );

    // 3. 同一 projectId ("proj_mv") のまま同一 clip.id が別トラック v1 -> v2 へ移動すると UI 一時状態のみ初期化されストア確定値・バッジは維持
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: makeStudio("proj_mv", [{ id: "v1", name: "V1", clips: [clipC] }], "c"),
        selectedClip: clipC,
        initialColorCurvesOpen: true,
      }),
    );
    await act(async () => {
      clickEl(
        harness.container.findByTestId("color-curves-preset-teal_orange_cinema") as TestElement,
      );
      clickEl(harness.container.findByTestId("color-curves-save-a-btn") as TestElement);
      setInputValue(
        harness.container.findByTestId("color-curves-preset-name-input") as TestElement,
        "トラックV1下書き",
      );
    });
    expect(harness.container.findByTestId("color-curves-ab-toggle")?.disabled).toBe(false);
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: makeStudio("proj_mv", [{ id: "v2", name: "V2", clips: [clipC] }], "c"),
        selectedClip: clipC,
        initialColorCurvesOpen: true,
      }),
    );
    expect(harness.container.findByTestId("color-curves-ab-toggle")?.disabled).toBe(true);
    expect(
      (harness.container.findByTestId("color-curves-preset-name-input") as TestElement).value,
    ).toBe("");
    expect(resolveClipColorCurves(getColorCurvesStoreSnapshot(), "proj_mv", "c").presetId).toBe(
      "teal_orange_cinema",
    );
    expect(harness.container.findByTestId("timeline-color-curves-badge")?.textContent).toContain(
      "ティール＆オレンジ",
    );

    // 4. クリップA → 未選択 → クリップA でも UI 一時状態が初期化されること
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-save-a-btn") as TestElement);
    });
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: makeStudio("proj_mv", [{ id: "v2", name: "V2", clips: [clipC] }], null),
        selectedClip: null,
        initialColorCurvesOpen: true,
      }),
    );
    await harness.render(
      createElement(ColorWheelsPanel, {
        studio: makeStudio("proj_mv", [{ id: "v2", name: "V2", clips: [clipC] }], "c"),
        selectedClip: clipC,
        initialColorCurvesOpen: true,
      }),
    );
    expect(harness.container.findByTestId("color-curves-ab-toggle")?.disabled).toBe(true);
  });

  it("シナリオ 5: ドラッグ中のクリップ切替レース窓で pointermove / pointerup が切替先の onChange へ誤コミットしない", async () => {
    const startSpec: ColorCurvesSpec = {
      ...createDefaultColorCurvesSpec(),
      enabled: true,
      hue_vs_hue: [{ x: 0.25, y: 0.1 }],
    };
    const onChangeB = vi.fn();

    let dragEventsFiredInLayout = false;
    const fireDragInLayout = () => {
      if (!dragEventsFiredInLayout) {
        dragEventsFiredInLayout = true;
        harness.win.dispatchEvent({
          type: "pointermove",
          pointerId: 42,
          clientX: 180,
          clientY: 20,
        });
        harness.win.dispatchEvent({ type: "pointerup", pointerId: 42 });
      }
    };

    await harness.render(
      createElement(
        Fragment,
        null,
        createElement(ColorCurvesPanel, {
          spec: startSpec,
          clipScopeKey: "drag-a",
          onChange: () => {},
          onResetAll: () => {},
        }),
        createElement(LayoutEffectProbe, { trigger: false, onCommit: fireDragInLayout }),
      ),
    );

    const pt0 = harness.container.findByTestId("color-curve-point-0") as TestElement;
    await act(async () => {
      const p = getReactProps(pt0);
      (p.onPointerDown as (e: unknown) => void)({
        button: 0,
        pointerId: 42,
        clientX: 60,
        clientY: 60,
        stopPropagation() {},
      });
    });

    // クリップBへ切り替えた直後・useEffect 実行前のレース窓（useLayoutEffect）で pointermove / pointerup を送出
    await harness.render(
      createElement(
        Fragment,
        null,
        createElement(ColorCurvesPanel, {
          spec: createDefaultColorCurvesSpec(),
          clipScopeKey: "drag-b",
          onChange: onChangeB,
          onResetAll: () => {},
        }),
        createElement(LayoutEffectProbe, { trigger: true, onCommit: fireDragInLayout }),
      ),
    );
    expect(dragEventsFiredInLayout).toBe(true);
    expect(onChangeB).not.toHaveBeenCalled();
    expect(harness.container.findByTestId("color-curves-point-x-input")).toBeNull();
  });
});
