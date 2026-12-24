import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
  isSafeBlobUrl,
  MotionCurveSpringStudioPanel,
} from "../features/timeline/MotionCurveSpringStudioPanel";
import {
  createDefaultMotionParams,
  evaluateCubicBezier,
  evaluateElasticBounce,
  evaluateMotionCurve,
  evaluateSpringPhysics,
  exportMotionCsv,
  exportMotionJson,
  exportMotionMarkdown,
  exportMotionSvg,
  getMotionPreset,
  getPackJsonScanLimits,
  getSpringCharacteristics,
  getStorageJsonScanLimits,
  MOTION_LIMITS,
  MOTION_PRESETS,
  MOTION_SVG_DARK_PALETTE,
  MOTION_SVG_LIGHT_PALETTE,
  POLLUTED_KEYS,
  parseMotionPackJson,
  sanitizeCsvCell,
  sanitizeMarkdownCell,
  scanStrictJson,
  solveCubicBezierU,
  validateMotionLabel,
  validateMotionParams,
} from "../features/timeline/motionCurveSpringEngine";
import {
  getMotionScopeSnapshot,
  hydrateMotionStoreFromStorage,
  MAX_MOTION_HISTORY,
  MOTION_QUARANTINE_KEY,
  MOTION_STORAGE_KEY,
  MOTION_STORAGE_VERSION,
  makeMotionScopeKey,
  motionCurveSpringStoreActions,
} from "../features/timeline/motionCurveSpringStore";
import { SpeedRampPanel } from "../features/timeline/SpeedRampPanel";
import { createDefaultSpeedRampConfig } from "../features/timeline/speedRampCurve";

// ---------------------------------------------------------------------------
// Zero-dependency MiniDoc / MiniElement DOM harness for React 19 createRoot
// ---------------------------------------------------------------------------

type AnyListener = (ev: Record<string, unknown>) => void;

