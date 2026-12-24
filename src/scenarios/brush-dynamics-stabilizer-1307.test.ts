import fs from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { BrushDynamicsStudioPanel } from "../features/photo/BrushDynamicsStudioPanel";
import {
  BRUSH_DYNAMICS_FORMAT,
  BRUSH_DYNAMICS_VERSION,
  BRUSH_PRESETS,
  type BrushDynamicsSettings,
  createMulberry32,
  DEFAULT_BRUSH_DYNAMICS_SETTINGS,
  evaluatePressureCurve,
  evaluateTaperMultiplier,
  exportBrushPackCsv,
  exportBrushPackJson,
  exportBrushPackMarkdown,
  exportBrushPackSvg,
  generateDemoStrokePoints,
  MAX_BRUSH_HISTORY_STEPS,
  MAX_BRUSH_STAMPS,
  PACK_JSON_LIMITS,
  parseBrushPackJson,
  STORAGE_JSON_LIMITS,
  sanitizeBrushDynamicsSettings,
  sanitizeCsvCell,
  sanitizeMarkdownText,
  scanStrictJson,
  simulateBrushStroke,
  stabilizeStrokePoints,
} from "../features/photo/brushDynamicsEngine";
import {
  applyBrushPreset,
  BRUSH_DYNAMICS_STORAGE_KEY,
  buildBrushDynamicsScopeKey,
  clearBrushDynamicsStoreForTests,
  commitBrushDynamicsState,
  getBrushDynamicsSnapshot,
  hydrateBrushDynamicsFromStorage,
  redoBrushDynamics,
  resetBrushDynamicsScope,
  undoBrushDynamics,
} from "../features/photo/brushDynamicsStore";
import { RetouchHealPanel } from "../features/photo/RetouchHealPanel";
import { createDefaultLayerRetouchHealState } from "../features/photo/retouchHealEngine";

// =============================================================================
// Zero-dependency MiniDoc / MiniElement DOM harness for real React 19 createRoot
// =============================================================================

class MiniNode {
  nodeType: number;
  nodeName: string;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDoc | null = null;

  constructor(nodeType: number, nodeName: string, doc: MiniDoc | null) {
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
    child.ownerDocument = this.ownerDocument ?? (this instanceof MiniDoc ? this : null);
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument ?? (this instanceof MiniDoc ? this : null);
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = v ? [new MiniText(String(v), this.ownerDocument)] : [];
    for (const c of this.childNodes) c.parentNode = this;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(text: string, doc: MiniDoc | null) {
    super(3, "#text", doc);
    this.data = text;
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

class MiniComment extends MiniNode {
  data: string;
  constructor(text: string, doc: MiniDoc | null) {
    super(8, "#comment", doc);
    this.data = text;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  listeners = new Map<string, Set<(ev: unknown) => void>>();
  value = "";
  checked = false;
  disabled = false;
  open = false;
  files: File[] | null = null;
  type = "";
  download = "";
  href = "";
  clickCount = 0;
  onClickHook: (() => void) | null = null;

  constructor(tag: string, doc: MiniDoc | null, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ns === "http://www.w3.org/1999/xhtml" ? tag.toUpperCase() : tag, doc);
    this.tagName = this.nodeName;
    this.namespaceURI = ns;
  }

  setAttribute(name: string, val: string): void {
    const s = String(val);
    this.attrs.set(name, s);
    if (name === "value") this.value = s;
    if (name === "type") this.type = s;
    if (name === "href") this.href = s;
    if (name === "download") this.download = s;
    if (name === "disabled") this.disabled = true;
    if (name === "open") this.open = true;
  }
  setAttributeNS(_ns: string | null, name: string, val: string): void {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? (this.attrs.get(name) ?? null) : null;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "open") this.open = false;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: {
    type: string;
    target?: unknown;
    currentTarget?: unknown;
    bubbles?: boolean;
    cancelable?: boolean;
    defaultPrevented?: boolean;
    preventDefault?: () => void;
    stopPropagation?: () => void;
  }): boolean {
    ev.target = ev.target ?? this;
    if (!ev.preventDefault) {
      ev.defaultPrevented = false;
      ev.preventDefault = () => {
        ev.defaultPrevented = true;
      };
    }
    if (!ev.stopPropagation) ev.stopPropagation = () => {};
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur instanceof MiniElement) {
        ev.currentTarget = cur;
        for (const fn of Array.from(cur.listeners.get(ev.type) ?? [])) {
          fn(ev);
        }
      }
      cur = ev.bubbles ? cur.parentNode : null;
    }
    return !ev.defaultPrevented;
  }
  click(): void {
    this.clickCount += 1;
    if (this.onClickHook) {
      this.onClickHook();
      return;
    }
    this.dispatchEvent({ type: "click", bubbles: true, cancelable: true });
  }
  focus(): void {}
  blur(): void {}
  querySelectorAll(pred: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (pred(child)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  findByTestId(id: string): MiniElement | null {
    return this.querySelectorAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
  findAllByRole(role: string): MiniElement[] {
    return this.querySelectorAll((el) => el.getAttribute("role") === role);
  }
}

class MiniDoc extends MiniNode {
  documentElement: MiniElement;
  head: MiniElement;
  body: MiniElement;
  defaultView: unknown = null;
  nodeType = 9;
  hidden = false;
  lastCreatedAnchor: MiniElement | null = null;
  anchorClickHook: ((el: MiniElement) => void) | null = null;

  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string): MiniElement {
    const el = new MiniElement(tag, this);
    if (tag.toLowerCase() === "a") {
      this.lastCreatedAnchor = el;
      if (this.anchorClickHook) {
        const hook = this.anchorClickHook;
        el.onClickHook = () => hook(el);
      }
    }
    return el;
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
  addEventListener(): void {}
  removeEventListener(): void {}
  get activeElement(): MiniElement {
    return this.body;
  }
}

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();
  failGet = false;
  failSet = false;
  corruptReadBackOnce = false;
  failRollbackSet = false;
  setItemCalls = 0;

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.failGet) throw new Error("getItem boom");
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.setItemCalls += 1;
    if (this.failSet) {
      if (this.failRollbackSet) throw new Error("rollback setItem boom");
      this.failSet = false;
      throw new Error("quota exceeded");
    }
    if (this.corruptReadBackOnce) {
      this.corruptReadBackOnce = false;
      this.map.set(key, `${value}_CORRUPT`);
      return;
    }
    this.map.set(key, value);
  }
}

interface MockFileReaderInstance {
  result: string | ArrayBuffer | null;
  readyState: number;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  aborted: boolean;
  readStarted: boolean;
  readFile: File | null;
  abort(): void;
  readAsText(file: File): void;
}

function getReactProps(el: MiniElement): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) throw new Error(`Missing __reactProps$ on <${el.tagName}>`);
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key];
}

