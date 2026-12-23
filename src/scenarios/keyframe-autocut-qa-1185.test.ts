import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { AutoCutScenePanel } from "../features/timeline/AutoCutScenePanel";
import * as autoCutEngine from "../features/timeline/autoCutSceneEngine";
import {
  AUTO_CUT_PACK_FORMAT,
  AUTO_CUT_RECIPES_STORAGE_KEY,
  BUILTIN_AUTO_CUT_RECIPES,
} from "../features/timeline/autoCutScenePresetStore";
import { KeyframeGraphEditor } from "../features/timeline/KeyframeGraphEditor";
import {
  KEYFRAME_GRAPH_PACK_SCHEMA,
  KEYFRAME_GRAPH_RECIPES_STORAGE_KEY,
} from "../features/timeline/keyframeGraphPresetStore";
import type { TimelineClipDto_Serialize } from "../generated/bindings";

// ---------------------------------------------------------------------------
// Minimal real DOM harness for React 19 createRoot() + FileReader mock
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
      list.filter((entry) => entry.fn !== fn || entry.capture !== capture),
    );
  }

  dispatchEvent(ev: Record<string, unknown>): boolean {
    const type = String(ev.type);
    const list = this.listeners.get(type) ?? [];
    const target = ev.target ?? this;
    let defaultPrevented = false;
    let stopped = false;
    const eventObj: Record<string, unknown> = {
      ...ev,
      target,
      currentTarget: this,
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault: () => {
        defaultPrevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
      stopImmediatePropagation: () => {
        stopped = true;
      },
    };
    for (const entry of [...list]) {
      entry.fn(eventObj);
      if (stopped) break;
    }
    return !defaultPrevented;
  }
}

class HarnessText extends HarnessNode {
  data: string;
  constructor(data: string, doc: HarnessDocument) {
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

class HarnessComment extends HarnessNode {
  data: string;
  constructor(data: string, doc: HarnessDocument) {
    super(8, "#comment", doc);
    this.data = data;
  }
}

class HarnessElement extends HarnessNode {
  tagName: string;
  namespaceURI: string | null;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  files: unknown[] | null = null;
  open = false;
  type = "";

  constructor(tag: string, doc: HarnessDocument, ns: string | null = null) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
    if (this.tagName === "INPUT") this.type = "text";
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
    if (name === "open") this.open = true;
    if (name === "type") this.type = str;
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
    if (name === "open") this.open = false;
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 320, height: 176, right: 320, bottom: 176, x: 0, y: 0 };
  }

  focus(): void {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
    this.dispatchEvent({ type: "focus", bubbles: false, target: this });
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
    this.dispatchEvent({ type: "blur", bubbles: false, target: this });
    this.dispatchEvent({ type: "focusout", bubbles: true, target: this });
  }
  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click", bubbles: true, target: this });
  }

  findAll(pred: (el: HarnessElement) => boolean): HarnessElement[] {
    const out: HarnessElement[] = [];
    const walk = (node: HarnessNode) => {
      if (node instanceof HarnessElement) {
        if (pred(node)) out.push(node);
        for (const c of node.childNodes) walk(c);
      }
    };
    walk(this);
    return out;
  }
  byTestId(id: string): HarnessElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
}

class HarnessDocument extends HarnessNode {
  documentElement: HarnessElement;
  head: HarnessElement;
  body: HarnessElement;
  activeElement: HarnessElement | null;
  defaultView: HarnessWindow;
  visibilityState = "visible";

  constructor(win: HarnessWindow) {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.defaultView = win;
    this.documentElement = new HarnessElement("html", this);
    this.head = new HarnessElement("head", this);
    this.body = new HarnessElement("body", this);
    this.documentElement.appendChild(this.head);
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
}

class HarnessWindow extends HarnessNode {
  document: HarnessDocument;
  HTMLIFrameElement = class {};
  HTMLElement = HarnessElement;
  SVGElement = HarnessElement;
  Element = HarnessElement;
  Node = HarnessNode;
  Text = HarnessText;
  localStorage: Storage;
  event = undefined;
  constructor(storage: Storage) {
    super(0, "#window", null);
    this.document = new HarnessDocument(this);
    this.localStorage = storage;
  }
  setTimeout(fn: () => void, ms?: number) {
    return globalThis.setTimeout(fn, ms);
  }
  clearTimeout(id: ReturnType<typeof setTimeout>) {
    globalThis.clearTimeout(id);
  }
  setInterval(fn: () => void, ms?: number) {
    return globalThis.setInterval(fn, ms);
  }
  clearInterval(id: ReturnType<typeof setInterval>) {
    globalThis.clearInterval(id);
  }
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  readyState = 0;
  result: string | ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;
  readFile: File | null = null;

  constructor() {
    MockFileReader.instances.push(this);
  }
  readAsText(file: File) {
    this.readFile = file;
    this.readyState = 1;
  }
  abort() {
    this.aborted = true;
    this.readyState = 2;
    this.onabort?.();
  }
  emitLoad(content: string) {
    this.readyState = 2;
    this.result = content;
    this.onload?.();
  }
  emitError() {
    this.readyState = 2;
    this.onerror?.();
  }
  emitUnexpectedAbort() {
    this.readyState = 2;
    this.onabort?.();
  }
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(idx: number) {
      return [...map.keys()][idx] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, val: string) {
      map.set(key, val);
    },
  };
}

