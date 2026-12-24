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
import {
  FilmHalationWeaveStudioPanel,
  isValidBlobUrl,
} from "../features/timeline/FilmHalationWeaveStudioPanel";
import {
  createDefaultFilmHalationConfig,
  escapeFilmCsvCell,
  evaluateFilmHalationWeave,
  exportFilmHalationCsv,
  exportFilmHalationMarkdown,
  exportFilmHalationPackJson,
  exportFilmHalationSvg,
  FILM_GAUGE_IDS,
  FILM_HALATION_PRESETS,
  FILM_HALATION_SIMULATION_NOTICE,
  FILM_MAX_PACK_BYTES,
  FILM_MAX_STORAGE_BYTES,
  type FilmGaugeId,
  type FilmHalationWeaveConfig,
  importFilmHalationPackJson,
  sanitizeFilmMarkdownText,
  scanStrictJson,
  scrubLocalPaths,
  utf8ByteLength,
  validateFilmHalationConfig,
} from "../features/timeline/filmHalationWeaveEngine";
import {
  extractProjectIdFromClipScope,
  FILM_HALATION_MAX_HISTORY,
  FILM_HALATION_STORAGE_KEY,
  filmHalationWeaveActions,
  getFilmHalationSnapshot,
  hydrateFromStorage,
  normalizeFilmHalationScopeKey,
} from "../features/timeline/filmHalationWeaveStore";

const ROOT = path.resolve(__dirname, "../..");

// ---------------------------------------------------------------------------
// Minimal zero-dep DOM harness for React 19 createRoot + <StrictMode> + act
// ---------------------------------------------------------------------------

interface ListenerEntry {
  fn: (ev: unknown) => void;
  capture: boolean;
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
  ): void {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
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
    const pathNodes: MiniNode[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      pathNodes.push(cur);
      cur = cur.parentNode;
    }
    for (let i = pathNodes.length - 1; i >= 0; i -= 1) {
      ev.currentTarget = pathNodes[i];
      for (const entry of [...(pathNodes[i].listeners.get(String(ev.type)) ?? [])]) {
        if (entry.capture) entry.fn(ev);
      }
      if (ev.propagationStopped) return !ev.defaultPrevented;
    }
    for (let i = 0; i < pathNodes.length; i += 1) {
      ev.currentTarget = pathNodes[i];
      for (const entry of [...(pathNodes[i].listeners.get(String(ev.type)) ?? [])]) {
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
  files: Array<{ size: number; name: string }> | null = null;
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
    return { left: 0, top: 0, width: 229, height: 220, right: 229, bottom: 220, x: 0, y: 0 };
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

function mustFind(root: MiniElement, id: string): MiniElement {
  const el = root.findByTestId(id);
  if (!el) throw new Error(`Missing element data-testid="${id}"`);
  return el;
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
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.body);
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
  createEvent(): Record<string, unknown> {
    return { initEvent() {} };
  }
}

function getReactProps(el: MiniElement): Record<string, unknown> {
  const rec = el as unknown as Record<string, unknown>;
  const key = Object.keys(rec).find((k) => k.startsWith("__reactProps$"));
  return key ? (rec[key] as Record<string, unknown>) : {};
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  let setCount = 0;
  let removeCount = 0;
  let failSet = false;
  let failRemove = false;
  let silentDropSet = false;
  let silentDropRemove = false;
  let failGet = false;

  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      if (failGet) throw new Error("getItem failed");
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      removeCount += 1;
      if (failRemove) throw new Error("removeItem failed");
      if (silentDropRemove) return;
      map.delete(key);
    },
    setItem(key: string, value: string) {
      setCount += 1;
      if (failSet) throw new Error("QuotaExceededError");
      if (silentDropSet) return;
      map.set(key, String(value));
    },
  };
  return {
    storage,
    map,
    get setCount() {
      return setCount;
    },
    get removeCount() {
      return removeCount;
    },
    resetCounts() {
      setCount = 0;
      removeCount = 0;
    },
    setFailSet(v: boolean) {
      failSet = v;
    },
    setFailRemove(v: boolean) {
      failRemove = v;
    },
    setSilentDropSet(v: boolean) {
      silentDropSet = v;
    },
    setSilentDropRemove(v: boolean) {
      silentDropRemove = v;
    },
    setFailGet(v: boolean) {
      failGet = v;
    },
  };
}

function installDom() {
  const doc = new MiniDoc();
  const winListeners = new Map<string, ListenerEntry[]>();
  const win: Record<string, unknown> = {
    document: doc,
    HTMLElement: MiniElement,
    HTMLIFrameElement: class {},
    SVGElement: MiniElement,
    Node: MiniNode,
    Element: MiniElement,
    Text: MiniText,
    Event: class {},
    MouseEvent: class {},
    KeyboardEvent: class {},
    addEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opt?: boolean | AddEventListenerOptions,
    ) {
      const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
      const list = winListeners.get(type) ?? [];
      list.push({ fn, capture });
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.findIndex((i) => i.fn === fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    getSelection: () => null,
  };
  doc.defaultView = win;
  const g = globalThis as Record<string, unknown>;
  const saved = {
    window: g.window,
    document: g.document,
    HTMLElement: g.HTMLElement,
    SVGElement: g.SVGElement,
    Element: g.Element,
    Node: g.Node,
    Text: g.Text,
    IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
  };
  g.window = win;
  g.document = doc;
  g.HTMLElement = MiniElement;
  g.SVGElement = MiniElement;
  g.Element = MiniElement;
  g.Node = MiniNode;
  g.Text = MiniText;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  return {
    doc,
    win,
    winListeners,
    restore() {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete g[k];
        else g[k] = v;
      }
    },
  };
}

