import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { JapaneseTypographyStudioPanel } from "../features/photo/JapaneseTypographyStudioPanel";
import {
  applyTypographyPreset,
  createDefaultTypographyConfig,
  exportTypographyCsv,
  exportTypographyHtmlRuby,
  exportTypographyMarkdown,
  exportTypographyPackJson,
  exportTypographySvg,
  importTypographyPackJson,
  JTYPO_CSV_BOM,
  JTYPO_KINSOKU_HEAD_CHARS,
  JTYPO_KINSOKU_TAIL_CHARS,
  JTYPO_MAX_IMPORT_BYTES,
  JTYPO_MAX_JSON_DEPTH,
  JTYPO_MAX_JSON_NODES,
  JTYPO_MAX_STORAGE_BYTES,
  JTYPO_MAX_STORAGE_NODES,
  JTYPO_PRESETS,
  layoutJapaneseTypography,
  parseJapaneseRubyText,
  redactLocalPathsSinglePass,
  scanStrictJsonText,
} from "../features/photo/japaneseTypographyEngine";
import {
  getJapaneseTypographyProjectSnapshot,
  hydrateJapaneseTypographyFromStorage,
  JTYPO_DEFAULT_PROJECT_ID,
  JTYPO_STORAGE_KEY,
  japaneseTypographyActions,
  resetJapaneseTypographyStoreForTest,
} from "../features/photo/japaneseTypographyStore";
import { TextWarpTelopPanel } from "../features/photo/TextWarpTelopPanel";
import { createDefaultTextWarpTelopConfig } from "../features/photo/textWarpTelopEngine";

// ---------------------------------------------------------------------------
// Zero-dependency MiniDoc / MiniElement harness (runs real React 19 createRoot)
// ---------------------------------------------------------------------------

class MiniNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: MiniDoc | null;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  constructor(nodeType: number, nodeName: string, ownerDocument: MiniDoc | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
  }
  get isConnected(): boolean {
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur === this.ownerDocument?.body || cur === this.ownerDocument?.documentElement) {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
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
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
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
  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(new MiniText(String(v), this.ownerDocument));
    }
  }
  addEventListener(_type: string, _fn: (evt: unknown) => void) {}
  removeEventListener(_type: string, _fn: (evt: unknown) => void) {}
  contains(node: MiniNode | null): boolean {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(text: string, ownerDocument: MiniDoc) {
    super(3, "#text", ownerDocument);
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

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  defaultValue = "";
  checked = false;
  disabled = false;
  open = false;
  type = "";
  name = "";
  href = "";
  download = "";
  selectionStart: number | null = 0;
  selectionEnd: number | null = 0;
  onclickCount = 0;
  files: unknown[] | null = null;
  listeners = new Map<string, Array<(evt: unknown) => void>>();
  constructor(tagName: string, ownerDocument: MiniDoc, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = ns.includes("svg") ? tagName : tagName.toUpperCase();
    this.namespaceURI = ns;
  }
  get nodeNameUpper(): string {
    return this.tagName.toUpperCase();
  }
  get localName(): string {
    return this.tagName.toLowerCase();
  }
  get options(): MiniElement[] {
    return this.findAll((el) => el.localName === "option");
  }
  get selected(): boolean {
    return this.hasAttribute("selected");
  }
  get className(): string {
    return this.attrs.get("class") ?? "";
  }
  set className(v: string) {
    this.attrs.set("class", String(v));
  }
  setAttribute(name: string, val: string) {
    const s = String(val);
    this.attrs.set(name, s);
    if (name === "value") this.value = s;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
    if (name === "open") this.open = true;
    if (name === "type") this.type = s;
    if (name === "href") this.href = s;
    if (name === "download") this.download = s;
  }
  setAttributeNS(_ns: string | null, name: string, val: string) {
    this.setAttribute(name, val);
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
    if (name === "open") this.open = false;
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  addEventListener(type: string, fn: (evt: unknown) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (evt: unknown) => void) {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  dispatchEvent(evt: {
    type: string;
    target?: unknown;
    currentTarget?: unknown;
    bubbles?: boolean;
    cancelable?: boolean;
    defaultPrevented?: boolean;
    preventDefault?: () => void;
    stopPropagation?: () => void;
    [k: string]: unknown;
  }): boolean {
    evt.target = evt.target ?? this;
    let stopped = false;
    evt.stopPropagation = () => {
      stopped = true;
    };
    const origPrevent = evt.preventDefault;
    evt.preventDefault = () => {
      evt.defaultPrevented = true;
      origPrevent?.();
    };
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur instanceof MiniElement) {
        evt.currentTarget = cur;
        const fns = cur.listeners.get(evt.type);
        if (fns) {
          for (const fn of [...fns]) fn(evt);
        }
      }
      if (stopped || evt.bubbles === false) break;
      cur = cur.parentNode;
    }
    return !evt.defaultPrevented;
  }
  click() {
    this.onclickCount += 1;
    this.ownerDocument?.clickedElements.push(this);
    const handler = getReactProps(this).onClick;
    if (typeof handler === "function" && !this.disabled) {
      handler({
        type: "click",
        target: this,
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {},
      });
    }
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument?.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
  findAll(pred: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      if (node instanceof MiniElement) {
        if (pred(node)) out.push(node);
        for (const c of node.childNodes) walk(c);
      }
    };
    for (const c of this.childNodes) walk(c);
    return out;
  }
  findByTestId(testId: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === testId)[0] ?? null;
  }
  findAllByTestId(testId: string): MiniElement[] {
    return this.findAll((el) => el.getAttribute("data-testid") === testId);
  }
  findAllByRole(role: string): MiniElement[] {
    return this.findAll((el) => el.getAttribute("role") === role);
  }
}