function installDomEnv() {
  const doc = new MiniDoc();
  const windowKeydownCalls: string[] = [];
  const win = {
    document: doc,
    HTMLElement: MiniElement,
    HTMLIFrameElement: class {},
    HTMLInputElement: MiniElement,
    HTMLButtonElement: MiniElement,
    HTMLAnchorElement: MiniElement,
    ShadowRoot: class {},
    SVGElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
    Text: MiniText,
    EventTarget: class {},
    Event: class {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
    addEventListener(type: string) {
      if (type === "keydown") windowKeydownCalls.push(type);
    },
    removeEventListener() {},
    navigator: { userAgent: "vitest-minidoc" },
  };
  doc.defaultView = win;

  const saved = {
    document: (globalThis as Record<string, unknown>).document,
    window: (globalThis as Record<string, unknown>).window,
    HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
    HTMLIFrameElement: (globalThis as Record<string, unknown>).HTMLIFrameElement,
    ShadowRoot: (globalThis as Record<string, unknown>).ShadowRoot,
    Node: (globalThis as Record<string, unknown>).Node,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
  };

  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "HTMLElement", {
    value: MiniElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "HTMLIFrameElement", {
    value: win.HTMLIFrameElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "ShadowRoot", {
    value: win.ShadowRoot,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "Node", {
    value: MiniNode,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    value: true,
    configurable: true,
    writable: true,
  });

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  let root: Root | null = null;

  return {
    doc,
    container,
    windowKeydownCalls,
    async render(el: React.ReactElement, strict = true) {
      await act(async () => {
        if (!root) root = createRoot(container as unknown as Element);
        root.render(strict ? createElement(StrictMode, null, el) : el);
      });
    },
    async unmount() {
      await act(async () => {
        root?.unmount();
        root = null;
      });
    },
    restore() {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete (globalThis as Record<string, unknown>)[k];
        else Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
      }
    },
  };
}

describe("Issue #1307: カスタムブラシ力学・筆圧カーブ・入り抜き・手ぶれ補正・散布＆二重ブラシ質感スタジオ", () => {
  let storage: MemoryStorage;
  let dom: ReturnType<typeof installDomEnv>;
  const origFileReader = globalThis.FileReader;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    clearBrushDynamicsStoreForTests();
    storage = new MemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });
    dom = installDomEnv();
  });

  afterEach(async () => {
    await dom.unmount();
    dom.restore();
    clearBrushDynamicsStoreForTests();
    Object.defineProperty(globalThis, "FileReader", {
      value: origFileReader,
      configurable: true,
      writable: true,
    });
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(dom.windowKeydownCalls).toHaveLength(0);
  });

  it("S1: 6種代表ブラシ見本・50段Undo/Redo（無変更no-op・Redo破棄・51件目最古破棄）が正確に動作する", () => {
    expect(BRUSH_PRESETS).toHaveLength(6);
    const scope = buildBrushDynamicsScopeKey("proj_a", "線画");

    // 初期 Gペンと同値適用は no-op（localStorage.setItem 0回）
    storage.setItemCalls = 0;
    expect(applyBrushPreset(scope, "g_pen").ok).toBe(true);
    expect(getBrushDynamicsSnapshot(scope).undoStack).toHaveLength(0);

    // 6種切替で各プリセットのシミュレーション結果・SVG属性が変化
    const seenIds = new Set<string>();
    for (const preset of BRUSH_PRESETS) {
      expect(applyBrushPreset(scope, preset.id).ok).toBe(true);
      const snap = getBrushDynamicsSnapshot(scope);
      expect(snap.state.presetName).toBe(preset.label);
      const sim = simulateBrushStroke(snap.state.settings);
      expect(sim.effectiveStampCount).toBeGreaterThan(0);
      seenIds.add(preset.id);
    }
    expect(seenIds.size).toBe(6);

    // Undo / Redo 往復（現在 scatter_spatter -> 1つ前は charcoal_dry）
    expect(undoBrushDynamics(scope).ok).toBe(true);
    expect(getBrushDynamicsSnapshot(scope).state.presetName).toBe("木炭");
    expect(getBrushDynamicsSnapshot(scope).redoStack).toHaveLength(1);
    expect(redoBrushDynamics(scope).ok).toBe(true);
    expect(getBrushDynamicsSnapshot(scope).state.presetName).toBe("散布スパッタ");
    expect(undoBrushDynamics(scope).ok).toBe(true);
    expect(getBrushDynamicsSnapshot(scope).state.presetName).toBe("木炭");
    // 新規変更で Redo スタック破棄
    expect(
      commitBrushDynamicsState(scope, {
        presetName: "木炭カスタム",
        settings: { ...DEFAULT_BRUSH_DYNAMICS_SETTINGS, sizePx: 33 },
      }).ok,
    ).toBe(true);
    expect(getBrushDynamicsSnapshot(scope).redoStack).toHaveLength(0);

    // 50段上限テスト（51件目で最古履歴破棄）
    for (let i = 1; i <= 55; i += 1) {
      expect(
        commitBrushDynamicsState(scope, {
          presetName: `Step ${i}`,
          settings: { ...DEFAULT_BRUSH_DYNAMICS_SETTINGS, sizePx: 10 + i },
        }).ok,
      ).toBe(true);
    }
    const finalSnap = getBrushDynamicsSnapshot(scope);
    expect(finalSnap.undoStack).toHaveLength(MAX_BRUSH_HISTORY_STEPS);
    expect(finalSnap.undoStack[0].presetName).toBe("Step 5");

    // 同一値変更 no-op
    const prevUndoLen = finalSnap.undoStack.length;
    commitBrushDynamicsState(scope, finalSnap.state);
    expect(getBrushDynamicsSnapshot(scope).undoStack).toHaveLength(prevUndoLen);
  });

  it("S2: 筆圧カーブ単調性・Object.is(0,0)・大小関係・非有限安全・テーパー連続性・手ぶれ補正・終端追いつきを検証", () => {
    // 筆圧カーブ全4種×極値パラメータで101点単調非減少
    for (const preset of ["linear", "soft", "hard", "s_curve"] as const) {
      for (const gamma of [0.25, 1, 4]) {
        for (const control of [0, 0.5, 1]) {
          expect(Object.is(evaluatePressureCurve(0, preset, gamma, control), 0)).toBe(true);
          expect(Object.is(evaluatePressureCurve(1, preset, gamma, control), 1)).toBe(true);
          expect(Object.is(evaluatePressureCurve(Number.NaN, preset, gamma, control), 0)).toBe(
            true,
          );
          expect(
            Object.is(evaluatePressureCurve(Number.NEGATIVE_INFINITY, preset, gamma, control), 0),
          ).toBe(true);
          expect(
            Object.is(evaluatePressureCurve(Number.POSITIVE_INFINITY, preset, gamma, control), 1),
          ).toBe(true);
          let prev = -1;
          for (let i = 0; i <= 100; i += 1) {
            const val = evaluatePressureCurve(i / 100, preset, gamma, control);
            expect(Number.isFinite(val)).toBe(true);
            expect(val).toBeGreaterThanOrEqual(prev);
            prev = val;
          }
        }
      }
    }

    // 既定ガンマで soft(0.5) > linear(0.5) > hard(0.5)
    expect(evaluatePressureCurve(0.5, "soft", 1)).toBeGreaterThan(
      evaluatePressureCurve(0.5, "linear", 1),
    );
    expect(evaluatePressureCurve(0.5, "linear", 1)).toBeGreaterThan(
      evaluatePressureCurve(0.5, "hard", 1),
    );

    // テーパー連続性 & 0 除算回避 & >100% 連続
    expect(evaluateTaperMultiplier(0, 0, 0, 10)).toBe(1);
    expect(evaluateTaperMultiplier(1, 0, 0, 10)).toBe(1);
    expect(evaluateTaperMultiplier(0, 50, 50, 20)).toBeCloseTo(0.2, 6);
    expect(evaluateTaperMultiplier(0.5, 50, 50, 20)).toBeCloseTo(1, 6);
    expect(evaluateTaperMultiplier(Number.NaN, 30, 30, 10)).toBeCloseTo(0.1, 6);

    // minDiameterPct = 0 & 極細端値でも太さ比が Infinity/NaN にならない
    const zeroMinSim = simulateBrushStroke({
      ...DEFAULT_BRUSH_DYNAMICS_SETTINGS,
      startTaperPct: 30,
      endTaperPct: 30,
      minDiameterPct: 0,
    });
    expect(zeroMinSim.maxToMinWidthRatio).toBeNull();
    expect(zeroMinSim.maxToMinWidthRatioLabel).toBe("—");

    // 手ぶれ補正境界ケース
    expect(
      stabilizeStrokePoints([], {
        mode: "weighted_average",
        strengthPct: 80,
        windowSize: 7,
        lazyRadiusPx: 12,
        lazyCatchUp: true,
      }).points,
    ).toEqual([]);
    expect(
      stabilizeStrokePoints([{ x: 10, y: 20, pressure: 0.5 }], {
        mode: "lazy_string",
        strengthPct: 80,
        windowSize: 7,
        lazyRadiusPx: 12,
        lazyCatchUp: true,
      }).points,
    ).toHaveLength(1);
    // 非有限座標安全除外 & 同座標ゼロ弧長
    const flatZero = stabilizeStrokePoints(
      [
        { x: Number.NaN, y: 0, pressure: 0.5 },
        { x: 5, y: 5, pressure: 0.5 },
        { x: 5, y: 5, pressure: 0.5 },
        { x: 5, y: 5, pressure: 0.5 },
      ],
      {
        mode: "weighted_average",
        strengthPct: 100,
        windowSize: 5,
        lazyRadiusPx: 10,
        lazyCatchUp: true,
      },
    );
    expect(flatZero.jitterReductionPct).toBe(0);
    expect(Number.isFinite(flatZero.smoothnessScore)).toBe(true);

    // 直線（ノイズ 0）は低減率 0% クランプ
    const straight = [
      { x: 0, y: 0, pressure: 0.5 },
      { x: 20, y: 0, pressure: 0.5 },
      { x: 40, y: 0, pressure: 0.5 },
      { x: 60, y: 0, pressure: 0.5 },
    ];
    expect(
      stabilizeStrokePoints(straight, {
        mode: "weighted_average",
        strengthPct: 100,
        windowSize: 5,
        lazyRadiusPx: 10,
        lazyCatchUp: true,
      }).jitterReductionPct,
    ).toBe(0);

    // ノイズ曲線で強度 0% -> 50% -> 100% でジッター低減率が向上
    const noisy = generateDemoStrokePoints();
    const wa0 = stabilizeStrokePoints(noisy, {
      mode: "weighted_average",
      strengthPct: 0,
      windowSize: 7,
      lazyRadiusPx: 0,
      lazyCatchUp: true,
    });
    const wa50 = stabilizeStrokePoints(noisy, {
      mode: "weighted_average",
      strengthPct: 50,
      windowSize: 7,
      lazyRadiusPx: 0,
      lazyCatchUp: true,
    });
    const wa100 = stabilizeStrokePoints(noisy, {
      mode: "weighted_average",
      strengthPct: 100,
      windowSize: 7,
      lazyRadiusPx: 0,
      lazyCatchUp: true,
    });
    expect(wa0.jitterReductionPct).toBe(0);
    expect(wa50.jitterReductionPct).toBeGreaterThan(wa0.jitterReductionPct);
    expect(wa100.jitterReductionPct).toBeGreaterThanOrEqual(wa50.jitterReductionPct);
    expect(wa100.smoothnessScore).toBeGreaterThan(wa0.smoothnessScore);

    // windowSize=1 / lazyRadiusPx=0 は 0%
    expect(
      stabilizeStrokePoints(noisy, {
        mode: "weighted_average",
        strengthPct: 100,
        windowSize: 1,
        lazyRadiusPx: 0,
        lazyCatchUp: true,
      }).jitterReductionPct,
    ).toBe(0);
    expect(
      stabilizeStrokePoints(noisy, {
        mode: "lazy_string",
        strengthPct: 100,
        windowSize: 7,
        lazyRadiusPx: 0,
        lazyCatchUp: true,
      }).jitterReductionPct,
    ).toBe(0);

    // lazy_string 終端追いつき true vs false
    const lastRaw = noisy[noisy.length - 1];
    const lazyTrue = stabilizeStrokePoints(noisy, {
      mode: "lazy_string",
      strengthPct: 100,
      windowSize: 7,
      lazyRadiusPx: 24,
      lazyCatchUp: true,
    });
    const lazyFalse = stabilizeStrokePoints(noisy, {
      mode: "lazy_string",
      strengthPct: 100,
      windowSize: 7,
      lazyRadiusPx: 24,
      lazyCatchUp: false,
    });
    const lastTrue = lazyTrue.points[lazyTrue.points.length - 1];
    const lastFalse = lazyFalse.points[lazyFalse.points.length - 1];
    expect(lastTrue.x).toBeCloseTo(lastRaw.x, 4);
    expect(lastTrue.y).toBeCloseTo(lastRaw.y, 4);
    expect(Math.hypot(lastFalse.x - lastRaw.x, lastFalse.y - lastRaw.y)).toBeGreaterThan(1);
  });

  it("S3: 決定論的PRNG・二重ブラシ反映・高密度スタンプ上限（600）明示・非有限サニタイズ", () => {
    const r1 = createMulberry32(1307);
    const r2 = createMulberry32(1307);
    expect([r1(), r1(), r1()]).toEqual([r2(), r2(), r2()]);

    const simA = simulateBrushStroke({
      ...DEFAULT_BRUSH_DYNAMICS_SETTINGS,
      scatterPx: 25,
      scatterBothAxes: true,
      sizeJitterPct: 40,
      dualBrushMode: "height",
      dualScalePct: 140,
      dualDensityPct: 50,
      seed: 999,
    });
    const simB = simulateBrushStroke({
      ...DEFAULT_BRUSH_DYNAMICS_SETTINGS,
      scatterPx: 25,
      scatterBothAxes: true,
      sizeJitterPct: 40,
      dualBrushMode: "height",
      dualScalePct: 140,
      dualDensityPct: 50,
      seed: 999,
    });
    expect(simA.stamps).toEqual(simB.stamps);

    // 二重ブラシ 4 モードの違いが dualFactor と SVG 属性に反映される
    const dualOff = simulateBrushStroke({
      ...DEFAULT_BRUSH_DYNAMICS_SETTINGS,
      dualBrushMode: "off",
    });
    const dualMul = simulateBrushStroke({
      ...DEFAULT_BRUSH_DYNAMICS_SETTINGS,
      dualBrushMode: "multiply",
    });
    expect(dualOff.stamps.every((st) => st.dualFactor === 1)).toBe(true);
    expect(dualMul.stamps.some((st) => st.dualFactor < 1)).toBe(true);
    const svgDual = exportBrushPackSvg(
      "テスト",
      {
        ...DEFAULT_BRUSH_DYNAMICS_SETTINGS,
        dualBrushMode: "darken",
        dualScalePct: 90,
        dualDensityPct: 45,
      },
      dualMul,
    );
    expect(svgDual).toContain('data-dual-brush-mode="darken"');
    expect(svgDual).toContain('data-dual-scale="90"');
    expect(svgDual).toContain('data-dual-density="45"');

    // 既定見本曲線でも高密度設定（sizePx: 1, spacingPct: 5）でスタンプ上限 600 に到達
    const capped = simulateBrushStroke({
      ...DEFAULT_BRUSH_DYNAMICS_SETTINGS,
      sizePx: 1,
      spacingPct: 5,
    });
    expect(capped.effectiveStampCount).toBe(MAX_BRUSH_STAMPS);
    expect(capped.stampCapReached).toBe(true);
    expect(
      exportBrushPackSvg(
        "高密度",
        { ...DEFAULT_BRUSH_DYNAMICS_SETTINGS, sizePx: 1, spacingPct: 5 },
        capped,
      ),
    ).toContain('data-stamp-cap-reached="true"');

    // 全数値非有限ガード（NaN/±Infinity の漏洩ゼロ）
    const clean = sanitizeBrushDynamicsSettings({
      sizePx: Number.NaN,
      spacingPct: Number.POSITIVE_INFINITY,
      startTaperPct: Number.NEGATIVE_INFINITY,
      endTaperPct: 999,
      minDiameterPct: -50,
      pressureGamma: Number.NaN,
      angleDeg: Number.POSITIVE_INFINITY,
    } as Partial<BrushDynamicsSettings>);
    for (const v of Object.values(clean)) {
      if (typeof v === "number") expect(Number.isFinite(v)).toBe(true);
    }
  });

  it("S4: 4形式書き出し（JSON/CSV/Markdown/SVG）サニタイズ＆厳格JSONスキャナ境界を全検証", () => {
    const sim = simulateBrushStroke(DEFAULT_BRUSH_DYNAMICS_SETTINGS);

    // JSON 正常 & __quarantined 非漏洩
    const jsonOut = exportBrushPackJson("Gペン", DEFAULT_BRUSH_DYNAMICS_SETTINGS);
    expect(jsonOut).not.toContain("__quarantined");
    const parsed = parseBrushPackJson(jsonOut);
    expect(parsed.ok).toBe(true);

    // JSON 厳格境界: 1 MiB ちょうど / +1, 10,000ノード / +1, depth 16 / 17
    const okBase = `{"format":"${BRUSH_DYNAMICS_FORMAT}","version":${BRUSH_DYNAMICS_VERSION},"presetName":"A","settings":${JSON.stringify(DEFAULT_BRUSH_DYNAMICS_SETTINGS)}}`;
    const exact1MiB = `${okBase}${" ".repeat(PACK_JSON_LIMITS.maxBytes - okBase.length)}`;
    expect(exact1MiB.length).toBe(PACK_JSON_LIMITS.maxBytes);
    expect(parseBrushPackJson(exact1MiB).ok).toBe(true);
    expect(parseBrushPackJson(`${exact1MiB} `).ok).toBe(false);

    // ノード上限 10,000 / 10,001
    const arrOk = `[${Array(9999).fill(0).join(",")}]`;
    const arrNg = `[${Array(10000).fill(0).join(",")}]`;
    expect(scanStrictJson(arrOk, { limits: PACK_JSON_LIMITS }).ok).toBe(true);
    expect(scanStrictJson(arrNg, { limits: PACK_JSON_LIMITS }).ok).toBe(false);

    // 深さ 16 許可 / 17 拒否
    const depth16 = `${"[".repeat(16)}${"]".repeat(16)}`;
    const depth17 = `${"[".repeat(17)}${"]".repeat(17)}`;
    expect(scanStrictJson(depth16, { limits: PACK_JSON_LIMITS }).ok).toBe(true);
    expect(scanStrictJson(depth17, { limits: PACK_JSON_LIMITS }).ok).toBe(false);

    // ストレージ上限 4 MiB / depth 16
    expect(scanStrictJson(depth16, { limits: STORAGE_JSON_LIMITS }).ok).toBe(true);
    expect(scanStrictJson(depth17, { limits: STORAGE_JSON_LIMITS }).ok).toBe(false);

    // 汚染キー / エスケープ汚染キー / __quarantined / 重複キー / 孤立サロゲート / 1e309 / 末尾ゴミ / 型厳格拒否
    expect(parseBrushPackJson('{"__proto__":{}}').ok).toBe(false);
    expect(parseBrushPackJson('{"\\u005f\\u005fproto\\u005f\\u005f":{}}').ok).toBe(false);
    expect(parseBrushPackJson('{"\\u005f\\u005fquarantined":{}}').ok).toBe(false);
    expect(scanStrictJson('{"a":1,"a":2}', { limits: PACK_JSON_LIMITS }).ok).toBe(false);
    expect(scanStrictJson('{"k":"\\uD800"}', { limits: PACK_JSON_LIMITS }).ok).toBe(false);
    expect(scanStrictJson('{"k":"\\uDC00\\uD800"}', { limits: PACK_JSON_LIMITS }).ok).toBe(false);
    expect(scanStrictJson('{"k":"\\uD83D\\uDE00"}', { limits: PACK_JSON_LIMITS }).ok).toBe(true);
    expect(scanStrictJson('{"k":1e309}', { limits: PACK_JSON_LIMITS }).ok).toBe(false);
    expect(parseBrushPackJson(`${okBase} trailing`).ok).toBe(false);

    // 型厳格拒否（文字列数値・null・boolean・小数 windowSize・負 seed・前後制御文字 presetName）
    expect(
      parseBrushPackJson(
        JSON.stringify({
          format: BRUSH_DYNAMICS_FORMAT,
          version: BRUSH_DYNAMICS_VERSION,
          presetName: "\nGペン\r\t",
          settings: DEFAULT_BRUSH_DYNAMICS_SETTINGS,
        }),
      ).ok,
    ).toBe(false);
    const badSettingsCases = [
      { ...DEFAULT_BRUSH_DYNAMICS_SETTINGS, sizePx: "12" },
      { ...DEFAULT_BRUSH_DYNAMICS_SETTINGS, sizePx: null },
      { ...DEFAULT_BRUSH_DYNAMICS_SETTINGS, sizePx: true },
      { ...DEFAULT_BRUSH_DYNAMICS_SETTINGS, windowSize: 3.5 },
      { ...DEFAULT_BRUSH_DYNAMICS_SETTINGS, seed: -1 },
      { ...DEFAULT_BRUSH_DYNAMICS_SETTINGS, seed: 4_294_967_296 },
    ];
    for (const bad of badSettingsCases) {
      const payload = JSON.stringify({
        format: BRUSH_DYNAMICS_FORMAT,
        version: BRUSH_DYNAMICS_VERSION,
        presetName: "テスト",
        settings: bad,
      });
      expect(parseBrushPackJson(payload).ok).toBe(false);
    }

    // CSV 防御（単一 BOM、不可視空白スキップなし数式防御、純負数保持、URL保護＆拡張子なしローカルパス除去）
    const csv = exportBrushPackCsv("\uFEFFテスト\uFEFF", DEFAULT_BRUSH_DYNAMICS_SETTINGS, sim);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1)).not.toContain("\uFEFF");
    expect(sanitizeCsvCell(-45)).toBe('"-45"');
    expect(sanitizeCsvCell("-45")).toBe('"-45"');
    expect(sanitizeCsvCell(" -45")).toBe('"\' -45"');
    expect(sanitizeCsvCell("-1+cmd")).toBe('"\'-1+cmd"');
    expect(sanitizeCsvCell("\u00A0=SUM(A1)")).toBe('"\'\u00A0=SUM(A1)"');
    expect(sanitizeCsvCell("\u3000+1")).toBe('"\'\u3000+1"');
    expect(sanitizeCsvCell("\u200B-1+1")).toBe('"\'\u200B-1+1"');
    expect(sanitizeCsvCell(" \tfoo")).toBe('"\' \tfoo"');
    expect(sanitizeCsvCell("\u00A0\tfoo")).toBe('"\'\u00A0\tfoo"');
    expect(sanitizeCsvCell("\u200B\rfoo")).toBe('"\'\u200B\rfoo"');
    expect(sanitizeCsvCell("\t@cmd")).toBe('"\'\t@cmd"');
    expect(sanitizeCsvCell("\r=1")).toBe('"\'\r=1"');
    expect(sanitizeCsvCell('a"b,c')).toBe('"a""b,c"');
    expect(sanitizeCsvCell("file:///Users/alice/project v1.0")).toBe('"[local-path]"');
    expect(sanitizeCsvCell("https://example.com/ok /Users/alice/secret.png")).toBe(
      '"https://example.com/ok [local-path]"',
    );
    expect(sanitizeCsvCell(Number.NaN)).toBe('"—"');

    // Markdown 防御（先パス除去→単一パスエスケープ、危険スキーム遮断（名前付き文字参照含む）、非有限 "—"）
    expect(sanitizeMarkdownText(Number.POSITIVE_INFINITY)).toBe("—");
    expect(sanitizeMarkdownText("\uFEFFJa\u200BVaScRiPt:alert(1)")).not.toMatch(/javascript:/i);
    expect(sanitizeMarkdownText("&#106;avascript:alert(1)")).not.toMatch(/javascript:/i);
    expect(sanitizeMarkdownText("javascript&colon;alert(1)")).toBe("\\[blocked-scheme\\]");
    expect(sanitizeMarkdownText("java&Tab;script:alert(1)")).toBe("\\[blocked-scheme\\]");
    expect(sanitizeMarkdownText("java&NewLine;script&colon;alert(1)")).toBe("\\[blocked-scheme\\]");
    expect(sanitizeMarkdownText("file:///Users/alice/secret v1.0")).toBe("\\[local-path\\]");
    const md = exportBrushPackMarkdown("a|b\nc<d>", DEFAULT_BRUSH_DYNAMICS_SETTINGS, sim);
    expect(md).not.toContain("<d>");
    expect(md).toContain("a\\|b c\\<d\\>");

    // SVG 防御（HEX 解決・var( ゼロ・XML 5文字エスケープ・有限正数 viewBox・外部参照ゼロ）
    const svg = exportBrushPackSvg("ペン<>&\"'\u0007", DEFAULT_BRUSH_DYNAMICS_SETTINGS, sim);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('viewBox="0 0 240 84"');
    expect(svg).not.toContain("var(");
    expect(svg).not.toContain("xlink:href");
    expect(svg).not.toContain("@import");
    expect(svg).not.toContain("\u0007");
    expect(svg).toContain("&lt;&gt;&amp;&quot;&apos;");
  });

  it("S5: スコープ分離・汚染キー・孤立サロゲート・破損隔離・トップレベル保護・getItem例外・3点ロールバック", () => {
    // :: 衝突なし & 汚染キー & 孤立サロゲート
    const k1 = buildBrushDynamicsScopeKey("a::b", "c");
    const k2 = buildBrushDynamicsScopeKey("a", "b::c");
    expect(k1).not.toBe(k2);
    expect(() => buildBrushDynamicsScopeKey("p\uD800", "l\uDC00")).not.toThrow();
    const protoKey = buildBrushDynamicsScopeKey("__proto__", "toString");
    expect(applyBrushPreset(protoKey, "flat_oil").ok).toBe(true);
    expect(getBrushDynamicsSnapshot(protoKey).state.presetName).toBe("平筆");

    // 1スコープ破損＋健全スコープ無影響＋__quarantined保持＋隔離中書込ブロック
    clearBrushDynamicsStoreForTests();
    const okScope = buildBrushDynamicsScopeKey("proj_ok", "背景");
    const badScope = buildBrushDynamicsScopeKey("proj_bad", "破損層");
    const seeded = {
      version: 1,
      scopes: {
        [okScope]: { presetName: "丸ペン", settings: BRUSH_PRESETS[1].settings },
        [badScope]: { presetName: 12345, settings: {} },
      },
    };
    storage.setItem(BRUSH_DYNAMICS_STORAGE_KEY, JSON.stringify(seeded));

    // 連続 2 回読取で破損警告維持（未ハイドレート読取キャッシュ）
    const r1 = getBrushDynamicsSnapshot(badScope);
    const r2 = getBrushDynamicsSnapshot(badScope);
    expect(r1.quarantined).toBe(true);
    expect(r2.quarantined).toBe(true);
    expect(r2.loadCorrupted).toBe(true);
    expect(getBrushDynamicsSnapshot(okScope).state.presetName).toBe("丸ペン");

    // 隔離中スコープへの書込はブロック
    expect(applyBrushPreset(badScope, "g_pen").ok).toBe(false);
    // 健全スコープ保存時に __quarantined マーカーが保持される
    expect(applyBrushPreset(okScope, "charcoal_dry").ok).toBe(true);
    const persistedAfterSibling = JSON.parse(storage.getItem(BRUSH_DYNAMICS_STORAGE_KEY) ?? "{}");
    expect(persistedAfterSibling.__quarantined?.[badScope]).toBeTruthy();

    // 明示リセットで隔離解除
    expect(resetBrushDynamicsScope(badScope).ok).toBe(true);
    expect(getBrushDynamicsSnapshot(badScope).quarantined).toBe(false);

    // 3点ロールバック（書込失敗 & ロールバック時 setItem 失敗でもメモリ整合）
    const beforeRollback = getBrushDynamicsSnapshot(okScope).state.presetName;
    storage.failSet = true;
    storage.failRollbackSet = true;
    expect(applyBrushPreset(okScope, "scatter_spatter").ok).toBe(false);
    expect(getBrushDynamicsSnapshot(okScope).state.presetName).toBe(beforeRollback);

    // read-back 不一致ロールバック（localStorage 内容まで厳密復元を検証）
    storage.failSet = false;
    storage.failRollbackSet = false;
    const prevRaw = storage.getItem(BRUSH_DYNAMICS_STORAGE_KEY);
    storage.corruptReadBackOnce = true;
    expect(applyBrushPreset(okScope, "soft_airbrush").ok).toBe(false);
    expect(getBrushDynamicsSnapshot(okScope).state.presetName).toBe(beforeRollback);
    expect(storage.getItem(BRUSH_DYNAMICS_STORAGE_KEY)).toBe(prevRaw);

    // 未知キーや __quarantined: false を含むスコープは隔離される
    clearBrushDynamicsStoreForTests();
    const extraKeyScope = buildBrushDynamicsScopeKey("p_extra", "l_extra");
    storage.setItem(
      BRUSH_DYNAMICS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        scopes: {
          [extraKeyScope]: {
            presetName: "Gペン",
            settings: DEFAULT_BRUSH_DYNAMICS_SETTINGS,
            unexpectedKey: 1,
            __quarantined: false,
          },
        },
      }),
    );
    expect(getBrushDynamicsSnapshot(extraKeyScope).quarantined).toBe(true);

    // トップレベル破損保護（別スコープ書込で生データを消去しない）
    clearBrushDynamicsStoreForTests();
    storage.setItem(BRUSH_DYNAMICS_STORAGE_KEY, "{CORRUPT_TOP_LEVEL");
    expect(applyBrushPreset(okScope, "g_pen").ok).toBe(false);
    expect(storage.getItem(BRUSH_DYNAMICS_STORAGE_KEY)).toBe("{CORRUPT_TOP_LEVEL");

    // getItem 例外耐性
    clearBrushDynamicsStoreForTests();
    storage.failGet = true;
    expect(getBrushDynamicsSnapshot(okScope).globalCorrupted).toBe(true);
    hydrateBrushDynamicsFromStorage();
    expect(getBrushDynamicsSnapshot(okScope).globalCorrupted).toBe(true);
    storage.failGet = false;
  });

  it("S6: 本物の React 19 createRoot + StrictMode で LIFO Escape・単一 role=alert・FileReader・確認モーダル2連打・blob 3点検証・IME防御を実実行", async () => {
    // 1. RetouchHealPanel 初期折りたたみ＆localStorage.setItem 0回
    storage.setItemCalls = 0;
    const retouchHtml = renderToStaticMarkup(
      createElement(RetouchHealPanel, {
        state: createDefaultLayerRetouchHealState(),
        layerName: "線画",
        paintActive: false,
        pickingCloneSource: false,
        onSetMode: () => {},
        onUpdateBrushParams: () => {},
        onTogglePaintActive: () => {},
        onStartPickCloneSource: () => {},
        onToggleEnabled: () => {},
        onToggleShowBeforeOriginal: () => {},
        onUndoLastStroke: () => {},
        onClearStrokes: () => {},
        onQuickDemoHeal: () => {},
      }),
    );
    expect(retouchHtml).toContain('data-testid="brush-dynamics-studio-disclosure"');
    expect(retouchHtml).not.toContain('data-testid="brush-dynamics-studio-panel"');
    expect(storage.setItemCalls).toBe(0);

    // 2. 破損ストレージで StrictMode 下の単一 role="alert" & 隔離解除モーダル確認
    const badScope = buildBrushDynamicsScopeKey("p1", "l1");
    storage.setItem(
      BRUSH_DYNAMICS_STORAGE_KEY,
      JSON.stringify({ version: 1, scopes: { [badScope]: { bad: true } } }),
    );
    await dom.render(createElement(BrushDynamicsStudioPanel, { projectId: "p1", layerName: "l1" }));
    expect(dom.container.findAllByRole("alert")).toHaveLength(1);
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // 隔離解除ボタン -> 確認モーダル表示 -> LIFO Escape 検証
    const mustFind = (id: string): MiniElement => {
      const el = dom.container.findByTestId(id);
      if (!el) throw new Error(`Missing testId: ${id}`);
      return el;
    };
    const clearBtn = mustFind("brush-dyn-clear-quarantine-btn");
    await act(async () => clearBtn.click());
    expect(dom.container.findByTestId("brush-dyn-confirm-modal")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // 2重登録 LIFO テスト
    const outerEsc = vi.fn();
    const unregOuter = registerModalEscapeHandler(outerEsc);
    expect(invokeTopModalEscapeHandler()).toBe(true);
    expect(outerEsc).toHaveBeenCalledTimes(1);
    unregOuter();
    // まだモーダルが開いているので 1 回の Escape でモーダルが閉じる
    let closedByEsc = false;
    await act(async () => {
      closedByEsc = invokeTopModalEscapeHandler();
    });
    expect(closedByEsc).toBe(true);
    expect(dom.container.findByTestId("brush-dyn-confirm-modal")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // 隔離解除を再オープン -> キャンセル不変 -> 再オープンして別 nativeEvent 2連打単回実行
    await act(async () => clearBtn.click());
    await act(async () => mustFind("brush-dyn-confirm-cancel-btn").click());
    expect(getBrushDynamicsSnapshot(badScope).quarantined).toBe(true);

    await act(async () => mustFind("brush-dyn-clear-quarantine-btn").click());
    const applyBtn = mustFind("brush-dyn-confirm-apply-btn");
    const applyProps = getReactProps(applyBtn);
    storage.setItemCalls = 0;
    await act(async () => {
      applyProps.onClick({ nativeEvent: { id: 1 } });
      applyProps.onClick({ nativeEvent: { id: 2 } });
    });
    expect(storage.setItemCalls).toBe(1);
    expect(getBrushDynamicsSnapshot(badScope).quarantined).toBe(false);
    // info 通知時は role="alert" が残らない（排他性）
    expect(dom.container.findAllByRole("alert")).toHaveLength(0);
    expect(dom.container.findByTestId("brush-dyn-status")).not.toBeNull();

    // 3. キーボード防御（Enter/Space + IME/repeat/modifier 抑止、Ctrl+S / Alt+1 非遮断）
    const presetBtn = mustFind("brush-dyn-preset-flat_oil");
    const keyProps = getReactProps(presetBtn);
    const blockedEv = (extra: Record<string, unknown>) => {
      const ev = { key: "Enter", preventDefault: vi.fn(), ...extra };
      keyProps.onKeyDown(ev);
      return ev.preventDefault;
    };
    expect(blockedEv({ isComposing: true })).toHaveBeenCalledTimes(1);
    expect(blockedEv({ nativeEvent: { isComposing: true } })).toHaveBeenCalledTimes(1);
    expect(blockedEv({ keyCode: 229 })).toHaveBeenCalledTimes(1);
    expect(blockedEv({ nativeEvent: { keyCode: 229 } })).toHaveBeenCalledTimes(1);
    expect(blockedEv({ repeat: true })).toHaveBeenCalledTimes(1);
    expect(blockedEv({ altKey: true })).toHaveBeenCalledTimes(1);
    expect(blockedEv({ ctrlKey: true })).toHaveBeenCalledTimes(1);
    expect(blockedEv({ metaKey: true })).toHaveBeenCalledTimes(1);
    expect(blockedEv({ key: " ", isComposing: true })).toHaveBeenCalledTimes(1);
    // Ctrl+S / Alt+1 / Cmd+S は非遮断
    expect(blockedEv({ key: "s", ctrlKey: true })).toHaveBeenCalledTimes(0);
    expect(blockedEv({ key: "1", altKey: true })).toHaveBeenCalledTimes(0);
    expect(blockedEv({ key: "s", metaKey: true })).toHaveBeenCalledTimes(0);

    // 4. FileReader 契約（abortActiveReader が 0B / 上限超過より前、競合・遅着・自己abort vs 外部abort・valueリセット）
    const readers: MockFileReaderInstance[] = [];
    class MockFileReader implements MockFileReaderInstance {
      result: string | ArrayBuffer | null = null;
      readyState = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      aborted = false;
      readStarted = false;
      readFile: File | null = null;
      constructor() {
        readers.push(this);
      }
      abort(): void {
        this.aborted = true;
        this.onabort?.();
      }
      readAsText(file: File): void {
        this.readStarted = true;
        this.readFile = file;
      }
    }
    Object.defineProperty(globalThis, "FileReader", {
      value: MockFileReader,
      configurable: true,
      writable: true,
    });

    const fileInput = mustFind("brush-dyn-file-input");
    const fileProps = getReactProps(fileInput);
    const makeEv = (size: number) => {
      const target = { files: [{ size, name: "test.json" } as File], value: "C:\\fake.json" };
      return { target };
    };

    // 開始
    await act(async () => fileProps.onChange(makeEv(100)));
    expect(readers).toHaveLength(1);
    const rFirst = readers[0];

    // 0B 選択 -> 0B エラーより前に rFirst.abort() され、自己abortは無通知で0Bエラーが出る
    const zeroEv = makeEv(0);
    await act(async () => fileProps.onChange(zeroEv));
    expect(rFirst.aborted).toBe(true);
    expect(zeroEv.target.value).toBe("");
    expect(dom.container.findByTestId("brush-dyn-alert")?.textContent).toContain("0バイト");

    // 1,048,577 B -> abortActiveReader() 後に上限エラー
    await act(async () => fileProps.onChange(makeEv(120)));
    const rSecond = readers[1];
    await act(async () => fileProps.onChange(makeEv(1_048_577)));
    expect(rSecond.aborted).toBe(true);
    expect(dom.container.findByTestId("brush-dyn-alert")?.textContent).toContain("1 MiB");

    // 遅着 onload 無視
    rFirst.result = exportBrushPackJson("遅着", DEFAULT_BRUSH_DYNAMICS_SETTINGS);
    await act(async () => rFirst.onload?.());
    expect(dom.container.findByTestId("brush-dyn-confirm-modal")).toBeNull();

    // 外部 onabort はエラー通知
    await act(async () => fileProps.onChange(makeEv(200)));
    const rExtAbort = readers[2];
    await act(async () => rExtAbort.onabort?.());
    expect(dom.container.findByTestId("brush-dyn-alert")?.textContent).toContain("外部から中断");

    // BOM のみ拒否 & 非文字列拒否
    await act(async () => fileProps.onChange(makeEv(3)));
    readers[3].result = "\uFEFF";
    await act(async () => readers[3].onload?.());
    expect(dom.container.findByTestId("brush-dyn-alert")?.textContent).toContain("BOMのみ");

    await act(async () => fileProps.onChange(makeEv(10)));
    readers[4].result = new ArrayBuffer(4);
    await act(async () => readers[4].onload?.());
    expect(dom.container.findByTestId("brush-dyn-alert")?.textContent).toContain(
      "文字列ではありません",
    );

    // 正常 JSON 読込 -> 確認モーダル -> スコープ切替で自動閉鎖
    await act(async () => fileProps.onChange(makeEv(400)));
    readers[5].result = exportBrushPackJson("読込見本", BRUSH_PRESETS[2].settings);
    await act(async () => readers[5].onload?.());
    expect(dom.container.findByTestId("brush-dyn-confirm-modal")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await dom.render(createElement(BrushDynamicsStudioPanel, { projectId: "p2", layerName: "l2" }));
    expect(dom.container.findByTestId("brush-dyn-confirm-modal")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // 高密度設定（sizePx: 1, spacingPct: 5）の UI 指標に「600（上限）」が表示される
    const denseScope = buildBrushDynamicsScopeKey("p_cap", "l_cap");
    commitBrushDynamicsState(denseScope, {
      presetName: "高密度テスト",
      settings: { ...DEFAULT_BRUSH_DYNAMICS_SETTINGS, sizePx: 1, spacingPct: 5 },
    });
    await dom.render(
      createElement(BrushDynamicsStudioPanel, { projectId: "p_cap", layerName: "l_cap" }),
    );
    expect(dom.container.findByTestId("brush-dyn-metric-stamps")?.textContent).toBe("600（上限）");

    // 復号後マルチバイト UTF-8 境界（1,048,576 B 許可 / 1,048,577 B 拒否）
    const p2Input = getReactProps(mustFind("brush-dyn-file-input"));
    const basePack = `{"format":"${BRUSH_DYNAMICS_FORMAT}","version":${BRUSH_DYNAMICS_VERSION},"presetName":"あ","settings":${JSON.stringify(DEFAULT_BRUSH_DYNAMICS_SETTINGS)}}`;
    const baseBytes = new TextEncoder().encode(basePack).byteLength;
    const exactUtf8Pack = `${basePack}${" ".repeat(PACK_JSON_LIMITS.maxBytes - baseBytes)}`;
    expect(new TextEncoder().encode(exactUtf8Pack).byteLength).toBe(PACK_JSON_LIMITS.maxBytes);

    await act(async () => p2Input.onChange(makeEv(500)));
    const rUtfOk = readers[readers.length - 1];
    rUtfOk.result = exactUtf8Pack;
    await act(async () => rUtfOk.onload?.());
    expect(dom.container.findByTestId("brush-dyn-confirm-modal")).not.toBeNull();
    await act(async () => mustFind("brush-dyn-confirm-cancel-btn").click());

    await act(async () => p2Input.onChange(makeEv(500)));
    const rUtfNg = readers[readers.length - 1];
    rUtfNg.result = `${exactUtf8Pack} `;
    await act(async () => rUtfNg.onload?.());
    expect(dom.container.findByTestId("brush-dyn-alert")?.textContent).toContain("1 MiB");

    // onerror 通知
    await act(async () => p2Input.onChange(makeEv(200)));
    const rErr = readers[readers.length - 1];
    await act(async () => rErr.onerror?.());
    expect(dom.container.findByTestId("brush-dyn-alert")?.textContent).toContain("エラーが発生");

    // disabled 切替で進行中リーダーを abort()
    await act(async () => p2Input.onChange(makeEv(200)));
    const rDis = readers[readers.length - 1];
    await dom.render(
      createElement(BrushDynamicsStudioPanel, {
        projectId: "p_cap",
        layerName: "l_cap",
        disabled: true,
      }),
    );
    expect(rDis.aborted).toBe(true);

    // 同期例外（readAsText が throw）でも固着せずエラー通知
    await dom.render(
      createElement(BrushDynamicsStudioPanel, {
        projectId: "p_cap",
        layerName: "l_cap",
        disabled: false,
      }),
    );
    const origReadAsText = MockFileReader.prototype.readAsText;
    MockFileReader.prototype.readAsText = () => {
      throw new Error("sync boom");
    };
    await act(async () => getReactProps(mustFind("brush-dyn-file-input")).onChange(makeEv(100)));
    MockFileReader.prototype.readAsText = origReadAsText;
    expect(dom.container.findByTestId("brush-dyn-alert")?.textContent).toContain(
      "開始できませんでした",
    );

    // 5. blob: URL 3点検証・createObjectURL 例外・anchor.click() 例外 try/finally・失敗時成功通知抑止
    const revoked: string[] = [];
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url);
    };
    URL.createObjectURL = () => {
      throw new Error("blob fail");
    };
    await act(async () => mustFind("brush-dyn-export-json").click());
    expect(dom.container.findByTestId("brush-dyn-alert")?.textContent).toContain("書き出しに失敗");
    expect(dom.container.findByTestId("brush-dyn-status")).toBeNull();

    // 不正プロトコル URL 拒否
    URL.createObjectURL = () => "javascript:alert(1)";
    await act(async () => mustFind("brush-dyn-export-csv").click());
    expect(dom.container.findByTestId("brush-dyn-alert")?.textContent).toContain("書き出しに失敗");

    // anchor.click() 例外でも確実に revokeObjectURL
    URL.createObjectURL = () => "blob:http://localhost/test-1307";
    dom.doc.anchorClickHook = () => {
      throw new Error("click fail");
    };
    await act(async () => mustFind("brush-dyn-export-md").click());
    expect(revoked).toContain("blob:http://localhost/test-1307");
    expect(dom.container.findByTestId("brush-dyn-status")).toBeNull();
    dom.doc.anchorClickHook = null;

    // 正常 SVG 書き出し
    URL.createObjectURL = () => "blob:http://localhost/ok-svg";
    await act(async () => mustFind("brush-dyn-export-svg").click());
    expect(revoked).toContain("blob:http://localhost/ok-svg");
    expect(dom.container.findByTestId("brush-dyn-status")?.textContent).toContain("SVG");
  });

  it("S7: テーマCSS変数規約・禁止トークンゼロを静的検証する", () => {
    const root = path.resolve(__dirname, "../..");
    const themeCss = fs.readFileSync(path.join(root, "src/styles/theme.css"), "utf8");
    const definedVars = new Set(Array.from(themeCss.matchAll(/(--[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    const panelSrc = fs.readFileSync(
      path.join(root, "src/features/photo/BrushDynamicsStudioPanel.tsx"),
      "utf8",
    );

    // すべての var(--...) が theme.css 定義済み
    for (const m of panelSrc.matchAll(/var\((--[a-z0-9-]+)\)/gi)) {
      expect(definedVars.has(m[1]), `Undefined CSS var: ${m[1]}`).toBe(true);
    }

    // 禁止トークンゼロ
    expect(panelSrc).not.toMatch(/rgba\(/i);
    expect(panelSrc).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(panelSrc).not.toMatch(/text-\[(?:[0-9](?:\.\d+)?|\d+\.\d+)px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\S+/);
    expect(panelSrc).not.toMatch(/\bopacity-(?:30|40|45|50|60|70|80|95)\b/);
    expect(panelSrc).not.toMatch(/\btruncate\b/);
    expect(panelSrc).not.toMatch(/maxLength=/);
    expect(panelSrc).not.toMatch(/\b(?:bg|border|text)-(?:white|black)\b/);
    expect(panelSrc).not.toMatch(/window\.addEventListener\(["']keydown["']/);
    expect(panelSrc).toContain("useId()");
    expect(panelSrc).toContain("break-words");
  });
});
