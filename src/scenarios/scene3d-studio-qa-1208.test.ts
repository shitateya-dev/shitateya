import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import {
  handleScene3DStudioKeyDown,
  type Scene3DShortcutKeyboardEventLike,
  Scene3DStudioPanel,
  type Scene3DStudioPanelProps,
} from "../features/scene3d/Scene3DStudioPanel";
import {
  loadScene3DRigPresetState,
  SCENE3D_CAMERA_BOOKMARKS_STORAGE_KEY,
  SCENE3D_CUSTOM_LIGHTING_RIGS_STORAGE_KEY,
  SCENE3D_RIG_FAVORITE_IDS_STORAGE_KEY,
  SCENE3D_RIG_PACK_FORMAT,
  SCENE3D_RIG_PACK_VERSION,
  saveCameraBookmark,
  saveScene3DRigPresetState,
} from "../features/scene3d/scene3dRigPresetStore";
import { getScene3DState, scene3dActions } from "../features/scene3d/scene3dStore";

const PANEL_SRC_PATH = resolve(process.cwd(), "src/features/scene3d/Scene3DStudioPanel.tsx");

// ---------------------------------------------------------------------------
// Minimal React 19 createRoot + act DOM harness (zero external deps)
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
  insertBefore<T extends TestNode>(node: T, before: TestNode | null): T {
    if (!before) return this.appendChild(node);
    if (node.parentNode) node.parentNode.removeChild(node);
    const idx = this.childNodes.indexOf(before);
    if (idx < 0) return this.appendChild(node);
    node.parentNode = this;
    this.childNodes.splice(idx, 0, node);
    return node;
  }
  contains(other: TestNode | null): boolean {
    let cur: TestNode | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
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
    this.listeners.set(
      type,
      list.filter((e) => !(e.fn === fn && e.capture === capture)),
    );
  }
  dispatchEvent(ev: Record<string, unknown>): boolean {
    const type = String(ev.type ?? "");
    const path: TestNode[] = [];
    let cur: TestNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    ev.target = ev.target ?? this;
    for (let i = path.length - 1; i >= 0; i -= 1) {
      ev.currentTarget = path[i];
      for (const e of [...(path[i].listeners.get(type) ?? [])]) {
        if (e.capture) e.fn(ev);
      }
      if (ev.cancelBubble) return !ev.defaultPrevented;
    }
    for (let i = 0; i < path.length; i += 1) {
      ev.currentTarget = path[i];
      for (const e of [...(path[i].listeners.get(type) ?? [])]) {
        if (!e.capture) e.fn(ev);
      }
      if (ev.cancelBubble) return !ev.defaultPrevented;
    }
    return !ev.defaultPrevented;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(new TestTextNode(v, this.ownerDocument));
  }
}

class TestTextNode extends TestNode {
  nodeValue: string;
  constructor(text: string, doc: TestDocument | null) {
    super(3, "#text", doc);
    this.nodeValue = text;
  }
  override get textContent(): string {
    return this.nodeValue;
  }
  override set textContent(v: string) {
    this.nodeValue = v;
  }
}

function getReactProps(el: TestElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  return key ? ((el as unknown as Record<string, Record<string, unknown>>)[key] ?? {}) : {};
}

class TestElement extends TestNode {
  tagName: string;
  namespaceURI: string | null;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  href = "";
  download = "";
  rel = "";
  type = "";
  open = false;
  scrollTop = 0;
  files: Array<{ name: string; size: number; text: () => Promise<string> }> | null = null;

  get options(): TestElement[] {
    return this.childNodes.filter(
      (c): c is TestElement => c instanceof TestElement && c.tagName === "OPTION",
    );
  }
  get selected(): boolean {
    return this.hasAttribute("selected");
  }
  set selected(v: boolean) {
    if (v) this.setAttribute("selected", "");
    else this.removeAttribute("selected");
  }
  getContext(): null {
    return null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 };
  }
  setPointerCapture = () => {};
  releasePointerCapture = () => {};
  hasPointerCapture = () => false;

  click = () => {
    const props = getReactProps(this);
    if (this.disabled) return;
    if (typeof props.onClick === "function") {
      props.onClick({
        target: this,
        currentTarget: this,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    }
  };

  constructor(tag: string, doc: TestDocument | null, ns: string | null = null) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }
  setAttribute(name: string, val: string) {
    const s = String(val);
    this.attributes.set(name, s);
    if (name === "value") this.value = s;
    if (name === "type") this.type = s;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
    if (name === "open") this.open = true;
  }
  setAttributeNS(_ns: string | null, name: string, val: string) {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
    if (name === "open") this.open = false;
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
  queryAll(pred: (el: TestElement) => boolean, acc: TestElement[] = []): TestElement[] {
    for (const child of this.childNodes) {
      if (child instanceof TestElement) {
        if (pred(child)) acc.push(child);
        child.queryAll(pred, acc);
      }
    }
    return acc;
  }
  findByTestId(tid: string): TestElement | null {
    return this.queryAll((el) => el.getAttribute("data-testid") === tid)[0] ?? null;
  }
  requireByTestId(tid: string): TestElement {
    const el = this.findByTestId(tid);
    if (!el) throw new Error(`Missing data-testid="${tid}"`);
    return el;
  }
  findByAriaLabel(label: string): TestElement | null {
    return this.queryAll((el) => el.getAttribute("aria-label") === label)[0] ?? null;
  }
  requireByAriaLabel(label: string): TestElement {
    const el = this.findByAriaLabel(label);
    if (!el) throw new Error(`Missing aria-label="${label}"`);
    return el;
  }
}

class TestDocument extends TestNode {
  activeElement: TestElement | null = null;
  body: TestElement;
  documentElement: TestElement;
  defaultView: TestWindow | null = null;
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
    return new TestTextNode(text, this);
  }
  getElementById(id: string): TestElement | null {
    return this.body.queryAll((el) => el.getAttribute("id") === id)[0] ?? null;
  }
  querySelector(selector: string): TestElement | null {
    if (selector.includes('[role="dialog"][aria-modal="true"]')) {
      return (
        this.body.queryAll(
          (el) => el.getAttribute("role") === "dialog" && el.getAttribute("aria-modal") === "true",
        )[0] ?? null
      );
    }
    return null;
  }
}