const activeHarnesses: Array<{ unmount: () => void }> = [];
const origGlobals = new Map<string, PropertyDescriptor | undefined>();

function setGlobal(name: string, value: unknown): void {
  if (!origGlobals.has(name)) {
    origGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  }
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function restoreGlobals(): void {
  for (const [name, desc] of origGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, name, desc);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  origGlobals.clear();
}

function getReactProps(el: HarnessElement): Record<string, unknown> {
  const rec = el as unknown as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    if (k.startsWith("__reactProps$")) {
      return rec[k] as Record<string, unknown>;
    }
  }
  return {};
}

function callHandler(
  el: HarnessElement,
  handlerName: string,
  event: Record<string, unknown> = {},
): { defaultPrevented: boolean; propagationStopped: boolean; result: unknown } {
  const props = getReactProps(el);
  const fn = props[handlerName];
  let defaultPrevented = false;
  let propagationStopped = false;
  const target = (event.target as Record<string, unknown> | undefined) ?? el;
  const ev: Record<string, unknown> = {
    pointerId: 1,
    button: 0,
    target,
    currentTarget: el,
    nativeEvent: event,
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
      propagationStopped = true;
    },
    isPropagationStopped: () => propagationStopped,
    ...event,
  };
  if (handlerName === "onChange" && event.target && typeof event.target === "object") {
    const val = (event.target as Record<string, unknown>).value;
    if (typeof val === "string") el.value = val;
  }
  const result =
    typeof fn === "function" ? (fn as (e: Record<string, unknown>) => unknown)(ev) : undefined;
  return { defaultPrevented, propagationStopped, result };
}

function must<T>(v: T | null | undefined, label: string): T {
  if (v === null || v === undefined) throw new Error(`missing element: ${label}`);
  return v;
}

