import { readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { PseFlashQcStudioPanel } from "../features/topbar/PseFlashQcStudioPanel";
import {
  createDefaultPseConfig,
  createSampleConfig,
  escapePseCsvCell,
  evaluatePseFlashQc,
  evaluatePseFrames,
  exportPseCertificateMarkdown,
  exportPsePackJson,
  exportPseReportCsv,
  exportPseTimelineSvg,
  formatTimecode,
  getPseProfile,
  importPsePackJson,
  neutralizeMarkdownText,
  PSE_CSV_BOM,
  PSE_MAX_FRAMES,
  PSE_MAX_PACK_BYTES,
  PSE_MAX_STORAGE_BYTES,
  PSE_STORAGE_SCHEMA,
  PSE_STORAGE_VERSION,
  PSE_UNDO_LIMIT,
  type PseFlashQcConfig,
  type PseFrameEntry,
  scanStrictJsonText,
  stripLocalPathsPreservingUrls,
  utf8ByteLength,
  validatePseLabel,
  validatePseNumericField,
} from "../features/topbar/pseFlashQcEngine";
import {
  getPseProjectSnapshot,
  PSE_STORAGE_KEY,
  pseFlashQcActions,
} from "../features/topbar/pseFlashQcStore";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

// ============================================================
// Zero-dependency MiniDoc / MiniElement harness for React 19 createRoot + StrictMode
// ============================================================

function getReactProps(el: MiniElement): Record<string, unknown> {
  const rec = el as unknown as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    if (k.startsWith("__reactProps$")) {
      const v = rec[k];
      if (v && typeof v === "object") return v as Record<string, unknown>;
    }
  }
  return {};
}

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
  addEventListener(_t: string, _f: (e: unknown) => void) {}
  removeEventListener(_t: string, _f: (e: unknown) => void) {}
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
  type = "";
  name = "";
  href = "";
  download = "";
  files: unknown[] | null = null;
  onclickCount = 0;
  listeners = new Map<string, Array<(e: unknown) => void>>();
  constructor(tagName: string, ownerDocument: MiniDoc, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = ns.includes("svg") ? tagName : tagName.toUpperCase();
    this.namespaceURI = ns;
  }
  get localName(): string {
    return this.tagName.toLowerCase();
  }
  get options(): MiniElement[] {
    return this.findAll((el) => el.localName === "option");
  }
  selected = false;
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
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (e: unknown) => void) {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  dispatchEvent(evt: Record<string, unknown>): boolean {
    evt.target = evt.target ?? this;
    let stopped = false;
    evt.stopPropagation = () => {
      stopped = true;
    };
    const origPrevent = typeof evt.preventDefault === "function" ? evt.preventDefault : undefined;
    evt.preventDefault = () => {
      evt.defaultPrevented = true;
      origPrevent?.();
    };
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur instanceof MiniElement) {
        evt.currentTarget = cur;
        const fns = cur.listeners.get(String(evt.type));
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
        nativeEvent: { type: "click" },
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
        for (const ch of node.childNodes) walk(ch);
      }
    };
    walk(this);
    return out;
  }
  byTestId(id: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
  allByRole(role: string): MiniElement[] {
    return this.findAll((el) => el.getAttribute("role") === role);
  }
}

class MiniDoc extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement;
  defaultView: Record<string, unknown>;
  clickedElements: MiniElement[] = [];
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
    this.defaultView = {
      HTMLElement: MiniElement,
      HTMLIFrameElement: class {},
      HTMLFrameElement: class {},
      Element: MiniElement,
      Node: MiniNode,
      SVGElement: MiniElement,
      Event: class {},
      KeyboardEvent: class {},
      document: this,
    };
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
    const c = new MiniText(text, this);
    c.nodeType = 8;
    c.nodeName = "#comment";
    return c;
  }
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  let setItemCalls = 0;
  let removeItemCalls = 0;
  let throwOnSet: Error | null = null;
  let throwOnGet: Error | null = null;
  let corruptReadBack: string | null = null;
  let corruptAfterSet = false;
  let failRollbackSet = false;
  let setAttempts = 0;
  return {
    map,
    getSetItemCalls: () => setItemCalls,
    getRemoveItemCalls: () => removeItemCalls,
    resetCounters: () => {
      setItemCalls = 0;
      removeItemCalls = 0;
      setAttempts = 0;
    },
    setThrowOnSet: (e: Error | null) => {
      throwOnSet = e;
    },
    setThrowOnGet: (e: Error | null) => {
      throwOnGet = e;
    },
    setCorruptReadBack: (v: string | null) => {
      corruptReadBack = v;
      corruptAfterSet = false;
    },
    setFailRollbackSet: (b: boolean) => {
      failRollbackSet = b;
    },
    storage: {
      getItem: (k: string) => {
        if (throwOnGet) throw throwOnGet;
        if (corruptAfterSet && corruptReadBack !== null) {
          const v = corruptReadBack;
          corruptReadBack = null;
          corruptAfterSet = false;
          return v;
        }
        return map.has(k) ? (map.get(k) ?? null) : null;
      },
      setItem: (k: string, v: string) => {
        setItemCalls += 1;
        setAttempts += 1;
        if (failRollbackSet && setAttempts > 1) {
          throw new Error("rollback failed");
        }
        if (throwOnSet) {
          const err = throwOnSet;
          if (!failRollbackSet) throwOnSet = null;
          throw err;
        }
        map.set(k, String(v));
        if (corruptReadBack !== null) {
          corruptAfterSet = true;
        }
      },
      removeItem: (k: string) => {
        removeItemCalls += 1;
        map.delete(k);
      },
    } as unknown as Storage,
  };
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  result: unknown = null;
  onload: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onabort: ((ev?: unknown) => void) | null = null;
  aborted = false;
  readStarted = false;
  lastFile: { name: string; size: number } | null = null;
  constructor() {
    MockFileReader.instances.push(this);
  }
  readAsText(file: { name: string; size: number }) {
    this.readStarted = true;
    this.lastFile = file;
  }
  abort() {
    this.aborted = true;
    this.onabort?.({});
  }
}

