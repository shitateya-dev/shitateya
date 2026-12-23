import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invokeTopModalEscapeHandler } from "../app/useStudioShortcuts";
import {
  AudioAutomationEnvelopePanel,
  type AudioAutomationEnvelopePanelProps,
} from "../features/audio/AudioAutomationEnvelopePanel";
import {
  AUDIO_AUTOMATION_EXPORT_SCHEMA,
  AUDIO_AUTOMATION_EXPORT_VERSION,
  AUDIO_AUTOMATION_PRESETS_STORAGE_KEY,
  buildAudioAutomationExportPayload,
  createAudioAutomationSnapshot,
} from "../features/audio/audioAutomationPresetsStore";
import {
  type ColorMatchWipeConfig,
  ColorMatchWipePanel,
  createDefaultColorMatchWipeConfig,
  getBuiltinReferenceShots,
  registerReferenceShotInConfig,
} from "../features/color/ColorMatchWipePanel";
import {
  COLOR_MATCH_PACK_SCHEMA,
  COLOR_MATCH_PRESET_STORAGE_KEY,
  clearColorMatchClipboard,
  extractCoreSettings,
  saveColorMatchPreset,
} from "../features/color/colorMatchPresetStore";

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
  rect = { left: 0, top: 0, width: 560, height: 156 };
  files: File[] | null = null;
  href = "";
  download = "";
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
  setPointerCapture(_pointerId: number) {}
  hasPointerCapture(_pointerId: number): boolean {
    return true;
  }
  releasePointerCapture(_pointerId: number) {}
  getContext(_kind: string) {
    return {
      createImageData: (w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
      putImageData: () => {},
      drawImage: () => {},
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
    };
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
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
  let silentDropSet = false;
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      if (throwOnSet) throw new Error("QuotaExceededError");
      if (silentDropSet) return;
      map.set(key, String(value));
    },
  };
  return {
    storage,
    map,
    setThrowOnSet(v: boolean) {
      throwOnSet = v;
    },
    setSilentDropSet(v: boolean) {
      silentDropSet = v;
    },
  };
}

interface DomHarness {
  doc: TestDocument;
  container: TestElement;
  mem: ReturnType<typeof createMemoryStorage>;
  winListeners: Map<string, ListenerEntry[]>;
  render: (node: React.ReactElement) => Promise<void>;
  dispatchWindowKey: (key: string, extra?: Record<string, unknown>) => Record<string, unknown>;
  unmount: () => Promise<void>;
  restore: () => void;
}

function createDomHarness(): DomHarness {
  const doc = new TestDocument();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const mem = createMemoryStorage();
  const winListeners = new Map<string, ListenerEntry[]>();
  class TestShadowRoot {}
  class TestIFrameElement extends TestElement {}

  const winObj = {
    document: doc,
    localStorage: mem.storage,
    Node: TestNode,
    Element: TestElement,
    HTMLElement: TestElement,
    HTMLIFrameElement: TestIFrameElement,
    SVGElement: TestElement,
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
      };
      for (const item of [...(winListeners.get(type) ?? [])]) item.fn(ev);
      return ev;
    },
  };
  (doc as unknown as { defaultView: unknown }).defaultView = winObj;

  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown })
    .IS_REACT_ACT_ENVIRONMENT;
  const prevHtmlEl = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const prevIframeEl = (globalThis as { HTMLIFrameElement?: unknown }).HTMLIFrameElement;
  const prevSvgEl = (globalThis as { SVGElement?: unknown }).SVGElement;
  const prevEl = (globalThis as { Element?: unknown }).Element;
  const prevNode = (globalThis as { Node?: unknown }).Node;
  const prevShadow = (globalThis as { ShadowRoot?: unknown }).ShadowRoot;

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: winObj,
  });
  Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: doc });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: mem.storage,
  });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    configurable: true,
    writable: true,
    value: true,
  });
  Object.defineProperty(globalThis, "HTMLElement", {
    configurable: true,
    writable: true,
    value: TestElement,
  });
  Object.defineProperty(globalThis, "HTMLIFrameElement", {
    configurable: true,
    writable: true,
    value: TestIFrameElement,
  });
  Object.defineProperty(globalThis, "SVGElement", {
    configurable: true,
    writable: true,
    value: TestElement,
  });
  Object.defineProperty(globalThis, "Element", {
    configurable: true,
    writable: true,
    value: TestElement,
  });
  Object.defineProperty(globalThis, "Node", {
    configurable: true,
    writable: true,
    value: TestNode,
  });
  Object.defineProperty(globalThis, "ShadowRoot", {
    configurable: true,
    writable: true,
    value: TestShadowRoot,
  });

  const root: Root = createRoot(container as unknown as HTMLElement);

  return {
    doc,
    container,
    mem,
    winListeners,
    async render(node: React.ReactElement) {
      await act(async () => {
        root.render(node);
      });
    },
    dispatchWindowKey(key: string, extra: Record<string, unknown> = {}) {
      return winObj.dispatchEvent({ type: "keydown", key, ...extra }) as Record<string, unknown>;
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
    },
    restore() {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: prevWindow,
      });
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        writable: true,
        value: prevDocument,
      });
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        writable: true,
        value: prevLocalStorage,
      });
      Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
        configurable: true,
        writable: true,
        value: prevActEnv,
      });
      Object.defineProperty(globalThis, "HTMLElement", {
        configurable: true,
        writable: true,
        value: prevHtmlEl,
      });
      Object.defineProperty(globalThis, "HTMLIFrameElement", {
        configurable: true,
        writable: true,
        value: prevIframeEl,
      });
      Object.defineProperty(globalThis, "SVGElement", {
        configurable: true,
        writable: true,
        value: prevSvgEl,
      });
      Object.defineProperty(globalThis, "Element", {
        configurable: true,
        writable: true,
        value: prevEl,
      });
      Object.defineProperty(globalThis, "Node", {
        configurable: true,
        writable: true,
        value: prevNode,
      });
      Object.defineProperty(globalThis, "ShadowRoot", {
        configurable: true,
        writable: true,
        value: prevShadow,
      });
    },
  };
}

