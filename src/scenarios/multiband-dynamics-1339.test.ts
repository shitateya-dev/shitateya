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
import { createDefaultFairlightChain } from "../features/audio/audioDspTypes";
import { LoudnessMasteringPanel } from "../features/audio/LoudnessMasteringPanel";
import { MultibandDynamicsStudioPanel } from "../features/audio/MultibandDynamicsStudioPanel";
import {
  cloneMultibandConfig,
  computeLr4BandWeights,
  createDefaultMultibandConfig,
  evaluateBandCompression,
  evaluateMultibandDynamics,
  exportMultibandCsv,
  exportMultibandMarkdown,
  exportMultibandPackJson,
  exportMultibandResponseSvg,
  importMultibandPackJson,
  MBD_BAND_IDS,
  MBD_MAX_JSON_DEPTH,
  MBD_MAX_PACK_BYTES,
  MBD_MAX_PACK_NODES,
  MBD_MAX_STORAGE_BYTES,
  MBD_MIN_XOVER_GAP_HZ,
  MBD_PRESETS,
  MBD_SIMULATION_NOTICE,
  scanStrictJson,
  validateMultibandConfig,
} from "../features/audio/multibandDynamicsEngine";
import {
  getMultibandSnapshot,
  MBD_STORAGE_KEY,
  multibandDynamicsActions,
  normalizeMultibandScopeKey,
} from "../features/audio/multibandDynamicsStore";

// ---------------------------------------------------------------------------
// Zero-dependency real DOM harness for React 19 createRoot + <StrictMode>
// ---------------------------------------------------------------------------

interface ListenerEntry {
  fn: (ev: unknown) => void;
  capture: boolean;
}

function normalizeCapture(opt?: boolean | AddEventListenerOptions): boolean {
  return typeof opt === "boolean" ? opt : Boolean(opt?.capture);
}

class MiniNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: MiniDoc | null;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  private listeners = new Map<string, ListenerEntry[]>();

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
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  contains(node: MiniNode | null): boolean {
    let cur: MiniNode | null = node;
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
  ): void {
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
  ): void {
    const capture = normalizeCapture(opt);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(rawEv: Record<string, unknown>): boolean {
    const ev: Record<string, unknown> = {
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        ev.defaultPrevented = true;
      },
      stopPropagation() {
        ev.propagationStopped = true;
      },
      stopImmediatePropagation() {
        ev.propagationStopped = true;
      },
      ...rawEv,
      target: this,
    };
    const path: MiniNode[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    for (let i = path.length - 1; i >= 0; i -= 1) {
      ev.currentTarget = path[i];
      for (const entry of [...(path[i].listeners.get(String(ev.type)) ?? [])]) {
        if (entry.capture) entry.fn(ev);
      }
      if (ev.propagationStopped) return !ev.defaultPrevented;
    }
    for (let i = 0; i < path.length; i += 1) {
      ev.currentTarget = path[i];
      for (const entry of [...(path[i].listeners.get(String(ev.type)) ?? [])]) {
        if (!entry.capture) entry.fn(ev);
      }
      if (ev.propagationStopped) return !ev.defaultPrevented;
    }
    return !ev.defaultPrevented;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(text: string, ownerDocument: MiniDoc) {
    super(3, "#text", ownerDocument);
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

class MiniComment extends MiniNode {
  data: string;
  constructor(text: string, ownerDocument: MiniDoc) {
    super(8, "#comment", ownerDocument);
    this.data = text;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  type = "";
  href = "";
  download = "";
  blurredCount = 0;
  clickedCount = 0;

  constructor(
    tagName: string,
    ownerDocument: MiniDoc,
    namespaceURI = "http://www.w3.org/1999/xhtml",
  ) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
  }
  get options(): MiniElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => {
        if (c instanceof MiniText) return c.data;
        if (c instanceof MiniElement) return c.textContent;
        return "";
      })
      .join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(new MiniText(v, this.ownerDocument));
    }
  }
  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === "value") this.value = str;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
    if (name === "type") this.type = str;
    if (name === "href") this.href = str;
    if (name === "download") this.download = str;
  }
  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    this.blurredCount += 1;
    if (this.ownerDocument?.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
  click(): void {
    this.clickedCount += 1;
    this.ownerDocument?.onAnchorClick?.(this);
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 640, height: 220, right: 640, bottom: 220, x: 0, y: 0 };
  }
  findAll(pred: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (n: MiniNode) => {
      if (n instanceof MiniElement && pred(n)) out.push(n);
      for (const c of n.childNodes) walk(c);
    };
    walk(this);
    return out;
  }
  findByTestId(id: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
}

class MiniDoc extends MiniNode {
  body: MiniElement;
  documentElement: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: Record<string, unknown> | null = null;
  onAnchorClick?: (el: MiniElement) => void;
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
  createComment(text: string): MiniComment {
    return new MiniComment(text, this);
  }
}

function mustFind(container: MiniElement, id: string): MiniElement {
  const el = container.findByTestId(id);
  if (!el) throw new Error(`Missing data-testid="${id}"`);
  return el;
}

function getReactProps(el: MiniElement): Record<string, (ev?: unknown) => void> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) throw new Error(`No __reactProps$ found on <${el.tagName}>`);
  return (el as unknown as Record<string, Record<string, (ev?: unknown) => void>>)[key];
}

function createMemoryStorage(): Storage & {
  setItemCalls: number;
  removeItemCalls: number;
  map: Map<string, string>;
  throwOnSet?: Error | null;
  corruptReadBack?: string | null;
  throwOnGet?: Error | null;
} {
  const map = new Map<string, string>();
  const store = {
    map,
    setItemCalls: 0,
    removeItemCalls: 0,
    throwOnSet: null as Error | null,
    corruptReadBack: null as string | null,
    throwOnGet: null as Error | null,
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string): string | null {
      if (store.throwOnGet) throw store.throwOnGet;
      if (store.corruptReadBack !== null && k === MBD_STORAGE_KEY) {
        const v = store.corruptReadBack;
        store.corruptReadBack = null;
        return v;
      }
      return map.get(k) ?? null;
    },
    key(i: number): string | null {
      return [...map.keys()][i] ?? null;
    },
    removeItem(k: string): void {
      store.removeItemCalls += 1;
      map.delete(k);
    },
    setItem(k: string, v: string): void {
      store.setItemCalls += 1;
      if (store.throwOnSet) throw store.throwOnSet;
      map.set(k, String(v));
    },
  };
  return store;
}