interface DomTestEnv {
  doc: MiniDoc;
  container: MiniElement;
  root: Root;
  cleanup: () => void;
}

function setupDomEnv(): DomTestEnv {
  const doc = new MiniDoc();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = doc.defaultView;
  (globalThis as Record<string, unknown>).HTMLElement = MiniElement;
  (globalThis as Record<string, unknown>).Element = MiniElement;
  (globalThis as Record<string, unknown>).Node = MiniNode;
  (globalThis as Record<string, unknown>).SVGElement = MiniElement;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as Record<string, unknown>).FileReader = MockFileReader;
  const root = createRoot(container as unknown as HTMLElement);
  return {
    doc,
    container,
    root,
    cleanup: () => {
      act(() => {
        root.unmount();
      });
      delete (globalThis as Record<string, unknown>).document;
      delete (globalThis as Record<string, unknown>).window;
      delete (globalThis as Record<string, unknown>).HTMLElement;
      delete (globalThis as Record<string, unknown>).Element;
      delete (globalThis as Record<string, unknown>).Node;
      delete (globalThis as Record<string, unknown>).SVGElement;
      delete (globalThis as Record<string, unknown>).FileReader;
    },
  };
}

let mem: ReturnType<typeof createMemoryStorage>;
let env: DomTestEnv | null = null;
const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const origCreateObjectURL = URL.createObjectURL;
const origRevokeObjectURL = URL.revokeObjectURL;

beforeEach(() => {
  MockFileReader.instances = [];
  mem = createMemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: mem.storage,
  });
  pseFlashQcActions.resetMemoryCacheForTests();
});

afterEach(() => {
  if (env) {
    env.cleanup();
    env = null;
  }
  if (origLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", origLocalStorage);
  }
  URL.createObjectURL = origCreateObjectURL;
  URL.revokeObjectURL = origRevokeObjectURL;
  vi.restoreAllMocks();
});

// ============================================================
// 1. Domain: 3 standards, 6 sample scenes, flat-frame gap, mitigation
// ============================================================

