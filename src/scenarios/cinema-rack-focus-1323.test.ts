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
import type { StudioStateController } from "../app/useStudioState";
import { CinemaRackFocusStudioPanel } from "../features/timeline/CinemaRackFocusStudioPanel";
import {
  addFocusKeyframe,
  CINEMA_RACK_FOCUS_PACK_SCHEMA,
  CINEMA_RACK_FOCUS_PACK_VERSION,
  CINEMA_RACK_FOCUS_PRESETS,
  CSV_UTF8_BOM,
  computeCircleOfConfusionMm,
  createDefaultCinemaRackFocusSettings,
  deleteFocusKeyframe,
  evaluateCinemaOptics,
  exportCinemaRackFocusCsv,
  exportCinemaRackFocusMarkdown,
  exportCinemaRackFocusPackJson,
  exportCinemaRackFocusSvg,
  FORBIDDEN_JSON_KEYS,
  formatDistanceM,
  interpolateFocusAtPlayhead,
  MAX_FOCUS_KEYFRAMES,
  MAX_PACK_JSON_BYTES,
  MAX_PACK_JSON_NODES,
  MAX_STORAGE_JSON_BYTES,
  PACK_JSON_LIMITS,
  parseCinemaRackFocusPackJson,
  STORAGE_JSON_LIMITS,
  sanitizeCsvCell,
  sanitizeMarkdownCell,
  scanStrictJsonText,
  stripLocalAbsolutePaths,
  updateFocusKeyframe,
  validateKeyframeLabel,
} from "../features/timeline/cinemaRackFocusEngine";
import {
  CINEMA_RACK_FOCUS_STORAGE_KEY,
  CINEMA_RACK_FOCUS_STORAGE_SCHEMA,
  CINEMA_RACK_FOCUS_STORAGE_VERSION,
  cinemaRackFocusStore,
  MAX_CINEMA_RACK_FOCUS_HISTORY,
  makeCinemaRackFocusScopeKey,
} from "../features/timeline/cinemaRackFocusStore";
import { DepthCameraPanel } from "../features/timeline/DepthCameraPanel";

const ROOT = resolve(__dirname, "../..");

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  failSetItem = false;
  failReadbackMismatch = false;
  private readbackMismatchPending = false;
  failGetItem = false;
  getItemCalls = 0;
  setItemCalls = 0;
  removeItemCalls = 0;

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  resetCounters(): void {
    this.getItemCalls = 0;
    this.setItemCalls = 0;
    this.removeItemCalls = 0;
  }
  getItem(key: string): string | null {
    this.getItemCalls += 1;
    if (this.failGetItem) throw new Error("getItem failed");
    const val = this.map.get(key) ?? null;
    if (this.readbackMismatchPending && val !== null) {
      this.readbackMismatchPending = false;
      return `${val}__mismatch`;
    }
    return val;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.removeItemCalls += 1;
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.setItemCalls += 1;
    if (this.failSetItem) throw new Error("QuotaExceededError");
    this.map.set(key, value);
    if (this.failReadbackMismatch) {
      this.readbackMismatchPending = true;
    }
  }
  peek(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  seed(key: string, value: string): void {
    this.map.set(key, value);
  }
}

class MiniNode {
  nodeType = 1;
  nodeName = "#node";
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDoc | null = null;
  private listeners = new Map<string, Set<(ev: unknown) => void>>();

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx === -1) return this.appendChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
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
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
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
  attachEvent(): void {}
  detachEvent(): void {}
  dispatchEvent(ev: {
    type: string;
    bubbles?: boolean;
    cancelable?: boolean;
    target?: unknown;
    currentTarget?: unknown;
    defaultPrevented?: boolean;
    preventDefault?: () => void;
    stopPropagation?: () => void;
    [k: string]: unknown;
  }): boolean {
    if (!ev.target) ev.target = this;
    if (typeof ev.preventDefault !== "function") {
      ev.defaultPrevented = false;
      ev.preventDefault = () => {
        ev.defaultPrevented = true;
      };
    }
    if (typeof ev.stopPropagation !== "function") {
      ev.stopPropagation = () => {};
    }
    let cur: MiniNode | null = this;
    while (cur) {
      ev.currentTarget = cur;
      const set = cur.listeners.get(ev.type);
      if (set) {
        for (const fn of Array.from(set)) {
          fn(ev);
        }
      }
      if (!ev.bubbles) break;
      cur = cur.parentNode;
    }
    return true;
  }
  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(val: string) {
    this.childNodes = [];
    if (val && this.ownerDocument) {
      this.appendChild(this.ownerDocument.createTextNode(val));
    }
  }
}

