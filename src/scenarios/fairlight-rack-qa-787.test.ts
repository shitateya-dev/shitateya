import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerModalEscapeHandler } from "../app/useStudioShortcuts";
import { createMockAudio3dIpcBridge } from "../features/audio/audio3dIpcBridge";
import {
  BAND_DEFAULT_PALETTE,
  createDefaultFairlightChain,
  type FairlightAudioChain,
  updateEqBandInChain,
} from "../features/audio/audioDspTypes";
import {
  FairlightRackPanel,
  type FairlightRackPanelProps,
} from "../features/audio/FairlightRackPanel";
import { fairlightStudioActions } from "../features/audio/fairlightStudioStore";
import {
  type AudioContextLike,
  FairlightWebAudioEngine,
} from "../features/audio/fairlightWebAudioEngine";
import type { AudioSpectrumAnalysisDto_Serialize } from "../generated/bindings";

// ---------------------------------------------------------------------------
// Minimal real DOM + pointer/keyboard/IME harness for React 19 createRoot()
// Zero dependency on dist/assets or external DOM packages.
// ---------------------------------------------------------------------------

type AnyListener = (ev: Record<string, unknown>) => void;

class HarnessNode {
  nodeType: number;
  nodeName: string;
  parentNode: HarnessNode | null = null;
  childNodes: HarnessNode[] = [];
  ownerDocument: HarnessDocument | null;
  protected listeners = new Map<string, Array<{ fn: AnyListener; capture: boolean }>>();

  constructor(nodeType: number, nodeName: string, doc: HarnessDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }
  get firstChild(): HarnessNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): HarnessNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): HarnessNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  get previousSibling(): HarnessNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }
  get parentElement(): HarnessElement | null {
    return this.parentNode instanceof HarnessElement ? this.parentNode : null;
  }
  appendChild<T extends HarnessNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends HarnessNode>(child: T, ref: HarnessNode | null): T {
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
  removeChild<T extends HarnessNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.childNodes.some((c) => c.contains(target));
  }
  addEventListener(type: string, fn: AnyListener, opt?: boolean | AddEventListenerOptions): void {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type) ?? [];
    if (!list.some((item) => item.fn === fn && item.capture === capture)) {
      list.push({ fn, capture });
      this.listeners.set(type, list);
    }
  }
  removeEventListener(
    type: string,
    fn: AnyListener,
    opt?: boolean | AddEventListenerOptions,
  ): void {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  getListeners(type: string): Array<{ fn: AnyListener; capture: boolean }> {
    return [...(this.listeners.get(type) ?? [])];
  }
  dispatchEvent(raw: Record<string, unknown>): boolean {
    const type = String(raw.type);
    const target = (raw.target ?? this) as HarnessNode;
    const bubbles = Boolean(raw.bubbles);
    let defaultPrevented = false;
    let propagationStopped = false;
    let immediateStopped = false;
    const ev: Record<string, unknown> = {
      ...raw,
      type,
      target,
      currentTarget: target,
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault: () => {
        defaultPrevented = true;
      },
      stopPropagation: () => {
        propagationStopped = true;
      },
      stopImmediatePropagation: () => {
        immediateStopped = true;
        propagationStopped = true;
      },
    };
    const path: HarnessNode[] = [];
    let cur: HarnessNode | null = target;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    for (let i = path.length - 1; i >= 0; i -= 1) {
      if (propagationStopped || immediateStopped) break;
      ev.currentTarget = path[i];
      for (const entry of path[i].getListeners(type).filter((x) => x.capture)) {
        if (immediateStopped) break;
        entry.fn(ev);
      }
    }
    for (let i = 0; i < path.length; i += 1) {
      if (propagationStopped || immediateStopped) break;
      if (i > 0 && !bubbles) break;
      ev.currentTarget = path[i];
      for (const entry of path[i].getListeners(type).filter((x) => !x.capture)) {
        if (immediateStopped) break;
        entry.fn(ev);
      }
    }
    return !defaultPrevented;
  }
}

class HarnessText extends HarnessNode {
  data: string;
  constructor(text: string, doc: HarnessDocument) {
    super(3, "#text", doc);
    this.data = text;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(v: string) {
    this.data = v;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = v;
  }
}

class HarnessComment extends HarnessNode {
  data: string;
  constructor(text: string, doc: HarnessDocument) {
    super(8, "#comment", doc);
    this.data = text;
  }
}

class HarnessElement extends HarnessNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  isContentEditable = false;
  rect: DOMRect = {
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width: 520,
    height: 188,
    right: 520,
    bottom: 188,
    toJSON: () => ({}),
  };
  throwOnSetPointerCapture = false;
  private capturedPointers = new Set<number>();

  constructor(tag: string, doc: HarnessDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ns === "http://www.w3.org/1999/xhtml" ? tag.toUpperCase() : tag, doc);
    this.tagName = ns === "http://www.w3.org/1999/xhtml" ? tag.toUpperCase() : tag;
    this.namespaceURI = ns;
  }
  get type(): string {
    return this.attrs.get("type") ?? "";
  }
  set type(v: string) {
    this.attrs.set("type", v);
  }
  get className(): string {
    return this.attrs.get("class") ?? "";
  }
  set className(v: string) {
    this.attrs.set("class", v);
  }
  get options(): HarnessElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => (c instanceof HarnessText || c instanceof HarnessElement ? c.textContent : ""))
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
  getBoundingClientRect(): DOMRect {
    return this.rect;
  }
  setPointerCapture(pointerId: number): void {
    if (this.throwOnSetPointerCapture) {
      throw new Error("Synthetic pointer capture failure");
    }
    this.capturedPointers.add(pointerId);
  }
  hasPointerCapture(pointerId: number): boolean {
    return this.capturedPointers.has(pointerId);
  }
  releasePointerCapture(pointerId: number): void {
    this.capturedPointers.delete(pointerId);
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  select(): void {}
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
    this.dispatchEvent({ type: "blur", bubbles: false });
    this.dispatchEvent({ type: "focusout", bubbles: true });
  }
  getContext(): null {
    return null;
  }
  findAll(pred: (el: HarnessElement) => boolean): HarnessElement[] {
    const out: HarnessElement[] = [];
    const visit = (node: HarnessNode) => {
      if (node instanceof HarnessElement && pred(node)) out.push(node);
      for (const child of node.childNodes) visit(child);
    };
    visit(this);
    return out;
  }
  findByTestId(testId: string): HarnessElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === testId)[0] ?? null;
  }
  findByAttr(name: string, val: string): HarnessElement | null {
    return this.findAll((el) => el.getAttribute(name) === val)[0] ?? null;
  }
  querySelector(selector: string): HarnessElement | null {
    const attrMatch = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(selector);
    if (attrMatch) return this.findByAttr(attrMatch[1], attrMatch[2]);
    if (selector === '[role="dialog"][aria-modal="true"]') {
      return (
        this.findAll(
          (el) => el.getAttribute("role") === "dialog" && el.getAttribute("aria-modal") === "true",
        )[0] ?? null
      );
    }
    return null;
  }
  querySelectorAll(selector: string): HarnessElement[] {
    const el = this.querySelector(selector);
    return el ? [el] : [];
  }
}