describe("PSE flash QC engine (#1319)", () => {
  it("evaluates all 6 sample scenes with distinct real ITU-R BT.1702 outcomes", () => {
    const normal = evaluatePseFlashQc(createSampleConfig("normal_drama", "itu_bt1702", 24));
    expect(normal.before.overallStatus).toBe("pass");
    expect(normal.after.overallStatus).toBe("pass");

    const battle = evaluatePseFlashQc(createSampleConfig("anime_battle_flash", "itu_bt1702", 24));
    expect(battle.before.overallStatus).toBe("fail");
    expect(battle.before.violations.some((v) => v.type === "luminance_flash")).toBe(true);
    expect(battle.before.maxFlashRateHz).toBeGreaterThan(3);
    expect(battle.before.peakRedScore).toBe(0);

    const red = evaluatePseFlashQc(createSampleConfig("saturated_red_flash", "itu_bt1702", 24));
    expect(red.before.overallStatus).toBe("fail");
    expect(red.before.violations.some((v) => v.type === "red_flash")).toBe(true);
    expect(red.before.peakRedScore).toBeGreaterThanOrEqual(20);

    const strobe = evaluatePseFlashQc(createSampleConfig("concert_strobe", "itu_bt1702", 24));
    expect(strobe.before.overallStatus).toBe("fail");
    expect(strobe.before.violations.some((v) => v.type === "luminance_flash")).toBe(true);
    expect(strobe.before.violations.some((v) => v.type === "continuous_strobe")).toBe(true);

    const stripes = evaluatePseFlashQc(
      createSampleConfig("high_contrast_stripes", "itu_bt1702", 24),
    );
    expect(stripes.before.overallStatus).toBe("fail");
    expect(stripes.before.violations.some((v) => v.type === "spatial_stripe")).toBe(true);

    const mitigated = evaluatePseFlashQc(
      createSampleConfig("mitigated_safe_cut", "itu_bt1702", 24),
    );
    expect(mitigated.before.overallStatus).toBe("fail");
    expect(mitigated.after.overallStatus).toBe("pass");
    expect(mitigated.statusTransition).toBe("FAIL -> PASS");
    expect(mitigated.violationReduction).toBeGreaterThan(0);
    expect(mitigated.flashRateReductionHz).toBeGreaterThan(0);
  });

  it("differentiates itu_bt1702, nab_japan, and strict_kids and handles flat-frame gaps", () => {
    // Alternating bright/dark with flat frames inserted every other step must STILL preserve lastLumDir
    const flatGapFrames: PseFrameEntry[] = [];
    for (let i = 0; i < 24; i += 1) {
      const mod = i % 4;
      const lum = mod === 0 ? 0.1 : mod === 1 ? 0.1 : mod === 2 ? 0.9 : 0.9;
      flatGapFrames.push({
        frameIndex: i,
        luminance: lum,
        redNorm: lum,
        greenNorm: lum,
        blueNorm: lum,
        affectedAreaPct: 50,
        stripePairs: 0,
        stripeContrastPct: 0,
      });
    }
    const bt = evaluatePseFrames(flatGapFrames, getPseProfile("itu_bt1702"), 24);
    expect(bt.maxLumFlashRateHz).toBeGreaterThanOrEqual(4);
    expect(bt.overallStatus).toBe("fail");

    // Moderate red flashing triggers stricter NAB / strict_kids than ITU-R BT.1702
    const redFrames: PseFrameEntry[] = [];
    for (let i = 0; i < 24; i += 1) {
      const isRed = i === 2 || i === 6 || i === 10 || i === 14 || i === 18 || i === 22;
      redFrames.push({
        frameIndex: i,
        luminance: isRed ? 0.2 : 0.08,
        redNorm: isRed ? 0.82 : 0.08,
        greenNorm: isRed ? 0.1 : 0.08,
        blueNorm: isRed ? 0.1 : 0.08,
        affectedAreaPct: 22, // < 25% (bt1702), >= 20% (nab), >= 15% (strict_kids)
        stripePairs: 0,
        stripeContrastPct: 0,
      });
    }
    expect(evaluatePseFrames(redFrames, getPseProfile("itu_bt1702"), 24).overallStatus).toBe(
      "pass",
    );
    expect(evaluatePseFrames(redFrames, getPseProfile("nab_japan"), 24).overallStatus).toBe("fail");
    expect(evaluatePseFrames(redFrames, getPseProfile("strict_kids"), 24).overallStatus).toBe(
      "fail",
    );

    // RGB sum 0 zero-division safety
    const zeroRgb: PseFrameEntry[] = [
      {
        frameIndex: 0,
        luminance: 0,
        redNorm: 0,
        greenNorm: 0,
        blueNorm: 0,
        affectedAreaPct: 100,
        stripePairs: 0,
        stripeContrastPct: 0,
      },
      {
        frameIndex: 1,
        luminance: 0,
        redNorm: 0,
        greenNorm: 0,
        blueNorm: 0,
        affectedAreaPct: 100,
        stripePairs: 0,
        stripeContrastPct: 0,
      },
    ];
    expect(evaluatePseFrames(zeroRgb, getPseProfile("strict_kids"), 24).overallStatus).toBe("pass");

    // Window-boundary crossing same-direction transition (Audit Finding #3):
    // frame 0->1 is +1, flat frames 2..30, window (14..38] has 8 transitions starting with +1 -> 7 reversals -> 4 flashes/sec -> fail
    const winBoundaryLum: PseFrameEntry[] = [];
    for (let i = 0; i <= 38; i += 1) {
      let lum = 0.3;
      if (i === 0) lum = 0.1;
      else if (i <= 30) lum = 0.3;
      else if (i === 31) lum = 0.9;
      else if (i === 32) lum = 0.1;
      else if (i === 33) lum = 0.9;
      else if (i === 34) lum = 0.1;
      else if (i === 35) lum = 0.9;
      else if (i === 36) lum = 0.1;
      else if (i === 37) lum = 0.9;
      else if (i === 38) lum = 0.1;
      winBoundaryLum.push({
        frameIndex: i,
        luminance: lum,
        redNorm: lum,
        greenNorm: lum,
        blueNorm: lum,
        affectedAreaPct: 50,
        stripePairs: 0,
        stripeContrastPct: 0,
      });
    }
    const wbLumRes = evaluatePseFrames(winBoundaryLum, getPseProfile("itu_bt1702"), 24);
    expect(wbLumRes.maxLumFlashRateHz).toBe(4);
    expect(wbLumRes.overallStatus).toBe("fail");

    // Same window-boundary crossing test for saturated red flashes
    const winBoundaryRed: PseFrameEntry[] = [];
    for (let i = 0; i <= 38; i += 1) {
      const isDark = i === 0 || (i >= 32 && i % 2 === 0);
      const isHighRed = i >= 31 && i % 2 === 1;
      if (isHighRed) {
        winBoundaryRed.push({
          frameIndex: i,
          luminance: 0.25,
          redNorm: 0.95,
          greenNorm: 0.04,
          blueNorm: 0.04,
          affectedAreaPct: 50,
          stripePairs: 0,
          stripeContrastPct: 0,
        });
      } else if (isDark) {
        winBoundaryRed.push({
          frameIndex: i,
          luminance: 0.08,
          redNorm: 0.08,
          greenNorm: 0.08,
          blueNorm: 0.08,
          affectedAreaPct: 50,
          stripePairs: 0,
          stripeContrastPct: 0,
        });
      } else {
        // mild red baseline (frame 1..30) creates an initial +1 red transition at frame 0->1
        winBoundaryRed.push({
          frameIndex: i,
          luminance: 0.14,
          redNorm: 0.35,
          greenNorm: 0.04,
          blueNorm: 0.04,
          affectedAreaPct: 50,
          stripePairs: 0,
          stripeContrastPct: 0,
        });
      }
    }
    const wbRedRes = evaluatePseFrames(winBoundaryRed, getPseProfile("itu_bt1702"), 24);
    expect(wbRedRes.maxRedFlashRateHz).toBe(4);
    expect(wbRedRes.overallStatus).toBe("fail");
  });

  it("validates numeric bounds, -0 normalization, label control chars before trim, and strength=0 mitigation", () => {
    expect(validatePseNumericField("luminance", -0)).toEqual({ ok: true, value: 0 });
    expect(
      Object.is((validatePseNumericField("luminance", -0) as { value: number }).value, 0),
    ).toBe(true);
    expect(validatePseNumericField("luminance", Number.NaN).ok).toBe(false);
    expect(validatePseNumericField("luminance", Number.POSITIVE_INFINITY).ok).toBe(false);
    expect(validatePseNumericField("frameIndex", 600).ok).toBe(false);
    expect(validatePseNumericField("frameIndex", 1.5).ok).toBe(false);
    expect(validatePseNumericField("maxLuminanceDelta", 0.04).ok).toBe(false);
    expect(validatePseNumericField("maxLuminanceDelta", 0.31).ok).toBe(false);

    // Raw control char & lone surrogate rejected BEFORE trim()
    expect(validatePseLabel("\tカット1").ok).toBe(false);
    expect(validatePseLabel("カット1\n").ok).toBe(false);
    expect(validatePseLabel("\uFEFFカット").ok).toBe(false);
    expect(validatePseLabel("カット\uD800").ok).toBe(false);
    expect(validatePseLabel("カット 01 😀").ok).toBe(true);

    // mitigationStrengthPct === 0 and redDesaturatePct === 0 does not secretly clamp delta
    const battle = createSampleConfig("anime_battle_flash", "itu_bt1702", 24);
    const noop = evaluatePseFlashQc({
      ...battle,
      mitigation: {
        mitigationEnabled: true,
        mitigationStrengthPct: 0,
        maxLuminanceDelta: 0.05,
        redDesaturatePct: 0,
      },
    });
    expect(noop.mitigationActive).toBe(false);
    expect(noop.after.overallStatus).toBe("fail");
    expect(noop.after.maxFlashRateHz).toBe(noop.before.maxFlashRateHz);

    expect(formatTimecode(25, 24)).toBe("00:00:01:01");
  });
});