function makeKeyEvent(target: TestElement, overrides: Record<string, unknown> = {}) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  return {
    target,
    currentTarget: target,
    key: "Enter",
    keyCode: 13,
    repeat: false,
    isComposing: false,
    nativeEvent: { isComposing: false, keyCode: 13 },
    preventDefault,
    stopPropagation,
    ...overrides,
  };
}

function setInputValue(el: TestElement, value: string) {
  el.value = value;
  const props = getReactProps(el);
  if (typeof props.onChange === "function") {
    props.onChange({ target: el, currentTarget: el });
  }
}

function clickEl(el: TestElement) {
  const props = getReactProps(el);
  if (typeof props.onClick === "function") {
    props.onClick({
      currentTarget: el,
      target: el,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
  }
}

function focusEl(el: TestElement) {
  el.focus();
  const props = getReactProps(el);
  if (typeof props.onFocus === "function") {
    props.onFocus({ target: el, currentTarget: el });
  }
}

function StrictColorHost({ shouldThrowRef }: { shouldThrowRef: { current: boolean } }) {
  const [cfg, setCfg] = useState(() => createDefaultColorMatchWipeConfig());
  return createElement(
    StrictMode,
    null,
    createElement(ColorMatchWipePanel, {
      config: cfg,
      onChange: (next) => {
        if (shouldThrowRef.current) {
          shouldThrowRef.current = false;
          throw new Error("親保存失敗");
        }
        setCfg(next);
      },
    }),
  );
}

function StrictAudioHost({ shouldThrowPanRef }: { shouldThrowPanRef: { current: boolean } }) {
  const [pts, setPts] = useState([
    { id: "p1", timeMs: 0, gainDb: 0 },
    { id: "p2", timeMs: 10_000, gainDb: -6 },
  ]);
  const [enabled, setEnabled] = useState(true);
  const props: AudioAutomationEnvelopePanelProps = {
    durationMs: 10_000,
    volumeEnabled: enabled,
    volumePoints: pts,
    onVolumeChange: (nextPts, nextEn) => {
      setPts(nextPts);
      setEnabled(nextEn);
    },
    onPanLaneChange: () => {
      if (shouldThrowPanRef.current) {
        shouldThrowPanRef.current = false;
        throw new Error("パン更新例外");
      }
    },
  };
  return createElement(StrictMode, null, createElement(AudioAutomationEnvelopePanel, props));
}

describe("Issue #1199: 色合わせ比較パネル＆音量オートメーション調整パネル 深掘り UI/UX 品質強化", () => {
  let harness: DomHarness | null = null;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    clearColorMatchClipboard();
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    if (harness) {
      await harness.unmount();
      harness.restore();
      harness = null;
    }
    vi.restoreAllMocks();
    clearColorMatchClipboard();
  });

  it("シナリオ 1: 既存契約（#801/#979/#286）・直色ゼロ・maxLength撤廃・disabled全網羅・狭幅折り返しを満たす", async () => {
    const cmSrc = readFileSync(
      resolve(process.cwd(), "src/features/color/ColorMatchWipePanel.tsx"),
      "utf-8",
    );
    const aaSrc = readFileSync(
      resolve(process.cwd(), "src/features/audio/AudioAutomationEnvelopePanel.tsx"),
      "utf-8",
    );

    // ColorMatchWipePanel: #801 準拠（disabled:opacity- 禁止、直色 rgba 禁止、maxLength 禁止、10px未満禁止）
    expect(cmSrc).not.toContain("disabled:opacity-");
    expect(cmSrc).not.toContain("rgba(");
    expect(cmSrc).not.toContain("maxLength");
    expect(cmSrc).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(cmSrc).toContain("var(--canvas-hud-fg)");
    expect(cmSrc).toContain("var(--canvas-hud-bg)");

    // AudioAutomationEnvelopePanel: #979/#649 準拠（disabled:opacity-100、text-mutedゼロ、maxLength 禁止、狭幅全幅）
    expect(aaSrc).not.toMatch(/disabled:opacity-[0-9]{1,2}\b/);
    expect(aaSrc).not.toContain("text-[var(--text-muted)]");
    expect(aaSrc).not.toContain("maxLength");
    expect(aaSrc).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(aaSrc).toContain("sm:w-[180px]");
    expect(aaSrc).toContain("sm:w-[132px]");

    // AudioAutomationEnvelopePanel disabled 時：レシピ・共有・タブ・選択・DL・検索クリアも全無効
    const h = createDomHarness();
    harness = h;
    await h.render(
      createElement(AudioAutomationEnvelopePanel, {
        durationMs: 30_000,
        volumeEnabled: true,
        volumePoints: [
          { id: "p1", timeMs: 0, gainDb: 0 },
          { id: "p2", timeMs: 30_000, gainDb: 0 },
        ],
        onVolumeChange: () => {},
        disabled: false,
      }),
    );
    await act(async () => {
      clickEl(h.container.findByTestId("automation-recipes-toggle-btn") as TestElement);
      clickEl(h.container.findByTestId("automation-share-toggle-btn") as TestElement);
    });
    await act(async () => {
      setInputValue(
        h.container.findByTestId("automation-recipe-search-input") as TestElement,
        "対談",
      );
    });
    // Now switch to disabled=true while drawers stay open
    await h.render(
      createElement(AudioAutomationEnvelopePanel, {
        durationMs: 30_000,
        volumeEnabled: true,
        volumePoints: [
          { id: "p1", timeMs: 0, gainDb: 0 },
          { id: "p2", timeMs: 30_000, gainDb: 0 },
        ],
        onVolumeChange: () => {},
        disabled: true,
      }),
    );
    for (const id of [
      "automation-recipes-toggle-btn",
      "automation-share-toggle-btn",
      "automation-recipe-search-input",
      "automation-recipe-search-clear-btn",
      "automation-recipe-name-input",
      "automation-recipe-note-input",
      "automation-recipe-save-btn",
      "automation-export-format-markdown",
      "automation-export-format-csv",
      "automation-export-format-json",
      "automation-import-policy-select",
      "automation-export-generate-btn",
      "automation-export-copy-btn",
      "automation-export-download-btn",
      "automation-import-json-btn",
      "automation-share-textarea",
    ]) {
      const el = h.container.findByTestId(id);
      expect(el, `missing ${id}`).not.toBeNull();
      expect(el?.disabled, `${id} should be disabled`).toBe(true);
    }

    // #286 max="30" 互換維持
    const aaHtml = renderToStaticMarkup(
      createElement(AudioAutomationEnvelopePanel, {
        durationMs: 30_000,
        volumeEnabled: true,
        volumePoints: [{ id: "p1", timeMs: 0, gainDb: 0 }],
        onVolumeChange: () => {},
      }),
    );
    expect(aaHtml).toMatch(/data-testid="automation-point-time-input"[^>]*max="30"/);
    expect(aaHtml).toContain('inputMode="decimal"');
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it("シナリオ 2: IME 変換中・e.repeat 長押し・非変換中編集キー隔離・ドロワー LIFO 1枚閉鎖（再オープン順含む）", async () => {
    const h = createDomHarness();
    harness = h;

    // 1. AudioAutomationEnvelopePanel: ドロワー全閉時は Escape 未登録
    await h.render(
      createElement(AudioAutomationEnvelopePanel, {
        durationMs: 10_000,
        volumeEnabled: true,
        volumePoints: [
          { id: "p1", timeMs: 0, gainDb: 0 },
          { id: "p2", timeMs: 10_000, gainDb: -3 },
        ],
        onVolumeChange: () => {},
      }),
    );
    expect(invokeTopModalEscapeHandler()).toBe(false);

    // レシピ → 共有の順で開く → Escape 1回目で共有だけ閉じる
    await act(async () => {
      clickEl(h.container.findByTestId("automation-recipes-toggle-btn") as TestElement);
    });
    await act(async () => {
      clickEl(h.container.findByTestId("automation-share-toggle-btn") as TestElement);
    });
    expect(h.container.findByTestId("automation-recipes-drawer")).not.toBeNull();
    expect(h.container.findByTestId("automation-share-drawer")).not.toBeNull();

    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(h.container.findByTestId("automation-share-drawer")).toBeNull();
    expect(h.container.findByTestId("automation-recipes-drawer")).not.toBeNull();

    // 共有を開き直し、レシピを閉じずに再オープンして最新順（レシピが上）を確認
    await act(async () => {
      clickEl(h.container.findByTestId("automation-share-toggle-btn") as TestElement);
    });
    await act(async () => {
      clickEl(h.container.findByTestId("automation-recipes-toggle-btn") as TestElement);
    });
    await act(async () => {
      clickEl(h.container.findByTestId("automation-recipes-toggle-btn") as TestElement);
    });
    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(h.container.findByTestId("automation-recipes-drawer")).toBeNull();
    expect(h.container.findByTestId("automation-share-drawer")).not.toBeNull();

    // IME 変換中 Enter/Escape/Delete/Backspace は素通り、非変換中 Delete は stopPropagation
    const shareTa = h.container.findByTestId("automation-share-textarea") as TestElement;
    for (const k of ["Enter", "Escape", "Delete", "Backspace"]) {
      const imeEv = makeKeyEvent(shareTa, {
        key: k,
        keyCode: 229,
        isComposing: true,
        nativeEvent: { isComposing: true, keyCode: 229 },
      });
      getReactProps(shareTa).onKeyDown(imeEv);
      expect(imeEv.preventDefault).not.toHaveBeenCalled();
      expect(imeEv.stopPropagation).not.toHaveBeenCalled();
    }
    const delEv = makeKeyEvent(shareTa, { key: "Delete", keyCode: 46 });
    getReactProps(shareTa).onKeyDown(delEv);
    expect(delEv.stopPropagation).toHaveBeenCalledTimes(1);

    // ボタン長押し（repeat: true）抑止
    const saveBtn = h.container.findByTestId("automation-export-generate-btn") as TestElement;
    const repBtnEv = makeKeyEvent(saveBtn, { key: "Enter", repeat: true });
    getReactProps(saveBtn).onKeyDown(repBtnEv);
    expect(repBtnEv.preventDefault).toHaveBeenCalledTimes(1);
    expect(repBtnEv.stopPropagation).toHaveBeenCalledTimes(1);

    // stale closure 回帰検証: 空の recipe-name にフォーカス → 49文字入力エラー → capture Escape でドロワーを閉じず入力復帰＆エラー解除
    await act(async () => {
      clickEl(h.container.findByTestId("automation-recipes-toggle-btn") as TestElement);
    });
    const recName = h.container.findByTestId("automation-recipe-name-input") as TestElement;
    expect(recName.value).toBe("");
    await act(async () => {
      focusEl(recName);
      setInputValue(recName, "あ".repeat(49));
    });
    expect(recName.getAttribute("aria-invalid")).toBe("true");
    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(recName.value).toBe("");
    expect(recName.getAttribute("aria-invalid")).toBeNull();
    expect(h.container.findByTestId("automation-recipes-drawer")).not.toBeNull();
    expect(h.container.findByTestId("automation-share-drawer")).not.toBeNull();

    // 2. ColorMatchWipePanel: スポイト ON → 共有ドロワー開 の順でも capture 経路 Escape はスポイト解除が優先
    await h.render(
      createElement(ColorMatchWipePanel, {
        config: createDefaultColorMatchWipeConfig(),
        onChange: () => {},
      }),
    );
    await act(async () => {
      clickEl(h.container.findByTestId("wb-eyedropper-toggle") as TestElement);
    });
    await act(async () => {
      clickEl(h.container.findByTestId("color-match-share-toggle") as TestElement);
    });
    expect(h.container.findByTestId("color-match-share-drawer")).not.toBeNull();
    expect(h.container.findByTestId("wb-eyedropper-toggle")?.getAttribute("aria-pressed")).toBe(
      "true",
    );

    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(h.container.findByTestId("wb-eyedropper-toggle")?.getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(h.container.findByTestId("color-match-share-drawer")).not.toBeNull();

    // 入力欄フォーカス中の capture 経路 Escape は入力復帰が優先され、ドロワーは開いたまま
    const wpR = h.container.findByTestId("wb-white-point-r") as TestElement;
    await act(async () => {
      focusEl(wpR);
      setInputValue(wpR, "1.");
    });
    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(wpR.value).toBe("255");
    expect(h.container.findByTestId("color-match-share-drawer")).not.toBeNull();

    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(h.container.findByTestId("color-match-share-drawer")).toBeNull();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it("シナリオ 3: 生文字列下書き保持・全角正規化・blur/Escape 復帰・UTF-16 長超過・制御文字・個別 aria-invalid", async () => {
    const h = createDomHarness();
    harness = h;
    const cmChanges: ColorMatchWipeConfig[] = [];
    await h.render(
      createElement(ColorMatchWipePanel, {
        config: createDefaultColorMatchWipeConfig(),
        onChange: (next) => cmChanges.push(next),
      }),
    );

    const wpR = h.container.findByTestId("wb-white-point-r") as TestElement;
    const wpG = h.container.findByTestId("wb-white-point-g") as TestElement;
    expect(wpR.value).toBe("255");

    // 途中入力 "1." を保持し、R のみ aria-invalid="true"・G は正常・onChange 未発火
    await act(async () => {
      focusEl(wpR);
      setInputValue(wpR, "1.");
    });
    expect(wpR.value).toBe("1.");
    expect(wpR.getAttribute("aria-invalid")).toBe("true");
    expect(wpG.getAttribute("aria-invalid")).toBeNull();
    expect(h.container.findByTestId("wb-white-point-r-error")?.getAttribute("role")).toBe("alert");
    expect(cmChanges).toHaveLength(0);

    // blur で直前有効値 255 へ復帰
    await act(async () => {
      wpR.blur();
    });
    expect(wpR.value).toBe("255");
    expect(wpR.getAttribute("aria-invalid")).toBeNull();

    // 全角数字 "１２８" → 有効確定
    await act(async () => {
      focusEl(wpR);
      setInputValue(wpR, "１２８");
    });
    expect(cmChanges).toHaveLength(1);
    expect(cmChanges[0].whitePointRgb[0]).toBe(128);
    expect(wpR.getAttribute("aria-invalid")).toBeNull();

    // UTF-16 49 文字は切り詰めず拒否し保存遮断
    const nameInput = h.container.findByTestId("color-match-preset-name-input") as TestElement;
    const longName = "あ".repeat(49);
    await act(async () => {
      setInputValue(nameInput, longName);
    });
    expect(nameInput.value.length).toBe(49);
    expect(nameInput.getAttribute("aria-invalid")).toBe("true");
    expect(h.container.findByTestId("color-match-preset-name-error")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(h.container.findByTestId("color-match-preset-save-button")?.disabled).toBe(true);

    // AudioAutomationEnvelopePanel: 小数途中 "1." / 符号途中 "-" / 全角 "－６．５" と blur 復帰
    const volChanges: Array<{
      points: Array<{ id: string; timeMs: number; gainDb: number }>;
      enabled: boolean;
    }> = [];
    await h.render(
      createElement(AudioAutomationEnvelopePanel, {
        durationMs: 30_000,
        volumeEnabled: true,
        volumePoints: [
          { id: "p1", timeMs: 2_000, gainDb: -3 },
          { id: "p2", timeMs: 10_000, gainDb: 0 },
        ],
        onVolumeChange: (pts, en) => volChanges.push({ points: pts, enabled: en }),
      }),
    );
    const timeInput = h.container.findByTestId("automation-point-time-input") as TestElement;
    const gainInput = h.container.findByTestId("automation-point-gain-input") as TestElement;
    await act(async () => {
      focusEl(timeInput);
      setInputValue(timeInput, "1.");
    });
    expect(timeInput.value).toBe("1.");
    expect(timeInput.getAttribute("aria-invalid")).toBe("true");
    expect(gainInput.getAttribute("aria-invalid")).toBeNull();
    expect(volChanges).toHaveLength(0);
    await act(async () => {
      timeInput.blur();
    });
    expect(timeInput.value).toBe("2");
    expect(timeInput.getAttribute("aria-invalid")).toBeNull();

    await act(async () => {
      focusEl(gainInput);
      setInputValue(gainInput, "－６．５");
    });
    expect(gainInput.getAttribute("aria-invalid")).toBeNull();
    expect(volChanges.at(-1)?.points.find((p) => p.id === "p1")?.gainDb).toBe(-6.5);
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it("シナリオ 4: JSON 1MiB境界・深さ/ノード・キー限定汚染防御・値サニタイズ互換・永続化ロールバック・複製/DL異常系・画像読込破棄", async () => {
    const h = createDomHarness();
    harness = h;

    // ColorMatchWipePanel 共有検証
    await h.render(
      createElement(ColorMatchWipePanel, {
        config: createDefaultColorMatchWipeConfig(),
        onChange: () => {},
      }),
    );
    await act(async () => {
      clickEl(h.container.findByTestId("color-match-share-toggle") as TestElement);
    });
    const shareTa = h.container.findByTestId("color-match-share-textarea") as TestElement;
    const importBtn = h.container.findByTestId("color-match-import-button") as TestElement;

    // 1. 0件配列は下書き保持 + aria-invalid + role="alert"
    const emptyJson = JSON.stringify({ schema: COLOR_MATCH_PACK_SCHEMA, presets: [] });
    await act(async () => {
      setInputValue(shareTa, emptyJson);
    });
    await act(async () => {
      clickEl(importBtn);
    });
    expect(shareTa.value).toBe(emptyJson);
    expect(shareTa.getAttribute("aria-invalid")).toBe("true");
    expect(h.container.findByTestId("color-match-share-error")?.getAttribute("role")).toBe("alert");

    // 2. 値内の "prototype" は受理され、キー位置 "__proto__" は拒否される
    const validWithWord = JSON.stringify({
      schema: COLOR_MATCH_PACK_SCHEMA,
      presets: [
        {
          name: "値内語句テスト",
          note: "prototype向け調整\u0007",
          favorite: false,
          settings: {
            whiteBalance: { rGain: 1, gGain: 1, bGain: null, temperatureDelta: 0, tintDelta: 0 },
            whiteBalanceStrength: 1,
            whitePointRgb: [255, 255, 255],
            whiteBalanceMode: "none",
            referenceShot: null,
            matchStrength: 1,
          },
        },
      ],
    });
    await act(async () => {
      setInputValue(shareTa, validWithWord);
    });
    await act(async () => {
      clickEl(importBtn);
    });
    expect(h.container.findByTestId("color-match-preset-count")?.textContent).toBe("1 件");
    expect(shareTa.getAttribute("aria-invalid")).toBeNull();

    const protoPack = `{"schema":"${COLOR_MATCH_PACK_SCHEMA}","presets":[{"name":"x","__proto__":{}}]}`;
    await act(async () => {
      setInputValue(shareTa, protoPack);
    });
    await act(async () => {
      clickEl(importBtn);
    });
    expect(shareTa.getAttribute("aria-invalid")).toBe("true");
    expect(h.container.findByTestId("color-match-share-error")?.textContent).toContain("__proto__");

    // 3. 1e309 非有限拒否
    const infPack = `{"schema":"${COLOR_MATCH_PACK_SCHEMA}","presets":[{"name":"inf","settings":{"whiteBalance":{"rGain":1e309}}}]}`;
    await act(async () => {
      setInputValue(shareTa, infPack);
    });
    await act(async () => {
      clickEl(importBtn);
    });
    expect(shareTa.getAttribute("aria-invalid")).toBe("true");

    // 4. 重複 name 拒否
    const dupPack = JSON.stringify({
      schema: COLOR_MATCH_PACK_SCHEMA,
      presets: [
        {
          name: "重複A",
          note: "",
          settings: extractCoreSettings(createDefaultColorMatchWipeConfig()),
        },
        {
          name: " 重複a ",
          note: "",
          settings: extractCoreSettings(createDefaultColorMatchWipeConfig()),
        },
      ],
    });
    await act(async () => {
      setInputValue(shareTa, dupPack);
    });
    await act(async () => {
      clickEl(importBtn);
    });
    expect(shareTa.getAttribute("aria-invalid")).toBe("true");
    expect(h.container.findByTestId("color-match-share-error")?.textContent).toContain("重複");

    // 5. UTF-8 1 MiB 超過拒否（マルチバイト日本語）
    const over1M = `{"schema":"${COLOR_MATCH_PACK_SCHEMA}","note":"${"あ".repeat(350_000)}","presets":[{"name":"big"}]}`;
    await act(async () => {
      setInputValue(shareTa, over1M);
    });
    await act(async () => {
      clickEl(importBtn);
    });
    expect(h.container.findByTestId("color-match-share-error")?.textContent).toContain("1 MiB");

    // 6. 永続化サイレント失敗（上書き・お気に入り）で内容全体照合ロールバック
    h.mem.setSilentDropSet(true);
    const nameInput = h.container.findByTestId("color-match-preset-name-input") as TestElement;
    const noteInput = h.container.findByTestId("color-match-preset-note-input") as TestElement;
    await act(async () => {
      setInputValue(nameInput, "値内語句テスト");
      setInputValue(noteInput, "失敗すべき上書きメモ");
    });
    await act(async () => {
      clickEl(h.container.findByTestId("color-match-preset-save-button") as TestElement);
    });
    expect(h.container.findByTestId("color-match-feedback")?.getAttribute("role")).toBe("alert");
    expect(nameInput.value).toBe("値内語句テスト");
    h.mem.setSilentDropSet(false);

    // 7. AudioAutomationEnvelopePanel: クリップボード未定義で偽成功しない＆DL例外時 revokeObjectURL 即時回収
    const prevNav = (globalThis as { navigator?: unknown }).navigator;
    const prevUrl = (globalThis as { URL?: unknown }).URL;
    const revokeSpy = vi.fn();
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      writable: true,
      value: {},
    });
    Object.defineProperty(globalThis, "URL", {
      configurable: true,
      writable: true,
      value: {
        createObjectURL: () => "blob:test-1199",
        revokeObjectURL: revokeSpy,
      },
    });
    try {
      await h.render(
        createElement(AudioAutomationEnvelopePanel, {
          durationMs: 10_000,
          volumeEnabled: true,
          volumePoints: [{ id: "p1", timeMs: 0, gainDb: 0 }],
          onVolumeChange: () => {},
        }),
      );
      await act(async () => {
        clickEl(h.container.findByTestId("automation-share-toggle-btn") as TestElement);
      });
      await act(async () => {
        clickEl(h.container.findByTestId("automation-export-generate-btn") as TestElement);
      });
      await act(async () => {
        clickEl(h.container.findByTestId("automation-export-copy-btn") as TestElement);
      });
      expect(h.container.findByTestId("automation-share-feedback")?.getAttribute("role")).toBe(
        "alert",
      );

      // Download: createElement('a').click() throws -> revokeObjectURL still runs immediately
      const origCreate = h.doc.createElement.bind(h.doc);
      h.doc.createElement = (tag: string) => {
        const el = origCreate(tag);
        if (tag === "a") {
          el.click = () => {
            throw new Error("DL blocked");
          };
        }
        return el;
      };
      await act(async () => {
        clickEl(h.container.findByTestId("automation-export-download-btn") as TestElement);
      });
      h.doc.createElement = origCreate;
      expect(revokeSpy).toHaveBeenCalledWith("blob:test-1199");
      expect(h.container.findByTestId("automation-share-feedback")?.getAttribute("role")).toBe(
        "alert",
      );
    } finally {
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        writable: true,
        value: prevNav,
      });
      Object.defineProperty(globalThis, "URL", {
        configurable: true,
        writable: true,
        value: prevUrl,
      });
    }

    // Verify valid audio JSON import payload schema check
    const payload = buildAudioAutomationExportPayload({
      activeSlotLabel: "案A",
      durationMs: 10_000,
      snapshot: createAudioAutomationSnapshot({
        volumeEnabled: true,
        volumePoints: [{ id: "p1", timeMs: 0, gainDb: 0 }],
        panLane: { enabled: false, points: [{ timeMs: 0, value: 0 }] },
        duckingOptions: { duckDepthDb: -12, attackMs: 100, releaseMs: 400, holdMs: 200 },
      }),
      customRecipes: [],
    });
    expect(payload.schema).toBe(AUDIO_AUTOMATION_EXPORT_SCHEMA);
    expect(payload.version).toBe(AUDIO_AUTOMATION_EXPORT_VERSION);
    expect(h.mem.storage.getItem(AUDIO_AUTOMATION_PRESETS_STORAGE_KEY)).toBeNull();

    // ColorMatchWipePanel: 基準画像アップロードの disabled 遷移破棄 & finally bitmap.close()
    const closeSpy = vi.fn();
    let resolveBitmap: ((bm: { close: () => void }) => void) | null = null;
    const prevCreateBitmap = (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
    Object.defineProperty(globalThis, "createImageBitmap", {
      configurable: true,
      writable: true,
      value: () =>
        new Promise<{ close: () => void }>((res) => {
          resolveBitmap = res;
        }),
    });
    const refChanges: unknown[] = [];
    try {
      await h.render(
        createElement(ColorMatchWipePanel, {
          config: createDefaultColorMatchWipeConfig(),
          onChange: () => {},
          onCaptureReference: (r) => refChanges.push(r),
          disabled: false,
        }),
      );
      const fileInput = h.container.findByTestId("shot-match-reference-file-input") as TestElement;
      fileInput.files = [{ name: "late.png" } as File];
      const uploadPromise = getReactProps(fileInput).onChange({ currentTarget: fileInput });
      // Transition to disabled before bitmap resolves -> stale result discarded, bitmap still closed
      await h.render(
        createElement(ColorMatchWipePanel, {
          config: createDefaultColorMatchWipeConfig(),
          onChange: () => {},
          onCaptureReference: (r) => refChanges.push(r),
          disabled: true,
        }),
      );
      await act(async () => {
        resolveBitmap?.({ close: closeSpy });
        await uploadPromise;
      });
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(refChanges).toHaveLength(0);

      // 同一マイクロタスク連続アップロード競合: 先着遅延解決を破棄し後着を採用、両方 bitmap.close()
      const resolvers: Array<(bm: { close: () => void }) => void> = [];
      const closeSpies = [vi.fn(), vi.fn()];
      Object.defineProperty(globalThis, "createImageBitmap", {
        configurable: true,
        writable: true,
        value: () =>
          new Promise<{ close: () => void }>((res) => {
            resolvers.push(res);
          }),
      });
      await h.render(
        createElement(ColorMatchWipePanel, {
          config: createDefaultColorMatchWipeConfig(),
          onChange: () => {},
          onCaptureReference: (r) => refChanges.push(r),
          disabled: false,
        }),
      );
      const fileInput2 = h.container.findByTestId("shot-match-reference-file-input") as TestElement;
      fileInput2.files = [{ name: "first.png" } as File];
      const p1 = getReactProps(fileInput2).onChange({ currentTarget: fileInput2 });
      fileInput2.files = [{ name: "second.png" } as File];
      const p2 = getReactProps(fileInput2).onChange({ currentTarget: fileInput2 });
      expect(resolvers).toHaveLength(2);
      await act(async () => {
        resolvers[1]({ close: closeSpies[1] });
        await p2;
        resolvers[0]({ close: closeSpies[0] });
        await p1;
      });
      expect(closeSpies[0]).toHaveBeenCalledTimes(1);
      expect(closeSpies[1]).toHaveBeenCalledTimes(1);
      expect(refChanges).toHaveLength(1);
      expect((refChanges[0] as { label: string }).label).toBe("second.png");
    } finally {
      Object.defineProperty(globalThis, "createImageBitmap", {
        configurable: true,
        writable: true,
        value: prevCreateBitmap,
      });
    }

    // UTF-8 1 MiB 厳密境界（1,048,576 OK / 1,048,577 NG）・深さ32超・キー制御文字拒否・異ターゲット非干渉
    await h.render(
      createElement(ColorMatchWipePanel, {
        config: createDefaultColorMatchWipeConfig(),
        onChange: () => {},
      }),
    );
    await act(async () => {
      clickEl(h.container.findByTestId("color-match-share-toggle") as TestElement);
    });
    const shareTa2 = h.container.findByTestId("color-match-share-textarea") as TestElement;
    const importBtn2 = h.container.findByTestId("color-match-import-button") as TestElement;
    const prefix = `{"schema":"${COLOR_MATCH_PACK_SCHEMA}","presets":[{"name":"境界値","note":"`;
    const suffix = '"}]}';
    const baseBytes = new TextEncoder().encode(prefix + suffix).byteLength;
    const exact1MiB = `${prefix}${"a".repeat(1_048_576 - baseBytes)}${suffix}`;
    expect(new TextEncoder().encode(exact1MiB).byteLength).toBe(1_048_576);
    await act(async () => {
      setInputValue(shareTa2, exact1MiB);
    });
    await act(async () => {
      clickEl(importBtn2);
    });
    expect(shareTa2.getAttribute("aria-invalid")).toBeNull();

    const over1Byte = `${prefix}${"a".repeat(1_048_577 - baseBytes)}${suffix}`;
    await act(async () => {
      setInputValue(shareTa2, over1Byte);
    });
    await act(async () => {
      clickEl(importBtn2);
    });
    expect(h.container.findByTestId("color-match-share-error")?.textContent).toContain("1 MiB");

    const deepJson = `${'{"a":'.repeat(34)}1${"}".repeat(34)}`;
    await act(async () => {
      setInputValue(shareTa2, deepJson);
    });
    await act(async () => {
      clickEl(importBtn2);
    });
    expect(h.container.findByTestId("color-match-share-error")?.textContent).toContain("深さ");

    const ctrlKeyJson = `{"schema":"${COLOR_MATCH_PACK_SCHEMA}","bad\\u0000key":1,"presets":[{"name":"x"}]}`;
    await act(async () => {
      setInputValue(shareTa2, ctrlKeyJson);
    });
    await act(async () => {
      clickEl(importBtn2);
    });
    expect(h.container.findByTestId("color-match-share-error")?.textContent).toContain("制御文字");

    const twoPack = JSON.stringify({
      schema: COLOR_MATCH_PACK_SCHEMA,
      presets: [
        {
          name: "並立A",
          note: "",
          settings: extractCoreSettings(createDefaultColorMatchWipeConfig()),
        },
        {
          name: "並立B",
          note: "",
          settings: extractCoreSettings(createDefaultColorMatchWipeConfig()),
        },
      ],
    });
    await act(async () => {
      setInputValue(shareTa2, twoPack);
    });
    await act(async () => {
      clickEl(importBtn2);
    });
    const favBtns = h.container.findAll(
      (el) => el.getAttribute("aria-label")?.includes("お気に入り切り替え") ?? false,
    );
    expect(favBtns.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      clickEl(favBtns[0]);
      clickEl(favBtns[1]);
    });
    expect(favBtns[0].getAttribute("aria-pressed")).toBe("true");
    expect(favBtns[1].getAttribute("aria-pressed")).toBe("true");
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it("シナリオ 5: (op, targetId) マイクロタスクロック・コールバック例外ロールバック・StrictMode Undo/Redo 耐性", async () => {
    const h = createDomHarness();
    harness = h;

    // StrictMode 下で ColorMatchWipePanel の連続操作・Undo/Redo・onChange 例外ロールバック
    const throwNextRef = { current: false };
    await h.render(createElement(StrictColorHost, { shouldThrowRef: throwNextRef }));
    const grayBtn = h.container.findByTestId("auto-wb-gray-world-button") as TestElement;
    // 同一マイクロタスク内の連打は 1 回だけ実行（Undo は 1 段のみ積まれる）
    await act(async () => {
      clickEl(grayBtn);
      clickEl(grayBtn);
    });
    const undoBtn = h.container.findByTestId("color-match-undo-button") as TestElement;
    expect(undoBtn.disabled).toBe(false);
    await act(async () => {
      clickEl(undoBtn);
    });
    // 1 回 Undo した時点で履歴は空になる（二重積載されていない）
    expect(h.container.findByTestId("color-match-undo-button")?.disabled).toBe(true);
    expect(h.container.findByTestId("color-match-redo-button")?.disabled).toBe(false);

    // onChange 例外時は履歴と通知をロールバックし role="alert" 表示
    throwNextRef.current = true;
    await act(async () => {
      clickEl(h.container.findByTestId("color-match-redo-button") as TestElement);
    });
    expect(h.container.findByTestId("color-match-feedback")?.getAttribute("role")).toBe("alert");
    expect(h.container.findByTestId("color-match-redo-button")?.disabled).toBe(false);

    // StrictMode 下で AudioAutomationEnvelopePanel の applySnapshot 途中例外ロールバック
    const throwPanRef = { current: false };
    await h.render(createElement(StrictAudioHost, { shouldThrowPanRef: throwPanRef }));
    await act(async () => {
      clickEl(h.container.findByTestId("automation-preset-fade_in_out") as TestElement);
    });
    expect(h.container.findByTestId("automation-history-count")?.textContent).toBe("1/50");

    // レーン有効切替も履歴積載される
    await act(async () => {
      clickEl(h.container.findByTestId("automation-lane-toggle") as TestElement);
    });
    expect(h.container.findByTestId("automation-history-count")?.textContent).toBe("2/50");

    throwPanRef.current = true;
    await act(async () => {
      clickEl(h.container.findByTestId("automation-undo-btn") as TestElement);
    });
    expect(h.container.findByTestId("audio-auto-ducking-notice")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(h.container.findByTestId("automation-history-count")?.textContent).toBe("2/50");
    // 補償呼び出しにより親の volumeEnabled も false のまま保持される
    expect(
      h.container
        .findByTestId("audio-automation-envelope-panel")
        ?.getAttribute("data-volume-automation-enabled"),
    ).toBe("false");

    // パンタブ表示中でも onPanLaneChange 例外が role="alert" で可視表示される
    const panTab = h.container.findAll(
      (el) => el.getAttribute("role") === "tab" && el.textContent.includes("パン"),
    )[0];
    await act(async () => {
      clickEl(panTab);
    });
    throwPanRef.current = true;
    await act(async () => {
      clickEl(h.container.findByTestId("automation-lane-toggle") as TestElement);
    });
    expect(h.container.findByTestId("audio-auto-ducking-notice")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it("シナリオ 6: useId() 一意化・重複耐性 key・scopeKey 全初期化・不正下書きの選択点切替リセット・同一対象外部更新の下書き保護", async () => {
    const h = createDomHarness();
    harness = h;

    // 同一画面へ 2 パネル同時描画 -> id 衝突ゼロ
    const builtins = getBuiltinReferenceShots();
    const baseCfg = registerReferenceShotInConfig(createDefaultColorMatchWipeConfig(), builtins[0]);
    saveColorMatchPreset(
      { presets: [], favoriteIds: [] },
      { name: "共有見本", note: "id一意確認", settings: extractCoreSettings(baseCfg) },
    );
    await h.render(
      createElement(
        "div",
        null,
        createElement(ColorMatchWipePanel, { config: baseCfg, onChange: () => {}, scopeKey: "A" }),
        createElement(ColorMatchWipePanel, { config: baseCfg, onChange: () => {}, scopeKey: "B" }),
      ),
    );
    const allIds = h.container
      .findAll((el) => el.attributes.has("id"))
      .map((el) => el.attributes.get("id"));
    expect(allIds.length).toBeGreaterThan(4);
    expect(new Set(allIds).size).toBe(allIds.length);

    // scopeKey 切替で全初期化 + 同一 scopeKey 外部更新でフォーカス中下書き保護
    await h.render(
      createElement(ColorMatchWipePanel, {
        config: { ...baseCfg, whitePointRgb: [200, 200, 200] },
        onChange: () => {},
        scopeKey: "clip-1",
      }),
    );
    const wpR = h.container.findByTestId("wb-white-point-r") as TestElement;
    await act(async () => {
      focusEl(wpR);
      setInputValue(wpR, "1.");
    });
    // 同一 scopeKey で外部更新 -> フォーカス中の "1." を保護
    await h.render(
      createElement(ColorMatchWipePanel, {
        config: { ...baseCfg, whitePointRgb: [150, 150, 150] },
        onChange: () => {},
        scopeKey: "clip-1",
      }),
    );
    expect((h.container.findByTestId("wb-white-point-r") as TestElement).value).toBe("1.");

    // 別 scopeKey へ切替 -> 不正下書きとエラーを完全初期化
    await h.render(
      createElement(ColorMatchWipePanel, {
        config: { ...baseCfg, whitePointRgb: [220, 220, 220] },
        onChange: () => {},
        scopeKey: "clip-2",
      }),
    );
    const wpR2 = h.container.findByTestId("wb-white-point-r") as TestElement;
    expect(wpR2.value).toBe("220");
    expect(wpR2.getAttribute("aria-invalid")).toBeNull();
    expect(h.mem.storage.getItem(COLOR_MATCH_PRESET_STORAGE_KEY)).toBeTruthy();

    // AudioAutomationEnvelopePanel: 不正下書き中にプリセット適用 -> エラー同期リセット
    await h.render(
      createElement(AudioAutomationEnvelopePanel, {
        durationMs: 10_000,
        volumeEnabled: true,
        volumePoints: [
          { id: "p1", timeMs: 0, gainDb: 0 },
          { id: "p2", timeMs: 10_000, gainDb: -4 },
        ],
        speechRanges: [
          { startMs: 1_000, endMs: 2_000 },
          { startMs: 1_000, endMs: 2_000 },
        ],
        onVolumeChange: () => {},
        scopeKey: "track-1",
      }),
    );
    const tIn = h.container.findByTestId("automation-point-time-input") as TestElement;
    await act(async () => {
      focusEl(tIn);
      setInputValue(tIn, "999");
    });
    expect(tIn.getAttribute("aria-invalid")).toBe("true");
    await act(async () => {
      clickEl(h.container.findByTestId("automation-preset-fade_in_out") as TestElement);
    });
    expect(tIn.getAttribute("aria-invalid")).toBeNull();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });
});
