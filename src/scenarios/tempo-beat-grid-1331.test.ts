import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { MarkersBeatPanel } from "../features/timeline/MarkersBeatPanel";
import { TempoBeatGridStudioPanel } from "../features/timeline/TempoBeatGridStudioPanel";
import {
  addTempoNode,
  addTimeSignatureNode,
  barBeatTickToBeat,
  beatToBarBeatTick,
  beatToTimeSec,
  computeTempoBeatGrid,
  createDefaultTempoParams,
  exportTempoCueSheetCsv,
  exportTempoCueSheetMarkdown,
  exportTempoCurveSvg,
  frameToTimeSec,
  getRationalFps,
  getTempoPreset,
  MAX_TEMPO_JSON_DEPTH,
  MAX_TEMPO_NODES,
  MAX_TEMPO_PACK_BYTES,
  MAX_TEMPO_PACK_NODES,
  MAX_TIME_SIGNATURE_NODES,
  POLLUTED_KEYS,
  removeTempoNode,
  removeTimeSignatureNode,
  sanitizeCsvCell,
  sanitizeMarkdownText,
  scanStrictJson,
  TEMPO_PRESETS,
  timeSecToBeat,
  timeSecToFrame,
  updateTempoNode,
  updateTimeSignatureNode,
  validateTempoParams,
} from "../features/timeline/tempoBeatGridEngine";
import {
  getTempoScopeSnapshot,
  MAX_TEMPO_HISTORY,
  MAX_TEMPO_STORAGE_BYTES,
  TEMPO_PACK_FORMAT,
  TEMPO_PACK_VERSION,
  TEMPO_STORAGE_KEY,
  tempoBeatGridStoreActions,
} from "../features/timeline/tempoBeatGridStore";
import { createDefaultBeatGridConfig } from "../features/timeline/timelineMarkersBeat";

// ---------------------------------------------------------------------------
// Zero-dependency MiniDoc / MiniElement real DOM harness for React 19 createRoot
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
  get parentElement(): MiniElement | null {
    return this.parentNode instanceof MiniElement ? this.parentNode : null;
  }
  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    if (!ref) {
      this.childNodes.push(child);
      return child;
    }
    const idx = this.childNodes.indexOf(ref);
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
  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.childNodes) {
      if (c === other || c.contains(other)) return true;
    }
    return false;
  }
  addEventListener(type: string, fn: AnyListener, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(
    type: string,
    fn: AnyListener,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((e) => e.fn !== fn || e.capture !== capture),
    );
  }
  dispatchEvent(ev: Record<string, unknown>): boolean {
    const type = String(ev.type);
    const list = this.listeners.get(type) ?? [];
    const target = ev.target ?? this;
    const obj: Record<string, unknown> = { ...ev, target, currentTarget: this };
    for (const entry of [...list]) {
      entry.fn(obj);
    }
    return !obj.defaultPrevented;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(data: string, doc: MiniDoc) {
    super(3, "#text", doc);
    this.data = data;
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
  constructor(data: string, doc: MiniDoc) {
    super(8, "#comment", doc);
    this.data = data;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string | null;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  files: unknown[] | null = null;
  type = "";
  href = "";
  download = "";
  clickedCount = 0;

  constructor(tag: string, doc: MiniDoc, ns: string | null = null) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
    if (this.tagName === "INPUT") this.type = "text";
  }
  get options(): MiniElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => (c instanceof MiniText || c instanceof MiniElement ? c.textContent : ""))
      .join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v.length > 0 && this.ownerDocument) {
      this.appendChild(this.ownerDocument.createTextNode(v));
    }
  }
  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === "value") this.value = str;
    if (name === "checked") this.checked = true;
    if (name === "disabled") this.disabled = true;
  }
  setAttributeNS(_ns: string, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "checked") this.checked = false;
    if (name === "disabled") this.disabled = false;
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
  click(): void {
    this.clickedCount += 1;
    if (this.disabled) return;
    this.dispatchEvent({ type: "click", bubbles: true, target: this });
  }
  findAll(pred: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (n: MiniNode) => {
      if (n instanceof MiniElement) {
        if (pred(n)) out.push(n);
        for (const c of n.childNodes) walk(c);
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
  head: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null;
  defaultView: MiniWindow;

  constructor(win: MiniWindow) {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.defaultView = win;
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.head);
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

class MiniWindow extends MiniNode {
  document: MiniDoc;
  HTMLIFrameElement = class {};
  HTMLElement = MiniElement;
  SVGElement = MiniElement;
  Element = MiniElement;
  Node = MiniNode;
  Text = MiniText;
  event = undefined;
  keydownListenerCount = 0;

  constructor() {
    super(0, "#window", null);
    this.document = new MiniDoc(this);
  }
  override addEventListener(
    type: string,
    fn: AnyListener,
    options?: boolean | { capture?: boolean },
  ): void {
    if (type === "keydown") this.keydownListenerCount += 1;
    super.addEventListener(type, fn, options);
  }
  setTimeout(fn: () => void, ms?: number) {
    return globalThis.setTimeout(fn, ms);
  }
  clearTimeout(id: ReturnType<typeof setTimeout>) {
    globalThis.clearTimeout(id);
  }
}

interface Mounted {
  window: MiniWindow;
  document: MiniDoc;
  container: MiniElement;
  root: Root;
  rerender: (el: React.ReactElement) => void;
  unmount: () => void;
}

const origGlobals = new Map<string, PropertyDescriptor | undefined>();
const mountedList: Mounted[] = [];

function setGlobal(name: string, value: unknown): void {
  if (!origGlobals.has(name)) {
    origGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  }
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function restoreGlobals(): void {
  for (const [k, desc] of origGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, k, desc);
    else delete (globalThis as Record<string, unknown>)[k];
  }
  origGlobals.clear();
}

function makeMockStorage() {
  const map = new Map<string, string>();
  let setItemCalls = 0;
  let removeItemCalls = 0;
  let throwOnSet: Error | null = null;
  let corruptReadbackAfterSet: string | null = null;
  let lastSetSeen = false;
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      if (lastSetSeen && corruptReadbackAfterSet !== null) {
        lastSetSeen = false;
        const val = corruptReadbackAfterSet;
        corruptReadbackAfterSet = null;
        return val;
      }
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      removeItemCalls += 1;
      map.delete(key);
    },
    setItem(key: string, value: string) {
      setItemCalls += 1;
      if (throwOnSet) throw throwOnSet;
      map.set(key, String(value));
      lastSetSeen = true;
    },
  };
  return {
    storage,
    map,
    get setItemCalls() {
      return setItemCalls;
    },
    get removeItemCalls() {
      return removeItemCalls;
    },
    resetCounts() {
      setItemCalls = 0;
      removeItemCalls = 0;
    },
    setThrowOnSet(err: Error | null) {
      throwOnSet = err;
    },
    setCorruptReadbackOnce(val: string | null) {
      corruptReadbackAfterSet = val;
      lastSetSeen = false;
    },
  };
}

function getReactProps(el: MiniElement): Record<string, unknown> {
  const rec = el as unknown as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    if (k.startsWith("__reactProps$")) return rec[k] as Record<string, unknown>;
  }
  return {};
}

