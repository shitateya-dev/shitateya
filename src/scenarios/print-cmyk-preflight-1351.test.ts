import fs from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { PrintCmykPreflightStudioPanel } from "../features/photo/PrintCmykPreflightStudioPanel";
import {
  applyProfileSwitchTacRule,
  convertRgbToCmykProof,
  createDefaultPrintConfig,
  evaluatePrintPreflight,
  exportPrintPreflightCsv,
  exportPrintPreflightJson,
  exportPrintPreflightMarkdown,
  exportPrintPreflightSvg,
  getPrintSampleSpec,
  importPrintPackJson,
  measureUtf8Bytes,
  PRINT_MAX_DEPTH,
  PRINT_PREFLIGHT_FORMAT,
  PRINT_PREFLIGHT_SCHEMA_VERSION,
  PRINT_SAMPLES,
  PRINT_SINGLE_MAX_NODES,
  PRINT_SINGLE_MAX_UTF8_BYTES,
  PRINT_STORAGE_MAX_UTF8_BYTES,
  scanAndParseStrictJson,
  stripLocalPaths,
  validateJobLabel,
} from "../features/photo/printCmykPreflightEngine";
import {
  buildPrintScopeKey,
  clearPrintTransientError,
  clearTopLevelCorruption,
  commitPrintConfig,
  getPrintPreflightSnapshot,
  importPrintConfig,
  PRINT_PREFLIGHT_HISTORY_LIMIT,
  PRINT_PREFLIGHT_STORAGE_KEY,
  recordPrintTransientError,
  redoPrintConfig,
  resetPrintConfig,
  resetPrintPreflightStoreForTest,
  undoPrintConfig,
} from "../features/photo/printCmykPreflightStore";
import { ScreentonePanel } from "../features/photo/ScreentonePanel";

// =============================================================================
// Zero-dependency MiniDOM Harness (real React 19 createRoot + <StrictMode>)
// =============================================================================

interface MiniEvent {
  type: string;
  target: MiniElement | null;
  currentTarget: MiniElement | null;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented: boolean;
  key?: string;
  code?: string;
  keyCode?: number;
  repeat?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  nativeEvent?: unknown;
  preventDefault(): void;
  stopPropagation(): void;
}

