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
import { CelPaletteStudioPanel } from "../features/cel_timesheet/CelPaletteStudioPanel";
import { CelTimesheetStudioModal } from "../features/cel_timesheet/CelTimesheetStudioModal";
import {
  buildCellColorMap,
  CEL_PALETTE_PACK_SCHEMA,
  CEL_PALETTE_PACK_VERSION,
  CSV_UTF8_BOM,
  compositeOverMatte,
  computeDeltaE76,
  computeWcagContrastRatio,
  createDefaultCharacterPalettes,
  evaluatePairContrastWarnings,
  exportPaletteCsv,
  exportPaletteMarkdown,
  exportPalettePackJson,
  exportPaletteToGpl,
  importPalettePackJson,
  interpolateVariationColors,
  MAX_PALETTE_JSON_DEPTH,
  MAX_PALETTE_VARIATIONS,
  normalizeCellLinksInput,
  parseGplPalette,
  resolvePaletteVariation,
  transformSwatchHex,
  validateSafePaletteJsonRaw,
} from "../features/cel_timesheet/celPaletteEngine";
import {
  celPaletteActions,
  getCelPaletteState,
  getPaletteStorageKey,
  MAX_PALETTE_HISTORY,
} from "../features/cel_timesheet/celPaletteStore";
import {
  celTimesheetActions,
  getCelTimesheetState,
} from "../features/cel_timesheet/celTimesheetStore";

const REPO_ROOT = process.cwd();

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
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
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

function getReactProps(el: TestElement): Record<string, unknown> | null {
  for (const key of Object.keys(el)) {
    if (key.startsWith("__reactProps$")) {
      return (el as unknown as Record<string, Record<string, unknown>>)[key] ?? null;
    }
  }
  return null;
}

function fireReactProp(el: TestElement, name: string, ev: Record<string, unknown>) {
  const props = getReactProps(el);
  const fn = props?.[name];
  if (typeof fn === "function") {
    (fn as (e: unknown) => void)({
      target: el,
      currentTarget: el,
      preventDefault: () => {},
      stopPropagation: () => {},
      nativeEvent: ev,
      ...ev,
    });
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
  className = "";
  id = "";
  href = "";
  download = "";
  isContentEditable = false;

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
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }
  click() {
    if (this.disabled) return;
    fireReactProp(this, "onClick", { button: 0 });
  }
  querySelectorAll(selector: string): TestElement[] {
    const out: TestElement[] = [];
    const match = (el: TestElement): boolean => {
      const tagAttr = selector.match(/^([a-zA-Z0-9_-]+)?\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
      if (tagAttr) {
        const [, tag, attr, expected] = tagAttr;
        if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
        const val = el.getAttribute(attr);
        if (val === null) return false;
        return expected === undefined ? true : val === expected;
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
    return new TestText(text, this);
  }
  createComment(text: string) {
    return new TestText(text, this);
  }
}

class TestWindow {
  innerWidth = 1280;
  innerHeight = 800;
  document: TestDocument | null = null;
  event: unknown = undefined;
  localStorage: Storage;
  HTMLIFrameElement = class {};
  private listeners = new Map<string, ListenerEntry[]>();
  constructor(storage: Storage) {
    this.localStorage = storage;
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
  dispatchKey(ev: Record<string, unknown>) {
    const list = [...(this.listeners.get("keydown") ?? [])];
    for (const item of list) {
      if (item.capture) item.fn(ev);
    }
    for (const item of list) {
      if (!item.capture) item.fn(ev);
    }
  }
  setInterval = globalThis.setInterval.bind(globalThis);
  clearInterval = globalThis.clearInterval.bind(globalThis);
  setTimeout = globalThis.setTimeout.bind(globalThis);
  clearTimeout = globalThis.clearTimeout.bind(globalThis);
}

class MemoryStorage implements Storage {
  map = new Map<string, string>();
  throwOnSet = false;
  corruptNextRead: string | null = null;
  get length(): number {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.corruptNextRead !== null) {
      const v = this.corruptNextRead;
      this.corruptNextRead = null;
      return v;
    }
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    if (this.throwOnSet) throw new Error("QuotaExceededError");
    this.map.set(key, String(value));
  }
}

function installDom() {
  const storage = new MemoryStorage();
  const doc = new TestDocument();
  const win = new TestWindow(storage);
  win.document = doc;
  doc.defaultView = win;
  const container = doc.createElement("div");
  doc.body.appendChild(container);

  const saved: Record<string, unknown> = {
    window: (globalThis as Record<string, unknown>).window,
    document: (globalThis as Record<string, unknown>).document,
    HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
    Node: (globalThis as Record<string, unknown>).Node,
    Text: (globalThis as Record<string, unknown>).Text,
    Element: (globalThis as Record<string, unknown>).Element,
    localStorage: (globalThis as Record<string, unknown>).localStorage,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
  };
  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).HTMLElement = TestElement;
  (globalThis as Record<string, unknown>).Node = TestNode;
  (globalThis as Record<string, unknown>).Text = TestText;
  (globalThis as Record<string, unknown>).Element = TestElement;
  (globalThis as Record<string, unknown>).localStorage = storage;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  const root: Root = createRoot(container as unknown as Element);
  return {
    doc,
    win,
    storage,
    container,
    root,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete (globalThis as Record<string, unknown>)[k];
        else (globalThis as Record<string, unknown>)[k] = v;
      }
    },
  };
}