class MiniNode {
  nodeType: number;
  nodeName: string;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDoc | null;
  protected listeners = new Map<string, Array<{ fn: AnyListener; capture: boolean }>>();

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
  get isConnected(): boolean {
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur.nodeType === 9) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(val: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (val) this.appendChild(new MiniText(String(val), this.ownerDocument));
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
  addEventListener(type: string, fn: AnyListener, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: AnyListener, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((x) => x.fn === fn && x.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev: Record<string, unknown>): boolean {
    const event = Object.assign(ev, {
      bubbles: ev.bubbles ?? true,
      cancelable: ev.cancelable ?? true,
      defaultPrevented: Boolean(ev.defaultPrevented),
      target: (ev.target ?? this) as MiniNode,
      currentTarget: this as MiniNode,
      preventDefault() {
        event.defaultPrevented = true;
      },
      stopPropagation() {
        event._stopped = true;
      },
      stopImmediatePropagation() {
        event._stopped = true;
      },
      _stopped: false,
    });
    const path: MiniNode[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    const type = String(event.type);
    // Capture phase (root -> target)
    for (let i = path.length - 1; i >= 0; i--) {
      if (event._stopped) break;
      const node = path[i];
      const list = node.listeners.get(type);
      if (!list) continue;
      event.currentTarget = node;
      for (const item of [...list]) {
        if (item.capture) item.fn(event);
      }
    }
    // Bubble phase (target -> root)
    for (let i = 0; i < path.length; i++) {
      if (event._stopped) break;
      if (i > 0 && !event.bubbles) break;
      const node = path[i];
      const list = node.listeners.get(type);
      if (!list) continue;
      event.currentTarget = node;
      for (const item of [...list]) {
        if (!item.capture) item.fn(event);
      }
    }
    return !event.defaultPrevented;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(data: string, doc: MiniDoc | null) {
    super(3, "#text", doc);
    this.data = data;
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(val: string) {
    this.data = String(val);
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(val: string) {
    this.data = String(val);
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
  files: File[] | null = null;
  download = "";
  href = "";
  type = "";
  onClickHook: (() => void) | null = null;

  constructor(tag: string, doc: MiniDoc | null, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }
  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? (this.attributes.get(name) ?? null) : null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  setAttribute(name: string, val: string): void {
    const str = String(val);
    this.attributes.set(name, str);
    if (name === "value") this.value = str;
    if (name === "disabled") this.disabled = true;
    if (name === "type") this.type = str;
    if (name === "href") this.href = str;
    if (name === "download") this.download = str;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
  }
  setAttributeNS(_ns: string | null, name: string, val: string): void {
    this.setAttribute(name, val);
  }
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(val: string) {
    this.attributes.set("class", String(val));
  }
  get options(): MiniElement[] {
    return this.querySelectorAll("option");
  }
  get selected(): boolean {
    return this.hasAttribute("selected");
  }
  set selected(val: boolean) {
    if (val) this.setAttribute("selected", "");
    else this.removeAttribute("selected");
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }
  click(): void {
    if (this.onClickHook) this.onClickHook();
    this.dispatchEvent({ type: "click", bubbles: true, cancelable: true, target: this });
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const visit = (n: MiniNode): void => {
      if (n instanceof MiniElement && matchesSimple(n, selector)) out.push(n);
      for (const c of n.childNodes) visit(c);
    };
    for (const c of this.childNodes) visit(c);
    return out;
  }
  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchesSimple(el: MiniElement, sel: string): boolean {
  const attr = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(sel.trim());
  if (attr) {
    if (!el.hasAttribute(attr[1])) return false;
    return attr[2] === undefined ? true : el.getAttribute(attr[1]) === attr[2];
  }
  return el.tagName.toLowerCase() === sel.trim().toLowerCase();
}

class MiniDoc extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown = null;

  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.body);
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
  querySelectorAll(sel: string): MiniElement[] {
    return this.documentElement.querySelectorAll(sel);
  }
  querySelector(sel: string): MiniElement | null {
    return this.documentElement.querySelector(sel);
  }
}

interface MockStorageController {
  readonly storage: Storage;
  readonly map: Map<string, string>;
  setItemCalls: number;
  removeItemCalls: number;
  throwOnSetKey: string | null;
  silentMismatchKey: string | null;
  throwOnGet: boolean;
  seed(key: string, val: string): void;
}

function createMockStorage(): MockStorageController {
  const map = new Map<string, string>();
  const ctrl: MockStorageController = {
    map,
    setItemCalls: 0,
    removeItemCalls: 0,
    throwOnSetKey: null,
    silentMismatchKey: null,
    throwOnGet: false,
    seed(k: string, v: string) {
      map.set(k, v);
    },
    storage: {
      get length() {
        return map.size;
      },
      clear() {
        map.clear();
      },
      key(i: number) {
        return Array.from(map.keys())[i] ?? null;
      },
      getItem(k: string) {
        if (ctrl.throwOnGet) throw new Error("SecurityError: storage denied");
        return map.get(k) ?? null;
      },
      setItem(k: string, v: string) {
        ctrl.setItemCalls += 1;
        if (ctrl.throwOnSetKey === k || ctrl.throwOnSetKey === "*") {
          throw new Error("QuotaExceededError");
        }
        if (ctrl.silentMismatchKey === k) {
          ctrl.silentMismatchKey = null; // one-shot mismatch so rollback restore can succeed
          map.set(k, '{"corrupted-silent":true}');
          return;
        }
        map.set(k, String(v));
      },
      removeItem(k: string) {
        ctrl.removeItemCalls += 1;
        if (ctrl.throwOnSetKey === k || ctrl.throwOnSetKey === "*") {
          throw new Error("QuotaExceededError");
        }
        map.delete(k);
      },
    },
  };
  return ctrl;
}

function setReactInputValue(el: MiniElement, next: string): void {
  el.value = next;
  el.setAttribute("value", next);
  el.dispatchEvent({ type: "input", bubbles: true, target: el });
  el.dispatchEvent({ type: "change", bubbles: true, target: el });
}

class FakeFileReader {
  static instances: FakeFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  onload: ((ev?: unknown) => void) | null = null;
  onabort: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  aborted = false;
  readStarted = false;
  constructor() {
    FakeFileReader.instances.push(this);
  }
  readAsText(_file: Blob, _encoding?: string): void {
    this.readStarted = true;
  }
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
}

function must<T>(val: T | null | undefined, label: string): T {
  if (val === null || val === undefined) throw new Error(`Expected ${label} to exist`);
  return val;
}

let savedWindow: unknown;
let savedDoc: unknown;
let savedStorage: unknown;
let savedFileReader: unknown;
let savedReactAct: unknown;
let mockStorage: MockStorageController;
let activeRoots: Root[] = [];
let activeUnregs: Array<() => void> = [];
let keydownListenersAddedToWindow = 0;

function installDom(): MiniDoc {
  const doc = new MiniDoc();
  const FakeShadowRoot = class {};
  const FakeIframe = class {};
  const fakeWindow = {
    document: doc,
    localStorage: mockStorage.storage,
    Event: class {},
    CustomEvent: class {},
    Element: MiniElement,
    HTMLElement: MiniElement,
    SVGElement: MiniElement,
    Node: MiniNode,
    HTMLInputElement: MiniElement,
    HTMLButtonElement: MiniElement,
    HTMLSelectElement: MiniElement,
    HTMLIFrameElement: FakeIframe,
    ShadowRoot: FakeShadowRoot,
    URL,
    addEventListener(type: string) {
      if (type === "keydown") keydownListenersAddedToWindow += 1;
    },
    removeEventListener() {},
  };
  doc.defaultView = fakeWindow;
  vi.stubGlobal("window", fakeWindow);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("localStorage", mockStorage.storage);
  vi.stubGlobal("FileReader", FakeFileReader);
  vi.stubGlobal("Element", MiniElement);
  vi.stubGlobal("HTMLElement", MiniElement);
  vi.stubGlobal("HTMLInputElement", MiniElement);
  vi.stubGlobal("HTMLIFrameElement", FakeIframe);
  vi.stubGlobal("ShadowRoot", FakeShadowRoot);
  vi.stubGlobal("SVGElement", MiniElement);
  vi.stubGlobal("Node", MiniNode);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return doc;
}

async function mountStudio(
  doc: MiniDoc,
  props: Parameters<typeof MotionCurveSpringStudioPanel>[0],
): Promise<{
  container: MiniElement;
  root: Root;
  rerender: (next: Parameters<typeof MotionCurveSpringStudioPanel>[0]) => Promise<void>;
}> {
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  activeRoots.push(root);
  await act(async () => {
    root.render(
      createElement(StrictMode, null, createElement(MotionCurveSpringStudioPanel, props)),
    );
  });
  return {
    container,
    root,
    rerender: async (next) => {
      await act(async () => {
        root.render(
          createElement(StrictMode, null, createElement(MotionCurveSpringStudioPanel, next)),
        );
      });
    },
  };
}

beforeEach(() => {
  savedWindow = (globalThis as { window?: unknown }).window;
  savedDoc = (globalThis as { document?: unknown }).document;
  savedStorage = (globalThis as { localStorage?: unknown }).localStorage;
  savedFileReader = (globalThis as { FileReader?: unknown }).FileReader;
  savedReactAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT;
  keydownListenersAddedToWindow = 0;
  FakeFileReader.instances = [];
  activeRoots = [];
  mockStorage = createMockStorage();
  motionCurveSpringStoreActions.__resetForTests();
});

afterEach(async () => {
  for (const r of activeRoots) {
    await act(async () => {
      r.unmount();
    });
  }
  activeRoots = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (savedWindow !== undefined) vi.stubGlobal("window", savedWindow);
  if (savedDoc !== undefined) vi.stubGlobal("document", savedDoc);
  if (savedStorage !== undefined) vi.stubGlobal("localStorage", savedStorage);
  if (savedFileReader !== undefined) vi.stubGlobal("FileReader", savedFileReader);
  if (savedReactAct !== undefined) vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", savedReactAct);
  for (const unreg of activeUnregs) {
    unreg();
  }
  activeUnregs = [];
  motionCurveSpringStoreActions.__resetForTests();
});

// ---------------------------------------------------------------------------
// S1: Physics, Cubic Bézier, Elastic Bounce, Presets & Adaptive Sampling
// ---------------------------------------------------------------------------

describe("Issue #1361: Motion Curve, Spring Physics & Anime Koma Studio", () => {
  describe("S1: 4種モーション方式・6種見本・厳密物理式・境界連続性", () => {
    it("Cubic Bézier はニュートン＋二分法で誤差 < 1e-7、垂直接線・0/0 でも有限値に安全クランプされる", () => {
      const cases = [
        [0.33, 0, 0.67, 1],
        [0.16, 1, 0.3, 1],
        [0.68, -0.6, 0.32, 1.6], // overshoot/anticipation
        [0, 0, 0, 0], // vertical tangent + 0/0 at origin
        [1, 0, 1, 1], // vertical tangent near t=1
      ] as const;

      for (const [x1, y1, x2, y2] of cases) {
        for (let i = 0; i <= 20; i++) {
          const t = i / 20;
          const u = solveCubicBezierU(t, x1, x2);
          const inv = 1 - u;
          const solvedX = 3 * inv * inv * u * x1 + 3 * inv * u * u * x2 + u * u * u;
          expect(Math.abs(solvedX - t)).toBeLessThan(1e-7);

          const res = evaluateCubicBezier(t * 1.2, 1.2, x1, y1, x2, y2);
          expect(Number.isFinite(res.value)).toBe(true);
          expect(Number.isFinite(res.velocity)).toBe(true);
          expect(Math.abs(res.velocity)).toBeLessThanOrEqual(MOTION_LIMITS.maxBezierSpeed);
        }
      }

      // Specific 0/0 check at t=0
      const zeroZero = evaluateCubicBezier(0, 1.0, 0, 0, 0, 0);
      expect(zeroZero.value).toBe(0);
      expect(Number.isFinite(zeroZero.velocity)).toBe(true);
    });

    it("Spring Physics は3領域連続・damping単調非増加/厳密減少・臨界v0=0で0%・v0>0で超過を厳密検証する", () => {
      // Continuity across ζ = 1 - 2e-6, 1, 1 + 2e-6 (k=100, m=1 -> critical c=20)
      const cUnder = 20 * (1 - 2e-6);
      const cCrit = 20;
      const cOver = 20 * (1 + 2e-6);
      for (const t of [0.05, 0.2, 0.5, 1.0]) {
        const u = evaluateSpringPhysics(t, 100, cUnder, 1, 0);
        const c = evaluateSpringPhysics(t, 100, cCrit, 1, 0);
        const o = evaluateSpringPhysics(t, 100, cOver, 1, 0);
        expect(Math.abs(u.value - c.value)).toBeLessThan(1e-4);
        expect(Math.abs(o.value - c.value)).toBeLessThan(1e-4);
        expect(Math.abs(u.velocity - c.velocity)).toBeLessThan(1e-3);
        expect(Math.abs(o.velocity - c.velocity)).toBeLessThan(1e-3);
      }
      expect(getSpringCharacteristics(100, cUnder, 1).regime).toBe("underdamped");
      expect(getSpringCharacteristics(100, cCrit, 1).regime).toBe("critical");
      expect(getSpringCharacteristics(100, cOver, 1).regime).toBe("overdamped");

      // Monotonicity for v0=0 and duration covering first peak
      const base = createDefaultMotionParams();
      const underOvershoots = [4, 8, 12, 16].map(
        (damping) =>
          evaluateMotionCurve({
            ...base,
            mode: "spring_physics",
            stiffness: 100,
            mass: 1,
            damping,
            initialVelocity: 0,
            durationSec: 2.0,
          }).metrics.overshootPct,
      );
      for (let i = 1; i < underOvershoots.length; i++) {
        expect(underOvershoots[i]).toBeLessThan(underOvershoots[i - 1]);
      }

      // Critical & overdamped with v0=0 -> exact 0% overshoot
      for (const damping of [20, 30, 50]) {
        const ev = evaluateMotionCurve({
          ...base,
          mode: "spring_physics",
          stiffness: 100,
          mass: 1,
          damping,
          initialVelocity: 0,
          durationSec: 2.0,
        });
        expect(ev.metrics.overshootPct).toBe(0);
      }

      // v0 > 0 at critical damping CAN overshoot above 1.0
      const kicked = evaluateMotionCurve({
        ...base,
        mode: "spring_physics",
        stiffness: 100,
        mass: 1,
        damping: 20,
        initialVelocity: 15,
        durationSec: 2.0,
      });
      expect(kicked.metrics.overshootPct).toBeGreaterThan(0);

      // High-stiffness, light-mass, long-duration adaptive sampling prevents aliasing
      const stiffDense = evaluateMotionCurve({
        ...base,
        mode: "spring_physics",
        stiffness: 2000,
        mass: 0.1,
        damping: 1,
        initialVelocity: 0,
        durationSec: 5.0,
      });
      // exp(-c/(2m)*t) = exp(-5t) genuinely settles around t ≈ 1.06s; verify dense sampling >= 4000
      expect(stiffDense.metrics.continuousSampleCount).toBeGreaterThan(4000);
      expect(stiffDense.metrics.settlingTimeSec).toBeGreaterThan(0.9);
      expect(stiffDense.metrics.settlingTimeSec).toBeLessThan(1.2);

      // Underdamped heavy-enough high-stiffness spring stays genuinely unsettled -> fail
      const stiffUnsettled = evaluateMotionCurve({
        ...base,
        mode: "spring_physics",
        stiffness: 2000,
        mass: 1.0,
        damping: 1,
        initialVelocity: 0,
        durationSec: 5.0,
      });
      expect(stiffUnsettled.metrics.settlingTimeSec).toBeNull();
      expect(stiffUnsettled.metrics.convergenceStatus).toBe("fail");
    });

    it("Elastic Bounce は位置連続・着地節点で速度反転減衰・反発係数/回数に応じたピーク減衰を満たす", () => {
      const e = 0.6;
      const bounceCount = 4;
      const T = 1.6;
      expect(evaluateElasticBounce(0, T, e, bounceCount).value).toBe(0);
      expect(evaluateElasticBounce(T, T, e, bounceCount).value).toBe(1);

      const ev = evaluateMotionCurve({
        ...createDefaultMotionParams(),
        mode: "elastic_bounce",
        durationSec: T,
        restitution: e,
        bounceCount,
      });
      for (const s of ev.continuousSamples) {
        expect(s.value).toBeGreaterThanOrEqual(0);
        expect(s.value).toBeLessThanOrEqual(1);
        expect(Number.isFinite(s.velocity)).toBe(true);
      }
      // First rebound peak should reach close to 1 - e^2 = 0.64
      const minAfterDrop = Math.min(
        ...ev.continuousSamples.filter((s) => s.normalizedT > 0.25).map((s) => s.value),
      );
      expect(Math.abs(minAfterDrop - (1 - e * e))).toBeLessThan(1e-3);

      // Higher restitution keeps bounce heights higher (lower min value)
      const highEv = evaluateMotionCurve({
        ...createDefaultMotionParams(),
        mode: "elastic_bounce",
        durationSec: T,
        restitution: 0.85,
        bounceCount: 4,
      });
      const minHigh = Math.min(
        ...highEv.continuousSamples.filter((s) => s.normalizedT > 0.25).map((s) => s.value),
      );
      expect(minHigh).toBeLessThan(minAfterDrop);

      // Impact velocity reversal & restitution decay ratio: vAfter / vBefore === -e
      const totalW = 1 + 2 * (e + e ** 2 + e ** 3 + e ** 4);
      const tImpact = (1 / totalW) * T;
      const vBefore = evaluateElasticBounce(tImpact - 1e-7, T, e, bounceCount).velocity;
      const vAfter = evaluateElasticBounce(tImpact + 1e-7, T, e, bounceCount).velocity;
      expect(vBefore).toBeGreaterThan(0);
      expect(vAfter).toBeLessThan(0);
      expect(Math.abs(vAfter / vBefore + e)).toBeLessThan(1e-3);
    });

    it("6種プロ演出見本の物理特性が仕様通り（unstable_oscillation_warn は厳密に fail）", () => {
      expect(MOTION_PRESETS).toHaveLength(6);

      const snappy = evaluateMotionCurve(getMotionPreset("snappy_ui_spring").params);
      expect(snappy.metrics.zeta).toBeCloseTo(0.65, 2);
      expect(snappy.metrics.convergenceStatus).toBe("ok");

      const bouncy = evaluateMotionCurve(getMotionPreset("bouncy_pop_overshoot").params);
      expect(bouncy.metrics.zeta).toBeCloseTo(0.35, 2);
      expect(bouncy.metrics.overshootPct).toBeGreaterThan(25);
      expect(bouncy.metrics.overshootPct).toBeLessThan(35);
      expect(bouncy.metrics.convergenceStatus).toBe("ok");

      const unstable = evaluateMotionCurve(getMotionPreset("unstable_oscillation_warn").params);
      expect(unstable.metrics.settlingTimeSec).toBeNull();
      expect(unstable.metrics.convergenceStatus).toBe("fail");
      expect(unstable.metrics.tailWindowMax).toBeGreaterThan(0.05);

      const koma2s = evaluateMotionCurve(getMotionPreset("anime_koma_2s_hold").params);
      expect(koma2s.params.mode).toBe("stepped_koma");
      expect(koma2s.params.fps).toBe(24);
      expect(koma2s.params.komaStep).toBe(2);
      expect(koma2s.metrics.convergenceStatus).toBe("ok"); // evaluated on continuous base curve
    });
  });

  // -------------------------------------------------------------------------
  // S2: Anime Koma Quantization (1s / 2s / 3s / 4s)
  // -------------------------------------------------------------------------

  describe("S2: アニメ コマ打ち（1s/2s/3s/4s）フレームベイク量子化", () => {
    it("2コマ打ち・3コマ打ちで隣接フレーム値が階段保持され、ユニーク段数と変化フレーム数が厳密減少する", () => {
      const base = {
        ...getMotionPreset("ae_easy_ease").params,
        fps: 24 as const,
        durationSec: 1.0,
      };
      const k1 = evaluateMotionCurve({ ...base, komaStep: 1 });
      const k2 = evaluateMotionCurve({ ...base, komaStep: 2 });
      const k3 = evaluateMotionCurve({ ...base, komaStep: 3 });
      const k4 = evaluateMotionCurve({ ...base, komaStep: 4 });

      expect(k2.bakedFrames).toHaveLength(25);
      // 2s hold: f=0 === f=1, f=2 === f=3, ...
      for (let f = 0; f + 1 < k2.bakedFrames.length; f += 2) {
        expect(k2.bakedFrames[f + 1].value).toBe(k2.bakedFrames[f].value);
        expect(k2.bakedFrames[f + 1].heldFrame).toBe(f);
        expect(k2.bakedFrames[f + 1].isHeldDuplicate).toBe(true);
      }
      // 3s hold: f=0===1===2, f=3===4===5, ...
      for (let f = 0; f + 2 < k3.bakedFrames.length; f += 3) {
        expect(k3.bakedFrames[f + 1].value).toBe(k3.bakedFrames[f].value);
        expect(k3.bakedFrames[f + 2].value).toBe(k3.bakedFrames[f].value);
      }

      expect(k2.metrics.uniqueStepCount).toBeLessThan(k1.metrics.uniqueStepCount);
      expect(k3.metrics.uniqueStepCount).toBeLessThan(k2.metrics.uniqueStepCount);
      expect(k4.metrics.uniqueStepCount).toBeLessThan(k3.metrics.uniqueStepCount);
      expect(k2.metrics.changedFrameCount).toBeLessThan(k1.metrics.changedFrameCount);
    });
  });

  // -------------------------------------------------------------------------
  // S3: Export Sanitizers (CSV / Markdown / SVG) & blob: 3-point validation
  // -------------------------------------------------------------------------

  describe("S3: 4形式書き出し・サニタイズ厳密検証・blob: 3点検証", () => {
    it("CSV: 単一BOM・\\t/\\r/\\n非スキップ・純負数保持・単一パスローカルパス除去＆https/v1.0/1/2保持", () => {
      const ev = evaluateMotionCurve({
        ...createDefaultMotionParams(),
        label:
          "https://example.com/ref v1.0 1/2 /Users/alice/secret.aep file://fileserver/share/x.wav",
      });
      const csv = exportMotionCsv(ev);
      expect(csv.startsWith("\ufeff")).toBe(true);
      expect(csv.startsWith("\ufeff\ufeff")).toBe(false);
      expect(csv).toContain("https://example.com/ref");
      expect(csv).toContain("v1.0");
      expect(csv).toContain("1/2");
      expect(csv).not.toContain("/Users/alice");
      expect(csv).not.toContain("file://fileserver");

      // Pure negatives kept intact; tricks get formula-prefixed
      expect(sanitizeCsvCell("-12.5")).toBe("-12.5");
      expect(sanitizeCsvCell("-1+1")).toBe("'-1+1");
      expect(sanitizeCsvCell("-cmd")).toBe("'-cmd");
      expect(sanitizeCsvCell(" -1")).toBe("' -1");
      expect(sanitizeCsvCell(" =1+1")).toBe("' =1+1");
      expect(sanitizeCsvCell("   \t=1+1")).toBe("'   \t=1+1");
      expect(sanitizeCsvCell("FILE:///etc/passwd")).toBe("[path-redacted]");
      expect(sanitizeCsvCell("\t=SUM(A1)")).toBe("'\t=SUM(A1)");
      expect(sanitizeCsvCell("\r=1+1")).toBe('"\'\\r=1+1"'.replace("\\r", "\r"));
      expect(sanitizeCsvCell("\n=1+1")).toBe('"\'\\n=1+1"'.replace("\\n", "\n"));
      expect(sanitizeCsvCell("\u200b\u3000\u00a0=1+1")).toBe("'\u200b\u3000\u00a0=1+1");
      expect(sanitizeCsvCell(Number.NaN)).toBe("—");
      expect(sanitizeCsvCell("C:\\secret\\proj.aep")).toBe("[path-redacted]");
      expect(sanitizeCsvCell("/home/bob/shot.png")).toBe("[path-redacted]");
    });

    it("Markdown: 危険スキーム・二重参照・未収束で fail-closed、HTML参照/C0-C1/サロゲート/&nbsp;/&tab;/&newline; 無害化", () => {
      expect(sanitizeMarkdownCell("java&#x73;cript&colon;alert(1)").ok).toBe(false);
      expect(sanitizeMarkdownCell("java&amp;#x73;cript&colon;alert(1)").ok).toBe(false);
      expect(sanitizeMarkdownCell("java&#x2060;script:alert(1)").ok).toBe(false);
      expect(sanitizeMarkdownCell("vbscript:msgbox(1)").ok).toBe(false);
      expect(sanitizeMarkdownCell("data:text/html,hi").ok).toBe(false);
      expect(sanitizeMarkdownCell("file:///etc/passwd").ok).toBe(true); // scrubbed to [path-redacted] first
      // Unconverged > 8 iterations -> fail-closed (10 layers of nested &amp; encoding)
      let deepAmp = "&lt;";
      for (let i = 0; i < 10; i++) {
        deepAmp = deepAmp.replace(/&/g, "&amp;");
      }
      expect(sanitizeMarkdownCell(deepAmp).ok).toBe(false);

      const safeRes = sanitizeMarkdownCell("a&tab;b&newline;c&nbsp;d&#0;e<script>|x[y](z)");
      expect(safeRes.ok).toBe(true);
      if (safeRes.ok) {
        expect(safeRes.value).not.toContain("<script>");
        expect(safeRes.value).toContain("&lt;script&gt;");
        expect(safeRes.value).toContain("\\|");
      }
      expect(sanitizeMarkdownCell(Number.POSITIVE_INFINITY)).toEqual({ ok: true, value: "—" });

      const md = exportMotionMarkdown(evaluateMotionCurve(createDefaultMotionParams()));
      expect(md.ok).toBe(true);
    });

    it("SVG: ダーク／ライト両テーマ HEX 解決・禁止要素/var(/url(/clipPath/NaN/Infinity ゼロ・XML5文字安全", () => {
      const ev = evaluateMotionCurve({
        ...getMotionPreset("bouncy_pop_overshoot").params,
        label: `A & B <C> "D" 'E' /Users/alice/x`,
      });
      for (const palette of [MOTION_SVG_DARK_PALETTE, MOTION_SVG_LIGHT_PALETTE]) {
        const svg = exportMotionSvg(ev, palette);
        expect(svg).toContain('viewBox="0 0 720 440"');
        expect(svg).not.toMatch(/var\(/i);
        expect(svg).not.toMatch(/url\(/i);
        expect(svg).not.toMatch(/<clipPath/i);
        expect(svg).not.toMatch(/<script/i);
        expect(svg).not.toMatch(/<foreignObject/i);
        expect(svg).not.toMatch(/\son[a-z]+\s*=/i);
        expect(svg).not.toMatch(/\bNaN\b|\bInfinity\b/);
        expect(svg).toContain("&amp;");
        expect(svg).toContain("&lt;C&gt;");
        expect(svg).toContain("&quot;D&quot;");
        expect(svg).toContain("&apos;E&apos;");
        expect(svg).not.toContain("/Users/alice");
      }
    });

    it("blob: URL 3点検証は不正スキーム・空白・制御文字・非文字列をすべて拒否する", () => {
      expect(isSafeBlobUrl("blob:http://localhost/1234-5678")).toBe(true);
      expect(isSafeBlobUrl("")).toBe(false);
      expect(isSafeBlobUrl(null)).toBe(false);
      expect(isSafeBlobUrl("javascript:alert(1)")).toBe(false);
      expect(isSafeBlobUrl("blob:http://localhost/bad id")).toBe(false);
      expect(isSafeBlobUrl("blob:http://localhost/bad\nid")).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // S4: Strict JSON Scanner
  // -------------------------------------------------------------------------

  describe("S4: 厳格 JSON スキャナ・パラメータ検証境界", () => {
    it("BOM・サイズ(1 MiB)・深さ(16受理/17拒否/未閉鎖)・制御文字・サロゲート・汚染キー・数値境界を厳密検査する", () => {
      const limits = getPackJsonScanLimits();
      expect(scanStrictJson("", limits).ok).toBe(false);
      expect(scanStrictJson("\ufeff", limits).ok).toBe(false);
      expect(scanStrictJson("\ufeff\ufeff{}", limits).ok).toBe(false);
      expect(scanStrictJson('{"a":"\ufeff"}', limits).ok).toBe(false);
      expect(scanStrictJson("\ufeff{}", limits).ok).toBe(true);

      // UTF-8 1 MiB byte check BEFORE BOM strip
      const exact1M = `{"a":"${"x".repeat(MOTION_LIMITS.maxJsonBytes - 8)}"}`;
      expect(scanStrictJson(exact1M, limits).ok).toBe(true);
      const over1M = `\ufeff${exact1M}`;
      expect(scanStrictJson(over1M, limits).ok).toBe(false);

      // Depth 16 with leaf accepted, 17 rejected, unclosed 17 rejected
      const d16 = `${"[".repeat(16)}1${"]".repeat(16)}`;
      const d17 = `${"[".repeat(17)}1${"]".repeat(17)}`;
      expect(scanStrictJson(d16, limits).ok).toBe(true);
      expect(scanStrictJson(d17, limits).ok).toBe(false);
      expect(scanStrictJson("[".repeat(17), limits).ok).toBe(false);
      expect(scanStrictJson("[".repeat(5000), limits).ok).toBe(false); // no stack overflow

      // Node limit 10,000 accepted, 10,001 rejected
      const n10000 = `[${"0,".repeat(9998)}0]`; // 1 arr + 9999 numbers = 10000
      const n10001 = `[${"0,".repeat(9999)}0]`; // 1 arr + 10000 numbers = 10001
      expect(scanStrictJson(n10000, limits).ok).toBe(true);
      expect(scanStrictJson(n10001, limits).ok).toBe(false);

      // Short escapes in keys & \b / \f in values
      expect(scanStrictJson('{"a\\nb":1}', limits).ok).toBe(false);
      expect(scanStrictJson('{"a\\tb":1}', limits).ok).toBe(false);
      expect(scanStrictJson('{"a":"\\b"}', limits).ok).toBe(false);
      expect(scanStrictJson('{"a":"\\f"}', limits).ok).toBe(false);

      // Lone surrogates & U+2028/U+2029
      expect(scanStrictJson('{"a":"\\uD800"}', limits).ok).toBe(false);
      expect(scanStrictJson('{"a":"\u2028"}', limits).ok).toBe(false);

      // Duplicate decoded key & all 6 polluted keys + __quarantined (including escaped)
      expect(scanStrictJson('{"a":1,"\\u0061":2}', limits).ok).toBe(false);
      for (const pk of POLLUTED_KEYS) {
        expect(scanStrictJson(`{"${pk}":1}`, limits).ok).toBe(false);
      }
      expect(scanStrictJson('{"\\u005f\\u005fproto__":1}', limits).ok).toBe(false);
      expect(scanStrictJson('{"\\u005f\\u005fquarantined":1}', limits).ok).toBe(false);

      // Numeric overflow / underflow / leading zero / trailing garbage
      expect(scanStrictJson("1e309", limits).ok).toBe(false);
      expect(scanStrictJson("-1e309", limits).ok).toBe(false);
      expect(scanStrictJson("1e-400", limits).ok).toBe(false);
      expect(scanStrictJson("01", limits).ok).toBe(false);
      expect(scanStrictJson("{} trash", limits).ok).toBe(false);
      expect(scanStrictJson('{"a":1,}', limits).ok).toBe(false);

      // Label validation
      expect(validateMotionLabel("a".repeat(48)).ok).toBe(true);
      expect(validateMotionLabel("a".repeat(49)).ok).toBe(false);
      expect(validateMotionLabel("bad\u2028line").ok).toBe(false);
      expect(validateMotionLabel("bad\x00ctrl").ok).toBe(false);

      // Pack round-trip + invalid range rejection
      const json = exportMotionJson(createDefaultMotionParams(), makeMotionScopeKey("p1", "c1"));
      const parsed = parseMotionPackJson(json);
      expect(parsed.ok).toBe(true);
      expect(validateMotionParams({ ...createDefaultMotionParams(), stiffness: 9999 }).ok).toBe(
        false,
      );
      expect(validateMotionParams({ ...createDefaultMotionParams(), bounceCount: 2.5 }).ok).toBe(
        false,
      );
    });
  });

  // -------------------------------------------------------------------------
  // S5: Tagged Reversible Scope Isolation, 50-step Undo/Redo, 2-key Quarantine & 3-Point Rollback
  // -------------------------------------------------------------------------

  describe("S5: スコープ可逆分離・50段履歴・汚染キー・両キー完全3点ロールバック", () => {
    it("タグ付き可逆 scopeKey は undefined/空文字/default-project/a::b/汚染キー6種を絶対に衝突させない", () => {
      const keys = new Set([
        makeMotionScopeKey(undefined, undefined),
        makeMotionScopeKey("", ""),
        makeMotionScopeKey("default-project", "default-clip"),
        makeMotionScopeKey("a::b", "c"),
        makeMotionScopeKey("a", "b::c"),
        makeMotionScopeKey("proj=x|clip=y", "z"),
        ...Array.from(POLLUTED_KEYS).map((k) => makeMotionScopeKey(k, k)),
      ]);
      expect(keys.size).toBe(6 + POLLUTED_KEYS.size);
    });

    it("50段 Undo/Redo・新規編集で Redo 破棄・汚染キー6種の保存→再ハイドレート往復安全", () => {
      installDom();
      const sPolluted = makeMotionScopeKey("__proto__", "constructor");
      for (let i = 1; i <= 55; i++) {
        const res = motionCurveSpringStoreActions.commit(sPolluted, {
          ...createDefaultMotionParams(),
          stiffness: 100 + i,
        });
        expect(res.ok).toBe(true);
      }
      expect(getMotionScopeSnapshot(sPolluted).historyCount).toBe(MAX_MOTION_HISTORY);

      // Undo 1, commit new -> redo cleared
      expect(motionCurveSpringStoreActions.undo(sPolluted).ok).toBe(true);
      expect(getMotionScopeSnapshot(sPolluted).canRedo).toBe(true);
      expect(
        motionCurveSpringStoreActions.commit(sPolluted, {
          ...createDefaultMotionParams(),
          stiffness: 999,
        }).ok,
      ).toBe(true);
      expect(getMotionScopeSnapshot(sPolluted).canRedo).toBe(false);

      // Re-hydrate from persisted storage (no Object.prototype pollution)
      motionCurveSpringStoreActions.__resetForTests();
      hydrateMotionStoreFromStorage();
      const restored = getMotionScopeSnapshot(sPolluted);
      expect(restored.params.stiffness).toBe(999);
      expect(Object.prototype).not.toHaveProperty("params");
    });

    it("SSR/getItem例外時は hydrated=false のまま早期復帰し、破損読取時も setItem 0 回", () => {
      // Missing localStorage
      vi.stubGlobal("localStorage", undefined);
      hydrateMotionStoreFromStorage();
      expect(motionCurveSpringStoreActions.__getDebugStateForTests().hydrated).toBe(false);

      // getItem throws SecurityError -> hydrated=false AND all writes refuse with 0 setItem calls
      const errStorage = createMockStorage();
      errStorage.seed(MOTION_STORAGE_KEY, '{"preserve":"raw"}');
      errStorage.throwOnGet = true;
      vi.stubGlobal("localStorage", errStorage.storage);
      motionCurveSpringStoreActions.__resetForTests();
      hydrateMotionStoreFromStorage();
      expect(motionCurveSpringStoreActions.__getDebugStateForTests().hydrated).toBe(false);
      expect(
        motionCurveSpringStoreActions.commit(
          makeMotionScopeKey("p1", "c1"),
          createDefaultMotionParams(),
        ).ok,
      ).toBe(false);
      expect(motionCurveSpringStoreActions.clearTopLevelCorruption().ok).toBe(false);
      expect(errStorage.setItemCalls).toBe(0);
      expect(errStorage.removeItemCalls).toBe(0);
      expect(errStorage.map.get(MOTION_STORAGE_KEY)).toBe('{"preserve":"raw"}');

      // Corrupted top-level -> read-only hydrate performs 0 writes
      const corrStorage = createMockStorage();
      corrStorage.seed(MOTION_STORAGE_KEY, "{broken");
      vi.stubGlobal("localStorage", corrStorage.storage);
      motionCurveSpringStoreActions.__resetForTests();
      hydrateMotionStoreFromStorage();
      expect(corrStorage.setItemCalls).toBe(0);
      expect(getMotionScopeSnapshot("s1").readOnlyCacheCorrupted).toBe(true);
    });

    it("個別隔離・兄弟非破壊・欠落params/rawのトップレベル破損検出・clearTopLevelCorruption含む両キー完全3点ロールバック", () => {
      installDom();
      const goodScope = makeMotionScopeKey("p1", "good");
      const badScope = makeMotionScopeKey("p1", "bad");
      const seedNormal = JSON.stringify({
        version: MOTION_STORAGE_VERSION,
        scopes: [
          { scopeKey: goodScope, params: { ...createDefaultMotionParams(), stiffness: 250 } },
          { scopeKey: badScope, params: { ...createDefaultMotionParams(), stiffness: 999999 } }, // invalid range -> quarantine
        ],
      });
      mockStorage.seed(MOTION_STORAGE_KEY, seedNormal);
      hydrateMotionStoreFromStorage();

      expect(getMotionScopeSnapshot(badScope).quarantined).toBe(true);
      expect(getMotionScopeSnapshot(goodScope).quarantined).toBe(false);
      expect(getMotionScopeSnapshot(goodScope).params.stiffness).toBe(250);

      // Sibling write preserves quarantined entry
      const sibRes = motionCurveSpringStoreActions.commit(goodScope, {
        ...createDefaultMotionParams(),
        stiffness: 260,
      });
      expect(sibRes.ok).toBe(true);
      expect(mockStorage.map.get(MOTION_QUARANTINE_KEY)).toContain(badScope);

      // Silent readback mismatch on quarantine clear rolls back BOTH keys + memory + lastError + rawCache
      const beforeNormal = mockStorage.map.get(MOTION_STORAGE_KEY) ?? null;
      const beforeQuar = mockStorage.map.get(MOTION_QUARANTINE_KEY) ?? null;
      const beforeDbg = motionCurveSpringStoreActions.__getDebugStateForTests();
      mockStorage.silentMismatchKey = MOTION_STORAGE_KEY;
      const failClear = motionCurveSpringStoreActions.clearScopeQuarantine(badScope);
      expect(failClear.ok).toBe(false);
      expect(mockStorage.map.get(MOTION_STORAGE_KEY)).toBe(beforeNormal);
      expect(mockStorage.map.get(MOTION_QUARANTINE_KEY)).toBe(beforeQuar);
      expect(getMotionScopeSnapshot(badScope).quarantined).toBe(true);
      expect(motionCurveSpringStoreActions.__getDebugStateForTests().lastError).toBe(
        beforeDbg.lastError,
      );
      expect(motionCurveSpringStoreActions.__getDebugStateForTests().rawNormalCache).toBe(
        beforeDbg.rawNormalCache,
      );
      mockStorage.silentMismatchKey = null;

      // Clear quarantine succeeds & persists across reload
      expect(motionCurveSpringStoreActions.clearScopeQuarantine(badScope).ok).toBe(true);
      motionCurveSpringStoreActions.__resetForTests();
      hydrateMotionStoreFromStorage();
      expect(getMotionScopeSnapshot(badScope).quarantined).toBe(false);
      expect(mockStorage.map.has(MOTION_QUARANTINE_KEY)).toBe(false);

      // Missing `raw` in quarantine envelope -> top-level corruption
      motionCurveSpringStoreActions.__resetForTests();
      mockStorage.map.clear();
      mockStorage.seed(
        MOTION_QUARANTINE_KEY,
        JSON.stringify({ version: 1, quarantined: [{ scopeKey: "x" }] }),
      );
      hydrateMotionStoreFromStorage();
      expect(getMotionScopeSnapshot("x").readOnlyCacheCorrupted).toBe(true);

      // Missing `params` in normal envelope -> top-level corruption
      motionCurveSpringStoreActions.__resetForTests();
      mockStorage.map.clear();
      mockStorage.seed(
        MOTION_STORAGE_KEY,
        JSON.stringify({ version: 1, scopes: [{ scopeKey: "x" }] }),
      );
      hydrateMotionStoreFromStorage();
      expect(getMotionScopeSnapshot("x").readOnlyCacheCorrupted).toBe(true);

      // clearTopLevelCorruption silent readback mismatch rolls back completely (lastError + rawCache + storage)
      const prevErr = motionCurveSpringStoreActions.__getDebugStateForTests().lastError;
      const prevQRaw = mockStorage.map.get(MOTION_QUARANTINE_KEY);
      mockStorage.silentMismatchKey = MOTION_STORAGE_KEY;
      const failTopClear = motionCurveSpringStoreActions.clearTopLevelCorruption();
      expect(failTopClear.ok).toBe(false);
      expect(getMotionScopeSnapshot("x").readOnlyCacheCorrupted).toBe(true);
      expect(mockStorage.map.get(MOTION_QUARANTINE_KEY)).toBe(prevQRaw);
      expect(motionCurveSpringStoreActions.__getDebugStateForTests().lastError).toBe(prevErr);
      mockStorage.silentMismatchKey = null;

      // Combined 4 MiB guard rejects oversized writes without corrupting existing state
      const limits = getStorageJsonScanLimits();
      expect(limits.maxBytes).toBe(4_194_304);
      motionCurveSpringStoreActions.__resetForTests();
      mockStorage.map.clear();
      mockStorage.seed(
        MOTION_QUARANTINE_KEY,
        JSON.stringify({
          version: 1,
          quarantined: [{ scopeKey: "huge", raw: "a".repeat(4_194_200) }],
        }),
      );
      hydrateMotionStoreFromStorage();
      const hugeRes = motionCurveSpringStoreActions.commit(goodScope, {
        ...createDefaultMotionParams(),
        stiffness: 400,
      });
      expect(hugeRes.ok).toBe(false);
      expect(getMotionScopeSnapshot(goodScope).params.stiffness).toBe(320); // default preserved
    });
  });

  // -------------------------------------------------------------------------
  // S6: Real React 19 DOM (StrictMode + MiniDoc), Confirm Modal, FileReader, Keyboard, Theme
  // -------------------------------------------------------------------------

  describe("S6: 実DOM（StrictMode + createRoot）・確認モーダル・FileReader・テーマ規約", () => {
    it("初期折りたたみ時は setItem 0回、破損/隔離バナー常時可視（disabled=trueでもボタンのみ無効）・単一 role=alert・LIFO Escape", async () => {
      mockStorage.seed(MOTION_STORAGE_KEY, "{broken-top");
      const doc = installDom();
      const outerEsc = vi.fn();
      const unregOuter = registerModalEscapeHandler(outerEsc);
      activeUnregs.push(unregOuter);

      const mounted = await mountStudio(doc, {
        projectId: "pA",
        clipId: "cA",
        disabled: true,
      });
      // Initial collapsed + corrupted -> 0 writes
      expect(mockStorage.setItemCalls).toBe(0);
      expect(
        mounted.container.querySelector('[data-testid="motion-curve-spring-body"]'),
      ).toBeNull();
      // Always-visible alert banner even when collapsed & parent disabled
      expect(mounted.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
      const clearBtn = must(
        mounted.container.querySelector('[data-testid="motion-clear-corruption-btn"]'),
        "clear corruption button",
      );
      expect(clearBtn.disabled).toBe(true);

      // Re-enable parent -> open confirm modal -> verify LIFO Escape stacks without blocking!
      await mounted.rerender({ projectId: "pA", clipId: "cA", disabled: false });
      await act(async () => {
        clearBtn.click();
      });
      expect(
        mounted.container.querySelector('[data-testid="motion-confirm-modal"]'),
      ).not.toBeNull();

      // Top Escape closes confirm modal FIRST, not outer modal
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(mounted.container.querySelector('[data-testid="motion-confirm-modal"]')).toBeNull();
      expect(outerEsc).not.toHaveBeenCalled();

      // Second Escape closes outer modal
      expect(invokeTopModalEscapeHandler()).toBe(true);
      expect(outerEsc).toHaveBeenCalledTimes(1);
      unregOuter();
      expect(hasActiveModalEscapeHandler()).toBe(false);
    });

    it("確認モーダル同一バッチ2連打防止・IME/repeat/修飾キー非遮断・FileReader保護遷移再検査", async () => {
      const doc = installDom();
      const mounted = await mountStudio(doc, {
        projectId: "p1",
        clipId: "c1",
        defaultOpen: true,
      });

      // Global shortcut Ctrl+S is NOT prevented on button
      const toggle = must(
        mounted.container.querySelector('[data-testid="motion-curve-spring-toggle"]'),
        "toggle",
      );
      const ctrlS = {
        type: "keydown",
        key: "s",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
        defaultPrevented: false,
        target: toggle,
      };
      await act(async () => {
        toggle.dispatchEvent(ctrlS);
      });
      expect(ctrlS.defaultPrevented).toBe(false);

      // Blocked repeat Enter prevents click via blockedKeyTargetRef + clears on keyup
      const presetBtn = must(
        mounted.container.querySelector('[data-testid="motion-preset-unstable_oscillation_warn"]'),
        "preset btn",
      );
      const repEnter = {
        type: "keydown",
        key: "Enter",
        repeat: true,
        bubbles: true,
        cancelable: true,
        defaultPrevented: false,
        target: presetBtn,
      };
      await act(async () => {
        presetBtn.dispatchEvent(repEnter);
      });
      expect(repEnter.defaultPrevented).toBe(true);
      await act(async () => {
        presetBtn.dispatchEvent({ type: "keyup", key: "Enter", bubbles: true, target: presetBtn });
      });

      // Normal click applies unstable preset -> status + FAIL badge
      await act(async () => {
        presetBtn.click();
      });
      expect(getMotionScopeSnapshot(makeMotionScopeKey("p1", "c1")).params.damping).toBe(2.0);
      expect(mounted.container.querySelectorAll('[role="status"]')).toHaveLength(1);
      expect(mounted.container.querySelectorAll('[role="alert"]')).toHaveLength(0);

      // Invalid numeric input sets aria-invalid="true" and preserves committed value
      const durInput = must(
        mounted.container.querySelector('[data-testid="motion-duration-input"]'),
        "duration input",
      );
      await act(async () => {
        durInput.focus();
        setReactInputValue(durInput, "999");
        durInput.dispatchEvent({ type: "focusout", bubbles: true, target: durInput });
      });
      expect(durInput.getAttribute("aria-invalid")).toBe("true");
      expect(getMotionScopeSnapshot(makeMotionScopeKey("p1", "c1")).params.durationSec).toBe(1.0);

      // Reset confirm modal same-batch double-click executes ONCE (setItemCalls increases by 1)
      const resetBtn = must(
        mounted.container.querySelector('[data-testid="motion-reset-btn"]'),
        "reset btn",
      );
      await act(async () => {
        resetBtn.click();
      });
      const okBtn = must(
        mounted.container.querySelector('[data-testid="motion-confirm-ok"]'),
        "confirm ok",
      );
      const callsBefore = mockStorage.setItemCalls;
      await act(async () => {
        okBtn.click();
        okBtn.click();
      });
      expect(mockStorage.setItemCalls - callsBefore).toBe(1);

      // FileReader: simulate real-browser live FileList where value="" clears input.files!
      const fileInput = must(
        mounted.container.querySelector('[data-testid="motion-import-file-input"]'),
        "file input",
      );
      let liveFiles: File[] | null = null;
      Object.defineProperty(fileInput, "files", {
        configurable: true,
        get: () => liveFiles,
        set: (v: File[] | null) => {
          liveFiles = v;
        },
      });
      const origValueDesc = Object.getOwnPropertyDescriptor(fileInput, "value");
      Object.defineProperty(fileInput, "value", {
        configurable: true,
        get: () => origValueDesc?.value ?? "",
        set: (v: string) => {
          if (origValueDesc) origValueDesc.value = v;
          if (v === "") liveFiles = [];
        },
      });

      fileInput.files = [new File(['{"ok":1}'], "valid.json", { type: "application/json" })];
      await act(async () => {
        fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
      });
      const firstReader = FakeFileReader.instances[0];
      expect(firstReader.readStarted).toBe(true);

      // Trigger 0B file -> snapshots file BEFORE aborting firstReader, then rejects 0B cleanly!
      fileInput.files = [new File([], "empty.json", { type: "application/json" })];
      await act(async () => {
        fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
      });
      expect(firstReader.aborted).toBe(true);
      const emptyAlert = must(
        mounted.container.querySelector('[data-testid="motion-curve-spring-alert"]'),
        "empty file alert",
      );
      expect(emptyAlert.textContent).toContain("0 B");

      // External onabort on a new reader MUST emit alert (not suppressed by prior selfAbort!)
      fileInput.files = [
        new File(
          [
            exportMotionJson(
              { ...createDefaultMotionParams(), stiffness: 555 },
              makeMotionScopeKey("p1", "c1"),
            ),
          ],
          "ext.json",
          { type: "application/json" },
        ),
      ];
      await act(async () => {
        fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
      });
      const extReader = FakeFileReader.instances[1];
      await act(async () => {
        extReader.abort();
      });
      expect(
        must(
          mounted.container.querySelector('[data-testid="motion-curve-spring-alert"]'),
          "abort alert",
        ).textContent,
      ).toContain("中断");

      // FileReader.onload re-checks protection state (if storage corrupted mid-flight, ignore)
      fileInput.files = [
        new File(
          [
            exportMotionJson(
              { ...createDefaultMotionParams(), stiffness: 555 },
              makeMotionScopeKey("p1", "c1"),
            ),
          ],
          "good.json",
          { type: "application/json" },
        ),
      ];
      await act(async () => {
        fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
      });
      const thirdReader = FakeFileReader.instances[2];
      mockStorage.seed(MOTION_STORAGE_KEY, "{broken-midflight");
      motionCurveSpringStoreActions.__resetForTests();
      hydrateMotionStoreFromStorage();
      thirdReader.result = exportMotionJson(
        { ...createDefaultMotionParams(), stiffness: 555 },
        makeMotionScopeKey("p1", "c1"),
      );
      await act(async () => {
        thirdReader.onload?.();
      });
      // Must NOT open import confirm modal while protected
      expect(mounted.container.querySelector('[data-testid="motion-confirm-modal"]')).toBeNull();
      expect(keydownListenersAddedToWindow).toBe(0);
    });

    it("確認モーダル失敗後リトライ・スコープ切替自動閉鎖・blob URL 不正非 revoke＆アンマウント回収を検証する", async () => {
      const doc = installDom();
      const origCreate = URL.createObjectURL;
      const origRevoke = URL.revokeObjectURL;
      const revokedUrls: string[] = [];
      let nextUrl = "javascript:alert(1)";
      URL.createObjectURL = vi.fn(() => nextUrl);
      URL.revokeObjectURL = vi.fn((u: string) => {
        revokedUrls.push(u);
      });
      try {
        const mounted = await mountStudio(doc, {
          projectId: "pR",
          clipId: "c1",
          defaultOpen: true,
        });

        // Apply non-default preset first so reset actually writes
        await act(async () => {
          must(
            mounted.container.querySelector('[data-testid="motion-preset-snappy_ui_spring"]'),
            "snappy preset",
          ).click();
        });
        expect(getMotionScopeSnapshot(makeMotionScopeKey("pR", "c1")).params.mode).toBe(
          "spring_physics",
        );

        // Open reset confirm modal -> force write failure -> verify rollback + retry succeeds with fresh token
        await act(async () => {
          must(
            mounted.container.querySelector('[data-testid="motion-reset-btn"]'),
            "reset",
          ).click();
        });
        mockStorage.throwOnSetKey = MOTION_STORAGE_KEY;
        await act(async () => {
          must(mounted.container.querySelector('[data-testid="motion-confirm-ok"]'), "ok").click();
        });
        expect(getMotionScopeSnapshot(makeMotionScopeKey("pR", "c1")).params.mode).toBe(
          "spring_physics",
        );
        expect(
          mounted.container.querySelector('[data-testid="motion-confirm-modal"]'),
        ).not.toBeNull();

        mockStorage.throwOnSetKey = null;
        await act(async () => {
          must(
            mounted.container.querySelector('[data-testid="motion-confirm-ok"]'),
            "ok retry",
          ).click();
        });
        expect(mounted.container.querySelector('[data-testid="motion-confirm-modal"]')).toBeNull();
        expect(getMotionScopeSnapshot(makeMotionScopeKey("pR", "c1")).params.mode).toBe(
          "cubic_bezier",
        );

        // Open modal -> scope switch auto-closes modal
        await act(async () => {
          must(
            mounted.container.querySelector('[data-testid="motion-reset-btn"]'),
            "reset 2",
          ).click();
        });
        expect(
          mounted.container.querySelector('[data-testid="motion-confirm-modal"]'),
        ).not.toBeNull();
        await mounted.rerender({ projectId: "pR", clipId: "c2", defaultOpen: true });
        expect(mounted.container.querySelector('[data-testid="motion-confirm-modal"]')).toBeNull();

        // Invalid blob URL is NOT revoked & triggers alert
        const csvBtn = must(
          mounted.container.querySelector('[data-testid="motion-export-csv"]'),
          "export csv",
        );
        await act(async () => {
          csvBtn.click();
        });
        expect(revokedUrls).toHaveLength(0);
        expect(mounted.container.querySelectorAll('[role="alert"]')).toHaveLength(1);

        // Valid blob URL IS revoked cleanly on unmount
        nextUrl = "blob:http://localhost/valid-1361";
        await act(async () => {
          csvBtn.click();
        });
        await act(async () => {
          mounted.root.unmount();
        });
        activeRoots = activeRoots.filter((r) => r !== mounted.root);
        expect(revokedUrls).toEqual(["blob:http://localhost/valid-1361"]);
      } finally {
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
      }
    });

    it("静的テーマ規約・SpeedRampPanel 既定折りたたみ統合・禁止パターンゼロを確認する", () => {
      const panelSrc = readFileSync(
        resolve(process.cwd(), "src/features/timeline/MotionCurveSpringStudioPanel.tsx"),
        "utf8",
      );
      const themeCss = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
      expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(panelSrc).not.toContain("rgba(");
      expect(panelSrc).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
      expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
      expect(panelSrc).not.toContain("truncate");
      expect(panelSrc).not.toContain("maxLength=");
      expect(panelSrc).not.toContain('addEventListener("keydown"');
      for (const m of panelSrc.matchAll(/var\((--[a-zA-Z0-9-]+)\)/g)) {
        expect(themeCss).toContain(`${m[1]}:`);
      }

      const html = renderToStaticMarkup(
        createElement(SpeedRampPanel, {
          projectId: "proj-ssr",
          clipId: "clip-ssr",
          sourceDurationMs: 4000,
          playheadOffsetMs: 0,
          config: createDefaultSpeedRampConfig(),
          onChange: () => {},
        }),
      );
      expect(html).toContain('data-testid="motion-curve-spring-panel"');
      expect(html).toContain('data-testid="motion-curve-spring-toggle"');
      expect(html).not.toContain('data-testid="motion-curve-spring-body"');
    });
  });
});