function callHandler(
  el: MiniElement,
  name: string,
  ev: Record<string, unknown> = {},
): { defaultPrevented: boolean; propagationStopped: boolean } {
  const fn = getReactProps(el)[name];
  let defaultPrevented = false;
  let propagationStopped = false;
  const synthetic: Record<string, unknown> = {
    target: el,
    currentTarget: el,
    nativeEvent: ev.nativeEvent ?? ev,
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault: () => {
      defaultPrevented = true;
    },
    stopPropagation: () => {
      propagationStopped = true;
    },
    ...ev,
  };
  if (typeof fn === "function") (fn as (e: Record<string, unknown>) => void)(synthetic);
  return { defaultPrevented, propagationStopped };
}

function mountStrict(node: React.ReactElement): Mounted {
  const win = new MiniWindow();
  const doc = win.document;
  setGlobal("window", win);
  setGlobal("document", doc);
  setGlobal("HTMLElement", MiniElement);
  setGlobal("Element", MiniElement);
  setGlobal("Node", MiniNode);
  setGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as HTMLElement);
  act(() => {
    root.render(createElement(StrictMode, null, node));
  });
  const m: Mounted = {
    window: win,
    document: doc,
    container,
    root,
    rerender: (next) => {
      act(() => {
        root.render(createElement(StrictMode, null, next));
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
    },
  };
  mountedList.push(m);
  return m;
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;
  readStarted = false;
  constructor() {
    MockFileReader.instances.push(this);
  }
  readAsText(_file: unknown, _enc?: string): void {
    this.readStarted = true;
  }
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
  emitLoad(val: string | ArrayBuffer | null): void {
    this.result = val;
    this.onload?.();
  }
  emitExternalAbort(): void {
    this.onabort?.();
  }
  emitError(): void {
    this.onerror?.();
  }
}

function must<T>(v: T | null | undefined, label: string): T {
  if (v === null || v === undefined) throw new Error(`Missing ${label}`);
  return v;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Issue #1331: 可変テンポマップ・拍子変更・スウィング拍グリッド＆音ハメキューシートスタジオ", () => {
  let mockLs: ReturnType<typeof makeMockStorage>;

  beforeEach(() => {
    mockLs = makeMockStorage();
    setGlobal("localStorage", mockLs.storage);
    tempoBeatGridStoreActions.resetForTesting({ clearStorage: true });
    mockLs.resetCounts();
    MockFileReader.instances = [];
    setGlobal("FileReader", MockFileReader);
  });

  afterEach(() => {
    while (mountedList.length > 0) mountedList.pop()?.unmount();
    while (hasActiveModalEscapeHandler()) invokeTopModalEscapeHandler();
    restoreGlobals();
    vi.restoreAllMocks();
  });

  it("シナリオ 1: 6 種見本・閉形式対数積分(log1p/expm1)・微小差安定性・スウィング小節頭位相リセット・有理数FPS・プリロール・duration<=offset", () => {
    expect(TEMPO_PRESETS).toHaveLength(6);

    // Closed-form step: 120 BPM * 4 beats = 2.0 sec
    const stepParams = {
      tempoNodes: [
        {
          id: "t0",
          beatPosition: 0,
          bpm: 120,
          transition: "step" as const,
          label: "",
          locked: false,
        },
      ],
      offsetMs: 0,
    };
    expect(Math.abs(beatToTimeSec(4, stepParams) - 2.0)).toBeLessThan(1e-9);
    expect(Math.abs(timeSecToBeat(2.0, stepParams) - 4.0)).toBeLessThan(1e-9);

    // Closed-form ramp: 60 -> 120 BPM over 4 beats = 4 * ln(2) sec (NOT linear avg 90 BPM = 2.6667s)
    const rampParams = {
      tempoNodes: [
        {
          id: "t0",
          beatPosition: 0,
          bpm: 60,
          transition: "ramp" as const,
          label: "",
          locked: false,
        },
        {
          id: "t1",
          beatPosition: 4,
          bpm: 120,
          transition: "step" as const,
          label: "",
          locked: false,
        },
      ],
      offsetMs: 0,
    };
    const exactRampTime = 4 * Math.LN2;
    const tRamp = beatToTimeSec(4, rampParams);
    expect(Math.abs(tRamp - exactRampTime)).toBeLessThan(1e-9);
    expect(Math.abs(tRamp - 8 / 3)).toBeGreaterThan(0.1);
    expect(Math.abs(timeSecToBeat(tRamp, rampParams) - 4.0)).toBeLessThan(1e-9);

    // Round-trip error < 1e-9 across ramp including tiny Δbpm = 1e-10 (catastrophic cancellation test!)
    const tinyRamp = {
      tempoNodes: [
        {
          id: "t0",
          beatPosition: 0,
          bpm: 120,
          transition: "ramp" as const,
          label: "",
          locked: false,
        },
        {
          id: "t1",
          beatPosition: 16,
          bpm: 120 + 1e-10,
          transition: "step" as const,
          label: "",
          locked: false,
        },
      ],
      offsetMs: 0,
    };
    for (const b of [0, 0.5, 4, 8, 12.75, 16, 32]) {
      const t = beatToTimeSec(b, tinyRamp);
      expect(Math.abs(timeSecToBeat(t, tinyRamp) - b)).toBeLessThan(1e-9);
      expect(Math.abs(beatToTimeSec(timeSecToBeat(t, tinyRamp), tinyRamp) - t)).toBeLessThan(1e-9);
    }

    // All 6 presets produce finite metrics & expected distinctions
    const anime = computeTempoBeatGrid(getTempoPreset("anime_op_halftime").params);
    expect(anime.metrics.minBpm).toBe(88);
    expect(anime.metrics.maxBpm).toBe(176);
    expect(anime.metrics.averageBpm).toBeGreaterThan(88);
    expect(anime.metrics.averageBpm).toBeLessThan(176);

    const waltz = computeTempoBeatGrid(getTempoPreset("waltz_accelerando").params);
    expect(waltz.metrics.minBpm).toBe(110);
    expect(waltz.metrics.maxBpm).toBe(144);
    expect(waltz.ticks[0].bbt.numerator).toBe(3);

    // Swing: 50% vs 62% shifts odd 1/8 subdivisions; disabled on 1/8T and 1/1
    const lofi50 = computeTempoBeatGrid({
      ...getTempoPreset("lofi_swung_88").params,
      swingPct: 50,
    });
    const lofi62 = computeTempoBeatGrid(getTempoPreset("lofi_swung_88").params);
    expect(lofi50.ticks[1].isSwung).toBe(false);
    expect(lofi62.ticks[1].isSwung).toBe(true);
    expect(lofi62.ticks[1].timeSec).toBeGreaterThan(lofi50.ticks[1].timeSec);
    expect(lofi62.ticks[0].timeSec).toBe(lofi50.ticks[0].timeSec);

    const tripletSwing = computeTempoBeatGrid({
      ...getTempoPreset("lofi_swung_88").params,
      subdivision: "1/8T",
      swingPct: 70,
    });
    expect(tripletSwing.metrics.swingDisabledBySubdivision).toBe(true);
    expect(tripletSwing.metrics.effectiveSwingPct).toBe(50);
    expect(tripletSwing.ticks.some((t) => t.isSwung)).toBe(false);

    const wholeSwing = computeTempoBeatGrid({
      ...getTempoPreset("lofi_swung_88").params,
      subdivision: "1/1",
      swingPct: 70,
    });
    expect(wholeSwing.metrics.swingDisabledBySubdivision).toBe(true);

    // Odd meter 7/8 with swing: bar heads NEVER shift!
    const odd78 = computeTempoBeatGrid({ ...getTempoPreset("odd_meter_7_8").params, swingPct: 68 });
    const expectedBar2Beat = 3.5; // 7/8 = 3.5 quarter notes
    expect(odd78.barDownbeats[1].beatPosition).toBeCloseTo(expectedBar2Beat, 9);
    expect(odd78.barDownbeats[1].isSwung).toBe(false);

    // 7/8 tick range is 0..239
    const bbt78 = barBeatTickToBeat(
      1,
      7,
      239,
      odd78.ticks[0].bbt ? getTempoPreset("odd_meter_7_8").params.timeSignatures : [],
    );
    expect(bbt78.ok).toBe(true);
    const badTick78 = barBeatTickToBeat(
      1,
      7,
      240,
      getTempoPreset("odd_meter_7_8").params.timeSignatures,
    );
    expect(badTick78.ok).toBe(false);
    expect(
      beatToBarBeatTick(bbt78.value ?? 0, getTempoPreset("odd_meter_7_8").params.timeSignatures),
    ).toMatchObject({
      bar: 1,
      beat: 7,
      tick: 239,
    });

    // Rational FPS quantization error <= 0.5 / rationalFps
    for (const fps of [23.976, 29.97, 59.94] as const) {
      const rFps = getRationalFps(fps);
      const t = 12.345;
      const frame = timeSecToFrame(t, fps);
      expect(Math.abs(frameToTimeSec(frame, fps) - t)).toBeLessThanOrEqual(0.5 / rFps + 1e-12);
    }

    // Offset & preroll handling + durationSec <= offsetSec (no NaN/Infinity!)
    const base = createDefaultTempoParams();
    const off500 = computeTempoBeatGrid({ ...base, offsetMs: 500, probeTimeSec: 0.2 });
    expect(off500.ticks[0].timeSec).toBeCloseTo(0.5, 9);
    expect(off500.probeSnap.isPreroll).toBe(true);
    expect(off500.probeSnap.snapDeltaMs).toBeCloseTo(-300, 6);

    const negOff = computeTempoBeatGrid({ ...base, offsetMs: -1000 });
    expect(negOff.ticks.every((t) => t.timeSec >= 0)).toBe(true);

    const shortDur = computeTempoBeatGrid({ ...base, durationSec: 2, offsetMs: 4000 });
    expect(Number.isFinite(shortDur.metrics.averageBpm)).toBe(true);
    expect(shortDur.metrics.totalTicks).toBe(0);
  });

  it("シナリオ 2: テンポノード(上限32)・拍子変更(上限16)・先頭保護・ロック保護・制御文字/孤立サロゲート拒否", () => {
    let p = createDefaultTempoParams();

    // Cannot delete or move beat 0 node
    expect(removeTempoNode(p, "tn_0").ok).toBe(false);
    expect(updateTempoNode(p, "tn_0", { beatPosition: 4 }).ok).toBe(false);

    // Reject control char / lone surrogate in label BEFORE trim
    expect(
      addTempoNode(p, { beatPosition: 4, bpm: 130, transition: "step", label: " \x00test" }).ok,
    ).toBe(false);
    expect(
      addTempoNode(p, { beatPosition: 4, bpm: 130, transition: "step", label: "bad\uD800" }).ok,
    ).toBe(false);
    expect(addTempoNode(p, { beatPosition: 4, bpm: 250, transition: "step", label: "NG" }).ok).toBe(
      false,
    );
    expect(
      addTempoNode(p, { beatPosition: 0, bpm: 130, transition: "step", label: "dup" }).ok,
    ).toBe(false);

    // Add + lock blocks edit/delete until unlocked
    const added = addTempoNode(p, { beatPosition: 4, bpm: 140, transition: "ramp", label: "加速" });
    expect(added.ok).toBe(true);
    p = must(added.value, "added");
    const locked = updateTempoNode(p, "tn_2", { locked: true });
    expect(locked.ok).toBe(true);
    p = must(locked.value, "locked");
    expect(updateTempoNode(p, "tn_2", { bpm: 150 }).ok).toBe(false);
    expect(removeTempoNode(p, "tn_2").ok).toBe(false);
    const unlocked = updateTempoNode(p, "tn_2", { locked: false });
    p = must(unlocked.value, "unlocked");
    expect(removeTempoNode(p, "tn_2").ok).toBe(true);

    // Fill up to MAX_TEMPO_NODES (32) and reject 33rd
    let many = createDefaultTempoParams();
    for (let i = 1; i < MAX_TEMPO_NODES; i += 1) {
      const r = addTempoNode(many, {
        beatPosition: i * 4,
        bpm: 120 + (i % 40),
        transition: "step",
        label: `N${i}`,
      });
      expect(r.ok).toBe(true);
      many = must(r.value, `node ${i}`);
    }
    expect(
      addTempoNode(many, { beatPosition: 500, bpm: 120, transition: "step", label: "33rd" }).ok,
    ).toBe(false);

    // Time signature limits (max 16) + bar 1 protection + lock protection
    let tsP = createDefaultTempoParams();
    expect(removeTimeSignatureNode(tsP, "ts_1").ok).toBe(false);
    expect(updateTimeSignatureNode(tsP, "ts_1", { barNumber: 2 }).ok).toBe(false);
    expect(addTimeSignatureNode(tsP, { barNumber: 1, numerator: 3, denominator: 4 }).ok).toBe(
      false,
    );
    for (let i = 2; i <= MAX_TIME_SIGNATURE_NODES; i += 1) {
      const r = addTimeSignatureNode(tsP, { barNumber: i, numerator: 7, denominator: 8 });
      expect(r.ok).toBe(true);
      tsP = must(r.value, `ts ${i}`);
    }
    expect(addTimeSignatureNode(tsP, { barNumber: 20, numerator: 4, denominator: 4 }).ok).toBe(
      false,
    );

    // Strict param validation rejects NaN / Infinity
    expect(validateTempoParams({ ...createDefaultTempoParams(), swingPct: Number.NaN }).ok).toBe(
      false,
    );
    expect(
      validateTempoParams({ ...createDefaultTempoParams(), offsetMs: Number.POSITIVE_INFINITY }).ok,
    ).toBe(false);
  });

  it("シナリオ 3: 50段 Undo/Redo・汚染キー 6 種保存→再ハイドレート復元・未ハイドレート保護・隔離保持・3点ロールバック", () => {
    // 50-step Undo/Redo cap
    for (let i = 1; i <= MAX_TEMPO_HISTORY + 5; i += 1) {
      const r = tempoBeatGridStoreActions.commit("s_hist", {
        ...createDefaultTempoParams(),
        presetId: "custom",
        offsetMs: i * 10,
      });
      expect(r.ok).toBe(true);
    }
    expect(getTempoScopeSnapshot("s_hist").historyCount).toBe(MAX_TEMPO_HISTORY);
    expect(tempoBeatGridStoreActions.undo("s_hist").ok).toBe(true);
    expect(getTempoScopeSnapshot("s_hist").canRedo).toBe(true);
    // New edit clears Redo
    tempoBeatGridStoreActions.commit("s_hist", { ...createDefaultTempoParams(), offsetMs: 999 });
    expect(getTempoScopeSnapshot("s_hist").canRedo).toBe(false);

    // ALL 6 polluted keys save & rehydrate cleanly without Object.prototype pollution!
    for (const key of POLLUTED_KEYS) {
      const res = tempoBeatGridStoreActions.commit(key, {
        ...createDefaultTempoParams(),
        presetId: "custom",
        offsetMs: 123,
      });
      expect(res.ok).toBe(true);
    }
    expect(({} as Record<string, unknown>).offsetMs).toBeUndefined();
    tempoBeatGridStoreActions.resetForTesting({ clearStorage: false });
    for (const key of POLLUTED_KEYS) {
      expect(getTempoScopeSnapshot(key).params.offsetMs).toBe(123);
    }

    // Per-scope quarantine preserves sibling saves & blocks mutations on quarantined scope
    const rawWithBrokenScope = JSON.stringify({
      version: TEMPO_PACK_VERSION,
      scopes: [
        { scopeKey: "good", params: { ...createDefaultTempoParams(), offsetMs: 250 } },
        { scopeKey: "bad", params: { corrupted: true } },
      ],
      quarantined: [],
    });
    mockLs.map.set(TEMPO_STORAGE_KEY, rawWithBrokenScope);
    tempoBeatGridStoreActions.resetForTesting({ clearStorage: false });
    mockLs.resetCounts();

    // Read-only hydration -> 0 setItem calls!
    const badSnap = getTempoScopeSnapshot("bad");
    expect(badSnap.quarantined).toBe(true);
    expect(mockLs.setItemCalls).toBe(0);
    // Mutations on quarantined scope blocked (no memory drift!)
    expect(
      tempoBeatGridStoreActions.commit("bad", { ...createDefaultTempoParams(), offsetMs: 777 }).ok,
    ).toBe(false);
    expect(getTempoScopeSnapshot("bad").params.offsetMs).toBe(0);

    // Healthy sibling works & preserves quarantined entry
    expect(
      tempoBeatGridStoreActions.commit("good", { ...createDefaultTempoParams(), offsetMs: 300 }).ok,
    ).toBe(true);
    const savedAfterSibling = JSON.parse(mockLs.map.get(TEMPO_STORAGE_KEY) ?? "{}");
    expect(
      savedAfterSibling.quarantined.some((q: { scopeKey: string }) => q.scopeKey === "bad"),
    ).toBe(true);

    // Top-level corruption preserves raw bytes & blocks mutations & 3-point rollback on failure
    const brokenRaw = "{broken top-level json";
    mockLs.map.set(TEMPO_STORAGE_KEY, brokenRaw);
    tempoBeatGridStoreActions.resetForTesting({ clearStorage: false });
    mockLs.resetCounts();
    expect(getTempoScopeSnapshot("any").readOnlyCacheCorrupted).toBe(true);
    expect(mockLs.setItemCalls).toBe(0);
    expect(
      tempoBeatGridStoreActions.commit("any", { ...createDefaultTempoParams(), offsetMs: 100 }).ok,
    ).toBe(false);

    // Clear top-level corruption fails -> full 3-point rollback (raw bytes preserved!)
    mockLs.setThrowOnSet(new Error("QuotaExceededError"));
    expect(tempoBeatGridStoreActions.clearTopLevelCorruption().ok).toBe(false);
    expect(getTempoScopeSnapshot("any").readOnlyCacheCorrupted).toBe(true);
    expect(mockLs.map.get(TEMPO_STORAGE_KEY)).toBe(brokenRaw);
    mockLs.setThrowOnSet(null);

    // Readback mismatch rollback (when key originally absent -> removeItem!)
    tempoBeatGridStoreActions.resetForTesting({ clearStorage: true });
    mockLs.resetCounts();
    mockLs.setCorruptReadbackOnce("mismatch");
    expect(
      tempoBeatGridStoreActions.commit("rb", { ...createDefaultTempoParams(), offsetMs: 400 }).ok,
    ).toBe(false);
    expect(mockLs.removeItemCalls).toBeGreaterThanOrEqual(1);
    expect(mockLs.map.get(TEMPO_STORAGE_KEY)).toBeUndefined();
    expect(getTempoScopeSnapshot("rb").params.offsetMs).toBe(0);
    expect(getTempoScopeSnapshot("rb").historyCount).toBe(0);

    // Unhydrated / SecurityError safety
    const throwStorage = {
      get length() {
        return 0;
      },
      clear() {},
      getItem() {
        throw new Error("SecurityError");
      },
      key() {
        return null;
      },
      removeItem() {},
      setItem() {},
    } as Storage;
    setGlobal("localStorage", throwStorage);
    tempoBeatGridStoreActions.resetForTesting({ clearStorage: false });
    expect(tempoBeatGridStoreActions.commit("sec", createDefaultTempoParams()).ok).toBe(false);
    expect(MAX_TEMPO_STORAGE_BYTES).toBe(4_194_304);
  });

  it("シナリオ 4: 厳格 JSON スキャナ・CSV/Markdown/SVG サニタイズ境界", () => {
    // UTF-8 byte boundary (1,048,576 accept / 1,048,577 reject)
    const pad1 = MAX_TEMPO_PACK_BYTES - 2;
    expect(scanStrictJson(`"${"a".repeat(pad1)}"`).ok).toBe(true);
    expect(scanStrictJson(`"${"a".repeat(pad1 + 1)}"`).ok).toBe(false);

    // Depth boundary (16 accept / 17 reject)
    expect(
      scanStrictJson(`${"[".repeat(MAX_TEMPO_JSON_DEPTH)}${"]".repeat(MAX_TEMPO_JSON_DEPTH)}`).ok,
    ).toBe(true);
    expect(
      scanStrictJson(
        `${"[".repeat(MAX_TEMPO_JSON_DEPTH + 1)}${"]".repeat(MAX_TEMPO_JSON_DEPTH + 1)}`,
      ).ok,
    ).toBe(false);

    // AST node boundary (10,000 accept / 10,001 reject)
    const exactNodes = `[${new Array(MAX_TEMPO_PACK_NODES - 1).fill("0").join(",")}]`;
    const overNodes = `[${new Array(MAX_TEMPO_PACK_NODES).fill("0").join(",")}]`;
    expect(scanStrictJson(exactNodes).ok).toBe(true);
    expect(scanStrictJson(overNodes).ok).toBe(false);

    // Short escapes in object keys, control chars, lone surrogates, dup keys, polluted keys, __quarantined, overflow
    expect(scanStrictJson('{"a\\nb":1}').ok).toBe(false);
    expect(scanStrictJson('{"a\\tb":1}').ok).toBe(false);
    expect(scanStrictJson('{"a\\u0000b":1}').ok).toBe(false);
    expect(scanStrictJson('{"a\\u007fb":1}').ok).toBe(false);
    expect(scanStrictJson('{"a\\ufeffb":1}').ok).toBe(false);
    expect(scanStrictJson('{"a":"\\uD800"}').ok).toBe(false);
    expect(scanStrictJson('{"a":1,"a":2}').ok).toBe(false);
    expect(scanStrictJson('{"\\u005f\\u005fproto\\u005f\\u005f":{}}').ok).toBe(false);
    expect(scanStrictJson('{"\\u005f\\u005fquarantined":{}}').ok).toBe(false);
    expect(scanStrictJson('{"x":1e309}').ok).toBe(false);
    expect(scanStrictJson('{"x":-1e309}').ok).toBe(false);
    expect(scanStrictJson('\ufeff{"a":1}').ok).toBe(false);

    // CSV sanitizer: single BOM, invisible leading chars (\t/\r NOT skipped), pure negative preserved, URL vs local path
    const p = createDefaultTempoParams();
    const computed = computeTempoBeatGrid(p);
    const csv = exportTempoCueSheetCsv(p, computed);
    expect(csv.startsWith("\ufeff")).toBe(true);
    expect(csv.slice(1).includes("\ufeff")).toBe(false);
    expect(sanitizeCsvCell(-12.5)).toBe("-12.5");
    expect(sanitizeCsvCell("-42.5")).toBe("-42.5");
    expect(sanitizeCsvCell("\u00a0\u3000\u200b\t=CMD()")).toBe('"\'\u00a0\u3000\u200b\t=CMD()"');
    expect(sanitizeCsvCell("\u00a0\r+1")).toBe('"\'\u00a0\r+1"');
    expect(
      sanitizeCsvCell("see https://example.com/v1.0 and /Users/alice/secret.mp4 v1.0 1/2"),
    ).toBe("see https://example.com/v1.0 and [ローカルパス除外] v1.0 1/2");

    // Markdown sanitizer: HTML entity decode + invisible chars (incl 0x00ad/0x034f/0x202a/0x2061/0x00a0) up to 8 iter fail-closed
    expect(sanitizeMarkdownText("java&tab;script:alert(1)")).toBe("[blocked]");
    expect(sanitizeMarkdownText("java&newline;script:alert(1)")).toBe("[blocked]");
    expect(sanitizeMarkdownText("java&nbsp;script:alert(1)")).toBe("[blocked]");
    expect(sanitizeMarkdownText("java\u00ad\u034f\u202a\u2061script:alert(1)")).toBe("[blocked]");
    expect(sanitizeMarkdownText("j&#0;&#1;avascript:alert(1)")).toBe("[blocked]");
    expect(sanitizeMarkdownText("j&amp;amp;amp;amp;amp;amp;amp;amp;#97;vascript:alert(1)")).toBe(
      "[blocked]",
    );
    expect(sanitizeMarkdownText("/Users/bob/track.wav")).not.toContain("/Users/bob");
    const md = exportTempoCueSheetMarkdown(p, computed);
    expect(md).toContain("可変テンポ・拍子グリッド");

    // SVG export: resolved HEX (zero var(--)), zero external ref, XML escaped
    const svgParams = {
      ...p,
      tempoNodes: [{ ...p.tempoNodes[0], label: "<script>&\"'" }],
    };
    const svg = exportTempoCurveSvg(svgParams, computeTempoBeatGrid(svgParams), "dark");
    expect(svg).toContain('viewBox="0 0 640 220"');
    expect(svg).not.toContain("var(--");
    expect(svg).not.toContain("href=");
  });

  it("シナリオ 5 (本物 DOM + StrictMode): 初期折りたたみ setItem 0 回・折りたたみ時破損/隔離バナー＆モーダル可視・LIFO Escape・FileReader・確認モーダル2連打・blob 3点検証・ボタンキーボード防御・テーマ規約", async () => {
    // 1. Source theme compliance check
    const panelSource = readFileSync(
      resolve(process.cwd(), "src/features/timeline/TempoBeatGridStudioPanel.tsx"),
      "utf8",
    );
    expect(panelSource).not.toMatch(/disabled:opacity-/);
    expect(panelSource).not.toMatch(/\bopacity-(?:30|40|45|50|60|70|80|95)\b/);
    expect(panelSource).not.toMatch(/rgba\(/);
    expect(panelSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSource).not.toMatch(/\btruncate\b/);
    expect(panelSource).not.toMatch(/maxLength=/);
    expect(panelSource).not.toMatch(/\b(?:bg|border|text)-(?:white|black)\b/);
    expect(panelSource).not.toMatch(/window\.addEventListener\("keydown"/);
    expect(panelSource).not.toMatch(/text-\[\d+\.\d+px\]/);
    expect(panelSource).not.toMatch(/text-\[[0-9]px\]/);

    // 2. MarkersBeatPanel initial collapsed -> 0 setItem calls (even with corrupted storage!)
    mockLs.map.set(TEMPO_STORAGE_KEY, "{corrupt");
    tempoBeatGridStoreActions.resetForTesting({ clearStorage: false });
    mockLs.resetCounts();

    const mCollapsed = mountStrict(
      createElement(MarkersBeatPanel, {
        markers: [],
        beatConfig: createDefaultBeatGridConfig(),
        playheadMs: 0,
        totalDurationMs: 60_000,
        onChangeMarkers: () => {},
        onChangeBeatConfig: () => {},
        onSeekMs: () => {},
      }),
    );
    expect(mockLs.setItemCalls).toBe(0);

    // Collapsed panel STILL shows single role="alert" banner & clear button!
    const studioPanel = must(
      mCollapsed.container.byTestId("tempo-beat-grid-panel"),
      "studio panel",
    );
    expect(studioPanel.allByRole("alert")).toHaveLength(1);
    expect(studioPanel.byTestId("tempo-clear-recovery-btn")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(mCollapsed.window.keydownListenerCount).toBe(0);

    // Clear recovery modal visible even when collapsed + LIFO Escape!
    act(() => {
      callHandler(must(studioPanel.byTestId("tempo-clear-recovery-btn"), "clearBtn"), "onClick");
    });
    expect(studioPanel.byTestId("tempo-confirm-modal")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // LIFO 2-layer test
    let outerFired = false;
    const unregisterOuter = registerModalEscapeHandler(() => {
      outerFired = true;
    });
    act(() => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(outerFired).toBe(true);
    unregisterOuter();
    expect(hasActiveModalEscapeHandler()).toBe(true);
    act(() => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(studioPanel.byTestId("tempo-confirm-modal")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Confirm clear corruption with double-click (WeakSet single execution + setItemCalls === 1)
    act(() => {
      callHandler(must(studioPanel.byTestId("tempo-clear-recovery-btn"), "clearBtn"), "onClick");
    });
    const okBtn = must(studioPanel.byTestId("tempo-confirm-ok"), "okBtn");
    mockLs.resetCounts();
    act(() => {
      callHandler(okBtn, "onClick", { nativeEvent: { id: 1 } });
      callHandler(okBtn, "onClick", { nativeEvent: { id: 2 } });
    });
    expect(mockLs.setItemCalls).toBe(1);
    expect(getTempoScopeSnapshot("__default__").readOnlyCacheCorrupted).toBe(false);
    expect(studioPanel.allByRole("alert")).toHaveLength(0);
    expect(studioPanel.allByRole("status")).toHaveLength(1);
    mCollapsed.unmount();

    // 3. Expanded studio tests: FileReader lifecycle, abort BEFORE 0B check, blob URL 3-point validation, button key guard
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    setGlobal(
      "URL",
      class extends URL {
        static override createObjectURL(): string {
          const u = `blob:http://localhost/tempo-${createdUrls.length + 1}`;
          createdUrls.push(u);
          return u;
        }
        static override revokeObjectURL(u: string): void {
          revokedUrls.push(u);
        }
      },
    );

    const m = mountStrict(
      createElement(TempoBeatGridStudioPanel, { scopeKey: "dom_s1", defaultExpanded: true }),
    );
    const fileInput = must(m.container.byTestId("import-tempo-file-input"), "fileInput");
    const validPack = JSON.stringify({
      format: TEMPO_PACK_FORMAT,
      version: TEMPO_PACK_VERSION,
      notice: "local",
      scopeKey: "dom_s1",
      exportedAt: "deterministic",
      params: { ...createDefaultTempoParams(), offsetMs: 250 },
    });

    // Start valid read, then select 0B file -> aborts first reader silently + shows 0B alert!
    fileInput.files = [{ size: validPack.length, name: "a.json" }];
    act(() => {
      callHandler(fileInput, "onChange");
    });
    expect(MockFileReader.instances).toHaveLength(1);
    const reader1 = MockFileReader.instances[0];
    expect(fileInput.value).toBe("");

    fileInput.files = [{ size: 0, name: "empty.json" }];
    act(() => {
      callHandler(fileInput, "onChange");
    });
    expect(reader1.aborted).toBe(true);
    expect(m.container.allByRole("alert")).toHaveLength(1);
    expect(m.container.byTestId("tempo-studio-alert")?.textContent).toContain("0 バイト");

    // Late onload from aborted reader1 MUST be ignored
    act(() => {
      reader1.emitLoad(validPack);
    });
    expect(m.container.byTestId("tempo-confirm-modal")).toBeNull();

    // External onabort shows error alert
    fileInput.files = [{ size: validPack.length, name: "b.json" }];
    act(() => {
      callHandler(fileInput, "onChange");
    });
    const reader2 = MockFileReader.instances[1];
    act(() => {
      reader2.emitExternalAbort();
    });
    expect(m.container.byTestId("tempo-studio-alert")?.textContent).toContain("中断");

    // Valid import -> confirm Cancel keeps state -> reopen -> Confirm commits!
    fileInput.files = [{ size: validPack.length, name: "c.json" }];
    act(() => {
      callHandler(fileInput, "onChange");
    });
    const reader3 = MockFileReader.instances[2];
    act(() => {
      reader3.emitLoad(validPack);
    });
    expect(m.container.byTestId("tempo-confirm-modal")).not.toBeNull();
    act(() => {
      callHandler(must(m.container.byTestId("tempo-confirm-cancel"), "cancel"), "onClick");
    });
    expect(getTempoScopeSnapshot("dom_s1").params.offsetMs).toBe(0);

    // Collapse closes body-only import confirm modal
    fileInput.files = [{ size: validPack.length, name: "d.json" }];
    act(() => {
      callHandler(fileInput, "onChange");
    });
    act(() => {
      MockFileReader.instances[3].emitLoad(validPack);
    });
    expect(m.container.byTestId("tempo-confirm-modal")).not.toBeNull();
    act(() => {
      callHandler(must(m.container.byTestId("tempo-beat-grid-toggle"), "toggle"), "onClick");
    });
    expect(m.container.byTestId("tempo-confirm-modal")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Re-expand and test all 4 exports (blob URL 3-point validation + anchor removed + revoked)
    act(() => {
      callHandler(must(m.container.byTestId("tempo-beat-grid-toggle"), "toggle"), "onClick");
    });
    for (const id of [
      "export-tempo-json",
      "export-tempo-csv",
      "export-tempo-md",
      "export-tempo-svg",
    ]) {
      act(() => {
        callHandler(must(m.container.byTestId(id), id), "onClick");
      });
    }
    expect(createdUrls).toHaveLength(4);
    expect(revokedUrls).toEqual(createdUrls);
    expect(m.document.body.findAll((el) => el.tagName === "A")).toHaveLength(0);

    // Button keyboard guard: Enter with IME / repeat / alt / ctrl / meta calls preventDefault; Ctrl+S NOT blocked!
    const presetBtn = must(m.container.byTestId("tempo-preset-anime_op_halftime"), "presetBtn");
    for (const badEv of [
      { key: "Enter", isComposing: true },
      { key: "Enter", keyCode: 229 },
      { key: " ", repeat: true },
      { key: "Enter", altKey: true },
      { key: "Enter", ctrlKey: true },
      { key: "Enter", metaKey: true },
    ]) {
      expect(callHandler(presetBtn, "onKeyDown", badEv).defaultPrevented).toBe(true);
    }
    expect(callHandler(presetBtn, "onKeyDown", { key: "s", ctrlKey: true }).defaultPrevented).toBe(
      false,
    );
    expect(callHandler(presetBtn, "onKeyDown", { key: "1", altKey: true }).defaultPrevented).toBe(
      false,
    );
    expect(callHandler(presetBtn, "onKeyDown", { key: "s", metaKey: true }).defaultPrevented).toBe(
      false,
    );

    // Bare 'm' inside studio stops propagation so parent MarkersBeatPanel won't add marker
    const panelRoot = must(m.container.byTestId("tempo-beat-grid-panel"), "panelRoot");
    expect(callHandler(panelRoot, "onKeyDown", { key: "m" }).propagationStopped).toBe(true);
    expect(callHandler(panelRoot, "onKeyDown", { key: "M" }).propagationStopped).toBe(true);

    // Numeric field invalid Enter -> role="alert" + aria-invalid; blur clears cleanly!
    const offsetInput = must(m.container.byTestId("tempo-offset-input"), "offsetInput");
    act(() => {
      callHandler(offsetInput, "onChange", { target: { value: "99999" } });
    });
    act(() => {
      callHandler(offsetInput, "onKeyDown", { key: "Enter" });
    });
    expect(offsetInput.getAttribute("aria-invalid")).toBe("true");
    expect(m.container.allByRole("alert")).toHaveLength(1);
    act(() => {
      callHandler(offsetInput, "onBlur");
    });
    expect(offsetInput.getAttribute("aria-invalid")).toBeNull();

    // Regression (#2266-2): valid numeric onBlur commits WITHOUT pressing Enter!
    act(() => {
      callHandler(offsetInput, "onChange", { target: { value: "500" } });
    });
    act(() => {
      callHandler(offsetInput, "onBlur");
    });
    expect(getTempoScopeSnapshot("dom_s1").params.offsetMs).toBe(500);

    // Regression (#2266-3): fullwidth "２．５" in conv-time-input applies probeTimeSec = 2.5 (NOT 0!)
    const convTimeInput = must(m.container.byTestId("conv-time-input"), "convTimeInput");
    act(() => {
      callHandler(convTimeInput, "onChange", { target: { value: "２．５" } });
    });
    act(() => {
      callHandler(must(m.container.byTestId("conv-time-apply"), "convTimeApply"), "onClick");
    });
    expect(getTempoScopeSnapshot("dom_s1").params.probeTimeSec).toBeCloseTo(2.5, 6);

    // Regression (#2266-1): inline editing of first tempo node (beat 0 BPM) & first time sig (bar 1) + lock disables edit
    const firstBpmEdit = must(m.container.byTestId("tempo-node-edit-bpm-tn_0"), "firstBpmEdit");
    act(() => {
      callHandler(firstBpmEdit, "onBlur", { target: { value: "135" } });
    });
    expect(getTempoScopeSnapshot("dom_s1").params.tempoNodes[0].bpm).toBe(135);

    const firstNumEdit = must(m.container.byTestId("ts-node-edit-num-ts_1"), "firstNumEdit");
    const firstDenEdit = must(m.container.byTestId("ts-node-edit-den-ts_1"), "firstDenEdit");
    act(() => {
      callHandler(firstNumEdit, "onChange", { target: { value: "6" } });
    });
    act(() => {
      callHandler(firstDenEdit, "onChange", { target: { value: "8" } });
    });
    expect(getTempoScopeSnapshot("dom_s1").params.timeSignatures[0]).toMatchObject({
      barNumber: 1,
      numerator: 6,
      denominator: 8,
    });

    // Locking node disables its inline BPM input
    act(() => {
      callHandler(must(m.container.byTestId("tempo-node-lock-tn_0"), "lockTn0"), "onClick");
    });
    expect(must(m.container.byTestId("tempo-node-edit-bpm-tn_0"), "lockedBpmEdit").disabled).toBe(
      true,
    );

    // Regression (#2266-5): 240 BPM @ 600s avgBpm consistency, Markdown omission notice, smooth ramp curve samples
    const fastLong = computeTempoBeatGrid({
      ...createDefaultTempoParams(),
      tempoNodes: [
        { id: "t0", beatPosition: 0, bpm: 240, transition: "step", label: "", locked: false },
      ],
      durationSec: 600,
    });
    expect(fastLong.metrics.averageBpm).toBeCloseTo(240, 6);

    const mdDefault = exportTempoCueSheetMarkdown(
      createDefaultTempoParams(),
      computeTempoBeatGrid(createDefaultTempoParams()),
    );
    expect(mdDefault).toContain("省略");

    const waltzCurve = computeTempoBeatGrid(getTempoPreset("waltz_accelerando").params);
    expect(waltzCurve.curveSamples.length).toBeGreaterThan(10);

    // Unmount cleans up modal escape handler
    m.unmount();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Regression (#2266-4): prototype-inherited localStorage works safely
    const protoHost = Object.getPrototypeOf(globalThis) as Record<string, unknown>;
    const hadProtoLs = Object.hasOwn(protoHost, "localStorage");
    const prevProtoDesc = Object.getOwnPropertyDescriptor(protoHost, "localStorage");
    const ownLsDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    try {
      delete (globalThis as Record<string, unknown>).localStorage;
      Object.defineProperty(protoHost, "localStorage", {
        value: mockLs.storage,
        configurable: true,
        writable: true,
      });
      tempoBeatGridStoreActions.resetForTesting({ clearStorage: false });
      expect(
        tempoBeatGridStoreActions.commit("proto_scope", {
          ...createDefaultTempoParams(),
          offsetMs: 321,
        }).ok,
      ).toBe(true);
    } finally {
      if (hadProtoLs && prevProtoDesc)
        Object.defineProperty(protoHost, "localStorage", prevProtoDesc);
      else delete protoHost.localStorage;
      if (ownLsDesc) Object.defineProperty(globalThis, "localStorage", ownLsDesc);
    }
  });
});