class HarnessDocument extends HarnessNode {
  body: HarnessElement;
  documentElement: HarnessElement;
  activeElement: HarnessElement;
  defaultView: HarnessWindow;

  constructor(win: HarnessWindow) {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.defaultView = win;
    this.documentElement = new HarnessElement("html", this);
    this.body = new HarnessElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
  }
  createElement(tag: string): HarnessElement {
    return new HarnessElement(tag, this);
  }
  createElementNS(ns: string, tag: string): HarnessElement {
    return new HarnessElement(tag, this, ns);
  }
  createTextNode(text: string): HarnessText {
    return new HarnessText(text, this);
  }
  createComment(text: string): HarnessComment {
    return new HarnessComment(text, this);
  }
  querySelector(selector: string): HarnessElement | null {
    return this.documentElement.querySelector(selector);
  }
  querySelectorAll(selector: string): HarnessElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

class HarnessWindow {
  private listeners = new Map<string, Array<{ fn: AnyListener; capture: boolean }>>();
  document: HarnessDocument;
  navigator = { userAgent: "vitest" };
  location = { href: "http://localhost/" };
  history = { replaceState: () => {} };
  HTMLElement = HarnessElement;
  HTMLInputElement = HarnessElement;
  HTMLTextAreaElement = HarnessElement;
  HTMLSelectElement = HarnessElement;
  HTMLIFrameElement = class HTMLIFrameElement {};
  SVGElement = HarnessElement;
  Node = HarnessNode;
  Event = class {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  };
  localStorage: Storage;

  constructor() {
    this.document = new HarnessDocument(this);
    const map = new Map<string, string>();
    this.localStorage = {
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      getItem: (k) => map.get(k) ?? null,
      key: (i) => Array.from(map.keys())[i] ?? null,
      removeItem: (k) => {
        map.delete(k);
      },
      setItem: (k, v) => {
        map.set(k, String(v));
      },
    };
  }
  addEventListener(type: string, fn: AnyListener, opt?: boolean | AddEventListenerOptions): void {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type) ?? [];
    if (!list.some((item) => item.fn === fn && item.capture === capture)) {
      list.push({ fn, capture });
      this.listeners.set(type, list);
    }
  }
  removeEventListener(
    type: string,
    fn: AnyListener,
    opt?: boolean | AddEventListenerOptions,
  ): void {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  listenerCount(type: string): number {
    return this.listeners.get(type)?.length ?? 0;
  }
  dispatchEvent(raw: Record<string, unknown>): boolean {
    const type = String(raw.type);
    let defaultPrevented = false;
    let propagationStopped = false;
    const ev: Record<string, unknown> = {
      ...raw,
      type,
      target: raw.target ?? this,
      currentTarget: this,
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault: () => {
        defaultPrevented = true;
      },
      stopPropagation: () => {
        propagationStopped = true;
      },
    };
    const list = [...(this.listeners.get(type) ?? [])];
    for (const entry of list.filter((x) => x.capture)) {
      if (propagationStopped) break;
      entry.fn(ev);
    }
    for (const entry of list.filter((x) => !x.capture)) {
      if (propagationStopped) break;
      entry.fn(ev);
    }
    return !defaultPrevented;
  }
  requestAnimationFrame(): number {
    return 1;
  }
  cancelAnimationFrame(): void {}
  getComputedStyle(): Record<string, string> {
    return {};
  }
  matchMedia() {
    return { matches: false, addEventListener: () => {}, removeEventListener: () => {} };
  }
}

interface EnvHandle {
  win: HarnessWindow;
  doc: HarnessDocument;
  container: HarnessElement;
  cleanup: () => void;
}

function createHarnessEnv(): EnvHandle {
  const win = new HarnessWindow();
  const doc = win.document;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("HTMLElement", HarnessElement);
  vi.stubGlobal("HTMLInputElement", HarnessElement);
  vi.stubGlobal("HTMLTextAreaElement", HarnessElement);
  vi.stubGlobal("HTMLSelectElement", HarnessElement);
  vi.stubGlobal("SVGElement", HarnessElement);
  vi.stubGlobal("Node", HarnessNode);
  vi.stubGlobal("navigator", win.navigator);
  vi.stubGlobal("localStorage", win.localStorage);
  return {
    win,
    doc,
    container,
    cleanup: () => {
      vi.unstubAllGlobals();
    },
  };
}

function invokeReactProp(el: HarnessElement, propName: string, ev: Record<string, unknown>): void {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) throw new Error(`Missing __reactProps$ on <${el.tagName}>`);
  const props = (el as unknown as Record<string, Record<string, unknown>>)[key];
  const fn = props[propName];
  if (typeof fn !== "function") {
    throw new Error(`Missing handler ${propName} on <${el.tagName}>`);
  }
  (fn as (arg: Record<string, unknown>) => void)(ev);
}

function setReactInputValue(el: HarnessElement, value: string): void {
  el.value = value;
  el.attrs.set("value", value);
  invokeReactProp(el, "onChange", {
    target: el,
    currentTarget: el,
    preventDefault: () => {},
    stopPropagation: () => {},
  });
}

