import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { AudioSpatialPitchPanel } from "../features/audio/AudioSpatialPitchPanel";
import { createDefaultFairlightChain } from "../features/audio/audioDspTypes";
import { ElasticWavePitchStudioPanel } from "../features/audio/ElasticWavePitchStudioPanel";
import {
  addWarpMarker,
  buildWarpSegments,
  computeElasticComparison,
  createDefaultElasticParams,
  ELASTIC_MAX_WARP_MARKERS,
  ELASTIC_PRESETS,
  ELASTIC_SIMULATION_LABEL,
  type ElasticWavePitchParams,
  evaluateLocalStretchRate,
  exportElasticReportCsv,
  exportElasticReportMarkdown,
  exportElasticReportSvg,
  getElasticPreset,
  MIN_WARP_GAP_SEC,
  mapSourceToTargetTime,
  moveWarpMarker,
  removeWarpMarker,
  resetWarpMarkers,
  sanitizeCsvCell,
  sanitizeMarkdownText,
  scanStrictJson,
  stripLocalAbsolutePaths,
  toggleWarpMarkerLock,
  updateSourceDurationWithMarkers,
  validateElasticParams,
  validateWarpMarkers,
} from "../features/audio/elasticWavePitchEngine";
import {
  ELASTIC_PACK_FORMAT,
  ELASTIC_STORAGE_KEY,
  elasticWavePitchActions,
  exportElasticPackJson,
  MAX_ELASTIC_HISTORY,
  MAX_ELASTIC_PACK_BYTES,
  MAX_ELASTIC_PACK_NODES,
  MAX_ELASTIC_STORAGE_BYTES,
  normalizeElasticScopeKey,
  validateElasticPackJson,
} from "../features/audio/elasticWavePitchStore";

// ---------------------------------------------------------------------------
// Zero-dependency MiniDoc / MiniElement harness for real React 19 createRoot
// ---------------------------------------------------------------------------

type EventListenerFn = (ev: MiniEvent) => void;

interface MiniEvent {
  type: string;
  target: MiniNode | null;
  currentTarget: MiniNode | null;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  immediateStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
  [k: string]: unknown;
}

class MiniNode {
  nodeType: number;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDoc;
  listeners = new Map<string, EventListenerFn[]>();