// ============================================================
// 2. Strict JSON Scanner & 4-format Exports Security
// ============================================================

describe("Strict JSON scanner & export sanitizers (#1319)", () => {
  it("enforces BOM-before-1MiB byte check, key escapes, surrogates, dup keys, pollution, 1e309, __quarantined split", () => {
    const opts = {
      maxBytes: PSE_MAX_PACK_BYTES,
      maxNodes: 10_000,
      maxDepth: 16,
      allowTopLevelQuarantine: false,
    };

    // Exact 1 MiB accepted, 1 MiB + 1 byte rejected (even with leading BOM)
    const padExact = "a".repeat(PSE_MAX_PACK_BYTES - 2);
    expect(scanStrictJsonText(`"${padExact}"`, opts).ok).toBe(true);
    expect(scanStrictJsonText(`\uFEFF"${padExact}"`, opts).ok).toBe(false);

    // Short escapes in object keys rejected
    expect(scanStrictJsonText('{"a\\nb":1}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"a\\tb":1}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"a\\rb":1}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"a\\bb":1}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"a\\fb":1}', opts).ok).toBe(false);

    // Control chars, 0x7F..0x9F, 0xFEFF, lone surrogates vs valid pair
    expect(scanStrictJsonText('{"a":"\u007f"}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"a":"\u0085"}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"a":"\uFEFF"}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"a":"\\uD800"}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"a":"\\uDC00"}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"a":"\\uD83D\\uDE00"}', opts).ok).toBe(true);

    // Duplicate decoded keys, all 6 forbidden keys, overflow 1e309
    expect(scanStrictJsonText('{"a":1,"\\u0061":2}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"\\u005f\\u005fproto__":{}}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"constructor":{}}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"prototype":{}}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"toString":1}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"hasOwnProperty":1}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"valueOf":1}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"n":1e309}', opts).ok).toBe(false);

    // __quarantined rejected in external pack (including escaped), allowed ONLY at top-level in internal restore
    expect(scanStrictJsonText('{"__quarantined":{}}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"\\u005f\\u005fquarantined":{}}', opts).ok).toBe(false);
    expect(
      scanStrictJsonText('{"__quarantined":{}}', { ...opts, allowTopLevelQuarantine: true }).ok,
    ).toBe(true);
    expect(
      scanStrictJsonText('{"nested":{"__quarantined":{}}}', {
        ...opts,
        allowTopLevelQuarantine: true,
      }).ok,
    ).toBe(false);

    // Normal string values mentioning __proto__ / __quarantined are NOT falsely rejected
    expect(scanStrictJsonText('{"note":"contains __proto__ and __quarantined"}', opts).ok).toBe(
      true,
    );

    // Depth 16 accepted, depth 17 rejected
    expect(scanStrictJsonText("[".repeat(16) + "]".repeat(16), opts).ok).toBe(true);
    expect(scanStrictJsonText("[".repeat(17) + "]".repeat(17), opts).ok).toBe(false);

    // Domain atomic reject on duplicate frameIndex / invalid fps
    const base = createDefaultPseConfig();
    const dupRes = exportPsePackJson(base);
    expect(dupRes.ok).toBe(true);
    if (dupRes.ok) {
      const obj = JSON.parse(dupRes.value) as { config: { frames: PseFrameEntry[]; fps: number } };
      obj.config.frames[1] = { ...obj.config.frames[0] };
      expect(importPsePackJson(JSON.stringify(obj)).ok).toBe(false);
      obj.config.frames[1] = { ...obj.config.frames[0], frameIndex: 1 };
      obj.config.fps = 29;
      expect(importPsePackJson(JSON.stringify(obj)).ok).toBe(false);
    }
  });

  it("defends CSV, Markdown, SVG, and JSON exports against injection and path leaks", () => {
    // CSV single BOM, negative number preserved, invisible leading formula blocked, local paths stripped
    expect(escapePseCsvCell(-8)).toBe("-8");
    expect(escapePseCsvCell("\u00a0=CMD()")).toBe('"\'\u00a0=CMD()"');
    expect(escapePseCsvCell("\u3000+1+1")).toBe('"\'\u3000+1+1"');
    expect(escapePseCsvCell("\u200b@SUM(A1)")).toBe('"\'\u200b@SUM(A1)"');
    expect(escapePseCsvCell("\t=1+1")).toBe('"\'\t=1+1"');
    expect(escapePseCsvCell("\r=1+1")).toBe('"\'\r=1+1"');
    expect(escapePseCsvCell("ok\uFEFFval")).toBe('"okval"');

    // Local path stripping preserves https:// and trailing v1.0 / 1/2
    expect(stripLocalPathsPreservingUrls("https://example.com/a /Users/alice/x.mp4 v1.0 1/2")).toBe(
      "https://example.com/a [パス除去] v1.0 1/2",
    );
    expect(stripLocalPathsPreservingUrls("file://localhost/Users/alice/proj C:\\work\\a.mov")).toBe(
      "[パス除去] [パス除去]",
    );

    // Markdown HTML-entity dangerous scheme blocking & single-pass escaping & non-finite "—"
    expect(neutralizeMarkdownText("&#106;ava&tab;script&colon;alert(1)")).toBe(
      "\\[危険スキーム遮断\\]",
    );
    expect(neutralizeMarkdownText("&#x6a;avascript&#58;x()")).toBe("\\[危険スキーム遮断\\]");
    expect(neutralizeMarkdownText("&#0000106;ava&newline;&nbsp;script:alert(1)")).toBe(
      "\\[危険スキーム遮断\\]",
    );
    expect(neutralizeMarkdownText(Number.NaN)).toBe("—");
    expect(neutralizeMarkdownText("a*b_c`d|e<f>g[h](i)\\j")).toBe(
      "a\\*b\\_c\\`d\\|e\\<f\\>g\\[h\\]\\(i\\)\\\\j",
    );

    const cfg: PseFlashQcConfig = {
      ...createSampleConfig("anime_battle_flash", "itu_bt1702", 24),
      label: "Cut /Users/alice/a.mov v1.0",
    };
    const ev = evaluatePseFlashQc(cfg);
    const csv = exportPseReportCsv(cfg, ev);
    expect(csv.startsWith(PSE_CSV_BOM)).toBe(true);
    expect(csv.slice(1)).not.toContain(PSE_CSV_BOM);
    expect(csv).not.toContain("/Users/alice");

    const md = exportPseCertificateMarkdown(cfg, ev);
    expect(md).not.toContain("/Users/alice");
    expect(md).toContain("v1.0");

    const svg = exportPseTimelineSvg(cfg, ev, 600, 200);
    expect(svg).not.toContain("var(--");
    expect(svg).not.toContain("http://evil");
    expect(svg).toContain('viewBox="0 0 600 200"');
    expect(svg).not.toContain("/Users/alice");
    expect(svg).not.toContain("NaN");

    const jsonRes = exportPsePackJson(cfg);
    expect(jsonRes.ok).toBe(true);
    if (jsonRes.ok) {
      expect(jsonRes.value).not.toContain("/Users/alice");
      expect(jsonRes.value).not.toContain("__quarantined");
      expect(importPsePackJson(jsonRes.value).ok).toBe(true);
    }
  });
});