function makeSampleSpectrum(): AudioSpectrumAnalysisDto_Serialize {
  return {
    durationSec: 2.0,
    sampleRateHz: 48_000,
    channels: 2,
    rmsDb: -18.2,
    peakDb: -2.4,
    leftRmsDb: -18.0,
    rightRmsDb: -18.5,
    dominantFrequencyHz: 1_000,
    eqResponseCurve: [],
    spectrumBands: [
      { label: "Sub", lowHz: 20, highHz: 60, centerHz: 40, energyDb: -42 },
      { label: "Mid", lowHz: 500, highHz: 2_000, centerHz: 1_000, energyDb: -14 },
    ],
  };
}

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeMockAudioContext(): AudioContextLike {
  const mkParam = (v = 0) => ({
    value: v,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  });
  const mkNode = () => ({
    connect: vi.fn().mockReturnThis(),
    disconnect: vi.fn(),
  });
  return {
    state: "suspended",
    currentTime: 0,
    sampleRate: 48_000,
    destination: mkNode() as unknown as AudioContextLike["destination"],
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createGain: () => ({ ...mkNode(), gain: mkParam(1) }) as never,
    createBiquadFilter: () =>
      ({
        ...mkNode(),
        type: "peaking",
        frequency: mkParam(1000),
        Q: mkParam(1),
        gain: mkParam(0),
      }) as never,
    createDynamicsCompressor: () =>
      ({
        ...mkNode(),
        threshold: mkParam(-18),
        knee: mkParam(6),
        ratio: mkParam(3),
        attack: mkParam(0.01),
        release: mkParam(0.12),
        reduction: 0,
      }) as never,
    createStereoPanner: () => ({ ...mkNode(), pan: mkParam(0) }) as never,
    createDelay: () => ({ ...mkNode(), delayTime: mkParam(0) }) as never,
    createAnalyser: () =>
      ({
        ...mkNode(),
        fftSize: 2048,
        frequencyBinCount: 1024,
        minDecibels: -96,
        maxDecibels: 0,
        smoothingTimeConstant: 0.7,
        getByteFrequencyData: vi.fn(),
        getFloatFrequencyData: vi.fn(),
        getFloatTimeDomainData: vi.fn(),
      }) as never,
    createBuffer: (_ch: number, len: number, sr: number) =>
      ({
        sampleRate: sr,
        length: len,
        duration: len / sr,
        numberOfChannels: 2,
        getChannelData: () => new Float32Array(len),
      }) as never,
    createBufferSource: () =>
      ({
        ...mkNode(),
        buffer: null,
        loop: false,
        playbackRate: mkParam(1),
        start: vi.fn(),
        stop: vi.fn(),
      }) as never,
    createChannelSplitter: () => mkNode() as never,
    createChannelMerger: () => mkNode() as never,
    createConvolver: () => ({ ...mkNode(), buffer: null, normalize: true }) as never,
    createOscillator: () =>
      ({
        ...mkNode(),
        type: "sine",
        frequency: mkParam(440),
        start: vi.fn(),
        stop: vi.fn(),
      }) as never,
  } as unknown as AudioContextLike;
}

