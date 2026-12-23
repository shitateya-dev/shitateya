import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isImeComposingStudioKey } from "../app/studioCanvasPointerGuards";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  isStudioBlockingModalOpen,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  isValidLutPreviewSourceImage,
  LutBrowserPanel,
  readLutTextFileSafely,
  sanitizeLutDownloadFilename,
} from "../features/color/LutBrowserPanel";
import { lutPresetActions } from "../features/color/lutPresetStore";
import {
  generateUniqueSubtitleCueId,
  normalizeHexColor6,
  normalizeSubtitleNumericInput,
  parseStrictSubtitleNumber,
  readSubtitleTextFileSafely,
  SubtitleInspectorTab,
} from "../features/timeline/SubtitleInspectorTab";
import type { SubtitleCueDto } from "../generated/bindings";

const REPO_ROOT = process.cwd();
const SUBTITLE_SRC_PATH = resolve(REPO_ROOT, "src/features/timeline/SubtitleInspectorTab.tsx");
const LUT_SRC_PATH = resolve(REPO_ROOT, "src/features/color/LutBrowserPanel.tsx");

// ---------------------------------------------------------------------------
// Minimal React 19 createRoot/act DOM harness (zero external deps, no dist/assets)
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
    this.listeners.set(
      type,
      list.filter((item) => !(item.fn === fn && item.capture === capture)),
    );
  }
  getListeners(type: string, capture: boolean): Array<(ev: unknown) => void> {
    return (this.listeners.get(type) ?? []).filter((e) => e.capture === capture).map((e) => e.fn);
  }
}