// ============================================================
// 3. Store: scope isolation, 6 pollution keys, 50 Undo/Redo, 3-point rollback, quarantine
// ============================================================

describe("PSE flash QC store (#1319)", () => {
  it("isolates scopes including all 6 prototype-pollution keys and handles 50-step Undo/Redo", () => {
    const keys = ["toString", "__proto__", "constructor", "prototype", "hasOwnProperty", "valueOf"];
    for (const k of keys) {
      const r = pseFlashQcActions.updateConfig(k, (p) => ({ ...p, label: `label-${k}` }));
      expect(r.ok).toBe(true);
    }
    for (const k of keys) {
      expect(getPseProjectSnapshot(k).config.label).toBe(`label-${k}`);
    }
    // Re-hydrate from persisted storage: ALL 6 pollution keys must survive without self-corruption (Audit Finding #2)
    pseFlashQcActions.resetMemoryCacheForTests();
    for (const k of keys) {
      const snap = getPseProjectSnapshot(k);
      expect(snap.storageCorrupted).toBe(false);
      expect(snap.config.label).toBe(`label-${k}`);
    }
    // Check 50-step Undo/Redo limit
    const scope = "history-proj";
    for (let i = 1; i <= PSE_UNDO_LIMIT + 5; i += 1) {
      expect(pseFlashQcActions.updateConfig(scope, (p) => ({ ...p, label: `step-${i}` })).ok).toBe(
        true,
      );
    }
    expect(getPseProjectSnapshot(scope).undoCount).toBe(PSE_UNDO_LIMIT);
    expect(pseFlashQcActions.undo(scope).ok).toBe(true);
    expect(getPseProjectSnapshot(scope).config.label).toBe(`step-${PSE_UNDO_LIMIT + 4}`);
    expect(getPseProjectSnapshot(scope).redoCount).toBe(1);
    expect(pseFlashQcActions.redo(scope).ok).toBe(true);
    expect(getPseProjectSnapshot(scope).config.label).toBe(`step-${PSE_UNDO_LIMIT + 5}`);
  });

  it("performs 3-point rollback on setItem throw, read-back mismatch, and preserves raw when prevRead fails", () => {
    const scope = "proj-rb";
    expect(pseFlashQcActions.updateConfig(scope, (p) => ({ ...p, label: "stable" })).ok).toBe(true);
    const prevRaw = mem.map.get(PSE_STORAGE_KEY) ?? null;
    expect(prevRaw).not.toBeNull();

    // Write failure rolls back memory + history + storage
    mem.setThrowOnSet(new Error("QuotaExceededError"));
    const failRes = pseFlashQcActions.updateConfig(scope, (p) => ({ ...p, label: "broken" }));
    expect(failRes.ok).toBe(false);
    expect(getPseProjectSnapshot(scope).config.label).toBe("stable");
    expect(mem.map.get(PSE_STORAGE_KEY)).toBe(prevRaw);

    // Read-back mismatch rolls back
    mem.setCorruptReadBack('{"corrupted":true}');
    const mmRes = pseFlashQcActions.updateConfig(scope, (p) => ({ ...p, label: "mismatch" }));
    expect(mmRes.ok).toBe(false);
    expect(getPseProjectSnapshot(scope).config.label).toBe("stable");
    expect(mem.map.get(PSE_STORAGE_KEY)).toBe(prevRaw);

    // Storage-level quarantine isolates broken scope and preserves healthy sibling + marker
    pseFlashQcActions.resetMemoryCacheForTests();
    const healthy = createDefaultPseConfig();
    mem.map.set(
      PSE_STORAGE_KEY,
      JSON.stringify({
        schema: PSE_STORAGE_SCHEMA,
        version: PSE_STORAGE_VERSION,
        scopes: {
          good: { config: { ...healthy, label: "OK" }, updatedAt: "2026-12-24T00:00:00.000Z" },
          bad: { config: { invalid: true } },
        },
      }),
    );
    expect(getPseProjectSnapshot("good").config.label).toBe("OK");
    expect(getPseProjectSnapshot("bad").quarantined).toBe(true);
    // Normal write blocked on quarantined scope
    expect(pseFlashQcActions.updateConfig("bad", (p) => ({ ...p, label: "nope" })).ok).toBe(false);
    // Saving healthy sibling preserves bad's quarantine marker AND survives full re-hydrate (Audit Finding #1)
    expect(pseFlashQcActions.updateConfig("good", (p) => ({ ...p, label: "OK-2" })).ok).toBe(true);
    pseFlashQcActions.resetMemoryCacheForTests();
    const reGood = getPseProjectSnapshot("good");
    const reBad = getPseProjectSnapshot("bad");
    expect(reGood.storageCorrupted).toBe(false);
    expect(reGood.config.label).toBe("OK-2");
    expect(reBad.quarantined).toBe(true);

    // prevReadOk === false preserves raw storage with 0 setItem/removeItem calls (Audit Finding #4)
    pseFlashQcActions.resetMemoryCacheForTests();
    const protectedRaw = "{corrupt-keep}";
    mem.map.set(PSE_STORAGE_KEY, protectedRaw);
    mem.resetCounters();
    mem.setThrowOnGet(new Error("read denied"));
    expect(getPseProjectSnapshot("r").storageCorrupted).toBe(true);
    expect(pseFlashQcActions.updateConfig("r", (p) => ({ ...p, label: "x" })).ok).toBe(false);
    expect(mem.getSetItemCalls()).toBe(0);
    expect(mem.getRemoveItemCalls()).toBe(0);
    mem.setThrowOnGet(null);
    expect(mem.map.get(PSE_STORAGE_KEY)).toBe(protectedRaw);

    // Top-level corruption clear failure rolls back all 3 points AND reports dual-failure
    pseFlashQcActions.resetMemoryCacheForTests();
    const corruptRaw = "{not-json";
    mem.map.set(PSE_STORAGE_KEY, corruptRaw);
    expect(getPseProjectSnapshot("any").storageCorrupted).toBe(true);
    mem.setThrowOnSet(new Error("disk full"));
    const clearFail = pseFlashQcActions.clearQuarantine("any");
    expect(clearFail.ok).toBe(false);
    expect(getPseProjectSnapshot("any").storageCorrupted).toBe(true);
    expect(mem.map.get(PSE_STORAGE_KEY)).toBe(corruptRaw);

    pseFlashQcActions.resetMemoryCacheForTests();
    mem.map.set(PSE_STORAGE_KEY, corruptRaw);
    expect(getPseProjectSnapshot("any").storageCorrupted).toBe(true);
    mem.setFailRollbackSet(true);
    mem.setThrowOnSet(new Error("disk full"));
    const dualFail = pseFlashQcActions.clearQuarantine("any");
    expect(dualFail.ok).toBe(false);
    if (!dualFail.ok) {
      expect(dualFail.error).toContain("不一致");
    }
    mem.setFailRollbackSet(false);
    mem.setThrowOnSet(null);
  });

  it("enforces separate 4 MiB storage limit vs 1 MiB pack limit", () => {
    const bigRaw = `"${"x".repeat(PSE_MAX_STORAGE_BYTES + 1)}"`;
    expect(
      scanStrictJsonText(bigRaw, {
        maxBytes: PSE_MAX_STORAGE_BYTES,
        maxNodes: 100_000,
        maxDepth: 16,
        allowTopLevelQuarantine: true,
      }).ok,
    ).toBe(false);
    expect(utf8ByteLength("あ")).toBe(3);
  });
});