class MiniText extends MiniNode {
  override nodeType = 3;
  override nodeName = "#text";
  data: string;
  constructor(text: string, doc: MiniDoc) {
    super();
    this.data = text;
    this.ownerDocument = doc;
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(val: string) {
    this.data = val;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(val: string) {
    this.data = String(val ?? "");
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  defaultValue = "";
  checked = false;
  defaultChecked = false;
  selected = false;
  defaultSelected = false;
  disabled = false;
  files: File[] | null = null;
  href = "";
  download = "";
  oninput: unknown = null;
  onchange: unknown = null;
  clickedCount = 0;

  get options(): MiniElement[] {
    return this.childNodes.filter(
      (n): n is MiniElement => n instanceof MiniElement && n.tagName === "OPTION",
    );
  }
  get selectedOptions(): MiniElement[] {
    return this.options.filter((opt) => opt.selected);
  }

  constructor(tag: string, doc: MiniDoc) {
    super();
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.ownerDocument = doc;
  }
  setAttribute(name: string, val: string): void {
    const str = String(val);
    this.attributes.set(name, str);
    if (name === "value") this.value = str;
    if (name === "disabled") this.disabled = true;
    if (name === "href") this.href = str;
    if (name === "download") this.download = str;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  get id(): string {
    return this.attributes.get("id") ?? "";
  }
  set id(v: string) {
    this.attributes.set("id", v);
  }
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(v: string) {
    this.attributes.set("class", v);
  }
  get type(): string {
    return this.attributes.get("type") ?? "";
  }
  set type(v: string) {
    this.attributes.set("type", v);
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
    this.dispatchEvent({ type: "blur", bubbles: false, target: this });
    this.dispatchEvent({ type: "focusout", bubbles: true, target: this });
  }
  click(): void {
    this.clickedCount += 1;
    this.dispatchEvent({ type: "click", bubbles: true, cancelable: true, target: this });
  }
  contains(other: MiniNode | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  matches(selector: string): boolean {
    if (selector.startsWith("[") && selector.endsWith("]")) {
      const inner = selector.slice(1, -1);
      const eq = inner.indexOf("=");
      if (eq === -1) return this.attributes.has(inner);
      const k = inner.slice(0, eq);
      const v = inner.slice(eq + 1).replace(/^"|"$/g, "");
      return this.attributes.get(k) === v;
    }
    return this.tagName === selector.toUpperCase();
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (child.matches(selector)) out.push(child);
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
}

class MiniDoc extends MiniNode {
  override nodeType = 9;
  override nodeName = "#document";
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: Record<string, unknown> | null = null;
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
  createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }
  querySelector(sel: string): MiniElement | null {
    return this.body.querySelector(sel);
  }
  querySelectorAll(sel: string): MiniElement[] {
    return this.body.querySelectorAll(sel);
  }
}

class FakeShadowRoot {}
class FakeIFrameElement {}

interface FakeReaderInstance {
  onload: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  onabort: ((ev?: unknown) => void) | null;
  result: string | ArrayBuffer | null;
  aborted: boolean;
  readAsText: (file: File, encoding?: string) => void;
  abort: () => void;
  triggerLoad: (result: string | ArrayBuffer | null) => void;
  triggerExternalAbort: () => void;
}

function installDomEnv(storage: Storage | null) {
  const doc = new MiniDoc();
  const winAddEventListener = vi.fn();
  const win = {
    localStorage: storage ?? undefined,
    document: doc,
    addEventListener: winAddEventListener,
    removeEventListener: vi.fn(),
    HTMLElement: MiniElement,
    HTMLIFrameElement: FakeIFrameElement,
    Element: MiniElement,
    Node: MiniNode,
    SVGElement: MiniElement,
    Text: MiniText,
    ShadowRoot: FakeShadowRoot,
    Event: class FakeEvent {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
  };
  doc.defaultView = win;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("HTMLElement", MiniElement);
  vi.stubGlobal("HTMLIFrameElement", FakeIFrameElement);
  vi.stubGlobal("Element", MiniElement);
  vi.stubGlobal("Node", MiniNode);
  vi.stubGlobal("SVGElement", MiniElement);
  vi.stubGlobal("Text", MiniText);
  vi.stubGlobal("ShadowRoot", FakeShadowRoot);
  vi.stubGlobal("localStorage", storage ?? undefined);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return { doc, win, winAddEventListener };
}

function installFakeFileReader() {
  const readers: FakeReaderInstance[] = [];
  const events: string[] = [];
  class FakeFileReader implements FakeReaderInstance {
    onload: ((ev?: unknown) => void) | null = null;
    onerror: ((ev?: unknown) => void) | null = null;
    onabort: ((ev?: unknown) => void) | null = null;
    result: string | ArrayBuffer | null = null;
    aborted = false;
    constructor() {
      readers.push(this);
    }
    readAsText(_file: File, _encoding?: string): void {
      events.push("readAsText");
    }
    abort(): void {
      this.aborted = true;
      events.push("abort");
      this.onabort?.({});
    }
    triggerLoad(result: string | ArrayBuffer | null): void {
      this.result = result;
      this.onload?.({});
    }
    triggerExternalAbort(): void {
      this.onabort?.({});
    }
  }
  vi.stubGlobal("FileReader", FakeFileReader);
  return { readers, events };
}

function must<T>(val: T | null | undefined, label: string): T {
  if (val === null || val === undefined) throw new Error(`Missing: ${label}`);
  return val;
}

function clickButton(el: MiniElement) {
  el.dispatchEvent({ type: "click", bubbles: true, cancelable: true, target: el });
}

function setInputValue(input: MiniElement, next: string) {
  input.value = next;
  input.dispatchEvent({ type: "input", bubbles: true, target: input });
  input.dispatchEvent({ type: "change", bubbles: true, target: input });
}

async function mountPanel(
  doc: MiniDoc,
  props: Parameters<typeof CinemaRackFocusStudioPanel>[0],
  strict = true,
) {
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  let root: Root | null = null;
  await act(async () => {
    root = createRoot(container as unknown as HTMLElement);
    const node = createElement(CinemaRackFocusStudioPanel, props);
    root.render(strict ? createElement(StrictMode, null, node) : node);
  });
  return {
    container,
    rerender: async (nextProps: Parameters<typeof CinemaRackFocusStudioPanel>[0]) => {
      await act(async () => {
        const node = createElement(CinemaRackFocusStudioPanel, nextProps);
        root?.render(strict ? createElement(StrictMode, null, node) : node);
      });
    },
    unmount: async () => {
      await act(async () => {
        root?.unmount();
      });
    },
  };
}

describe("Issue #1323: シネマレンズ光学ボケ・フォーカス送りスタジオ", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
    cinemaRackFocusStore.resetStoreForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("光学計算: 薄肉レンズ代表アンカー・無限遠・錯乱円境界・ブリージング方向・6種見本", () => {
    expect(CINEMA_RACK_FOCUS_PRESETS).toHaveLength(6);

    const portrait = CINEMA_RACK_FOCUS_PRESETS[0].settings;
    const optics = evaluateCinemaOptics(portrait);
    // Full frame c=0.030, f=50mm, N=1.8, s=1.2m -> H=46.346m, Dn=1.171m, Df=1.231m, dof=0.060m
    expect(optics.hyperfocalDistanceM).toBeCloseTo(46.346, 2);
    expect(optics.nearPointM).toBeCloseTo(1.171, 2);
    expect(optics.farPointM).toBeCloseTo(1.231, 2);
    expect(optics.dofWidthM).toBeCloseTo(0.06, 2);
    expect(optics.subjectCocMm).toBe(0);
    expect(optics.isSubjectInFocus).toBe(true);

    // Wide pan focus -> far point Infinity formatted as "∞"
    const wide = CINEMA_RACK_FOCUS_PRESETS[4].settings;
    const wideOpt = evaluateCinemaOptics(wide);
    expect(wideOpt.farPointM).toBe(Infinity);
    expect(wideOpt.dofWidthM).toBe(Infinity);
    expect(formatDistanceM(wideOpt.farPointM)).toBe("∞");
    expect(formatDistanceM(Number.NaN)).toBe("—");

    // Out-of-focus CoC & extreme boundary guards
    const cocFar = computeCircleOfConfusionMm({
      focalLengthMm: 50,
      fStop: 1.8,
      focusDistanceM: 1.2,
      subjectDistanceM: 8.0,
    });
    expect(cocFar).toBeGreaterThan(0.03);
    expect(
      computeCircleOfConfusionMm({
        focalLengthMm: 200,
        fStop: 1.2,
        focusDistanceM: 0.25,
        subjectDistanceM: 0,
      }),
    ).toBe(0);

    // Focus breathing: 0% => 0, 50m => 0, 0.25m => -focusBreathingPct
    const zeroBreath = evaluateCinemaOptics({ ...portrait, focusBreathingPct: 0 });
    expect(zeroBreath.fovChangePct).toBe(0);
    const farBreath = evaluateCinemaOptics({
      ...portrait,
      focusBreathingPct: 10,
      keyframes: [],
      subjectDistanceM: 50,
    });
    expect(farBreath.fovChangePct).toBe(0);
    const nearBreath = evaluateCinemaOptics({
      ...portrait,
      focusBreathingPct: 10,
      keyframes: [],
      subjectDistanceM: 0.25,
    });
    expect(nearBreath.fovChangePct).toBeCloseTo(-10, 4);
    expect(Object.is(zeroBreath.fovChangePct, -0)).toBe(false);
  });

  it("キーフレーム CRUD: 厳密昇順・重複拒否・上限16・ロック保護・制御文字拒否・補間速度", () => {
    expect(validateKeyframeLabel("ok\n").ok).toBe(false);
    expect(validateKeyframeLabel(" \uFEFFok").ok).toBe(false);
    expect(validateKeyframeLabel("\uD800bad").ok).toBe(false);

    let kfs = [
      {
        id: "k1",
        timePct: 0,
        focusDistanceM: 1.0,
        easing: "linear" as const,
        label: "手前",
        locked: false,
      },
      {
        id: "k2",
        timePct: 100,
        focusDistanceM: 5.0,
        easing: "linear" as const,
        label: "奥",
        locked: true,
      },
    ];

    // Duplicate time rejected
    expect(
      addFocusKeyframe(kfs, {
        timePct: 0,
        focusDistanceM: 2,
        easing: "linear",
        label: "dup",
        locked: false,
      }).ok,
    ).toBe(false);

    // Locked blocks edit & delete, allows unlock
    expect(updateFocusKeyframe(kfs, "k2", { focusDistanceM: 8 }).ok).toBe(false);
    expect(deleteFocusKeyframe(kfs, "k2").ok).toBe(false);
    const unlocked = updateFocusKeyframe(kfs, "k2", { locked: false });
    expect(unlocked.ok).toBe(true);

    // Fill to max 16, 17th rejected
    for (let i = 1; i <= 14; i += 1) {
      const res = addFocusKeyframe(kfs, {
        timePct: i * 5,
        focusDistanceM: 1 + i * 0.2,
        easing: "ease_in_out",
        label: `KF${i}`,
        locked: false,
      });
      expect(res.ok).toBe(true);
      if (res.ok) kfs = res.keyframes as typeof kfs;
    }
    expect(kfs).toHaveLength(MAX_FOCUS_KEYFRAMES);
    expect(
      addFocusKeyframe(kfs, {
        timePct: 99,
        focusDistanceM: 4,
        easing: "linear",
        label: "over",
        locked: false,
      }).ok,
    ).toBe(false);

    // Velocity m/s check with clipDurationSec denominator
    const linearRes = interpolateFocusAtPlayhead(
      [
        { id: "a", timePct: 0, focusDistanceM: 1, easing: "linear", label: "", locked: false },
        { id: "b", timePct: 100, focusDistanceM: 5, easing: "linear", label: "", locked: false },
      ],
      50,
      4.0,
      2.0,
    );
    expect(linearRes.focusDistanceM).toBeCloseTo(3.0, 4);
    expect(linearRes.focusSpeedMps).toBeCloseTo(1.0, 4);

    // 0 / 1 keyframes => speed 0 m/s
    expect(interpolateFocusAtPlayhead([], 50, 4.0, 2.5).focusSpeedMps).toBe(0);
    expect(
      interpolateFocusAtPlayhead(
        [
          {
            id: "only",
            timePct: 50,
            focusDistanceM: 3.3,
            easing: "linear",
            label: "",
            locked: false,
          },
        ],
        10,
        4.0,
        2.5,
      ).focusSpeedMps,
    ).toBe(0);
  });

  it("厳格 JSON スキャナ: 1MiB境界・キー短縮エスケープ・制御文字・6汚染キー・隔離マーカー・1e309 拒否", () => {
    const base = createDefaultCinemaRackFocusSettings();
    const okPack = exportCinemaRackFocusPackJson(base);
    expect(okPack.ok).toBe(true);
    if (!okPack.ok) throw new Error(okPack.message);
    expect(parseCinemaRackFocusPackJson(okPack.content).ok).toBe(true);

    // UTF-8 1,048,576 B pass vs 1,048,577 B reject (before BOM strip)
    const exact1M = `{"a":"${"x".repeat(MAX_PACK_JSON_BYTES - 8)}"}`;
    expect(Buffer.byteLength(exact1M, "utf8")).toBe(MAX_PACK_JSON_BYTES);
    expect(scanStrictJsonText(exact1M, PACK_JSON_LIMITS).ok).toBe(true);
    const over1M = `\uFEFF${exact1M}`;
    expect(scanStrictJsonText(over1M, PACK_JSON_LIMITS).ok).toBe(false);

    // Storage limit separated from pack limit
    expect(STORAGE_JSON_LIMITS.maxBytes).toBe(MAX_STORAGE_JSON_BYTES);
    expect(PACK_JSON_LIMITS.maxNodes).toBe(MAX_PACK_JSON_NODES);

    // Reject key short escapes, control chars, BOM, lone surrogate, duplicate decoded keys, overflow
    expect(scanStrictJsonText('{"a\\nb":1}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanStrictJsonText('{"a\\tb":1}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanStrictJsonText('{"a\\rb":1}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanStrictJsonText('{"a\\bb":1}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanStrictJsonText('{"a\\fb":1}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanStrictJsonText('{"a":1,"\\u0061":2}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanStrictJsonText('{"a":"\\uD800"}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanStrictJsonText('{"a":"\uFEFF"}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanStrictJsonText('{"a":"\u007f"}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanStrictJsonText('{"a":1e309}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanStrictJsonText('{"__quarantined":true}', PACK_JSON_LIMITS).ok).toBe(false);
    expect(scanStrictJsonText('{"\\u005f_quarantined":true}', PACK_JSON_LIMITS).ok).toBe(false);

    // All 6 polluted keys rejected
    for (const key of FORBIDDEN_JSON_KEYS) {
      expect(scanStrictJsonText(`{"${key}":1}`, PACK_JSON_LIMITS).ok).toBe(false);
    }
    // Depth > 16 rejected
    const tooDeep = `${"[".repeat(17)}1${"]".repeat(17)}`;
    expect(scanStrictJsonText(tooDeep, PACK_JSON_LIMITS).ok).toBe(false);
  });

  it("4 形式書き出し防御: JSON 無限遠・CSV 数式/BOM/パス・Markdown 参照文字遮断・SVG HEX 解決", () => {
    const wide = CINEMA_RACK_FOCUS_PRESETS[4].settings;
    const jsonRes = exportCinemaRackFocusPackJson(wide);
    expect(jsonRes.ok).toBe(true);
    if (!jsonRes.ok) throw new Error(jsonRes.message);
    expect(jsonRes.content).not.toContain("NaN");
    expect(jsonRes.content).not.toMatch(/\bInfinity\b/);
    expect(jsonRes.content).toContain('"farPointIsInfinity": true');

    // CSV: single BOM, invisible lead formula defense, \t/\r not skipped, pure negative preserved, path scrub
    const csvRes = exportCinemaRackFocusCsv(wide);
    expect(csvRes.ok).toBe(true);
    if (!csvRes.ok) throw new Error(csvRes.message);
    expect(csvRes.content.charCodeAt(0)).toBe(CSV_UTF8_BOM.charCodeAt(0));
    expect(csvRes.content.slice(1)).not.toContain("\uFEFF");
    expect(sanitizeCsvCell("\u00A0\u3000\u200B=SUM(1,2)")).toBe(
      '"\'\\u00A0\\u3000\\u200B=SUM(1,2)"'
        .replace("\\u00A0", "\u00A0")
        .replace("\\u3000", "\u3000")
        .replace("\\u200B", "\u200B"),
    );
    expect(sanitizeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(sanitizeCsvCell("\r=1+1")).toContain("'\r=1+1");
    expect(sanitizeCsvCell("\uFEFF=1+1")).toBe("'=1+1");
    expect(sanitizeCsvCell("-12.5")).toBe("-12.5");
    expect(stripLocalAbsolutePaths("https://example.com/Users/doc v1.0 1/2")).toBe(
      "https://example.com/Users/doc v1.0 1/2",
    );
    expect(stripLocalAbsolutePaths("file://localhost/Users/a/b.mp4 v1.0 1/2")).toBe(
      "[path] v1.0 1/2",
    );
    expect(stripLocalAbsolutePaths("/Users/a/b.mp4 /home/c/d.mp4 C:\\dir\\e.mp4 v1.0")).toBe(
      "[path] [path] [path] v1.0",
    );

    // Markdown: HTML entity & invisible char mixed dangerous schemes blocked, non-finite "—", single-pass escape
    expect(sanitizeMarkdownCell("&#106;avascript&colon;alert(1)")).toBe("[blocked-scheme]");
    expect(sanitizeMarkdownCell("&#x6a;ava\u00ad&tab;script&#58;alert(1)")).toBe(
      "[blocked-scheme]",
    );
    expect(sanitizeMarkdownCell("vbscript&newline;:msgbox(1)")).toBe("[blocked-scheme]");
    expect(sanitizeMarkdownCell("data&nbsp;:text/html,hi")).toBe("[blocked-scheme]");
    // Double-encoded, C0 numeric entities, and bound exhaustion (fail-closed)
    expect(sanitizeMarkdownCell("&amp;#106;avascript&amp;colon;alert(1)")).toBe("[blocked-scheme]");
    expect(sanitizeMarkdownCell("j&#0;avascript:alert(1)")).toBe("[blocked-scheme]");
    expect(sanitizeMarkdownCell("j&#1;avascript:alert(1)")).toBe("[blocked-scheme]");
    const overBound = `${"&amp;".repeat(10)}#106;avascript:alert(1)`;
    expect(sanitizeMarkdownCell(overBound)).toBe("[blocked-scheme]");
    expect(sanitizeMarkdownCell(Number.NaN)).toBe("—");
    const mdRes = exportCinemaRackFocusMarkdown(wide);
    expect(mdRes.ok).toBe(true);
    if (!mdRes.ok) throw new Error(mdRes.message);
    expect(mdRes.content).toContain("∞");
    expect(mdRes.content).not.toContain("NaN");
    expect(mdRes.content).not.toContain("Infinity");

    // SVG: HEX resolved, zero var(--, XML escaped, finite viewBox
    const dirtySvgSettings = {
      ...wide,
      keyframes: [
        {
          id: "k-xml",
          timePct: 0,
          focusDistanceM: 2.5,
          easing: "linear" as const,
          label: "<script>&\"'</script>",
          locked: false,
        },
      ],
    };
    const svgDark = exportCinemaRackFocusSvg(dirtySvgSettings, "dark");
    const svgLight = exportCinemaRackFocusSvg(dirtySvgSettings, "light");
    expect(svgDark.ok).toBe(true);
    expect(svgLight.ok).toBe(true);
    if (!svgDark.ok || !svgLight.ok) throw new Error("SVG export failed");
    expect(svgDark.content).not.toContain("var(--");
    expect(svgLight.content).not.toContain("var(--");
    expect(svgDark.content).toContain('viewBox="0 0 680 280"');
    expect(svgDark.content).not.toContain("<script>");
  });

  it("ストア: 可逆 scopeKey・汚染キー6種往復・隔離共存再ハイドレート・隔離中ブロック・getItem例外・50段履歴・3点ロールバック", () => {
    installDomEnv(storage);

    // Reversible scope key
    expect(makeCinemaRackFocusScopeKey("a::b", "c")).not.toBe(
      makeCinemaRackFocusScopeKey("a", "b::c"),
    );

    // 6 polluted keys roundtrip save -> reset memory -> rehydrate
    for (const badId of FORBIDDEN_JSON_KEYS) {
      const res = cinemaRackFocusStore.updateSettings(badId, badId, {
        ...createDefaultCinemaRackFocusSettings(),
        focalLengthMm: 85,
      });
      expect(res.ok).toBe(true);
    }
    cinemaRackFocusStore.resetStoreForTests();
    for (const badId of FORBIDDEN_JSON_KEYS) {
      const snap = cinemaRackFocusStore.getSnapshot(badId, badId);
      expect(snap.globalCorrupted).toBe(false);
      expect(snap.quarantined).toBe(false);
      expect(snap.settings.focalLengthMm).toBe(85);
    }

    // Coexisting healthy + quarantined entries survive healthy save -> reset -> rehydrate
    const goodKey = makeCinemaRackFocusScopeKey("proj-1", "good");
    const badKey = makeCinemaRackFocusScopeKey("proj-1", "bad");
    storage.seed(
      CINEMA_RACK_FOCUS_STORAGE_KEY,
      JSON.stringify({
        schema: CINEMA_RACK_FOCUS_STORAGE_SCHEMA,
        version: CINEMA_RACK_FOCUS_STORAGE_VERSION,
        entries: [
          { scopeKey: goodKey, settings: createDefaultCinemaRackFocusSettings() },
          { scopeKey: badKey, quarantined: true, raw: { sensor: "invalid" }, reason: "破損テスト" },
        ],
      }),
    );
    cinemaRackFocusStore.resetStoreForTests();
    expect(cinemaRackFocusStore.getSnapshot("proj-1", "bad").quarantined).toBe(true);
    expect(cinemaRackFocusStore.getSnapshot("proj-1", "good").quarantined).toBe(false);

    // Normal writes blocked while quarantined
    storage.resetCounters();
    expect(
      cinemaRackFocusStore.updateSettings("proj-1", "bad", {
        ...createDefaultCinemaRackFocusSettings(),
        focalLengthMm: 100,
      }).ok,
    ).toBe(false);
    expect(cinemaRackFocusStore.resetScope("proj-1", "bad").ok).toBe(false);
    expect(cinemaRackFocusStore.undo("proj-1", "bad").ok).toBe(false);
    expect(cinemaRackFocusStore.redo("proj-1", "bad").ok).toBe(false);
    expect(storage.setItemCalls).toBe(0);

    // Save healthy scope -> reset -> rehydrate preserves both without nested __quarantined
    expect(
      cinemaRackFocusStore.updateSettings("proj-1", "good", {
        ...createDefaultCinemaRackFocusSettings(),
        focalLengthMm: 35,
      }).ok,
    ).toBe(true);
    const savedRaw = storage.peek(CINEMA_RACK_FOCUS_STORAGE_KEY) ?? "";
    expect(savedRaw).not.toContain('"__quarantined"');
    cinemaRackFocusStore.resetStoreForTests();
    expect(cinemaRackFocusStore.getSnapshot("proj-1", "good").settings.focalLengthMm).toBe(35);
    expect(cinemaRackFocusStore.getSnapshot("proj-1", "bad").quarantined).toBe(true);

    // Explicit clear quarantine succeeds
    expect(cinemaRackFocusStore.clearScopeQuarantine("proj-1", "bad").ok).toBe(true);
    expect(cinemaRackFocusStore.getSnapshot("proj-1", "bad").quarantined).toBe(false);

    // getItem throw preserves raw data with 0 writes/removes
    storage.seed(CINEMA_RACK_FOCUS_STORAGE_KEY, "{raw-keep");
    storage.failGetItem = true;
    storage.resetCounters();
    cinemaRackFocusStore.resetStoreForTests();
    expect(cinemaRackFocusStore.getSnapshot("p", "c").globalCorrupted).toBe(true);
    expect(storage.setItemCalls).toBe(0);
    expect(storage.removeItemCalls).toBe(0);
    expect(storage.peek(CINEMA_RACK_FOCUS_STORAGE_KEY)).toBe("{raw-keep");
    storage.failGetItem = false;

    // clearGlobalCorruption failure -> 3-point rollback
    storage.seed(CINEMA_RACK_FOCUS_STORAGE_KEY, "{corrupt-top");
    cinemaRackFocusStore.resetStoreForTests();
    expect(cinemaRackFocusStore.getSnapshot("p", "c").globalCorrupted).toBe(true);
    storage.failSetItem = true;
    const clearFail = cinemaRackFocusStore.clearGlobalCorruption();
    expect(clearFail.ok).toBe(false);
    expect(clearFail.rolledBack).toBe(true);
    expect(cinemaRackFocusStore.getSnapshot("p", "c").globalCorrupted).toBe(true);
    expect(storage.peek(CINEMA_RACK_FOCUS_STORAGE_KEY)).toBe("{corrupt-top");
    storage.failSetItem = false;

    // 50-step Undo/Redo cap
    storage.clear();
    cinemaRackFocusStore.resetStoreForTests();
    for (let i = 0; i < MAX_CINEMA_RACK_FOCUS_HISTORY + 5; i += 1) {
      cinemaRackFocusStore.updateSettings("p", "hist", {
        ...createDefaultCinemaRackFocusSettings(),
        focalLengthMm: 20 + i,
      });
    }
    const histSnap = cinemaRackFocusStore.getSnapshot("p", "hist");
    expect(histSnap.historyDepth).toBe(MAX_CINEMA_RACK_FOCUS_HISTORY);
    expect(cinemaRackFocusStore.undo("p", "hist").ok).toBe(true);
    expect(cinemaRackFocusStore.redo("p", "hist").ok).toBe(true);
  });

  it("実 DOM (MiniDoc + React 19 StrictMode): 折りたたみ時警告可視性・LIFO Escape・クリップ切替・確認モーダル単回・FileReader・blob URL・キーボード防御・disabled", async () => {
    const { doc, winAddEventListener } = installDomEnv(storage);
    const { readers, events } = installFakeFileReader();

    // 1) Initial collapsed state: 0 setItem calls even across clip switches
    storage.resetCounters();
    const mounted = await mountPanel(doc, { projectId: "proj", clipId: "clip-a" }, true);
    expect(storage.setItemCalls).toBe(0);
    await mounted.rerender({ projectId: "proj", clipId: "clip-b" });
    expect(storage.setItemCalls).toBe(0);
    expect(mounted.container.querySelector('[data-testid="cinema-rack-focus-body"]')).toBeNull();
    // No window keydown listeners registered
    expect(winAddEventListener.mock.calls.filter((c) => c[0] === "keydown")).toHaveLength(0);

    // 2) Collapsed state shows alert & quarantine clear modal when scope is corrupted
    const badKey = makeCinemaRackFocusScopeKey("proj", "clip-corrupt");
    storage.seed(
      CINEMA_RACK_FOCUS_STORAGE_KEY,
      JSON.stringify({
        schema: CINEMA_RACK_FOCUS_STORAGE_SCHEMA,
        version: CINEMA_RACK_FOCUS_STORAGE_VERSION,
        entries: [{ scopeKey: badKey, quarantined: true, raw: { bad: 1 }, reason: "破損" }],
      }),
    );
    cinemaRackFocusStore.resetStoreForTests();
    await mounted.rerender({ projectId: "proj", clipId: "clip-corrupt" });
    expect(mounted.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    const clearBtn = must(
      mounted.container.querySelector('[data-testid="cinema-rack-focus-clear-quarantine-btn"]'),
      "clear-quarantine-btn",
    );
    await act(async () => {
      clickButton(clearBtn);
    });
    expect(
      mounted.container.querySelector('[data-testid="cinema-rack-focus-confirm-modal"]'),
    ).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // Double-click confirm with two distinct events executes only ONCE
    // First test Cancel leaves quarantined & re-open works
    const cancelBtn = must(
      mounted.container.querySelector('[data-testid="cinema-rack-focus-confirm-cancel"]'),
      "confirm-cancel",
    );
    await act(async () => {
      clickButton(cancelBtn);
    });
    expect(cinemaRackFocusStore.getSnapshot("proj", "clip-corrupt").quarantined).toBe(true);
    await act(async () => {
      clickButton(clearBtn);
    });

    // Test failure rollback issues a fresh token so retrying after recovery succeeds
    storage.failSetItem = true;
    const okBtnFail = must(
      mounted.container.querySelector('[data-testid="cinema-rack-focus-confirm-ok"]'),
      "confirm-ok-fail",
    );
    await act(async () => {
      clickButton(okBtnFail);
    });
    expect(cinemaRackFocusStore.getSnapshot("proj", "clip-corrupt").quarantined).toBe(true);
    expect(
      mounted.container.querySelector('[data-testid="cinema-rack-focus-confirm-modal"]'),
    ).not.toBeNull();
    storage.failSetItem = false;

    const okBtn = must(
      mounted.container.querySelector('[data-testid="cinema-rack-focus-confirm-ok"]'),
      "confirm-ok",
    );
    storage.resetCounters();
    await act(async () => {
      okBtn.dispatchEvent({
        type: "click",
        bubbles: true,
        cancelable: true,
        nativeEvent: { id: 1 },
      });
      okBtn.dispatchEvent({
        type: "click",
        bubbles: true,
        cancelable: true,
        nativeEvent: { id: 2 },
      });
    });
    expect(storage.setItemCalls).toBe(1);
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(mounted.container.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(mounted.container.querySelectorAll('[role="status"]')).toHaveLength(1);

    // 3) Expand, test body-only modal closes on collapse, LIFO Escape, cancel/re-open
    const toggle = must(
      mounted.container.querySelector('[data-testid="cinema-rack-focus-toggle"]'),
      "toggle",
    );
    await act(async () => {
      clickButton(toggle);
    });
    expect(
      mounted.container.querySelector('[data-testid="cinema-rack-focus-body"]'),
    ).not.toBeNull();

    // Button keyboard guard: IME / 229 / repeat / modifiers blocked; Ctrl+S / Alt+1 / Cmd+S not prevented
    const ctrlSEv = {
      type: "keydown",
      bubbles: true,
      key: "s",
      ctrlKey: true,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    toggle.dispatchEvent(ctrlSEv);
    expect(ctrlSEv.defaultPrevented).toBe(false);
    const imeEv = {
      type: "keydown",
      bubbles: true,
      key: "Enter",
      keyCode: 229,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    toggle.dispatchEvent(imeEv);
    expect(imeEv.defaultPrevented).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    // LIFO Escape check
    const resetBtn = must(
      mounted.container.querySelector('[data-testid="cinema-rack-focus-reset-btn"]'),
      "reset-btn",
    );
    await act(async () => {
      clickButton(resetBtn);
    });
    const outerEsc = vi.fn();
    const unregisterOuter = registerModalEscapeHandler(outerEsc);
    expect(invokeTopModalEscapeHandler()).toBe(true);
    expect(outerEsc).toHaveBeenCalledTimes(1);
    unregisterOuter();
    // Collapsing closes body-only modal & clears Escape handler
    await act(async () => {
      clickButton(toggle);
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Re-expand and test aria-invalid cleared on preset apply
    await act(async () => {
      clickButton(toggle);
    });
    const focalInput = must(
      mounted.container.querySelector('[data-testid="cinema-input-focalLengthMm"]'),
      "focalInput",
    );
    await act(async () => {
      setInputValue(focalInput, "999");
      focalInput.blur();
    });
    expect(focalInput.getAttribute("aria-invalid")).toBe("true");
    const preset85 = must(
      mounted.container.querySelector(
        '[data-testid="cinema-rack-focus-preset-telephoto_85_bokeh"]',
      ),
      "preset-85",
    );
    await act(async () => {
      clickButton(preset85);
    });
    expect(focalInput.getAttribute("aria-invalid")).toBe("false");

    // 4) FileReader: abort called BEFORE 0B/1MiB checks, self abort silent vs external error
    const fileInput = must(
      mounted.container.querySelector('[data-testid="cinema-import-file-input"]'),
      "file-input",
    );
    const validFile = { name: "ok.json", size: 100 } as File;
    events.length = 0;
    await act(async () => {
      fileInput.files = [validFile];
      fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
    });
    expect(readers).toHaveLength(1);
    // Importing 0B file MUST abort previous reader FIRST
    events.length = 0;
    await act(async () => {
      fileInput.files = [{ name: "empty.json", size: 0 } as File];
      fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
    });
    expect(events[0]).toBe("abort");
    expect(readers[0].aborted).toBe(true);
    // Stale load from aborted reader is ignored
    await act(async () => {
      readers[0].triggerLoad(
        JSON.stringify({
          schema: CINEMA_RACK_FOCUS_PACK_SCHEMA,
          version: CINEMA_RACK_FOCUS_PACK_VERSION,
          settings: { ...createDefaultCinemaRackFocusSettings(), focalLengthMm: 200 },
        }),
      );
    });
    expect(cinemaRackFocusStore.getSnapshot("proj", "clip-corrupt").settings.focalLengthMm).toBe(
      85,
    );

    // External onabort shows error alert (self abort above stayed silent)
    await act(async () => {
      fileInput.files = [{ name: "ext.json", size: 100 } as File];
      fileInput.dispatchEvent({ type: "change", bubbles: true, target: fileInput });
    });
    const extReader = readers[readers.length - 1];
    await act(async () => {
      extReader.triggerExternalAbort();
    });
    expect(mounted.container.querySelectorAll('[role="alert"]')).toHaveLength(1);

    // 5) Export blob: URL 3-point check & anchor removal & failure suppresses success notice
    const OrigURL = globalThis.URL;
    const revokeSpy = vi.fn();
    const createEvil = vi.fn(() => "https://evil.example/bad");
    class EvilURL extends OrigURL {
      static createObjectURL = createEvil;
      static revokeObjectURL = revokeSpy;
    }
    vi.stubGlobal("URL", EvilURL);
    const svgExportBtn = must(
      mounted.container.querySelector('[data-testid="cinema-export-svg-btn"]'),
      "export-svg",
    );
    await act(async () => {
      clickButton(svgExportBtn);
    });
    expect(mounted.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(mounted.container.querySelectorAll('[role="status"]')).toHaveLength(0);

    const createGood = vi.fn(() => "blob:http://localhost/test-1323");
    class GoodURL extends OrigURL {
      static createObjectURL = createGood;
      static revokeObjectURL = revokeSpy;
    }
    vi.stubGlobal("URL", GoodURL);
    await act(async () => {
      clickButton(svgExportBtn);
    });
    expect(mounted.container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(doc.createdAnchors[doc.createdAnchors.length - 1].parentNode).toBeNull();

    // 6) disabled={true} propagates to toggle and body buttons
    await mounted.rerender({ projectId: "proj", clipId: "clip-corrupt", disabled: true });
    expect(toggle.disabled).toBe(true);

    // 7) Unmount revokes pending blob URLs & clears Escape
    await mounted.unmount();
    expect(revokeSpy).toHaveBeenCalledWith("blob:http://localhost/test-1323");
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // 8) Explicit clipDurationSec prop is reflected on unsaved scope with 0 setItem calls
    storage.clear();
    storage.resetCounters();
    cinemaRackFocusStore.resetStoreForTests();
    const durMount = await mountPanel(
      doc,
      { projectId: "proj-dur", clipId: "clip-10s", clipDurationSec: 10, defaultOpen: true },
      true,
    );
    expect(storage.setItemCalls).toBe(0);
    const durInput = must(
      durMount.container.querySelector('[data-testid="cinema-input-clipDurationSec"]'),
      "dur-input",
    );
    expect(durInput.value).toBe("10");
    // Clicking a preset preserves explicit clipDurationSec=10, and playhead=50% computes 1.07 m/s
    const portraitPresetBtn = must(
      durMount.container.querySelector('[data-testid="cinema-rack-focus-preset-portrait_rack_bg"]'),
      "portrait-preset-btn",
    );
    await act(async () => {
      clickButton(portraitPresetBtn);
    });
    expect(cinemaRackFocusStore.getSnapshot("proj-dur", "clip-10s").settings.clipDurationSec).toBe(
      10,
    );
    await act(async () => {
      const cur = cinemaRackFocusStore.getSnapshot("proj-dur", "clip-10s").settings;
      cinemaRackFocusStore.updateSettings("proj-dur", "clip-10s", { ...cur, playheadPct: 50 });
    });
    const focusMetric = must(
      durMount.container.querySelector('[data-testid="cinema-metric-focus"]'),
      "focus-metric",
    );
    expect(focusMetric.textContent).toContain("1.07 m/s");
    await durMount.unmount();
  });

  it("テーマ規約・DepthCameraPanel 統合・既存契約確認", () => {
    const panelSrc = readFileSync(
      resolve(ROOT, "src/features/timeline/CinemaRackFocusStudioPanel.tsx"),
      "utf-8",
    );
    const themeSrc = readFileSync(resolve(ROOT, "src/styles/theme.css"), "utf-8");

    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toContain("rgba(");
    expect(panelSrc).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(panelSrc).not.toMatch(/text-\[\d+\.\d+px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
    expect(panelSrc).not.toMatch(/\bopacity-(?:30|40|45|50|60|70|80|95)\b/);
    expect(panelSrc).not.toContain("truncate");
    expect(panelSrc).not.toContain("maxLength=");
    expect(panelSrc).not.toMatch(/\b(?:bg|border|text)-(?:white|black)\b/);
    expect(panelSrc).not.toContain('addEventListener("keydown"');
    expect(panelSrc).toContain("useId()");

    const definedVars = new Set(Array.from(themeSrc.matchAll(/(--[a-z0-9-]+)\s*:/g), (m) => m[1]));
    const usedVars = new Set(Array.from(panelSrc.matchAll(/var\((--[a-z0-9-]+)\)/g), (m) => m[1]));
    expect(Array.from(usedVars).filter((v) => !definedVars.has(v))).toEqual([]);

    const studio = {
      playheadMs: 0,
      project: { id: "proj-ssr" },
      timeline: { width: 1280, height: 720, tracks: [] },
    } as unknown as StudioStateController;
    const html = renderToStaticMarkup(
      createElement(DepthCameraPanel, { studio, selectedClip: null }),
    );
    expect(html).toContain('data-testid="cinema-rack-focus-panel"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("Infinity");
  });
});