describe("Issue #1240: キャラクター連動色パレット＆時間帯カラーバリエーション一括彩色スタジオ", () => {
  let harness: ReturnType<typeof installDom> | null = null;

  beforeEach(() => {
    celPaletteActions.resetForTest();
    celTimesheetActions.resetForTest();
  });

  afterEach(async () => {
    if (harness) {
      await harness.cleanup();
      harness = null;
    }
    celPaletteActions.resetForTest();
    celTimesheetActions.resetForTest();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("S1: 既定パレットは実在セルキーと整合し、ロック保護・未登録セル検出・不透明度考慮コントラスト警告が機能する", () => {
    // 既存 SSR 契約: 初期 HTML に内部セルキー文字列を出さない
    const defaultHtml = renderToStaticMarkup(
      createElement(CelTimesheetStudioModal, { open: true, onClose: () => {} }),
    );
    expect(defaultHtml).not.toContain("M_a");
    expect(defaultHtml).not.toContain("E_blink");
    expect(defaultHtml).not.toContain("SYMBOL_NULL_CELL");
    expect(defaultHtml).toContain('data-testid="cel-tab-palette"');

    const defaults = createDefaultCharacterPalettes();
    const pal = defaults[0];
    const resolvedBase = resolvePaletteVariation(pal, "daylight");
    expect(resolvedBase.changedSwatchCount).toBe(0);
    // 既定パレット自体は視認性十分な配色であること
    expect(evaluatePairContrastWarnings(resolvedBase)).toHaveLength(0);

    const existingKeys = ["BG1", "B1", "E_open", "E_blink", "M_a", "M_b"];
    const binding = buildCellColorMap(resolvedBase, existingKeys);
    expect(binding.linkedCellCount).toBe(6);
    expect(binding.unregisteredCellKeys).toHaveLength(0);

    // セル紐づけ正規化（trim・大小文字保持・重複除去・制御文字拒否）
    const normOk = normalizeCellLinksInput("  A1, A1、B1  b1  ");
    expect(normOk.ok).toBe(true);
    if (normOk.ok) expect(normOk.data).toEqual(["A1", "B1", "b1"]);
    expect(normalizeCellLinksInput("A1\u0007").ok).toBe(false);

    // ロック保護優先順位: 線画は既定でロック → 手動編集・上書き・削除を拒否
    const lineEdit = celPaletteActions.updateSwatch("proj-s1", "sw_line_art", {
      baseHex: "#FF0000",
    });
    expect(lineEdit.ok).toBe(false);
    expect(lineEdit.error).toContain("ロック");
    expect(
      celPaletteActions.setVariationOverride("proj-s1", "sunset", "sw_line_art", "#FF0000").ok,
    ).toBe(false);
    expect(celPaletteActions.deleteSwatch("proj-s1", "sw_line_art").ok).toBe(false);

    // バリエーション切替（夕焼け）: ロック中の線画は保護・未ロックは変化
    expect(celPaletteActions.selectVariation("proj-s1", "sunset").ok).toBe(true);
    const sunsetRes = resolvePaletteVariation(getCelPaletteState("proj-s1").palettes[0], "sunset");
    expect(sunsetRes.lockedProtectedCount).toBe(1);
    expect(sunsetRes.changedSwatchCount).toBe(7);
    const lineAfter = sunsetRes.swatches.find((s) => s.swatch.swatchId === "sw_line_art");
    expect(lineAfter?.hex).toBe("#1C2026");
    expect(lineAfter?.lockedProtected).toBe(true);

    // 同値再選択は変更 0 / Undo 増えず
    const undoBefore = getCelPaletteState("proj-s1").undoCount;
    celPaletteActions.selectVariation("proj-s1", "sunset");
    expect(getCelPaletteState("proj-s1").undoCount).toBe(undoBefore);

    // 不透明度考慮のコントラスト不足警告（白紙 #FFFFFF 合成でほぼ同色）
    const hairShadow = celPaletteActions.updateSwatch("proj-s1", "sw_hair_shadow", {
      baseHex: "#3A5A8C",
      opacity: 0.25,
    });
    expect(hairShadow.ok).toBe(true);
    expect(
      celPaletteActions.updateSwatch("proj-s1", "sw_hair_base", {
        opacity: 0.25,
      }).ok,
    ).toBe(true);
    const effA = compositeOverMatte("#3A5A8C", 0.25);
    expect(computeWcagContrastRatio(effA, effA)).toBe(1);
    expect(computeDeltaE76(effA, effA)).toBe(0);
    const warns = evaluatePairContrastWarnings(
      resolvePaletteVariation(getCelPaletteState("proj-s1").palettes[0], "daylight"),
    );
    expect(warns.some((w) => w.swatchId === "sw_hair_shadow")).toBe(true);

    // 未登録セルキーを黙って捨てず検出
    expect(
      celPaletteActions.updateSwatch("proj-s1", "sw_cloth_main", {
        linkedCellsText: "B1, Z_MISSING",
      }).ok,
    ).toBe(true);
    const bind2 = buildCellColorMap(
      resolvePaletteVariation(getCelPaletteState("proj-s1").palettes[0], "daylight"),
      existingKeys,
    );
    expect(bind2.unregisteredCellKeys).toEqual(["Z_MISSING"]);
  });

  it("S2: 決定論的色変換・手動上書き解除・2バリエーション補間(0%/100%)・32件上限が厳格に機能する", () => {
    const params = {
      hueShiftDeg: -16,
      saturationFactor: 1.12,
      luminanceFactor: 0.9,
      tintHex: "#F27A3A",
      tintStrength: 0.28,
    };
    const a = transformSwatchHex("#3A5A8C", params);
    const b = transformSwatchHex("#3A5A8C", params);
    expect(a).toBe(b);
    expect(a).not.toBe("#3A5A8C");

    // オーバーライド設定と解除
    expect(
      celPaletteActions.setVariationOverride("proj-s2", "night", "sw_hair_base", "#1122AA").ok,
    ).toBe(true);
    let night = resolvePaletteVariation(getCelPaletteState("proj-s2").palettes[0], "night");
    expect(night.swatches.find((s) => s.swatch.swatchId === "sw_hair_base")?.hex).toBe("#1122AA");
    expect(night.overrideCount).toBe(1);

    expect(celPaletteActions.clearVariationOverride("proj-s2", "night", "sw_hair_base").ok).toBe(
      true,
    );
    night = resolvePaletteVariation(getCelPaletteState("proj-s2").palettes[0], "night");
    expect(night.overrideCount).toBe(0);

    // オーバーライド後にロックした場合もロック時点の解決値を維持
    expect(
      celPaletteActions.setVariationOverride("proj-s2", "sunset", "sw_cloth_main", "#AA3322").ok,
    ).toBe(true);
    expect(celPaletteActions.toggleSwatchLock("proj-s2", "sw_cloth_main").ok).toBe(true);
    const lockedSunset = resolvePaletteVariation(
      getCelPaletteState("proj-s2").palettes[0],
      "sunset",
    );
    expect(lockedSunset.swatches.find((s) => s.swatch.swatchId === "sw_cloth_main")?.hex).toBe(
      "#AA3322",
    );
    expect(celPaletteActions.toggleSwatchLock("proj-s2", "sw_cloth_main").ok).toBe(true);

    // 2バリエーション補間: 0% === A、100% === B（未ロック）、ロックは保護
    const pal = getCelPaletteState("proj-s2").palettes[0];
    const p0 = interpolateVariationColors(pal, "sunset", "night", 0);
    const p100 = interpolateVariationColors(pal, "sunset", "night", 1);
    const p65 = interpolateVariationColors(pal, "sunset", "night", 0.65);
    expect(p0.lockedProtectedCount).toBe(1);
    for (const s of p0.swatches) {
      if (!s.lockedProtected) expect(s.hex).toBe(s.hexA);
    }
    for (const s of p100.swatches) {
      if (!s.lockedProtected) expect(s.hex).toBe(s.hexB);
    }
    expect(p65.changedFromACount).toBeGreaterThan(0);

    // スナップショット保存＋合計 32 件上限
    expect(
      celPaletteActions.saveInterpolationSnapshot("proj-s2", "sunset", "night", 0.65, "黄昏65").ok,
    ).toBe(true);
    while (getCelPaletteState("proj-s2").palettes[0].variations.length < MAX_PALETTE_VARIATIONS) {
      const n = getCelPaletteState("proj-s2").palettes[0].variations.length;
      expect(
        celPaletteActions.createCustomVariation("proj-s2", {
          name: `独自${n}`,
          transform: params,
          activate: false,
        }).ok,
      ).toBe(true);
    }
    const overflow = celPaletteActions.createCustomVariation("proj-s2", {
      name: "超過33件目",
      transform: params,
    });
    expect(overflow.ok).toBe(false);
    expect(getCelPaletteState("proj-s2").palettes[0].variations.length).toBe(
      MAX_PALETTE_VARIATIONS,
    );
  });

  it("S3: 50段 Undo/Redo・projectId 分離・localStorage 障害ロールバック・破損復旧", () => {
    harness = installDom();
    // 55回編集 → 最大 50 段保持 → 50 回 Undo で 5 回目直後一致
    for (let i = 1; i <= 55; i += 1) {
      const hex = `#${i.toString(16).padStart(2, "0")}4488`.toUpperCase();
      expect(celPaletteActions.updateSwatch("proj-a", "sw_hair_base", { baseHex: hex }).ok).toBe(
        true,
      );
    }
    expect(getCelPaletteState("proj-a").undoCount).toBe(MAX_PALETTE_HISTORY);
    for (let i = 0; i < MAX_PALETTE_HISTORY; i += 1) {
      expect(celPaletteActions.undo("proj-a").ok).toBe(true);
    }
    expect(getCelPaletteState("proj-a").undoCount).toBe(0);
    expect(
      getCelPaletteState("proj-a").palettes[0].swatches.find((s) => s.swatchId === "sw_hair_base")
        ?.baseHex,
    ).toBe("#054488");

    // 作品分離: proj-b には proj-a の変更が混入しない
    expect(
      getCelPaletteState("proj-b").palettes[0].swatches.find((s) => s.swatchId === "sw_hair_base")
        ?.baseHex,
    ).toBe("#3A5A8C");

    // 書き込み例外時の完全ロールバック（メモリ＋履歴＋ストレージ）
    const beforeMem = getCelPaletteState("proj-b").palettes[0].swatches[0].baseHex;
    const beforeUndo = getCelPaletteState("proj-b").undoCount;
    const keyB = getPaletteStorageKey("proj-b");
    const beforeRaw = harness.storage.map.get(keyB);
    harness.storage.throwOnSet = true;
    const failedWrite = celPaletteActions.updateSwatch("proj-b", "sw_hair_base", {
      baseHex: "#FF0000",
    });
    harness.storage.throwOnSet = false;
    expect(failedWrite.ok).toBe(false);
    expect(getCelPaletteState("proj-b").palettes[0].swatches[0].baseHex).toBe(beforeMem);
    expect(getCelPaletteState("proj-b").undoCount).toBe(beforeUndo);
    expect(harness.storage.map.get(keyB)).toBe(beforeRaw);

    // 読み戻し不一致ロールバック
    const origGet = harness.storage.getItem.bind(harness.storage);
    let setCalls = 0;
    const origSet = harness.storage.setItem.bind(harness.storage);
    const activeStorage = harness.storage;
    activeStorage.setItem = (k, v) => {
      setCalls += 1;
      origSet(k, v);
      activeStorage.corruptNextRead = "CORRUPT_READBACK";
    };
    const mismatchRes = celPaletteActions.updateSwatch("proj-b", "sw_hair_base", {
      baseHex: "#00FF00",
    });
    activeStorage.setItem = origSet;
    activeStorage.getItem = origGet;
    expect(setCalls).toBeGreaterThanOrEqual(1);
    expect(mismatchRes.ok).toBe(false);
    expect(getCelPaletteState("proj-b").palettes[0].swatches[0].baseHex).toBe(beforeMem);

    // 初回破損データからの安全復旧
    harness.storage.map.set(getPaletteStorageKey("proj-corrupt"), "{broken-json");
    const recovered = getCelPaletteState("proj-corrupt");
    expect(recovered.palettes.length).toBeGreaterThan(0);
    expect(recovered.recoveryNotice).not.toBeNull();
  });

  it("S4: JSON 生スキャナ（\\uXXXX汚染・重複・制御文字・深さ16・1MiB）・.gpl往復保護マージ・CSV/MD無害化", () => {
    // 正常 JSON 往復
    const json = exportPalettePackJson(createDefaultCharacterPalettes());
    expect(importPalettePackJson(json).ok).toBe(true);
    expect(json).toContain(CEL_PALETTE_PACK_SCHEMA);
    expect(json).toContain(`"version": ${CEL_PALETTE_PACK_VERSION}`);

    // \uXXXX エスケープ汚染キー拒否
    expect(validateSafePaletteJsonRaw('{"\\u005f\\u005fproto\\u005f\\u005f": {}}').ok).toBe(false);
    expect(validateSafePaletteJsonRaw('{"constructor": {}}').ok).toBe(false);
    // 重複キー拒否（エスケープ同値含む）
    expect(validateSafePaletteJsonRaw('{"a": 1, "\\u0061": 2}').ok).toBe(false);
    // キー内制御文字拒否
    expect(validateSafePaletteJsonRaw('{"bad\\u0000key": 1}').ok).toBe(false);
    // 深さ 16 超過拒否
    const tooDeep = `${'{"a":'.repeat(MAX_PALETTE_JSON_DEPTH + 1)}1${"}".repeat(MAX_PALETTE_JSON_DEPTH + 1)}`;
    expect(validateSafePaletteJsonRaw(tooDeep).ok).toBe(false);
    // UTF-8 1 MiB 超過拒否（マルチバイト日本語）
    const bigJp = `{"note":"${"あ".repeat(360_000)}"}`;
    expect(validateSafePaletteJsonRaw(bigJp).ok).toBe(false);

    // 不正パック取込は原子拒否（既存パレット不変）
    const beforeUndo = getCelPaletteState("proj-json").undoCount;
    const badPack = JSON.stringify({
      schema: CEL_PALETTE_PACK_SCHEMA,
      version: 1,
      palettes: [
        {
          ...createDefaultCharacterPalettes()[0],
          swatches: [
            {
              ...createDefaultCharacterPalettes()[0].swatches[0],
              baseHex: "#ZZZ",
            },
          ],
        },
      ],
    });
    expect(celPaletteActions.importPackJson("proj-json", badPack).ok).toBe(false);
    expect(getCelPaletteState("proj-json").undoCount).toBe(beforeUndo);

    // .gpl 往復とロック保護マージ（1回のUndoで全復帰）
    const pal = getCelPaletteState("proj-gpl").palettes[0];
    const gplOut = exportPaletteToGpl(pal, "daylight");
    expect(gplOut.startsWith("GIMP Palette")).toBe(true);
    expect(parseGplPalette("Not a GPL file").ok).toBe(false);
    expect(parseGplPalette("GIMP Palette\n300 0 0\tOutOfRange\n").ok).toBe(false);

    const gplMerge = [
      "GIMP Palette",
      "Name: Test",
      "Columns: 4",
      "170  187  204\t髪ベース",
      "255    0    0\t線画",
      " 10   20   30\t新規アクセ",
    ].join("\n");
    const mergeRes = celPaletteActions.applyGplImport("proj-gpl", gplMerge);
    expect(mergeRes.ok).toBe(true);
    expect(mergeRes.updatedCount).toBe(1);
    expect(mergeRes.protectedCount).toBe(1);
    expect(mergeRes.addedCount).toBe(1);

    const afterGpl = getCelPaletteState("proj-gpl").palettes[0];
    const hair = afterGpl.swatches.find((s) => s.name === "髪ベース");
    expect(hair?.swatchId).toBe("sw_hair_base");
    expect(hair?.baseHex).toBe("#AABBCC");
    expect(hair?.linkedCells).toEqual(["E_open"]);
    // ロック中の線画は変更されない
    expect(afterGpl.swatches.find((s) => s.name === "線画")?.baseHex).toBe("#1C2026");

    // Undo 1 回でマージ全体を戻す
    expect(celPaletteActions.undo("proj-gpl").ok).toBe(true);
    expect(
      getCelPaletteState("proj-gpl").palettes[0].swatches.find((s) => s.name === "髪ベース")
        ?.baseHex,
    ).toBe("#3A5A8C");
    expect(
      getCelPaletteState("proj-gpl").palettes[0].swatches.some((s) => s.name === "新規アクセ"),
    ).toBe(false);

    // CSV: UTF-8 BOM + 数式防御 + ローカルパス除去 / Markdown: パス除去
    expect(
      celPaletteActions.addCharacterPalette("proj-exp", "=SUM(1,2) /Users/alice/secret.png").ok,
    ).toBe(true);
    const expPal = getCelPaletteState("proj-exp").palettes.find((p) =>
      p.characterName.includes("SUM"),
    );
    expect(expPal).toBeDefined();
    if (!expPal) return;
    const csv = exportPaletteCsv(expPal, "daylight", ["B1"]);
    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(csv).not.toContain("/Users/alice");
    expect(csv).toContain("'=SUM(1,2)");
    const md = exportPaletteMarkdown(expPal, "daylight", ["B1"]);
    expect(md).not.toContain("/Users/alice");
    expect(md).toContain("[PATH]");
  });

  it("S5: タブ境界Undo/Redo・LIFO Escape・単一alert・StrictMode・Blob猶予解放・テーマトークン静的検査", async () => {
    harness = installDom();
    const onClose = vi.fn();

    await act(async () => {
      harness?.root.render(
        createElement(
          StrictMode,
          null,
          createElement(CelTimesheetStudioModal, {
            open: true,
            onClose,
            projectId: "proj-ui",
          }),
        ),
      );
    });

    // タイムシート側へ1件変更を残す
    await act(async () => {
      celTimesheetActions.updateCellLabel("mouth", "M_a", "口A（変更）");
    });
    const tsUndoBefore = getCelTimesheetState().undoCount;

    // 連動パレットタブへ切替
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-tab-palette"]')?.click();
    });
    expect(
      harness.container.querySelector('[data-testid="cel-palette-studio-panel"]'),
    ).not.toBeNull();

    // バリエーションを夕焼けへ切替 → 常設ライブプレビュー帯の色ドットも即時変化
    const beforeDotBg = harness.container.querySelector('[data-testid="cel-live-color-body"]')
      ?.style.backgroundColor;
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-palette-var-sunset"]')?.click();
    });
    const afterDotBg = harness.container.querySelector('[data-testid="cel-live-color-body"]')?.style
      .backgroundColor;
    expect(afterDotBg).toBeDefined();
    expect(afterDotBg).not.toBe(beforeDotBg);

    // パレット表示中の Ctrl+Z はパレット履歴のみ操作（タイムシート側不変）
    await act(async () => {
      harness?.win.dispatchKey({
        key: "z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        repeat: false,
        defaultPrevented: false,
        target: harness.container,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    });
    expect(getCelTimesheetState().undoCount).toBe(tsUndoBefore);
    expect(getCelPaletteState("proj-ui").palettes[0].activeVariationId).toBe("daylight");

    // クリーン状態では単一 alert 無し、ロック編集試行で単一 alert 出現
    expect(harness.container.querySelectorAll('[role="alert"]').length).toBe(0);
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-palette-edit-sw_line_art"]')?.click();
    });
    expect(harness.container.querySelectorAll('[role="alert"]').length).toBe(1);

    // 共有ドロワーを開いた状態で Escape LIFO: 1回目ドロワー閉鎖、モーダルは開いたまま
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-palette-share-toggle"]')?.click();
    });
    expect(
      harness.container.querySelector('[data-testid="cel-palette-share-drawer"]'),
    ).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(harness.container.querySelector('[data-testid="cel-palette-share-drawer"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // タイムシートタブ復帰時はパレット alert 消失
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-tab-timesheet"]')?.click();
    });
    expect(harness.container.querySelectorAll('[role="alert"]').length).toBe(0);

    // 静的テーマ・UI規約検査
    const themeCss = readFileSync(resolve(REPO_ROOT, "src/styles/theme.css"), "utf8");
    const definedVars = new Set([...themeCss.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
    for (const relPath of [
      "src/features/cel_timesheet/CelPaletteStudioPanel.tsx",
      "src/features/cel_timesheet/CelTimesheetStudioModal.tsx",
    ]) {
      const src = readFileSync(resolve(REPO_ROOT, relPath), "utf8");
      expect(src).not.toContain("truncate");
      expect(src).not.toContain("line-clamp-1");
      expect(src).not.toContain("text-white");
      expect(src).not.toMatch(/text-\[(?:\d+\.\d+|[0-9])px\]/);
      expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
      expect(src).not.toContain("rgba(");
      for (const m of src.matchAll(/var\((--[a-z0-9-]+)\)/gi)) {
        expect(definedVars.has(m[1]), `${relPath} uses undefined CSS var ${m[1]}`).toBe(true);
      }
    }
  });

  it("S6: 独立監査回帰（base必須/削除防御・ヘッダ障害alert・非基準原子編集・補間ロック保持・ノード上限/非有限数・Blobアンマウント回収）", async () => {
    // 1. kind:"base" 無しの JSON パック拒否 & base バリエーション削除拒否
    const noBasePack = JSON.stringify({
      schema: CEL_PALETTE_PACK_SCHEMA,
      version: 1,
      palettes: [
        {
          ...createDefaultCharacterPalettes()[0],
          variations: [
            {
              variationId: "custom_only",
              name: "独自のみ",
              kind: "custom",
              builtIn: false,
              note: "",
              transform: {
                hueShiftDeg: 0,
                saturationFactor: 1,
                luminanceFactor: 1,
                tintHex: "#FFFFFF",
                tintStrength: 0,
              },
              overrides: {},
            },
          ],
          activeVariationId: "custom_only",
        },
      ],
    });
    expect(importPalettePackJson(noBasePack).ok).toBe(false);
    expect(celPaletteActions.deleteCustomVariation("proj-s6", "daylight").ok).toBe(false);

    // 2. JSON ノード数上限超過（> 10,000）および非有限数値（1e309）拒否
    const tooManyNodes = `[${"0,".repeat(10_005)}0]`;
    expect(validateSafePaletteJsonRaw(tooManyNodes).ok).toBe(false);
    expect(validateSafePaletteJsonRaw('{"x":1e309}').ok).toBe(false);
    expect(validateSafePaletteJsonRaw('{"\\ud83d\\ude00":1,"😀":2}').ok).toBe(false);

    // 3. .gpl 全件ロック時は no-op（Undo 積上げなし）
    const gplUndoBefore = getCelPaletteState("proj-gpl-lock").undoCount;
    const gplAllLocked = celPaletteActions.applyGplImport(
      "proj-gpl-lock",
      "GIMP Palette\nName: L\nColumns: 1\n255 0 0\t線画\n",
    );
    expect(gplAllLocked.ok).toBe(true);
    expect(gplAllLocked.protectedCount).toBe(1);
    expect(getCelPaletteState("proj-gpl-lock").undoCount).toBe(gplUndoBefore);

    // 4. 補間プレビューと保存後スナップショットでロック+上書き色が完全一致
    expect(
      celPaletteActions.setVariationOverride(
        "proj-interp-lock",
        "sunset",
        "sw_cloth_main",
        "#AA3322",
      ).ok,
    ).toBe(true);
    expect(celPaletteActions.toggleSwatchLock("proj-interp-lock", "sw_cloth_main").ok).toBe(true);
    const palIL = getCelPaletteState("proj-interp-lock").palettes[0];
    const interpPrev = interpolateVariationColors(palIL, "sunset", "night", 0.5);
    expect(interpPrev.lockedProtectedCount).toBe(2);
    expect(interpPrev.swatches.find((s) => s.swatchId === "sw_cloth_main")?.hex).toBe("#AA3322");
    expect(
      celPaletteActions.saveInterpolationSnapshot(
        "proj-interp-lock",
        "sunset",
        "night",
        0.5,
        "ロック保持補間",
      ).ok,
    ).toBe(true);
    const savedState = getCelPaletteState("proj-interp-lock").palettes[0];
    const resolvedSaved = resolvePaletteVariation(savedState, savedState.activeVariationId);
    expect(resolvedSaved.swatches.find((s) => s.swatch.swatchId === "sw_cloth_main")?.hex).toBe(
      "#AA3322",
    );

    // 5. 非基準バリエーション原子インライン編集: 不正 HEX で部位名が部分確定しない + HEX 未変更で手動上書き化せず 1 段 Undo
    celPaletteActions.selectVariation("proj-atomic", "sunset");
    const undoBeforeAtomic = getCelPaletteState("proj-atomic").undoCount;
    const partialFail = celPaletteActions.updateSwatchInlineAtomic(
      "proj-atomic",
      "sunset",
      "sw_hair_base",
      {
        name: "改名されるべきでない",
        hex: "#ZZZ",
        opacity: 0.8,
        linkedCellsText: "E_open",
      },
    );
    expect(partialFail.ok).toBe(false);
    expect(
      getCelPaletteState("proj-atomic").palettes[0].swatches.find(
        (s) => s.swatchId === "sw_hair_base",
      )?.name,
    ).toBe("髪ベース");
    expect(getCelPaletteState("proj-atomic").undoCount).toBe(undoBeforeAtomic);

    const sunsetHairHex =
      resolvePaletteVariation(
        getCelPaletteState("proj-atomic").palettes[0],
        "sunset",
      ).swatches.find((s) => s.swatch.swatchId === "sw_hair_base")?.hex ?? "#3A5A8C";
    const metaOnly = celPaletteActions.updateSwatchInlineAtomic(
      "proj-atomic",
      "sunset",
      "sw_hair_base",
      {
        name: "髪ベース改",
        hex: sunsetHairHex,
        opacity: 0.85,
        linkedCellsText: "E_open",
      },
    );
    expect(metaOnly.ok).toBe(true);
    expect(getCelPaletteState("proj-atomic").undoCount).toBe(undoBeforeAtomic + 1);
    const afterMeta = resolvePaletteVariation(
      getCelPaletteState("proj-atomic").palettes[0],
      "sunset",
    );
    expect(afterMeta.swatches.find((s) => s.swatch.swatchId === "sw_hair_base")?.isOverride).toBe(
      false,
    );

    // 6. Markdown にコントラスト比列（対比比）が含まれる
    const mdOut = exportPaletteMarkdown(getCelPaletteState("proj-atomic").palettes[0], "daylight", [
      "E_open",
    ]);
    expect(mdOut).toContain("対比比");
    expect(mdOut).toMatch(/\d+\.\d+:1/);

    // 7. DOM: ヘッダ Reset/Undo のストレージ障害がパレット単一 role="alert" に表示 & 要素存在 & Blob アンマウント回収
    harness = installDom();
    await act(async () => {
      harness?.root.render(
        createElement(CelTimesheetStudioModal, {
          open: true,
          onClose: () => {},
          projectId: "proj-hdr-err",
        }),
      );
    });
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-tab-palette"]')?.click();
    });
    expect(
      harness.container.querySelector('[data-testid="cel-palette-ab-metrics"]'),
    ).not.toBeNull();
    expect(
      harness.container.querySelector('[data-testid="cel-palette-interp-locked-count"]'),
    ).not.toBeNull();

    // ストレージ障害でヘッダ「初期状態に戻す」失敗 → cel-palette-alert に必ず 1 件表示
    harness.storage.throwOnSet = true;
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-reset-btn"]')?.click();
    });
    harness.storage.throwOnSet = false;
    const alerts = harness.container.querySelectorAll('[role="alert"]');
    expect(alerts.length).toBe(1);
    expect(alerts[0].getAttribute("data-testid")).toBe("cel-palette-alert");

    // Blob URL: 猶予解放＆アンマウント即時回収
    vi.useFakeTimers();
    const createUrlSpy = vi.fn(() => "blob:test-palette-url");
    const revokeUrlSpy = vi.fn();
    const origUrl = globalThis.URL;
    (globalThis as Record<string, unknown>).URL = {
      createObjectURL: createUrlSpy,
      revokeObjectURL: revokeUrlSpy,
    };
    try {
      await act(async () => {
        harness?.root.render(
          createElement(CelPaletteStudioPanel, {
            projectId: "proj-blob-unmount",
            existingCellKeys: ["B1"],
            cellDisplayLabels: { B1: "体: 立ち姿A" },
          }),
        );
      });
      await act(async () => {
        harness?.container.querySelector('[data-testid="cel-palette-share-toggle"]')?.click();
      });
      await act(async () => {
        harness?.container
          .querySelector('[data-testid="cel-palette-export-download-btn"]')
          ?.click();
      });
      expect(createUrlSpy).toHaveBeenCalledTimes(1);
      expect(revokeUrlSpy).toHaveBeenCalledTimes(0);
      await act(async () => {
        harness?.root.unmount();
      });
      expect(revokeUrlSpy).toHaveBeenCalledWith("blob:test-palette-url");
      harness = null;
    } finally {
      (globalThis as Record<string, unknown>).URL = origUrl;
    }
  });
});