class TestWindow {
  document: TestDocument;
  devicePixelRatio = 1;
  HTMLElement = TestElement;
  Element = TestElement;
  Node = TestNode;
  HTMLIFrameElement = class {};
  private listeners = new Map<string, ListenerEntry[]>();
  constructor(doc: TestDocument) {
    this.document = doc;
    doc.defaultView = this;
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
    this.listeners.set(
      type,
      list.filter((e) => !(e.fn === fn && e.capture === capture)),
    );
  }
  dispatchKeyDownCapture(ev: Record<string, unknown>) {
    for (const e of [...(this.listeners.get("keydown") ?? [])]) {
      if (e.capture) e.fn(ev);
    }
  }
  dispatchEvent(ev: Record<string, unknown>) {
    const type = String(ev.type ?? "");
    for (const e of [...(this.listeners.get(type) ?? [])]) {
      e.fn(ev);
    }
  }
}

function makeMemoryStorage(): Storage & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(idx: number) {
      return Array.from(store.keys())[idx] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, val: string) {
      store.set(key, String(val));
    },
  };
}

interface Harness {
  doc: TestDocument;
  win: TestWindow;
  container: TestElement;
  root: Root;
  render: (props?: Scene3DStudioPanelProps) => Promise<void>;
  unmount: () => Promise<void>;
}

async function mountPanel(
  initialProps: Scene3DStudioPanelProps = {},
  options: { strict?: boolean } = {},
): Promise<Harness> {
  const doc = new TestDocument();
  const win = new TestWindow(doc);
  const g = globalThis as Record<string, unknown>;
  g.document = doc;
  g.window = win;
  g.HTMLElement = TestElement;
  g.Element = TestElement;
  g.Node = TestNode;
  g.HTMLIFrameElement = class {};
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as HTMLElement);

  const render = async (props: Scene3DStudioPanelProps = initialProps) => {
    const el = createElement(Scene3DStudioPanel, props);
    await act(async () => {
      root.render(options.strict ? createElement(StrictMode, null, el) : el);
    });
  };
  await render(initialProps);

  return {
    doc,
    win,
    container,
    root,
    render,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
    },
  };
}

function fireChange(el: TestElement, value: string) {
  el.value = value;
  const props = getReactProps(el);
  if (typeof props.onChange === "function") {
    props.onChange({ target: el, currentTarget: el });
  }
}

function fireKeyDown(
  el: TestElement,
  key: string,
  extra: Partial<{
    code: string;
    isComposing: boolean;
    keyCode: number;
    repeat: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
  }> = {},
) {
  let prevented = false;
  let stopped = false;
  const ev = {
    type: "keydown",
    key,
    code: extra.code ?? key,
    isComposing: extra.isComposing ?? false,
    keyCode: extra.keyCode ?? 0,
    repeat: extra.repeat ?? false,
    ctrlKey: extra.ctrlKey ?? false,
    metaKey: false,
    shiftKey: extra.shiftKey ?? false,
    altKey: extra.altKey ?? false,
    nativeEvent: {
      isComposing: extra.isComposing ?? false,
      keyCode: extra.keyCode ?? 0,
    },
    target: el,
    currentTarget: el,
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {
      stopped = true;
    },
  };

  // Run panel capture handler if present on ancestor
  let cur: TestNode | null = el;
  const path: TestElement[] = [];
  while (cur instanceof TestElement) {
    path.push(cur);
    cur = cur.parentNode;
  }
  for (let i = path.length - 1; i >= 0; i -= 1) {
    const capProps = getReactProps(path[i]);
    if (typeof capProps.onKeyDownCapture === "function") {
      capProps.onKeyDownCapture({ ...ev, currentTarget: path[i] });
      if (stopped) return { prevented, stopped };
    }
  }
  const props = getReactProps(el);
  if (typeof props.onKeyDown === "function") {
    props.onKeyDown(ev);
  }
  return { prevented, stopped };
}

function makeShortcutEvent(
  overrides: Partial<Scene3DShortcutKeyboardEventLike> & { key: string },
): Scene3DShortcutKeyboardEventLike & { readonly prevented: boolean } {
  let prevented = false;
  return {
    key: overrides.key,
    code: overrides.code ?? (overrides.key === " " ? "Space" : overrides.key),
    metaKey: overrides.metaKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
    altKey: overrides.altKey ?? false,
    repeat: overrides.repeat ?? false,
    isComposing: overrides.isComposing ?? false,
    keyCode: overrides.keyCode ?? 0,
    defaultPrevented: overrides.defaultPrevented ?? false,
    target: overrides.target ?? null,
    preventDefault: () => {
      prevented = true;
    },
    get prevented() {
      return prevented;
    },
  };
}

function makeValidPack(cameras: unknown[] = [], rigs: unknown[] = []) {
  return JSON.stringify({
    format: SCENE3D_RIG_PACK_FORMAT,
    version: SCENE3D_RIG_PACK_VERSION,
    cameraBookmarks: cameras,
    customLightingRigs: rigs,
  });
}