class MiniDoc extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown = null;
  clickedElements: MiniElement[] = [];
  windowListeners = new Map<string, Array<(evt: unknown) => void>>();
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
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
    const t = new MiniText(text, this);
    t.nodeType = 8;
    t.nodeName = "#comment";
    return t;
  }
  getElementById(id: string): MiniElement | null {
    return this.body.findAll((el) => el.getAttribute("id") === id)[0] ?? null;
  }
  querySelectorAll(selector: string): MiniElement[] {
    if (selector.startsWith("[data-testid=")) {
      const m = selector.match(/\[data-testid="([^"]+)"\]/);
      return m ? this.body.findAllByTestId(m[1]) : [];
    }
    if (selector === '[role="alert"]') return this.body.findAllByRole("alert");
    return [];
  }
}

function getReactProps(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return ((el as unknown as Record<string, unknown>)[key] as Record<string, unknown>) ?? {};
}

class MemoryStorage {
  map = new Map<string, string>();
  failSet = false;
  failGet = false;
  corruptReadback = false;
  getItem(k: string): string | null {
    if (this.failGet) throw new Error("storage read failure");
    return this.map.has(k) ? (this.map.get(k) ?? null) : null;
  }
  setItem(k: string, v: string): void {
    if (this.failSet) throw new Error("QuotaExceededError");
    this.map.set(k, this.corruptReadback ? `${v}!corrupted` : v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

interface FakeReaderInstance {
  readyState: number;
  result: unknown;
  aborted: boolean;
  readStartedWith: unknown;
  onload: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onabort: ((ev: unknown) => void) | null;
  abort: () => void;
  readAsText: (file: unknown, encoding?: string) => void;
}

class Harness {
  doc = new MiniDoc();
  container: MiniElement;
  root: Root | null = null;
  winKeydownCount = 0;
  readers: FakeReaderInstance[] = [];
  prevDoc: unknown;
  prevWin: unknown;
  prevAct: unknown;
  prevStorage: unknown;
  prevFileReader: unknown;
  prevCreateObjectURL: unknown;
  prevRevokeObjectURL: unknown;
  storage = new MemoryStorage();

  constructor() {
    this.container = this.doc.createElement("div");
    this.doc.body.appendChild(this.container);
    this.prevDoc = (globalThis as Record<string, unknown>).document;
    this.prevWin = (globalThis as Record<string, unknown>).window;
    this.prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    this.prevStorage = (globalThis as Record<string, unknown>).localStorage;
    this.prevFileReader = (globalThis as Record<string, unknown>).FileReader;
    this.prevCreateObjectURL = (URL as unknown as Record<string, unknown>).createObjectURL;
    this.prevRevokeObjectURL = (URL as unknown as Record<string, unknown>).revokeObjectURL;

    const self = this;
    const winObj = {
      document: this.doc,
      navigator: { clipboard: { writeText: vi.fn(async () => {}) } },
      localStorage: this.storage,
      addEventListener: (type: string, fn: (evt: unknown) => void) => {
        if (type === "keydown") self.winKeydownCount += 1;
        const arr = self.doc.windowListeners.get(type) ?? [];
        arr.push(fn);
        self.doc.windowListeners.set(type, arr);
      },
      removeEventListener: (type: string, fn: (evt: unknown) => void) => {
        const arr = self.doc.windowListeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      HTMLElement: MiniElement,
      HTMLInputElement: MiniElement,
      HTMLTextAreaElement: MiniElement,
      HTMLSelectElement: MiniElement,
      HTMLButtonElement: MiniElement,
      HTMLIFrameElement: class MiniIFrameElement {},
      Element: MiniElement,
      Node: MiniNode,
      SVGElement: MiniElement,
      ShadowRoot: class MiniShadowRoot {},
      getComputedStyle: () => ({}),
    };
    this.doc.defaultView = winObj;

    const FakeFileReader = function (this: FakeReaderInstance) {
      this.readyState = 0;
      this.result = null;
      this.aborted = false;
      this.readStartedWith = null;
      this.onload = null;
      this.onerror = null;
      this.onabort = null;
      this.readAsText = (file: unknown) => {
        this.readyState = 1;
        this.readStartedWith = file;
      };
      this.abort = () => {
        this.aborted = true;
        this.readyState = 2;
        this.onabort?.({ type: "abort" });
      };
      self.readers.push(this);
    };

    Object.defineProperty(globalThis, "document", { value: this.doc, configurable: true });
    Object.defineProperty(globalThis, "window", { value: winObj, configurable: true });
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      value: true,
      configurable: true,
    });
    Object.defineProperty(globalThis, "localStorage", { value: this.storage, configurable: true });
    Object.defineProperty(globalThis, "FileReader", { value: FakeFileReader, configurable: true });
    Object.defineProperty(globalThis, "Element", { value: MiniElement, configurable: true });
    Object.defineProperty(globalThis, "Node", { value: MiniNode, configurable: true });
    Object.defineProperty(globalThis, "HTMLElement", { value: MiniElement, configurable: true });
    Object.defineProperty(globalThis, "SVGElement", { value: MiniElement, configurable: true });
  }

  async render(el: ReactElement) {
    await act(async () => {
      if (!this.root) {
        this.root = createRoot(this.container as unknown as HTMLElement);
      }
      this.root.render(el);
    });
  }

  async unmount() {
    await act(async () => {
      this.root?.unmount();
      this.root = null;
    });
  }

  dispose() {
    if (this.root) {
      this.root.unmount();
      this.root = null;
    }
    const restore = (k: string, v: unknown) => {
      if (v === undefined) {
        delete (globalThis as Record<string, unknown>)[k];
      } else {
        Object.defineProperty(globalThis, k, { value: v, configurable: true });
      }
    };
    restore("document", this.prevDoc);
    restore("window", this.prevWin);
    restore("IS_REACT_ACT_ENVIRONMENT", this.prevAct);
    restore("localStorage", this.prevStorage);
    restore("FileReader", this.prevFileReader);
    Object.defineProperty(URL, "createObjectURL", {
      value: this.prevCreateObjectURL,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: this.prevRevokeObjectURL,
      configurable: true,
      writable: true,
    });
  }
}

async function fireClick(el: MiniElement) {
  await act(async () => {
    const props = getReactProps(el);
    if (typeof props.onClick === "function" && !el.disabled) {
      props.onClick({
        type: "click",
        target: el,
        currentTarget: el,
        preventDefault() {},
        stopPropagation() {},
      });
    }
  });
}

async function fireChange(el: MiniElement, value: string) {
  await act(async () => {
    el.value = value;
    const props = getReactProps(el);
    if (typeof props.onChange === "function") {
      props.onChange({
        type: "change",
        target: el,
        currentTarget: el,
        preventDefault() {},
        stopPropagation() {},
      });
    }
  });
}

async function fireKeyDown(
  el: MiniElement,
  init: {
    key: string;
    isComposing?: boolean;
    keyCode?: number;
    repeat?: boolean;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
  },
) {
  let defaultPrevented = false;
  let stopped = false;
  await act(async () => {
    const props = getReactProps(el);
    if (typeof props.onKeyDown === "function") {
      props.onKeyDown({
        type: "keydown",
        key: init.key,
        repeat: Boolean(init.repeat),
        altKey: Boolean(init.altKey),
        ctrlKey: Boolean(init.ctrlKey),
        metaKey: Boolean(init.metaKey),
        shiftKey: Boolean(init.shiftKey),
        isComposing: Boolean(init.isComposing),
        keyCode: init.keyCode ?? 0,
        nativeEvent: {
          isComposing: Boolean(init.isComposing),
          keyCode: init.keyCode ?? 0,
        },
        target: el,
        currentTarget: el,
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
      });
    }
  });
  return { defaultPrevented, stopped };
}

describe("Issue #1301 日本語縦書き・ルビ・縦中横・約物詰め・JIS 禁則処理タイポグラフィ組版スタジオ", () => {
  let harness: Harness;

  beforeEach(() => {
    harness = new Harness();
    resetJapaneseTypographyStoreForTest();
  });

  afterEach(async () => {
    await harness.unmount();
    harness.dispose();
    resetJapaneseTypographyStoreForTest();
    vi.restoreAllMocks();
  });

  it("シナリオ 1: 縦書き約物回転・ルビ記法（明示/簡易/mono/group/異常退避）・縦中横・約物詰め・JIS 禁則・6 種プリセット・SVG/HTML", () => {
    // 6 distinct presets
    expect(JTYPO_PRESETS).toHaveLength(6);
    const serialized = new Set(
      JTYPO_PRESETS.map((p) => JSON.stringify(applyTypographyPreset(p.id))),
    );
    expect(serialized.size).toBe(6);

    // Kinsoku tail matches open brackets exactly
    expect(JTYPO_KINSOKU_TAIL_CHARS).toContain("〈");
    expect(JTYPO_KINSOKU_TAIL_CHARS).toContain("《");
    expect(JTYPO_KINSOKU_TAIL_CHARS).toContain("【");
    expect(JTYPO_KINSOKU_HEAD_CHARS).toContain("。");
    expect(JTYPO_KINSOKU_HEAD_CHARS).toContain("っ");

    // Explicit + simple ruby + malformed ruby cases
    const sample =
      "｜新世代《しんせだい》の東京《とうきょう》\n｜空ルビ《》と｜《親なし》とネスト《外《内》》\n未閉じ《abc\n次行｜再生《さいせい》";
    const groupRes = parseJapaneseRubyText(sample, "group");
    const monoRes = parseJapaneseRubyText(sample, "mono");
    expect(groupRes.rubyCount).toBe(3); // 新世代, 東京, 再生 only
    expect(groupRes.warnings.length).toBeGreaterThanOrEqual(4);
    expect(monoRes.tokens.some((t) => t.kind === "ruby" && t.base.length === 1)).toBe(true);
    expect(groupRes.tokens.some((t) => t.kind === "ruby" && t.base === "新世代")).toBe(true);

    // Unclosed ruby followed by valid explicit/simple ruby on the SAME line must not swallow it
    const sameLine1 = parseJapaneseRubyText("未閉じ《abc｜正規《せいき》", "group");
    expect(sameLine1.rubyCount).toBe(1);
    expect(sameLine1.warnings.map((w) => w.code)).toContain("unclosed_ruby");
    const sameLine2 = parseJapaneseRubyText("｜未閉じ《abc｜正規《せいき》", "group");
    expect(sameLine2.rubyCount).toBe(1);
    expect(sameLine2.warnings.map((w) => w.code)).toContain("unclosed_ruby");
    const sameLine3 = parseJapaneseRubyText("未閉じ《abc 漢字《かんじ》", "group");
    expect(sameLine3.rubyCount).toBe(1);
    expect(sameLine3.warnings.map((w) => w.code)).toContain("unclosed_ruby");

    // Short mono-ruby allocates from leading base characters
    const shortMono = parseJapaneseRubyText("｜漢字語《か》", "mono");
    const shortRubyTokens = shortMono.tokens.filter((t) => t.kind === "ruby");
    expect(shortRubyTokens).toHaveLength(3);
    expect(shortRubyTokens.map((t) => t.ruby)).toEqual(["か", "", ""]);

    // Tate-chu-yoko auto & explicit + horizontal mode disables it
    const tcyCfg = {
      ...createDefaultTypographyConfig(),
      text: "第12話!! 2026年 〖24〗 〖〗 〖1234〗 〖漢字〗 「縦書—…」",
      writingMode: "vertical-rl" as const,
      tateChuYokoEnabled: true,
      tateChuYokoMaxDigits: 2 as const,
      yakumonoTightenPct: 80,
      kinsokuMode: "push" as const,
      maxCharsPerLine: 6,
    };
    const vLayout = layoutJapaneseTypography(tcyCfg);
    expect(vLayout.metrics.tcyCount).toBe(3); // 12, !!, 24 (2026 skipped)
    expect(vLayout.metrics.warningCount).toBe(3); // 〖〗, 〖1234〗, 〖漢字〗
    expect(vLayout.glyphs.some((g) => g.glyph === "「" && g.rotationDeg === 90)).toBe(true);
    expect(vLayout.glyphs.some((g) => g.glyph === "—" && g.rotationDeg === 90)).toBe(true);
    expect(vLayout.metrics.yakumonoTightenCount).toBeGreaterThan(0);

    const hLayout = layoutJapaneseTypography({
      ...tcyCfg,
      writingMode: "horizontal-tb",
    });
    expect(hLayout.metrics.tcyCount).toBe(0);
    expect(hLayout.renderedPlainText).toContain("24");
    expect(hLayout.glyphs.every((g) => g.rotationDeg === 0)).toBe(true);

    // Yakumono 0% => 0 tighten count, kinsoku off => 0 adjustments
    const zeroCfg = {
      ...createDefaultTypographyConfig(),
      text: "「あああ。」『いいい』、えええ。",
      yakumonoTightenPct: 0,
      kinsokuMode: "off" as const,
      maxCharsPerLine: 4,
    };
    const zLayout = layoutJapaneseTypography(zeroCfg);
    expect(zLayout.metrics.yakumonoTightenCount).toBe(0);
    expect(zLayout.metrics.kinsokuAdjustmentCount).toBe(0);

    // Hang mode: only punctuation/close brackets hang, small kana pushes, no chars lost, viewBox valid
    const hangCfg = {
      ...createDefaultTypographyConfig(),
      text: "あいうえ。かきくけっさしすせ」",
      maxCharsPerLine: 4,
      kinsokuMode: "hang" as const,
      showGuides: true,
    };
    const hangLayout = layoutJapaneseTypography(hangCfg);
    expect(hangLayout.metrics.kinsokuAdjustmentCount).toBeGreaterThan(0);
    expect(hangLayout.glyphs.some((g) => g.isHung && g.glyph === "。")).toBe(true);
    expect(hangLayout.glyphs.every((g) => !(g.isHung && g.glyph === "っ"))).toBe(true);
    expect(hangLayout.renderedPlainText.replace(/\n/g, "")).toBe("あいうえ。かきくけっさしすせ」");
    expect(hangLayout.viewBox.width).toBeGreaterThan(0);
    expect(hangLayout.viewBox.height).toBeGreaterThan(0);

    // SVG & HTML-Ruby XSS safety + invalid color fallback
    const xssCfg = {
      ...createDefaultTypographyConfig(),
      text: '<script>alert("x")</script>｜漢字《<img onerror=1>》｜未閉じ《bad',
      label: "<b>bad</b>",
      foregroundColor: "javascript:alert(1)",
      accentColor: "#ff5500",
      backgroundColor: "#112233",
      showGuides: true,
    };
    const svg = exportTypographySvg(xssCfg);
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;b&gt;bad&lt;/b&gt;");
    expect(svg).toContain(">&lt;</text>");
    expect(svg).not.toContain("javascript:");
    expect(svg).toContain('data-guide="ruby"');
    const html = exportTypographyHtmlRuby(xssCfg);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).toContain("<ruby>");
    expect(html).toContain("&lt;img onerror=1&gt;");
    expect(html).not.toContain("<ruby>未閉じ");

    // Non-finite ruby ratio / offset must never leak NaN or Infinity into layout / SVG / HTML
    const nonFiniteCfg = {
      ...createDefaultTypographyConfig(),
      rubySizeRatioPct: Number.NaN,
      rubyOffsetPx: Number.POSITIVE_INFINITY,
      lineHeightRatio: Number.NaN,
      trackingEm: Number.NEGATIVE_INFINITY,
    };
    const nfLayout = layoutJapaneseTypography(nonFiniteCfg);
    expect(Number.isFinite(nfLayout.viewBox.width)).toBe(true);
    expect(Number.isFinite(nfLayout.viewBox.height)).toBe(true);
    expect(exportTypographySvg(nonFiniteCfg)).not.toMatch(/NaN|Infinity/);
    expect(exportTypographyHtmlRuby(nonFiniteCfg)).not.toMatch(/NaN|Infinity/);
  });

  it("シナリオ 2: 作品分離・toString/汚染キー防御・未ハイドレート保護・50段Undo/Redo・3点ロールバック・単一/合算上限・隔離保持", () => {
    // Prototype-named projectId ("toString") isolation
    const rToStr = japaneseTypographyActions.updateConfig("toString", {
      ...createDefaultTypographyConfig(),
      text: "toString作品",
    });
    expect(rToStr.ok).toBe(true);
    expect(getJapaneseTypographyProjectSnapshot("toString").config.text).toBe("toString作品");
    expect(getJapaneseTypographyProjectSnapshot("other").config.text).not.toBe("toString作品");

    // Unknown key snapshot stability
    const s1 = getJapaneseTypographyProjectSnapshot("unknown_key_a");
    const s2 = getJapaneseTypographyProjectSnapshot("unknown_key_a");
    expect(s1).toBe(s2);

    // 50-step Undo/Redo cap & same-preset no-op
    const baseCfg = applyTypographyPreset("anime_title");
    japaneseTypographyActions.updateConfig("proj_undo", baseCfg);
    const histBeforeSame = getJapaneseTypographyProjectSnapshot("proj_undo").undoCount;
    const sameRes = japaneseTypographyActions.applyPreset("proj_undo", "anime_title");
    expect(sameRes.ok).toBe(true);
    const histAfterSame = getJapaneseTypographyProjectSnapshot("proj_undo").undoCount;
    expect(histAfterSame).toBe(histBeforeSame);
    for (let i = 1; i <= 55; i += 1) {
      japaneseTypographyActions.updateConfig("proj_undo", {
        ...baseCfg,
        text: `第${i}稿`,
      });
    }
    expect(getJapaneseTypographyProjectSnapshot("proj_undo").undoCount).toBe(50);
    expect(histAfterSame).toBeGreaterThanOrEqual(1);
    japaneseTypographyActions.undo("proj_undo");
    expect(getJapaneseTypographyProjectSnapshot("proj_undo").config.text).toBe("第54稿");
    japaneseTypographyActions.redo("proj_undo");
    expect(getJapaneseTypographyProjectSnapshot("proj_undo").config.text).toBe("第55稿");

    // 3-point rollback when setItem fails (prevReadOk=true, prev exists)
    const beforeFail = harness.storage.getItem(JTYPO_STORAGE_KEY);
    harness.storage.failSet = true;
    const failRes = japaneseTypographyActions.updateConfig("proj_undo", {
      ...baseCfg,
      text: "失敗書込",
    });
    expect(failRes.ok).toBe(false);
    expect(getJapaneseTypographyProjectSnapshot("proj_undo").config.text).toBe("第55稿");
    expect(harness.storage.getItem(JTYPO_STORAGE_KEY)).toBe(beforeFail);
    harness.storage.failSet = false;

    // Corrupted raw data preservation on top-level parse failure (no overwrite/remove)
    resetJapaneseTypographyStoreForTest();
    const corruptRaw = '{"schema":"broken", bad json';
    harness.storage.map.set(JTYPO_STORAGE_KEY, corruptRaw);
    hydrateJapaneseTypographyFromStorage();
    const afterCorruptSave = japaneseTypographyActions.updateConfig("p1", {
      ...baseCfg,
      text: "上書き禁止",
    });
    expect(afterCorruptSave.ok).toBe(false);
    expect(harness.storage.map.get(JTYPO_STORAGE_KEY)).toBe(corruptRaw);

    // 3-point rollback when prevReadOk=true and prev raw is null (must removeItem)
    resetJapaneseTypographyStoreForTest();
    harness.storage.map.clear();
    harness.storage.corruptReadback = true;
    const nullRb = japaneseTypographyActions.updateConfig("fresh", {
      ...baseCfg,
      text: "読戻不一致",
    });
    expect(nullRb.ok).toBe(false);
    expect(harness.storage.map.has(JTYPO_STORAGE_KEY)).toBe(false);
    harness.storage.corruptReadback = false;

    // Per-project quarantine isolation + preserve marker while saving another project + explicit clear
    resetJapaneseTypographyStoreForTest();
    const qStorage = JSON.stringify({
      schema: "shitateya.japaneseTypographyStorage.v1",
      projects: {
        badProj: { broken: 123, label: "壊れた作品" },
        goodProj: {
          config: createDefaultTypographyConfig(),
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
      },
    });
    harness.storage.map.set(JTYPO_STORAGE_KEY, qStorage);
    hydrateJapaneseTypographyFromStorage();
    expect(getJapaneseTypographyProjectSnapshot("badProj").quarantined).toBe(true);
    expect(
      japaneseTypographyActions.updateConfig("badProj", {
        ...baseCfg,
        text: "隔離中書込不可",
      }).ok,
    ).toBe(false);
    // Saving goodProj keeps badProj __quarantined marker intact
    expect(
      japaneseTypographyActions.updateConfig("goodProj", {
        ...baseCfg,
        text: "健全作品更新",
      }).ok,
    ).toBe(true);
    const savedObj = JSON.parse(harness.storage.map.get(JTYPO_STORAGE_KEY) ?? "{}");
    expect(savedObj.projects.badProj.__quarantined).toBe(true);
    expect(savedObj.projects.badProj.raw.broken).toBe(123);
    // Explicit clear lifts quarantine
    expect(japaneseTypographyActions.clearProjectQuarantine("badProj").ok).toBe(true);
    expect(getJapaneseTypographyProjectSnapshot("badProj").quarantined).toBe(false);

    // Single pack vs storage scan limits & strict JSON checks
    expect(
      scanStrictJsonText('{"a":{"b":1}}', {
        maxBytes: JTYPO_MAX_IMPORT_BYTES,
        maxNodes: JTYPO_MAX_JSON_NODES,
        maxDepth: 2,
      }).ok,
    ).toBe(true);
    expect(
      scanStrictJsonText('{"a":{"b":{"c":1}}}', {
        maxBytes: JTYPO_MAX_IMPORT_BYTES,
        maxNodes: JTYPO_MAX_JSON_NODES,
        maxDepth: 2,
      }).ok,
    ).toBe(false);
    expect(
      scanStrictJsonText('{"\\u005f\\u005fproto__":{}}', {
        maxBytes: JTYPO_MAX_IMPORT_BYTES,
        maxNodes: JTYPO_MAX_JSON_NODES,
        maxDepth: JTYPO_MAX_JSON_DEPTH,
      }).ok,
    ).toBe(false);
    expect(
      scanStrictJsonText('{"a":1,"\\u0061":2}', {
        maxBytes: JTYPO_MAX_IMPORT_BYTES,
        maxNodes: JTYPO_MAX_JSON_NODES,
        maxDepth: JTYPO_MAX_JSON_DEPTH,
      }).ok,
    ).toBe(false);
    expect(
      scanStrictJsonText('{"__quarantined":true}', {
        maxBytes: JTYPO_MAX_IMPORT_BYTES,
        maxNodes: JTYPO_MAX_JSON_NODES,
        maxDepth: JTYPO_MAX_JSON_DEPTH,
        rejectQuarantined: true,
      }).ok,
    ).toBe(false);
    // Values containing "__proto__" / "__quarantined" and valid emoji surrogate pairs are allowed!
    const valueSafePack = exportTypographyPackJson({
      ...createDefaultTypographyConfig(),
      text: "値内 __proto__ と __quarantined と 😀",
      label: "prototype",
    });
    expect(importTypographyPackJson(valueSafePack).ok).toBe(true);
    // Unclosed / trailing comma / trailing garbage / lone surrogate
    expect(
      scanStrictJsonText('{"a":1,}', {
        maxBytes: JTYPO_MAX_IMPORT_BYTES,
        maxNodes: JTYPO_MAX_JSON_NODES,
        maxDepth: JTYPO_MAX_JSON_DEPTH,
      }).ok,
    ).toBe(false);
    expect(
      scanStrictJsonText('{"a":"\\uD800"}', {
        maxBytes: JTYPO_MAX_IMPORT_BYTES,
        maxNodes: JTYPO_MAX_JSON_NODES,
        maxDepth: JTYPO_MAX_JSON_DEPTH,
      }).ok,
    ).toBe(false);
    expect(JTYPO_MAX_STORAGE_BYTES).toBe(4 * 1024 * 1024);
    expect(JTYPO_MAX_STORAGE_NODES).toBe(100_000);
    expect(JTYPO_DEFAULT_PROJECT_ID).toBe("__default__");
  });

  it("シナリオ 3: CSV / Markdown 書き出し防御（単一BOM・不可視先頭数式無害化・負数維持・パス除去・危険スキーム遮断・NaNゼロ）", () => {
    const trickyCfg = {
      ...createDefaultTypographyConfig(),
      text: "\u3000=CMD|' /C calc'!A0 file:///Users/alice/project v1.0 https://example.com v1.0 1/2",
      label:
        "ja\uFEFFvascript:alert(1) [x](javascript:alert(2)) java\tscript:x data:text/html,1 vbscript:1\n改行テスト",
      rubyOffsetPx: -8,
    };

    // Single pass path redaction
    const redacted = redactLocalPathsSinglePass(
      "file:///Users/alice/project v1.0 /home/bob/work C:\\Users\\dev\\a.psd https://example.com/a v1.0 1/2",
    );
    expect(redacted).not.toContain("/Users/alice/project");
    expect(redacted).not.toContain("/home/bob");
    expect(redacted).not.toContain("C:\\Users\\dev");
    expect(redacted).toContain("https://example.com/a");
    expect(redacted).toContain("v1.0");
    expect(redacted).toContain("1/2");
    expect(redactLocalPathsSinglePass("https://example.com/foo-/Users/alice")).toBe(
      "https://example.com/foo-/Users/alice",
    );

    // CSV: single leading BOM, formula neutralized, negative number kept raw, local paths removed
    const csv = exportTypographyCsv(trickyCfg);
    expect(csv.startsWith(JTYPO_CSV_BOM)).toBe(true);
    expect(csv.slice(1).includes(JTYPO_CSV_BOM)).toBe(false);
    expect(csv).toContain("'\u3000=CMD");
    expect(csv).toContain(",-8,");
    expect(csv).not.toContain("file:///Users/alice");
    expect(csv).toContain("https://example.com");

    // Markdown: dangerous schemes blocked (raw & BOM/tab mixed), paths redacted, no NaN
    const md = exportTypographyMarkdown(trickyCfg);
    expect(md).not.toMatch(/javascript:/i);
    expect(md).not.toMatch(/java\s*script:/i);
    expect(md).not.toMatch(/vbscript:/i);
    expect(md).not.toMatch(/data:/i);
    expect(md).not.toContain("file:///Users/alice");
    expect(md).not.toContain("NaN");
    expect(md).toContain("v1.0");
  });

  it("シナリオ 4: 実 DOM React 19 <StrictMode> 操作・単一リセット契約・単一 role=alert・LIFO Escape・FileReader 競合・blob 例外回収・テーマ規約", async () => {
    // Static theme/convention checks for new TSX
    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/features/photo/JapaneseTypographyStudioPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).not.toContain("truncate");
    expect(panelSrc).not.toMatch(/maxLength\s*=/);
    expect(panelSrc).not.toMatch(/text-\[(?:[0-9](?:\.[0-9]+)?px)\]/);
    expect(panelSrc).not.toMatch(/text-\[[0-9]+\.[0-9]+px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelSrc).not.toMatch(/(?:bg|border|text)-(?:white|black)\b/);
    expect(panelSrc).not.toMatch(/rgba\(/);
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toContain('window.addEventListener("keydown"');
    expect(panelSrc).toContain("break-words");
    expect(panelSrc).toContain("useId()");
    expect(panelSrc).not.toMatch(/>\s*リセット\s*</);

    // Mount inside TextWarpTelopPanel with StrictMode
    await harness.render(
      createElement(
        StrictMode,
        null,
        createElement(TextWarpTelopPanel, {
          config: createDefaultTextWarpTelopConfig(),
          scopeKey: "proj_dom_1",
          onChange: () => {},
        }),
      ),
    );
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(harness.winKeydownCount).toBe(0);

    // Open studio toggle
    const mustFind = (id: string): MiniElement => {
      const el = harness.container.findByTestId(id);
      if (!el) throw new Error(`Missing testid: ${id}`);
      return el;
    };
    const toggle = mustFind("jtypo-studio-toggle-btn");
    await fireClick(toggle);

    // Verify only 1 ">リセット<" button exists across the entire TextWarpTelopPanel
    const resetButtons = harness.container.findAll(
      (el) => el.localName === "button" && el.textContent.trim() === "リセット",
    );
    expect(resetButtons).toHaveLength(1);

    // Apply preset and verify SVG + metrics update + guide toggle reflects in SVG
    const animePresetBtn = mustFind("jtypo-preset-anime_title");
    await fireClick(animePresetBtn);
    const metricsText = harness.container.findByTestId("jtypo-metrics-card")?.textContent ?? "";
    expect(metricsText).toContain("行数");
    expect(metricsText).toContain("文字数");
    const guideBtn = mustFind("jtypo-guide-toggle-btn");
    expect(guideBtn.getAttribute("aria-pressed")).toBe("true");
    expect(
      harness.container
        .findByTestId("jtypo-svg-preview")
        ?.findAll((e) => e.getAttribute("data-guide") !== null).length,
    ).toBeGreaterThan(0);
    await fireClick(guideBtn);
    expect(guideBtn.getAttribute("aria-pressed")).toBe("false");

    // Out-of-range numeric sets aria-invalid="true"
    const ratioInput = mustFind("jtypo-ruby-ratio-number");
    await fireChange(ratioInput, "99");
    expect(ratioInput.getAttribute("aria-invalid")).toBe("true");

    // Temporary empty textarea is safe (no corruption / no alert)
    const textInput = mustFind("jtypo-text-input");
    await fireChange(textInput, "");
    expect(harness.container.findByTestId("jtypo-empty-preview-hint")).not.toBeNull();

    // LIFO Escape: parent drawer handler + confirm modal
    const unregisterParent = registerModalEscapeHandler(() => {});
    const initBtn = mustFind("jtypo-reset-btn");
    await fireClick(initBtn);
    expect(harness.container.findByTestId("jtypo-confirm-modal")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(harness.container.findByTestId("jtypo-confirm-modal")).toBeNull();
    unregisterParent();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Key guard: IME / repeat / alt / ctrl / meta do not trigger button click or block global shortcut
    const undoBtn = mustFind("jtypo-undo-btn");
    const beforeCtrl = await fireKeyDown(undoBtn, { key: "s", ctrlKey: true });
    expect(beforeCtrl.defaultPrevented).toBe(false);
    expect(beforeCtrl.stopped).toBe(false);
    const imeRes = await fireKeyDown(undoBtn, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(imeRes.defaultPrevented).toBe(true);
    const repeatRes = await fireKeyDown(undoBtn, { key: " ", repeat: true });
    expect(repeatRes.defaultPrevented).toBe(true);
    const altEnterRes = await fireKeyDown(undoBtn, { key: "Enter", altKey: true });
    expect(altEnterRes.defaultPrevented).toBe(true);

    // FileReader: reject >1,048,576 before readAsText, reject empty, abort on competing read
    const fileInput = mustFind("jtypo-import-file-input");
    await act(async () => {
      fileInput.files = [{ name: "huge.json", size: 1_048_577 }];
      const onChange = getReactProps(fileInput).onChange;
      if (typeof onChange === "function") onChange({ target: fileInput });
    });
    expect(harness.readers).toHaveLength(0);
    expect(harness.container.findAllByTestId("jtypo-error-alert")).toHaveLength(1);

    // Valid read followed by competing read aborts first reader silently
    await act(async () => {
      fileInput.files = [{ name: "a.json", size: 100 }];
      const onChange = getReactProps(fileInput).onChange;
      if (typeof onChange === "function") onChange({ target: fileInput });
    });
    // Oversized file selected mid-read MUST abort the in-flight reader before rejecting
    await act(async () => {
      fileInput.files = [{ name: "oversized.json", size: 1_048_577 }];
      const onChange = getReactProps(fileInput).onChange;
      if (typeof onChange === "function") onChange({ target: fileInput });
    });
    expect(harness.readers[0].aborted).toBe(true);
    await act(async () => {
      fileInput.files = [{ name: "b.json", size: 100 }];
      const onChange = getReactProps(fileInput).onChange;
      if (typeof onChange === "function") onChange({ target: fileInput });
    });
    expect(harness.readers).toHaveLength(2);
    expect(harness.readers[0].aborted).toBe(true);
    // Late onload on aborted reader must not overwrite state
    await act(async () => {
      harness.readers[0].result = exportTypographyPackJson({
        ...createDefaultTypographyConfig(),
        text: "遅着データ",
      });
      harness.readers[0].onload?.({ type: "load" });
    });
    expect(harness.container.findByTestId("jtypo-confirm-modal")).toBeNull();

    // 3-point blob: URL validation rejects non-blob URLs and skips click
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => "javascript:alert(1)"),
      configurable: true,
      writable: true,
    });
    const invalidBlobBtn = mustFind("jtypo-export-html-btn");
    await fireClick(invalidBlobBtn);
    expect(harness.container.findAllByTestId("jtypo-error-alert")).toHaveLength(1);
    expect(harness.container.findByTestId("jtypo-feedback")?.textContent ?? "").not.toContain(
      "書き出しを開始",
    );

    // Blob URL failure cleanup & no false success message
    const revokeSpy = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => "blob:test-url-1"),
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeSpy,
      configurable: true,
      writable: true,
    });
    const origCreate = harness.doc.createElement.bind(harness.doc);
    vi.spyOn(harness.doc, "createElement").mockImplementation((tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === "a") {
        el.click = () => {
          throw new Error("download blocked");
        };
      }
      return el;
    });
    const dlBtn = mustFind("jtypo-export-svg-btn");
    await fireClick(dlBtn);
    expect(revokeSpy).toHaveBeenCalledWith("blob:test-url-1");
    expect(harness.container.findAllByTestId("jtypo-error-alert")).toHaveLength(1);
    expect(harness.container.findByTestId("jtypo-feedback")?.textContent ?? "").not.toContain(
      "書き出しを開始",
    );

    // Corrupted storage + StrictMode double mount still yields max 1 alert in studio
    await harness.unmount();
    resetJapaneseTypographyStoreForTest();
    harness.storage.map.set(JTYPO_STORAGE_KEY, "{broken");
    hydrateJapaneseTypographyFromStorage();
    hydrateJapaneseTypographyFromStorage();
    await harness.render(
      createElement(
        StrictMode,
        null,
        createElement(JapaneseTypographyStudioPanel, { projectId: "p_err", defaultOpen: true }),
      ),
    );
    expect(harness.container.findAllByRole("alert").length).toBeLessThanOrEqual(1);
  });
});