function srgbToLinear(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}
function lum(hex: string): number {
  const h = hex.replace("#", "");
  return (
    0.2126 * srgbToLinear(Number.parseInt(h.slice(0, 2), 16)) +
    0.7152 * srgbToLinear(Number.parseInt(h.slice(2, 4), 16)) +
    0.0722 * srgbToLinear(Number.parseInt(h.slice(4, 6), 16))
  );
}
function contrast(fg: string, bg: string): number {
  const a = lum(fg);
  const b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
function composite(fg: string, bg: string, alpha: number): string {
  const fc = fg.replace("#", "");
  const bc = bg.replace("#", "");
  const ch = (i: number) =>
    Math.round(
      Number.parseInt(fc.slice(i, i + 2), 16) * alpha +
        Number.parseInt(bc.slice(i, i + 2), 16) * (1 - alpha),
    )
      .toString(16)
      .padStart(2, "0");
  return `#${ch(0)}${ch(2)}${ch(4)}`;
}
function parseToken(css: string, blockRe: RegExp, name: string): string {
  const block = css.match(blockRe)?.[1] ?? "";
  const m = block.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
  if (!m) throw new Error(`Missing token ${name}`);
  return m[1];
}

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Expected ${label} to exist`);
  return value;
}

describe("FairlightRackPanel QA 堅牢化・レスポンシブ・直接操作・IME・非同期・配色 (Issue #787)", () => {
  let env: EnvHandle | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    env = createHarnessEnv();
    fairlightStudioActions.resetForTesting();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    fairlightStudioActions.resetForTesting();
    env?.cleanup();
    env = null;
    vi.restoreAllMocks();
  });

  const mountPanel = async (props: FairlightRackPanelProps) => {
    if (!env) throw new Error("Missing env");
    if (!root) {
      root = createRoot(env.container as unknown as Element);
    }
    await act(async () => {
      root?.render(createElement(FairlightRackPanel, props));
    });
  };

  it("シナリオ 1: 上部 2 段ヘッダー・試聴バー・操作バー・EQ・ダイナミクスが 390px 折り返し契約を満たす（mixer / bypass / 長ラベル / IPC 展開含む）", () => {
    const bypassed = createDefaultFairlightChain();
    bypassed.enabled = false;
    const html = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        chain: bypassed,
        targetOptions: [
          {
            id: "track:long",
            label: "とても長いオーディオトラック名_ナレーション本番収録テスト_20261223",
          },
        ],
        selectedTargetId: "track:long",
        boundClipSyncStatus: {
          mode: "synced",
          clipId: "clip-1",
          clipName: "非常に長い音声クリップファイル名_interview_final_master.wav",
        },
        ipcDrawerOpen: true,
      }),
    );

    const row1Tag = html.match(/<header[^>]*data-testid="fairlight-header-row-1"[^>]*>/)?.[0] ?? "";
    const row2Tag = html.match(/<div[^>]*data-testid="fairlight-header-row-2"[^>]*>/)?.[0] ?? "";
    const previewTag = html.match(/<div[^>]*data-testid="fairlight-preview-bar"[^>]*>/)?.[0] ?? "";
    expect(row1Tag).toContain("flex-wrap");
    expect(row2Tag).toContain("flex-wrap");
    expect(previewTag).toContain("flex-wrap");
    expect(html).toContain('data-testid="fairlight-bypass-badge"');
    expect(html).toContain("grid-cols-1 gap-x-2.5 gap-y-0.5 sm:grid-cols-2");
    expect(html).toContain("grid-cols-1 gap-x-2 gap-y-0.5 p-2 sm:grid-cols-3");
    expect(html).toContain("bg-[var(--meter-track-bg)]");
  });

  it("シナリオ 2: EQ バンドノブの setPointerCapture 失敗フォールバック、単一コミット、全中断パス、再操作復帰、HPF/LPF 保護、無変化抑止", async () => {
    const onChange = vi.fn<(next: FairlightAudioChain, meta?: { immediate?: boolean }) => void>();
    const modalEsc = vi.fn();
    const unregisterModal = registerModalEscapeHandler(modalEsc);
    try {
      let currentChain = createDefaultFairlightChain();
      const render = () =>
        mountPanel({
          projectId: "p1",
          selectedTargetId: "track:a1",
          chain: currentChain,
          onChange: (next, meta) => {
            onChange(next, meta);
            currentChain = next;
          },
        });

      await render();
      const svg = must(must(env, "env").container.findByTestId("fairlight-eq-svg"), "element");
      const band3 = must(
        must(env, "env").container.findByAttr("data-eq-band-node", "3"),
        "element",
      );
      svg.throwOnSetPointerCapture = true;

      const mkPtr = (overrides: Record<string, unknown> = {}) => ({
        pointerId: 7,
        button: 0,
        isPrimary: true,
        clientX: 260,
        clientY: 94,
        preventDefault: () => {},
        stopPropagation: () => {},
        ...overrides,
      });

      // 1. 右クリック / 非主ポインターは無視
      await act(async () => {
        invokeReactProp(band3, "onPointerDown", mkPtr({ button: 2 }));
        invokeReactProp(band3, "onPointerDown", mkPtr({ isPrimary: false }));
        must(env, "env").win.dispatchEvent({
          type: "pointermove",
          pointerId: 7,
          clientX: 300,
          clientY: 50,
        });
        must(env, "env").win.dispatchEvent({
          type: "pointerup",
          pointerId: 7,
          clientX: 300,
          clientY: 50,
        });
      });
      expect(onChange).toHaveBeenCalledTimes(0);

      // 2. setPointerCapture が例外を投げても window フォールバックで単一コミット
      await act(async () => {
        invokeReactProp(band3, "onPointerDown", mkPtr());
        // 別 pointerId・NaN・ゼロ幅はすべて無視
        must(env, "env").win.dispatchEvent({
          type: "pointermove",
          pointerId: 99,
          clientX: 380,
          clientY: 30,
        });
        must(env, "env").win.dispatchEvent({
          type: "pointermove",
          pointerId: 7,
          clientX: Number.NaN,
          clientY: 30,
        });
        must(env, "env").win.dispatchEvent({
          type: "pointermove",
          pointerId: 7,
          clientX: 320,
          clientY: 45,
        });
      });
      expect(onChange).toHaveBeenCalledTimes(0);
      await act(async () => {
        must(env, "env").win.dispatchEvent({
          type: "pointerup",
          pointerId: 7,
          clientX: 320,
          clientY: 45,
        });
        // 通常 pointerup 後の lostpointercapture は二重処理しない
        invokeReactProp(svg, "onLostPointerCapture", mkPtr());
      });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange.mock.calls[0][1]).toEqual({ immediate: true });
      expect(onChange.mock.calls[0][0].eq.bands[3].gainDb).toBeGreaterThan(0);

      // 3. 変化なしクリックは 0 コミット
      onChange.mockClear();
      await render();
      await act(async () => {
        invokeReactProp(band3, "onPointerDown", mkPtr({ pointerId: 8 }));
        must(env, "env").win.dispatchEvent({ type: "pointerup", pointerId: 8 });
      });
      expect(onChange).toHaveBeenCalledTimes(0);

      // 4. ゼロ寸法 rect の pointermove は無視
      svg.rect = { ...svg.rect, width: 0, height: 0, right: 0, bottom: 0 };
      await act(async () => {
        invokeReactProp(band3, "onPointerDown", mkPtr({ pointerId: 9 }));
        must(env, "env").win.dispatchEvent({
          type: "pointermove",
          pointerId: 9,
          clientX: 300,
          clientY: 30,
        });
        must(env, "env").win.dispatchEvent({ type: "pointerup", pointerId: 9 });
      });
      expect(onChange).toHaveBeenCalledTimes(0);
      svg.rect = { ...svg.rect, width: 520, height: 188, right: 520, bottom: 188 };

      // 5. Escape 中断（背後モーダルを先取りして閉じず 0 コミット）
      await act(async () => {
        invokeReactProp(band3, "onPointerDown", mkPtr({ pointerId: 10 }));
        must(env, "env").win.dispatchEvent({
          type: "pointermove",
          pointerId: 10,
          clientX: 360,
          clientY: 30,
        });
        must(env, "env").win.dispatchEvent({ type: "keydown", key: "Escape" });
        must(env, "env").win.dispatchEvent({ type: "pointerup", pointerId: 10 });
      });
      expect(onChange).toHaveBeenCalledTimes(0);
      expect(modalEsc).toHaveBeenCalledTimes(0);

      // 6. window blur / pointercancel / lostpointercapture / バイパス化 / 対象切替 / ビュー切替 / 外部 chain 更新 / Ctrl+Z
      for (const abortStep of [
        async () => must(env, "env").win.dispatchEvent({ type: "blur" }),
        async () => must(env, "env").win.dispatchEvent({ type: "pointercancel", pointerId: 11 }),
        async () => invokeReactProp(svg, "onLostPointerCapture", mkPtr({ pointerId: 11 })),
        async () => {
          const b = { ...currentChain, enabled: false };
          await mountPanel({
            projectId: "p1",
            selectedTargetId: "track:a1",
            chain: b,
            onChange,
          });
        },
        async () => {
          await mountPanel({
            projectId: "p1",
            selectedTargetId: "track:a2",
            chain: currentChain,
            onChange,
          });
        },
        async () => {
          await mountPanel({
            projectId: "p1",
            selectedTargetId: "track:a1",
            chain: currentChain,
            view: "mixer",
            onChange,
          });
        },
        async () => {
          const ext = updateEqBandInChain(currentChain, 2, { gainDb: 3 });
          await mountPanel({
            projectId: "p1",
            selectedTargetId: "track:a1",
            chain: ext,
            onChange,
          });
        },
        async () => {
          must(env, "env").win.dispatchEvent({ type: "keydown", key: "z", ctrlKey: true });
        },
      ]) {
        await render();
        const node = must(
          must(env, "env").container.findByAttr("data-eq-band-node", "3"),
          "element",
        );
        await act(async () => {
          invokeReactProp(node, "onPointerDown", mkPtr({ pointerId: 11 }));
          must(env, "env").win.dispatchEvent({
            type: "pointermove",
            pointerId: 11,
            clientX: 400,
            clientY: 20,
          });
        });
        await act(async () => {
          await abortStep();
        });
        await act(async () => {
          must(env, "env").win.dispatchEvent({ type: "pointerup", pointerId: 11 });
        });
        expect(onChange).toHaveBeenCalledTimes(0);
      }

      // 7. 中断後の再ドラッグ復帰（view 切替後に再マウントされた SVG を再取得して検証）
      await render();
      const svgAfterRemount = must(
        must(env, "env").container.findByTestId("fairlight-eq-svg"),
        "eq svg remount",
      );
      svgAfterRemount.throwOnSetPointerCapture = true;
      const nodeAfter = must(
        must(env, "env").container.findByAttr("data-eq-band-node", "3"),
        "band 3 after",
      );
      await act(async () => {
        invokeReactProp(nodeAfter, "onPointerDown", mkPtr({ pointerId: 12 }));
        must(env, "env").win.dispatchEvent({
          type: "pointermove",
          pointerId: 12,
          clientX: 350,
          clientY: 140,
        });
        must(env, "env").win.dispatchEvent({ type: "pointerup", pointerId: 12 });
      });
      expect(onChange).toHaveBeenCalledTimes(1);

      // 8. HPF バンド（index 0, disabled）は矢印上キーで有効化されるが gainDb は 0 のまま、有効後の矢印上/ダブルクリックは 0 コミット
      onChange.mockClear();
      currentChain = createDefaultFairlightChain();
      await render();
      const band0 = must(
        must(env, "env").container.findByAttr("data-eq-band-node", "0"),
        "element",
      );
      await act(async () => {
        invokeReactProp(band0, "onKeyDown", { key: "ArrowUp", preventDefault: () => {} });
      });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange.mock.calls[0][0].eq.bands[0].enabled).toBe(true);
      expect(onChange.mock.calls[0][0].eq.bands[0].gainDb).toBe(0);
      onChange.mockClear();
      await render();
      const band0Enabled = must(
        must(env, "env").container.findByAttr("data-eq-band-node", "0"),
        "element",
      );
      await act(async () => {
        invokeReactProp(band0Enabled, "onKeyDown", { key: "ArrowUp", preventDefault: () => {} });
        invokeReactProp(band0Enabled, "onDoubleClick", { stopPropagation: () => {} });
      });
      expect(onChange).toHaveBeenCalledTimes(0);

      // 9. ホイール deltaY=0 / NaN は無視、フィルタ種別再クリック / ピーク 0dB ダブルクリック / リバーブ同一室再クリック（backendPreset 未設定プリセット含む）の無変化抑止
      const svgAfter = must(must(env, "env").container.findByTestId("fairlight-eq-svg"), "element");
      await act(async () => {
        invokeReactProp(svgAfter, "onWheel", { deltaY: 0, preventDefault: () => {} });
        invokeReactProp(svgAfter, "onWheel", { deltaY: Number.NaN, preventDefault: () => {} });
      });
      expect(onChange).toHaveBeenCalledTimes(0);

      // セクション切替（eq -> dynamics）、projectId 切替、Redo (Ctrl+Shift+Z) でも進行中ドラッグが破棄される
      for (const extraAbort of [
        async () => {
          await mountPanel({
            projectId: "p1",
            selectedTargetId: "track:a1",
            chain: currentChain,
            section: "dynamics",
            onChange,
          });
        },
        async () => {
          await mountPanel({
            projectId: "p2-switch",
            selectedTargetId: "track:a1",
            chain: currentChain,
            onChange,
          });
        },
        async () => {
          must(env, "env").win.dispatchEvent({
            type: "keydown",
            key: "Z",
            ctrlKey: true,
            shiftKey: true,
          });
        },
      ]) {
        await render();
        const extraSvg = must(
          must(env, "env").container.findByTestId("fairlight-eq-svg"),
          "extra svg",
        );
        extraSvg.throwOnSetPointerCapture = true;
        const extraNode = must(
          must(env, "env").container.findByAttr("data-eq-band-node", "3"),
          "extra band 3",
        );
        await act(async () => {
          invokeReactProp(extraNode, "onPointerDown", mkPtr({ pointerId: 15 }));
          must(env, "env").win.dispatchEvent({
            type: "pointermove",
            pointerId: 15,
            clientX: 400,
            clientY: 20,
          });
        });
        await act(async () => {
          await extraAbort();
        });
        await act(async () => {
          must(env, "env").win.dispatchEvent({ type: "pointerup", pointerId: 15 });
        });
        expect(onChange).toHaveBeenCalledTimes(0);
      }

      // 選択済み peaking 0dB の dblclick / 有効な同値フィルタ種別クリック / 有効な同値リバーブ室クリックは無変化抑止
      currentChain = createDefaultFairlightChain();
      currentChain.spatial.reverb.enabled = true;
      currentChain.spatial.reverb.roomPreset = "large_hall";
      currentChain.spatial.reverb.roomSize = 0.85;
      currentChain.spatial.reverb.decaySec = 2.4;
      currentChain.spatial.reverb.preDelayMs = 32;
      currentChain.spatial.reverb.damping = 0.35;
      currentChain.spatial.reverb.backendPreset = undefined;
      onChange.mockClear();
      await mountPanel({
        projectId: "p1",
        selectedTargetId: "track:a1",
        chain: currentChain,
        section: "all",
        onChange: (next) => {
          onChange(next);
          currentChain = next;
        },
      });
      const bellBtn = must(
        must(env, "env").container.findByAttr("data-eq-filter-type", "peaking"),
        "bell btn",
      );
      const hallBtn = must(
        must(env, "env").container.findByAttr("data-reverb-room", "large_hall"),
        "hall btn",
      );
      const band3Node = must(
        must(env, "env").container.findByAttr("data-eq-band-node", "3"),
        "band 3 noop",
      );
      await act(async () => {
        invokeReactProp(bellBtn, "onClick", {});
        invokeReactProp(band3Node, "onDoubleClick", { stopPropagation: () => {} });
        invokeReactProp(hallBtn, "onClick", {});
      });
      expect(onChange).toHaveBeenCalledTimes(0);

      // EQ 全体バイパス時はフィルタ種別クリックで自動有効化が必ず確定する
      const eqBypassedChain = createDefaultFairlightChain();
      eqBypassedChain.eq.enabled = false;
      currentChain = eqBypassedChain;
      await render();
      const bellBtnBypassed = must(
        must(env, "env").container.findByAttr("data-eq-filter-type", "peaking"),
        "bell btn bypassed",
      );
      await act(async () => {
        invokeReactProp(bellBtnBypassed, "onClick", {});
      });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange.mock.calls[0][0].eq.enabled).toBe(true);

      // 10. ソース上の全 PrecisionSlider が onChange の immediate: false と onCommit の immediate: true を備える
      const src = readFileSync(
        resolve(process.cwd(), "src/features/audio/FairlightRackPanel.tsx"),
        "utf8",
      );
      const sliderMatches = src.match(/<PrecisionSlider\b[\s\S]*?\/>/g) ?? [];
      expect(sliderMatches.length).toBeGreaterThanOrEqual(20);
      const missingCommit = sliderMatches.filter(
        (blk) =>
          !blk.includes("onCommit=") ||
          !blk.includes("immediate: false") ||
          !blk.includes("immediate: true"),
      );
      expect(missingCommit).toEqual([]);
    } finally {
      unregisterModal();
    }
  });

  it("シナリオ 3: IME 変換保護・LIFO Escape 順序（ドラッグ→入力→IPC ドロワー→親モーダル）・Q 値下書き（全角・非数値・バンド切替破棄）", async () => {
    const onChange = vi.fn<(next: FairlightAudioChain) => void>();
    const onIpcDrawerOpenChange = vi.fn<(open: boolean) => void>();
    let currentChain = createDefaultFairlightChain();

    await mountPanel({
      projectId: "p-ime",
      selectedTargetId: "track:a1",
      chain: currentChain,
      ipcDrawerOpen: true,
      onIpcDrawerOpenChange,
      onChange: (next) => {
        onChange(next);
        currentChain = next;
      },
    });

    // 1. カスタムプリセット名入力: IME 確定 Enter/Escape は無視、非 IME Enter は空欄エラー(role="alert")、非 IME Escape はテキスト保持＋blur
    const presetInput = must(
      must(env, "env").container.findByTestId("fairlight-custom-preset-name-input"),
      "element",
    );
    await act(async () => {
      presetInput.focus();
      invokeReactProp(presetInput, "onKeyDown", {
        key: "Enter",
        isComposing: true,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
      invokeReactProp(presetInput, "onKeyDown", {
        key: "Escape",
        keyCode: 229,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    });
    expect(must(env, "env").container.findByTestId("fairlight-audio-ops-message")).toBeNull();
    expect(must(env, "env").doc.activeElement).toBe(presetInput);

    await act(async () => {
      invokeReactProp(presetInput, "onKeyDown", {
        key: "Enter",
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    });
    const errMsg = must(
      must(env, "env").container.findByTestId("fairlight-audio-ops-message"),
      "element",
    );
    expect(errMsg.getAttribute("role")).toBe("alert");
    expect(errMsg.getAttribute("data-tone")).toBe("error");

    await act(async () => {
      setReactInputValue(presetInput, "テストプリセット");
      invokeReactProp(presetInput, "onKeyDown", {
        key: "Escape",
        currentTarget: presetInput,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    });
    expect(presetInput.value).toBe("テストプリセット");
    expect(must(env, "env").doc.activeElement).toBe(must(env, "env").doc.body);

    // 2. Q 値直接入力: 途中入力保持、全角正規化、非数値破棄、Escape 破棄
    const qInput = must(
      must(env, "env").container.findByAttr("aria-label", "選択バンドの Q 値数値入力"),
      "element",
    );
    await act(async () => {
      qInput.focus();
      invokeReactProp(qInput, "onFocus", { currentTarget: qInput });
      setReactInputValue(qInput, "1.");
    });
    expect(qInput.value).toBe("1.");
    expect(onChange).toHaveBeenCalledTimes(0);

    await act(async () => {
      setReactInputValue(qInput, "２．５");
    });
    await act(async () => {
      invokeReactProp(qInput, "onKeyDown", {
        key: "Enter",
        currentTarget: qInput,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].eq.bands[3].q).toBeCloseTo(2.5, 2);

    onChange.mockClear();
    await act(async () => {
      qInput.focus();
      invokeReactProp(qInput, "onFocus", { currentTarget: qInput });
    });
    await act(async () => {
      setReactInputValue(qInput, "abc");
    });
    await act(async () => {
      invokeReactProp(qInput, "onKeyDown", {
        key: "Enter",
        currentTarget: qInput,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    });
    expect(onChange).toHaveBeenCalledTimes(0);

    await act(async () => {
      qInput.focus();
      invokeReactProp(qInput, "onFocus", { currentTarget: qInput });
    });
    await act(async () => {
      setReactInputValue(qInput, "4.2");
    });
    await act(async () => {
      invokeReactProp(qInput, "onKeyDown", {
        key: "Escape",
        currentTarget: qInput,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    });
    expect(onChange).toHaveBeenCalledTimes(0);

    // 3. Q 値入力途中の外部 chain 更新で古い下書きが破棄され、後続 blur で 0 コミット
    onChange.mockClear();
    await act(async () => {
      qInput.focus();
      invokeReactProp(qInput, "onFocus", { currentTarget: qInput });
    });
    await act(async () => {
      setReactInputValue(qInput, "6.5");
    });
    const replacedChain = updateEqBandInChain(currentChain, 2, { gainDb: 2 });
    await mountPanel({
      projectId: "p-ime",
      selectedTargetId: "track:a1",
      chain: replacedChain,
      ipcDrawerOpen: true,
      onIpcDrawerOpenChange,
      onChange,
    });
    await act(async () => {
      invokeReactProp(qInput, "onBlur", {});
    });
    expect(onChange).toHaveBeenCalledTimes(0);

    // 4. Q 値・IPC パス入力の IME 保護と非 IME Escape でのテキスト保持
    const ipcIn = must(
      must(env, "env").container.findByTestId("fairlight-ipc-input-path"),
      "ipc in",
    );
    await act(async () => {
      ipcIn.focus();
      setReactInputValue(ipcIn, "/tmp/日本語.wav");
    });
    await act(async () => {
      invokeReactProp(ipcIn, "onKeyDown", {
        key: "Escape",
        isComposing: true,
        currentTarget: ipcIn,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    });
    expect(must(env, "env").doc.activeElement).toBe(ipcIn);
    await act(async () => {
      invokeReactProp(ipcIn, "onKeyDown", {
        key: "Escape",
        currentTarget: ipcIn,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    });
    expect(ipcIn.value).toBe("/tmp/日本語.wav");
    expect(must(env, "env").doc.activeElement).toBe(must(env, "env").doc.body);

    // 5. 連続 2 回目の Escape（blur 後の document.body フォーカス状態）で window 経由のインライン IPC ドロワー閉鎖
    await act(async () => {
      must(env, "env").win.dispatchEvent({
        type: "keydown",
        key: "Escape",
        target: must(env, "env").doc.body,
      });
    });
    expect(onIpcDrawerOpenChange).toHaveBeenCalledWith(false);
  });

  it("シナリオ 4: IPC 連打ロック・キャンセル時の既存エラー保持・chainRef 最新参照・対象切替破棄・試聴開始世代ガード・preset 削除リセット", async () => {
    const pickDeferred = deferred<string | null>();
    const pickOpenFilePath = vi.fn(() => pickDeferred.promise);
    const pickSaveFilePath = vi.fn(() => deferred<string | null>().promise);
    const processAudioDspFile = vi.fn(async (input: { outputPath: string }) => ({
      inputPath: "/in.wav",
      outputPath: input.outputPath,
      activeStageCount: 1,
      filterChain: "anull",
      metrics: makeSampleSpectrum(),
    }));
    const measureAudioDspSpectrum = vi.fn(async () => makeSampleSpectrum());

    const bridge = createMockAudio3dIpcBridge({
      pickOpenFilePath,
      pickSaveFilePath,
      processAudioDspFile,
      measureAudioDspSpectrum,
    });

    await mountPanel({
      projectId: "p-ipc",
      selectedTargetId: "track:a1",
      ipcBridge: bridge,
      ipcDrawerOpen: true,
      defaultAudioInputPath: "",
      defaultAudioOutputPath: "/out.wav",
    });

    // 1. 先にエラーを発生させ、その後ピッカーをキャンセルしても既存 ipcError を保持する
    measureAudioDspSpectrum.mockRejectedValueOnce(new Error("initial measure failed"));
    const inputElInit = must(
      must(env, "env").container.findByTestId("fairlight-ipc-input-path"),
      "ipc input init",
    );
    await act(async () => {
      setReactInputValue(inputElInit, "/bad.wav");
    });
    await act(async () => {
      invokeReactProp(
        must(must(env, "env").container.findByTestId("fairlight-ipc-measure-btn"), "measure"),
        "onClick",
        {},
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(must(env, "env").container.findByTestId("fairlight-ipc-error")).not.toBeNull();

    await act(async () => {
      setReactInputValue(inputElInit, "");
    });
    // 連打してもダイアログは 1 回だけ開き、キャンセル後はロック解放＆既存エラー保持
    const measureBtn = must(
      must(env, "env").container.findByTestId("fairlight-ipc-measure-btn"),
      "element",
    );
    const pickInBtn = must(
      must(env, "env").container.findByTestId("fairlight-ipc-pick-input"),
      "pick in",
    );
    await act(async () => {
      invokeReactProp(measureBtn, "onClick", {});
      invokeReactProp(measureBtn, "onClick", {});
      invokeReactProp(pickInBtn, "onClick", {});
    });
    expect(pickOpenFilePath).toHaveBeenCalledTimes(1);

    await act(async () => {
      pickDeferred.resolve(null);
      await pickDeferred.promise;
    });
    expect(must(env, "env").container.findByTestId("fairlight-ipc-error")).not.toBeNull();

    // 2. chainRef 最新参照: ピッカー待機中に chain が更新されたら export / measure 双方で最新 chain を使う
    const exportPickDeferred = deferred<string | null>();
    pickOpenFilePath.mockImplementationOnce(() => exportPickDeferred.promise);
    let dynChain = createDefaultFairlightChain();
    await mountPanel({
      projectId: "p-chainref",
      selectedTargetId: "track:a1",
      chain: dynChain,
      ipcBridge: bridge,
      ipcDrawerOpen: true,
      defaultAudioInputPath: "",
      defaultAudioOutputPath: "/out.wav",
    });
    await act(async () => {
      invokeReactProp(
        must(must(env, "env").container.findByTestId("fairlight-ipc-export-btn"), "export btn"),
        "onClick",
        {},
      );
    });
    dynChain = { ...createDefaultFairlightChain(), outputGainDb: 5.5 };
    await mountPanel({
      projectId: "p-chainref",
      selectedTargetId: "track:a1",
      chain: dynChain,
      ipcBridge: bridge,
      ipcDrawerOpen: true,
      defaultAudioInputPath: "",
      defaultAudioOutputPath: "/out.wav",
    });
    await act(async () => {
      exportPickDeferred.resolve("/picked.wav");
      await exportPickDeferred.promise;
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(processAudioDspFile).toHaveBeenCalledTimes(1);
    const exportPayload = processAudioDspFile.mock.calls[0]?.[0] as unknown as {
      chainJson?: string;
    };
    expect(exportPayload.chainJson).toContain('"output_gain_db":5.5');

    // 3. 対象切り替えで古い計測結果が新対象へ混ざらず、既存 ops/error もクリアされる
    const measureDeferred = deferred<AudioSpectrumAnalysisDto_Serialize>();
    measureAudioDspSpectrum.mockImplementationOnce(() => measureDeferred.promise);
    await mountPanel({
      projectId: "p-ipc",
      selectedTargetId: "track:a1",
      ipcBridge: bridge,
      ipcDrawerOpen: true,
      defaultAudioInputPath: "/in.wav",
      defaultAudioOutputPath: "/out.wav",
    });
    const inputEl = must(
      must(env, "env").container.findByTestId("fairlight-ipc-input-path"),
      "element",
    );
    await act(async () => {
      setReactInputValue(inputEl, "/in.wav");
    });
    await act(async () => {
      invokeReactProp(
        must(must(env, "env").container.findByTestId("fairlight-ipc-measure-btn"), "element"),
        "onClick",
        {},
      );
    });
    await mountPanel({
      projectId: "p-ipc",
      selectedTargetId: "track:a2",
      ipcBridge: bridge,
      ipcDrawerOpen: true,
      defaultAudioInputPath: "/in.wav",
      defaultAudioOutputPath: "/out.wav",
    });
    expect(must(env, "env").container.findByTestId("fairlight-ipc-error")).toBeNull();
    await act(async () => {
      measureDeferred.resolve(makeSampleSpectrum());
      await measureDeferred.promise;
    });
    expect(must(env, "env").container.findByTestId("fairlight-ipc-result")).toBeNull();

    // 4. 非空虚な startPreview 世代ガード: start1 -> stop -> start2 -> start1 遅れた reject で start2 の音も状態も壊さない
    const ctx = makeMockAudioContext();
    const p1 = deferred<void>();
    const p2 = deferred<void>();
    let callIdx = 0;
    const stopSpy = vi.spyOn(FairlightWebAudioEngine.prototype, "stopPreview");
    const startSpy = vi
      .spyOn(FairlightWebAudioEngine.prototype, "startPreview")
      .mockImplementation(() => {
        callIdx += 1;
        return callIdx === 1 ? p1.promise : p2.promise;
      });
    const sourceSpy = vi
      .spyOn(FairlightWebAudioEngine.prototype, "setPreviewSource")
      .mockRejectedValueOnce(new Error("source switch failed"));

    await mountPanel({
      projectId: "p-prev",
      selectedTargetId: "track:a1",
      audioContextFactory: () => ctx,
    });
    const previewBtn = () =>
      must(must(env, "env").container.findByTestId("fairlight-preview-toggle"), "preview btn");
    await act(async () => {
      invokeReactProp(previewBtn(), "onClick", {}); // start1
    });
    await act(async () => {
      invokeReactProp(previewBtn(), "onClick", {}); // stop (stopSpy call 1)
    });
    const stopsAfterManualStop = stopSpy.mock.calls.length;
    await act(async () => {
      invokeReactProp(previewBtn(), "onClick", {}); // start2
    });
    await act(async () => {
      p1.reject(new Error("stale start1 reject"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(stopSpy.mock.calls.length).toBe(stopsAfterManualStop);
    const statusBar = must(
      must(env, "env").container.findByTestId("fairlight-preview-status"),
      "element",
    );
    expect(statusBar.findByAttr("role", "alert")).toBeNull();
    expect(
      must(
        must(env, "env").container.findByTestId("fairlight-preview-bar"),
        "element",
      ).getAttribute("data-preview-playing"),
    ).toBe("true");

    // 音源切替失敗時は role="alert" 表示、再切替でクリア
    const bgmBtn = must(
      must(env, "env").container.findByAttr("data-preview-source", "bgm_beat"),
      "bgm btn",
    );
    await act(async () => {
      invokeReactProp(bgmBtn, "onClick", {});
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(statusBar.findByAttr("role", "alert")).not.toBeNull();
    sourceSpy.mockResolvedValueOnce(undefined);
    await act(async () => {
      invokeReactProp(bgmBtn, "onClick", {});
      await Promise.resolve();
    });
    expect(statusBar.findByAttr("role", "alert")).toBeNull();

    // アクティブ試行の失敗時は role="alert" + 停止状態
    await act(async () => {
      p2.reject(new Error("active start2 failed"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(statusBar.findByAttr("role", "alert")).not.toBeNull();
    expect(
      must(
        must(env, "env").container.findByTestId("fairlight-preview-bar"),
        "element",
      ).getAttribute("data-preview-playing"),
    ).toBe("false");
    expect(startSpy).toHaveBeenCalledTimes(2);
    startSpy.mockRestore();
    stopSpy.mockRestore();
    sourceSpy.mockRestore();
  });

  it("シナリオ 5: Dark / Light 双方で EQ 軸ラベル・全 6 バンド文字・メーター溝が AA 4.5:1 以上かつ 10px 以上・不透明無効トークンを満たす", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    const src = readFileSync(
      resolve(process.cwd(), "src/features/audio/FairlightRackPanel.tsx"),
      "utf8",
    );

    const darkRe = /:root\s*\{([\s\S]*?)\n\}/;
    const lightRe = /\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/;
    for (const [label, re] of [
      ["Dark", darkRe],
      ["Light", lightRe],
    ] as const) {
      const subbar = parseToken(css, re, "--bg-subbar");
      const textMuted = parseToken(css, re, "--text-muted");
      const textPrimary = parseToken(css, re, "--text-primary");
      expect(contrast(textMuted, subbar), `${label} EQ axis muted`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(textPrimary, subbar), `${label} EQ 0dB label`).toBeGreaterThanOrEqual(4.5);
    }

    for (const hex of BAND_DEFAULT_PALETTE) {
      expect(contrast("#101216", hex), `Active band ${hex}`).toBeGreaterThanOrEqual(4.5);
    }
    const inactiveBg = composite("#25282e", "#13161b", 0.55);
    expect(contrast("#9aa0ad", inactiveBg), "Inactive band handle").toBeGreaterThanOrEqual(4.5);

    expect(src).toContain('fill="var(--text-muted)"');
    expect(src).toContain('fill={isZero ? "var(--text-primary)" : "var(--text-muted)"}');
    expect(src).toContain('fontSize="10"');
    expect(src).not.toContain('fontSize="8.5"');
    expect(src).not.toContain('fontSize="8"');
    expect(src).not.toContain("bg-[var(--bg-surface)] transition-[height]");
    expect(src).toContain('!chainBypassed && eqBypassed ? "opacity-80" : ""');
    expect(src).not.toMatch(/\bdisabled:border\s/);
    expect(src).not.toMatch(/disabled:opacity-(?:25|30|35|40|45|50|55|60)\b/);
  });
});