describe("Issue #1377: 物理フィルムハレーション・アナモルフィックフレア・明暗別粒状感・ゲートウィーブ検証スタジオ", () => {
  const originalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let mem: ReturnType<typeof createMemoryStorage>;

  beforeEach(() => {
    mem = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: mem.storage,
      configurable: true,
      writable: true,
    });
    filmHalationWeaveActions.resetForTesting(true);
    mem.resetCounts();
  });

  afterEach(() => {
    filmHalationWeaveActions.resetForTesting(true);
    if (originalStorageDesc) {
      Object.defineProperty(globalThis, "localStorage", originalStorageDesc);
    }
    vi.restoreAllMocks();
  });

  it("S1: 4種フィルム規格・6種プロ演出見本（pass×4, warn×1, fail×1）・UI衛生規約", () => {
    expect(FILM_GAUGE_IDS).toEqual(["super8", "film_16mm", "cinema_35mm", "imax_65mm"]);
    expect(FILM_HALATION_PRESETS).toHaveLength(6);

    const statusCounts = { pass: 0, warn: 0, fail: 0 };
    for (const preset of FILM_HALATION_PRESETS) {
      const ev = evaluateFilmHalationWeave(preset.config);
      expect(ev.status, `preset ${preset.id}`).toBe(preset.expectedStatus);
      expect(Number.isFinite(ev.requiredOverscanScale)).toBe(true);
      expect(Number.isFinite(ev.halationCoveragePct)).toBe(true);
      expect(Number.isFinite(ev.grainPeakDensity)).toBe(true);
      expect(Number.isFinite(ev.flareClipRiskPct)).toBe(true);
      statusCounts[ev.status] += 1;
    }
    expect(statusCounts).toEqual({ pass: 4, warn: 1, fail: 1 });

    // SSR collapsed default
    const collapsedHtml = renderToStaticMarkup(
      createElement(FilmHalationWeaveStudioPanel, { scopeKey: "p-ssr" }),
    );
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain('data-testid="film-halation-weave-body"');
    expect(mem.setCount).toBe(0);
    expect(mem.removeCount).toBe(0);

    // SSR expanded checks
    const expandedHtml = renderToStaticMarkup(
      createElement(FilmHalationWeaveStudioPanel, { scopeKey: "p-ssr", defaultOpen: true }),
    );
    expect(expandedHtml).toContain(FILM_HALATION_SIMULATION_NOTICE);
    expect(expandedHtml).toContain('data-testid="film-halation-spatial-svg"');
    expect(expandedHtml).toContain('data-testid="film-halation-curve-svg"');
    for (const p of FILM_HALATION_PRESETS) {
      expect(expandedHtml).toContain(`data-testid="film-halation-weave-preset-${p.id}"`);
    }

    // Static hygiene checks across changed panel/engine/store/host
    const panelSrc = fs.readFileSync(
      path.join(ROOT, "src/features/timeline/FilmHalationWeaveStudioPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).not.toContain("disabled:opacity-");
    expect(panelSrc).not.toContain("opacity-55");
    expect(panelSrc).not.toContain("text-amber-200");
    expect(panelSrc).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(panelSrc).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(panelSrc).not.toContain('window.addEventListener("keydown"');
    const panelCode = panelSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(panelCode).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toContain("flp_");
    expect(panelSrc).not.toMatch(/enabled:border-transparent[\s\S]{0,120}hover:border-/);

    // Verify all CSS var(--...) references in panel exist in theme.css
    const themeCss = fs.readFileSync(path.join(ROOT, "src/styles/theme.css"), "utf8");
    const definedVars = new Set(Array.from(themeCss.matchAll(/(--[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const m of panelSrc.matchAll(/var\((--[a-z0-9-]+)\)/gi)) {
      expect(definedVars.has(m[1]), `undefined CSS token ${m[1]}`).toBe(true);
    }
  });

  it("S2: ハレーション単調性・0境界・色比・フレア・明暗別粒状感・ゲートウィーブ厳密計算", () => {
    const base = createDefaultFilmHalationConfig();

    // Halation threshold sweep: lowering threshold MUST monotonically non-decrease coverage & red energy
    let prevCov = -1;
    let prevEnergy = -1;
    for (const threshold of [0.98, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2]) {
      const ev = evaluateFilmHalationWeave({
        ...base,
        halationThreshold: threshold,
        halationRadiusPx: 20,
        halationStrength: 0.9,
      });
      expect(ev.halationCoveragePct).toBeGreaterThanOrEqual(prevCov);
      expect(ev.halationRedEnergy).toBeGreaterThanOrEqual(prevEnergy);
      prevCov = ev.halationCoveragePct;
      prevEnergy = ev.halationRedEnergy;
    }
    expect(prevCov).toBeGreaterThan(55);

    // Halation 0 boundary
    const zeroStr = evaluateFilmHalationWeave({ ...base, halationStrength: 0 });
    expect(zeroStr.halationCoveragePct).toBe(0);
    expect(zeroStr.halationRedEnergy).toBe(0);
    const zeroRad = evaluateFilmHalationWeave({ ...base, halationRadiusPx: 0 });
    expect(zeroRad.halationCoveragePct).toBe(0);
    expect(zeroRad.halationRedEnergy).toBe(0);

    // Halation color ratio R > G > B and warmth increases G/R
    const cool = evaluateFilmHalationWeave({
      ...base,
      halationStrength: 0.8,
      halationRadiusPx: 12,
      halationWarmth: 0,
    });
    const warm = evaluateFilmHalationWeave({
      ...base,
      halationStrength: 0.8,
      halationRadiusPx: 12,
      halationWarmth: 1,
    });
    expect(cool.halationRgb.r).toBeGreaterThan(cool.halationRgb.g);
    expect(cool.halationRgb.g).toBeGreaterThan(cool.halationRgb.b);
    expect(warm.halationRgb.r).toBeGreaterThan(warm.halationRgb.g);
    expect(warm.halationRgb.g).toBeGreaterThan(warm.halationRgb.b);
    expect(warm.halationRgb.g / warm.halationRgb.r).toBeGreaterThan(
      cool.halationRgb.g / cool.halationRgb.r,
    );

    // Anamorphic flare 0 boundary & monotonicity
    const flareZero = evaluateFilmHalationWeave({ ...base, anamorphicFlareStrength: 0 });
    expect(flareZero.flareEnergy).toBe(0);
    expect(flareZero.flareClipRiskPct).toBe(0);
    const flareMid = evaluateFilmHalationWeave({
      ...base,
      anamorphicFlareStrength: 0.5,
      anamorphicStreakSpanPct: 40,
    });
    const flareHigh = evaluateFilmHalationWeave({
      ...base,
      anamorphicFlareStrength: 1.0,
      anamorphicStreakSpanPct: 80,
    });
    expect(flareHigh.flareEnergy).toBeGreaterThan(flareMid.flareEnergy);
    expect(flareHigh.flareClipRiskPct).toBeGreaterThan(flareMid.flareClipRiskPct);
    expect(flareHigh.flareReachPx).toBeGreaterThan(flareMid.flareReachPx);

    // Grain curve 21 points, zero boundary, gauge ordering (with grainAmount > 0 & weights > 0)
    const grainZero = evaluateFilmHalationWeave({ ...base, grainAmount: 0 });
    expect(grainZero.grainSamples).toHaveLength(21);
    expect(grainZero.grainSamples.every((s) => s.grainDensity === 0)).toBe(true);
    expect(grainZero.highlightRetentionPct).toBe(100);

    const gauges: FilmGaugeId[] = ["super8", "film_16mm", "cinema_35mm", "imax_65mm"];
    const means = gauges.map((filmGauge) =>
      evaluateFilmHalationWeave({
        ...base,
        filmGauge,
        grainAmount: 0.5,
        grainShadowWeight: 1,
        grainMidtoneWeight: 1,
        grainHighlightWeight: 1,
      }),
    );
    expect(means[0].grainMeanDensity).toBeGreaterThan(means[1].grainMeanDensity);
    expect(means[1].grainMeanDensity).toBeGreaterThan(means[2].grainMeanDensity);
    expect(means[2].grainMeanDensity).toBeGreaterThan(means[3].grainMeanDensity);
    expect(means[0].highlightRetentionPct).toBeLessThan(means[3].highlightRetentionPct);

    // Gate weave exact 1.0000 at 0 & strict monotonicity on dominant axis & rotation
    const weaveZero = evaluateFilmHalationWeave({
      ...base,
      weaveAmpXPx: 0,
      weaveAmpYPx: 0,
      weaveRotDeg: 0,
    });
    expect(weaveZero.requiredOverscanScale).toBe(1);
    expect(weaveZero.cropLossPct).toBe(0);

    const weaveX1 = evaluateFilmHalationWeave({
      ...base,
      weaveAmpXPx: 10,
      weaveAmpYPx: 0,
      weaveRotDeg: 0,
    });
    const weaveX2 = evaluateFilmHalationWeave({
      ...base,
      weaveAmpXPx: 20,
      weaveAmpYPx: 0,
      weaveRotDeg: 0,
    });
    expect(weaveX1.requiredOverscanScale).toBeGreaterThan(1);
    expect(weaveX2.requiredOverscanScale).toBeGreaterThan(weaveX1.requiredOverscanScale);
    expect(weaveX2.cropLossPct).toBeGreaterThan(weaveX1.cropLossPct);

    const weaveY1 = evaluateFilmHalationWeave({
      ...base,
      weaveAmpXPx: 0,
      weaveAmpYPx: 12,
      weaveRotDeg: 0,
    });
    const weaveY2 = evaluateFilmHalationWeave({
      ...base,
      weaveAmpXPx: 0,
      weaveAmpYPx: 24,
      weaveRotDeg: 0,
    });
    expect(weaveY2.requiredOverscanScale).toBeGreaterThan(weaveY1.requiredOverscanScale);

    const weaveR1 = evaluateFilmHalationWeave({
      ...base,
      weaveAmpXPx: 0,
      weaveAmpYPx: 0,
      weaveRotDeg: 0.5,
    });
    const weaveR2 = evaluateFilmHalationWeave({
      ...base,
      weaveAmpXPx: 0,
      weaveAmpYPx: 0,
      weaveRotDeg: 1.5,
    });
    expect(weaveR2.requiredOverscanScale).toBeGreaterThan(weaveR1.requiredOverscanScale);

    // Non-finite fails closed
    const nanEval = evaluateFilmHalationWeave({ ...base, weaveAmpXPx: Number.NaN });
    expect(nanEval.status).toBe("fail");
  });

  it("S3: 合否判定の確定閾値境界と fail 優先順位", () => {
    const clean = {
      ...createDefaultFilmHalationConfig(),
      halationStrength: 0,
      anamorphicFlareStrength: 0,
      grainAmount: 0,
      weaveAmpXPx: 0,
      weaveAmpYPx: 0,
      weaveRotDeg: 0,
    };
    expect(evaluateFilmHalationWeave(clean).status).toBe("pass");

    // Halation coverage exact 30% (threshold 0.75 -> 6/20 = 30%) => pass, 0.70 (35%) => warn, 0.45 (60%) => fail
    expect(
      evaluateFilmHalationWeave({
        ...clean,
        halationStrength: 0.5,
        halationRadiusPx: 10,
        halationThreshold: 0.75,
      }).status,
    ).toBe("pass");
    expect(
      evaluateFilmHalationWeave({
        ...clean,
        halationStrength: 0.5,
        halationRadiusPx: 10,
        halationThreshold: 0.7,
      }).status,
    ).toBe("warn");
    expect(
      evaluateFilmHalationWeave({
        ...clean,
        halationStrength: 0.5,
        halationRadiusPx: 10,
        halationThreshold: 0.45,
      }).status,
    ).toBe("fail");

    // Mixed fail + warn: status is fail and fail issues precede warn issues
    const mixed = evaluateFilmHalationWeave({
      ...clean,
      halationStrength: 0.5,
      halationRadiusPx: 10,
      halationThreshold: 0.7, // warn
      weaveAmpYPx: 24,
      weaveRotDeg: 1.8, // fail (> 1.08)
    });
    expect(mixed.status).toBe("fail");
    expect(mixed.issues[0].severity).toBe("fail");
    expect(mixed.issues.some((i) => i.severity === "warn")).toBe(true);
  });

  it("S4: 4形式書き出し（JSON / CSV / Markdown / SVG）の注記とサニタイズ", () => {
    const cfg: FilmHalationWeaveConfig = {
      ...createDefaultFilmHalationConfig(),
      label: "検証 /Users/alice/secret.mp4 https://example.com/ref v1.0 1/2",
    };
    const ev = evaluateFilmHalationWeave(cfg);

    // JSON
    const jsonText = exportFilmHalationPackJson(cfg, "p=projA|t=v1|c=c1");
    expect(jsonText).toContain(FILM_HALATION_SIMULATION_NOTICE);
    expect(importFilmHalationPackJson(jsonText).ok).toBe(true);

    // Cross-clip import applies config only to current scope
    const res = filmHalationWeaveActions.importPackJson("p=projB|t=v2|c=c9", jsonText);
    expect(res.ok).toBe(true);
    expect(getFilmHalationSnapshot("p=projB|t=v2|c=c9").scopeKey).toBe("p=projB|t=v2|c=c9");

    // CSV: single BOM, path scrub before formula guard, https protected, pure neg exempt, tab/cr/lf guarded
    const csv = exportFilmHalationCsv(cfg, ev, "p=projA");
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1)).not.toContain("\uFEFF");
    expect(csv).toContain(FILM_HALATION_SIMULATION_NOTICE);
    expect(csv).toContain("https://example.com/ref");
    expect(csv).not.toContain("/Users/alice");
    expect(csv).toContain("v1.0");
    expect(csv).toContain("1/2");

    expect(escapeFilmCsvCell("-12.5")).toBe("-12.5");
    expect(escapeFilmCsvCell("-1+2")).toBe("'-1+2");
    expect(escapeFilmCsvCell("\u2060=CMD()")).toBe("'\u2060=CMD()");
    expect(escapeFilmCsvCell(" =SUM(A1)")).toBe("' =SUM(A1)");
    expect(escapeFilmCsvCell("\t=SUM(A1)")).toBe("'\t=SUM(A1)");
    expect(escapeFilmCsvCell("\n=SUM(A1)")).toBe('"\'\n=SUM(A1)"');
    expect(escapeFilmCsvCell('a,"b"')).toBe('"a,""b"""');
    expect(escapeFilmCsvCell("file:///etc/passwd")).toBe("[path]");
    expect(scrubLocalPaths("https://example.com/a C:\\Users\\bob\\x.png")).toBe(
      "https://example.com/a [path]",
    );

    // Markdown: entity decode + invisible 0x2060..0x2069 + tab/newline split scheme fail-closed
    const mdOk = exportFilmHalationMarkdown(cfg, ev, "p=projA");
    expect(mdOk.ok).toBe(true);
    if (mdOk.ok) {
      expect(mdOk.markdown).toContain(FILM_HALATION_SIMULATION_NOTICE);
      expect(mdOk.markdown).not.toContain("/Users/alice");
    }
    expect(sanitizeFilmMarkdownText("java&tab;script&colon;alert(1)").ok).toBe(false);
    expect(sanitizeFilmMarkdownText("java\nscript:alert(1)").ok).toBe(false);
    expect(sanitizeFilmMarkdownText("data&amp;colon;text/html").ok).toBe(false);
    expect(sanitizeFilmMarkdownText("d\u2060a\u2069ta:text/html,hi").ok).toBe(false);
    expect(sanitizeFilmMarkdownText("vbscript&#58;msgbox(1)").ok).toBe(false);
    expect(sanitizeFilmMarkdownText("```js\nalert(1)\n```").ok).toBe(true);
    const angle = sanitizeFilmMarkdownText("<script>x</script>");
    expect(angle.ok && !angle.text.includes("<script>")).toBe(true);
    // Double-encoded dangerous scheme
    expect(sanitizeFilmMarkdownText("javascript&amp;colon;alert(1)").ok).toBe(false);

    // Non-finite renders "—" in CSV & Markdown
    const nanEv = evaluateFilmHalationWeave({ ...cfg, weaveAmpXPx: Number.NaN });
    expect(exportFilmHalationCsv(cfg, nanEv, "s")).toContain("—");
    const mdNan = exportFilmHalationMarkdown(cfg, nanEv, "s");
    expect(mdNan.ok && mdNan.markdown.includes("—")).toBe(true);

    // SVG: HEX resolved only, zero var(/url(/<clipPath/<script/on*=
    const svg = exportFilmHalationSvg({ ...cfg, label: 'Test <a onclick="x"> & "b"' }, ev, "dark");
    expect(svg).toContain(FILM_HALATION_SIMULATION_NOTICE);
    expect(svg).not.toContain("var(");
    expect(svg).not.toContain("url(");
    expect(svg).not.toContain("<clipPath");
    expect(svg).not.toContain("<script");
    const openTagsOnly = (svg.match(/<[^/!][^>]*>/g) ?? [])
      .map((t) => t.replace(/"[^"]*"/g, '""'))
      .join(" ");
    expect(openTagsOnly).not.toMatch(/\bon[a-z]+\s*=/i);
    expect(svg).not.toContain("<a ");
    expect(svg).not.toContain("/Users/alice");
    expect(svg).toContain("&lt;a");
  });

  it("S5: React 19 StrictMode 実DOM対話・aria-invalid/describedby・disabled時解除モーダル・両側キーガード・FileReader・blob検証", async () => {
    const dom = installDom();
    const container = dom.doc.createElement("div");
    dom.doc.body.appendChild(container);
    let root: Root | null = null;

    // 1. Blob 3-point validation
    expect(isValidBlobUrl("blob:https://example.com/1234")).toBe(true);
    expect(isValidBlobUrl("blob: bad")).toBe(false);
    expect(isValidBlobUrl("https://example.com")).toBe(false);
    expect(isValidBlobUrl("")).toBe(false);

    try {
      // 2. Collapsed initial render writes 0 times
      await act(async () => {
        root = createRoot(container as unknown as Element);
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(FilmHalationWeaveStudioPanel, {
              scopeKey: JSON.stringify(["proj-1", "v1", "clip-1"]),
            }),
          ),
        );
      });
      expect(mem.setCount).toBe(0);
      expect(mem.removeCount).toBe(0);
      expect(dom.winListeners.get("keydown") ?? []).toHaveLength(0);

      // 3. Expand panel, enter out-of-range value -> aria-invalid + aria-describedby pointing to live alert
      const toggle = mustFind(container, "film-halation-weave-toggle");
      await act(async () => {
        (getReactProps(toggle).onClick as (ev: unknown) => void)({
          currentTarget: toggle,
          preventDefault() {},
          stopPropagation() {},
        });
      });
      const input = mustFind(container, "film-halation-weave-input-halationThreshold");
      await act(async () => {
        (getReactProps(input).onKeyDown as (ev: unknown) => void)({
          key: "Enter",
          isComposing: false,
          currentTarget: { value: "0.05", blur() {} },
          preventDefault() {},
        });
      });
      const alertEl = mustFind(container, "film-halation-weave-live-alert");
      expect(alertEl).not.toBeNull();
      const alertId = alertEl.getAttribute("id");
      expect(alertId).toBeTruthy();
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(input.getAttribute("aria-describedby")).toBe(alertId);

      // Blur restores & clears aria-invalid / aria-describedby
      await act(async () => {
        (getReactProps(input).onBlur as (ev: unknown) => void)({
          currentTarget: { value: "0.05" },
        });
      });
      expect(input.getAttribute("aria-invalid")).toBeNull();
      expect(input.getAttribute("aria-describedby")).toBeNull();

      // 4. Dual key guard on <select> & button without calling preventDefault()
      const flareSelect = mustFind(container, "film-halation-weave-flare-tone");
      let preventCalled = false;
      await act(async () => {
        (getReactProps(flareSelect).onKeyDown as (ev: unknown) => void)({
          key: "ArrowDown",
          isComposing: true,
          repeat: false,
          altKey: false,
          ctrlKey: false,
          metaKey: false,
          currentTarget: flareSelect,
          preventDefault() {
            preventCalled = true;
          },
        });
      });
      expect(preventCalled).toBe(false);

      // Blocked <select> keydown while locked suppresses subsequent onChange even after unlock
      const selectScope = JSON.stringify(["proj-1", "v1", "clip-1"]);
      await act(async () => {
        root?.render(
          createElement(
            StrictMode,
            null,
            createElement(FilmHalationWeaveStudioPanel, {
              scopeKey: selectScope,
              disabled: true,
              defaultOpen: true,
            }),
          ),
        );
      });
      const lockedSelect = mustFind(container, "film-halation-weave-flare-tone");
      await act(async () => {
        (getReactProps(lockedSelect).onKeyDown as (ev: unknown) => void)({
          key: "ArrowDown",
          isComposing: false,
          repeat: false,
          altKey: false,
          ctrlKey: false,
          metaKey: false,
          currentTarget: lockedSelect,
          preventDefault() {
            preventCalled = true;
          },
        });
      });
      expect(preventCalled).toBe(false);
      // Unlock without keyup/blur/pointerdown -> onChange MUST still be suppressed once
      await act(async () => {
        root?.render(
          createElement(
            StrictMode,
            null,
            createElement(FilmHalationWeaveStudioPanel, {
              scopeKey: selectScope,
              disabled: false,
              defaultOpen: true,
            }),
          ),
        );
      });
      const unlockedSelect = mustFind(container, "film-halation-weave-flare-tone");
      await act(async () => {
        (getReactProps(unlockedSelect).onChange as (ev: unknown) => void)({
          currentTarget: Object.assign(unlockedSelect, { value: "cobalt_blue" }),
        });
      });
      expect(getFilmHalationSnapshot(selectScope).config.flareTone).toBe("warm_amber");
      // Second normal onChange succeeds after blocked ref was consumed
      await act(async () => {
        (getReactProps(unlockedSelect).onChange as (ev: unknown) => void)({
          currentTarget: Object.assign(unlockedSelect, { value: "cobalt_blue" }),
        });
      });
      expect(getFilmHalationSnapshot(selectScope).config.flareTone).toBe("cobalt_blue");

      // 5. Quarantine banner & clear modal stay visible even when parent disabled={true}
      const qScope = normalizeFilmHalationScopeKey(JSON.stringify(["proj-q", "v1", "clip-q"]));
      mem.map.set(
        FILM_HALATION_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          scopes: [],
          quarantined: [{ scopeKey: qScope, raw: { broken: true }, reason: "破損テスト" }],
        }),
      );
      await act(async () => {
        filmHalationWeaveActions.resetForTesting(false);
        root?.render(
          createElement(
            StrictMode,
            null,
            createElement(FilmHalationWeaveStudioPanel, {
              scopeKey: JSON.stringify(["proj-q", "v1", "clip-q"]),
              disabled: false,
            }),
          ),
        );
      });
      expect(container.findByTestId("film-halation-weave-protection-banner")).not.toBeNull();

      // Open clear modal
      const clearBtn = mustFind(container, "film-halation-weave-clear-protection-btn");
      await act(async () => {
        (getReactProps(clearBtn).onClick as (ev: unknown) => void)({
          currentTarget: clearBtn,
          preventDefault() {},
          stopPropagation() {},
        });
      });
      expect(container.findByTestId("film-halation-weave-confirm-modal")).not.toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(true);

      // Transition parent to disabled={true}: clear modal STAYS visible, confirm button disabled, cancel enabled
      await act(async () => {
        root?.render(
          createElement(
            StrictMode,
            null,
            createElement(FilmHalationWeaveStudioPanel, {
              scopeKey: JSON.stringify(["proj-q", "v1", "clip-q"]),
              disabled: true,
            }),
          ),
        );
      });
      expect(container.findByTestId("film-halation-weave-protection-banner")).not.toBeNull();
      expect(container.findByTestId("film-halation-weave-confirm-modal")).not.toBeNull();
      expect(mustFind(container, "film-halation-weave-confirm-ok").disabled).toBe(true);
      expect(mustFind(container, "film-halation-weave-confirm-cancel").disabled).toBe(false);

      // LIFO Escape closes modal
      const outerEsc = vi.fn();
      const unregOuter = registerModalEscapeHandler(outerEsc);
      unregOuter();
      await act(async () => {
        invokeTopModalEscapeHandler();
      });
      expect(container.findByTestId("film-halation-weave-confirm-modal")).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // 6. Invalid blob URL must NOT call revokeObjectURL and must NOT overwrite alert
      const origUrl = globalThis.URL;
      const revokeSpy = vi.fn();
      (globalThis as Record<string, unknown>).URL = {
        createObjectURL: () => "javascript:alert(1)",
        revokeObjectURL: revokeSpy,
      };
      try {
        await act(async () => {
          root?.render(
            createElement(
              StrictMode,
              null,
              createElement(FilmHalationWeaveStudioPanel, {
                scopeKey: "blob-test",
                disabled: false,
                defaultOpen: true,
              }),
            ),
          );
        });
        const exportJson = mustFind(container, "film-halation-weave-export-json");
        await act(async () => {
          (getReactProps(exportJson).onClick as (ev: unknown) => void)({
            currentTarget: exportJson,
            preventDefault() {},
            stopPropagation() {},
          });
        });
        expect(revokeSpy).not.toHaveBeenCalled();
        expect(container.findByTestId("film-halation-weave-live-alert")).not.toBeNull();
      } finally {
        (globalThis as Record<string, unknown>).URL = origUrl;
      }

      // 7. FileReader generation & throwing abort() & WeakSet self-abort
      const createdReaders: Array<{
        result: string | null;
        onload: (() => void) | null;
        onabort: (() => void) | null;
        onerror: (() => void) | null;
        abort: () => void;
        readAsText: () => void;
      }> = [];
      const OrigFR = globalThis.FileReader;
      class FakeFileReader {
        result: string | null = null;
        onload: (() => void) | null = null;
        onabort: (() => void) | null = null;
        onerror: (() => void) | null = null;
        abort() {
          throw new Error("abort boom");
        }
        readAsText() {}
        constructor() {
          createdReaders.push(this);
        }
      }
      (globalThis as Record<string, unknown>).FileReader = FakeFileReader;
      try {
        const fileInput = mustFind(container, "film-halation-weave-file-input");
        const fakeFile1 = { size: 100, name: "a.json" };
        await act(async () => {
          (getReactProps(fileInput).onChange as (ev: unknown) => void)({
            currentTarget: { files: [fakeFile1], value: "C:\\fakepath\\a.json" },
          });
        });
        expect(createdReaders).toHaveLength(1);
        // Trigger second import with 0-byte file -> safely catches abort() on reader 1
        await act(async () => {
          (getReactProps(fileInput).onChange as (ev: unknown) => void)({
            currentTarget: { files: [{ size: 0, name: "empty.json" }], value: "empty.json" },
          });
        });
        // Stale reader 1 firing onload must be ignored
        createdReaders[0].result = exportFilmHalationPackJson(
          createDefaultFilmHalationConfig(),
          "blob-test",
        );
        await act(async () => {
          createdReaders[0].onload?.();
        });
        expect(container.findByTestId("film-halation-weave-confirm-modal")).toBeNull();
      } finally {
        (globalThis as Record<string, unknown>).FileReader = OrigFR;
      }

      // 8. Double-click confirm lock (WeakSet)
      await act(async () => {
        filmHalationWeaveActions.applyPreset("blob-test", "heavy_super8_warn");
      });
      const setBeforeConfirm = mem.setCount;
      const resetBtn = mustFind(container, "film-halation-weave-reset-btn");
      await act(async () => {
        (getReactProps(resetBtn).onClick as (ev: unknown) => void)({
          currentTarget: resetBtn,
          preventDefault() {},
          stopPropagation() {},
        });
      });
      const okBtn = mustFind(container, "film-halation-weave-confirm-ok");
      await act(async () => {
        const handler = getReactProps(okBtn).onClick as (ev: unknown) => void;
        const clickEv = {
          currentTarget: okBtn,
          preventDefault() {},
          stopPropagation() {},
        };
        handler(clickEv);
        handler(clickEv);
      });
      expect(mem.setCount).toBe(setBeforeConfirm + 1);
    } finally {
      await act(async () => {
        root?.unmount();
      });
      dom.restore();
    }
  });

  it("S6: 厳格 JSON スキャナ（BOM・1MiB・深さ16/17・ノード10000/10001・短縮エスケープ・汚染キー6種・1e309）", () => {
    const limits = { maxBytes: FILM_MAX_PACK_BYTES, maxNodes: 10_000, maxDepth: 16 };

    // Single leading BOM accepted; BOM-only, double BOM, inner raw/escaped rejected
    expect(scanStrictJson('\uFEFF{"a":1}', limits).ok).toBe(true);
    expect(scanStrictJson("\uFEFF", limits).ok).toBe(false);
    expect(scanStrictJson('\uFEFF\uFEFF{"a":1}', limits).ok).toBe(false);
    expect(scanStrictJson('{"a":"\uFEFF"}', limits).ok).toBe(false);
    expect(scanStrictJson('{"a":"\\uFEFF"}', limits).ok).toBe(false);

    // UTF-8 1 MiB checked BEFORE BOM strip
    const exact1MiB = `\uFEFF"${"a".repeat(FILM_MAX_PACK_BYTES - 5)}"`; // 3 + 2 + (max-5) = max
    expect(utf8ByteLength(exact1MiB)).toBe(FILM_MAX_PACK_BYTES);
    expect(scanStrictJson(exact1MiB, limits).ok).toBe(true);
    const over1MiB = `\uFEFF"${"a".repeat(FILM_MAX_PACK_BYTES - 4)}"`;
    expect(utf8ByteLength(over1MiB)).toBe(FILM_MAX_PACK_BYTES + 1);
    expect(scanStrictJson(over1MiB, limits).ok).toBe(false);

    // Depth 16 with leaf accepted; 17 rejected; unclosed > 16 rejected immediately
    const d16 = `${"[".repeat(16)}1${"]".repeat(16)}`;
    expect(scanStrictJson(d16, limits).ok).toBe(true);
    const d17 = `${"[".repeat(17)}1${"]".repeat(17)}`;
    expect(scanStrictJson(d17, limits).ok).toBe(false);
    expect(scanStrictJson("[".repeat(2000), limits).ok).toBe(false);

    // Node count 10,000 accepted; 10,001 rejected
    const n10000 = `[${Array(9999).fill("1").join(",")}]`;
    expect(scanStrictJson(n10000, limits).ok).toBe(true);
    const n10001 = `[${Array(10000).fill("1").join(",")}]`;
    expect(scanStrictJson(n10001, limits).ok).toBe(false);

    // Key short escapes (5 types) rejected; value \b/\f rejected; value \n/\r/\t allowed
    for (const esc of ["\\b", "\\f", "\\n", "\\r", "\\t"]) {
      expect(scanStrictJson(`{"a${esc}b":1}`, limits).ok).toBe(false);
    }
    expect(scanStrictJson('{"a":"x\\by"}', limits).ok).toBe(false);
    expect(scanStrictJson('{"a":"x\\fy"}', limits).ok).toBe(false);
    expect(scanStrictJson('{"a":"x\\ny\\rz\\t!"}', limits).ok).toBe(true);

    // Lone surrogates & duplicate decoded keys
    expect(scanStrictJson('{"a":"\\uD800"}', limits).ok).toBe(false);
    expect(scanStrictJson('{"a":1,"\\u0061":2}', limits).ok).toBe(false);

    // All 6 polluted keys + __quarantined (including \uXXXX)
    for (const pk of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "valueOf",
      "hasOwnProperty",
      "__quarantined",
    ]) {
      const escapedFirst = `\\u${pk.charCodeAt(0).toString(16).padStart(4, "0")}${pk.slice(1)}`;
      expect(scanStrictJson(`{"${pk}":1}`, limits).ok).toBe(false);
      expect(scanStrictJson(`{"${escapedFirst}":1}`, limits).ok).toBe(false);
    }

    // Trailing garbage & overflow number 1e309
    expect(scanStrictJson('{"a":1} trailing', limits).ok).toBe(false);
    expect(scanStrictJson('{"a":1e309}', limits).ok).toBe(false);

    // Out-of-range config validation
    const badCfg = { ...createDefaultFilmHalationConfig(), halationThreshold: 0.1 };
    expect(validateFilmHalationConfig(badCfg).ok).toBe(false);
  });

  it("S7: スコープ可逆分離・汚染キー文字列往復・隔離非破壊復元・4MiB上限・完全3点ロールバック", () => {
    // Reversible projectId / scopeKey extraction
    expect(extractProjectIdFromClipScope(JSON.stringify(["proj-X", "v1", "c2"]))).toBe("proj-X");
    expect(normalizeFilmHalationScopeKey(JSON.stringify(["proj/1", "v|1", "c=2"]))).toBe(
      "p=proj%2F1|t=v%7C1|c=c%3D2",
    );
    expect(normalizeFilmHalationScopeKey("plain-scope")).toBe("k=plain-scope");
    expect(normalizeFilmHalationScopeKey(null)).toBe("__default__");

    // Save & Undo/Redo up to 50 steps
    const sA = JSON.stringify(["projA", "v1", "clip1"]);
    const baseCfg = createDefaultFilmHalationConfig();
    for (let i = 1; i <= FILM_HALATION_MAX_HISTORY + 5; i += 1) {
      expect(
        filmHalationWeaveActions.commitConfig(sA, {
          ...baseCfg,
          presetId: null,
          halationRadiusPx: Math.min(40, i * 0.5),
        }).ok,
      ).toBe(true);
    }
    expect(getFilmHalationSnapshot(sA).undoCount).toBe(FILM_HALATION_MAX_HISTORY);

    // Polluted key names as scopeKey STRING values round-trip safely
    for (const pk of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "valueOf",
      "hasOwnProperty",
    ]) {
      expect(filmHalationWeaveActions.applyPreset(pk, "anamorphic_scifi_flare").ok).toBe(true);
    }
    filmHalationWeaveActions.resetForTesting(false);
    hydrateFromStorage();
    expect(getFilmHalationSnapshot("__proto__").config.presetId).toBe("anamorphic_scifi_flare");

    // Per-scope quarantine isolation & preservation across sibling save & reload round-trip
    mem.map.set(
      FILM_HALATION_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        scopes: [
          {
            scopeKey: "p=good|t=v1|c=1",
            config: FILM_HALATION_PRESETS[2].config,
            updatedAt: "2026-12-24T00:00:00.000Z",
          },
        ],
        quarantined: [{ scopeKey: "p=bad|t=v1|c=1", raw: { x: 1 }, reason: "破損" }],
      }),
    );
    filmHalationWeaveActions.resetForTesting(false);
    expect(getFilmHalationSnapshot("p=bad|t=v1|c=1").quarantined).toBe(true);
    expect(getFilmHalationSnapshot("p=good|t=v1|c=1").quarantined).toBe(false);
    expect(filmHalationWeaveActions.applyPreset("p=good|t=v1|c=1", "imax_clean_halation").ok).toBe(
      true,
    );
    // Reload preserves quarantine
    filmHalationWeaveActions.resetForTesting(false);
    expect(getFilmHalationSnapshot("p=bad|t=v1|c=1").quarantined).toBe(true);
    expect(getFilmHalationSnapshot("p=good|t=v1|c=1").config.presetId).toBe("imax_clean_halation");
    // Explicit clear persists across reload
    expect(filmHalationWeaveActions.clearScopeQuarantine("p=bad|t=v1|c=1").ok).toBe(true);
    filmHalationWeaveActions.resetForTesting(false);
    expect(getFilmHalationSnapshot("p=bad|t=v1|c=1").quarantined).toBe(false);

    // Top-level corruption detection (unknown envelope key, missing required key, duplicate)
    for (const rawCorrupt of [
      JSON.stringify({ version: 1, scopes: [], quarantined: [], extra: 1 }),
      JSON.stringify({ version: 1, scopes: [{ scopeKey: "a", updatedAt: "t" }], quarantined: [] }),
      JSON.stringify({
        version: 1,
        scopes: [
          { scopeKey: "dup", config: baseCfg, updatedAt: "t" },
          { scopeKey: "dup", config: baseCfg, updatedAt: "t" },
        ],
        quarantined: [],
      }),
    ]) {
      mem.map.set(FILM_HALATION_STORAGE_KEY, rawCorrupt);
      filmHalationWeaveActions.resetForTesting(false);
      expect(getFilmHalationSnapshot("any").storageCorrupted).toBe(true);
      expect(filmHalationWeaveActions.applyPreset("any", "vintage_16mm_doc").ok).toBe(false);
    }

    // Silent readback mismatch on clearTopLevelCorruption() restores lastError & corruptedRawCache
    const corruptPayload = "{broken-json";
    mem.map.set(FILM_HALATION_STORAGE_KEY, corruptPayload);
    filmHalationWeaveActions.resetForTesting(false);
    const snapCorruptBefore = getFilmHalationSnapshot("any");
    expect(snapCorruptBefore.storageCorrupted).toBe(true);
    const prevErr = snapCorruptBefore.lastError;
    expect(prevErr).toBeTruthy();

    mem.setSilentDropRemove(true);
    const clearFail = filmHalationWeaveActions.clearTopLevelCorruption();
    mem.setSilentDropRemove(false);
    expect(clearFail.ok).toBe(false);
    const snapCorruptAfter = getFilmHalationSnapshot("any");
    expect(snapCorruptAfter.storageCorrupted).toBe(true);
    expect(snapCorruptAfter.lastError).toBe(prevErr);
    expect(mem.map.get(FILM_HALATION_STORAGE_KEY)).toBe(corruptPayload);

    // Silent readback mismatch on normal save when key was absent removes key on rollback
    filmHalationWeaveActions.resetForTesting(true);
    mem.setSilentDropSet(true);
    const saveFail = filmHalationWeaveActions.applyPreset("new-scope", "vintage_16mm_doc");
    mem.setSilentDropSet(false);
    expect(saveFail.ok).toBe(false);
    expect(mem.map.has(FILM_HALATION_STORAGE_KEY)).toBe(false);
    expect(getFilmHalationSnapshot("new-scope").undoCount).toBe(0);

    // Combined 4 MiB storage limit rejected inside persistWithThreePointRollback
    filmHalationWeaveActions.resetForTesting(true);
    const nearLimitPayload = "z".repeat(FILM_MAX_STORAGE_BYTES - 160);
    mem.map.set(
      FILM_HALATION_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        scopes: [],
        quarantined: [{ scopeKey: "k=q-big", raw: nearLimitPayload, reason: "oversize-check" }],
      }),
    );
    filmHalationWeaveActions.resetForTesting(false);
    expect(getFilmHalationSnapshot("q-big").quarantined).toBe(true);
    const over4MiB = filmHalationWeaveActions.applyPreset("sibling-ok", "vintage_16mm_doc");
    expect(over4MiB.ok).toBe(false);
    expect(over4MiB.error).toContain("4 MiB");

    // Combined 100,000 node limit rejected inside persistWithThreePointRollback
    filmHalationWeaveActions.resetForTesting(true);
    const bigArr = Array(99_990).fill(1);
    mem.map.set(
      FILM_HALATION_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        scopes: [],
        quarantined: [{ scopeKey: "k=q-nodes", raw: bigArr, reason: "node-limit-check" }],
      }),
    );
    filmHalationWeaveActions.resetForTesting(false);
    expect(getFilmHalationSnapshot("q-nodes").quarantined).toBe(true);
    const overNodes = filmHalationWeaveActions.applyPreset("sibling-node", "vintage_16mm_doc");
    expect(overNodes.ok).toBe(false);
    expect(overNodes.error).toContain("ノード数");

    // SecurityError / unreadable storage keeps hydrated = false AND clears stale snapshotCache on recovery
    mem.map.set(
      FILM_HALATION_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        scopes: [
          {
            scopeKey: "k=recover-me",
            config: FILM_HALATION_PRESETS[2].config,
            updatedAt: "2026-12-24T00:00:00.000Z",
          },
        ],
        quarantined: [],
      }),
    );
    mem.setFailGet(true);
    filmHalationWeaveActions.resetForTesting(false);
    const unhydSnap = getFilmHalationSnapshot("recover-me");
    expect(unhydSnap.config.presetId).toBe("kodak_35mm_balanced");
    expect(filmHalationWeaveActions.applyPreset("recover-me", "imax_clean_halation").ok).toBe(
      false,
    );
    mem.setFailGet(false);
    const recoveredSnap = getFilmHalationSnapshot("recover-me");
    expect(recoveredSnap.config.presetId).toBe("vintage_16mm_doc");
  });
});