class TestText extends TestNode {
  data: string;
  constructor(text: string, doc: TestDocument) {
    super(3, "#text", doc);
    this.data = text;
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

class TestElement extends TestNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  type = "";
  tabIndex = 0;
  className = "";
  id = "";
  files: unknown[] = [];
  isContentEditable = false;
  canvasContextOverride: unknown = null;

  constructor(tag: string, doc: TestDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ns === "http://www.w3.org/2000/svg" ? tag : tag.toUpperCase(), doc);
    this.tagName = ns === "http://www.w3.org/2000/svg" ? tag : tag.toUpperCase();
    this.namespaceURI = ns;
  }
  setAttribute(name: string, val: string) {
    const s = String(val);
    this.attributes.set(name, s);
    if (name === "id") this.id = s;
    if (name === "class") this.className = s;
    if (name === "type") this.type = s;
    if (name === "value") this.value = s;
    if (name === "tabindex") this.tabIndex = Number(s);
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
  }
  setAttributeNS(_ns: string | null, name: string, val: string) {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? (this.attributes.get(name) ?? null) : null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => (c instanceof TestText ? c.data : c instanceof TestElement ? c.textContent : ""))
      .join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(new TestText(String(v), this.ownerDocument));
    }
  }
  get options(): TestElement[] {
    return this.querySelectorAll("option");
  }
  getContext() {
    return this.canvasContextOverride;
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
    fireReactProp(this, "onFocus", {});
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
    fireReactProp(this, "onBlur", {});
  }
  click() {
    fireReactProp(this, "onClick", { button: 0 });
  }
  querySelectorAll(selector: string): TestElement[] {
    const out: TestElement[] = [];
    const match = (el: TestElement): boolean => {
      const tagAttr = selector.match(
        /^([a-zA-Z0-9_-]+)?\[([a-zA-Z0-9_-]+)(?:([$^]?=)"([^"]*)")?\]$/,
      );
      if (tagAttr) {
        const [, tag, attr, op, expected] = tagAttr;
        if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
        const val = el.getAttribute(attr);
        if (val === null) return false;
        if (!op) return true;
        if (op === "=") return val === expected;
        if (op === "$=") return val.endsWith(expected);
        if (op === "^=") return val.startsWith(expected);
        return false;
      }
      if (selector.startsWith("#")) return el.id === selector.slice(1);
      return el.tagName.toLowerCase() === selector.toLowerCase();
    };
    const walk = (node: TestNode) => {
      for (const child of node.childNodes) {
        if (child instanceof TestElement) {
          if (match(child)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): TestElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class TestDocument extends TestNode {
  activeElement: TestElement | null = null;
  body: TestElement;
  documentElement: TestElement;
  defaultView: Record<string, unknown> | null = null;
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
    return new TestText(text, this);
  }
  createComment(text: string) {
    return new TestText(text, this);
  }
  querySelector(selector: string) {
    return this.body.querySelector(selector);
  }
  querySelectorAll(selector: string) {
    return this.body.querySelectorAll(selector);
  }
}

function getReactProps(el: TestElement): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key];
}

function fireReactProp(el: TestElement, propName: string, extra: Record<string, unknown> = {}) {
  let defaultPrevented = false;
  let stopped = false;
  const ev: Record<string, unknown> = {
    type: propName.slice(2).toLowerCase(),
    target: el,
    currentTarget: el,
    isComposing: false,
    keyCode: 0,
    repeat: false,
    button: 0,
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault() {
      defaultPrevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    nativeEvent: null as unknown,
    ...extra,
  };
  ev.nativeEvent = ev;
  const fn = getReactProps(el)[propName];
  if (typeof fn === "function") fn(ev);
  return { defaultPrevented, stopped, ev };
}

function setInputValue(el: TestElement, nextValue: string) {
  el.value = nextValue;
  fireReactProp(el, "onChange", { target: el, currentTarget: el });
}

class TestWindow {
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
    this.listeners.set(
      type,
      list.filter((item) => !(item.fn === fn && item.capture === capture)),
    );
  }
  setTimeout = globalThis.setTimeout.bind(globalThis);
  clearTimeout = globalThis.clearTimeout.bind(globalThis);
}

let activeRoots: Root[] = [];

function installDomHarness() {
  const doc = new TestDocument();
  const FakeIFrame = class extends TestElement {};
  const win = Object.assign(new TestWindow(), {
    document: doc,
    HTMLElement: TestElement,
    HTMLIFrameElement: FakeIFrame,
    SVGElement: TestElement,
    Element: TestElement,
    Node: TestNode,
    Text: TestText,
  });
  doc.defaultView = win as unknown as Record<string, unknown>;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("HTMLElement", TestElement);
  vi.stubGlobal("HTMLIFrameElement", FakeIFrame);
  vi.stubGlobal("SVGElement", TestElement);
  vi.stubGlobal("ShadowRoot", class FakeShadowRoot extends TestNode {});
  vi.stubGlobal("Element", TestElement);
  vi.stubGlobal("Node", TestNode);
  vi.stubGlobal("Text", TestText);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root: Root = createRoot(container as unknown as Element);
  activeRoots.push(root);
  return { doc, win, container, root };
}

function makeCue(overrides: Partial<SubtitleCueDto> = {}): SubtitleCueDto {
  return {
    id: overrides.id ?? "cue_1",
    startMs: overrides.startMs ?? 0,
    endMs: overrides.endMs ?? 3000,
    text: overrides.text ?? "テスト字幕",
    style: {
      fontFamily: "Noto Sans JP",
      fontSize: 42,
      fontWeight: 700,
      letterSpacing: 0,
      colorHex: "#ffffff",
      outlineColorHex: "#000000",
      outlineWidth: 2,
      backgroundHex: "#000000",
      backgroundOpacity: 0.45,
      position: "bottom",
      animation: "none",
      typewriterRevealMs: null,
      offsetX: null,
      offsetY: null,
      ...(overrides.style ?? {}),
    },
  };
}

function mustQuery(container: TestElement, selector: string): TestElement {
  const el = container.querySelector(selector);
  if (!el) throw new Error(`Expected element matching ${selector}`);
  return el;
}

function makeMinimalStudio(
  cues: SubtitleCueDto[] = [makeCue()],
  projectId = "proj_977_a",
  extra: Record<string, unknown> = {},
): StudioStateController {
  const timeline = {
    id: "tl_1",
    name: "Main",
    fpsNum: 30,
    fpsDen: 1,
    totalDurationMs: 10000,
    audioMixPreset: "standard",
    tracks: [
      {
        id: "sub_1",
        name: "S1",
        kind: "subtitle",
        muted: false,
        solo: false,
        hidden: false,
        locked: false,
        clips: [],
        subtitleCues: cues,
        defaultSubtitleStyle: null,
      },
    ],
    markers: [],
    beatMarkersMs: [],
  };

  return {
    project: {
      id: projectId,
      name: "Test Project",
      canvas: { width: 1920, height: 1080 },
    },
    timeline,
    playheadMs: 500,
    monitorAspectId: "landscape_16_9",
    selectedSubtitleCueId: cues[0]?.id ?? null,
    setSelectedSubtitleCueId: vi.fn(),
    setPlayheadMs: vi.fn(),
    upsertSubtitleCue: vi.fn(async () => ({})),
    removeSubtitleCue: vi.fn(async () => ({})),
    importSubtitlesSrt: vi.fn(async () => ({})),
    exportSubtitlesSrt: vi.fn(async () => ""),
    addTrack: vi.fn(async () => ({})),
    syncSubtitleKaraoke: vi.fn(async () => {}),
    syncDefaultKaraokeSubtitle: vi.fn(async () => {}),
    ...extra,
  } as unknown as StudioStateController;
}

describe("Issue #977: SubtitleInspectorTab & LutBrowserPanel 入力安全性・非同期保護・視認性シナリオ", () => {
  beforeEach(() => {
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
  });

  afterEach(async () => {
    for (const root of activeRoots) {
      try {
        await act(async () => {
          root.unmount();
        });
      } catch {
        // Ignore already-unmounted test roots
      }
    }
    activeRoots = [];
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("シナリオ 1-1: 全角数字・小数点・符号の正規化と、部分数値・指数表記・16進・非有限・範囲外の厳密判定", () => {
    expect(normalizeSubtitleNumericInput("　－１２３．５　")).toBe("-123.5");
    expect(normalizeSubtitleNumericInput("＋４５．０")).toBe("+45.0");
    expect(normalizeSubtitleNumericInput("ー５００")).toBe("-500");

    expect(parseStrictSubtitleNumber("１．５", { min: 0, clamp: false })).toBe(1.5);
    expect(
      parseStrictSubtitleNumber("－５００", { integer: true, allowNegative: true, clamp: false }),
    ).toBe(-500);
    expect(parseStrictSubtitleNumber("ー０", { allowNegative: true, clamp: false })).toBe(0);
    expect(parseStrictSubtitleNumber("0", { min: 1, max: 40, allowZero: false, clamp: true })).toBe(
      null,
    );
    expect(
      parseStrictSubtitleNumber("０", { min: 1, max: 40, allowZero: false, clamp: true }),
    ).toBe(null);

    const badInputs = [
      "",
      "   ",
      "50px",
      "100abc",
      "1e3",
      "1E-2",
      "0x10",
      "0b10",
      "NaN",
      "Infinity",
      "-Infinity",
      ".",
      "-",
    ];
    for (const raw of badInputs) {
      expect(
        parseStrictSubtitleNumber(raw, { min: -1000, max: 1000, allowNegative: true, clamp: true }),
        `Should reject ${JSON.stringify(raw)}`,
      ).toBeNull();
    }
    expect(parseStrictSubtitleNumber("12.5", { integer: true, clamp: false })).toBeNull();
    expect(
      parseStrictSubtitleNumber("-5", { min: 0, allowNegative: false, clamp: false }),
    ).toBeNull();
    expect(
      parseStrictSubtitleNumber("0.5", { min: 1, max: 40, allowZero: false, clamp: true }),
    ).toBe(1);
    expect(
      parseStrictSubtitleNumber("999", { min: 1, max: 40, allowZero: false, clamp: true }),
    ).toBe(40);
  });

  it("シナリオ 1-2: カラーピッカーの #rrggbb 小文字6桁正規化", () => {
    expect(normalizeHexColor6("#fff", "#000000")).toBe("#ffffff");
    expect(normalizeHexColor6(" #F0a ", "#000000")).toBe("#ff00aa");
    expect(normalizeHexColor6("#AABBCC", "#000000")).toBe("#aabbcc");
    expect(normalizeHexColor6("#ff00ff88", "#ffffff")).toBe("#ffffff");
    expect(normalizeHexColor6("#f0a8", "#000000")).toBe("#000000");
    expect(normalizeHexColor6("invalid", "BAD")).toBe("#000000");

    const cue = makeCue({
      style: {
        ...makeCue().style,
        colorHex: " #F0a ",
        outlineColorHex: "#ff00ff88",
        backgroundHex: "invalid",
      },
    });
    const html = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, { studio: makeMinimalStudio([cue]) }),
    );
    expect(html).toContain('value="#ff00aa"');
    expect(html).toContain('value="#000000"');
    expect(html).not.toContain('value=" #F0a "');
    expect(html).not.toContain('value="#ff00ff88"');
    expect(html).not.toContain('value="invalid"');
  });

  it("シナリオ 1-3: SubtitleInspectorTab 実DOM — QCゼロ復元・Enter→Blur二重確定防止・Esc→Blur誤保存防止・IME/repeat・LIFO Escape解除", async () => {
    const { container, root } = installDomHarness();
    const upsertSpy = vi.fn(async (_cue: SubtitleCueDto): Promise<void> => {});
    const studio = makeMinimalStudio([makeCue({ startMs: 1000, endMs: 4000 })], "p_dom_1", {
      upsertSubtitleCue: upsertSpy,
    });

    await act(async () => {
      root.render(createElement(SubtitleInspectorTab, { studio }));
    });

    // QC 基準調整パネルを開く
    const qcToggle = container
      .querySelectorAll("button")
      .find((b) => b.textContent.includes("基準調整"));
    expect(qcToggle).toBeTruthy();
    await act(async () => {
      qcToggle?.click();
    });
    const qcCps = mustQuery(container, '[data-testid="subtitle-qc-max-cps-input"]');
    const initialCps = qcCps.value;
    expect(Number(initialCps)).toBeGreaterThan(0);

    // BLOCKING-1 回帰: "0" / "０" は下限クランプされず元値へ復元する
    await act(async () => {
      qcCps.focus();
    });
    await act(async () => {
      setInputValue(qcCps, "0");
    });
    await act(async () => {
      fireReactProp(qcCps, "onKeyDown", { key: "Enter" });
    });
    expect(qcCps.value).toBe(initialCps);

    await act(async () => {
      qcCps.focus();
    });
    await act(async () => {
      setInputValue(qcCps, "０");
    });
    await act(async () => {
      fireReactProp(qcCps, "onKeyDown", { key: "Enter" });
    });
    expect(qcCps.value).toBe(initialCps);

    // 開始時刻: 全角 "１．５" Enter 確定 → 直後 blur でも二重保存されない (1回のみ)
    const startInput = mustQuery(container, '[data-testid="subtitle-start-sec-input"]');
    upsertSpy.mockClear();
    await act(async () => {
      startInput.focus();
      setInputValue(startInput, "１．５");
      fireReactProp(startInput, "onKeyDown", { key: "Enter" });
    });
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    expect(upsertSpy.mock.calls[0][0]).toMatchObject({ startMs: 1500 });

    // Escape 取消 → blur でも誤保存されない (0回)
    upsertSpy.mockClear();
    await act(async () => {
      startInput.focus();
      setInputValue(startInput, "2.8");
      fireReactProp(startInput, "onKeyDown", { key: "Escape" });
    });
    expect(upsertSpy).toHaveBeenCalledTimes(0);

    // 新規字幕入力: IME 変換中・repeat Enter では追加されず、フォーカス中のみ LIFO Escape 登録
    const newTextInput = mustQuery(container, 'input[aria-label="新規字幕テキスト"]');
    expect(isStudioBlockingModalOpen({ exportModalOpen: false })).toBe(false);
    upsertSpy.mockClear();
    await act(async () => {
      newTextInput.focus();
      setInputValue(newTextInput, "変換中");
      fireReactProp(newTextInput, "onKeyDown", { key: "Enter", isComposing: true });
      fireReactProp(newTextInput, "onKeyDown", { key: "Enter", keyCode: 229 });
      fireReactProp(newTextInput, "onKeyDown", { key: "Enter", repeat: true });
    });
    expect(upsertSpy).toHaveBeenCalledTimes(0);
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // タブ切替 (templates) で onBlur 無しアンマウントされても Escape 登録が残留しない (BLOCKING-2)
    const templatesTab = mustQuery(container, '[data-testid="subtitle-subtab-templates"]');
    await act(async () => {
      templatesTab.click();
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(isStudioBlockingModalOpen({ exportModalOpen: false })).toBe(false);

    // 再度 editor へ戻り、通常 Enter で追加成功 → 入力クリア
    const editorTab = mustQuery(container, '[data-testid="subtitle-subtab-editor"]');
    await act(async () => {
      editorTab.click();
    });
    const newText2 = mustQuery(container, 'input[aria-label="新規字幕テキスト"]');
    await act(async () => {
      newText2.focus();
    });
    await act(async () => {
      setInputValue(newText2, "追加字幕");
    });
    await act(async () => {
      fireReactProp(newText2, "onKeyDown", { key: "Enter" });
    });
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    expect(upsertSpy.mock.calls[0][0]).toMatchObject({ text: "追加字幕" });

    // アンマウント後 Escape 誤点灯ゼロ
    await act(async () => {
      root.unmount();
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  it("シナリオ 1-4: 不正 typewriterRevealMs 中でも本文・尺拡張・文字色編集が回復可能＆小数0.4拒否", async () => {
    const { container, root } = installDomHarness();
    const upsertSpy = vi.fn(async (_cue: SubtitleCueDto): Promise<void> => {});
    const cue = makeCue({
      id: "cue_tw",
      startMs: 0,
      endMs: 2000,
      text: "元の本文",
      style: { ...makeCue().style, animation: "typewriter", typewriterRevealMs: 5000 },
    });
    const studio = makeMinimalStudio([cue], "p_tw", { upsertSubtitleCue: upsertSpy });

    await act(async () => {
      root.render(createElement(SubtitleInspectorTab, { studio }));
    });

    // 警告アラートが表示されている
    expect(
      container.querySelector('[data-testid="subtitle-animation-validation-warning"]'),
    ).toBeTruthy();

    // 本文編集がブロックされない
    const bodyArea = mustQuery(container, 'textarea[aria-label="選択字幕テキスト"]');
    upsertSpy.mockClear();
    await act(async () => {
      setInputValue(bodyArea, "修正後の本文");
    });
    await Promise.resolve();
    expect(upsertSpy).toHaveBeenCalled();
    expect(upsertSpy.mock.calls[0][0]).toMatchObject({ text: "修正後の本文" });

    // 尺拡張（endMs -> 6000ms）もブロックされない
    const endInput = mustQuery(container, '[data-testid="subtitle-end-sec-input"]');
    upsertSpy.mockClear();
    await act(async () => {
      endInput.focus();
      setInputValue(endInput, "6");
      fireReactProp(endInput, "onKeyDown", { key: "Enter" });
    });
    await Promise.resolve();
    expect(upsertSpy).toHaveBeenCalled();
    expect(upsertSpy.mock.calls[0][0]).toMatchObject({ endMs: 6000 });

    // 小数 "0.4" は整数拒否で警告表示・保存されない
    const twInput = mustQuery(container, '[data-testid="subtitle-typewriter-reveal-ms-input"]');
    upsertSpy.mockClear();
    await act(async () => {
      twInput.focus();
      setInputValue(twInput, "0.4");
    });
    expect(upsertSpy).not.toHaveBeenCalled();
    expect(
      container.querySelector('[data-testid="subtitle-animation-validation-warning"]'),
    ).toBeTruthy();

    // アニメーション変更で typewriter 入力欄が消えても Escape 登録が残留しない (BLOCKING-2)
    const animSelect = mustQuery(container, '[data-testid="subtitle-animation-select"]');
    await act(async () => {
      setInputValue(animSelect, "fade");
    });
    const updatedCue: SubtitleCueDto = {
      ...cue,
      style: { ...cue.style, animation: "fade", typewriterRevealMs: null },
    };
    await act(async () => {
      root.render(
        createElement(SubtitleInspectorTab, {
          studio: makeMinimalStudio([updatedCue], "p_tw", { upsertSubtitleCue: upsertSpy }),
        }),
      );
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);

    await act(async () => {
      root.unmount();
    });
  });

  it("シナリオ 2-1 & 2-2: 同ティック一意 ID・ファイル安全読込・読込中排他・null失敗の role='alert'・作品切替リセット", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1700000000000);
    const ids = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      ids.add(generateUniqueSubtitleCueId([]));
    }
    expect(ids.size).toBe(20);

    expect(await readSubtitleTextFileSafely({ text: async () => "hello" })).toEqual({
      ok: true,
      text: "hello",
    });
    expect(
      (
        await readLutTextFileSafely({
          text: async () => {
            throw new Error("disk error");
          },
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await readSubtitleTextFileSafely({
          text: () => {
            throw new Error("sync throw");
          },
        })
      ).ok,
    ).toBe(false);

    // FileReader fallback onerror / onabort / throw / onload
    class FakeFileReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      static mode: "load" | "error" | "abort" | "throw" = "load";
      readAsText() {
        if (FakeFileReader.mode === "throw") throw new Error("boom");
        queueMicrotask(() => {
          if (FakeFileReader.mode === "load") {
            this.result = "ok-fr";
            this.onload?.();
          } else if (FakeFileReader.mode === "error") {
            this.onerror?.();
          } else {
            this.onabort?.();
          }
        });
      }
    }
    vi.stubGlobal("FileReader", FakeFileReader);
    const blobLike = new Blob(["abc"]);
    Object.defineProperty(blobLike, "text", { value: undefined });
    FakeFileReader.mode = "load";
    expect(await readLutTextFileSafely(blobLike as unknown as File)).toEqual({
      ok: true,
      text: "ok-fr",
    });
    FakeFileReader.mode = "error";
    expect((await readSubtitleTextFileSafely(blobLike as unknown as File)).ok).toBe(false);
    FakeFileReader.mode = "abort";
    expect((await readLutTextFileSafely(blobLike as unknown as File)).ok).toBe(false);
    FakeFileReader.mode = "throw";
    expect((await readSubtitleTextFileSafely(blobLike as unknown as File)).ok).toBe(false);

    // 実DOM: handleSubtitleFile 待機中に 2 重 drop 抑止 & projectId 切替で stale 応答破棄
    const { container, root } = installDomHarness();
    let resolveFileText!: (text: string) => void;
    const importSpy = vi.fn(async () => null);
    const studioA = makeMinimalStudio([makeCue()], "proj_A", { importSubtitlesSrt: importSpy });
    const studioB = makeMinimalStudio([makeCue()], "proj_B", { importSubtitlesSrt: importSpy });

    await act(async () => {
      root.render(createElement(SubtitleInspectorTab, { studio: studioA }));
    });
    const dropZone = mustQuery(container, 'section[aria-label="字幕ファイル読み込みエリア"]');
    const slowFile = {
      name: "slow.srt",
      text: () =>
        new Promise<string>((resolve) => {
          resolveFileText = resolve;
        }),
    };
    const textCalls = vi.fn(() => "1\n00:00:00,000 --> 00:00:01,000\nDup");
    await act(async () => {
      fireReactProp(dropZone, "onDrop", {
        dataTransfer: { files: [slowFile] },
      });
      // 読込待機中に 2 回目のドロップ -> batchBusy ロックで text() 自体呼ばれない
      fireReactProp(dropZone, "onDrop", {
        dataTransfer: { files: [{ name: "dup.srt", text: textCalls }] },
      });
    });
    expect(textCalls).not.toHaveBeenCalled();

    // プロジェクト B へ切替後に古い応答が届いても importSubtitlesSrt を呼ばない
    await act(async () => {
      root.render(createElement(SubtitleInspectorTab, { studio: studioB }));
    });
    await act(async () => {
      resolveFileText("1\n00:00:00,000 --> 00:00:02,000\nStale");
      await Promise.resolve();
    });
    expect(importSpy).not.toHaveBeenCalled();

    // 正常読込でバックエンドが null 戻り値なら role="alert" を表示する
    await act(async () => {
      fireReactProp(dropZone, "onDrop", {
        dataTransfer: {
          files: [{ name: "ok.srt", text: async () => "1\n00:00:00,000 --> 00:00:02,000\nHello" }],
        },
      });
    });
    const statusBanner = container.querySelector('[data-testid="subtitle-srt-status"]');
    expect(statusBanner?.getAttribute("role")).toBe("alert");

    await act(async () => {
      root.unmount();
    });
  });

  it("シナリオ 3-1 & 3-2: LutBrowserPanel 実DOM — 破損画像・改名/メモIME/Enter/Esc/LIFO・下書き保護・disabled遮断・書出失敗alert", async () => {
    expect(
      isValidLutPreviewSourceImage({
        width: 4,
        height: 4,
        data: new Uint8ClampedArray(4 * 4 * 4),
      }),
    ).toBe(true);
    expect(
      isValidLutPreviewSourceImage({ width: 0, height: 4, data: new Uint8ClampedArray(0) }),
    ).toBe(false);
    expect(
      isValidLutPreviewSourceImage({
        width: Number.NaN,
        height: 4,
        data: new Uint8ClampedArray(32),
      }),
    ).toBe(false);
    expect(sanitizeLutDownloadFilename("../bad:name*?.cube")).toBe("_bad_name_.cube");
    expect(sanitizeLutDownloadFilename("   ")).toBe("lut.cube");

    const { container, root } = installDomHarness();
    // createImageData が例外を投げる canvas でも落ちない
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        createElement(LutBrowserPanel, {
          selectedLutId: "kodak-2383",
          intensity: 0.8,
          bypassed: false,
          scopeKey: "clip_A",
          sourceImage: { width: 0, height: -1, data: new Uint8ClampedArray(0) },
          onChange,
        }),
      );
    });

    // メモ入力欄フォーカス中に別 LUT へストア更新が起きても編集中下書きが消えない
    const noteInput = mustQuery(container, '[data-testid="lut-note-input"]');
    await act(async () => {
      noteInput.focus();
      setInputValue(noteInput, "編集中メモ下書き");
      lutPresetActions.setUsageNote("teal-orange", "他LUTメモ");
    });
    expect(noteInput.value).toBe("編集中メモ下書き");
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // IME 変換中 Enter / Esc は無視
    await act(async () => {
      fireReactProp(noteInput, "onKeyDown", { key: "Enter", isComposing: true });
      fireReactProp(noteInput, "onKeyDown", { key: "Escape", keyCode: 229 });
    });
    expect(noteInput.value).toBe("編集中メモ下書き");

    // 非変換 Esc で下書き破棄 + Escape 登録解除
    await act(async () => {
      fireReactProp(noteInput, "onKeyDown", { key: "Escape" });
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(noteInput.value).toBe("");

    // BLOCKING-2 回帰: note フォーカス中に selectedLutId=null で入力欄がアンマウントされても Escape 残留しない
    await act(async () => {
      noteInput.focus();
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      root.render(
        createElement(LutBrowserPanel, {
          selectedLutId: null,
          intensity: 0.8,
          bypassed: false,
          scopeKey: "clip_A",
          onChange,
        }),
      );
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(isStudioBlockingModalOpen({ exportModalOpen: false })).toBe(false);

    // BLOCKING-5 & disabled 化: disabled={true} 時は全操作要素に disabled がありクリックも遮断される
    await act(async () => {
      root.render(
        createElement(LutBrowserPanel, {
          selectedLutId: "kodak-2383",
          intensity: 0.8,
          bypassed: false,
          disabled: true,
          scopeKey: "clip_A",
          onChange,
        }),
      );
    });
    const favBtn = container.querySelector('[data-testid="lut-fav-kodak-2383"]');
    const colBtn = container.querySelector('[data-testid="lut-collection-toggle-btn"]');
    expect(favBtn?.disabled).toBe(true);
    expect(colBtn?.disabled).toBe(true);
    await act(async () => {
      colBtn?.click();
    });
    expect(container.querySelector('[data-testid="lut-collection-panel"]')).toBeNull();

    // 書出失敗時は role="alert" を出し、成功通知は残さない
    await act(async () => {
      root.render(
        createElement(LutBrowserPanel, {
          selectedLutId: "kodak-2383",
          intensity: 0.8,
          bypassed: false,
          disabled: false,
          scopeKey: "clip_B",
          onChange,
        }),
      );
    });
    const origUrl = globalThis.URL;
    vi.stubGlobal("URL", { ...origUrl, createObjectURL: undefined });
    const exportBtn = container.querySelector('[data-testid="lut-export-button"]');
    await act(async () => {
      exportBtn?.click();
    });
    expect(container.querySelector('[data-testid="lut-import-error"]')?.getAttribute("role")).toBe(
      "alert",
    );
    expect(container.querySelector('[data-testid="lut-export-notice"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  it("シナリオ 4-1: 両ファイルのテーマ視認性・固定色・10px未満文字・currentTarget 同期確保・dist/assets非依存の規約", () => {
    for (const [label, filePath] of [
      ["SubtitleInspectorTab.tsx", SUBTITLE_SRC_PATH],
      ["LutBrowserPanel.tsx", LUT_SRC_PATH],
    ] as const) {
      const src = readFileSync(filePath, "utf8");
      expect(src, `${label} hover:brightness-110`).not.toContain("hover:brightness-110");
      expect(src, `${label} hover:text-[var(--status-danger)]`).not.toContain(
        "hover:text-[var(--status-danger)]",
      );
      expect(src, `${label} rgba(`).not.toMatch(/rgba\(/);
      expect(src, `${label} text-[<10px]`).not.toMatch(/text-\[(?:[0-9]|10\.5)px\]/);
      expect(src, `${label} disabled:opacity-<100`).not.toMatch(
        /disabled:opacity-(?:[0-9]|[1-9][0-9])\b/,
      );
      expect(src, `${label} var(--...)/alpha`).not.toMatch(/var\(--[a-z0-9-]+\)\]\/[0-9]{2,3}\b/);
      expect(src, `${label} must not rely on dist/assets`).not.toContain("dist/assets");
      expect(src, `${label} event.target.value = ""`).not.toMatch(/event\.target\.value\s*=\s*""/);
    }

    // LIFO smoke sanity
    expect(isImeComposingStudioKey({ key: "Enter", keyCode: 229 })).toBe(true);
    const seen: string[] = [];
    const u1 = registerModalEscapeHandler(() => seen.push("m1"));
    const u2 = registerModalEscapeHandler(() => seen.push("m2"));
    expect(invokeTopModalEscapeHandler()).toBe(true);
    expect(seen).toEqual(["m2"]);
    u2();
    u1();
    expect(isStudioBlockingModalOpen({ exportModalOpen: false })).toBe(false);
  });
});