describe("Issue #1208: 3D 空間スタジオパネル UX・入力安全性・操作競合 QA シナリオ", () => {
  const prevGlobals = new Map<string, unknown>();
  const globalKeys = [
    "document",
    "window",
    "HTMLElement",
    "Element",
    "Node",
    "HTMLIFrameElement",
    "IS_REACT_ACT_ENVIRONMENT",
  ];

  beforeEach(() => {
    for (const k of globalKeys) {
      prevGlobals.set(k, (globalThis as Record<string, unknown>)[k]);
    }
    scene3dActions.reset();
  });

  afterEach(() => {
    for (const k of globalKeys) {
      const val = prevGlobals.get(k);
      if (val === undefined) {
        delete (globalThis as Record<string, unknown>)[k];
      } else {
        (globalThis as Record<string, unknown>)[k] = val;
      }
    }
    scene3dActions.reset();
    vi.restoreAllMocks();
  });

  it("S1: テーマ連動不透明トークン・10px以上・省略撤廃・ツールバー1行横スクロール・ポップオーバー分離・disabled:opacity-100", () => {
    const src = readFileSync(PANEL_SRC_PATH, "utf8");
    // 直書き色・半透明修飾・sub-10px・端数 px・maxLength 禁止
    expect(src).not.toContain("#ff5c7c");
    expect(src).not.toContain("#0e1015");
    expect(src).not.toContain("border-white/25");
    expect(src).not.toMatch(/bg-\[var\(--[^\]]+\)\]\/(?:50|55|60|70|80|90|95)\b/);
    expect(src).not.toMatch(/text-\[(?:[0-9]|9\.5|10\.5|11\.5)px\]/);
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(src).not.toContain("maxLength");
    // truncate がゼロであること
    expect(src).not.toMatch(/\btruncate\b/);

    const html = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, {
        initialExportDrawerOpen: true,
        initialInspectorTab: "inspect",
        rigStorage: null,
      }),
    );
    const headerMatch = html.match(/<header[^>]*data-testid="scene3d-top-toolbar"[^>]*>/);
    expect(headerMatch).not.toBeNull();
    expect(headerMatch?.[0]).toContain("flex-nowrap");
    expect(headerMatch?.[0]).not.toContain("flex-wrap");
    expect(headerMatch?.[0]).toContain("overflow-x-auto");
    // ポップオーバーは header 外（</header> の後）に描画されクリップされない
    const headerEnd = html.indexOf("</header>");
    const drawerStart = html.indexOf('data-testid="scene3d-export-drawer"');
    expect(drawerStart).toBeGreaterThan(headerEnd);
    expect(html).not.toContain("Rust");
    expect(html).not.toContain("FFmpeg");
    expect(html).not.toContain("s3dc_");
    expect(html).not.toContain("s3dl_");
  });

  it("S2: IME変換中保護・非変換時編集キー伝播遮断・タブ/ボタン/ショートカット長押し(e.repeat)抑止", async () => {
    const storage = makeMemoryStorage();
    const h = await mountPanel({ initialInspectorTab: "camera", rigStorage: storage });
    try {
      const nameInput = h.container.requireByTestId("scene3d-cam-bookmark-name");
      await act(async () => {
        fireChange(nameInput, "テスト構図");
      });

      // 1. IME 変換中（isComposing / keyCode 229）の Enter では保存されない
      let imeEnter1 = { prevented: false, stopped: false };
      let imeEnter2 = { prevented: false, stopped: false };
      await act(async () => {
        imeEnter1 = fireKeyDown(nameInput, "Enter", { isComposing: true });
        imeEnter2 = fireKeyDown(nameInput, "Enter", { keyCode: 229 });
      });
      expect(imeEnter1.stopped).toBe(true);
      expect(imeEnter2.stopped).toBe(true);
      expect(h.container.requireByTestId("scene3d-camera-bookmarks-count").textContent).toBe("0");

      // IME 変換中の Escape では blur せずフォーカス維持
      await act(async () => {
        nameInput.focus();
      });
      let imeEsc = { prevented: false, stopped: false };
      await act(async () => {
        imeEsc = fireKeyDown(nameInput, "Escape", { isComposing: true });
      });
      expect(imeEsc.stopped).toBe(true);
      expect(h.doc.activeElement).toBe(nameInput);

      // 非変換時の Delete / Backspace は伝播遮断される
      expect(fireKeyDown(nameInput, "Delete").stopped).toBe(true);
      expect(fireKeyDown(nameInput, "Backspace").stopped).toBe(true);

      // repeat=true の Enter では保存されない
      let repeatEnter = { prevented: false, stopped: false };
      await act(async () => {
        repeatEnter = fireKeyDown(nameInput, "Enter", { repeat: true });
      });
      expect(repeatEnter.stopped).toBe(true);
      expect(repeatEnter.prevented).toBe(true);
      expect(h.container.requireByTestId("scene3d-camera-bookmarks-count").textContent).toBe("0");

      // 通常 Enter で 1 件保存成功
      await act(async () => {
        fireKeyDown(nameInput, "Enter");
      });
      expect(h.container.requireByTestId("scene3d-camera-bookmarks-count").textContent).toBe("1");

      // タブ roving focus: ArrowRight で照明タブへ移動するが repeat=true は抑止
      const camTab = h.container.requireByTestId("scene3d-inspector-tab-camera");
      await act(async () => {
        fireKeyDown(camTab, "ArrowRight", { repeat: true });
      });
      expect(
        h.container.requireByTestId("scene3d-inspector-body").getAttribute("data-active-tab"),
      ).toBe("camera");
      await act(async () => {
        fireKeyDown(camTab, "ArrowRight");
      });
      expect(
        h.container.requireByTestId("scene3d-inspector-body").getAttribute("data-active-tab"),
      ).toBe("lighting");

      // ボタンの repeat=true Enter/Space は capture で抑止
      const saveLightBtn = h.container.requireByTestId("scene3d-light-rig-save");
      let repeatBtnEnter = { prevented: false, stopped: false };
      let repeatBtnSpace = { prevented: false, stopped: false };
      await act(async () => {
        repeatBtnEnter = fireKeyDown(saveLightBtn, "Enter", { repeat: true });
        repeatBtnSpace = fireKeyDown(saveLightBtn, " ", { repeat: true });
      });
      expect(repeatBtnEnter.prevented).toBe(true);
      expect(repeatBtnSpace.prevented).toBe(true);

      // handleScene3DStudioKeyDown の repeat 抑止
      await act(async () => {
        scene3dActions.addPrimitive("cube", "RepeatGuardCube");
      });
      expect(handleScene3DStudioKeyDown(makeShortcutEvent({ key: "Delete", repeat: true }))).toBe(
        false,
      );
      expect(
        handleScene3DStudioKeyDown(makeShortcutEvent({ key: "d", ctrlKey: true, repeat: true })),
      ).toBe(false);
      expect(
        handleScene3DStudioKeyDown(makeShortcutEvent({ key: "z", ctrlKey: true, repeat: true })),
      ).toBe(false);
      expect(
        handleScene3DStudioKeyDown(makeShortcutEvent({ key: "y", ctrlKey: true, repeat: true })),
      ).toBe(false);
      expect(handleScene3DStudioKeyDown(makeShortcutEvent({ key: "r", repeat: true }))).toBe(false);
    } finally {
      await h.unmount();
    }
  });

  it("S3: invokeTopModalEscapeHandler の厳密優先順（入力欄復帰 → 可視ドロワー LIFO 1枚閉鎖 → 閉時/フィードバック時非消費）", async () => {
    const h = await mountPanel({ initialInspectorTab: "lighting", rigStorage: null });
    try {
      // 1. 両ドロワー閉鎖 & フィードバックのみ → Escape 非消費
      const saveLightBtn = h.container.requireByTestId("scene3d-light-rig-save");
      await act(async () => {
        saveLightBtn.click();
      });
      expect(h.container.requireByTestId("scene3d-rig-feedback").getAttribute("role")).toBe(
        "alert",
      );
      expect(hasActiveModalEscapeHandler()).toBe(false);
      expect(invokeTopModalEscapeHandler()).toBe(false);

      // 2. export → spec の順で開く → LIFO で spec → export の順で 1 枚ずつ閉じる
      await act(async () => {
        h.container.requireByTestId("scene3d-export-drawer-toggle").click();
      });
      await act(async () => {
        h.container.requireByTestId("scene3d-spec-share-toggle").click();
      });
      expect(h.container.findByTestId("scene3d-export-drawer")).not.toBeNull();
      expect(h.container.findByTestId("scene3d-spec-share-body")).not.toBeNull();

      // 3. 両ドロワー展開中に入力欄へ不正入力してフォーカス → 1回目 Escape は入力欄をフォーカス開始値へ復帰＆エラー解除（ドロワーは両方維持）
      const lightName = h.container.requireByTestId("scene3d-light-rig-name");
      await act(async () => {
        fireChange(lightName, "初期照明名");
      });
      await act(async () => {
        lightName.focus();
      });
      await act(async () => {
        fireChange(lightName, "bad\u0007name");
      });
      await act(async () => {
        h.container.requireByTestId("scene3d-light-rig-save").click();
      });
      expect(lightName.getAttribute("aria-invalid")).toBe("true");
      expect(hasActiveModalEscapeHandler()).toBe(true);
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(lightName.getAttribute("aria-invalid")).toBeNull();
      expect(lightName.value).toBe("初期照明名");
      expect(h.container.findByTestId("scene3d-spec-share-body")).not.toBeNull();
      expect(h.container.findByTestId("scene3d-export-drawer")).not.toBeNull();

      // 3b. 検索欄フォーカス中の Escape も背後のドロワーを閉じず検索値のみ復帰
      const lightSearch = h.container.requireByTestId("scene3d-light-rig-search");
      await act(async () => {
        lightSearch.focus();
      });
      await act(async () => {
        fireChange(lightSearch, "検索途中");
      });
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(lightSearch.value).toBe("");
      expect(h.container.findByTestId("scene3d-spec-share-body")).not.toBeNull();
      expect(h.container.findByTestId("scene3d-export-drawer")).not.toBeNull();

      // 3c. ドラッグ実行中の Escape は最優先でドラッグ取消のみ行う（ドロワーも閉じない）
      const canvas = h.container.queryAll((el) => el.tagName === "CANVAS")[0];
      expect(canvas).toBeDefined();
      const canvasProps = getReactProps(canvas);
      const startYaw = getScene3DState().camera.yawDeg;
      await act(async () => {
        (canvasProps.onPointerDown as (e: unknown) => void)({
          button: 0,
          shiftKey: false,
          pointerId: 7,
          clientX: 100,
          clientY: 100,
          currentTarget: canvas,
        });
      });
      await act(async () => {
        (canvasProps.onPointerMove as (e: unknown) => void)({
          pointerId: 7,
          clientX: 180,
          clientY: 100,
          currentTarget: canvas,
        });
      });
      expect(getScene3DState().camera.yawDeg).not.toBe(startYaw);
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(getScene3DState().camera.yawDeg).toBeCloseTo(startYaw, 2);
      expect(h.container.findByTestId("scene3d-spec-share-body")).not.toBeNull();
      expect(h.container.findByTestId("scene3d-export-drawer")).not.toBeNull();

      // 4. 2回目 Escape で最前面の spec ドロワーのみ閉じる
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(h.container.findByTestId("scene3d-spec-share-body")).toBeNull();
      expect(h.container.findByTestId("scene3d-export-drawer")).not.toBeNull();

      // 5. 3回目 Escape で残る export ドロワーを閉じる
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(h.container.findByTestId("scene3d-export-drawer")).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);
    } finally {
      await h.unmount();
    }
  });

  it("S4: 生文字列下書き保持・全角正規化・異常値検証/復帰・コミット後クリア(Undo追従)・UTF-16上限・IPCパス制御文字", async () => {
    const h = await mountPanel({ initialInspectorTab: "object", rigStorage: null });
    try {
      const posX = h.container.requireByTestId("scene3d-pos-x");
      const beforeX =
        getScene3DState().objects.find((o) => o.id === getScene3DState().selectedObjectId)
          ?.transform.position.x ?? 0;

      // 途中入力 "1." / "-" / "-0" / "-0." / "0.0" を破壊せず生文字列保持
      for (const partial of ["1.", "-", "-0", "-0.", "0.0"]) {
        await act(async () => {
          posX.focus();
          fireChange(posX, partial);
        });
        expect(posX.value).toBe(partial);
        expect(posX.getAttribute("aria-invalid")).toBeNull();
      }

      // 全角正規化 "１．２５" → 1.25 としてコミット（Undo は直前 beforeX へ 1 ステップで戻る）
      await act(async () => {
        fireChange(posX, "１．２５");
      });
      const updatedX = getScene3DState().objects.find(
        (o) => o.id === getScene3DState().selectedObjectId,
      )?.transform.position.x;
      expect(updatedX).toBeCloseTo(1.25, 2);

      // フォーカス中でも Undo / 外部ストア更新が古い下書きに覆い隠されない
      await act(async () => {
        scene3dActions.undo();
      });
      expect(Number.parseFloat(h.container.requireByTestId("scene3d-pos-x").value)).toBeCloseTo(
        beforeX,
        2,
      );

      // CompactRangeField（小数 precision=2）でも "1" → "0." → "0.45" が途中で "1.00" へ破壊されない
      const sideShade = h.container.requireByTestId("scene3d-text-side-shade-slider-input");
      await act(async () => {
        sideShade.focus();
        fireChange(sideShade, "1");
      });
      expect(sideShade.value).toBe("1");
      await act(async () => {
        fireChange(sideShade, "0.");
      });
      expect(sideShade.value).toBe("0.");
      await act(async () => {
        fireChange(sideShade, "0.45");
      });
      expect(sideShade.value).toBe("0.45");
      await act(async () => {
        sideShade.blur();
      });
      expect(h.container.requireByTestId("scene3d-text-side-shade-slider-input").value).toBe(
        "0.45",
      );

      // 3D 立体文字テキストの空白のみ入力を拒否（aria-invalid + role="alert"）
      const textObj = getScene3DState().objects.find((o) => o.kind === "text3d");
      expect(textObj).toBeDefined();
      if (textObj) {
        await act(async () => {
          scene3dActions.selectObject(textObj.id);
        });
        const textLabel = h.container.queryAll(
          (el) => el.tagName === "LABEL" && el.textContent === "表示テキスト",
        )[0];
        const textId = textLabel?.getAttribute("for");
        expect(textId).toBeTruthy();
        const text3dInput = textId ? h.doc.getElementById(textId) : null;
        expect(text3dInput).not.toBeNull();
        if (!text3dInput) throw new Error("missing text3d input");
        await act(async () => {
          text3dInput.focus();
          fireChange(text3dInput, "   ");
        });
        expect(text3dInput.getAttribute("aria-invalid")).toBe("true");
        await act(async () => {
          fireKeyDown(text3dInput, "Escape");
        });
        expect(text3dInput.getAttribute("aria-invalid")).toBeNull();
      }

      // 範囲外 / NaN / Infinity / 制御文字は個別 aria-invalid + role="alert" + 下書き保持 + Escape 復帰
      for (const badVal of ["999", "NaN", "Infinity", "1\u0007"]) {
        await act(async () => {
          posX.focus();
          fireChange(posX, badVal);
        });
        expect(posX.getAttribute("aria-invalid")).toBe("true");
        expect(posX.value).toBe(badVal);
        expect(
          h.container.queryAll((el) => el.getAttribute("role") === "alert").length,
        ).toBeGreaterThan(0);
        await act(async () => {
          fireKeyDown(posX, "Escape");
        });
        expect(posX.getAttribute("aria-invalid")).toBeNull();
      }

      // 整数必須フィールド（押し出し厚み）で小数拒否
      const extrudeInput = h.container.requireByTestId("scene3d-text-extrude-depth-slider-input");
      await act(async () => {
        extrudeInput.focus();
        fireChange(extrudeInput, "2.5");
      });
      expect(extrudeInput.getAttribute("aria-invalid")).toBe("true");
      await act(async () => {
        fireKeyDown(extrudeInput, "Escape");
      });
      expect(extrudeInput.getAttribute("aria-invalid")).toBeNull();

      // オブジェクト名: 81文字は拒否・下書き保持・aria-invalid
      const objName = h.container.requireByAriaLabel("オブジェクト名");
      await act(async () => {
        objName.focus();
        fireChange(objName, "あ".repeat(81));
      });
      expect(objName.getAttribute("aria-invalid")).toBe("true");
      expect(objName.value).toHaveLength(81);

      // IPC パス 3 欄（モデル / PNG / 動画）制御文字拒否
      await act(async () => {
        h.container.requireByTestId("scene3d-export-drawer-toggle").click();
      });
      const meshPathInput = h.container.requireByTestId("scene3d-ipc-mesh-path");
      await act(async () => {
        fireChange(meshPathInput, "bad\u0007model.obj");
      });
      await act(async () => {
        h.container.requireByTestId("scene3d-ipc-inspect-btn").click();
      });
      expect(meshPathInput.getAttribute("aria-invalid")).toBe("true");
      expect(h.container.requireByTestId("scene3d-ipc-error").getAttribute("role")).toBe("alert");

      const pngPathInput = h.container.requireByTestId("scene3d-ipc-png-path");
      await act(async () => {
        fireChange(pngPathInput, "bad\u0007out.png");
      });
      await act(async () => {
        h.container.requireByTestId("scene3d-ipc-png-btn").click();
      });
      expect(pngPathInput.getAttribute("aria-invalid")).toBe("true");

      const videoPathInput = h.container.requireByTestId("scene3d-ipc-video-path");
      await act(async () => {
        fireChange(videoPathInput, "bad\u0007out.mp4");
      });
      await act(async () => {
        h.container.requireByTestId("scene3d-ipc-mp4-btn").click();
      });
      expect(videoPathInput.getAttribute("aria-invalid")).toBe("true");
    } finally {
      await h.unmount();
    }
  });

  it("S5: JSON厳密検証(1MiB/深さ16/ノード10000/汚染キー/キー制御文字/値制御文字互換/非有限/0件/重複)・永続化3キーロールバック・クリップボード/URL例外", async () => {
    const storage = makeMemoryStorage();
    const s = getScene3DState();
    const seed = saveCameraBookmark(loadScene3DRigPresetState(storage), {
      name: "既存構図",
      camera: s.camera,
      dof: s.dof,
    });
    if (!seed.ok) throw new Error("seed failed");
    saveScene3DRigPresetState(seed.state, storage);

    const h = await mountPanel({
      initialInspectorTab: "lighting",
      defaultSpecShareOpen: true,
      rigStorage: storage,
    });
    try {
      const textarea = h.container.requireByTestId("scene3d-spec-share-textarea");
      const importBtn = h.container.requireByTestId("scene3d-rig-import-json");

      const tryImport = async (raw: string) => {
        await act(async () => {
          fireChange(textarea, raw);
        });
        await act(async () => {
          importBtn.click();
        });
      };

      // 1. UTF-8 1 MiB 境界（1,048,576 byte 許容 / 1,048,577 byte 拒否、マルチバイト含む）
      const validBase = JSON.stringify({
        cameraBookmarks: [{ name: "SizeOk", memo: "", camera: s.camera }],
      });
      const exactPadLen = 1_048_576 - new TextEncoder().encode(validBase).byteLength;
      const exact1MiB = validBase.replace('"memo":""', `"memo":"${"x".repeat(exactPadLen)}"`);
      expect(new TextEncoder().encode(exact1MiB).byteLength).toBe(1_048_576);
      await tryImport(exact1MiB);
      expect(textarea.getAttribute("aria-invalid")).toBeNull();

      const over1MiB = validBase.replace('"memo":""', `"memo":"${"あ".repeat(350_000)}"`);
      expect(new TextEncoder().encode(over1MiB).byteLength).toBeGreaterThan(1_048_576);
      await tryImport(over1MiB);
      expect(textarea.getAttribute("aria-invalid")).toBe("true");
      expect(textarea.value).toBe(over1MiB);
      expect(h.container.requireByTestId("scene3d-rig-feedback").textContent).toContain("1 MiB");

      // 2. 深さ 16 許容 vs 深さ 17 拒否（ルート depth=1 起点・有効 cameraBookmarks あり）
      const nest = (levels: number) => {
        let cur: unknown = 1;
        for (let i = 0; i < levels; i += 1) cur = { a: cur };
        return cur;
      };
      const deep16 = JSON.stringify({
        cameraBookmarks: [{ name: "Deep16", camera: s.camera }],
        meta: nest(15), // root(1) + 15 = 16
      });
      await tryImport(deep16);
      expect(textarea.getAttribute("aria-invalid")).toBeNull();

      const deep17 = JSON.stringify({
        cameraBookmarks: [{ name: "Deep17", camera: s.camera }],
        meta: nest(16), // root(1) + 16 = 17
      });
      await tryImport(deep17);
      expect(textarea.getAttribute("aria-invalid")).toBe("true");
      expect(h.container.requireByTestId("scene3d-rig-feedback").textContent).toContain(
        "入れ子深さ",
      );

      // 2b. ノード数 10,000 超拒否（有効 cameraBookmarks あり）
      const overNodes = JSON.stringify({
        cameraBookmarks: [{ name: "NodeOver", camera: s.camera }],
        pad: Array.from({ length: 10_000 }, () => 1),
      });
      await tryImport(overNodes);
      expect(textarea.getAttribute("aria-invalid")).toBe("true");
      expect(h.container.requireByTestId("scene3d-rig-feedback").textContent).toContain("要素数");

      // 3. プロトタイプ汚染キー拒否（有効 cameraBookmarks あり・エラー文言検証）
      await tryImport(
        `{"cameraBookmarks":[{"name":"ProtoTest","camera":${JSON.stringify(s.camera)}}],"__proto__":{"polluted":true}}`,
      );
      expect(textarea.getAttribute("aria-invalid")).toBe("true");
      expect(h.container.requireByTestId("scene3d-rig-feedback").textContent).toContain(
        "__proto__",
      );

      // 4. キー内制御文字拒否（有効 cameraBookmarks あり・エラー文言検証）
      await tryImport(
        `{"cameraBookmarks":[{"name":"CtrlKeyTest","camera":${JSON.stringify(s.camera)}}],"bad\\u0007key":1}`,
      );
      expect(textarea.getAttribute("aria-invalid")).toBe("true");
      expect(h.container.requireByTestId("scene3d-rig-feedback").textContent).toContain("制御文字");

      // 5. 非有限数値 1e309 拒否（エラー文言検証）
      await tryImport(
        JSON.stringify({
          cameraBookmarks: [{ name: "InfCam", camera: { ...s.camera, distance: 1 } }],
        }).replace('"distance":1', '"distance":1e309'),
      );
      expect(textarea.getAttribute("aria-invalid")).toBe("true");
      expect(h.container.requireByTestId("scene3d-rig-feedback").textContent).toContain(
        "非有限数値",
      );

      // 6. 0件拒否 & 全件除外拒否 & 入力配列内重複名拒否
      await tryImport(makeValidPack([], []));
      expect(textarea.getAttribute("aria-invalid")).toBe("true");
      await tryImport(makeValidPack([{ name: "  ", camera: s.camera }], []));
      expect(textarea.getAttribute("aria-invalid")).toBe("true");
      await tryImport(
        makeValidPack(
          [
            { name: "重複案", camera: s.camera },
            { name: "重複案", camera: s.camera },
          ],
          [],
        ),
      );
      expect(textarea.getAttribute("aria-invalid")).toBe("true");

      // 7. 値内制御文字はサニタイズ互換で受理
      await tryImport(
        makeValidPack([{ name: "互換案", memo: "ok\u0007memo", camera: s.camera }], []),
      );
      expect(textarea.getAttribute("aria-invalid")).toBeNull();
      expect(h.container.requireByTestId("scene3d-rig-feedback").getAttribute("role")).toBe(
        "status",
      );

      // 8. ファイル読込競合（遅い正常A → サイズ超過B の順で選択すると A の結果が B のエラーと既存下書きを上書きしない）
      await act(async () => {
        fireChange(textarea, "既存の下書きテキスト");
      });
      const fileInput = h.container.requireByAriaLabel("リグパック JSON ファイルを選択");
      let resolveSlowA: ((v: string) => void) | null = null;
      fileInput.files = [
        {
          name: "slow-a.json",
          size: 120,
          text: () =>
            new Promise<string>((res) => {
              resolveSlowA = res;
            }),
        },
      ];
      await act(async () => {
        fireChange(fileInput, "a");
      });
      fileInput.files = [
        {
          name: "too-big.json",
          size: 1_048_577,
          text: async () => "{}",
        },
      ];
      await act(async () => {
        fireChange(fileInput, "b");
      });
      expect(textarea.value).toBe("既存の下書きテキスト");
      expect(textarea.getAttribute("aria-invalid")).toBe("true");
      await act(async () => {
        resolveSlowA?.(makeValidPack([{ name: "StaleSlowA", camera: s.camera }], []));
        await Promise.resolve();
      });
      expect(textarea.value).toBe("既存の下書きテキスト");
      expect(textarea.getAttribute("aria-invalid")).toBe("true");

      // 9. 永続化失敗時の 3 キー + React 状態ロールバック
      const beforeCameras = storage.getItem(SCENE3D_CAMERA_BOOKMARKS_STORAGE_KEY);
      const beforeRigs = storage.getItem(SCENE3D_CUSTOM_LIGHTING_RIGS_STORAGE_KEY);
      const beforeFavs = storage.getItem(SCENE3D_RIG_FAVORITE_IDS_STORAGE_KEY);
      const origSetItem = storage.setItem.bind(storage);
      let failNext = true;
      storage.setItem = (k: string, v: string) => {
        if (failNext && k === SCENE3D_RIG_FAVORITE_IDS_STORAGE_KEY) {
          failNext = false;
          throw new Error("QuotaExceededError");
        }
        origSetItem(k, v);
      };
      const lightName = h.container.requireByTestId("scene3d-light-rig-name");
      await act(async () => {
        fireChange(lightName, "保存失敗リグ");
      });
      await act(async () => {
        h.container.requireByTestId("scene3d-light-rig-save").click();
      });
      expect(h.container.requireByTestId("scene3d-rig-feedback").getAttribute("role")).toBe(
        "alert",
      );
      expect(h.container.requireByTestId("scene3d-custom-lighting-count").textContent).toBe("0");
      expect(storage.getItem(SCENE3D_CAMERA_BOOKMARKS_STORAGE_KEY)).toBe(beforeCameras);
      expect(storage.getItem(SCENE3D_CUSTOM_LIGHTING_RIGS_STORAGE_KEY)).toBe(beforeRigs);
      expect(storage.getItem(SCENE3D_RIG_FAVORITE_IDS_STORAGE_KEY)).toBe(beforeFavs);
      storage.setItem = origSetItem;

      // 10. クリップボード非対応 & ダウンロード URL 例外時の role="alert" と即時解放
      const origClipboardDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
      Object.defineProperty(globalThis.navigator, "clipboard", {
        value: undefined,
        configurable: true,
        writable: true,
      });
      await act(async () => {
        h.container.requireByTestId("scene3d-spec-export-md").click();
      });
      expect(h.container.requireByTestId("scene3d-rig-feedback").getAttribute("role")).toBe(
        "alert",
      );
      if (origClipboardDesc) {
        Object.defineProperty(globalThis.navigator, "clipboard", origClipboardDesc);
      } else {
        Object.defineProperty(globalThis.navigator, "clipboard", {
          value: undefined,
          configurable: true,
          writable: true,
        });
      }

      const origCreateUrl = URL.createObjectURL;
      const origRevokeUrl = URL.revokeObjectURL;
      const revoked: string[] = [];
      URL.createObjectURL = () => "blob:test-3d-url";
      URL.revokeObjectURL = (u: string) => {
        revoked.push(u);
      };
      const origCreateEl = h.doc.createElement.bind(h.doc);
      h.doc.createElement = (tag: string) => {
        const el = origCreateEl(tag);
        if (tag === "a") {
          el.click = () => {
            throw new Error("download blocked");
          };
        }
        return el;
      };
      await act(async () => {
        h.container.requireByTestId("scene3d-spec-download-current").click();
      });
      expect(revoked).toContain("blob:test-3d-url");
      expect(h.container.requireByTestId("scene3d-rig-feedback").getAttribute("role")).toBe(
        "alert",
      );
      URL.createObjectURL = origCreateUrl;
      URL.revokeObjectURL = origRevokeUrl;
      h.doc.createElement = origCreateEl;

      // 11. リグ保存後、同一ティック連打はロックで重複登録されない & 孤立お気に入り ID は誤ロールバックしない
      const lightName2 = h.container.requireByTestId("scene3d-light-rig-name");
      await act(async () => {
        fireChange(lightName2, "連打保護リグ");
      });
      await act(async () => {
        const btn = h.container.requireByTestId("scene3d-light-rig-save");
        btn.click();
        btn.click();
      });
      expect(h.container.requireByTestId("scene3d-custom-lighting-count").textContent).toBe("1");
      expect(h.container.requireByTestId("scene3d-rig-feedback").getAttribute("role")).toBe(
        "status",
      );

      // 12. 孤立 ID を含めた状態で削除操作しても誤ロールバックせず成功する
      storage.setItem(SCENE3D_RIG_FAVORITE_IDS_STORAGE_KEY, JSON.stringify(["s3dc_orphan"]));
      const delBtn = h.container.requireByTestId("scene3d-custom-lighting-delete");
      await act(async () => {
        delBtn.click();
      });
      expect(h.container.requireByTestId("scene3d-custom-lighting-count").textContent).toBe("0");

      // 13. タブ切替 & 対象切替の双方で rigFeedback がクリアされ、同一対象の外部更新では編集中下書きを保護
      await act(async () => {
        h.container.requireByTestId("scene3d-light-rig-save").click();
      });
      expect(h.container.findByTestId("scene3d-rig-feedback")).not.toBeNull();
      await act(async () => {
        h.container.requireByTestId("scene3d-inspector-tab-camera").click();
      });
      expect(h.container.findByTestId("scene3d-rig-feedback")).toBeNull();

      await act(async () => {
        h.container.requireByTestId("scene3d-cam-bookmark-save").click();
      });
      expect(h.container.findByTestId("scene3d-rig-feedback")).not.toBeNull();
      const firstObjId = getScene3DState().objects[0].id;
      await act(async () => {
        scene3dActions.selectObject(firstObjId);
      });
      expect(h.container.findByTestId("scene3d-rig-feedback")).toBeNull();

      const bmName = h.container.requireByTestId("scene3d-cam-bookmark-name");
      await act(async () => {
        fireChange(bmName, "編集中構図ドラフト");
      });
      await act(async () => {
        scene3dActions.updateCamera({ fovDeg: 55 });
      });
      expect(bmName.value).toBe("編集中構図ドラフト");
    } finally {
      await h.unmount();
    }
  });

  it("S6 & S7: 操作ロック(Undo二重防止)・StrictMode耐性・コールバック例外可視化・useId一意化・対象/タブ切替初期化", async () => {
    // 1. StrictMode 下で Undo 連打しても 1 段階のみ戻る
    scene3dActions.addPrimitive("cube", "Box1");
    scene3dActions.addPrimitive("sphere", "Sphere2");
    const countBeforeUndo = getScene3DState().objects.length;
    const hStrict = await mountPanel(
      {
        rigStorage: null,
        onCaptureCompositeFrame: () => {
          throw new Error("photo send boom");
        },
      },
      { strict: true },
    );
    try {
      const undoBtn = hStrict.container.requireByTestId("scene3d-undo-btn");
      await act(async () => {
        undoBtn.click();
        undoBtn.click(); // 同一ティック連打はマイクロタスクロックで抑止
      });
      expect(getScene3DState().objects.length).toBe(countBeforeUndo - 1);

      // 親コールバック例外はクラッシュせず role="alert" 表示
      await act(async () => {
        hStrict.container.requireByTestId("scene3d-send-photo-btn").click();
      });
      expect(hStrict.container.requireByTestId("scene3d-ipc-error").getAttribute("role")).toBe(
        "alert",
      );

      // 対象切替で前対象の不正下書き・エラーが初期化される
      const objName = hStrict.container.requireByAriaLabel("オブジェクト名");
      await act(async () => {
        fireChange(objName, "a".repeat(81));
      });
      expect(objName.getAttribute("aria-invalid")).toBe("true");
      const firstId = getScene3DState().objects[0].id;
      await act(async () => {
        scene3dActions.selectObject(firstId);
      });
      expect(
        hStrict.container.requireByAriaLabel("オブジェクト名").getAttribute("aria-invalid"),
      ).toBeNull();
    } finally {
      await hStrict.unmount();
    }

    // 2. 2 インスタンス同時マウントで DOM id 衝突がゼロ
    const multiHtml = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(Scene3DStudioPanel, { initialInspectorTab: "camera", rigStorage: null }),
        createElement(Scene3DStudioPanel, { initialInspectorTab: "lighting", rigStorage: null }),
      ),
    );
    const ids = Array.from(multiHtml.matchAll(/\sid="([^"]+)"/g), (m) => m[1]);
    expect(ids.length).toBeGreaterThan(10);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