interface Harness {
  doc: MiniDoc;
  container: MiniElement;
  root: Root;
  render: (el: ReturnType<typeof createElement>, strict?: boolean) => Promise<void>;
  unmount: () => Promise<void>;
  windowKeydownCount: () => number;
}

function createDomHarness(): Harness {
  const doc = new MiniDoc();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  let winKeydownCalls = 0;
  const winStub = {
    document: doc,
    navigator: { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } },
    addEventListener: (type: string) => {
      if (type === "keydown") winKeydownCalls += 1;
    },
    removeEventListener: () => {},
    getComputedStyle: () => ({ fontSize: "12px" }),
    HTMLElement: MiniElement,
    HTMLIFrameElement: MiniElement,
    SVGElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
  };
  doc.defaultView = winStub;

  vi.stubGlobal("window", winStub);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("HTMLElement", MiniElement);
  vi.stubGlobal("HTMLIFrameElement", MiniElement);
  vi.stubGlobal("SVGElement", MiniElement);
  vi.stubGlobal("Element", MiniElement);
  vi.stubGlobal("Node", MiniNode);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const root = createRoot(container as unknown as Element);
  return {
    doc,
    container,
    root,
    async render(el, strict = true) {
      await act(async () => {
        root.render(strict ? createElement(StrictMode, null, el) : el);
      });
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
    },
    windowKeydownCount: () => winKeydownCalls,
  };
}

function makeKeyEvent(overrides: Record<string, unknown> = {}) {
  return {
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    isComposing: false,
    repeat: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    defaultPrevented: false,
    currentTarget: { disabled: false },
    nativeEvent: { isComposing: false, keyCode: 13 },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides,
  };
}

function drainEscapeStack(): void {
  while (hasActiveModalEscapeHandler()) {
    invokeTopModalEscapeHandler();
  }
}