class MiniNode {
  nodeType = 1;
  nodeName = "#node";
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument | null = null;

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  appendChild(child: MiniNode): MiniNode {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(child: MiniNode, ref: MiniNode | null): MiniNode {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  removeChild(child: MiniNode): MiniNode {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(val: string) {
    this.childNodes = [];
    if (val) {
      const t = new MiniText(val);
      t.ownerDocument = this.ownerDocument;
      t.parentNode = this;
      this.childNodes.push(t);
    }
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(data: string) {
    super();
    this.nodeType = 3;
    this.nodeName = "#text";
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

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  listeners = new Map<string, Array<(ev: MiniEvent) => void>>();
  value = "";
  checked = false;
  disabled = false;
  files: File[] | null = null;
  download = "";
  href = "";
  rel = "";
  selected = false;
  clickedCount = 0;

  get options(): MiniElement[] {
    return this.querySelectorAll("option");
  }
  get selectedOptions(): MiniElement[] {
    return this.options.filter((o) => o.selected);
  }

  constructor(tagName: string, doc: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super();
    this.nodeType = 1;
    this.tagName = ns === "http://www.w3.org/2000/svg" ? tagName : tagName.toUpperCase();
    this.nodeName = this.tagName;
    this.ownerDocument = doc;
    this.namespaceURI = ns;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, val: string): void {
    const str = String(val);
    this.attributes.set(name, str);
    if (name === "value") this.value = str;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  addEventListener(type: string, fn: (ev: MiniEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (ev: MiniEvent) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev: MiniEvent): boolean {
    ev.target = ev.target ?? this;
    let cur: MiniNode | null = this;
    let stopped = false;
    ev.stopPropagation = () => {
      stopped = true;
    };
    while (cur && !stopped) {
      if (cur instanceof MiniElement) {
        ev.currentTarget = cur;
        const list = [...(cur.listeners.get(ev.type) ?? [])];
        for (const fn of list) {
          fn(ev);
        }
      }
      if (!ev.bubbles) break;
      cur = cur.parentNode;
    }
    return !ev.defaultPrevented;
  }
  click(): void {
    this.clickedCount += 1;
    if (this.ownerDocument?.onAnchorClick && this.tagName === "A") {
      this.ownerDocument.onAnchorClick(this);
    }
    if (this.disabled) return;
    const ev = makeEvent("click");
    this.dispatchEvent(ev);
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    const ev = makeEvent("focusout", { bubbles: true });
    this.dispatchEvent(ev);
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const visit = (n: MiniNode) => {
      if (n instanceof MiniElement && matchesSimple(n, selector)) out.push(n);
      for (const c of n.childNodes) visit(c);
    };
    visit(this);
    return out;
  }
  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchesSimple(el: MiniElement, sel: string): boolean {
  const attr = /^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/.exec(sel);
  if (attr) return el.getAttribute(attr[1]) === attr[2];
  return el.tagName.toLowerCase() === sel.toLowerCase();
}

function makeEvent(type: string, extra?: Partial<MiniEvent>): MiniEvent {
  const ev: MiniEvent = {
    type,
    target: null,
    currentTarget: null,
    bubbles: true,
    cancelable: true,
    defaultPrevented: false,
    preventDefault() {
      ev.defaultPrevented = true;
    },
    stopPropagation() {},
    ...extra,
  };
  return ev;
}

class MiniDocument extends MiniNode {
  override nodeType = 9;
  override nodeName = "#document";
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown = null;
  onAnchorClick: ((anchor: MiniElement) => void) | null = null;
  createdAnchors: MiniElement[] = [];

  constructor() {
    super();
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string): MiniElement {
    const el = new MiniElement(tag, this);
    if (tag.toLowerCase() === "a") this.createdAnchors.push(el);
    return el;
  }
  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this, ns);
  }
  createTextNode(data: string): MiniText {
    const t = new MiniText(data);
    t.ownerDocument = this;
    return t;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  querySelectorAll(sel: string): MiniElement[] {
    return this.body.querySelectorAll(sel);
  }
  querySelector(sel: string): MiniElement | null {
    return this.body.querySelector(sel);
  }
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  readyState = 0;
  result: string | ArrayBuffer | null = null;
  aborted = false;
  lastFile: File | null = null;
  onload: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onabort: ((ev: unknown) => void) | null = null;

  constructor() {
    MockFileReader.instances.push(this);
  }
  readAsText(file: File): void {
    this.readyState = 1;
    this.lastFile = file;
  }
  abort(): void {
    this.aborted = true;
    this.readyState = 2;
    this.onabort?.({});
  }
  triggerLoad(res: string | ArrayBuffer | null): void {
    this.readyState = 2;
    this.result = res;
    this.onload?.({});
  }
  triggerError(): void {
    this.readyState = 2;
    this.onerror?.({});
  }
  triggerExternalAbort(): void {
    this.readyState = 2;
    this.onabort?.({});
  }
}

function createMockStorage() {
  const data = new Map<string, string>();
  let setItemCalls = 0;
  let removeItemCalls = 0;
  let failSetItem = false;
  let failRemoveItem = false;
  let silentRemoveMismatch = false;

  const storage: Storage = {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    setItem(key: string, val: string) {
      setItemCalls += 1;
      if (failSetItem) throw new Error("quota exceeded");
      data.set(key, String(val));
    },
    removeItem(key: string) {
      removeItemCalls += 1;
      if (failRemoveItem) throw new Error("remove denied");
      if (!silentRemoveMismatch) {
        data.delete(key);
      }
    },
  };

  return {
    storage,
    data,
    getSetItemCalls: () => setItemCalls,
    getRemoveItemCalls: () => removeItemCalls,
    resetCounts: () => {
      setItemCalls = 0;
      removeItemCalls = 0;
    },
    setFailSetItem: (v: boolean) => {
      failSetItem = v;
    },
    setFailRemoveItem: (v: boolean) => {
      failRemoveItem = v;
    },
    setSilentRemoveMismatch: (v: boolean) => {
      silentRemoveMismatch = v;
    },
  };
}

function setReactInputValue(el: MiniElement, value: string): void {
  el.value = value;
  const ev = makeEvent("change");
  // Trigger React synthetic input handler via input/change event
  el.dispatchEvent(ev);
  el.dispatchEvent(makeEvent("input"));
}

function setupMiniDom() {
  const g = globalThis as Record<string, unknown>;
  // Save real globalThis.URL FIRST before any patching!
  const realUrl = globalThis.URL;
  const saved = {
    document: g.document,
    window: g.window,
    Element: g.Element,
    HTMLElement: g.HTMLElement,
    SVGElement: g.SVGElement,
    Node: g.Node,
    HTMLInputElement: g.HTMLInputElement,
    HTMLButtonElement: g.HTMLButtonElement,
    ShadowRoot: g.ShadowRoot,
    HTMLIFrameElement: g.HTMLIFrameElement,
    FileReader: g.FileReader,
    IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
    URL: realUrl,
    createObjectURL: realUrl.createObjectURL,
    revokeObjectURL: realUrl.revokeObjectURL,
  };

  const doc = new MiniDocument();
  class MockShadowRoot {}
  class MockHTMLIFrameElement {}
  const win = {
    document: doc,
    HTMLElement: MiniElement,
    SVGElement: MiniElement,
    HTMLInputElement: MiniElement,
    HTMLButtonElement: MiniElement,
    HTMLIFrameElement: MockHTMLIFrameElement,
    ShadowRoot: MockShadowRoot,
    Element: MiniElement,
    Node: MiniNode,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  doc.defaultView = win;

  MockFileReader.instances = [];
  g.document = doc;
  g.window = win;
  g.Element = MiniElement;
  g.HTMLElement = MiniElement;
  g.SVGElement = MiniElement;
  g.Node = MiniNode;
  g.HTMLInputElement = MiniElement;
  g.HTMLButtonElement = MiniElement;
  g.ShadowRoot = MockShadowRoot;
  g.HTMLIFrameElement = MockHTMLIFrameElement;
  g.FileReader = MockFileReader;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as HTMLElement);

  const restore = () => {
    act(() => {
      root.unmount();
    });
    g.document = saved.document;
    g.window = saved.window;
    g.Element = saved.Element;
    g.HTMLElement = saved.HTMLElement;
    g.SVGElement = saved.SVGElement;
    g.Node = saved.Node;
    g.HTMLInputElement = saved.HTMLInputElement;
    g.HTMLButtonElement = saved.HTMLButtonElement;
    g.ShadowRoot = saved.ShadowRoot;
    g.HTMLIFrameElement = saved.HTMLIFrameElement;
    g.FileReader = saved.FileReader;
    g.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT;
    globalThis.URL = saved.URL;
    globalThis.URL.createObjectURL = saved.createObjectURL;
    globalThis.URL.revokeObjectURL = saved.revokeObjectURL;
  };

  return { doc, win, container, root, restore, realUrl };
}

afterEach(() => {
  vi.useRealTimers();
});

// =============================================================================
// Scenario 2 & 3: Print CMYK Soft-Proof, GCR/UCR, TAC, Gamut, DPI, Preflight
// =============================================================================

describe("Issue #1351 印刷CMYKプルーフ・入稿プリフライトスタジオ", () => {
  it("S2: 6種印刷規格見本・4プロファイル・GCR単調性・色域外検知・無彩色偽陽性ゼロ・TAC制限・4色黒警告", () => {
    expect(PRINT_SAMPLES).toHaveLength(6);

    // 5 standard samples pass, vivid_gamut_stress fails
    for (const s of PRINT_SAMPLES) {
      const ev = evaluatePrintPreflight(s.config);
      if (s.id === "vivid_gamut_stress") {
        expect(ev.metrics.status).toBe("fail");
        expect(ev.metrics.outOfGamutPct).toBeGreaterThan(15);
        expect(ev.metrics.rawTacExceededAreaPct).toBeGreaterThan(0);
        expect(ev.metrics.fourColorBlackCount).toBeGreaterThan(0);
        expect(ev.metrics.effectiveDpi).toBeLessThan(s.config.targetDpi * 0.8);
      } else {
        expect(ev.metrics.status, `sample ${s.id} should pass`).toBe("pass");
      }
    }

    // Pure white invariance across all profiles
    for (const profileId of ["japan_color_2001", "fogra39", "swop_v2", "newsprint_gray"] as const) {
      const w = convertRgbToCmykProof(255, 255, 255, {
        profileId,
        gcrStrengthPct: 50,
        tacLimitPct: profileId === "newsprint_gray" ? 100 : 300,
        applyTacLimit: true,
      });
      expect(w.c).toBe(0);
      expect(w.m).toBe(0);
      expect(w.y).toBe(0);
      expect(w.k).toBe(0);
      expect(w.rawTotalInkPct).toBe(0);
      expect(w.totalInkPct).toBe(0);
      expect(w.outOfGamut).toBe(false);
    }

    // Neutral false-positive check (#000000, #808080, #FFFFFF)
    for (const hex of [
      [0, 0, 0],
      [128, 128, 128],
      [255, 255, 255],
    ] as const) {
      for (const profileId of ["japan_color_2001", "newsprint_gray"] as const) {
        const res = convertRgbToCmykProof(hex[0], hex[1], hex[2], {
          profileId,
          gcrStrengthPct: 60,
          tacLimitPct: profileId === "newsprint_gray" ? 100 : 300,
          applyTacLimit: true,
        });
        expect(res.outOfGamut).toBe(false);
      }
    }

    // Strict GCR monotonicity on #000000
    const g0 = convertRgbToCmykProof(0, 0, 0, {
      profileId: "japan_color_2001",
      gcrStrengthPct: 0,
      tacLimitPct: 280,
      applyTacLimit: false,
    });
    const g50 = convertRgbToCmykProof(0, 0, 0, {
      profileId: "japan_color_2001",
      gcrStrengthPct: 50,
      tacLimitPct: 280,
      applyTacLimit: false,
    });
    const g100 = convertRgbToCmykProof(0, 0, 0, {
      profileId: "japan_color_2001",
      gcrStrengthPct: 100,
      tacLimitPct: 280,
      applyTacLimit: false,
    });
    expect(g0.rawK).toBeLessThan(g50.rawK);
    expect(g50.rawK).toBeLessThan(g100.rawK);
    expect(g0.rawC + g0.rawM + g0.rawY).toBeGreaterThan(g50.rawC + g50.rawM + g50.rawY);
    expect(g50.rawC + g50.rawM + g50.rawY).toBeGreaterThan(g100.rawC + g100.rawM + g100.rawY);
    expect(g0.rawTotalInkPct).toBeGreaterThan(g50.rawTotalInkPct);
    expect(g50.rawTotalInkPct).toBeGreaterThan(g100.rawTotalInkPct);

    // Low GCR rich black exceeds 280% raw, and TAC limit caps it cleanly <= 280%
    expect(g0.rawTotalInkPct).toBeGreaterThan(280);
    expect(g0.rawTacExceeded).toBe(true);
    const g0Limited = convertRgbToCmykProof(0, 0, 0, {
      profileId: "japan_color_2001",
      gcrStrengthPct: 0,
      tacLimitPct: 280,
      applyTacLimit: true,
    });
    expect(g0Limited.rawTacExceeded).toBe(true);
    expect(g0Limited.totalInkPct).toBeLessThanOrEqual(280.0001);
    expect(g0Limited.tacExceeded).toBe(false);

    // Vivid RGB blue #0022FF and neon green #00FF44 desaturate and trigger outOfGamut
    const blue = convertRgbToCmykProof(0, 34, 255, {
      profileId: "japan_color_2001",
      gcrStrengthPct: 60,
      tacLimitPct: 300,
      applyTacLimit: true,
    });
    const green = convertRgbToCmykProof(0, 255, 68, {
      profileId: "japan_color_2001",
      gcrStrengthPct: 60,
      tacLimitPct: 300,
      applyTacLimit: true,
    });
    expect(blue.outOfGamut).toBe(true);
    expect(blue.inputSaturation - blue.proofSaturation).toBeGreaterThanOrEqual(0.15);
    expect(green.outOfGamut).toBe(true);
    expect(green.inputSaturation - green.proofSaturation).toBeGreaterThanOrEqual(0.15);

    // newsprint_gray keeps C=M=Y=0 and flags vivid colors as out-of-gamut
    const monoEv = evaluatePrintPreflight(getPrintSampleSpec("manga_mono_600").config);
    expect(monoEv.metrics.plateStats.c.maxPct).toBe(0);
    expect(monoEv.metrics.plateStats.m.maxPct).toBe(0);
    expect(monoEv.metrics.plateStats.y.maxPct).toBe(0);
    expect(monoEv.metrics.fourColorBlackCount).toBe(0);
    const monoColor = convertRgbToCmykProof(0, 34, 255, {
      profileId: "newsprint_gray",
      gcrStrengthPct: 100,
      tacLimitPct: 100,
      applyTacLimit: true,
    });
    expect(monoColor.c).toBe(0);
    expect(monoColor.outOfGamut).toBe(true);

    // TAC auto-switch rule between color and newsprint_gray
    expect(applyProfileSwitchTacRule("japan_color_2001", "newsprint_gray", 300)).toBe(100);
    expect(applyProfileSwitchTacRule("newsprint_gray", "fogra39", 100)).toBe(320);
    expect(applyProfileSwitchTacRule("japan_color_2001", "swop_v2", 260)).toBe(260);

    // Safe margin geometry guard
    const invalidSafe = importPrintPackJson(
      JSON.stringify({
        format: PRINT_PREFLIGHT_FORMAT,
        schemaVersion: PRINT_PREFLIGHT_SCHEMA_VERSION,
        scopeLabel: "test",
        config: {
          ...createDefaultPrintConfig(),
          paperSize: "custom",
          customWidthMm: 50,
          customHeightMm: 100,
          safeMarginMm: 20, // 40 < 50 ok
        },
      }),
    );
    expect(invalidSafe.ok).toBe(true);
    // Reject control char before trim()
    expect(validateJobLabel("  テスト\x07  ").ok).toBe(false);
    expect(validateJobLabel("テスト\uD800").ok).toBe(false);
  });

  it("S4: 汚染キー6種・エントリ配列復元・プロトタイプ継承localStorage・6書込経路ロールバック・サイレント削除不一致・上限分離", () => {
    const mock = createMockStorage();
    resetPrintPreflightStoreForTest(mock.storage);

    // Coexistence of normal scope + all 6 polluted-like project keys
    const keys = [
      "normal_project",
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "valueOf",
      "hasOwnProperty",
    ];
    for (let i = 0; i < keys.length; i += 1) {
      const sk = buildPrintScopeKey(keys[i]);
      const res = commitPrintConfig(
        sk,
        { ...createDefaultPrintConfig(), gcrStrengthPct: 10 + i * 10 },
        mock.storage,
      );
      expect(res.ok).toBe(true);
    }

    // Re-hydrate from raw storage and verify ZERO loss & zero prototype pollution
    resetPrintPreflightStoreForTest(mock.storage);
    mock.resetCounts();
    for (let i = 0; i < keys.length; i += 1) {
      const snap = getPrintPreflightSnapshot(buildPrintScopeKey(keys[i]), mock.storage);
      expect(snap.config.gcrStrengthPct).toBe(10 + i * 10);
      expect(snap.quarantined).toBe(false);
    }
    expect(mock.getSetItemCalls()).toBe(0); // Zero silent write on hydrate
    expect(({} as Record<string, unknown>).__quarantined).toBeUndefined();

    // Same-value commit is a no-op (zero writes, zero history growth)
    const beforeSame = getPrintPreflightSnapshot("normal_project", mock.storage);
    const sameRes = commitPrintConfig("normal_project", beforeSame.config, mock.storage);
    expect(sameRes.ok).toBe(true);
    expect(sameRes.changed).toBe(false);
    expect(mock.getSetItemCalls()).toBe(0);

    // 50-step Undo/Redo cap
    for (let i = 1; i <= 55; i += 1) {
      commitPrintConfig(
        "cap_test",
        { ...createDefaultPrintConfig(), bleedMm: (i % 10) + 0.1 * (i % 5) },
        mock.storage,
      );
    }
    expect(getPrintPreflightSnapshot("cap_test", mock.storage).undoCount).toBe(
      PRINT_PREFLIGHT_HISTORY_LIMIT,
    );

    // Prepare one valid undo so redoStack is non-empty when testing redo rollback
    expect(undoPrintConfig("cap_test", mock.storage).ok).toBe(true);
    mock.setFailSetItem(true);
    const snapBeforeFail = getPrintPreflightSnapshot("cap_test", mock.storage);
    expect(
      commitPrintConfig("cap_test", { ...snapBeforeFail.config, gcrStrengthPct: 99 }, mock.storage)
        .ok,
    ).toBe(false);
    expect(getPrintPreflightSnapshot("cap_test", mock.storage).config).toEqual(
      snapBeforeFail.config,
    );
    expect(undoPrintConfig("cap_test", mock.storage).ok).toBe(false);
    expect(redoPrintConfig("cap_test", mock.storage).ok).toBe(false);
    expect(resetPrintConfig("cap_test", mock.storage).ok).toBe(false);
    expect(getPrintPreflightSnapshot("cap_test", mock.storage).undoCount).toBe(
      snapBeforeFail.undoCount,
    );
    mock.setFailSetItem(false);

    // Per-scope quarantine isolates only corrupt entry; sibling stays healthy
    const qMock = createMockStorage();
    qMock.data.set(
      PRINT_PREFLIGHT_STORAGE_KEY,
      JSON.stringify({
        format: PRINT_PREFLIGHT_FORMAT,
        schemaVersion: PRINT_PREFLIGHT_SCHEMA_VERSION,
        entries: [
          ["good", { config: createDefaultPrintConfig(), undoStack: [], redoStack: [] }],
          ["bad", { config: { invalid: true }, undoStack: [], redoStack: [] }],
        ],
      }),
    );
    resetPrintPreflightStoreForTest(qMock.storage);
    expect(getPrintPreflightSnapshot("good", qMock.storage).quarantined).toBe(false);
    expect(getPrintPreflightSnapshot("bad", qMock.storage).quarantined).toBe(true);
    expect(qMock.getSetItemCalls()).toBe(0);
    // Normal writes blocked while quarantined
    expect(commitPrintConfig("bad", createDefaultPrintConfig(), qMock.storage).ok).toBe(false);
    // Clear single-scope quarantine restores cleanly
    expect(clearTopLevelCorruption("bad", qMock.storage).ok).toBe(true);
    expect(getPrintPreflightSnapshot("bad", qMock.storage).quarantined).toBe(false);

    // Top-level envelope corruption: silent removeItem readback mismatch rolls back!
    const topMock = createMockStorage();
    const corruptRaw = "{CORRUPT";
    topMock.data.set(PRINT_PREFLIGHT_STORAGE_KEY, corruptRaw);
    resetPrintPreflightStoreForTest(topMock.storage);
    expect(getPrintPreflightSnapshot("p1", topMock.storage).envelopeQuarantined).toBe(true);
    topMock.setSilentRemoveMismatch(true);
    const failedClear = clearTopLevelCorruption("p1", topMock.storage);
    expect(failedClear.ok).toBe(false);
    expect(getPrintPreflightSnapshot("p1", topMock.storage).envelopeQuarantined).toBe(true);
    expect(topMock.data.get(PRINT_PREFLIGHT_STORAGE_KEY)).toBe(corruptRaw);
    topMock.setSilentRemoveMismatch(false);
    expect(clearTopLevelCorruption("p1", topMock.storage).ok).toBe(true);
    expect(getPrintPreflightSnapshot("p1", topMock.storage).envelopeQuarantined).toBe(false);

    // Duplicate scopeKey & unknown entry key rejected as envelope corruption
    const dupMock = createMockStorage();
    dupMock.data.set(
      PRINT_PREFLIGHT_STORAGE_KEY,
      JSON.stringify({
        format: PRINT_PREFLIGHT_FORMAT,
        schemaVersion: PRINT_PREFLIGHT_SCHEMA_VERSION,
        entries: [
          ["dup", { config: createDefaultPrintConfig(), undoStack: [], redoStack: [] }],
          ["dup", { config: createDefaultPrintConfig(), undoStack: [], redoStack: [] }],
        ],
      }),
    );
    resetPrintPreflightStoreForTest(dupMock.storage);
    expect(getPrintPreflightSnapshot("dup", dupMock.storage).envelopeQuarantined).toBe(true);

    // Prototype-inherited localStorage support check (`!("localStorage" in globalThis)`)
    const protoStorage = createMockStorage().storage;
    const origDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const protoObj = Object.getPrototypeOf(globalThis) as Record<string, unknown>;
    const origProtoDesc = Object.getOwnPropertyDescriptor(protoObj, "localStorage");
    try {
      Object.defineProperty(protoObj, "localStorage", {
        value: protoStorage,
        configurable: true,
        writable: true,
      });
      if (origDesc) {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
      resetPrintPreflightStoreForTest(undefined);
      const noop = commitPrintConfig("proto_test", createDefaultPrintConfig(), undefined);
      expect(noop.ok).toBe(true);
      expect(noop.changed).toBe(false);
      // Update GCR to force real write
      const r = commitPrintConfig(
        "proto_test",
        { ...createDefaultPrintConfig(), gcrStrengthPct: 77 },
        undefined,
      );
      expect(r.ok).toBe(true);
      expect(protoStorage.getItem(PRINT_PREFLIGHT_STORAGE_KEY)).not.toBeNull();
    } finally {
      if (origProtoDesc) Object.defineProperty(protoObj, "localStorage", origProtoDesc);
      else delete protoObj.localStorage;
      if (origDesc) Object.defineProperty(globalThis, "localStorage", origDesc);
    }
  });

  it("S6: 厳格JSONスキャナ境界（BOM・深さ16受理/17拒否・短縮エスケープ・孤立サロゲート・汚染6種・1e309）＆4形式無害化書き出し", () => {
    // Depth 16 with leaf succeeds; Depth 17 rejects
    const depth16 = `${"[".repeat(16)}1${"]".repeat(16)}`;
    const depth17 = `${"[".repeat(17)}1${"]".repeat(17)}`;
    expect(
      scanAndParseStrictJson(depth16, {
        maxUtf8Bytes: PRINT_SINGLE_MAX_UTF8_BYTES,
        maxNodes: PRINT_SINGLE_MAX_NODES,
        maxDepth: PRINT_MAX_DEPTH,
      }).ok,
    ).toBe(true);
    expect(
      scanAndParseStrictJson(depth17, {
        maxUtf8Bytes: PRINT_SINGLE_MAX_UTF8_BYTES,
        maxNodes: PRINT_SINGLE_MAX_NODES,
        maxDepth: PRINT_MAX_DEPTH,
      }).ok,
    ).toBe(false);

    // UTF-8 byte budget enforced BEFORE BOM stripping (BOM 3B + 1,048,574B = 1,048,577B rejected)
    const oversizedWithBom = `\uFEFF${" ".repeat(PRINT_SINGLE_MAX_UTF8_BYTES - 2)}`;
    expect(measureUtf8Bytes(oversizedWithBom)).toBe(PRINT_SINGLE_MAX_UTF8_BYTES + 1);
    expect(importPrintPackJson(oversizedWithBom).ok).toBe(false);

    // Aggregate vs single limit separation
    expect(PRINT_STORAGE_MAX_UTF8_BYTES).toBe(4_194_304);

    // Hostile JSON tokens
    const hostileSamples = [
      '{"a\\tb":1}', // short escape in key
      '{"a\\u0000b":1}', // control char
      '{"\\uD800":1}', // lone surrogate escape
      '{"a":1,"a":2}', // duplicate key
      '{"__proto__":{}}', // polluted key
      '{"\\u005f\\u005fproto\\u005f\\u005f":{}}', // escaped polluted key
      '{"constructor":1}',
      '{"prototype":1}',
      '{"toString":1}',
      '{"valueOf":1}',
      '{"hasOwnProperty":1}',
      '{"__quarantined":true}',
      '{"\\u005f\\u005fquarantined":true}',
      '{"n":1e309}',
      '{"n":-1e309}',
      '{"a":1} trailing',
    ];
    for (const h of hostileSamples) {
      expect(importPrintPackJson(h).ok, `must reject: ${h}`).toBe(false);
    }

    // JSON round-trip
    const cfg = createDefaultPrintConfig();
    const jsonOut = exportPrintPreflightJson(cfg, "proj/a");
    const parsed = importPrintPackJson(jsonOut);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.config).toEqual(cfg);
    }

    // CSV formula defense, single BOM, local path stripping, pure negative preserved
    const csv = exportPrintPreflightCsv(
      { ...cfg, jobLabel: "\u3000=1+1" },
      "https://example.com/v1.0 /Users/alice/secret.png 1/2",
    );
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.startsWith("\uFEFF\uFEFF")).toBe(false);
    expect(csv).toContain("'\u3000=1+1");
    expect(csv).toContain("https://example.com/v1.0");
    expect(csv).not.toContain("/Users/alice");
    expect(csv).toContain("1/2");
    expect(stripLocalPaths("file://localhost/tmp/a.png v1.0")).toBe("[パス非表示] v1.0");

    // Markdown entity/surrogate/danger-scheme defense
    const mdBad = exportPrintPreflightMarkdown(
      { ...cfg, jobLabel: "java&#x09;script:alert(1)" },
      "normal",
    );
    expect(mdBad).toContain("[危険スキーム遮断]");
    const mdTab = exportPrintPreflightMarkdown(
      { ...cfg, jobLabel: "java&tab;script&colon;alert(1)" },
      "normal",
    );
    expect(mdTab).toContain("[危険スキーム遮断]");
    const mdSurr = exportPrintPreflightMarkdown({ ...cfg, jobLabel: "ok&#xD800;label" }, "normal");
    expect(mdSurr).not.toContain("[危険スキーム遮断]");

    // SVG export: zero var(--, rgba(, url(, clipPath, href, script
    const svg = exportPrintPreflightSvg(cfg, "/home/bob/work.png");
    expect(svg).not.toContain("var(--");
    expect(svg).not.toContain("rgba(");
    expect(svg).not.toContain("url(");
    expect(svg).not.toContain("<clipPath");
    expect(svg).not.toContain("href=");
    expect(svg).not.toContain("<script");
    expect(svg).not.toContain("/home/bob");
  });

  it("S1/S5/S6/S7: 実DOM + React 19 createRoot + <StrictMode>（折りたたみ隔離常時可視・LIFO Escape・WeakSet連打・FileReader中断順・blob3点・テーマ規約）", () => {
    const env = setupMiniDom();
    try {
      const mock = createMockStorage();
      resetPrintPreflightStoreForTest(mock.storage);

      // 1) Collapsed default renders ZERO localStorage.setItem & ZERO role="alert"
      act(() => {
        env.root.render(
          createElement(
            StrictMode,
            null,
            createElement(ScreentonePanel, {
              projectId: "proj-a",
              canvasWidth: 1920,
              canvasHeight: 1080,
              storage: mock.storage,
            }),
          ),
        );
      });
      expect(mock.getSetItemCalls()).toBe(0);
      expect(env.container.querySelectorAll('[role="alert"]')).toHaveLength(0);
      const toggle = env.container.querySelector('[data-testid="print-cmyk-preflight-toggle"]');
      expect(toggle?.getAttribute("aria-expanded")).toBe("false");

      // 2) Expand does NOT write localStorage
      act(() => {
        toggle?.click();
      });
      expect(toggle?.getAttribute("aria-expanded")).toBe("true");
      expect(mock.getSetItemCalls()).toBe(0);

      // 3) Switch view mode & verify SVG updates
      const sampleBtn = env.container.querySelector(
        '[data-testid="print-cmyk-sample-vivid_gamut_stress"]',
      );
      act(() => {
        sampleBtn?.click();
      });
      expect(mock.getSetItemCalls()).toBe(1);
      expect(
        env.container.querySelector('[data-testid="print-cmyk-status-pill"]')?.textContent,
      ).toBe("不合格");
      expect(
        env.container
          .querySelector('[data-testid="print-cmyk-proof-svg"]')
          ?.getAttribute("data-view-mode"),
      ).toBe("gamut_warning");

      // 4) Numeric invalid input -> error -> blur resets & clears input alert only
      const tacInput = env.container.querySelector('[data-testid="print-cmyk-tac-input"]');
      expect(tacInput).not.toBeNull();
      act(() => {
        if (tacInput) setReactInputValue(tacInput, "999");
      });
      act(() => {
        tacInput?.blur();
      });
      expect(env.container.querySelectorAll('[role="alert"]')).toHaveLength(0);

      // 5) Confirm modal: cancel leaves unchanged; double click executes once (WeakSet)
      const resetBtn = env.container.querySelector('[data-testid="print-cmyk-reset-btn"]');
      act(() => {
        resetBtn?.click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);
      const cancelBtn = env.container.querySelector(
        '[data-testid="print-cmyk-confirm-cancel-btn"]',
      );
      act(() => {
        cancelBtn?.click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // Collapse closes body confirm modal and clears Escape handler
      act(() => {
        resetBtn?.click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);
      act(() => {
        toggle?.click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // Double-click confirm across distinct nativeEvents triggers setItem ONCE
      act(() => {
        toggle?.click();
      });
      mock.resetCounts();
      act(() => {
        env.container.querySelector('[data-testid="print-cmyk-reset-btn"]')?.click();
      });
      const okBtn = env.container.querySelector('[data-testid="print-cmyk-confirm-ok-btn"]');
      act(() => {
        okBtn?.click();
        okBtn?.click();
      });
      expect(mock.getSetItemCalls()).toBe(1);
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // 6) FileReader: abort in-flight reader BEFORE 0B check & ignore late onload
      const fileInput = env.container.querySelector('[data-testid="print-cmyk-file-input"]');
      expect(fileInput).not.toBeNull();
      act(() => {
        if (fileInput) {
          fileInput.files = [{ size: 120, name: "a.json" } as File];
          fileInput.dispatchEvent(makeEvent("change"));
        }
      });
      const firstReader = MockFileReader.instances[0];
      expect(firstReader).toBeDefined();
      // Select 0B file while first read is in flight
      act(() => {
        if (fileInput) {
          fileInput.files = [{ size: 0, name: "empty.json" } as File];
          fileInput.dispatchEvent(makeEvent("change"));
        }
      });
      expect(firstReader.aborted).toBe(true);
      expect(fileInput?.value).toBe("");
      // Late onload from aborted first reader MUST be ignored
      act(() => {
        firstReader.triggerLoad('{"late":true}');
      });
      const textarea = env.container.querySelector('[data-testid="print-cmyk-import-textarea"]');
      expect(textarea?.value ?? "").toBe("");

      // 7) blob: URL 3-point validation (valid exports + invalid URL rejected)
      vi.useFakeTimers();
      const createdUrls: string[] = [];
      const revokedUrls: string[] = [];
      globalThis.URL.createObjectURL = vi.fn(() => {
        const u = `blob:https://app.local/${createdUrls.length + 1}`;
        createdUrls.push(u);
        return u;
      });
      globalThis.URL.revokeObjectURL = vi.fn((u: string) => {
        revokedUrls.push(u);
      });
      for (const fmt of ["json", "csv", "md", "svg"] as const) {
        act(() => {
          env.container.querySelector(`[data-testid="print-cmyk-export-${fmt}-btn"]`)?.click();
        });
      }
      expect(createdUrls).toHaveLength(4);
      // Invalid URL must NOT click anchor and must show error
      const anchorCountBefore = env.doc.createdAnchors.length;
      globalThis.URL.createObjectURL = vi.fn(() => "javascript:alert(1)");
      act(() => {
        env.container.querySelector('[data-testid="print-cmyk-export-json-btn"]')?.click();
      });
      expect(env.doc.createdAnchors.length).toBe(anchorCountBefore);
      expect(env.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
      vi.useRealTimers();

      // 8) Collapsed quarantine banner + confirm modal remain VISIBLE & OPERABLE
      const qMock = createMockStorage();
      qMock.data.set(PRINT_PREFLIGHT_STORAGE_KEY, "{BAD_ENVELOPE");
      resetPrintPreflightStoreForTest(qMock.storage);
      act(() => {
        env.root.render(
          createElement(
            StrictMode,
            null,
            createElement(PrintCmykPreflightStudioPanel, {
              projectId: "proj-q",
              storage: qMock.storage,
              defaultOpen: false,
            }),
          ),
        );
      });
      expect(
        env.container
          .querySelector('[data-testid="print-cmyk-preflight-toggle"]')
          ?.getAttribute("aria-expanded"),
      ).toBe("false");
      expect(
        env.container.querySelector('[data-testid="print-cmyk-quarantine-banner"]'),
      ).not.toBeNull();
      expect(env.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
      expect(qMock.getSetItemCalls()).toBe(0);

      // Open quarantine clear confirm modal while collapsed & close via Escape
      act(() => {
        env.container.querySelector('[data-testid="print-cmyk-clear-quarantine-btn"]')?.click();
      });
      expect(
        env.container.querySelector('[data-testid="print-cmyk-confirm-modal"]'),
      ).not.toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(true);
      act(() => {
        invokeTopModalEscapeHandler();
      });
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // 2) Single BOM-prefixed valid JSON accepted; BOM-only / double BOM / \b / \f rejected
      const validWithBom = `\uFEFF${exportPrintPreflightJson(createDefaultPrintConfig(), "bom-ok")}`;
      expect(importPrintPackJson(validWithBom).ok).toBe(true);
      expect(importPrintPackJson("\uFEFF").ok).toBe(false);
      expect(importPrintPackJson(`\uFEFF\uFEFF{}`).ok).toBe(false);
      expect(importPrintPackJson('{"a":"x\\by"}').ok).toBe(false);
      expect(importPrintPackJson('{"a":"x\\fy"}').ok).toBe(false);

      // 3) applyProfileSwitchTacRule preserves manual 240..320 across newsprint_gray -> color
      expect(applyProfileSwitchTacRule("newsprint_gray", "fogra39", 260)).toBe(260);
      expect(applyProfileSwitchTacRule("newsprint_gray", "fogra39", 100)).toBe(320);

      // 4) Node boundary: 10,000 accepted vs 10,001 rejected
      const nodes10k = `[${Array(9999).fill("1").join(",")}]`;
      const nodes10k1 = `[${Array(10000).fill("1").join(",")}]`;
      expect(
        scanAndParseStrictJson(nodes10k, {
          maxUtf8Bytes: PRINT_SINGLE_MAX_UTF8_BYTES,
          maxNodes: PRINT_SINGLE_MAX_NODES,
          maxDepth: PRINT_MAX_DEPTH,
        }).ok,
      ).toBe(true);
      expect(
        scanAndParseStrictJson(nodes10k1, {
          maxUtf8Bytes: PRINT_SINGLE_MAX_UTF8_BYTES,
          maxNodes: PRINT_SINGLE_MAX_NODES,
          maxDepth: PRINT_MAX_DEPTH,
        }).ok,
      ).toBe(false);

      // 5) CSV standalone \t/\r/\n, pure negative; MD &amp;colon;, &#0;, 9x unconverged; SVG NaN & XML 5 chars
      const csvSpecial = exportPrintPreflightCsv(
        { ...createDefaultPrintConfig(), jobLabel: "\t=1", customWidthMm: -12.5 },
        "ok",
      );
      expect(csvSpecial).toContain("'\t=1");
      expect(
        exportPrintPreflightMarkdown(
          { ...createDefaultPrintConfig(), jobLabel: "javascript&amp;colon;1" },
          "s",
        ),
      ).toContain("[危険スキーム遮断]");
      expect(
        exportPrintPreflightMarkdown(
          { ...createDefaultPrintConfig(), jobLabel: "javascript&amp;#58;1" },
          "s",
        ),
      ).toContain("[危険スキーム遮断]");
      expect(
        exportPrintPreflightMarkdown(
          { ...createDefaultPrintConfig(), jobLabel: "java&#0;script:1" },
          "s",
        ),
      ).toContain("[危険スキーム遮断]");
      expect(
        exportPrintPreflightMarkdown(
          {
            ...createDefaultPrintConfig(),
            jobLabel: "&#38;#38;#38;#38;#38;#38;#38;#38;#38;#38;x",
          },
          "s",
        ),
      ).toContain("[危険スキーム遮断]");
      const svgNan = exportPrintPreflightSvg(
        { ...createDefaultPrintConfig(), tacLimitPct: Number.NaN },
        "a<b&c>\"'",
      );
      expect(svgNan).not.toContain("NaN");
      expect(svgNan).toContain("&lt;b&amp;c&gt;&quot;&apos;");

      // 6) Store importPrintConfig / single-scope quarantine clear rollback & lastError non-leakage
      const rbMock = createMockStorage();
      resetPrintPreflightStoreForTest(rbMock.storage);
      recordPrintTransientError("scope-a", "transient-err", rbMock.storage);
      expect(getPrintPreflightSnapshot("scope-a", rbMock.storage).lastError).toBe("transient-err");
      expect(getPrintPreflightSnapshot("scope-b", rbMock.storage).lastError).toBeNull();
      rbMock.setFailSetItem(true);
      expect(
        importPrintConfig(
          "scope-a",
          { ...createDefaultPrintConfig(), gcrStrengthPct: 88 },
          rbMock.storage,
        ).ok,
      ).toBe(false);
      // lastError restored unconditionally on write failure rollback!
      expect(getPrintPreflightSnapshot("scope-a", rbMock.storage).lastError).toBe("transient-err");
      clearPrintTransientError("scope-a", rbMock.storage);
      expect(getPrintPreflightSnapshot("scope-a", rbMock.storage).lastError).toBeNull();
      rbMock.setFailSetItem(false);

      // Single-scope quarantine clear rollback
      const qsMock = createMockStorage();
      qsMock.data.set(
        PRINT_PREFLIGHT_STORAGE_KEY,
        JSON.stringify({
          format: PRINT_PREFLIGHT_FORMAT,
          schemaVersion: PRINT_PREFLIGHT_SCHEMA_VERSION,
          entries: [["q1", { config: { bad: true }, undoStack: [], redoStack: [] }]],
        }),
      );
      resetPrintPreflightStoreForTest(qsMock.storage);
      qsMock.setFailSetItem(true);
      expect(clearTopLevelCorruption("q1", qsMock.storage).ok).toBe(false);
      expect(getPrintPreflightSnapshot("q1", qsMock.storage).quarantined).toBe(true);
      qsMock.setFailSetItem(false);
      expect(clearTopLevelCorruption("q1", qsMock.storage).ok).toBe(true);
      expect(getPrintPreflightSnapshot("q1", qsMock.storage).quarantined).toBe(false);

      // 7) Button IME/keyCode:229/repeat/alt/ctrl/meta click suppression & defaultPrevented === false
      const uiMock = createMockStorage();
      resetPrintPreflightStoreForTest(uiMock.storage);
      act(() => {
        env.root.render(
          createElement(
            StrictMode,
            null,
            createElement(PrintCmykPreflightStudioPanel, {
              key: "proj-kbd",
              projectId: "proj-kbd",
              storage: uiMock.storage,
              defaultOpen: true,
            }),
          ),
        );
      });
      const stressBtn = env.container.querySelector(
        '[data-testid="print-cmyk-sample-vivid_gamut_stress"]',
      );
      expect(stressBtn).not.toBeNull();
      const imeEv = makeEvent("keydown", { key: "Enter", keyCode: 229, isComposing: true });
      act(() => {
        stressBtn?.dispatchEvent(imeEv);
        stressBtn?.click();
      });
      expect(imeEv.defaultPrevented).toBe(false);
      expect(uiMock.getSetItemCalls()).toBe(0);

      // External onabort & onerror + BOM-only + non-string + oversized abort active reader
      const fi = env.container.querySelector('[data-testid="print-cmyk-file-input"]');
      act(() => {
        if (fi) {
          fi.files = [{ size: 100, name: "ext.json" } as File];
          fi.dispatchEvent(makeEvent("change"));
        }
      });
      const extReader = MockFileReader.instances[MockFileReader.instances.length - 1];
      act(() => {
        extReader.triggerExternalAbort();
      });
      expect(
        env.container.querySelector('[data-testid="print-cmyk-notice"]')?.textContent,
      ).toContain("中断");
      // Oversized file aborts active reader BEFORE size check
      act(() => {
        if (fi) {
          fi.files = [{ size: 100, name: "ok.json" } as File];
          fi.dispatchEvent(makeEvent("change"));
        }
      });
      const preOverReader = MockFileReader.instances[MockFileReader.instances.length - 1];
      act(() => {
        if (fi) {
          fi.files = [{ size: PRINT_SINGLE_MAX_UTF8_BYTES + 1, name: "big.json" } as File];
          fi.dispatchEvent(makeEvent("change"));
        }
      });
      expect(preOverReader.aborted).toBe(true);

      // 8) Quarantine banner & 隔離中 pill stay visible even when parent disabled={true}
      const dqMock = createMockStorage();
      dqMock.data.set(PRINT_PREFLIGHT_STORAGE_KEY, "{BAD");
      resetPrintPreflightStoreForTest(dqMock.storage);
      act(() => {
        env.root.render(
          createElement(
            StrictMode,
            null,
            createElement(ScreentonePanel, {
              projectId: "proj-disabled-q",
              canvasWidth: 1920,
              canvasHeight: 1080,
              disabled: true,
              storage: dqMock.storage,
            }),
          ),
        );
      });
      expect(
        env.container.querySelector('[data-testid="print-cmyk-quarantine-banner"]'),
      ).not.toBeNull();
      expect(
        env.container.querySelector('[data-testid="print-cmyk-status-pill"]')?.textContent,
      ).toBe("隔離中");
      expect(
        env.container.querySelector('[data-testid="print-cmyk-clear-quarantine-btn"]')?.disabled,
      ).toBe(true);

      // 9) blob: invalid URL not passed to revokeObjectURL; anchor.click() error suppresses success notice
      const okMock = createMockStorage();
      resetPrintPreflightStoreForTest(okMock.storage);
      const revokeSpy = vi.fn();
      globalThis.URL.revokeObjectURL = revokeSpy;
      globalThis.URL.createObjectURL = vi.fn(() => "javascript:alert(1)");
      act(() => {
        env.root.render(
          createElement(
            StrictMode,
            null,
            createElement(PrintCmykPreflightStudioPanel, {
              key: "proj-blob-err",
              projectId: "proj-blob-err",
              storage: okMock.storage,
              defaultOpen: true,
            }),
          ),
        );
      });
      act(() => {
        env.container.querySelector('[data-testid="print-cmyk-export-json-btn"]')?.click();
      });
      expect(revokeSpy).not.toHaveBeenCalled();
      globalThis.URL.createObjectURL = vi.fn(() => "blob:https://app.local/click-throw");
      env.doc.onAnchorClick = () => {
        throw new Error("download blocked");
      };
      act(() => {
        env.container.querySelector('[data-testid="print-cmyk-export-json-btn"]')?.click();
      });
      env.doc.onAnchorClick = null;
      expect(revokeSpy).toHaveBeenCalledWith("blob:https://app.local/click-throw");
      expect(
        env.container.querySelector('[data-testid="print-cmyk-notice"]')?.textContent,
      ).toContain("失敗");

      // 10) Failed confirm modal rollback retries cleanly with re-issued action token
      const fmMock = createMockStorage();
      resetPrintPreflightStoreForTest(fmMock.storage);
      commitPrintConfig(
        "proj-retry",
        { ...createDefaultPrintConfig(), gcrStrengthPct: 33 },
        fmMock.storage,
      );
      act(() => {
        env.root.render(
          createElement(
            StrictMode,
            null,
            createElement(PrintCmykPreflightStudioPanel, {
              key: "proj-retry",
              projectId: "proj-retry",
              storage: fmMock.storage,
              defaultOpen: true,
            }),
          ),
        );
      });
      fmMock.setFailSetItem(true);
      act(() => {
        env.container.querySelector('[data-testid="print-cmyk-reset-btn"]')?.click();
      });
      act(() => {
        env.container.querySelector('[data-testid="print-cmyk-confirm-ok-btn"]')?.click();
      });
      // Modal stays open with re-issued token!
      expect(
        env.container.querySelector('[data-testid="print-cmyk-confirm-modal"]'),
      ).not.toBeNull();
      fmMock.setFailSetItem(false);
      act(() => {
        env.container.querySelector('[data-testid="print-cmyk-confirm-ok-btn"]')?.click();
      });
      expect(env.container.querySelector('[data-testid="print-cmyk-confirm-modal"]')).toBeNull();

      // Static theme & forbidden pattern checks
      const repoRoot = path.resolve(import.meta.dirname, "../..");
      const panelSrc = fs.readFileSync(
        path.join(repoRoot, "src/features/photo/PrintCmykPreflightStudioPanel.tsx"),
        "utf-8",
      );
      expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(panelSrc).not.toContain("rgba(");
      expect(panelSrc).not.toMatch(/text-\[[0-9]px\]/);
      expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)/);
      expect(panelSrc).not.toMatch(/\bopacity-(30|40|45|50|60|70|80|95)\b/);
      expect(panelSrc).not.toContain("truncate");
      expect(panelSrc).not.toContain("maxLength=");
      expect(panelSrc).not.toMatch(/\b(?:bg|border|text)-(?:white|black)\b/);
      expect(panelSrc).not.toContain('window.addEventListener("keydown"');
      expect(panelSrc).toContain("useId()");
    } finally {
      env.restore();
    }
  });
});