  constructor(nodeType: number, ownerDocument: MiniDoc) {
    this.nodeType = nodeType;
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
    return i >= 0 && i + 1 < this.parentNode.childNodes.length
      ? this.parentNode.childNodes[i + 1]
      : null;
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? this.parentNode.childNodes[i - 1] : null;
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(newNode: T, refNode: MiniNode | null): T {
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    newNode.parentNode = this;
    if (!refNode) {
      this.childNodes.push(newNode);
      return newNode;
    }
    const idx = this.childNodes.indexOf(refNode);
    if (idx < 0) this.childNodes.push(newNode);
    else this.childNodes.splice(idx, 0, newNode);
    return newNode;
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
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  addEventListener(type: string, fn: EventListenerFn): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: EventListenerFn): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatchEvent(ev: MiniEvent): boolean {
    ev.target = ev.target ?? this;
    let cur: MiniNode | null = this;
    while (cur) {
      ev.currentTarget = cur;
      const list = cur.listeners.get(ev.type);
      if (list) {
        for (const fn of [...list]) {
          fn(ev);
          if (ev.immediateStopped) return !ev.defaultPrevented;
        }
      }
      if (!ev.bubbles || ev.propagationStopped) break;
      cur = cur.parentNode;
    }
    return !ev.defaultPrevented;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(new MiniText(v, this.ownerDocument));
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(data: string, ownerDocument: MiniDoc) {
    super(3, ownerDocument);
    this.data = data;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = String(v);
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(v: string) {
    this.data = String(v);
  }
}

class MiniComment extends MiniNode {
  data: string;
  constructor(data: string, ownerDocument: MiniDoc) {
    super(8, ownerDocument);
    this.data = data;
  }
  override get textContent(): string {
    return "";
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  open = false;
  multiple = false;
  selected = false;
  files: unknown[] | null = null;
  className = "";
  clickedCount = 0;
  onClickHook?: () => void;

  get options(): MiniElement[] {
    return this.querySelectorAll("option");
  }

  constructor(
    tagName: string,
    ownerDocument: MiniDoc,
    namespaceURI = "http://www.w3.org/1999/xhtml",
  ) {
    super(1, ownerDocument);
    this.tagName = namespaceURI === "http://www.w3.org/2000/svg" ? tagName : tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
  }

  get nodeName(): string {
    return this.tagName;
  }

  setAttribute(name: string, val: string): void {
    const s = String(val);
    this.attrs.set(name, s);
    if (name === "class") this.className = s;
    if (name === "disabled") this.disabled = true;
    if (name === "open") this.open = true;
    if (name === "value") this.value = s;
    if (name === "checked") this.checked = true;
  }

  setAttributeNS(_ns: string | null, name: string, val: string): void {
    this.setAttribute(name, val);
  }

  getAttribute(name: string): string | null {
    if (name === "class") return this.attrs.get("class") ?? (this.className || null);
    if (name === "disabled") return this.disabled ? "" : (this.attrs.get("disabled") ?? null);
    if (name === "open") return this.open ? "" : (this.attrs.get("open") ?? null);
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "open") this.open = false;
    if (name === "checked") this.checked = false;
    if (name === "class") this.className = "";
  }

  click(): void {
    this.clickedCount += 1;
    if (this.onClickHook) this.onClickHook();
    if (this.disabled) return;
    if (
      this.tagName === "SUMMARY" &&
      this.parentNode instanceof MiniElement &&
      this.parentNode.tagName === "DETAILS"
    ) {
      this.parentNode.open = !this.parentNode.open;
      this.parentNode.dispatchEvent(createMiniEvent("toggle", { bubbles: false }));
    }
    this.dispatchEvent(createMiniEvent("click", { bubbles: true, cancelable: true }));
  }

  focus(): void {}
  blur(): void {}
  scrollIntoView(): void {}
  closest(selector: string): MiniElement | null {
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur instanceof MiniElement && matchesSimpleSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 320, bottom: 200, width: 320, height: 200, x: 0, y: 0 };
  }

  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (matchesSimpleSelector(child, selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  contains(other: MiniNode | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

function matchesSimpleSelector(el: MiniElement, selector: string): boolean {
  const attrMatch = selector.match(/^([a-zA-Z0-9_-]*)\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
  if (attrMatch) {
    const [, tag, attr, val] = attrMatch;
    if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
    const actual = el.getAttribute(attr);
    if (val === undefined) return actual !== null;
    return actual === val;
  }
  return el.tagName.toLowerCase() === selector.toLowerCase();
}

function createMiniEvent(type: string, init: Record<string, unknown> = {}): MiniEvent {
  const ev: MiniEvent = {
    type,
    target: null,
    currentTarget: null,
    bubbles: init.bubbles !== undefined ? Boolean(init.bubbles) : true,
    cancelable: init.cancelable !== undefined ? Boolean(init.cancelable) : true,
    defaultPrevented: false,
    propagationStopped: false,
    immediateStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
    stopImmediatePropagation() {
      this.immediateStopped = true;
      this.propagationStopped = true;
    },
    ...init,
  };
  return ev;
}

class MiniDoc extends MiniNode {
  documentElement: MiniElement;
  head: MiniElement;
  body: MiniElement;
  defaultView: Record<string, unknown>;
  activeElement: MiniNode | null = null;
  createdAnchors: MiniElement[] = [];

  constructor(win: Record<string, unknown>) {
    super(9, null as unknown as MiniDoc);
    this.ownerDocument = this;
    this.defaultView = win;
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): MiniElement {
    const el = new MiniElement(tag, this);
    if (tag.toLowerCase() === "a") this.createdAnchors.push(el);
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
  querySelector(selector: string): MiniElement | null {
    return this.documentElement.querySelector(selector);
  }
  querySelectorAll(selector: string): MiniElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

function getReactProps(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  return key ? ((el as unknown as Record<string, Record<string, unknown>>)[key] ?? {}) : {};
}

function clickButtonReact(el: MiniElement, extraEvent: Record<string, unknown> = {}): void {
  const props = getReactProps(el);
  if (typeof props.onClick === "function") {
    const ev = createMiniEvent("click", {
      bubbles: true,
      cancelable: true,
      target: el,
      currentTarget: el,
      ...extraEvent,
    });
    (ev as unknown as { nativeEvent: unknown }).nativeEvent = { ...extraEvent };
    act(() => {
      (props.onClick as (e: unknown) => void)(ev);
    });
    return;
  }
  act(() => {
    el.click();
  });
}

function keyDownReact(el: MiniElement, init: Record<string, unknown>) {
  const props = getReactProps(el);
  const ev = createMiniEvent("keydown", {
    bubbles: true,
    cancelable: true,
    target: el,
    currentTarget: el,
    isComposing: false,
    keyCode: 0,
    repeat: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...init,
  });
  (ev as unknown as { nativeEvent: Record<string, unknown> }).nativeEvent = {
    isComposing: Boolean(init.isComposing),
    keyCode: Number(init.keyCode ?? 0),
    repeat: Boolean(init.repeat),
    altKey: Boolean(init.altKey),
    ctrlKey: Boolean(init.ctrlKey),
    metaKey: Boolean(init.metaKey),
  };
  if (typeof props.onKeyDown === "function") {
    act(() => {
      (props.onKeyDown as (e: unknown) => void)(ev);
    });
  }
  return ev;
}

function setInputValueReact(el: MiniElement, nextValue: string): void {
  const props = getReactProps(el);
  el.value = nextValue;
  if (typeof props.onChange === "function") {
    act(() => {
      (props.onChange as (e: unknown) => void)({ target: el, currentTarget: el });
    });
  }
}

function blurInputReact(el: MiniElement): void {
  const props = getReactProps(el);
  if (typeof props.onBlur === "function") {
    act(() => {
      (props.onBlur as (e: unknown) => void)({ target: el, currentTarget: el });
    });
  }
}

function must<T>(val: T | null | undefined, label = "value"): T {
  if (val === null || val === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return val;
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  let setCalls = 0;
  let removeCalls = 0;
  let failSet = false;
  let failRemove = false;
  let corruptReadback = false;
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(k: string) {
      return map.has(k) ? (map.get(k) ?? null) : null;
    },
    setItem(k: string, v: string) {
      setCalls += 1;
      if (failSet) throw new Error("QuotaExceededError");
      if (corruptReadback) {
        corruptReadback = false;
        map.set(k, `${v}__tampered`);
      } else {
        map.set(k, v);
      }
    },
    removeItem(k: string) {
      removeCalls += 1;
      if (failRemove) throw new Error("RemoveFailedError");
      map.delete(k);
    },
    clear() {
      map.clear();
    },
    _map: map,
    getSetCalls: () => setCalls,
    resetCounts: () => {
      setCalls = 0;
      removeCalls = 0;
    },
    getRemoveCalls: () => removeCalls,
    setFailSet: (v: boolean) => {
      failSet = v;
    },
    setFailRemove: (v: boolean) => {
      failRemove = v;
    },
    setCorruptReadback: (v: boolean) => {
      corruptReadback = v;
    },
  };
}

class FakeFileReader {
  static instances: FakeFileReader[] = [];
  result: unknown = null;
  error: unknown = null;
  readyState = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;
  readStarted = false;
  lastFile: unknown = null;

  constructor() {
    FakeFileReader.instances.push(this);
  }
  readAsText(file: unknown) {
    this.readStarted = true;
    this.readyState = 1;
    this.lastFile = file;
  }
  abort() {
    this.aborted = true;
    this.readyState = 2;
    if (this.onabort) this.onabort();
  }
  emitLoad(result: unknown) {
    this.readyState = 2;
    this.result = result;
    if (this.onload) this.onload();
  }
  emitError() {
    this.readyState = 2;
    this.error = new Error("ReadError");
    if (this.onerror) this.onerror();
  }
  emitExternalAbort() {
    this.readyState = 2;
    if (this.onabort) this.onabort();
  }
}

describe("Issue #1310: Elastic Wave & Pitch Shift Studio", () => {
  let doc: MiniDoc;
  let host: MiniElement;
  let root: Root | null;
  let storage: ReturnType<typeof createMemoryStorage>;
  let winListeners: Map<string, EventListenerFn[]>;
  let createObjectURLSpy: ReturnType<typeof vi.fn>;
  let revokeObjectURLSpy: ReturnType<typeof vi.fn>;
  let origGlobals: Record<string, PropertyDescriptor | undefined>;

  const saveAndStub = (name: string, value: unknown) => {
    if (!(name in origGlobals)) {
      origGlobals[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    }
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    });
  };

  beforeEach(() => {
    origGlobals = {};
    FakeFileReader.instances = [];
    storage = createMemoryStorage();
    winListeners = new Map();
    const fakeWin: Record<string, unknown> = {
      addEventListener(type: string, fn: EventListenerFn) {
        const list = winListeners.get(type) ?? [];
        list.push(fn);
        winListeners.set(type, list);
      },
      removeEventListener(type: string, fn: EventListenerFn) {
        const list = winListeners.get(type);
        if (!list) return;
        const i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      Element: MiniElement,
      HTMLElement: MiniElement,
      HTMLIFrameElement: class {},
      ShadowRoot: class {},
      Node: MiniNode,
      Text: MiniText,
      Event: class {},
      CustomEvent: class {},
    };
    doc = new MiniDoc(fakeWin);
    host = doc.createElement("div");
    doc.body.appendChild(host);
    fakeWin.document = doc;

    createObjectURLSpy = vi.fn(() => "blob:https://shitateya.local/test-1310");
    revokeObjectURLSpy = vi.fn();

    saveAndStub("IS_REACT_ACT_ENVIRONMENT", true);
    saveAndStub("window", fakeWin);
    saveAndStub("document", doc);
    saveAndStub("localStorage", storage);
    saveAndStub("FileReader", FakeFileReader);
    saveAndStub("Element", MiniElement);
    saveAndStub("HTMLElement", MiniElement);
    saveAndStub("Node", MiniNode);
    saveAndStub("Text", MiniText);
    saveAndStub("Event", class {});
    saveAndStub("CustomEvent", class {});
    saveAndStub("HTMLInputElement", MiniElement);
    saveAndStub("HTMLTextAreaElement", MiniElement);
    saveAndStub("HTMLButtonElement", MiniElement);
    saveAndStub("HTMLSelectElement", MiniElement);
    saveAndStub("HTMLIFrameElement", class {});
    saveAndStub("ShadowRoot", class {});
    saveAndStub("SVGElement", MiniElement);
    saveAndStub("navigator", { userAgent: "MiniHarness", clipboard: undefined });
    saveAndStub(
      "URL",
      Object.assign(URL, {
        createObjectURL: createObjectURLSpy,
        revokeObjectURL: revokeObjectURLSpy,
      }),
    );
    elasticWavePitchActions.resetForTesting();
    root = null;
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    vi.useRealTimers();
    for (const [k, desc] of Object.entries(origGlobals)) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete (globalThis as Record<string, unknown>)[k];
    }
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  const mountStudio = (props: Record<string, unknown> = {}) => {
    root = createRoot(host as unknown as HTMLElement);
    act(() => {
      root?.render(
        createElement(
          StrictMode,
          null,
          createElement(ElasticWavePitchStudioPanel, {
            defaultOpen: true,
            scopeKey: "proj-a|track-1",
            ...props,
          }),
        ),
      );
    });
  };

  // -------------------------------------------------------------------------
  // Scenario 1 & 2: Engine presets, quantitative contracts, warp markers
  // -------------------------------------------------------------------------
  it("S1: 6種見本・ゼロ条件・非ゼロ定量契約・アルゴリズム差・クリッピング検出・非有限正規化", () => {
    expect(ELASTIC_PRESETS.map((p) => p.id)).toEqual([
      "narration_fit",
      "adr_lipsync",
      "bgm_transpose",
      "slowmo_cinematic",
      "fast_digest",
      "voice_character",
    ]);

    const adr = getElasticPreset("adr_lipsync");
    expect(adr.params.warpMarkers.length).toBeGreaterThanOrEqual(2);
    expect(
      getElasticPreset("slowmo_cinematic").params.transientSensitivityPct,
    ).toBeGreaterThanOrEqual(90);
    expect(getElasticPreset("voice_character").params.formantPreservePct).toBeGreaterThanOrEqual(
      95,
    );
    expect(getElasticPreset("bgm_transpose").params.pitchShiftSemitones).toBe(3);
    expect(getElasticPreset("fast_digest").params.timeStretchRatio).toBe(1.5);
    expect(getElasticPreset("narration_fit").params.timeStretchRatio).toBe(1.15);

    // Zero / identity condition
    const idParams = {
      ...createDefaultElasticParams(),
      timeStretchRatio: 1.0,
      pitchShiftSemitones: 0,
      fineCents: 0,
      dryWetPct: 100,
      warpMarkers: [],
    };
    const idRes = computeElasticComparison(idParams);
    expect(idRes.metrics.isIdentity).toBe(true);
    expect(idRes.metrics.outputDurationSec).toBeCloseTo(idParams.sourceDurationSec, 6);
    expect(idRes.metrics.pitchRatio).toBeCloseTo(1.0, 6);
    expect(idRes.metrics.totalCents).toBe(0);
    expect(idRes.metrics.shiftedRefFreqHz).toBeCloseTo(440, 6);
    expect(idRes.metrics.clippingRisk).toBe(false);

    // dryWetPct === 0 exact match
    const dryRes = computeElasticComparison({
      ...idParams,
      timeStretchRatio: 1.5,
      pitchShiftSemitones: 7,
      dryWetPct: 0,
    });
    expect(dryRes.maxWaveformDelta).toBe(0);

    // Non-zero quantitative contracts
    const fastRes = computeElasticComparison({
      ...idParams,
      timeStretchRatio: 1.5,
      dryWetPct: 100,
    });
    expect(fastRes.metrics.outputDurationSec).toBeCloseTo(idParams.sourceDurationSec / 1.5, 6);
    expect(fastRes.maxWaveformDelta).toBeGreaterThan(0.01);

    const octUp = computeElasticComparison({ ...idParams, pitchShiftSemitones: 12, fineCents: 0 });
    expect(octUp.metrics.pitchRatio).toBeCloseTo(2.0, 6);
    expect(octUp.metrics.shiftedRefFreqHz).toBeCloseTo(880.0, 6);
    expect(octUp.metrics.totalCents).toBe(1200);

    // Algorithm distinction (WSOLA vs Phase Vocoder Locked)
    const wsolaRes = computeElasticComparison({
      ...idParams,
      algorithm: "wsola",
      timeStretchRatio: 0.5,
      pitchShiftSemitones: 3,
      transientSensitivityPct: 80,
    });
    const pvRes = computeElasticComparison({
      ...idParams,
      algorithm: "phase_vocoder_locked",
      timeStretchRatio: 0.5,
      pitchShiftSemitones: 3,
      transientSensitivityPct: 80,
    });
    expect(wsolaRes.metrics.transientPreservationPct).not.toBe(
      pvRes.metrics.transientPreservationPct,
    );
    const algoWaveDiff = wsolaRes.processedEnvelope.some(
      (v, i) => Math.abs(v - pvRes.processedEnvelope[i]) > 0.005,
    );
    expect(algoWaveDiff).toBe(true);

    // Clipping risk fires under aggressive warp + high pitch + high dry/wet
    const clipRes = computeElasticComparison({
      ...idParams,
      algorithm: "phase_vocoder_locked",
      timeStretchRatio: 3.5,
      pitchShiftSemitones: 18,
      dryWetPct: 100,
    });
    expect(clipRes.metrics.clippingRisk).toBe(true);

    // Non-finite input validation rejects NaN/Infinity and clamps -0
    expect(validateElasticParams({ ...idParams, timeStretchRatio: Number.NaN }).ok).toBe(false);
    expect(
      validateElasticParams({ ...idParams, pitchShiftSemitones: Number.POSITIVE_INFINITY }).ok,
    ).toBe(false);
    expect(validateElasticParams({ ...idParams, fineCents: -0 }).ok).toBe(true);
    expect(
      Object.is(validateElasticParams({ ...idParams, fineCents: -0 }).value?.fineCents, 0),
    ).toBe(true);
  });

  it("S2: ワープマーカー 32点上限・暗黙原点(0,0)・最小間隔・交差/重複/ロック拒否・尺変更スナップ", () => {
    let p: ElasticWavePitchParams = {
      ...createDefaultElasticParams(),
      sourceDurationSec: 10,
      timeStretchRatio: 1.0,
      warpMarkers: [],
    };

    // Origin (0,0) divide-by-zero / zero-rate rejections
    expect(
      addWarpMarker(p, {
        id: "m0",
        sourceTimeSec: 2,
        targetTimeSec: 0,
        label: "zeroT",
        locked: false,
      }).ok,
    ).toBe(false);
    expect(
      addWarpMarker(p, {
        id: "m0",
        sourceTimeSec: 0,
        targetTimeSec: 2,
        label: "zeroS",
        locked: false,
      }).ok,
    ).toBe(false);
    expect(
      addWarpMarker(p, {
        id: "m0",
        sourceTimeSec: 0.0005,
        targetTimeSec: 1,
        label: "tinyS",
        locked: false,
      }).ok,
    ).toBe(false);

    // Valid adds
    const a1 = addWarpMarker(p, {
      id: "m1",
      sourceTimeSec: 2,
      targetTimeSec: 3,
      label: "A",
      locked: false,
    });
    expect(a1.ok).toBe(true);
    p = must(a1.value, "a1");
    const a2 = addWarpMarker(p, {
      id: "m2",
      sourceTimeSec: 6,
      targetTimeSec: 5,
      label: "B",
      locked: true,
    });
    expect(a2.ok).toBe(true);
    p = must(a2.value, "a2");

    // Duplicate & crossing rejections
    expect(
      addWarpMarker(p, {
        id: "m3",
        sourceTimeSec: 2,
        targetTimeSec: 4,
        label: "dupS",
        locked: false,
      }).ok,
    ).toBe(false);
    expect(
      addWarpMarker(p, {
        id: "m3",
        sourceTimeSec: 4,
        targetTimeSec: 3,
        label: "dupT",
        locked: false,
      }).ok,
    ).toBe(false);
    expect(
      addWarpMarker(p, {
        id: "m3",
        sourceTimeSec: 4,
        targetTimeSec: 6,
        label: "cross",
        locked: false,
      }).ok,
    ).toBe(false);
    expect(
      addWarpMarker(p, {
        id: "m3",
        sourceTimeSec: 11,
        targetTimeSec: 12,
        label: "oobS",
        locked: false,
      }).ok,
    ).toBe(false);
    expect(
      addWarpMarker(p, {
        id: "m3",
        sourceTimeSec: 8,
        targetTimeSec: 41,
        label: "oobT",
        locked: false,
      }).ok,
    ).toBe(false);

    // Locked guard
    expect(removeWarpMarker(p, "m2").ok).toBe(false);
    expect(moveWarpMarker(p, "m2", 7, 6).ok).toBe(false);
    const unlocked = toggleWarpMarkerLock(p, "m2");
    expect(unlocked.ok).toBe(true);
    expect(moveWarpMarker(must(unlocked.value, "unlocked"), "m2", 7, 6).ok).toBe(true);

    // Monotonic piecewise mapping and finite positive segment rates
    const segs = buildWarpSegments(p.warpMarkers, p.sourceDurationSec, p.timeStretchRatio);
    expect(segs.length).toBe(3);
    for (const seg of segs) {
      expect(Number.isFinite(seg.localSpeedRate)).toBe(true);
      expect(seg.localSpeedRate).toBeGreaterThan(0);
    }
    expect(mapSourceToTargetTime(0, p.warpMarkers, p.sourceDurationSec, p.timeStretchRatio)).toBe(
      0,
    );
    expect(
      mapSourceToTargetTime(2, p.warpMarkers, p.sourceDurationSec, p.timeStretchRatio),
    ).toBeCloseTo(3, 6);
    expect(
      mapSourceToTargetTime(6, p.warpMarkers, p.sourceDurationSec, p.timeStretchRatio),
    ).toBeCloseTo(5, 6);
    expect(
      evaluateLocalStretchRate(1, p.warpMarkers, p.sourceDurationSec, p.timeStretchRatio),
    ).toBeCloseTo(2 / 3, 6);
    expect(
      evaluateLocalStretchRate(4, p.warpMarkers, p.sourceDurationSec, p.timeStretchRatio),
    ).toBeCloseTo(4 / 2, 6);

    // Snap endpoint marker on sourceDurationSec resize
    const withEnd = addWarpMarker(p, {
      id: "end",
      sourceTimeSec: 10,
      targetTimeSec: 9,
      label: "End",
      locked: false,
    });
    expect(withEnd.ok).toBe(true);
    const resized = updateSourceDurationWithMarkers(must(withEnd.value, "withEnd"), 20);
    expect(resized.ok).toBe(true);
    expect(resized.value?.warpMarkers.at(-1)?.sourceTimeSec).toBe(20);
    expect(resized.value?.warpMarkers.at(-1)?.targetTimeSec).toBeCloseTo(18, 6);

    // Reject shrink that violates MIN_WARP_GAP_SEC
    const tightMarkers = [];
    let cur: ElasticWavePitchParams = {
      ...createDefaultElasticParams(),
      sourceDurationSec: 10,
      timeStretchRatio: 1.0,
      warpMarkers: [],
    };
    for (let i = 1; i <= ELASTIC_MAX_WARP_MARKERS; i++) {
      const r = addWarpMarker(cur, {
        id: `k${i}`,
        sourceTimeSec: i * 0.2,
        targetTimeSec: i * 0.2,
        label: `M${i}`,
        locked: false,
      });
      expect(r.ok).toBe(true);
      cur = must(r.value, "marker add");
      tightMarkers.push(must(cur.warpMarkers.at(-1), "last marker"));
    }
    expect(cur.warpMarkers.length).toBe(ELASTIC_MAX_WARP_MARKERS);
    // 33rd marker rejected
    expect(
      addWarpMarker(cur, {
        id: "k33",
        sourceTimeSec: 9,
        targetTimeSec: 9,
        label: "over",
        locked: false,
      }).ok,
    ).toBe(false);
    // Validate rejects gap < MIN_WARP_GAP_SEC
    expect(
      validateWarpMarkers(
        [
          { id: "a", sourceTimeSec: 1, targetTimeSec: 1, label: "a", locked: false },
          {
            id: "b",
            sourceTimeSec: 1 + MIN_WARP_GAP_SEC / 2,
            targetTimeSec: 2,
            label: "b",
            locked: false,
          },
        ],
        10,
        1,
      ).ok,
    ).toBe(false);
    expect(resetWarpMarkers(cur).warpMarkers.length).toBe(0);
  });

  // -------------------------------------------------------------------------
  // Scenario 3: Store, scope isolation, polluted keys, quarantine, 3-point rollback
  // -------------------------------------------------------------------------
  it("S3: スコープ分離・汚染キー安全・未ハイドレート保護・50段Undo/Redo・隔離＆解除・3点ロールバック", () => {
    // Scope key collision resistance
    expect(normalizeElasticScopeKey({ projectId: "a|b", trackId: "c" })).not.toBe(
      normalizeElasticScopeKey({ projectId: "a", trackId: "b|c" }),
    );
    expect(normalizeElasticScopeKey({})).toBe("__default__");

    // SSR / SecurityError unhydrated protection
    saveAndStub("localStorage", undefined);
    elasticWavePitchActions.resetForTesting();
    elasticWavePitchActions.hydrate("s1");
    const rNoStorage = elasticWavePitchActions.commitParams("s1", {
      ...createDefaultElasticParams(),
      pitchShiftSemitones: 4,
    });
    expect(rNoStorage.ok).toBe(false);
    saveAndStub("localStorage", storage);
    elasticWavePitchActions.resetForTesting();

    // Polluted keys never pollute Object.prototype
    for (const k of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "hasOwnProperty",
      "valueOf",
    ]) {
      const res = elasticWavePitchActions.commitParams(k, {
        ...createDefaultElasticParams(),
        fineCents: 10,
      });
      expect(res.ok).toBe(true);
    }
    expect(({} as Record<string, unknown>).fineCents).toBeUndefined();

    // 50-step Undo/Redo cap
    elasticWavePitchActions.resetForTesting();
    storage.clear();
    const base = createDefaultElasticParams();
    for (let i = 1; i <= MAX_ELASTIC_HISTORY + 5; i++) {
      const ok = elasticWavePitchActions.commitParams("hist", {
        ...base,
        fineCents: (i % 49) - 24,
      });
      expect(ok.ok).toBe(true);
    }
    let undos = 0;
    while (elasticWavePitchActions.undo("hist").ok) undos += 1;
    expect(undos).toBe(MAX_ELASTIC_HISTORY);

    // Per-scope quarantine preserves sibling & blocks quarantined write until explicit clear
    elasticWavePitchActions.resetForTesting();
    storage.clear();
    const seeded = JSON.stringify({
      version: 1,
      scopes: {
        badScope: { pitchShiftSemitones: "not-a-number" },
        goodScope: createDefaultElasticParams(),
      },
      __quarantined: {},
    });
    storage.setItem(ELASTIC_STORAGE_KEY, seeded);
    storage.resetCounts();
    elasticWavePitchActions.hydrate("badScope");
    expect(storage.getSetCalls()).toBe(0); // Read-only hydration!
    const badSnap = elasticWavePitchActions.getSnapshot("badScope");
    expect(badSnap.quarantined).toBe(true);
    expect(badSnap.recoveryNotice).toBeTruthy();

    // Write blocked on quarantined scope
    expect(
      elasticWavePitchActions.commitParams("badScope", { ...base, pitchShiftSemitones: 2 }).ok,
    ).toBe(false);

    // Healthy sibling writes while preserving __quarantined
    expect(
      elasticWavePitchActions.commitParams("goodScope", { ...base, pitchShiftSemitones: 5 }).ok,
    ).toBe(true);
    const afterSibling = JSON.parse(storage.getItem(ELASTIC_STORAGE_KEY) || "{}");
    expect(afterSibling.__quarantined?.badScope).toBeDefined();

    // Top-level corruption + failed clear rolls back all 3 points keeping raw corrupted bytes!
    elasticWavePitchActions.resetForTesting();
    const rawCorrupt = "{broken-top-level-json";
    storage.setItem(ELASTIC_STORAGE_KEY, rawCorrupt);
    elasticWavePitchActions.hydrate("s1");
    expect(elasticWavePitchActions.getSnapshot("s1").readOnlyCacheCorrupted).toBe(true);
    storage.setFailSet(true);
    const clearFail = elasticWavePitchActions.clearTopLevelCorruption("s1");
    expect(clearFail.ok).toBe(false);
    expect(storage.getItem(ELASTIC_STORAGE_KEY)).toBe(rawCorrupt);
    expect(elasticWavePitchActions.getSnapshot("s1").readOnlyCacheCorrupted).toBe(true);
    storage.setFailSet(false);
    const clearOk = elasticWavePitchActions.clearTopLevelCorruption("s1");
    expect(clearOk.ok).toBe(true);
    expect(elasticWavePitchActions.getSnapshot("s1").readOnlyCacheCorrupted).toBe(false);

    // Normal write rollback on readback mismatch
    storage.setCorruptReadback(true);
    const prevRaw = storage.getItem(ELASTIC_STORAGE_KEY);
    const prevSnap = elasticWavePitchActions.getSnapshot("s1");
    const rbRes = elasticWavePitchActions.commitParams("s1", { ...base, pitchShiftSemitones: 9 });
    expect(rbRes.ok).toBe(false);
    expect(storage.getItem(ELASTIC_STORAGE_KEY)).toBe(prevRaw);
    expect(elasticWavePitchActions.getSnapshot("s1").params.pitchShiftSemitones).toBe(
      prevSnap.params.pitchShiftSemitones,
    );
    storage.setCorruptReadback(false);

    // Polluted keys roundtrip across resetForTesting() -> hydrate()
    elasticWavePitchActions.resetForTesting();
    storage.clear();
    const pollutedKeys = [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "hasOwnProperty",
      "valueOf",
    ];
    for (const k of pollutedKeys) {
      const ok = elasticWavePitchActions.commitParams(k, { ...base, fineCents: 12 });
      expect(ok.ok).toBe(true);
    }
    expect(({} as Record<string, unknown>).fineCents).toBeUndefined();
    elasticWavePitchActions.resetForTesting();
    elasticWavePitchActions.hydrate("__proto__");
    for (const k of pollutedKeys) {
      expect(elasticWavePitchActions.getSnapshot(k).params.fineCents).toBe(12);
    }

    // Rollback when prevRaw === null removes the key completely
    elasticWavePitchActions.resetForTesting();
    storage.clear();
    storage.setFailSet(true);
    const nullRb = elasticWavePitchActions.commitParams("newScope", { ...base, fineCents: 7 });
    expect(nullRb.ok).toBe(false);
    expect(storage.getItem(ELASTIC_STORAGE_KEY)).toBeNull();
    expect(elasticWavePitchActions.getSnapshot("newScope").params.fineCents).toBe(0);
    storage.setFailSet(false);

    // undo / redo / clearScopeQuarantine failure 3-point rollback
    elasticWavePitchActions.resetForTesting();
    storage.clear();
    expect(elasticWavePitchActions.commitParams("ur", { ...base, fineCents: 5 }).ok).toBe(true);
    const beforeUndoRaw = storage.getItem(ELASTIC_STORAGE_KEY);
    storage.setFailSet(true);
    expect(elasticWavePitchActions.undo("ur").ok).toBe(false);
    expect(elasticWavePitchActions.getSnapshot("ur").params.fineCents).toBe(5);
    expect(storage.getItem(ELASTIC_STORAGE_KEY)).toBe(beforeUndoRaw);
    storage.setFailSet(false);
    expect(elasticWavePitchActions.undo("ur").ok).toBe(true);
    const beforeRedoRaw = storage.getItem(ELASTIC_STORAGE_KEY);
    storage.setFailSet(true);
    expect(elasticWavePitchActions.redo("ur").ok).toBe(false);
    expect(elasticWavePitchActions.getSnapshot("ur").params.fineCents).toBe(0);
    expect(storage.getItem(ELASTIC_STORAGE_KEY)).toBe(beforeRedoRaw);
    storage.setFailSet(false);

    // clearScopeQuarantine failure rollback keeps __quarantined intact
    elasticWavePitchActions.resetForTesting();
    storage.clear();
    const qSeed = JSON.stringify({
      version: 1,
      scopes: { badQ: { pitchShiftSemitones: "bad" }, goodQ: base },
      __quarantined: {},
    });
    storage.setItem(ELASTIC_STORAGE_KEY, qSeed);
    elasticWavePitchActions.hydrate("badQ");
    storage.setFailSet(true);
    expect(elasticWavePitchActions.clearScopeQuarantine("badQ").ok).toBe(false);
    expect(elasticWavePitchActions.getSnapshot("badQ").quarantined).toBe(true);
    expect(storage.getItem(ELASTIC_STORAGE_KEY)).toBe(qSeed);
    storage.setFailSet(false);

    // Combined storage limit enforcement (> 4 MiB rejected on BOTH load AND pre-write including __quarantined)
    expect(MAX_ELASTIC_STORAGE_BYTES).toBe(4_194_304);
    elasticWavePitchActions.resetForTesting();
    storage.clear();
    const overCombined = JSON.stringify({
      version: 1,
      scopes: {},
      __quarantined: { pad: "x".repeat(MAX_ELASTIC_STORAGE_BYTES) },
    });
    storage.setItem(ELASTIC_STORAGE_KEY, overCombined);
    elasticWavePitchActions.hydrate("s1");
    expect(elasticWavePitchActions.getSnapshot("s1").readOnlyCacheCorrupted).toBe(true);

    // Pre-write combined limit rollback when __quarantined pushes serialized payload over 4 MiB
    elasticWavePitchActions.resetForTesting();
    storage.clear();
    const nearLimitPayload = JSON.stringify({
      version: 1,
      scopes: { okScope: base },
      __quarantined: { pad: "y".repeat(MAX_ELASTIC_STORAGE_BYTES - 420) },
    });
    storage.setItem(ELASTIC_STORAGE_KEY, nearLimitPayload);
    elasticWavePitchActions.hydrate("okScope");
    expect(elasticWavePitchActions.getSnapshot("okScope").readOnlyCacheCorrupted).toBe(false);
    const overWriteRes = elasticWavePitchActions.commitParams("extraScopeWithLongName", {
      ...base,
      warpMarkers: [
        {
          id: "m1",
          sourceTimeSec: 1,
          targetTimeSec: 1,
          label: "あいうえおかきくけこさしすせそ",
          locked: false,
        },
      ],
    });
    expect(overWriteRes.ok).toBe(false);
    expect(storage.getItem(ELASTIC_STORAGE_KEY)).toBe(nearLimitPayload);
  });

  // -------------------------------------------------------------------------
  // Scenario 4: Strict JSON scanner, roundtrip, CSV/MD/SVG sanitization
  // -------------------------------------------------------------------------
  it("S4: 厳格 JSON 境界（1 MiB / 10,000 nodes / depth 16）・CSV/MD/SVG 無害化", () => {
    const p = getElasticPreset("adr_lipsync").params;
    const json = exportElasticPackJson(p, "proj-x");
    expect(json).toContain(ELASTIC_SIMULATION_LABEL);
    expect(json).toContain(ELASTIC_PACK_FORMAT);
    const parsed = validateElasticPackJson(json);
    expect(parsed.ok).toBe(true);
    expect(parsed.value?.warpMarkers.length).toBe(p.warpMarkers.length);

    // Leading BOM / trailing token / duplicate key / polluted key / lone surrogate / leading zero
    expect(scanStrictJson(`\uFEFF${json}`).ok).toBe(false);
    expect(scanStrictJson(`${json} {}`).ok).toBe(false);
    expect(scanStrictJson('{"a":1,"a":2}').ok).toBe(false);
    expect(scanStrictJson('{"__pr\\u006fto__":{}}').ok).toBe(false);
    expect(scanStrictJson('{"a":"\\uD800"}').ok).toBe(false);
    expect(scanStrictJson('{"a":01}').ok).toBe(false);
    expect(scanStrictJson('{"a\\nb":1}').ok).toBe(false);
    expect(scanStrictJson('{"a\\tb":1}').ok).toBe(false);
    expect(scanStrictJson('{"a\\rb":1}').ok).toBe(false);
    expect(scanStrictJson('{"a\\u0085b":1}').ok).toBe(false);
    expect(scanStrictJson('{"a\\uFEFFb":1}').ok).toBe(false);
    expect(scanStrictJson('{"a":1e999}').ok).toBe(false);

    // Exact depth 16 accept / 17 reject
    const depth16 = `${"[".repeat(16)}1${"]".repeat(16)}`;
    const depth17 = `${"[".repeat(17)}1${"]".repeat(17)}`;
    expect(scanStrictJson(depth16, { maxDepth: 16 }).ok).toBe(true);
    expect(scanStrictJson(depth17, { maxDepth: 16 }).ok).toBe(false);

    // Exact 10,000 nodes accept / 10,001 reject (array container = 1 + N primitives)
    const nodes10k = `[${Array(MAX_ELASTIC_PACK_NODES - 1)
      .fill("0")
      .join(",")}]`;
    const nodes10k1 = `[${Array(MAX_ELASTIC_PACK_NODES).fill("0").join(",")}]`;
    expect(scanStrictJson(nodes10k, { maxNodes: MAX_ELASTIC_PACK_NODES }).ok).toBe(true);
    expect(scanStrictJson(nodes10k1, { maxNodes: MAX_ELASTIC_PACK_NODES }).ok).toBe(false);

    // Exact 1,048,576 B UTF-8 accept / 1,048,577 B reject
    const padOk = "a".repeat(MAX_ELASTIC_PACK_BYTES - 2);
    const padOver = "a".repeat(MAX_ELASTIC_PACK_BYTES - 1);
    expect(scanStrictJson(`"${padOk}"`, { maxBytes: MAX_ELASTIC_PACK_BYTES }).ok).toBe(true);
    expect(scanStrictJson(`"${padOver}"`, { maxBytes: MAX_ELASTIC_PACK_BYTES }).ok).toBe(false);

    // CSV: single BOM, invisible formula prefix, pure negative kept, path stripping preserving URL & v1.0
    const csv = exportElasticReportCsv(p, computeElasticComparison(p), "proj-x");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1).includes("\uFEFF")).toBe(false);
    expect(sanitizeCsvCell("\u3000\u200B=SUM(A1)")).toMatch(/^"'/);
    expect(sanitizeCsvCell("\u200B\tfoo")).toMatch(/^"'/);
    expect(sanitizeCsvCell("\u00A0\rfoo")).toMatch(/^"'/);
    expect(sanitizeCsvCell("-12.5")).toBe("-12.5");
    expect(sanitizeCsvCell("-12+SUM(A1)")).toMatch(/^"'/);
    expect(stripLocalAbsolutePaths("https://example.com/a /Users/alice/test.wav v1.0 1/2")).toBe(
      "https://example.com/a [ローカルパス除外] v1.0 1/2",
    );

    // Markdown: invisible-char dangerous scheme blocked, single-pass escape, non-finite dash
    const mdSan = sanitizeMarkdownText("java\uFEFFscript:alert(1) /Users/bob/x.wav *a* [b](c) `d`");
    expect(mdSan.toLowerCase()).not.toContain("javascript:");
    expect(mdSan).not.toContain("/Users/bob");
    const md = exportElasticReportMarkdown(p, computeElasticComparison(p), "proj-x");
    expect(md).toContain(ELASTIC_SIMULATION_LABEL);
    expect(md).not.toContain("NaN");
    expect(md).not.toContain("Infinity");

    // SVG: HEX resolved, zero var(--...), zero external refs, finite positive viewBox
    const svg = exportElasticReportSvg(p, computeElasticComparison(p), "proj-x", "dark");
    expect(svg).toContain("<svg");
    expect(svg).not.toContain("var(--");
    expect(svg).not.toContain("xlink:href");
    expect(svg).not.toContain("<script");
    expect(svg).toMatch(/viewBox="0 0 [1-9]\d* [1-9]\d*"/);
  });

  // -------------------------------------------------------------------------
  // Scenario 5: Real React 19 + StrictMode DOM verification
  // -------------------------------------------------------------------------
  it("S5: 本物DOM — LIFO Escape・単一role=alert/status排他・FileReader・確認モーダル2連打防止・blob検証・キーボード防御・統合初期setItem 0回", () => {
    // 1. AudioSpatialPitchPanel integration: collapsed initial render MUST call localStorage.setItem 0 times even with corrupted data
    storage.setItem(ELASTIC_STORAGE_KEY, "{broken-json");
    storage.resetCounts();
    const chain = createDefaultFairlightChain();
    root = createRoot(host as unknown as HTMLElement);
    act(() => {
      root?.render(
        createElement(
          StrictMode,
          null,
          createElement(AudioSpatialPitchPanel, {
            chain,
            durationMs: 10_000,
            defaultOpen: false,
            trackScopeKey: "track-int-1",
            onChangeChain: () => {},
          }),
        ),
      );
    });
    expect(storage.getSetCalls()).toBe(0);
    const ewDetails = doc.querySelector('[data-testid="elastic-wave-pitch-panel"]');
    expect(ewDetails).not.toBeNull();
    expect(ewDetails?.getAttribute("data-panel-open")).toBe("false");
    // Recovery notice visible even when collapsed, single role="alert", NOT hidden inside closed elastic <details>
    const alertEl = must(doc.querySelector('[data-testid="elastic-feedback-alert"]'));
    expect(doc.querySelectorAll('[role="alert"]').length).toBe(1);
    expect(ewDetails?.tagName).toBe("DIV");
    expect(alertEl.parentNode).toBe(ewDetails);
    // Clear corruption confirm modal stays open & reachable even while studio is collapsed
    clickButtonReact(must(doc.querySelector('[data-testid="elastic-clear-corruption-btn"]')));
    expect(doc.querySelector('[data-testid="elastic-confirm-modal"]')).not.toBeNull();
    clickButtonReact(must(doc.querySelector('[data-testid="elastic-confirm-cancel-btn"]')));
    expect(doc.querySelector('[data-testid="elastic-confirm-modal"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    act(() => {
      root?.unmount();
    });
    root = null;

    // 2. Mount expanded panel with clean storage
    storage.clear();
    elasticWavePitchActions.resetForTesting();
    mountStudio({ scopeKey: "dom-scope-1" });
    expect(doc.querySelector('[data-testid="elastic-wave-compare-svg"]')).not.toBeNull();
    expect(doc.querySelector('[data-testid="elastic-harmonic-shift-svg"]')).not.toBeNull();
    expect(winListeners.get("keydown")?.length ?? 0).toBe(0);

    // 3. Keyboard guard on buttons (IME / keyCode 229 / repeat / alt / ctrl / meta)
    const presetBtn = must(doc.querySelector('[data-testid="elastic-preset-fast_digest"]'));
    for (const bad of [
      { key: "Enter", isComposing: true },
      { key: " ", keyCode: 229 },
      { key: "Enter", repeat: true },
      { key: "Enter", altKey: true },
      { key: " ", ctrlKey: true },
      { key: "Enter", metaKey: true },
    ]) {
      const ev = keyDownReact(presetBtn, bad);
      expect(ev.defaultPrevented).toBe(true);
    }
    const ctrlS = keyDownReact(presetBtn, { key: "s", ctrlKey: true });
    expect(ctrlS.defaultPrevented).toBe(false);
    const alt1 = keyDownReact(presetBtn, { key: "1", altKey: true });
    expect(alt1.defaultPrevented).toBe(false);

    // Text input Escape clears invalid draft without closing panel
    const stretchInput = must(doc.querySelector('[data-testid="elastic-stretch-input"]'));
    setInputValueReact(stretchInput, "NaN");
    expect(doc.querySelectorAll('[role="alert"]').length).toBe(1);
    expect(stretchInput.getAttribute("aria-invalid")).toBe("true");
    keyDownReact(stretchInput, { key: "Escape" });
    expect(
      doc
        .querySelector('[data-testid="elastic-wave-pitch-panel"]')
        ?.getAttribute("data-panel-open"),
    ).toBe("true");
    blurInputReact(stretchInput);
    expect(stretchInput.getAttribute("aria-invalid")).toBeNull();
    expect(doc.querySelectorAll('[role="alert"]').length).toBe(0);

    // Same-preset re-click clears stale invalid draft & aria-invalid even on no-op commit
    setInputValueReact(stretchInput, "NaN");
    expect(stretchInput.getAttribute("aria-invalid")).toBe("true");
    expect(doc.querySelectorAll('[role="alert"]').length).toBe(1);
    clickButtonReact(must(doc.querySelector('[data-testid="elastic-preset-narration_fit"]')));
    expect(stretchInput.getAttribute("aria-invalid")).toBeNull();
    expect(doc.querySelectorAll('[role="alert"]').length).toBe(0);

    // 4. Info feedback switches exclusively to role="status" (zero role="alert")
    const jsonExportBtn = must(doc.querySelector('[data-testid="elastic-export-json-btn"]'));
    clickButtonReact(jsonExportBtn);
    expect(doc.querySelectorAll('[role="alert"]').length).toBe(0);
    expect(doc.querySelectorAll('[role="status"]').length).toBe(1);

    // 5. FileReader: abort active BEFORE 0B/oversize check, self-abort silent, external abort error, late load ignored
    const fileInput = must(doc.querySelector('[data-testid="elastic-import-file-input"]'));
    const triggerFile = (file: { name: string; size: number }) => {
      const props = getReactProps(fileInput);
      fileInput.files = [file];
      act(() => {
        (props.onChange as (e: unknown) => void)({ target: fileInput, currentTarget: fileInput });
      });
    };
    triggerFile({ name: "a.json", size: 100 });
    expect(FakeFileReader.instances.length).toBe(1);
    const r1 = FakeFileReader.instances[0];
    // Oversize file MUST abort r1 BEFORE rejecting!
    triggerFile({ name: "big.json", size: MAX_ELASTIC_PACK_BYTES + 1 });
    expect(r1.aborted).toBe(true);
    expect(doc.querySelectorAll('[role="alert"]').length).toBe(1);
    // Late load on r1 is ignored
    const validJson = exportElasticPackJson(
      getElasticPreset("bgm_transpose").params,
      "dom-scope-1",
    );
    act(() => {
      r1.emitLoad(validJson);
    });
    expect(doc.querySelector('[data-testid="elastic-confirm-modal"]')).toBeNull();

    // External abort surfaces error
    triggerFile({ name: "b.json", size: 100 });
    const r2 = FakeFileReader.instances[1];
    act(() => {
      r2.emitExternalAbort();
    });
    expect(doc.querySelectorAll('[role="alert"]').length).toBe(1);

    // BOM-only / empty text rejected
    triggerFile({ name: "c.json", size: 3 });
    const r3 = FakeFileReader.instances[2];
    act(() => {
      r3.emitLoad("\uFEFF");
    });
    expect(doc.querySelectorAll('[role="alert"]').length).toBe(1);

    // 6. Confirm modal: LIFO Escape, Cancel leaves unchanged, reopen + double-click Confirm executes ONCE
    const importTextarea = must(doc.querySelector('[data-testid="elastic-import-json-textarea"]'));
    const importBtn = must(doc.querySelector('[data-testid="elastic-import-json-btn"]'));
    setInputValueReact(importTextarea, validJson);
    clickButtonReact(importBtn);
    expect(doc.querySelector('[data-testid="elastic-confirm-modal"]')).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // LIFO Escape: register an outer modal, top Escape closes inner only? Actually we register ours while open; push an outer BEFORE? No, push inner AFTER to test LIFO stack ordering:
    let outerHit = false;
    const unregInnerTest = registerModalEscapeHandler(() => {
      outerHit = true;
    });
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(outerHit).toBe(true);
    unregInnerTest();
    // Next Escape closes our confirm modal!
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(doc.querySelector('[data-testid="elastic-confirm-modal"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(elasticWavePitchActions.getSnapshot("dom-scope-1").params.pitchShiftSemitones).toBe(0);

    // Reopen and double-click Confirm with two distinct nativeEvents -> single commit (WeakSet)
    clickButtonReact(importBtn);
    const confirmBtn = must(doc.querySelector('[data-testid="elastic-confirm-ok-btn"]'));
    clickButtonReact(confirmBtn, { timeStamp: 1 });
    // Even if clicked again synchronously with distinct nativeEvent object before unmount
    clickButtonReact(confirmBtn, { timeStamp: 2 });
    expect(doc.querySelector('[data-testid="elastic-confirm-modal"]')).toBeNull();
    expect(elasticWavePitchActions.getSnapshot("dom-scope-1").params.pitchShiftSemitones).toBe(3);

    // 7. blob: URL 3-point validation & try/finally cleanup
    createObjectURLSpy.mockReturnValueOnce("javascript:alert(1)");
    clickButtonReact(must(doc.querySelector('[data-testid="elastic-export-csv-btn"]')));
    expect(doc.querySelectorAll('[role="alert"]').length).toBe(1);
    expect(doc.querySelectorAll('[role="status"]').length).toBe(0);

    createObjectURLSpy.mockReturnValueOnce("blob:https://shitateya.local/ok-svg");
    clickButtonReact(must(doc.querySelector('[data-testid="elastic-export-svg-btn"]')));
    expect(doc.querySelectorAll('[role="status"]').length).toBe(1);
    expect(doc.createdAnchors.every((a) => a.parentNode === null)).toBe(true);

    // 0B file MUST also abort an in-flight reader BEFORE rejecting!
    triggerFile({ name: "in-flight.json", size: 100 });
    const r0 = FakeFileReader.instances[FakeFileReader.instances.length - 1];
    triggerFile({ name: "empty.json", size: 0 });
    expect(r0.aborted).toBe(true);
    expect(doc.querySelectorAll('[role="alert"]').length).toBe(1);

    // Confirm modal auto-close on collapse, scope change, and disabled
    clickButtonReact(importBtn);
    expect(doc.querySelector('[data-testid="elastic-confirm-modal"]')).not.toBeNull();
    const summaryToggle = must(doc.querySelector('[data-testid="elastic-wave-pitch-summary"]'));
    clickButtonReact(summaryToggle);
    expect(doc.querySelector('[data-testid="elastic-confirm-modal"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    clickButtonReact(summaryToggle);
    setInputValueReact(
      must(doc.querySelector('[data-testid="elastic-import-json-textarea"]')),
      validJson,
    );
    clickButtonReact(must(doc.querySelector('[data-testid="elastic-import-json-btn"]')));
    expect(doc.querySelector('[data-testid="elastic-confirm-modal"]')).not.toBeNull();
    act(() => {
      root?.render(
        createElement(
          StrictMode,
          null,
          createElement(ElasticWavePitchStudioPanel, {
            defaultOpen: true,
            scopeKey: "dom-scope-2",
          }),
        ),
      );
    });
    expect(doc.querySelector('[data-testid="elastic-confirm-modal"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    setInputValueReact(
      must(doc.querySelector('[data-testid="elastic-import-json-textarea"]')),
      validJson,
    );
    clickButtonReact(must(doc.querySelector('[data-testid="elastic-import-json-btn"]')));
    expect(doc.querySelector('[data-testid="elastic-confirm-modal"]')).not.toBeNull();
    act(() => {
      root?.render(
        createElement(
          StrictMode,
          null,
          createElement(ElasticWavePitchStudioPanel, {
            defaultOpen: true,
            scopeKey: "dom-scope-2",
            disabled: true,
          }),
        ),
      );
    });
    expect(doc.querySelector('[data-testid="elastic-confirm-modal"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Unmount cleans up any active URL timers / handlers
    act(() => {
      root?.unmount();
    });
    root = null;
    expect(revokeObjectURLSpy).toHaveBeenCalled();
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });
});
