import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  createDefaultPhotoColorWheels,
  PhotoColorWheelsPanel,
  type PhotoColorWheelsState,
} from "../features/inspector/PhotoColorWheelsPanel";
import {
  getPhotoWheelsPresetStoreState,
  PHOTO_WHEELS_PACK_SCHEMA,
  PHOTO_WHEELS_PRESETS_STORAGE_KEY,
  photoWheelsPresetActions,
} from "../features/inspector/photoColorWheelsPresetStore";
import {
  ColorCurvesPanel,
  type ColorCurvesPanelProps,
} from "../features/timeline/ColorCurvesPanel";
import {
  type ColorCurvesSpec,
  createDefaultColorCurvesSpec,
} from "../features/timeline/colorCurvesEngine";
import {
  COLOR_CURVES_PRESET_PACK_SCHEMA,
  COLOR_CURVES_PRESET_PACK_VERSION,
  COLOR_CURVES_PRESET_STORAGE_KEY,
  colorCurvesPresetActions,
  MAX_COLOR_CURVE_POINTS_PER_CHANNEL,
} from "../features/timeline/colorCurvesPresetStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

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
}

class TestText extends TestNode {
  data: string;
  constructor(data: string, doc: TestDocument) {
    super(3, "#text", doc);
    this.data = data;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = String(v);
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(v: string) {
    this.data = String(v);
  }
}

class TestElement extends TestNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  clickedCount = 0;
  blurredCount = 0;
  rect = { left: 0, top: 0, width: 240, height: 148 };
  href = "";
  download = "";
  rel = "";
  selected = false;

  get options(): TestElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }

  constructor(tagName: string, doc: TestDocument, namespaceURI = "http://www.w3.org/1999/xhtml") {
    super(1, tagName.toUpperCase(), doc);
    this.tagName = tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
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
    if (v) this.appendChild(new TestText(String(v), this.ownerDocument as TestDocument));
  }
  setAttribute(name: string, value: string) {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === "value") this.value = str;
    if (name === "disabled") this.disabled = true;
    if (name === "href") this.href = str;
    if (name === "download") this.download = str;
    if (name === "rel") this.rel = str;
  }
  setAttributeNS(_ns: string | null, name: string, value: string) {
    this.setAttribute(name, value);
  }
  getAttribute(name: string): string | null {
    if (name === "value") return this.value;
    if (name === "disabled") return this.disabled ? "" : null;
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
  }
  hasAttribute(name: string): boolean {
    if (name === "disabled") return this.disabled || this.attributes.has("disabled");
    return this.attributes.has(name);
  }
  getBoundingClientRect() {
    return {
      ...this.rect,
      right: this.rect.left + this.rect.width,
      bottom: this.rect.top + this.rect.height,
      x: this.rect.left,
      y: this.rect.top,
      toJSON: () => ({}),
    };
  }
  setPointerCapture(_id: number) {}
  hasPointerCapture(_id: number): boolean {
    return true;
  }
  releasePointerCapture(_id: number) {}
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
    const props = getReactProps(this);
    if (typeof props.onFocus === "function") {
      props.onFocus({ target: this, currentTarget: this });
    }
  }
  blur() {
    this.blurredCount += 1;
    if (this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = null;
    const props = getReactProps(this);
    if (typeof props.onBlur === "function") {
      props.onBlur({ target: this, currentTarget: this });
    }
  }
  click() {
    this.clickedCount += 1;
  }
  findAll(predicate: (el: TestElement) => boolean, acc: TestElement[] = []): TestElement[] {
    if (predicate(this)) acc.push(this);
    for (const child of this.childNodes) {
      if (child instanceof TestElement) child.findAll(predicate, acc);
    }
    return acc;
  }
  findByTestId(testId: string): TestElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === testId)[0] ?? null;
  }
  findAllByTestId(testId: string): TestElement[] {
    return this.findAll((el) => el.getAttribute("data-testid") === testId);
  }
}

class TestDocument extends TestNode {
  documentElement: TestElement;
  body: TestElement;
  activeElement: TestElement | null = null;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new TestElement("html", this);
    this.body = new TestElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string) {
    return new TestElement(tag, this);
  }
  createElementNS(ns: string, tag: string) {
    return new TestElement(tag, this, ns);
  }
  createTextNode(text: string) {
    return new TestText(String(text), this);
  }
  createComment(text: string) {
    return new TestText(`<!--${text}-->`, this);
  }
}

function getReactProps(el: TestElement): Record<string, (...args: unknown[]) => unknown> {
  const rec = el as unknown as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (key.startsWith("__reactProps$")) {
      return (rec[key] as Record<string, (...args: unknown[]) => unknown>) ?? {};
    }
  }
  return {};
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  let throwOnSet = false;
  let throwOnGet = false;
  let silentDropSet = false;
  let setCalls = 0;
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      if (throwOnGet) throw new Error("SecurityError");
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      setCalls += 1;
      if (throwOnSet) throw new Error("QuotaExceededError");
      if (silentDropSet) return;
      map.set(key, String(value));
    },
  };
  return {
    storage,
    map,
    getSetCalls: () => setCalls,
    resetSetCalls: () => {
      setCalls = 0;
    },
    setThrowOnSet: (v: boolean) => {
      throwOnSet = v;
    },
    setThrowOnGet: (v: boolean) => {
      throwOnGet = v;
    },
    setSilentDropSet: (v: boolean) => {
      silentDropSet = v;
    },
  };
}