// ============================================================
// 4. Real React 19 createRoot + StrictMode DOM Verification
// ============================================================

describe("PseFlashQcStudioPanel real React 19 DOM contracts (#1319)", () => {
  it("renders collapsed with 0 setItem/removeItem, shows alert & clear modal while collapsed, and maintains single alert / exclusive status", () => {
    const corruptRaw = "{bad-json";
    mem.map.set(PSE_STORAGE_KEY, corruptRaw);
    mem.resetCounters();

    env = setupDomEnv();
    act(() => {
      env?.root.render(
        createElement(
          StrictMode,
          null,
          createElement(PseFlashQcStudioPanel, { projectId: "p1", defaultOpen: false }),
        ),
      );
    });

    // Zero writes on initial collapsed render
    expect(mem.getSetItemCalls()).toBe(0);
    expect(mem.getRemoveItemCalls()).toBe(0);

    const panel = env.container.byTestId("pse-flash-qc-panel");
    expect(panel).not.toBeNull();
    // Alert banner visible even while collapsed (NOT hidden inside <details>)
    const alerts = panel?.allByRole("alert") ?? [];
    expect(alerts.length).toBe(1);
    const clearBtn = panel?.byTestId("pse-clear-quarantine-btn");
    expect(clearBtn).not.toBeNull();

    // Open clear confirm modal while STILL collapsed -> verify Escape handler registered
    act(() => {
      clearBtn?.click();
    });
    expect(panel?.byTestId("pse-confirm-modal")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // LIFO Escape: pushing a second handler pops only the top one first
    let topCalled = 0;
    const unregisterTop = registerModalEscapeHandler(() => {
      topCalled += 1;
      unregisterTop();
    });
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(topCalled).toBe(1);
    expect(panel?.byTestId("pse-confirm-modal")).not.toBeNull();
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(panel?.byTestId("pse-confirm-modal")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Re-open clear modal & test double-click WeakSet single execution (distinct nativeEvents)
    act(() => {
      panel?.byTestId("pse-clear-quarantine-btn")?.click();
    });
    const okBtn = panel?.byTestId("pse-confirm-ok-btn");
    expect(okBtn).not.toBeNull();
    mem.resetCounters();
    act(() => {
      const onClick = okBtn ? (getReactProps(okBtn).onClick as (e: unknown) => void) : null;
      onClick?.({ nativeEvent: { id: 1 } });
      onClick?.({ nativeEvent: { id: 2 } });
    });
    expect(mem.getSetItemCalls()).toBe(1);
    expect(panel?.allByRole("alert").length).toBe(0);
    // Exclusive role="status" on success info
    expect(panel?.allByRole("status").length).toBe(1);
  });

  it("handles FileReader abort ordering, blob URL 3-point validation, keyboard guards, and theme hygiene", () => {
    env = setupDomEnv();
    act(() => {
      env?.root.render(
        createElement(
          StrictMode,
          null,
          createElement(PseFlashQcStudioPanel, { projectId: "p-io", defaultOpen: true }),
        ),
      );
    });
    const panel = env.container.byTestId("pse-flash-qc-panel");
    expect(panel).not.toBeNull();

    // Start valid FileReader read
    const fileInput = panel?.byTestId("pse-import-file-input");
    expect(fileInput).not.toBeNull();
    const fireFile = (file: { name: string; size: number }) => {
      act(() => {
        const onChange = fileInput
          ? (getReactProps(fileInput).onChange as (e: unknown) => void)
          : null;
        onChange?.({ target: { files: [file], value: "x" } });
      });
    };

    fireFile({ name: "a.json", size: 120 });
    const r1 = MockFileReader.instances[0];
    expect(r1.readStarted).toBe(true);

    // Selecting a 0-byte file MUST abort r1 BEFORE rejecting 0B
    fireFile({ name: "empty.json", size: 0 });
    expect(r1.aborted).toBe(true);
    expect(panel?.allByRole("alert").length).toBe(1);

    // Stale onload on r1 must be ignored
    act(() => {
      r1.result = '{"stale":true}';
      r1.onload?.();
    });
    expect(panel?.byTestId("pse-confirm-modal")).toBeNull();

    // External onabort shows error
    fireFile({ name: "b.json", size: 200 });
    const r2 = MockFileReader.instances[1];
    act(() => {
      r2.onabort?.();
    });
    expect(panel?.allByRole("alert")[0]?.textContent).toContain("中断");

    // blob: URL 3-point validation rejects non-blob URL and suppresses success notice
    const revokeSpy = vi.fn();
    URL.createObjectURL = vi.fn(() => "javascript:alert(1)");
    URL.revokeObjectURL = revokeSpy;
    act(() => {
      panel?.byTestId("pse-export-csv-btn")?.click();
    });
    expect(panel?.allByRole("alert").length).toBe(1);
    expect(panel?.allByRole("status").length).toBe(0);
    expect(revokeSpy).toHaveBeenCalledWith("javascript:alert(1)");

    // Button keyboard guard: preventDefault on Enter+IME / repeat / ctrlKey, NOT on Ctrl+S
    const toggleBtn = panel?.byTestId("pse-flash-qc-toggle");
    const onKeyDown = toggleBtn
      ? (getReactProps(toggleBtn).onKeyDown as (e: Record<string, unknown>) => void)
      : null;
    const imeEvt = {
      key: "Enter",
      isComposing: true,
      keyCode: 229,
      repeat: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      currentTarget: { disabled: false },
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
    };
    onKeyDown?.(imeEvt);
    expect(imeEvt.prevented).toBe(true);

    const ctrlSEvt = {
      key: "s",
      isComposing: false,
      keyCode: 83,
      repeat: false,
      altKey: false,
      ctrlKey: true,
      metaKey: false,
      currentTarget: { disabled: false },
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
    };
    onKeyDown?.(ctrlSEvt);
    expect(ctrlSEvt.prevented).toBe(false);

    // Theme & code hygiene check on PseFlashQcStudioPanel.tsx
    const tsx = readFileSync(
      path.join(REPO_ROOT, "src/features/topbar/PseFlashQcStudioPanel.tsx"),
      "utf-8",
    );
    const themeCss = readFileSync(path.join(REPO_ROOT, "src/styles/theme.css"), "utf-8");
    expect(tsx).toContain("useId()");
    expect(tsx).toContain("break-words");
    expect(tsx).not.toContain('window.addEventListener("keydown")');
    expect(tsx).not.toContain("<details");
    expect(tsx).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(tsx).not.toContain("rgba(");
    expect(tsx).not.toMatch(/text-\[(?:[0-9]|1[0-9]\.[0-9]+)px\]/);
    expect(tsx).not.toMatch(/\btruncate\b/);
    expect(tsx).not.toContain("maxLength=");
    expect(tsx).not.toMatch(/\b(?:bg|border|text)-(?:white|black)\b/);
    expect(tsx).not.toMatch(/\bopacity-(?:30|40|45|50|60|70|80|95)\b/);

    const usedVars = [...tsx.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]);
    expect(usedVars.length).toBeGreaterThan(5);
    for (const v of new Set(usedVars)) {
      expect(themeCss, `Undefined CSS variable ${v}`).toContain(`${v}:`);
    }

    // Confirm invalid frame-add input sets aria-invalid and clears on preset sync (Audit Finding #4)
    const addLumInput = panel?.byTestId("pse-add-frame-lum");
    expect(addLumInput).not.toBeNull();
    act(() => {
      const onChange = addLumInput
        ? (getReactProps(addLumInput).onChange as (e: unknown) => void)
        : null;
      onChange?.({ target: { value: "2.5" } });
    });
    act(() => {
      panel?.byTestId("pse-add-frame-btn")?.click();
    });
    expect(panel?.byTestId("pse-add-frame-lum")?.getAttribute("aria-invalid")).toBe("true");
    // Preset switch sync (to a different preset) clears stale aria-invalid
    act(() => {
      panel?.byTestId("pse-preset-anime_battle_flash")?.click();
    });
    expect(panel?.byTestId("pse-add-frame-lum")?.getAttribute("aria-invalid")).toBeNull();

    // Mitigation numeric error clears on preset sync
    const strInput = panel?.byTestId("pse-mitigation-strength");
    act(() => {
      const onChange = strInput ? (getReactProps(strInput).onChange as (e: unknown) => void) : null;
      onChange?.({ target: { value: "150" } });
    });
    act(() => {
      const onBlur = strInput ? (getReactProps(strInput).onBlur as () => void) : null;
      onBlur?.();
    });
    expect(panel?.byTestId("pse-mitigation-strength")?.getAttribute("aria-invalid")).toBe("true");
    act(() => {
      panel?.byTestId("pse-preset-normal_drama")?.click();
    });
    expect(panel?.byTestId("pse-mitigation-strength")?.getAttribute("aria-invalid")).toBeNull();

    // Parent disabled={true} propagates to toggle and clear-quarantine button
    pseFlashQcActions.resetMemoryCacheForTests();
    mem.map.set(PSE_STORAGE_KEY, "{broken");
    act(() => {
      env?.root.render(
        createElement(
          StrictMode,
          null,
          createElement(PseFlashQcStudioPanel, {
            projectId: "p-io-disabled",
            defaultOpen: false,
            disabled: true,
          }),
        ),
      );
    });
    expect(env.container.byTestId("pse-flash-qc-toggle")?.disabled).toBe(true);
    expect(env.container.byTestId("pse-clear-quarantine-btn")?.disabled).toBe(true);

    // Confirm no lingering Escape handler on unmount and frame count limit constant matches spec
    expect(PSE_MAX_FRAMES).toBe(600);
    env.cleanup();
    env = null;
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });
});