function mountWithHarness(initialNode: React.ReactElement) {
  const storage = createMemoryStorage();
  const win = new HarnessWindow(storage);
  setGlobal("window", win);
  setGlobal("document", win.document);
  setGlobal("localStorage", storage);
  setGlobal("navigator", { clipboard: undefined });
  setGlobal("FileReader", MockFileReader);
  setGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const root: Root = createRoot(container as unknown as HTMLElement);
  act(() => {
    root.render(initialNode);
  });

  const handle = {
    window: win,
    document: win.document,
    storage,
    container,
    root,
    rerender(node: React.ReactElement) {
      act(() => {
        root.render(node);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
    },
  };
  activeHarnesses.push(handle);
  return handle;
}

function collectDefinedCssVars(themeCss: string): Set<string> {
  const vars = new Set<string>();
  const re = /(--[a-z0-9-]+)\s*:/gi;
  let m = re.exec(themeCss);
  while (m) {
    vars.add(m[1]);
    m = re.exec(themeCss);
  }
  return vars;
}

function makeClip(
  id: string,
  keyframes = [
    { id: "k1", property: "zoom" as const, timeMs: 0, value: 1.0, easing: "ease_in_out" as const },
    { id: "k2", property: "zoom" as const, timeMs: 1200, value: 1.5, easing: "linear" as const },
  ],
): TimelineClipDto_Serialize {
  return {
    id,
    name: `クリップ_${id}`,
    sourcePath: "/mock/video.mp4",
    startMs: 0,
    durationMs: 4000,
    sourceInMs: 0,
    transform: {
      zoom: 1,
      panX: 0,
      panY: 0,
      rotationDeg: 0,
      opacity: 1,
      cropX: 0,
      cropY: 0,
      cropWidth: 1,
      cropHeight: 1,
    },
    keyframes,
    effects: [],
  } as unknown as TimelineClipDto_Serialize;
}

function makeStudio(projectId: string, clip: TimelineClipDto_Serialize): StudioStateController {
  return {
    clientMode: "browser",
    project: { id: projectId, name: projectId },
    timeline: {
      fps: 30,
      totalDurationMs: 10000,
      tracks: [{ id: "t1", kind: "video", name: "V1", clips: [clip] }],
    },
    mediaAssets: [],
    mediaThumbUrls: new Map(),
    selectedTrackId: "t1",
    selectedClipId: clip.id,
    setPlayheadMs: vi.fn(),
    splitTimelineClip: vi.fn(async () => {}),
    applySilenceRippleCut: vi.fn(async () => ({
      totalSavedMs: 1000,
      replacementClipIds: [clip.id],
    })),
  } as unknown as StudioStateController;
}

describe("Issue #1185: KeyframeGraphEditor & AutoCutScenePanel 徹底UX/入力/ファイル/IME/Escape/競合 QA", () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    MockFileReader.instances = [];
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    while (activeHarnesses.length > 0) {
      activeHarnesses.pop()?.unmount();
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
    restoreGlobals();
    // Ensure zero console.error / React act / duplicate key warnings
    expect(consoleErrorSpy.mock.calls).toEqual([]);
  });

  it("シナリオ 1: 端数/10px未満フォント・固定色・輝度/不透明度ホバー・半透明背景・<select>生色上書き・未定義CSS変数が0件", () => {
    const rootDir = resolve(process.cwd());
    const themeCss = readFileSync(resolve(rootDir, "src/styles/theme.css"), "utf8");
    const definedVars = collectDefinedCssVars(themeCss);

    const kfSrc = readFileSync(
      resolve(rootDir, "src/features/timeline/KeyframeGraphEditor.tsx"),
      "utf8",
    );
    const acSrc = readFileSync(
      resolve(rootDir, "src/features/timeline/AutoCutScenePanel.tsx"),
      "utf8",
    );

    for (const [name, src] of [
      ["KeyframeGraphEditor.tsx", kfSrc],
      ["AutoCutScenePanel.tsx", acSrc],
    ] as const) {
      expect(src, `${name} fractional/sub-10px`).not.toMatch(
        /text-\[(?:[0-9]|9(?:\.\d+)?|\d+\.\d+)px\]/,
      );
      expect(src, `${name} sub-10px SVG font`).not.toMatch(/fontSize="(?:[0-9]|9(?:\.\d+)?)"/);
      expect(src, `${name} dim disabled opacity`).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
      expect(src, `${name} brightness hover`).not.toMatch(/hover:brightness-/);
      expect(src, `${name} opacity hover`).not.toMatch(/hover:opacity-90/);
      expect(src, `${name} translucent var bg`).not.toMatch(/bg-\[var\(--[^\]]+\)\]\//);
      expect(src, `${name} text-muted`).not.toContain("text-[var(--text-muted)]");
      expect(src, `${name} --tone-red-`).not.toContain("--tone-red-");
      expect(src, `${name} --tone-rose-`).not.toContain("--tone-rose-");

      const usedVars = new Set<string>();
      const varRe = /var\((--[a-z0-9-]+)\)/gi;
      let m = varRe.exec(src);
      while (m) {
        usedVars.add(m[1]);
        m = varRe.exec(src);
      }
      expect(
        [...usedVars].filter((v) => !definedVars.has(v)),
        `${name} undefined CSS vars`,
      ).toEqual([]);
    }

    // Reverse SVG well contract: graph forbids meter-well-bg; autocut keeps it on SVG only
    expect(kfSrc).not.toContain("bg-[var(--meter-well-bg)]");
    expect(acSrc).toContain("bg-[var(--meter-well-bg)]");

    // AutoCut UI body has no hardcoded button/icon/text hex colors
    for (const forbidden of [
      "text-[#0b1310]",
      "text-[#171104]",
      "text-[#10b981]",
      "text-[#f43f5e]",
      "bg-[#f43f5e]",
      "bg-[#10b981]",
      "bg-[#f59e0b]",
      "accent-[#f59e0b]",
      "hover:border-[#f43f5e]",
    ]) {
      expect(acSrc).not.toContain(forbidden);
    }

    // <select> delegates colors to theme.css global rules
    expect(acSrc).not.toContain("bg-[var(--select-bg)]");
    expect(acSrc).not.toContain("text-[var(--select-fg)]");
  });

  it("シナリオ 2 (KeyframeGraphEditor): 単行検証・丸め前数値境界・全角正規化・整形JSON・0件保持・FileReader境界", async () => {
    const onUpdateSegmentHandles = vi.fn();
    const onShiftSeriesTime = vi.fn();
    const onSaveCustomPreset = vi.fn(() => ({
      ok: true as const,
      preset: { id: "cp_1", name: "t", handles: [0.42, 0, 0.58, 1] as const, createdAt: 0 },
      message: "保存しました",
    }));
    const clip = makeClip("clip_kf_1");

    const h = mountWithHarness(
      createElement(KeyframeGraphEditor, {
        clip,
        property: "zoom",
        playheadLocalMs: 0,
        fallbackValue: 1,
        selectedKeyframeId: "k1",
        customHandlesById: {},
        onSelectProperty: () => {},
        onSelectKeyframe: () => {},
        onSeekLocalMs: () => {},
        onUpdateKeyframe: () => {},
        onUpdateSegmentHandles,
        onApplySplinePreset: () => {},
        onQuickAddAtPlayhead: () => {},
        onShiftSeriesTime,
        onSaveCustomPreset,
      }),
    );

    // 1. Numeric handle inputs are type="text" with strict pre-rounding validation & full-width support
    const x1 = must(h.container.byTestId("keyframe-handle-input-x1"), "x1");
    const y1 = must(h.container.byTestId("keyframe-handle-input-y1"), "y1");
    expect(x1.type).toBe("text");

    for (const badX of ["", "1.2abc", "1e3", "1.004", "-0.004"]) {
      act(() => {
        callHandler(x1, "onChange", { target: { value: badX } });
      });
      expect(x1.getAttribute("aria-invalid")).toBe("true");
      const errId = x1.getAttribute("aria-describedby");
      expect(errId).toBeTruthy();
      expect(h.container.byTestId(String(errId))?.getAttribute("role")).toBe("alert");
    }
    expect(onUpdateSegmentHandles).not.toHaveBeenCalled();

    // Full-width valid input accepted
    act(() => {
      callHandler(x1, "onChange", { target: { value: "０．５" } });
    });
    expect(x1.getAttribute("aria-invalid")).toBeNull();
    expect(onUpdateSegmentHandles).toHaveBeenCalledTimes(1);

    // Y1 supports overshoot preset range (-2.5..3.5), rejects 3.504
    act(() => {
      callHandler(y1, "onChange", { target: { value: "1.56" } });
    });
    expect(y1.getAttribute("aria-invalid")).toBeNull();
    act(() => {
      callHandler(y1, "onChange", { target: { value: "3.504" } });
    });
    expect(y1.getAttribute("aria-invalid")).toBe("true");
    expect(h.container.byTestId("keyframe-handle-error-y1")?.getAttribute("aria-live")).toBe(
      "assertive",
    );

    // 2. Shift input strict integer & pre-rounding boundary + full-width minus
    const shiftInput = must(h.container.byTestId("keyframe-shift-input"), "shiftInput");
    expect(shiftInput.type).toBe("text");
    for (const badShift of ["", "250.5", "600001", "600000.4", "1e2"]) {
      act(() => {
        callHandler(shiftInput, "onChange", { target: { value: badShift } });
      });
      expect(shiftInput.getAttribute("aria-invalid")).toBe("true");
      act(() => {
        callHandler(must(h.container.byTestId("keyframe-shift-apply-btn"), "apply"), "onClick");
      });
    }
    expect(onShiftSeriesTime).not.toHaveBeenCalled();

    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      callHandler(shiftInput, "onChange", { target: { value: "－１００" } });
    });
    expect(shiftInput.getAttribute("aria-invalid")).toBeNull();
    act(() => {
      callHandler(must(h.container.byTestId("keyframe-shift-apply-btn"), "apply"), "onClick");
    });
    expect(onShiftSeriesTime).toHaveBeenCalledWith(-100);

    // 3. Custom preset single-line validation (control chars, length)
    const cpInput = must(h.container.byTestId("keyframe-custom-preset-name"), "cpInput");
    for (const badName of ["   ", "bad\u0000name", "bad\u2028name", "bad\ufeff", "あ".repeat(41)]) {
      await act(async () => {
        await Promise.resolve();
      });
      act(() => {
        callHandler(cpInput, "onChange", { target: { value: badName } });
      });
      act(() => {
        callHandler(must(h.container.byTestId("keyframe-custom-preset-save"), "cpSave"), "onClick");
      });
      expect(cpInput.getAttribute("aria-invalid")).toBe("true");
      expect(h.container.byTestId("keyframe-custom-preset-status")?.getAttribute("role")).toBe(
        "alert",
      );
      expect(h.container.byTestId("keyframe-custom-preset-status")?.getAttribute("aria-live")).toBe(
        "assertive",
      );
    }
    expect(onSaveCustomPreset).not.toHaveBeenCalled();

    // 4. Open recipes drawer: single-line validation (name/memo max chars & UTF-8 bytes & control chars)
    act(() => {
      callHandler(
        must(h.container.byTestId("keyframe-graph-recipes-toggle"), "rToggle"),
        "onClick",
      );
    });
    const rName = must(h.container.byTestId("keyframe-graph-recipe-name-input"), "rName");
    const rMemo = must(h.container.byTestId("keyframe-graph-recipe-memo-input"), "rMemo");
    for (const badRecipeName of ["テスト\u0085名", "a".repeat(61), "😀".repeat(46)]) {
      await act(async () => {
        await Promise.resolve();
      });
      act(() => {
        callHandler(rName, "onChange", { target: { value: badRecipeName } });
      });
      act(() => {
        callHandler(
          must(h.container.byTestId("keyframe-graph-recipe-save-btn"), "rSave"),
          "onClick",
        );
      });
      expect(rName.getAttribute("aria-invalid")).toBe("true");
      expect(h.container.byTestId("keyframe-graph-recipe-error")?.getAttribute("role")).toBe(
        "alert",
      );
    }

    // Memo control char rejected
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      callHandler(rName, "onChange", { target: { value: "有効名" } });
      callHandler(rMemo, "onChange", { target: { value: "メモ\u2029行" } });
    });
    act(() => {
      callHandler(must(h.container.byTestId("keyframe-graph-recipe-save-btn"), "rSave"), "onClick");
    });
    expect(rMemo.getAttribute("aria-invalid")).toBe("true");

    // 5. Open share drawer: formatted JSON import succeeds, 0-item & control-char preserve draft
    act(() => {
      callHandler(must(h.container.byTestId("keyframe-graph-share-toggle"), "sToggle"), "onClick");
    });
    const importTa = must(h.container.byTestId("keyframe-graph-import-input"), "importTa");
    const runImport = async () => {
      await act(async () => {
        await Promise.resolve();
      });
      act(() => {
        callHandler(
          must(h.container.byTestId("keyframe-graph-import-run-btn"), "runImport"),
          "onClick",
        );
      });
    };

    // Pretty-printed valid JSON works with zero false control-char warning
    const validPretty = JSON.stringify(
      {
        schema: KEYFRAME_GRAPH_PACK_SCHEMA,
        version: 1,
        recipes: [
          {
            label: "整形レシピ",
            memo: "確認用",
            property: "zoom",
            handles: [0.42, 0, 0.58, 1],
            points: [],
          },
        ],
      },
      null,
      2,
    );
    act(() => {
      callHandler(importTa, "onChange", { target: { value: validPretty } });
    });
    await runImport();
    expect(h.container.byTestId("keyframe-graph-share-notice")?.getAttribute("role")).toBe(
      "status",
    );
    expect(importTa.value).toBe("");

    // Re-importing same JSON with "skip" yields 0 effective imports -> alert & draft preserved
    act(() => {
      callHandler(importTa, "onChange", { target: { value: validPretty } });
    });
    await runImport();
    expect(h.container.byTestId("keyframe-graph-share-notice")?.getAttribute("role")).toBe("alert");
    expect(importTa.getAttribute("aria-invalid")).toBe("true");
    expect(importTa.value).toBe(validPretty);

    // Control char inside JSON string value rejected & draft preserved
    const ctrlJson = `{"schema":"${KEYFRAME_GRAPH_PACK_SCHEMA}","version":1,"recipes":[{"label":"bad\\u0000x","property":"zoom","handles":[0,0,1,1],"points":[]}]}`;
    act(() => {
      callHandler(importTa, "onChange", { target: { value: ctrlJson } });
    });
    await runImport();
    expect(h.container.byTestId("keyframe-graph-share-notice")?.getAttribute("role")).toBe("alert");
    expect(importTa.value).toBe(ctrlJson);

    // 6. FileReader validation: ext, MIME, 0B, >1MB, empty-MIME ok, cancel preserves, generation abort
    const fileInput = must(
      h.container.findAll((el) => el.tagName === "INPUT" && el.type === "file")[0],
      "fileInput",
    );
    const keepDraft = '{"keep":true}';
    act(() => {
      callHandler(importTa, "onChange", { target: { value: keepDraft } });
    });

    const fireFile = (file: File | null) => {
      const target = { files: file ? [file] : [], value: "picked.json" };
      act(() => {
        callHandler(fileInput, "onChange", { target });
      });
      return target;
    };

    // Cancel keeps draft
    fireFile(null);
    expect(importTa.value).toBe(keepDraft);

    // Bad extension
    expect(fireFile(new File(["{}"], "bad.txt", { type: "text/plain" })).value).toBe("");
    expect(h.container.byTestId("keyframe-graph-share-notice")?.getAttribute("role")).toBe("alert");
    expect(importTa.value).toBe(keepDraft);

    // Bad MIME
    fireFile(new File(["{}"], "bad.json", { type: "image/png" }));
    expect(h.container.byTestId("keyframe-graph-share-notice")?.getAttribute("role")).toBe("alert");
    expect(importTa.value).toBe(keepDraft);

    // 0-byte file
    fireFile(new File([""], "empty.json", { type: "application/json" }));
    expect(h.container.byTestId("keyframe-graph-share-notice")?.getAttribute("role")).toBe("alert");
    expect(importTa.value).toBe(keepDraft);

    // Over 1MB file
    fireFile(new File(["a".repeat(1_048_577)], "huge.json", { type: "application/json" }));
    expect(h.container.byTestId("keyframe-graph-share-notice")?.getAttribute("role")).toBe("alert");
    expect(importTa.value).toBe(keepDraft);

    // Valid .json with empty MIME starts FileReader; second selection aborts first
    fireFile(new File(["{}"], "first.json", { type: "" }));
    const r1 = MockFileReader.instances[MockFileReader.instances.length - 1];
    fireFile(new File(["{}"], "second.json", { type: "application/json" }));
    const r2 = MockFileReader.instances[MockFileReader.instances.length - 1];
    expect(r1.aborted).toBe(true);

    act(() => {
      r1.emitLoad('{"stale":true}');
    });
    expect(importTa.value).toBe(keepDraft);

    act(() => {
      r2.emitLoad('{"fresh":true}');
    });
    expect(importTa.value).toBe('{"fresh":true}');

    // Unexpected abort & error surface role="alert" without overwriting draft
    fireFile(new File(["{}"], "err.json", { type: "application/json" }));
    const r3 = MockFileReader.instances[MockFileReader.instances.length - 1];
    act(() => {
      r3.emitError();
    });
    expect(h.container.byTestId("keyframe-graph-share-notice")?.getAttribute("role")).toBe("alert");
    expect(importTa.value).toBe('{"fresh":true}');

    fireFile(new File(["{}"], "ab.json", { type: "application/json" }));
    const r4 = MockFileReader.instances[MockFileReader.instances.length - 1];
    act(() => {
      r4.emitUnexpectedAbort();
    });
    expect(h.container.byTestId("keyframe-graph-share-notice")?.getAttribute("role")).toBe("alert");

    // Manual edit invalidates in-flight FileReader
    fireFile(new File(["{}"], "late.json", { type: "application/json" }));
    const r5 = MockFileReader.instances[MockFileReader.instances.length - 1];
    act(() => {
      callHandler(importTa, "onChange", { target: { value: '{"manual":true}' } });
    });
    expect(r5.aborted).toBe(true);
    act(() => {
      r5.emitLoad('{"overwrite":true}');
    });
    expect(importTa.value).toBe('{"manual":true}');
  });

  it("シナリオ 3: IME・長押し・<select>保護・isBusy保護・ドラッグEscape/visibilitychange・数値Escape後blur抑止", async () => {
    const onUpdateSegmentHandles = vi.fn();
    const onUpdateKeyframe = vi.fn();
    const clip = makeClip("clip_ime");

    const h = mountWithHarness(
      createElement(KeyframeGraphEditor, {
        clip,
        property: "zoom",
        playheadLocalMs: 0,
        fallbackValue: 1,
        selectedKeyframeId: "k1",
        customHandlesById: {},
        onSelectProperty: () => {},
        onSelectKeyframe: () => {},
        onSeekLocalMs: () => {},
        onUpdateKeyframe,
        onUpdateSegmentHandles,
        onApplySplinePreset: () => {},
        onQuickAddAtPlayhead: () => {},
        onShiftSeriesTime: () => {},
      }),
    );

    // 1. Numeric handle Escape suppresses immediate blur error, then resets cleanly for next blur
    const x1 = must(h.container.byTestId("keyframe-handle-input-x1"), "x1");
    act(() => {
      callHandler(x1, "onChange", { target: { value: "9.9" } });
    });
    expect(x1.getAttribute("aria-invalid")).toBe("true");
    // IME Escape ignored
    act(() => {
      callHandler(x1, "onKeyDown", { key: "Escape", keyCode: 229 });
    });
    expect(x1.getAttribute("aria-invalid")).toBe("true");
    // Real Escape cancels & suppresses blur
    act(() => {
      callHandler(x1, "onKeyDown", { key: "Escape", isComposing: false });
      callHandler(x1, "onBlur");
    });
    expect(x1.getAttribute("aria-invalid")).toBeNull();

    // Subsequent genuine blur still validates
    act(() => {
      callHandler(x1, "onChange", { target: { value: "8.8" } });
      callHandler(x1, "onBlur");
    });
    expect(x1.getAttribute("aria-invalid")).toBe("true");

    // 2. Shift input Escape cancels & suppresses blur
    const shiftInput = must(h.container.byTestId("keyframe-shift-input"), "shift");
    act(() => {
      callHandler(shiftInput, "onChange", { target: { value: "abc" } });
      callHandler(shiftInput, "onKeyDown", { key: "Escape" });
      callHandler(shiftInput, "onBlur");
    });
    expect(shiftInput.getAttribute("aria-invalid")).toBeNull();
    expect(String(getReactProps(shiftInput).value)).toBe("250");

    // 3. Node arrow key IME guard
    const nodeK1 = must(
      h.container.findAll((el) => el.getAttribute("data-keyframe-diamond") === "k1")[0],
      "nodeK1",
    );
    act(() => {
      callHandler(nodeK1, "onKeyDown", { key: "ArrowRight", isComposing: true });
    });
    expect(onUpdateKeyframe).not.toHaveBeenCalled();

    // 4. Drag Escape + trailing pointermove/pointerup -> 0 commits
    const svg = must(h.container.findAll((el) => el.tagName === "SVG")[0], "svg");
    act(() => {
      callHandler(nodeK1, "onPointerDown", { button: 0, pointerId: 7, clientX: 50, clientY: 50 });
    });
    act(() => {
      callHandler(svg, "onPointerMove", { pointerId: 7, clientX: 160, clientY: 40 });
    });
    // IME Escape does NOT cancel drag
    act(() => {
      h.window.dispatchEvent({ type: "keydown", key: "Escape", isComposing: true });
    });
    // Real Escape cancels drag
    act(() => {
      h.window.dispatchEvent({ type: "keydown", key: "Escape", isComposing: false });
    });
    // Trailing move/up must not commit
    act(() => {
      callHandler(svg, "onPointerMove", { pointerId: 7, clientX: 200, clientY: 20 });
      callHandler(svg, "onPointerUp", { pointerId: 7, clientX: 200, clientY: 20 });
    });
    expect(onUpdateKeyframe).not.toHaveBeenCalled();

    // visibilitychange(hidden) cancels drag safely
    act(() => {
      callHandler(nodeK1, "onPointerDown", { button: 0, pointerId: 9, clientX: 50, clientY: 50 });
      callHandler(svg, "onPointerMove", { pointerId: 9, clientX: 180, clientY: 30 });
    });
    act(() => {
      h.document.visibilityState = "hidden";
      h.document.dispatchEvent({ type: "visibilitychange" });
      h.document.visibilityState = "visible";
    });
    act(() => {
      callHandler(svg, "onPointerUp", { pointerId: 9, clientX: 180, clientY: 30 });
    });
    expect(onUpdateKeyframe).not.toHaveBeenCalled();

    // 5. Panel Escape order: notice -> share drawer -> recipes drawer -> propagate; <select> passes through
    act(() => {
      callHandler(must(h.container.byTestId("keyframe-graph-recipes-toggle"), "rt"), "onClick");
      callHandler(must(h.container.byTestId("keyframe-graph-share-toggle"), "st"), "onClick");
    });
    const section = must(h.container.byTestId("keyframe-graph-editor"), "section");
    const selectEl = must(h.container.byTestId("keyframe-graph-conflict-policy"), "select");
    act(() => {
      const r = callHandler(section, "onKeyDown", { key: "Escape", target: selectEl });
      expect(r.propagationStopped).toBe(false);
    });
    expect(h.container.byTestId("keyframe-graph-share-drawer")).not.toBeNull();

    // Repeat Escape consumed without closing drawer
    act(() => {
      const r = callHandler(section, "onKeyDown", { key: "Escape", repeat: true });
      expect(r.propagationStopped).toBe(true);
    });
    expect(h.container.byTestId("keyframe-graph-share-drawer")).not.toBeNull();

    // First Escape closes share drawer, second closes recipes drawer, third propagates
    act(() => {
      callHandler(section, "onKeyDown", { key: "Escape" });
    });
    expect(h.container.byTestId("keyframe-graph-share-drawer")).toBeNull();
    expect(h.container.byTestId("keyframe-graph-recipes-drawer")).not.toBeNull();
    act(() => {
      callHandler(section, "onKeyDown", { key: "Escape" });
    });
    expect(h.container.byTestId("keyframe-graph-recipes-drawer")).toBeNull();
    act(() => {
      const r = callHandler(section, "onKeyDown", { key: "Escape" });
      expect(r.propagationStopped).toBe(false);
    });

    // 6. AutoCutScenePanel: <select> Escape protection & isBusy Escape protection
    const acClip = makeClip("clip_ac_1");
    let resolveAnalyze!: (
      v: Awaited<ReturnType<typeof autoCutEngine.extractEnvelopeFromMediaUrl>>,
    ) => void;
    vi.spyOn(autoCutEngine, "extractEnvelopeFromMediaUrl").mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolveAnalyze = res;
        }),
    );
    const ac = mountWithHarness(
      createElement(AutoCutScenePanel, {
        studio: makeStudio("proj_A", acClip),
        selectedClip: acClip,
        initialOpen: true,
        initialMode: "silence",
      }),
    );
    act(() => {
      callHandler(must(ac.container.byTestId("auto-cut-share-toggle-btn"), "acSt"), "onClick");
    });
    const acBody = must(ac.container.byTestId("auto-cut-scene-body"), "acBody");
    const acSelect = must(ac.container.byTestId("auto-cut-import-policy-select"), "acSel");
    act(() => {
      const r = callHandler(acBody, "onKeyDown", { key: "Escape", target: acSelect });
      expect(r.propagationStopped).toBe(false);
    });
    expect(ac.container.byTestId("auto-cut-share-drawer")).not.toBeNull();

    // Start async analyze -> Escape during isBusy does not close drawer or break busy lock
    await act(async () => {
      callHandler(must(ac.container.byTestId("silence-analyze-btn"), "ab"), "onClick");
    });
    act(() => {
      const r = callHandler(acBody, "onKeyDown", { key: "Escape" });
      expect(r.propagationStopped).toBe(true);
    });
    expect(ac.container.byTestId("auto-cut-share-drawer")).not.toBeNull();
    await act(async () => {
      resolveAnalyze({
        envelope: [{ offsetMs: 0, durationMs: 4000, peak: 0.1, rms: 0.05, db: -20 }],
        sourceMode: "waveform_peaks",
      });
      await Promise.resolve();
    });
  });

  it("シナリオ 4: 同期連打ガード・コピー失敗/タイマー世代・BlobURL遅延解放・重複ID警告ゼロ・クリップ/プロジェクト切替リセット", async () => {
    vi.useFakeTimers();

    const clipA = makeClip("clip_reset_A", [
      { id: "dup", property: "zoom", timeMs: 0, value: 1.0, easing: "ease_in_out" },
      { id: "dup", property: "zoom", timeMs: 1200, value: 1.5, easing: "linear" },
    ]);
    const clipB = makeClip("clip_reset_B");
    const onShiftSeriesTime = vi.fn();

    const createObjectURLSpy = vi.fn(() => "blob:mock-1185-1");
    const revokeObjectURLSpy = vi.fn();
    setGlobal("URL", { createObjectURL: createObjectURLSpy, revokeObjectURL: revokeObjectURLSpy });

    const h = mountWithHarness(
      createElement(KeyframeGraphEditor, {
        clip: clipA,
        property: "zoom",
        playheadLocalMs: 0,
        fallbackValue: 1,
        selectedKeyframeId: "dup",
        customHandlesById: {},
        onSelectProperty: () => {},
        onSelectKeyframe: () => {},
        onSeekLocalMs: () => {},
        onUpdateKeyframe: () => {},
        onUpdateSegmentHandles: () => {},
        onApplySplinePreset: () => {},
        onQuickAddAtPlayhead: () => {},
        onShiftSeriesTime,
      }),
    );

    // 1. Sync double-click lock fires once per microtask, allows second call after microtask
    const shiftBtn = must(h.container.byTestId("keyframe-shift-apply-btn"), "shiftBtn");
    act(() => {
      callHandler(shiftBtn, "onClick");
      callHandler(shiftBtn, "onClick");
    });
    expect(onShiftSeriesTime).toHaveBeenCalledTimes(1);
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      callHandler(shiftBtn, "onClick");
    });
    expect(onShiftSeriesTime).toHaveBeenCalledTimes(2);

    // 2. Clipboard missing -> role="alert" (never silent success)
    act(() => {
      callHandler(must(h.container.byTestId("keyframe-graph-share-toggle"), "st"), "onClick");
    });
    await act(async () => {
      callHandler(must(h.container.byTestId("keyframe-graph-share-copy-btn"), "cb"), "onClick");
    });
    expect(h.container.byTestId("keyframe-graph-share-notice")?.getAttribute("role")).toBe("alert");

    // 3. Copy success timer must NOT erase later failure alert
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("denied"));
    setGlobal("navigator", { clipboard: { writeText } });
    await act(async () => {
      callHandler(must(h.container.byTestId("keyframe-graph-share-copy-btn"), "cb"), "onClick");
    });
    expect(h.container.byTestId("keyframe-graph-share-notice")?.getAttribute("role")).toBe(
      "status",
    );
    await act(async () => {
      callHandler(must(h.container.byTestId("keyframe-graph-share-copy-btn"), "cb"), "onClick");
    });
    expect(h.container.byTestId("keyframe-graph-share-notice")?.getAttribute("role")).toBe("alert");
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    // Failure alert remains visible (not wiped by stale success timer)
    expect(h.container.byTestId("keyframe-graph-share-notice")?.getAttribute("role")).toBe("alert");

    // 4. Deferred Blob URL revocation
    act(() => {
      callHandler(must(h.container.byTestId("keyframe-graph-share-export-btn"), "exp"), "onClick");
    });
    expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(revokeObjectURLSpy).toHaveBeenCalledWith("blob:mock-1185-1");

    // 5. Clip switch resets history (1/50), A/B snapshots, importText, shareNotice
    act(() => {
      callHandler(must(h.container.byTestId("keyframe-graph-record-a-btn"), "recA"), "onClick");
      callHandler(must(h.container.byTestId("keyframe-graph-import-input"), "imp"), "onChange", {
        target: { value: '{"draft":1}' },
      });
    });
    expect(h.container.byTestId("keyframe-graph-apply-a-btn")).not.toBeNull();
    h.rerender(
      createElement(KeyframeGraphEditor, {
        clip: clipB,
        property: "zoom",
        playheadLocalMs: 0,
        fallbackValue: 1,
        selectedKeyframeId: "k1",
        customHandlesById: {},
        onSelectProperty: () => {},
        onSelectKeyframe: () => {},
        onSeekLocalMs: () => {},
        onUpdateKeyframe: () => {},
        onUpdateSegmentHandles: () => {},
        onApplySplinePreset: () => {},
        onQuickAddAtPlayhead: () => {},
        onShiftSeriesTime,
      }),
    );
    expect(h.container.byTestId("keyframe-graph-history-count")?.textContent).toBe("履歴 1/50");
    expect(h.container.byTestId("keyframe-graph-apply-a-btn")).toBeNull();
    expect(h.container.byTestId("keyframe-graph-import-input")?.value).toBe("");
    expect(h.container.byTestId("keyframe-graph-share-notice")).toBeNull();

    // 6. AutoCutScenePanel: 0-item import preserves draft, recipe validation, project switch resets all
    const ac = mountWithHarness(
      createElement(AutoCutScenePanel, {
        studio: makeStudio("proj_1", clipB),
        selectedClip: clipB,
        initialOpen: true,
        initialMode: "silence",
      }),
    );
    ac.storage.setItem(AUTO_CUT_RECIPES_STORAGE_KEY, "[]");
    act(() => {
      callHandler(must(ac.container.byTestId("auto-cut-recipes-toggle-btn"), "rTog"), "onClick");
      callHandler(must(ac.container.byTestId("auto-cut-share-toggle-btn"), "sTog"), "onClick");
    });

    // Recipe name control char rejected with aria-invalid + alert
    const acName = must(ac.container.byTestId("auto-cut-recipe-name-input"), "acName");
    act(() => {
      callHandler(acName, "onChange", { target: { value: "NG\u0007名" } });
      callHandler(must(ac.container.byTestId("auto-cut-recipe-save-btn"), "acSave"), "onClick");
    });
    expect(acName.getAttribute("aria-invalid")).toBe("true");
    expect(ac.container.byTestId("auto-cut-scene-feedback")?.getAttribute("role")).toBe("alert");

    // 0-item JSON import (builtin protected skip) preserves draft
    const builtinSkipJson = JSON.stringify(
      {
        format: AUTO_CUT_PACK_FORMAT,
        version: 1,
        recipes: [
          {
            name: BUILTIN_AUTO_CUT_RECIPES[0].name,
            memo: "skip",
            thresholdDb: -32,
            minSilenceMs: 450,
            paddingMs: 80,
            sensitivityPct: 55,
            minShotMs: 600,
          },
        ],
      },
      null,
      2,
    );
    const acTa = must(ac.container.byTestId("auto-cut-import-textarea"), "acTa");
    act(() => {
      callHandler(acTa, "onChange", { target: { value: builtinSkipJson } });
      callHandler(must(ac.container.byTestId("auto-cut-import-apply-btn"), "acImp"), "onClick");
    });
    expect(acTa.getAttribute("aria-invalid")).toBe("true");
    expect(acTa.value).toBe(builtinSkipJson);
    expect(ac.container.byTestId("auto-cut-scene-feedback")?.getAttribute("role")).toBe("alert");

    // Also keep localStorage key referenced cleanly for lint sanity
    expect(KEYFRAME_GRAPH_RECIPES_STORAGE_KEY.length).toBeGreaterThan(0);

    // Project switch resets drafts, feedback, import textarea
    ac.rerender(
      createElement(AutoCutScenePanel, {
        studio: makeStudio("proj_2", clipB),
        selectedClip: clipB,
        initialOpen: true,
        initialMode: "silence",
      }),
    );
    expect(ac.container.byTestId("auto-cut-import-textarea")?.value).toBe("");
    expect(ac.container.byTestId("auto-cut-recipe-name-input")?.value).toBe("");
    expect(ac.container.byTestId("auto-cut-scene-feedback")).toBeNull();
  });
});