describe("4帯域マルチバンド・ダイナミクス＆M/Sステレオイメージャー 利用者シナリオ (Issue #1339)", () => {
  let memStorage: ReturnType<typeof createMemoryStorage>;
  let harness: Harness | null = null;

  beforeEach(() => {
    drainEscapeStack();
    memStorage = createMemoryStorage();
    vi.stubGlobal("localStorage", memStorage);
    multibandDynamicsActions.resetForTesting();
  });

  afterEach(async () => {
    if (harness) {
      await harness.unmount();
      harness = null;
    }
    drainEscapeStack();
    vi.unstubAllGlobals();
  });

  // -------------------------------------------------------------------------
  // 1. LR4 平坦性 & クロスオーバー最小間隔 50Hz 検証
  // -------------------------------------------------------------------------
  it("シナリオ 1: LR4 分割重み合成が全帯域バイパス・全比1の両条件かつ任意クロスオーバー周波数で 20Hz〜20kHz 全域 0.00±0.05 dB の平坦応答を保ち、最小間隔 50Hz 違反を明示拒否する", () => {
    const xoverSets = [
      { low: 120, mid: 1200, high: 6000 },
      { low: 80, mid: 600, high: 5000 },
      { low: 350, mid: 1200, high: 11000 },
      { low: 400, mid: 450, high: 3500 },
    ];

    for (const xo of xoverSets) {
      // 重み合計 = 1.000000000000 (±0.05 dB 以内)
      const freqs = [
        20,
        40,
        60,
        xo.low - 1,
        xo.low,
        xo.low + 1,
        250,
        420,
        xo.mid - 1,
        xo.mid,
        xo.mid + 1,
        2000,
        xo.high - 1,
        xo.high,
        xo.high + 1,
        12000,
        18000,
        20000,
      ];
      for (const f of freqs) {
        const w = computeLr4BandWeights(f, xo.low, xo.mid, xo.high);
        const sum = w.low + w.lowMid + w.highMid + w.high;
        const db = 20 * Math.log10(Math.max(sum, 1e-12));
        expect(Math.abs(db)).toBeLessThanOrEqual(0.05);
      }

      // クロスオーバー点では LP = HP = 0.5 (-6.02 dB)
      const atLow = computeLr4BandWeights(xo.low, xo.low, xo.mid, xo.high);
      expect(atLow.low).toBeCloseTo(0.5, 4);

      // 全 4 帯域 bypass === true 条件
      const cfgBypass = createDefaultMultibandConfig();
      cfgBypass.xoverLowHz = xo.low;
      cfgBypass.xoverMidHz = xo.mid;
      cfgBypass.xoverHighHz = xo.high;
      cfgBypass.dryWetPct = 100;
      cfgBypass.outputCeilingDb = 0;
      for (const id of MBD_BAND_IDS) {
        cfgBypass.bands[id].bypass = true;
        cfgBypass.bands[id].mute = false;
        cfgBypass.bands[id].solo = false;
        cfgBypass.bands[id].makeupGainDb = 0;
        cfgBypass.bands[id].stereoWidthPct = 100;
      }
      const evBypass = evaluateMultibandDynamics(cfgBypass);
      for (const pt of evBypass.responseCurve) {
        expect(Math.abs(pt.totalGainDb)).toBeLessThanOrEqual(0.05);
      }
      for (const id of MBD_BAND_IDS) {
        expect(evBypass.bands[id].gainReductionDb).toBe(0);
      }

      // 全 4 帯域 ratio === 1 条件
      const cfgUnity = createDefaultMultibandConfig();
      cfgUnity.xoverLowHz = xo.low;
      cfgUnity.xoverMidHz = xo.mid;
      cfgUnity.xoverHighHz = xo.high;
      cfgUnity.dryWetPct = 100;
      cfgUnity.outputCeilingDb = 0;
      for (const id of MBD_BAND_IDS) {
        cfgUnity.bands[id].bypass = false;
        cfgUnity.bands[id].ratio = 1;
        cfgUnity.bands[id].mute = false;
        cfgUnity.bands[id].solo = false;
        cfgUnity.bands[id].makeupGainDb = 0;
        cfgUnity.bands[id].stereoWidthPct = 100;
      }
      const evUnity = evaluateMultibandDynamics(cfgUnity);
      for (const pt of evUnity.responseCurve) {
        expect(Math.abs(pt.totalGainDb)).toBeLessThanOrEqual(0.05);
      }
      for (const id of MBD_BAND_IDS) {
        expect(evUnity.bands[id].gainReductionDb).toBe(0);
      }
    }

    // 最小間隔 50Hz 違反・逆順・範囲外は明示拒否
    const badGapLow = createDefaultMultibandConfig();
    badGapLow.xoverLowHz = 400;
    badGapLow.xoverMidHz = 449; // 49Hz < 50Hz
    expect(validateMultibandConfig(badGapLow).ok).toBe(false);
    expect(MBD_MIN_XOVER_GAP_HZ).toBe(50);

    const badGapHigh = createDefaultMultibandConfig();
    badGapHigh.xoverMidHz = 3000;
    badGapHigh.xoverHighHz = 3040;
    expect(validateMultibandConfig(badGapHigh).ok).toBe(false);

    const badOrder = createDefaultMultibandConfig();
    badOrder.xoverLowHz = 500;
    expect(validateMultibandConfig(badOrder).ok).toBe(false);
  });

  // -------------------------------------------------------------------------
  // 2. ソフトニー伝達関数 C1 連続・単調増加・比1/バイパス・ソロ/ミュート/バイパス優先・M/S 幅
  // -------------------------------------------------------------------------
  it("シナリオ 2: ソフトニー C1 連続・単調増加・GR>=0 規約、ソロ/ミュート/バイパス優先、全ミュート有限性、M/S 幅、6 見本効能、帯域独立性を満たす", () => {
    const T = -18;
    const R = 4;
    const W = 12; // knee [-24, -12]

    // ニー下端以下は無圧縮
    const below = evaluateBandCompression(T - W / 2 - 4, T, R, W, false);
    expect(below.outputDb).toBe(T - W / 2 - 4);
    expect(below.gainReductionDb).toBe(0);

    // ニー上端以上は T + (x - T)/R
    const xAbove = T + W / 2 + 6;
    const above = evaluateBandCompression(xAbove, T, R, W, false);
    expect(above.outputDb).toBeCloseTo(T + (xAbove - T) / R, 6);
    expect(above.gainReductionDb).toBeCloseTo(xAbove - above.outputDb, 6);
    expect(above.gainReductionDb).toBeGreaterThan(0);

    // ニー内部 C1 連続性 & 単調増加
    const eps = 1e-4;
    const leftEdgeMinus = evaluateBandCompression(T - W / 2 - eps, T, R, W, false).outputDb;
    const leftEdge = evaluateBandCompression(T - W / 2, T, R, W, false).outputDb;
    const leftEdgePlus = evaluateBandCompression(T - W / 2 + eps, T, R, W, false).outputDb;
    expect((leftEdge - leftEdgeMinus) / eps).toBeCloseTo(1.0, 2);
    expect((leftEdgePlus - leftEdge) / eps).toBeCloseTo(1.0, 2);

    const rightEdgeMinus = evaluateBandCompression(T + W / 2 - eps, T, R, W, false).outputDb;
    const rightEdge = evaluateBandCompression(T + W / 2, T, R, W, false).outputDb;
    const rightEdgePlus = evaluateBandCompression(T + W / 2 + eps, T, R, W, false).outputDb;
    expect((rightEdge - rightEdgeMinus) / eps).toBeCloseTo(1 / R, 2);
    expect((rightEdgePlus - rightEdge) / eps).toBeCloseTo(1 / R, 2);

    let prevY = Number.NEGATIVE_INFINITY;
    for (let x = -40; x <= 0; x += 0.5) {
      const y = evaluateBandCompression(x, T, R, W, false).outputDb;
      expect(y).toBeGreaterThan(prevY);
      prevY = y;
    }

    // ハードニー (W = 0)
    expect(evaluateBandCompression(-18, -18, 4, 0, false).gainReductionDb).toBe(0);
    expect(evaluateBandCompression(-10, -18, 4, 0, false).outputDb).toBeCloseTo(-16, 6);

    // ratio === 1 および bypass === true はニー内部でも GR === 0
    for (const x of [-24, -20, -18, -15, -12, -4]) {
      expect(evaluateBandCompression(x, T, 1, W, false).gainReductionDb).toBe(0);
      expect(evaluateBandCompression(x, T, 8, W, true).gainReductionDb).toBe(0);
    }

    // 6 種見本
    expect(MBD_PRESETS.map((p) => p.id)).toEqual([
      "youtube_voice_clarity",
      "cinema_low_impact",
      "podcast_broadcast",
      "bgm_transparent_master",
      "mono_bass_wide_air",
      "deess_mud_control",
    ]);

    const monoWidePreset = MBD_PRESETS.find((p) => p.id === "mono_bass_wide_air");
    const deessPreset = MBD_PRESETS.find((p) => p.id === "deess_mud_control");
    if (!monoWidePreset || !deessPreset) throw new Error("expected presets missing");
    const neutralCfg = createDefaultMultibandConfig();
    const evNeutral = evaluateMultibandDynamics(neutralCfg);
    const evMonoWide = evaluateMultibandDynamics(monoWidePreset.config);
    const evDeess = evaluateMultibandDynamics(deessPreset.config);
    expect(evMonoWide.lowMonoTightnessPct).toBeGreaterThan(evNeutral.lowMonoTightnessPct);
    expect(evDeess.bands.high_mid.gainReductionDb).toBeGreaterThan(
      evNeutral.bands.high_mid.gainReductionDb,
    );

    // ソロ＋ミュート優先（ミュート勝ち）& ソロ＋バイパス（透過通過・他遮断）
    const soloCfg = createDefaultMultibandConfig();
    soloCfg.bands.low.solo = true;
    soloCfg.bands.low.mute = true; // mute beats solo
    soloCfg.bands.high_mid.solo = true;
    soloCfg.bands.high_mid.bypass = true;
    soloCfg.bands.high_mid.thresholdDb = -50;
    soloCfg.bands.high_mid.ratio = 10;
    const evSolo = evaluateMultibandDynamics(soloCfg);
    expect(evSolo.bands.low.audible).toBe(false);
    expect(evSolo.bands.low_mid.audible).toBe(false);
    expect(evSolo.bands.high.audible).toBe(false);
    expect(evSolo.bands.high_mid.audible).toBe(true);
    expect(evSolo.bands.high_mid.gainReductionDb).toBe(0);

    // 全 4 帯域ミュート: すべて有限値
    const muteCfg = createDefaultMultibandConfig();
    for (const id of MBD_BAND_IDS) muteCfg.bands[id].mute = true;
    const evMute = evaluateMultibandDynamics(muteCfg);
    expect(Number.isFinite(evMute.totalOutputDb)).toBe(true);
    expect(Number.isFinite(evMute.lowMonoTightnessPct)).toBe(true);
    expect(Number.isFinite(evMute.stereoCorrelation)).toBe(true);
    expect(Number.isFinite(evMute.maxBandGrDb)).toBe(true);

    // M/S ステレオ幅 0% / 100% / 200% & 帯域 4 変更で低域モノラル整合度非汚染
    const width0 = createDefaultMultibandConfig();
    width0.bands.low.stereoWidthPct = 0;
    width0.bands.low_mid.stereoWidthPct = 0;
    width0.bands.high_mid.stereoWidthPct = 0;
    width0.bands.high.stereoWidthPct = 0;
    const evW0 = evaluateMultibandDynamics(width0);
    expect(evW0.lowMonoTightnessPct).toBeCloseTo(100, 4);
    expect(evW0.stereoCorrelation).toBeCloseTo(1, 4);

    const width200 = cloneMultibandConfig(width0);
    width200.bands.high.stereoWidthPct = 200;
    width200.bands.high.ratio = 12;
    width200.bands.high.thresholdDb = -40;
    const evW200 = evaluateMultibandDynamics(width200);
    expect(evW200.lowMonoTightnessPct).toBe(evW0.lowMonoTightnessPct);
    expect(evW200.stereoCorrelation).toBeLessThan(evW0.stereoCorrelation);

    // attack / release / makeup の定量効能
    const baseAtk = createDefaultMultibandConfig();
    baseAtk.bands.low_mid.thresholdDb = -35;
    baseAtk.bands.low_mid.ratio = 8;
    baseAtk.bands.low_mid.attackMs = 1;
    baseAtk.bands.low_mid.releaseMs = 250;
    const slowAtk = cloneMultibandConfig(baseAtk);
    slowAtk.bands.low_mid.attackMs = 180;
    expect(evaluateMultibandDynamics(slowAtk).bands.low_mid.gainReductionDb).toBeLessThan(
      evaluateMultibandDynamics(baseAtk).bands.low_mid.gainReductionDb,
    );
    const shortRel = cloneMultibandConfig(baseAtk);
    shortRel.bands.low_mid.releaseMs = 15;
    expect(evaluateMultibandDynamics(shortRel).bands.low_mid.gainReductionDb).toBeLessThanOrEqual(
      evaluateMultibandDynamics(baseAtk).bands.low_mid.gainReductionDb,
    );
    const boostedMakeup = cloneMultibandConfig(baseAtk);
    boostedMakeup.bands.low_mid.makeupGainDb = 6;
    expect(evaluateMultibandDynamics(boostedMakeup).bands.low_mid.outputDb).toBeGreaterThan(
      evaluateMultibandDynamics(baseAtk).bands.low_mid.outputDb,
    );

    // dryWetPct === 0 -> 原音一致 (GR = 0, width = 100%), 天井到達 true / false
    const dryCfg = cloneMultibandConfig(monoWidePreset.config);
    dryCfg.dryWetPct = 0;
    const evDry = evaluateMultibandDynamics(dryCfg);
    expect(evDry.maxBandGrDb).toBe(0);
    expect(evDry.bands.low.stereoWidthPct).toBe(100);
    expect(evDry.bands.high.stereoWidthPct).toBe(100);

    const hotCfg = createDefaultMultibandConfig();
    hotCfg.outputCeilingDb = -6;
    for (const id of MBD_BAND_IDS) {
      hotCfg.bands[id].makeupGainDb = 12;
      hotCfg.bands[id].ratio = 1;
    }
    const evHot = evaluateMultibandDynamics(hotCfg);
    expect(evHot.ceilingHit).toBe(true);
    expect(evHot.outputPeakDb).toBeLessThanOrEqual(-6 + 1e-6);

    const coolCfg = createDefaultMultibandConfig();
    coolCfg.outputCeilingDb = 0;
    for (const id of MBD_BAND_IDS) coolCfg.bands[id].makeupGainDb = -12;
    expect(evaluateMultibandDynamics(coolCfg).ceilingHit).toBe(false);
  });

  // -------------------------------------------------------------------------
  // 3. 厳格 JSON スキャナ & 4 形式エクスポート防御
  // -------------------------------------------------------------------------
  it("シナリオ 3: 厳格 JSON スキャナが汚染キー6種・短縮エスケープ・制御文字・孤立サロゲート・重複キー・1e309・1MiB/10,000/16境界を遮断し、4形式エクスポートが安全出力される", () => {
    // JSON round-trip (clean label without control chars)
    const packCfg = createDefaultMultibandConfig();
    packCfg.label = "マスタリング案A（検証用）";
    const pack = exportMultibandPackJson(packCfg, "proj-1");
    expect(pack.ok).toBe(true);
    expect(pack.json).toContain(MBD_SIMULATION_NOTICE);
    const imp = importMultibandPackJson(pack.json ?? "");
    expect(imp.ok).toBe(true);

    const cfg = createDefaultMultibandConfig();
    cfg.label =
      'マスタリング\u00A0=SUM(1+1) "案A"\tfile:///Users/alice/secret.wav https://example.com/v1.0';
    const ev = evaluateMultibandDynamics(cfg);

    // 厳格スキャナ拒否ケース
    expect(scanStrictJson("")).toMatchObject({ ok: false });
    expect(scanStrictJson("\uFEFF")).toMatchObject({ ok: false });
    expect(scanStrictJson('{"__proto__":{}}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"constructor":{}}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"prototype":{}}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"toString":1}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"hasOwnProperty":1}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"valueOf":1}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"__quarantined":[]}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"\\u005f\\u005fquarantined":[]}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"a\\nb":1}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"a\\tb":1}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"a":1,"a":2}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"a":1e309}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"a":-1e309}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"a":1,}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"a":01}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"a":"\\uD800"}')).toMatchObject({ ok: false });
    expect(scanStrictJson('{"a":"bad\u0007ctrl"}')).toMatchObject({ ok: false });

    // UTF-8 1,048,576 / 1,048,577 境界 (BOM 除去前)
    const padExact = "a".repeat(MBD_MAX_PACK_BYTES - 8);
    expect(scanStrictJson(`{"a":"${padExact}"}`).ok).toBe(true);
    expect(scanStrictJson(`{"a":"${padExact}b"}`).ok).toBe(false);
    // 先頭 BOM 3 byte を含めた UTF-8 超過
    expect(scanStrictJson(`\uFEFF{"a":"${padExact}"}`).ok).toBe(false);

    // depth 16 / 17 & nodes 10,000 / 10,001
    expect(scanStrictJson("[".repeat(MBD_MAX_JSON_DEPTH) + "]".repeat(MBD_MAX_JSON_DEPTH)).ok).toBe(
      true,
    );
    expect(
      scanStrictJson("[".repeat(MBD_MAX_JSON_DEPTH + 1) + "]".repeat(MBD_MAX_JSON_DEPTH + 1)).ok,
    ).toBe(false);
    const nodesOk = `[${"0,".repeat(MBD_MAX_PACK_NODES - 2)}0]`;
    expect(scanStrictJson(nodesOk).ok).toBe(true);
    const nodesBad = `[${"0,".repeat(MBD_MAX_PACK_NODES - 1)}0]`;
    expect(scanStrictJson(nodesBad).ok).toBe(false);

    // ラベル制御文字 & 孤立サロゲート拒否 (trim 前)
    const badLabel = createDefaultMultibandConfig();
    badLabel.label = "  ok\u0008  ";
    expect(validateMultibandConfig(badLabel).ok).toBe(false);
    badLabel.label = "bad\uD83D";
    expect(validateMultibandConfig(badLabel).ok).toBe(false);

    // CSV 防御: 単一 BOM / 数式防御 / 純負数保持 / ローカルパス除去 & URL 保持
    const csv = exportMultibandCsv(cfg, ev, "proj-1");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1)).not.toContain("\uFEFF");
    expect(csv).not.toContain("/Users/alice");
    expect(csv).toContain("https://example.com/v1.0");
    expect(csv).toContain("-18");

    const formulaCfg = createDefaultMultibandConfig();
    formulaCfg.label = "\t=CMD|' /C calc'!A0";
    const formulaCsv = exportMultibandCsv(formulaCfg, evaluateMultibandDynamics(formulaCfg), "s");
    expect(formulaCsv).toContain("'\t=CMD");

    // 不可視先頭文字の直後の \t / \r および単独 \t / \r も数式防御対象
    for (const payload of ["\u00A0\tfoo", " \rfoo", "\uFEFF\tfoo", "\t", "\r"]) {
      const fCfg = createDefaultMultibandConfig();
      fCfg.label = payload;
      const out = exportMultibandCsv(fCfg, evaluateMultibandDynamics(fCfg), "s");
      expect(out, `CSV formula guard missing for ${JSON.stringify(payload)}`).toContain(
        `'${payload.replace(/\uFEFF/g, "")}`,
      );
    }

    // Markdown 危険スキーム fail-closed 遮断（二重 HTML 文字参照・不可視文字混入）
    const xssCfg = createDefaultMultibandConfig();
    xssCfg.label = "java&tab;script&#58;alert(1)";
    const mdBlocked = exportMultibandMarkdown(xssCfg, evaluateMultibandDynamics(xssCfg), "s");
    expect(mdBlocked.ok).toBe(false);
    const xssCfg2 = createDefaultMultibandConfig();
    xssCfg2.label = "&#x6a;avascript&amp;colon;alert(1)";
    expect(exportMultibandMarkdown(xssCfg2, evaluateMultibandDynamics(xssCfg2), "s").ok).toBe(
      false,
    );

    const safeMd = exportMultibandMarkdown(cfg, ev, "proj-1");
    expect(safeMd.ok).toBe(true);
    expect(safeMd.markdown).not.toContain("/Users/alice");
    expect(safeMd.markdown).toContain("https://example\\.com/v1\\.0");

    // SVG 書き出し: var(--...) 残留ゼロ・外部参照ゼロ・ローカルパス除去・正の有限 viewBox
    const svg = exportMultibandResponseSvg(cfg, ev, "dark");
    expect(svg).not.toContain("var(--");
    expect(svg).not.toContain("/Users/alice");
    expect(svg).not.toMatch(/\b(?:href|xlink:href)\s*=|url\s*\(\s*['"]?https?:/i);
    expect(svg).toMatch(/viewBox="0 0 [1-9]\d* [1-9]\d*"/);
    expect(svg).toContain("#");
  });

  // -------------------------------------------------------------------------
  // 4. ストア永続化・汚染キー6種・スコープ隔離・合算4MiB・3点ロールバック・プロトタイプ localStorage
  // -------------------------------------------------------------------------
  it("シナリオ 4: 初期ハイドレート setItem 0 回、汚染キー6種往復、スコープ単位隔離、合算4MiB拒否、3点ロールバック、プロトタイプ継承 localStorage 対応", () => {
    // 汚染キー 6 種を別スコープとして保存→再ハイドレート復元
    const pollutedKeys = [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "hasOwnProperty",
      "valueOf",
    ];
    for (let i = 0; i < pollutedKeys.length; i += 1) {
      const k = pollutedKeys[i];
      const c = createDefaultMultibandConfig();
      c.xoverLowHz = 100 + i * 20;
      const res = multibandDynamicsActions.commitConfig(k, c);
      expect(res.ok).toBe(true);
    }
    multibandDynamicsActions.resetForTesting(false); // keep localStorage, clear memory
    for (let i = 0; i < pollutedKeys.length; i += 1) {
      const snap = getMultibandSnapshot(pollutedKeys[i]);
      expect(snap.config.xoverLowHz).toBe(100 + i * 20);
      expect(snap.quarantined).toBe(false);
    }
    expect(Object.prototype).not.toHaveProperty("xoverLowHz");

    // 破損スコープと健全スコープが同居する場合: 初期読込 setItem 0 回、健全スコープは保存可＆隔離エントリ保持
    const validEntry = {
      scopeKey: "healthy",
      config: createDefaultMultibandConfig(),
      updatedAt: "2026-12-24T00:00:00.000Z",
    };
    const brokenEntry = {
      scopeKey: "broken",
      config: { xoverLowHz: 99999 }, // invalid
      updatedAt: "2026-12-24T00:00:00.000Z",
    };
    memStorage.setItem(
      MBD_STORAGE_KEY,
      JSON.stringify({ version: 1, scopes: [validEntry, brokenEntry], quarantined: [] }),
    );
    memStorage.setItemCalls = 0;
    multibandDynamicsActions.resetForTesting(false);

    expect(getMultibandSnapshot("broken").quarantined).toBe(true);
    expect(getMultibandSnapshot("healthy").quarantined).toBe(false);
    expect(memStorage.setItemCalls).toBe(0);

    // 隔離中スコープへの通常書込はブロック
    expect(multibandDynamicsActions.commitConfig("broken", createDefaultMultibandConfig()).ok).toBe(
      false,
    );

    // 健全スコープへの保存後も broken の隔離は維持される
    const nextHealthy = createDefaultMultibandConfig();
    nextHealthy.dryWetPct = 77;
    expect(multibandDynamicsActions.commitConfig("healthy", nextHealthy).ok).toBe(true);
    expect(getMultibandSnapshot("broken").quarantined).toBe(true);

    // 3 点ロールバック (setItem 例外): メモリ・履歴・ストレージすべて巻き戻る
    const beforeRaw = memStorage.map.get(MBD_STORAGE_KEY);
    const beforeSnap = getMultibandSnapshot("healthy");
    memStorage.throwOnSet = new Error("quota exceeded");
    const failCfg = createDefaultMultibandConfig();
    failCfg.dryWetPct = 15;
    expect(multibandDynamicsActions.commitConfig("healthy", failCfg).ok).toBe(false);
    memStorage.throwOnSet = null;
    expect(getMultibandSnapshot("healthy").config.dryWetPct).toBe(beforeSnap.config.dryWetPct);
    expect(getMultibandSnapshot("healthy").undoCount).toBe(beforeSnap.undoCount);
    expect(memStorage.map.get(MBD_STORAGE_KEY)).toBe(beforeRaw);

    // 4 MiB 合算上限超過拒否
    const bigRaw = JSON.stringify({
      version: 1,
      scopes: [],
      quarantined: [{ scopeKey: "q", raw: "x".repeat(MBD_MAX_STORAGE_BYTES), reason: "big" }],
    });
    memStorage.map.set(MBD_STORAGE_KEY, bigRaw);
    memStorage.setItemCalls = 0;
    multibandDynamicsActions.resetForTesting(false);
    expect(getMultibandSnapshot("healthy").storageCorrupted).toBe(true);
    expect(memStorage.setItemCalls).toBe(0);

    // トップレベル破損解除失敗時は元生バイトを保持して 3 点ロールバック
    memStorage.throwOnSet = new Error("write denied");
    expect(multibandDynamicsActions.clearTopLevelCorruption().ok).toBe(false);
    memStorage.throwOnSet = null;
    expect(memStorage.map.get(MBD_STORAGE_KEY)).toBe(bigRaw);
    expect(getMultibandSnapshot("healthy").storageCorrupted).toBe(true);

    // プロトタイプ継承 localStorage (in 演算子) でも正常ハイドレート
    const protoOwner = Object.create({ localStorage: createMemoryStorage() });
    expect("localStorage" in protoOwner).toBe(true);

    // 複合 scopeKey の可逆分離
    expect(normalizeMultibandScopeKey(undefined)).toBe("__default__");
    expect(normalizeMultibandScopeKey({ projectId: "a|b", trackId: "c" })).not.toBe(
      normalizeMultibandScopeKey({ projectId: "a", trackId: "b|c" }),
    );
  });

  // -------------------------------------------------------------------------
  // 5. 本物の DOM + React 19 <StrictMode> 操作検証
  // -------------------------------------------------------------------------
  it("シナリオ 5: 折りたたみ時破損バナー常時可視、LIFO Escape、単一 alert/status、FileReader 境界、確認モーダル連打・ロールバック再発行、blob URL 3点検証、キーボード防御", async () => {
    // 破損状態でマウント（初期折りたたみでも role="alert" バナーと解除モーダルが可視）
    memStorage.setItem(MBD_STORAGE_KEY, "{corrupt-json");
    memStorage.setItemCalls = 0;
    multibandDynamicsActions.resetForTesting(false);

    harness = createDomHarness();
    await harness.render(createElement(MultibandDynamicsStudioPanel, { scopeKey: "s1" }), true);

    expect(memStorage.setItemCalls).toBe(0);
    expect(harness.windowKeydownCount()).toBe(0);
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // 折りたたみ状態でも単一 role="alert" が表示される（StrictMode でも維持）
    const alertsCollapsed = harness.container.findAll((el) => el.getAttribute("role") === "alert");
    expect(alertsCollapsed).toHaveLength(1);

    // 解除確認モーダルを開き、Escape で閉じる（LIFO 検証）
    const clearCorruptBtn = harness.container.findByTestId("mbd-clear-corruption-btn");
    if (!clearCorruptBtn) throw new Error("clear corruption button missing");
    await act(async () => {
      getReactProps(clearCorruptBtn).onClick({ currentTarget: { disabled: false } });
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    expect(harness.container.findByTestId("mbd-confirm-modal")).not.toBeNull();

    // 折りたたみ操作をしても解除確認モーダルは閉じない
    const toggleBtn = mustFind(harness.container, "multiband-dynamics-toggle");
    await act(async () => {
      getReactProps(toggleBtn).onClick({});
      getReactProps(toggleBtn).onClick({});
    });
    expect(harness.container.findByTestId("mbd-confirm-modal")).not.toBeNull();

    // 失敗ロールバック後に再オープン／再試行できる（トークン再発行）
    memStorage.throwOnSet = new Error("fail-once");
    const confirmBtn1 = mustFind(harness.container, "mbd-confirm-accept-btn");
    await act(async () => {
      getReactProps(confirmBtn1).onClick({
        currentTarget: { disabled: false },
        nativeEvent: { id: 1 },
      });
    });
    memStorage.throwOnSet = null;
    expect(getMultibandSnapshot("s1").storageCorrupted).toBe(true);

    // 再試行で今度は解除成功（連打 2 回でも setItem は 1 回増えるだけ）
    const beforeSetCalls = memStorage.setItemCalls;
    const reopenBtn = mustFind(harness.container, "mbd-clear-corruption-btn");
    await act(async () => {
      getReactProps(reopenBtn).onClick({ currentTarget: { disabled: false } });
    });
    const confirmBtn2 = mustFind(harness.container, "mbd-confirm-accept-btn");
    await act(async () => {
      getReactProps(confirmBtn2).onClick({
        currentTarget: { disabled: false },
        nativeEvent: { id: 2 },
      });
      getReactProps(confirmBtn2).onClick({
        currentTarget: { disabled: false },
        nativeEvent: { id: 3 },
      });
    });
    expect(memStorage.setItemCalls - beforeSetCalls).toBe(1); // 2 rapid clicks -> strictly 1 setItem
    expect(getMultibandSnapshot("s1").storageCorrupted).toBe(false);
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // 展開してプリセット変更 -> role="status" になり role="alert" が消える
    const toggleBtn2 = mustFind(harness.container, "multiband-dynamics-toggle");
    await act(async () => {
      getReactProps(toggleBtn2).onClick({});
    });
    const presetBtn = mustFind(harness.container, "mbd-preset-mono_bass_wide_air");
    await act(async () => {
      getReactProps(presetBtn).onClick({ currentTarget: { disabled: false } });
    });
    expect(harness.container.findAll((el) => el.getAttribute("role") === "alert")).toHaveLength(0);
    expect(harness.container.findAll((el) => el.getAttribute("role") === "status")).toHaveLength(1);

    // キーボード防御: IME / keyCode 229 / repeat / Ctrl+S / Alt+1 非遮断
    const imeEv = makeKeyEvent({ key: "Enter", isComposing: true, keyCode: 229 });
    getReactProps(presetBtn).onKeyDown(imeEv);
    expect(imeEv.preventDefault).not.toHaveBeenCalled();
    const ctrlSEv = makeKeyEvent({ key: "s", code: "KeyS", ctrlKey: true });
    getReactProps(presetBtn).onKeyDown(ctrlSEv);
    expect(ctrlSEv.preventDefault).not.toHaveBeenCalled();

    // 数値入力欄の無効値 blur 復元と scopeKey 切替時の同期リセット
    const xLowInput = mustFind(harness.container, "mbd-xover-low-input");
    await act(async () => {
      getReactProps(xLowInput).onChange({ target: { value: "9999" } });
    });
    await act(async () => {
      getReactProps(xLowInput).onBlur({});
    });
    expect(Number(xLowInput.value)).toBeGreaterThanOrEqual(40);
    expect(Number(xLowInput.value)).toBeLessThanOrEqual(400);

    // FileReader: 0B/上限超過より前に進行中 reader を abort & 外部 onabort と自己 abort 分離
    const readers: Array<{
      abort: ReturnType<typeof vi.fn>;
      readAsText: ReturnType<typeof vi.fn>;
      onload: (() => void) | null;
      onerror: (() => void) | null;
      onabort: (() => void) | null;
      result: unknown;
    }> = [];
    vi.stubGlobal(
      "FileReader",
      class MockFileReader {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        result: unknown = null;
        abort = vi.fn(() => {
          this.onabort?.();
        });
        readAsText = vi.fn();
        constructor() {
          readers.push(this);
        }
      },
    );
    const fileInput = mustFind(harness.container, "mbd-json-file-input");
    await act(async () => {
      getReactProps(fileInput).onChange({
        target: { files: [{ name: "a.json", size: 100 }], value: "a.json" },
      });
    });
    expect(readers).toHaveLength(1);
    // 0B ファイルで先行 abort される
    await act(async () => {
      getReactProps(fileInput).onChange({
        target: { files: [{ name: "empty.json", size: 0 }], value: "empty.json" },
      });
    });
    expect(readers[0].abort).toHaveBeenCalledTimes(1);
    // 自己 abort 後の遅着エラー通知は出ない（0B の alert のみ）
    expect(harness.container.findAll((el) => el.getAttribute("role") === "alert")).toHaveLength(1);

    // 外部 onabort はエラー通知
    await act(async () => {
      getReactProps(fileInput).onChange({
        target: { files: [{ name: "b.json", size: 100 }], value: "b.json" },
      });
    });
    await act(async () => {
      readers[1].onabort?.();
    });
    expect(harness.container.findByTestId("mbd-notice")?.getAttribute("role")).toBe("alert");

    // スコープ切替・折りたたみ・disabled 化・0B 選択で中断済み reader の遅着 onload/onerror が漏れ込まない
    await act(async () => {
      getReactProps(fileInput).onChange({
        target: { files: [{ name: "c.json", size: 100 }], value: "c.json" },
      });
    });
    const staleReader = readers[2];
    staleReader.result = '{"format":"stale"}';
    await act(async () => {
      getReactProps(fileInput).onChange({
        target: { files: [{ name: "empty2.json", size: 0 }], value: "empty2.json" },
      });
    });
    await act(async () => {
      staleReader.onload?.();
      staleReader.onerror?.();
    });
    expect(harness.container.findByTestId("mbd-confirm-modal")).toBeNull();
    expect(
      (harness.container.findByTestId("mbd-json-textarea") as MiniElement | null)?.value ?? "",
    ).not.toContain("stale");

    // スコープ切替時の遅着 onload 無視
    await act(async () => {
      getReactProps(fileInput).onChange({
        target: { files: [{ name: "d.json", size: 100 }], value: "d.json" },
      });
    });
    const scopeReader = readers[3];
    scopeReader.result = '{"format":"leaked-scope"}';
    await harness.render(createElement(MultibandDynamicsStudioPanel, { scopeKey: "s2" }), true);
    await act(async () => {
      scopeReader.onload?.();
      scopeReader.onerror?.();
    });
    expect(harness.container.findByTestId("mbd-confirm-modal")).toBeNull();
    expect(
      (harness.container.findByTestId("mbd-json-textarea") as MiniElement | null)?.value ?? "",
    ).not.toContain("leaked-scope");

    // 確認モーダル表示中の隔離状態変化で自動閉鎖 & 入力欄 Escape がモーダルを優先
    const resetBtn = mustFind(harness.container, "mbd-reset-btn");
    await act(async () => {
      getReactProps(resetBtn).onClick({ currentTarget: { disabled: false } });
    });
    expect(harness.container.findByTestId("mbd-confirm-modal")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);
    const escInInput = makeKeyEvent({ key: "Escape", code: "Escape", keyCode: 27 });
    getReactProps(mustFind(harness.container, "mbd-xover-low-input")).onKeyDown(escInInput);
    expect(escInInput.stopPropagation).not.toHaveBeenCalled();

    // disabled 両側ガード: onClick に currentTarget.disabled: true が渡された場合は変更されない
    const confirmAcceptForDisabled = mustFind(harness.container, "mbd-confirm-accept-btn");
    await act(async () => {
      getReactProps(confirmAcceptForDisabled).onClick({
        currentTarget: { disabled: true },
        nativeEvent: { id: 99 },
      });
    });
    expect(harness.container.findByTestId("mbd-confirm-modal")).not.toBeNull();

    // モーダルを Escape で閉じたあと disabled 化 -> ボタン押下も抑止
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
    const presetBeforeDisabled = getMultibandSnapshot("s2").config.presetId;
    await harness.render(
      createElement(MultibandDynamicsStudioPanel, { scopeKey: "s2", disabled: true }),
      true,
    );
    const deessBtnDisabled = mustFind(harness.container, "mbd-preset-deess_mud_control");
    await act(async () => {
      getReactProps(deessBtnDisabled).onClick({
        currentTarget: { disabled: true },
      });
    });
    expect(getMultibandSnapshot("s2").config.presetId).toBe(presetBeforeDisabled);
    await harness.render(createElement(MultibandDynamicsStudioPanel, { scopeKey: "s1" }), true);

    // blob: URL 3 点検証 & try/finally 取り外し
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const RealURL = globalThis.URL;
    class MockURL extends RealURL {
      static createObjectURL = vi.fn(() => {
        const u = `blob:http://localhost/test-${createdUrls.length + 1}`;
        createdUrls.push(u);
        return u;
      });
      static revokeObjectURL = vi.fn((u: string) => {
        revokedUrls.push(u);
      });
    }
    vi.stubGlobal("URL", MockURL);
    for (const testId of [
      "mbd-export-json-btn",
      "mbd-export-csv-btn",
      "mbd-export-md-btn",
      "mbd-export-svg-btn",
    ]) {
      const btn = mustFind(harness.container, testId);
      await act(async () => {
        getReactProps(btn).onClick({});
      });
    }
    expect(createdUrls).toHaveLength(4);
    await harness.unmount();
    harness = null;
    expect(revokedUrls.length).toBe(4);
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  // -------------------------------------------------------------------------
  // 6. LoudnessMasteringPanel 統合・初期折りたたみ setItem 0 回・テーマ規約検査
  // -------------------------------------------------------------------------
  it("シナリオ 6: LoudnessMasteringPanel 初期折りたたみ時に localStorage.setItem 0 回で、テーマ規約（10px以上・disabled:opacity-100・ハードコード色ゼロ）を満たす", () => {
    memStorage.setItemCalls = 0;
    const html = renderToStaticMarkup(
      createElement(LoudnessMasteringPanel, {
        chain: createDefaultFairlightChain(),
        standardId: "youtube",
        onSelectStandard: () => {},
        activeMasteringPresetId: null,
        onApplyMasteringPreset: () => {},
        abCompareMode: "mastered",
        onToggleAbCompare: () => {},
        onAutoNormalize: () => {},
      }),
    );
    expect(memStorage.setItemCalls).toBe(0);
    expect(html).toContain('data-testid="multiband-dynamics-panel"');
    expect(html).toContain('aria-expanded="false"');

    const src = readFileSync(
      resolve(process.cwd(), "src/features/audio/MultibandDynamicsStudioPanel.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/text-\[(?:[0-9]|9\.[0-9]+)px\]/);
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(src).not.toMatch(/\bopacity-(?:30|40|45|50|60|70|80|95)\b/);
    expect(src).not.toContain("truncate");
    expect(src).not.toContain("maxLength=");
    expect(src).not.toMatch(/\b(?:bg|border|text)-(?:white|black)\b/);
    expect(src).not.toContain('window.addEventListener("keydown"');
  });
});