function makeKeyEvent(target: TestElement, overrides: Record<string, unknown> = {}) {
  let defaultPrevented = false;
  let stopped = false;
  return {
    key: "",
    code: "",
    repeat: false,
    isComposing: false,
    keyCode: 0,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target,
    currentTarget: target,
    nativeEvent: {
      isComposing: Boolean(overrides.isComposing),
      keyCode: Number(overrides.keyCode ?? 0),
    },
    preventDefault() {
      defaultPrevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    get defaultPrevented() {
      return defaultPrevented;
    },
    get propagationStopped() {
      return stopped;
    },
    ...overrides,
  };
}

function clickEl(el: TestElement) {
  const props = getReactProps(el);
  if (typeof props.onClick === "function") {
    props.onClick({
      target: el,
      currentTarget: el,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
  }
}

function setInputValue(el: TestElement, value: string) {
  el.value = value;
  const props = getReactProps(el);
  if (typeof props.onChange === "function") {
    props.onChange({ target: el, currentTarget: el });
  }
}

function makeProject(id: string): ProjectSnapshotDto_Serialize {
  return {
    id,
    name: `Project ${id}`,
    colorWheels: {
      lift: { r: 0, g: 0, b: 0, luma: 0 },
      gamma: { r: 0, g: 0, b: 0, luma: 0 },
      gain: { r: 0, g: 0, b: 0, luma: 0 },
    },
  } as unknown as ProjectSnapshotDto_Serialize;
}

function makeStudio(project: ProjectSnapshotDto_Serialize | null): StudioStateController {
  return {
    project,
    clientMode: "browser",
  } as unknown as StudioStateController;
}

class TestIFrameElement extends TestElement {}
class TestShadowRoot extends TestNode {}

function createDomHarness() {
  const doc = new TestDocument();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const mem = createMemoryStorage();
  const winListeners = new Map<string, ListenerEntry[]>();
  const mockWindow = {
    document: doc,
    localStorage: mem.storage,
    sessionStorage: mem.storage,
    HTMLElement: TestElement,
    HTMLIFrameElement: TestIFrameElement,
    SVGElement: TestElement,
    Element: TestElement,
    Node: TestNode,
    ShadowRoot: TestShadowRoot,
    addEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opt?: boolean | AddEventListenerOptions,
    ) {
      const capture = normalizeCapture(opt);
      const list = winListeners.get(type) ?? [];
      if (!list.some((item) => item.fn === fn && item.capture === capture)) {
        list.push({ fn, capture });
        winListeners.set(type, list);
      }
    },
    removeEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opt?: boolean | AddEventListenerOptions,
    ) {
      const capture = normalizeCapture(opt);
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(rawEv: Record<string, unknown>) {
      const type = String(rawEv.type ?? "");
      const list = [...(winListeners.get(type) ?? [])];
      for (const item of list) {
        item.fn(rawEv);
      }
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    queueMicrotask: globalThis.queueMicrotask.bind(globalThis),
  };

  const prevGlobals = {
    HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
    HTMLIFrameElement: (globalThis as Record<string, unknown>).HTMLIFrameElement,
    SVGElement: (globalThis as Record<string, unknown>).SVGElement,
    Element: (globalThis as Record<string, unknown>).Element,
    Node: (globalThis as Record<string, unknown>).Node,
    ShadowRoot: (globalThis as Record<string, unknown>).ShadowRoot,
  };
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = mockWindow;
  (globalThis as Record<string, unknown>).localStorage = mem.storage;
  (globalThis as Record<string, unknown>).sessionStorage = mem.storage;
  (globalThis as Record<string, unknown>).HTMLElement = TestElement;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = TestIFrameElement;
  (globalThis as Record<string, unknown>).SVGElement = TestElement;
  (globalThis as Record<string, unknown>).Element = TestElement;
  (globalThis as Record<string, unknown>).Node = TestNode;
  (globalThis as Record<string, unknown>).ShadowRoot = TestShadowRoot;

  let root: Root | null = null;
  const render = async (el: React.ReactElement) => {
    if (!root) {
      root = createRoot(container as unknown as HTMLElement);
    }
    await act(async () => {
      root?.render(el);
    });
  };
  const unmount = async () => {
    if (!root) return;
    const r = root;
    root = null;
    await act(async () => {
      r.unmount();
    });
  };

  return {
    doc,
    container,
    mem,
    mockWindow,
    render,
    unmount,
    restoreGlobals: () => {
      for (const [k, v] of Object.entries(prevGlobals)) {
        (globalThis as Record<string, unknown>)[k] = v;
      }
    },
  };
}

function ControlledWheelsHost() {
  const [w, setW] = useState<PhotoColorWheelsState>(createDefaultPhotoColorWheels);
  const p = makeProject("p-num-1");
  return createElement(PhotoColorWheelsPanel, {
    studio: makeStudio(p),
    project: p,
    wheels: w,
    onChange: (next) => setW(next),
  });
}

function DualCurvesHost({ scopeKey, spec }: { scopeKey: string; spec: ColorCurvesSpec }) {
  return createElement(
    "div",
    null,
    createElement(ColorCurvesPanel, {
      spec,
      onChange: () => {},
      onResetAll: () => {},
      clipScopeKey: scopeKey,
      defaultExchangeOpen: true,
      initialCurveKind: "hue_vs_sat",
    } as ColorCurvesPanelProps),
    createElement(ColorCurvesPanel, {
      spec,
      onChange: () => {},
      onResetAll: () => {},
      clipScopeKey: `${scopeKey}-b`,
      defaultExchangeOpen: true,
    }),
  );
}

function CurvePtsHost({
  initialSpec,
  onChangeSpy,
}: {
  initialSpec: ColorCurvesSpec;
  onChangeSpy: (next: ColorCurvesSpec) => void;
}) {
  const [s, setS] = useState<ColorCurvesSpec>(initialSpec);
  return createElement(ColorCurvesPanel, {
    spec: s,
    initialCurveKind: "hue_vs_sat",
    onChange: (next) => {
      onChangeSpy(next);
      setS(next);
    },
    onResetAll: () => setS(createDefaultColorCurvesSpec()),
    clipScopeKey: "clip-pts",
  });
}

describe("Issue #1217: 写真カラーホイール＆カラーカーブパネル 深掘り UI/UX 品質強化", () => {
  const prevGlobals = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
    navigator: globalThis.navigator,
    URL: globalThis.URL,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
  };
  let harness: ReturnType<typeof createDomHarness>;

  beforeEach(() => {
    harness = createDomHarness();
    colorCurvesPresetActions.resetAllForTests();
    for (const l of [...getPhotoWheelsPresetStoreState().looks]) {
      photoWheelsPresetActions.deleteLook(l.id);
    }
    photoWheelsPresetActions.clearClipboard();
    // Reset wheels store via deleting persisted looks cleanly
    const existingRaw = harness.mem.storage.getItem(PHOTO_WHEELS_PRESETS_STORAGE_KEY);
    if (existingRaw) harness.mem.storage.removeItem(PHOTO_WHEELS_PRESETS_STORAGE_KEY);
  });

  afterEach(async () => {
    await harness.unmount();
    harness.restoreGlobals();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    vi.restoreAllMocks();
    (globalThis as Record<string, unknown>).document = prevGlobals.document;
    (globalThis as Record<string, unknown>).window = prevGlobals.window;
    (globalThis as Record<string, unknown>).localStorage = prevGlobals.localStorage;
    (globalThis as Record<string, unknown>).sessionStorage = prevGlobals.sessionStorage;
    Object.defineProperty(globalThis, "navigator", {
      value: prevGlobals.navigator,
      configurable: true,
    });
    (globalThis as Record<string, unknown>).URL = prevGlobals.URL;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT =
      prevGlobals.IS_REACT_ACT_ENVIRONMENT;
  });

  it("シナリオ 1: ソース契約 — 10px未満ゼロ・disabled:opacity禁止・truncate撤廃・maxLength撤廃・直色allow-list", () => {
    const wheelsSrc = readFileSync(
      resolve("src/features/inspector/PhotoColorWheelsPanel.tsx"),
      "utf8",
    );
    const curvesSrc = readFileSync(resolve("src/features/timeline/ColorCurvesPanel.tsx"), "utf8");

    for (const src of [wheelsSrc, curvesSrc]) {
      expect(src).not.toMatch(/text-\[(?:[0-9](?:\.\d+)?px|10\.\d+px)\]/);
      expect(src).not.toContain("disabled:opacity-");
      expect(src).not.toMatch(/\btruncate\b/);
      expect(src).not.toMatch(/\bmaxLength=/);
      expect(src).toContain("break-words");
      expect(src).toContain("flex-wrap");
      expect(src).toContain("useId()");
    }

    // Wheels UI hard-coded dark colors replaced with theme vars
    for (const bad of [
      "#0f1013",
      "#141518",
      "#262a32",
      "#242830",
      "#282c35",
      "#4f5666",
      "#c4c9d4",
      "#e6e8ec",
    ]) {
      expect(wheelsSrc).not.toContain(bad);
    }
    // Curves UI hard-coded dark colors replaced with theme vars
    for (const bad of [
      "#14171e",
      "#272c38",
      "#222733",
      "#202530",
      "#3d4558",
      "#6b7385",
      "#2b3140",
      "#60a5fa",
      "#e2e8f0",
      "border-white/30",
    ]) {
      expect(curvesSrc).not.toContain(bad);
    }
  });

  it("シナリオ 2: IME 保護・repeat 保護・Escape LIFO 優先順（ドラッグ > 入力復帰 > ドロワー閉鎖 > 非消費）", async () => {
    const onChange = vi.fn();
    const project = makeProject("p-esc-1");
    await harness.render(
      createElement(PhotoColorWheelsPanel, {
        studio: makeStudio(project),
        project,
        onChange,
      }),
    );

    // Closed drawer + idle: Escape must NOT be consumed
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(invokeTopModalEscapeHandler()).toBe(false);

    // Open share drawer -> Escape handler registered
    const shareToggle = harness.container.findByTestId("photo-wheels-share-toggle-btn");
    expect(shareToggle).not.toBeNull();
    await act(async () => {
      clickEl(shareToggle as TestElement);
    });
    expect(harness.container.findByTestId("photo-wheels-exchange-drawer")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // Focus precision X input, type partial draft "0." -> Escape 1 reverts draft & blurs WITHOUT closing drawer
    const xInput = harness.container.findByTestId("photo-wheels-precision-x-input") as TestElement;
    await act(async () => {
      xInput.focus();
      setInputValue(xInput, "0.");
    });
    expect(xInput.value).toBe("0.");

    // IME composing Escape must NOT revert or close drawer
    const imeEsc = makeKeyEvent(xInput, { key: "Escape", isComposing: true, keyCode: 229 });
    await act(async () => {
      getReactProps(xInput).onKeyDown(imeEsc);
    });
    expect(xInput.value).toBe("0.");
    expect(harness.container.findByTestId("photo-wheels-exchange-drawer")).not.toBeNull();

    // window capture Escape #1 reverts focused field draft & blurs (sync blur commit suppressed), keeps drawer OPEN
    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(xInput.value).toBe("0");
    expect(onChange).not.toHaveBeenCalled();
    expect(harness.container.findByTestId("photo-wheels-exchange-drawer")).not.toBeNull();

    // window capture Escape #2 closes drawer
    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(harness.container.findByTestId("photo-wheels-exchange-drawer")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Button e.repeat protection
    const saveBtn = harness.container.findByTestId("photo-wheels-save-look-btn") as TestElement;
    const repeatEnter = makeKeyEvent(saveBtn, { key: "Enter", repeat: true });
    await act(async () => {
      getReactProps(saveBtn).onKeyDown(repeatEnter);
    });
    expect(repeatEnter.defaultPrevented).toBe(true);
    expect(repeatEnter.propagationStopped).toBe(true);
  });

  it("シナリオ 3: 精密数値入力 — 生文字列保持・全角正規化・円盤外拒否・Enter維持/blur復帰・maxLength撤廃とUTF-16検証", async () => {
    await harness.render(createElement(ControlledWheelsHost));

    const xInput = harness.container.findByTestId("photo-wheels-precision-x-input") as TestElement;
    const yInput = harness.container.findByTestId("photo-wheels-precision-y-input") as TestElement;

    // Draft retained for "1." and "-0" and full-width "－０．６"
    await act(async () => {
      xInput.focus();
      setInputValue(xInput, "1.");
    });
    expect(xInput.value).toBe("1.");

    await act(async () => {
      setInputValue(xInput, "－０．６");
      getReactProps(xInput).onKeyDown(makeKeyEvent(xInput, { key: "Enter" }));
    });
    // Committed valid X=-0.6 and cleared draft
    expect(xInput.value).toBe("-0.6");

    // Set Y=0.9 -> outside unit circle (hypot(-0.6, 0.9) > 1) -> Enter keeps draft & aria-invalid + partner hint
    await act(async () => {
      yInput.focus();
      setInputValue(yInput, "0.9");
      getReactProps(yInput).onKeyDown(makeKeyEvent(yInput, { key: "Enter" }));
    });
    expect(yInput.value).toBe("0.9");
    expect(yInput.getAttribute("aria-invalid")).toBe("true");
    const errId = yInput.getAttribute("aria-describedby") as string;
    const errEl = harness.container.findAll((el) => el.getAttribute("id") === errId)[0];
    expect(errEl?.getAttribute("role")).toBe("alert");
    expect(errEl?.textContent).toContain("X が -0.6");

    // Blur reverts invalid draft to 0 and clears alert
    await act(async () => {
      yInput.blur();
    });
    expect(yInput.value).toBe("0");
    expect(yInput.getAttribute("aria-invalid")).toBeNull();

    // Name UTF-16 length > 80 rejected without silent truncation
    const nameInput = harness.container.findByTestId("photo-wheels-save-name-input") as TestElement;
    const longName = "あ".repeat(81);
    await act(async () => {
      setInputValue(nameInput, longName);
    });
    expect(nameInput.value.length).toBe(81);
    expect(nameInput.getAttribute("aria-invalid")).toBe("true");

    // Control char in name rejected
    await act(async () => {
      setInputValue(nameInput, "テスト\u0007名");
    });
    expect(nameInput.getAttribute("aria-invalid")).toBe("true");
  });

  it("シナリオ 4: JSON 厳密検証・保存失敗照合（ホイール検知のみ/カーブ巻戻し）・複製/DL異常系", async () => {
    const project = makeProject("p-json-1");
    await harness.render(
      createElement(PhotoColorWheelsPanel, {
        studio: makeStudio(project),
        project,
      }),
    );

    // Open share drawer
    await act(async () => {
      clickEl(harness.container.findByTestId("photo-wheels-share-toggle-btn") as TestElement);
    });
    const ta = harness.container.findByTestId("photo-wheels-exchange-textarea") as TestElement;
    const importBtn = harness.container.findByTestId("photo-wheels-import-pack-btn") as TestElement;

    // 1. Prototype pollution key rejected, draft retained
    const protoPayload = `{"schema":"${PHOTO_WHEELS_PACK_SCHEMA}","looks":[{"name":"x","__proto__":{"polluted":true},"params":{}}]}`;
    await act(async () => {
      setInputValue(ta, protoPayload);
      clickEl(importBtn);
    });
    expect(ta.value).toBe(protoPayload);
    expect(ta.getAttribute("aria-invalid")).toBe("true");

    // 2. Non-finite number 1e309 rejected
    const infPayload = `{"schema":"${PHOTO_WHEELS_PACK_SCHEMA}","looks":[{"name":"inf","params":{"lift":{"x":1e309,"y":0,"luma":0},"gamma":{"x":0,"y":0,"luma":0},"gain":{"x":0,"y":0,"luma":0}}}]}`;
    await act(async () => {
      setInputValue(ta, infPayload);
      clickEl(importBtn);
    });
    expect(ta.getAttribute("aria-invalid")).toBe("true");

    // 3. Value containing "prototype" string IS ALLOWED
    const okValuePayload = JSON.stringify({
      schema: PHOTO_WHEELS_PACK_SCHEMA,
      looks: [
        {
          name: "値内prototype許容",
          note: "prototype向け調整",
          params: createDefaultPhotoColorWheels(),
        },
      ],
    });
    await act(async () => {
      setInputValue(ta, okValuePayload);
      clickEl(importBtn);
    });
    expect(ta.getAttribute("aria-invalid")).toBeNull();

    // 4. Depth 17 rejected
    let deep = '{"a":1}';
    for (let d = 0; d < 17; d += 1) deep = `{"n":${deep}}`;
    await act(async () => {
      setInputValue(ta, deep);
      clickEl(importBtn);
    });
    expect(ta.getAttribute("aria-invalid")).toBe("true");

    // 5. UTF-8 > 1 MiB rejected
    const bigNote = "あ".repeat(360_000); // > 1,080,000 bytes
    const bigPayload = `{"schema":"${PHOTO_WHEELS_PACK_SCHEMA}","looks":[{"name":"big","note":"${bigNote}","params":{}}]}`;
    await act(async () => {
      setInputValue(ta, bigPayload);
      clickEl(importBtn);
    });
    expect(ta.getAttribute("aria-invalid")).toBe("true");

    // 6. Clipboard undefined -> role=alert (no fake success)
    Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
    await act(async () => {
      setInputValue(ta, okValuePayload);
      clickEl(harness.container.findByTestId("photo-wheels-copy-pack-btn") as TestElement);
    });
    expect(harness.container.findByTestId("photo-wheels-feedback")?.getAttribute("role")).toBe(
      "alert",
    );

    // 7. Download URL revoked on click exception
    const revokeSpy = vi.fn();
    (globalThis as Record<string, unknown>).URL = {
      createObjectURL: vi.fn(() => "blob:test-url-1"),
      revokeObjectURL: revokeSpy,
    };
    const origCreate = harness.doc.createElement.bind(harness.doc);
    vi.spyOn(harness.doc, "createElement").mockImplementation((tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "a") {
        el.click = () => {
          throw new Error("download failed");
        };
      }
      return el;
    });
    await act(async () => {
      clickEl(harness.container.findByTestId("photo-wheels-download-pack-btn") as TestElement);
    });
    expect(revokeSpy).toHaveBeenCalledWith("blob:test-url-1");
    expect(harness.container.findByTestId("photo-wheels-feedback")?.getAttribute("role")).toBe(
      "alert",
    );

    // 8. Persistence silent drop on wheels -> alert warning (no fake rollback)
    harness.mem.setSilentDropSet(true);
    const nameInput = harness.container.findByTestId("photo-wheels-save-name-input") as TestElement;
    await act(async () => {
      setInputValue(nameInput, "失敗検知ルック");
      clickEl(harness.container.findByTestId("photo-wheels-save-look-btn") as TestElement);
    });
    const fb = harness.container.findByTestId("photo-wheels-feedback");
    expect(fb?.getAttribute("role")).toBe("alert");
    expect(fb?.textContent).toContain("再読み込みすると失われる可能性があります");
    harness.mem.setSilentDropSet(false);
  });

  it("シナリオ 4b: カーブパネル — 保存失敗時は reloadFromStorage でロールバックし role=alert・JSON 検証・DL成功文言", async () => {
    colorCurvesPresetActions.resetAllForTests();
    const spec = createDefaultColorCurvesSpec();
    await harness.render(
      createElement(ColorCurvesPanel, {
        spec,
        onChange: () => {},
        onResetAll: () => {},
        clipScopeKey: "clip-1",
        defaultExchangeOpen: true,
      }),
    );

    // First save succeeds & persists
    const nameInput = harness.container.findByTestId(
      "color-curves-preset-name-input",
    ) as TestElement;
    const saveBtn = harness.container.findByTestId("color-curves-preset-save-btn") as TestElement;
    await act(async () => {
      setInputValue(nameInput, "保存済みカーブ");
      clickEl(saveBtn);
    });
    expect(harness.mem.map.has(COLOR_CURVES_PRESET_STORAGE_KEY)).toBe(true);

    // Second save silently fails -> rolled back via reloadFromStorage, draft kept
    harness.mem.setSilentDropSet(true);
    await act(async () => {
      setInputValue(nameInput, "未保存カーブ");
      clickEl(saveBtn);
    });
    const fb = harness.container.findByTestId("color-curves-preset-feedback");
    expect(fb?.getAttribute("role")).toBe("alert");
    expect(nameInput.value).toBe("未保存カーブ");
    expect(harness.container.findAllByTestId("color-curves-custom-preset-item")).toHaveLength(1);
    harness.mem.setSilentDropSet(false);

    // Duplicate pack-internal names rejected
    const importTa = harness.container.findByTestId(
      "color-curves-import-json-textarea",
    ) as TestElement;
    const importBtn = harness.container.findByTestId("color-curves-import-json-btn") as TestElement;
    const dupPack = JSON.stringify({
      schema: COLOR_CURVES_PRESET_PACK_SCHEMA,
      version: COLOR_CURVES_PRESET_PACK_VERSION,
      presets: [
        { name: "重複", note: "", spec },
        { name: "重複", note: "", spec },
      ],
    });
    await act(async () => {
      setInputValue(importTa, dupPack);
      clickEl(importBtn);
    });
    expect(importTa.getAttribute("aria-invalid")).toBe("true");

    // Export + download success says ダウンロードを開始しました
    const revokeSpy = vi.fn();
    (globalThis as Record<string, unknown>).URL = {
      createObjectURL: vi.fn(() => "blob:curves-ok"),
      revokeObjectURL: revokeSpy,
    };
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-export-json-btn") as TestElement);
      clickEl(harness.container.findByTestId("color-curves-download-json-btn") as TestElement);
    });
    expect(harness.container.findByTestId("color-curves-exchange-feedback")?.textContent).toContain(
      "ダウンロードを開始しました",
    );
  });

  it("シナリオ 5: 操作別マイクロタスクロック・世代トークン付き非同期失敗ロールバック・StrictMode 純粋性", async () => {
    let rejectFirst!: (e: Error) => void;
    let callCount = 0;
    const onChange = vi.fn();
    const onSync = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise<void>((_res, rej) => {
          rejectFirst = rej;
        });
      }
      return Promise.resolve();
    });
    const project = makeProject("p-gen-1");
    await harness.render(
      createElement(
        StrictMode,
        null,
        createElement(PhotoColorWheelsPanel, {
          studio: makeStudio(project),
          project,
          onChange,
          onSyncColorWheels: onSync,
        }),
      ),
    );

    const xInput = harness.container.findByTestId("photo-wheels-precision-x-input") as TestElement;
    // Edit #1 (pending promise)
    await act(async () => {
      xInput.focus();
      setInputValue(xInput, "0.2");
      getReactProps(xInput).onKeyDown(makeKeyEvent(xInput, { key: "Enter" }));
    });
    // Edit #2 (succeeds immediately)
    await act(async () => {
      setInputValue(xInput, "0.4");
      getReactProps(xInput).onKeyDown(makeKeyEvent(xInput, { key: "Enter" }));
    });
    expect(xInput.value).toBe("0.4");

    // Late rejection of Edit #1 must NOT overwrite Edit #2
    await act(async () => {
      rejectFirst(new Error("late failure"));
    });
    expect(xInput.value).toBe("0.4");
    const fb = harness.container.findByTestId("photo-wheels-feedback");
    expect(fb?.getAttribute("role")).toBe("alert");
    expect(fb?.textContent).toContain("最新操作は保持しているため、直前の状態へは戻していません");

    // StrictMode single save = single setItem call
    harness.mem.resetSetCalls();
    const nameInput = harness.container.findByTestId("photo-wheels-save-name-input") as TestElement;
    const saveBtn = harness.container.findByTestId("photo-wheels-save-look-btn") as TestElement;
    await act(async () => {
      setInputValue(nameInput, "Strictテストルック");
      clickEl(saveBtn);
      // Same-microtask duplicate click blocked by lock
      clickEl(saveBtn);
    });
    expect(harness.mem.getSetCalls()).toBe(1);
  });

  it("シナリオ 6 & 7: 複数マウント ID 一意・対象/タブ切替初期化・外部更新下書き保護・カーブ点精密入力/Delete削除/24点上限", async () => {
    const specWithPts: ColorCurvesSpec = {
      ...createDefaultColorCurvesSpec(),
      enabled: true,
      hue_vs_sat: [
        { x: 0.25, y: 0.2 },
        { x: 0.5, y: -0.2 },
      ],
    };

    await harness.render(createElement(DualCurvesHost, { scopeKey: "clip-a", spec: specWithPts }));

    // Unique select IDs across 2 mounts
    const selects = harness.container.findAllByTestId("color-curves-import-policy-select");
    expect(selects).toHaveLength(2);
    expect(selects[0].getAttribute("id")).not.toBe(selects[1].getAttribute("id"));

    // Same-scope external update preserves focused draft in import textarea
    const importAreas = harness.container.findAllByTestId("color-curves-import-json-textarea");
    await act(async () => {
      importAreas[0].focus();
      setInputValue(importAreas[0], "draft-keep");
    });
    await harness.render(
      createElement(DualCurvesHost, {
        scopeKey: "clip-a",
        spec: { ...specWithPts, hue_vs_sat: [{ x: 0.1, y: 0.3 }] },
      }),
    );
    expect(importAreas[0].value).toBe("draft-keep");

    // Scope switch clears import draft
    await harness.render(
      createElement(DualCurvesHost, {
        scopeKey: "clip-new",
        spec: createDefaultColorCurvesSpec(),
      }),
    );
    const afterSwitchAreas = harness.container.findAllByTestId("color-curves-import-json-textarea");
    expect(afterSwitchAreas[0].value).toBe("");

    // Scenario 7: Curve point selection, precision X crossing reorder, Delete removal, 24-point limit
    const onChangePts = vi.fn();
    await harness.render(
      createElement(CurvePtsHost, { initialSpec: specWithPts, onChangeSpy: onChangePts }),
    );

    const pt0 = harness.container.findByTestId("color-curve-point-0") as TestElement;
    await act(async () => {
      getReactProps(pt0).onPointerDown({
        button: 0,
        pointerId: 1,
        clientX: 60,
        clientY: 60,
        stopPropagation: () => {},
      });
      harness.mockWindow.dispatchEvent({ type: "pointerup", pointerId: 1 });
    });

    // Precision inputs shown; crossing neighbor (90 -> 270 deg) reorders
    const ptXInput = harness.container.findByTestId("color-curves-point-x-input") as TestElement;
    await act(async () => {
      ptXInput.focus();
      setInputValue(ptXInput, "270");
      getReactProps(ptXInput).onKeyDown(makeKeyEvent(ptXInput, { key: "Enter" }));
    });
    expect(ptXInput.value).toBe("270");

    // Near-duplicate X (180 deg matches existing 0.5) rejected
    await act(async () => {
      setInputValue(ptXInput, "180");
      getReactProps(ptXInput).onKeyDown(makeKeyEvent(ptXInput, { key: "Enter" }));
    });
    expect(ptXInput.getAttribute("aria-invalid")).toBe("true");

    // Delete key on focused point removes it (IME guarded first)
    const pt1 = harness.container.findByTestId("color-curve-point-1") as TestElement;
    const imeDel = makeKeyEvent(pt1, { key: "Delete", isComposing: true, keyCode: 229 });
    await act(async () => {
      getReactProps(pt1).onKeyDown(imeDel);
    });
    expect(harness.container.findAllByTestId("color-curve-point-1")).toHaveLength(1);

    const realDel = makeKeyEvent(pt1, { key: "Delete" });
    await act(async () => {
      getReactProps(pt1).onKeyDown(realDel);
    });
    expect(realDel.propagationStopped).toBe(true);
    expect(harness.container.findAllByTestId("color-curve-point-1")).toHaveLength(0);

    // 24-point limit blocks canvas click add with role=alert
    const fullSpec: ColorCurvesSpec = {
      ...createDefaultColorCurvesSpec(),
      enabled: true,
      hue_vs_sat: Array.from({ length: MAX_COLOR_CURVE_POINTS_PER_CHANNEL }, (_, i) => ({
        x: Number((i / MAX_COLOR_CURVE_POINTS_PER_CHANNEL).toFixed(4)),
        y: 0,
      })),
    };
    await harness.render(
      createElement(ColorCurvesPanel, {
        spec: fullSpec,
        initialCurveKind: "hue_vs_sat",
        onChange: () => {},
        onResetAll: () => {},
        clipScopeKey: "clip-24",
      }),
    );
    const svg = harness.container.findByTestId("color-curves-svg") as TestElement;
    await act(async () => {
      getReactProps(svg).onPointerDown({
        button: 0,
        pointerId: 9,
        clientX: 120,
        clientY: 60,
      });
    });
    expect(
      harness.container.findByTestId("color-curves-preset-feedback")?.getAttribute("role"),
    ).toBe("alert");

    // Finding #5: quick hue anchor blocked when adding would exceed 24 points
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-anchor-red") as TestElement);
    });
    expect(harness.container.findByTestId("color-curves-preset-feedback")?.textContent).toContain(
      "最大 24 点",
    );
  });

  it("監査回帰: 全件無効JSON(spec欠落)・制御文字重複一致・近接点[1e-4,0.004)非消失・359.99度拒否・disabledドラッグ中断/孤立Escape解除・厳密JSON境界", async () => {
    // 1. Curves: spec-missing JSON rejected (not fake success), control char strip parity ("a\u0001b" vs "ab")
    colorCurvesPresetActions.resetAllForTests();
    const spec = createDefaultColorCurvesSpec();
    await harness.render(
      createElement(ColorCurvesPanel, {
        spec,
        onChange: () => {},
        onResetAll: () => {},
        clipScopeKey: "clip-audit",
        defaultExchangeOpen: true,
      }),
    );
    const importTa = harness.container.findByTestId(
      "color-curves-import-json-textarea",
    ) as TestElement;
    const importBtn = harness.container.findByTestId("color-curves-import-json-btn") as TestElement;

    const noSpecPack = JSON.stringify({
      schema: COLOR_CURVES_PRESET_PACK_SCHEMA,
      version: COLOR_CURVES_PRESET_PACK_VERSION,
      presets: [{ name: "specなし", note: "" }],
    });
    await act(async () => {
      setInputValue(importTa, noSpecPack);
      clickEl(importBtn);
    });
    expect(importTa.getAttribute("aria-invalid")).toBe("true");
    expect(
      harness.container.findByTestId("color-curves-exchange-feedback")?.getAttribute("role"),
    ).toBe("alert");

    const ctrlDupPack = JSON.stringify({
      schema: COLOR_CURVES_PRESET_PACK_SCHEMA,
      version: COLOR_CURVES_PRESET_PACK_VERSION,
      presets: [
        { name: "a\u0001b", note: "", spec },
        { name: "ab", note: "", spec },
      ],
    });
    await act(async () => {
      setInputValue(importTa, ctrlDupPack);
      clickEl(importBtn);
    });
    expect(importTa.getAttribute("aria-invalid")).toBe("true");
    expect(harness.container.findByTestId("color-curves-exchange-feedback")?.textContent).toContain(
      "重複",
    );

    // 2. Curves: exact boundary depth 16 allowed vs 17 rejected
    const makeNested = (d: number) => {
      let s = '"ok"';
      for (let i = 0; i < d; i += 1) s = `{"n":${s}}`;
      return s;
    };
    await act(async () => {
      setInputValue(importTa, makeNested(17));
      clickEl(importBtn);
    });
    expect(harness.container.findByTestId("color-curves-exchange-feedback")?.textContent).toContain(
      "ネスト深さ",
    );

    // Depth 16 passes structure check (fails only on schema, not depth)
    await act(async () => {
      setInputValue(importTa, makeNested(16));
      clickEl(importBtn);
    });
    expect(
      harness.container.findByTestId("color-curves-exchange-feedback")?.textContent,
    ).not.toContain("ネスト深さ");

    // 3. Curves: nearby point in [1e-4, 0.004) preserved & 359.99 deg rejected
    const closeSpec: ColorCurvesSpec = {
      ...createDefaultColorCurvesSpec(),
      enabled: true,
      hue_vs_sat: [
        { x: 0.25, y: 0.1 },
        { x: 0.5, y: 0.2 },
      ],
    };
    await harness.render(
      createElement(CurvePtsHost, { initialSpec: closeSpec, onChangeSpy: () => {} }),
    );
    const pt0 = harness.container.findByTestId("color-curve-point-0") as TestElement;
    await act(async () => {
      getReactProps(pt0).onPointerDown({
        button: 0,
        pointerId: 2,
        clientX: 60,
        clientY: 60,
        stopPropagation: () => {},
      });
      harness.mockWindow.dispatchEvent({ type: "pointerup", pointerId: 2 });
    });
    const ptXInput = harness.container.findByTestId("color-curves-point-x-input") as TestElement;
    // 181 deg (0.5028) is distance 0.0028 from 0.5 (inside [1e-4, 0.004)) -> both points kept
    await act(async () => {
      ptXInput.focus();
      setInputValue(ptXInput, "181");
      getReactProps(ptXInput).onKeyDown(makeKeyEvent(ptXInput, { key: "Enter" }));
    });
    expect(harness.container.findAllByTestId("color-curve-point-1")).toHaveLength(1);
    expect(ptXInput.value).toBe("181");

    // 359.99 deg rounds to 1.0 -> rejected instead of wrapping to 0
    await act(async () => {
      setInputValue(ptXInput, "359.99");
      getReactProps(ptXInput).onKeyDown(makeKeyEvent(ptXInput, { key: "Enter" }));
    });
    expect(ptXInput.getAttribute("aria-invalid")).toBe("true");

    // 4. Curves: disabled while focused cancels Escape registration cleanly
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await harness.render(
      createElement(ColorCurvesPanel, {
        spec: closeSpec,
        disabled: true,
        onChange: () => {},
        onResetAll: () => {},
        clipScopeKey: "clip-pts",
      }),
    );
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // 5. Curves: explicit false return from onUndo / onResetAll shows alert
    await harness.render(
      createElement(ColorCurvesPanel, {
        spec: closeSpec,
        canUndo: true,
        onChange: () => {},
        onUndo: () => false as unknown as void,
        onResetAll: () => false as unknown as void,
        clipScopeKey: "clip-false",
      }),
    );
    await act(async () => {
      clickEl(harness.container.findByTestId("color-curves-undo-btn") as TestElement);
    });
    expect(
      harness.container.findByTestId("color-curves-preset-feedback")?.getAttribute("role"),
    ).toBe("alert");

    // 6. Wheels: sync onChange throw rolls back & reports compensation throw
    let throwCount = 0;
    const compThrowOnChange = vi.fn(() => {
      throwCount += 1;
      throw new Error("boom");
    });
    const project = makeProject("p-throw-1");
    await harness.render(
      createElement(PhotoColorWheelsPanel, {
        studio: makeStudio(project),
        project,
        onChange: compThrowOnChange,
      }),
    );
    const xInput = harness.container.findByTestId("photo-wheels-precision-x-input") as TestElement;
    await act(async () => {
      xInput.focus();
      setInputValue(xInput, "0.3");
      getReactProps(xInput).onKeyDown(makeKeyEvent(xInput, { key: "Enter" }));
    });
    // Called once for commit + once for compensation (at most 1 retry)
    expect(throwCount).toBe(2);
    const fb = harness.container.findByTestId("photo-wheels-feedback");
    expect(fb?.getAttribute("role")).toBe("alert");
    expect(fb?.textContent).toContain("補償通知も失敗");

    // 7. Wheels: UTF-8 exact 1 MiB boundary (1,048,576 allowed vs 1,048,577 rejected)
    await act(async () => {
      clickEl(harness.container.findByTestId("photo-wheels-share-toggle-btn") as TestElement);
    });
    const shareTa = harness.container.findByTestId("photo-wheels-exchange-textarea") as TestElement;
    const shareImport = harness.container.findByTestId(
      "photo-wheels-import-pack-btn",
    ) as TestElement;
    const prefix = `{"schema":"${PHOTO_WHEELS_PACK_SCHEMA}","looks":[{"name":"b","note":"`;
    const suffix = `","params":{"lift":{"x":0,"y":0,"luma":0},"gamma":{"x":0,"y":0,"luma":0},"gain":{"x":0,"y":0,"luma":0}}}]}`;
    const exactPad = 1_048_576 - new TextEncoder().encode(prefix + suffix).byteLength;
    await act(async () => {
      setInputValue(shareTa, `${prefix}${"a".repeat(exactPad)}${suffix}`);
      clickEl(shareImport);
    });
    expect(shareTa.getAttribute("aria-invalid")).toBeNull();
    await act(async () => {
      setInputValue(shareTa, `${prefix}${"a".repeat(exactPad + 1)}${suffix}`);
      clickEl(shareImport);
    });
    expect(shareTa.getAttribute("aria-invalid")).toBe("true");
  });
});
