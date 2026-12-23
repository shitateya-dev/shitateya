import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { invokeTopModalEscapeHandler, useStudioShortcuts } from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { CanvasSizeModal } from "../features/photo/CanvasSizeModal";
import {
  CANVAS_SIZE_PACK_SCHEMA,
  clearCanvasSizeSpecs,
} from "../features/photo/canvasSizePresetStore";
import { photoProActions } from "../features/photo/photoProStore";
import { SnsBatchExportModal } from "../features/photo/SnsBatchExportModal";
import {
  createDefaultSnsVariants,
  type SnsRgbaBuffer,
} from "../features/photo/snsBatchExportEngine";
import { SNS_PACK_SCHEMA, SNS_PACK_VERSION } from "../features/photo/snsBatchPresetStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

// ---------------------------------------------------------------------------
// Minimal real DOM + capture/bubble event harness for React 19 createRoot()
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
    for (const c of this.childNodes) {
      if (c.contains(target)) return true;
    }
    return false;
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
  files: File[] | null = null;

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
  getAttributeNames(): string[] {
    return [...this.attrs.keys()];
  }
  get children(): HarnessElement[] {
    return this.childNodes.filter((c): c is HarnessElement => c instanceof HarnessElement);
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
    callProp(this, "onBlur", {
      target: this,
      currentTarget: this,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
  }

  getContext(): Record<string, unknown> {
    return {
      clearRect: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      save: () => {},
      restore: () => {},
      translate: () => {},
      rotate: () => {},
      scale: () => {},
      clip: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {},
      bezierCurveTo: () => {},
      rect: () => {},
      ellipse: () => {},
      arc: () => {},
      fill: () => {},
      stroke: () => {},
      drawImage: () => {},
      fillText: () => {},
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(1, w * h) * 4),
      }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(1, w * h) * 4),
      }),
      putImageData: () => {},
    };
  }

  toBlob(cb: (blob: Blob | null) => void): void {
    cb(new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }));
  }
  toDataURL(): string {
    return "data:image/png;base64,iVBORw0KGgo=";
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

  findByTestId(id: string): HarnessElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
}

class HarnessDocument extends HarnessNode {
  body: HarnessElement;
  head: HarnessElement;
  documentElement: HarnessElement;
  defaultView: Record<string, unknown>;
  activeElement: HarnessElement | null = null;
  visibilityState: "visible" | "hidden" = "visible";

  constructor(view: Record<string, unknown>) {
    super(9, "#document", null);
    this.defaultView = view;
    this.documentElement = new HarnessElement("html", this);
    this.head = new HarnessElement("head", this);
    this.body = new HarnessElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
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
  querySelector(): null {
    return null;
  }
}

function findReactProps(el: HarnessElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return ((el as unknown as Record<string, unknown>)[key] as Record<string, unknown>) ?? {};
}

function callProp(el: HarnessElement, name: string, event: Record<string, unknown>) {
  const fn = findReactProps(el)[name] as ((e: Record<string, unknown>) => void) | undefined;
  if (typeof fn === "function") fn({ ...event, currentTarget: el });
}

interface HarnessEnv {
  window: Record<string, unknown>;
  document: HarnessDocument;
  container: HarnessElement;
  dispatchWindowEvent: (type: string, extra?: Record<string, unknown>) => void;
  setNativeValue: (el: HarnessElement, nextValue: string) => void;
  fireFileChange: (el: HarnessElement, files: File[]) => void;
  cleanup: () => void;
}

function createHarnessEnv(): HarnessEnv {
  const windowListeners = new Map<string, Array<{ fn: AnyListener; capture: boolean }>>();
  const normalizeCapture = (opt?: boolean | AddEventListenerOptions): boolean =>
    typeof opt === "boolean" ? opt : Boolean(opt?.capture);

  const prev = new Map<string, unknown>();
  const keys = [
    "window",
    "document",
    "HTMLElement",
    "HTMLIFrameElement",
    "SVGElement",
    "Element",
    "Node",
    "IS_REACT_ACT_ENVIRONMENT",
  ];
  for (const k of keys) {
    prev.set(k, (globalThis as Record<string, unknown>)[k]);
  }

  class HarnessIFrameElement extends HarnessElement {}

  const mockWindow: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 720,
    location: { search: "" },
    navigator: { platform: "MacIntel", userAgent: "Mozilla/5.0" },
    addEventListener: (type: string, fn: AnyListener, opt?: boolean | AddEventListenerOptions) => {
      const capture = normalizeCapture(opt);
      const list = windowListeners.get(type) ?? [];
      if (!list.some((item) => item.fn === fn && item.capture === capture)) {
        list.push({ fn, capture });
        windowListeners.set(type, list);
      }
    },
    removeEventListener: (
      type: string,
      fn: AnyListener,
      opt?: boolean | AddEventListenerOptions,
    ) => {
      const capture = normalizeCapture(opt);
      const list = windowListeners.get(type);
      if (!list) return;
      const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
      if (idx >= 0) list.splice(idx, 1);
    },
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    HTMLElement: HarnessElement,
    HTMLIFrameElement: HarnessIFrameElement,
    SVGElement: HarnessElement,
    Element: HarnessElement,
    Node: HarnessNode,
  };

  const mockDocument = new HarnessDocument(mockWindow);
  mockWindow.document = mockDocument;
  mockWindow.window = mockWindow;
  const container = mockDocument.createElement("div");
  mockDocument.body.appendChild(container);

  (globalThis as Record<string, unknown>).window = mockWindow;
  (globalThis as Record<string, unknown>).document = mockDocument;
  (globalThis as Record<string, unknown>).HTMLElement = HarnessElement;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = HarnessIFrameElement;
  (globalThis as Record<string, unknown>).SVGElement = HarnessElement;
  (globalThis as Record<string, unknown>).Element = HarnessElement;
  (globalThis as Record<string, unknown>).Node = HarnessNode;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  const dispatchWindowEvent = (type: string, extra: Record<string, unknown> = {}) => {
    let propagationStopped = false;
    let immediateStopped = false;
    const ev: Record<string, unknown> = {
      type,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      target: extra.target ?? mockDocument.body,
      ...extra,
      preventDefault: () => {},
      stopPropagation: () => {
        propagationStopped = true;
      },
      stopImmediatePropagation: () => {
        immediateStopped = true;
        propagationStopped = true;
      },
    };
    const all = [...(windowListeners.get(type) ?? [])];
    for (const entry of all.filter((x) => x.capture)) {
      if (immediateStopped) break;
      entry.fn(ev);
    }
    if (!propagationStopped) {
      for (const entry of all.filter((x) => !x.capture)) {
        if (immediateStopped) break;
        entry.fn(ev);
      }
    }
  };

  const setNativeValue = (el: HarnessElement, nextValue: string) => {
    el.value = nextValue;
    el.attrs.set("value", nextValue);
    callProp(el, "onChange", {
      target: el,
      currentTarget: el,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
  };

  const fireFileChange = (el: HarnessElement, files: File[]) => {
    el.files = files;
    el.value = files[0]?.name ?? "";
    callProp(el, "onChange", {
      target: el,
      currentTarget: el,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
  };

  const cleanup = () => {
    for (const [k, v] of prev.entries()) {
      if (v === undefined) delete (globalThis as Record<string, unknown>)[k];
      else (globalThis as Record<string, unknown>)[k] = v;
    }
  };

  return {
    window: mockWindow,
    document: mockDocument,
    container,
    dispatchWindowEvent,
    setNativeValue,
    fireFileChange,
    cleanup,
  };
}

function makeTestSourceBuffer(width = 64, height = 36): SnsRgbaBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 50;
    data[i + 1] = 130;
    data[i + 2] = 210;
    data[i + 3] = 255;
  }
  return { width, height, data };
}

function makeStudio(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  return {
    clientMode: "browser",
    project,
    timeline: null,
    workspace: "photo",
    density: "desktop",
    viewportWidth: 1920,
    loadedImages: new Map(),
    exportModalOpen: false,
    setExportModalOpen: () => {},
    selectedLayerId: project.layers[0]?.id ?? null,
    updateProjectSettings: async () => {},
    ...overrides,
  } as unknown as StudioStateController;
}

function createDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mustGet(container: HarnessElement, testId: string): HarnessElement {
  const el = container.findByTestId(testId);
  if (!el) throw new Error(`Missing data-testid="${testId}"`);
  return el;
}

function makeSyntheticKeyEvent(
  target: HarnessElement,
  key: string,
  extra: Record<string, unknown> = {},
) {
  const isComposing = Boolean(extra.isComposing);
  const keyCode =
    typeof extra.keyCode === "number"
      ? extra.keyCode
      : key === "Enter"
        ? 13
        : key === "Escape"
          ? 27
          : 0;
  return {
    key,
    code: key,
    isComposing,
    keyCode,
    nativeEvent: { isComposing, keyCode },
    repeat: Boolean(extra.repeat),
    target,
    currentTarget: target,
    preventDefault: () => {},
    stopPropagation: () => {},
    ...extra,
  };
}

function ShortcutsWrapper({ children }: { children: React.ReactNode }) {
  const [studio] = useState(
    () =>
      ({
        clientMode: "browser",
        project: null,
        timeline: null,
        workspace: "photo",
        exportModalOpen: false,
        setExportModalOpen: () => {},
      }) as unknown as StudioStateController,
  );
  useStudioShortcuts(studio, { activeStudioMode: "photo" });
  return createElement("div", null, children);
}

afterEach(() => {
  photoProActions.resetPhotoProState();
  clearCanvasSizeSpecs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Issue #1178: SNS一括書き出し画面・キャンバスサイズ変更画面の徹底 UX・入力/ファイル安全・IME/Escape・非同期競合 QA", () => {
  it("シナリオ 1: 端数/10px未満フォントゼロ・輝度ホバーゼロ・select上書きゼロ・maxLength撤廃・数値type=text契約・CSS変数定義済み", () => {
    const root = resolve(process.cwd());
    const themeCss = readFileSync(resolve(root, "src/styles/theme.css"), "utf8");
    const definedVars = new Set([...themeCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]));

    for (const rel of [
      "src/features/photo/SnsBatchExportModal.tsx",
      "src/features/photo/CanvasSizeModal.tsx",
    ]) {
      const src = readFileSync(resolve(root, rel), "utf8");
      expect(src, `${rel} fractional px`).not.toMatch(/text-\[\d+\.\d+px\]/);
      expect(src, `${rel} <10px font`).not.toMatch(/text-\[(?:[0-9]|9(?:\.\d+)?)px\]/);
      expect(src, `${rel} hover:brightness`).not.toMatch(/hover:brightness-/);
      expect(src, `${rel} text-muted`).not.toContain("text-[var(--text-muted)]");
      expect(src, `${rel} dim disabled`).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
      expect(src, `${rel} window keydown listener`).not.toMatch(
        /window\.addEventListener\(\s*["']keydown["']/,
      );
      expect(src, `${rel} numeric type=number`).not.toMatch(/type="number"/);

      const usedVars = [...src.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)].map((m) => m[1]);
      const missing = usedVars.filter((name) => !definedVars.has(name));
      expect(missing, `${rel} undefined CSS vars`).toEqual([]);
    }

    const snsSrc = readFileSync(
      resolve(root, "src/features/photo/SnsBatchExportModal.tsx"),
      "utf8",
    );
    expect(snsSrc).not.toContain("maxLength={MAX_SNS_NAME_LEN}");
    expect(snsSrc).not.toContain("maxLength={MAX_SNS_MEMO_LEN}");
    expect((snsSrc.match(/重複時の扱い/g) ?? []).length).toBe(1);
    expect(snsSrc).toContain("max-h-[38vh]");
    expect(snsSrc).not.toMatch(
      /data-testid="sns-import-policy-select"[\s\S]{0,280}bg-\[var\(--bg-canvas\)\]/,
    );

    const canvasSrc = readFileSync(resolve(root, "src/features/photo/CanvasSizeModal.tsx"), "utf8");
    expect(canvasSrc).toContain('stroke="#0f172a"');
    expect(canvasSrc).toContain('stroke="#f8fafc"');
  });

  it("シナリオ 2: 単行制御文字・UTF-8バイト長・数値文字列下書き（空/全角/非有限/丸め前範囲）・整形済みJSON無警告・0件/部分除外時の下書き保持", async () => {
    const env = createHarnessEnv();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let root: Root | null = null;
    try {
      const client = createBrowserStudioClient();
      const project = await client.createProject({
        name: "QA_1178",
        canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
      });
      const studio = makeStudio(project);
      root = createRoot(env.container as unknown as Element);

      // --- SnsBatchExportModal ---
      await act(async () => {
        root?.render(
          createElement(SnsBatchExportModal, {
            open: true,
            studio,
            onClose: () => {},
            sourceBufferOverride: makeTestSourceBuffer(),
          }),
        );
      });

      // Control char & UTF-8 byte limit on baseFileName
      const baseInput = mustGet(env.container, "sns-batch-basename-input");
      await act(async () => {
        env.setNativeValue(baseInput, "bad\u2028name");
      });
      expect(mustGet(env.container, "sns-basename-error").getAttribute("role")).toBe("alert");
      expect(mustGet(env.container, "sns-batch-export-btn").disabled).toBe(true);
      await act(async () => {
        env.setNativeValue(baseInput, "あ".repeat(41)); // 123 bytes > 120 bytes
      });
      expect(mustGet(env.container, "sns-basename-error").textContent).toContain("120 バイト");
      await act(async () => {
        env.setNativeValue(baseInput, "valid_name");
      });
      expect(env.container.findByTestId("sns-basename-error")).toBeNull();
      expect(mustGet(env.container, "sns-batch-export-btn").disabled).toBe(false);

      // Upper drawer mutual exclusion: bundles -> compare closes bundles
      await act(async () => {
        mustGet(env.container, "sns-bundles-toggle-btn").click();
      });
      expect(env.container.findByTestId("sns-bundles-drawer")).not.toBeNull();

      // Search control char keeps last valid results and clears error when fixed
      const bundleSearch = mustGet(env.container, "sns-bundle-search-input");
      await act(async () => {
        env.setNativeValue(bundleSearch, "WebP");
      });
      const validCountBefore = env.container.findAll(
        (el) => el.getAttribute("data-testid") === "sns-bundle-card",
      ).length;
      expect(validCountBefore).toBe(1);
      await act(async () => {
        env.setNativeValue(bundleSearch, "WebP\u0007");
      });
      expect(mustGet(env.container, "sns-bundle-search-error").getAttribute("role")).toBe("alert");
      expect(
        env.container.findAll((el) => el.getAttribute("data-testid") === "sns-bundle-card").length,
      ).toBe(1);
      await act(async () => {
        env.setNativeValue(bundleSearch, "WebP");
      });
      expect(env.container.findByTestId("sns-bundle-search-error")).toBeNull();

      // Bundle name UTF-8 byte limit & no silent truncation + aria-invalid
      const bundleNameInput = mustGet(env.container, "sns-bundle-name-input");
      await act(async () => {
        env.setNativeValue(bundleNameInput, "あ".repeat(41));
      });
      await act(async () => {
        mustGet(env.container, "sns-bundle-save-btn").click();
      });
      expect(mustGet(env.container, "sns-preset-feedback").getAttribute("role")).toBe("alert");
      expect(bundleNameInput.getAttribute("aria-invalid")).toBe("true");
      expect(bundleNameInput.value).toBe("あ".repeat(41));
      await act(async () => {
        env.setNativeValue(bundleNameInput, "正常バンドル");
      });
      expect(bundleNameInput.getAttribute("aria-invalid")).toBeNull();

      // Bundle memo control char sets aria-invalid on memo only (not name)
      const bundleMemoInput = mustGet(env.container, "sns-bundle-memo-input");
      await act(async () => {
        env.setNativeValue(bundleMemoInput, "bad\u0007memo");
      });
      await act(async () => {
        mustGet(env.container, "sns-bundle-save-btn").click();
      });
      expect(bundleMemoInput.getAttribute("aria-invalid")).toBe("true");
      expect(bundleNameInput.getAttribute("aria-invalid")).toBeNull();
      await act(async () => {
        env.setNativeValue(bundleMemoInput, "正常メモ");
      });
      expect(bundleMemoInput.getAttribute("aria-invalid")).toBeNull();

      // Mutual exclusion: open compare closes bundles
      await act(async () => {
        mustGet(env.container, "sns-compare-toggle-btn").click();
      });
      expect(env.container.findByTestId("sns-compare-drawer")).not.toBeNull();
      expect(env.container.findByTestId("sns-bundles-drawer")).toBeNull();

      // Share drawer JSON validation: pretty-printed valid JSON works with zero false alert; 0-item keeps draft
      await act(async () => {
        mustGet(env.container, "sns-share-toggle-btn").click();
      });
      const shareTextarea = mustGet(env.container, "sns-share-textarea");
      const escapedCtrlJson = JSON.stringify({
        schema: SNS_PACK_SCHEMA,
        version: SNS_PACK_VERSION,
        bundles: [
          {
            name: "ctrl\u0085test",
            memo: "",
            payload: { format: "png", quality: 90, deliveryMode: "zip", variants: [] },
          },
        ],
      });
      await act(async () => {
        env.setNativeValue(shareTextarea, escapedCtrlJson);
      });
      await act(async () => {
        mustGet(env.container, "sns-share-import-btn").click();
      });
      expect(mustGet(env.container, "sns-preset-feedback").getAttribute("role")).toBe("alert");
      expect(shareTextarea.value).toBe(escapedCtrlJson);

      // Deep nested JSON rejected without stack overflow
      let deepJson = '"leaf"';
      for (let i = 0; i < 40; i += 1) deepJson = `{"a":${deepJson}}`;
      await act(async () => {
        env.setNativeValue(shareTextarea, deepJson);
      });
      await act(async () => {
        mustGet(env.container, "sns-share-import-btn").click();
      });
      expect(mustGet(env.container, "sns-preset-feedback").textContent).toContain("入れ子");

      // Leading UTF-8 BOM (\ufeff) rejected keeping draft
      const bomJson = `\ufeff${JSON.stringify({ schema: SNS_PACK_SCHEMA, version: SNS_PACK_VERSION, bundles: [] })}`;
      await act(async () => {
        env.setNativeValue(shareTextarea, bomJson);
      });
      await act(async () => {
        mustGet(env.container, "sns-share-import-btn").click();
      });
      expect(mustGet(env.container, "sns-preset-feedback").getAttribute("role")).toBe("alert");
      expect(mustGet(env.container, "sns-preset-feedback").textContent).toContain("BOM");
      expect(shareTextarea.value).toBe(bomJson);

      // Valid pretty-printed JSON with 0 bundles keeps draft & shows alert
      const zeroPack = JSON.stringify(
        { schema: SNS_PACK_SCHEMA, version: SNS_PACK_VERSION, bundles: [] },
        null,
        2,
      );
      await act(async () => {
        env.setNativeValue(shareTextarea, zeroPack);
      });
      await act(async () => {
        mustGet(env.container, "sns-share-import-btn").click();
      });
      expect(mustGet(env.container, "sns-preset-feedback").getAttribute("role")).toBe("alert");
      expect(shareTextarea.value).toBe(zeroPack);

      // Valid pretty-printed JSON with 1 bundle succeeds with zero control-char warning
      const goodPack = JSON.stringify(
        {
          schema: SNS_PACK_SCHEMA,
          version: SNS_PACK_VERSION,
          bundles: [
            {
              name: "整形テスト展開",
              memo: "正規JSON",
              payload: {
                format: "png",
                quality: 90,
                deliveryMode: "zip",
                variants: [
                  {
                    labelJa: "正方形投稿 / アイコン",
                    width: 1080,
                    height: 1080,
                    enabled: true,
                    fitMode: "cover_crop",
                    focalX: 0.5,
                    focalY: 0.5,
                    blurRadiusPx: 24,
                    backgroundColor: "#111827",
                  },
                ],
              },
            },
          ],
        },
        null,
        2,
      );
      await act(async () => {
        env.setNativeValue(shareTextarea, goodPack);
      });
      await act(async () => {
        mustGet(env.container, "sns-share-import-btn").click();
      });
      expect(mustGet(env.container, "sns-preset-feedback").getAttribute("role")).toBe("status");
      expect(mustGet(env.container, "sns-preset-feedback").textContent).toContain("追加 1件");

      // SNS custom label aria-invalid & numeric Escape restore without erroneous onBlur
      await act(async () => {
        mustGet(env.container, "sns-add-custom-toggle").click();
      });
      const customLabel = mustGet(env.container, "sns-custom-label-input");
      await act(async () => {
        env.setNativeValue(customLabel, "bad\u2029label");
      });
      await act(async () => {
        mustGet(env.container, "sns-add-custom-submit").click();
      });
      expect(customLabel.getAttribute("aria-invalid")).toBe("true");
      await act(async () => {
        env.setNativeValue(customLabel, "全角バナー");
      });
      expect(customLabel.getAttribute("aria-invalid")).toBeNull();

      const customW = mustGet(env.container, "sns-custom-width-input");
      await act(async () => {
        env.setNativeValue(customW, "");
      });
      expect(customW.value).toBe("");
      await act(async () => {
        env.setNativeValue(customW, "63.6");
      });
      await act(async () => {
        mustGet(env.container, "sns-add-custom-submit").click();
      });
      expect(mustGet(env.container, "sns-custom-error").textContent).toContain("64〜8192");
      expect(customW.getAttribute("aria-invalid")).toBe("true");
      // Escape restores committed customW ("1200"), clears error, suppresses erroneous onBlur
      await act(async () => {
        customW.focus();
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(customW.value).toBe("1200");
      expect(customW.getAttribute("aria-invalid")).toBeNull();
      expect(env.container.findByTestId("sns-custom-error")).toBeNull();
      // Full-width digits work
      await act(async () => {
        env.setNativeValue(customW, "１２００");
      });
      await act(async () => {
        mustGet(env.container, "sns-add-custom-submit").click();
      });
      expect(env.container.findByTestId("sns-custom-size-form")).toBeNull();

      // --- CanvasSizeModal ---
      await act(async () => {
        root?.render(
          createElement(
            ShortcutsWrapper,
            null,
            createElement(CanvasSizeModal, {
              open: true,
              studio,
              project,
              onClose: () => {},
            }),
          ),
        );
      });

      const absW = mustGet(env.container, "canvas-size-width-input");
      const applyBtn = mustGet(env.container, "canvas-size-apply-button");
      // Pre-rounding out-of-range & non-numeric disable Apply
      await act(async () => {
        env.setNativeValue(absW, "8192.4");
      });
      expect(mustGet(env.container, "canvas-size-dimension-error").textContent).toContain(
        "64〜8192",
      );
      expect(applyBtn.disabled).toBe(true);
      await act(async () => {
        env.setNativeValue(absW, "abc");
      });
      expect(mustGet(env.container, "canvas-size-dimension-error").getAttribute("role")).toBe(
        "alert",
      );
      // Escape restores committed value & suppresses erroneous blur error
      await act(async () => {
        absW.focus();
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(absW.value).toBe("1280");
      expect(env.container.findByTestId("canvas-size-dimension-error")).toBeNull();

      // Full-width digits work
      await act(async () => {
        env.setNativeValue(absW, "１６００");
      });
      expect(env.container.findByTestId("canvas-size-dimension-error")).toBeNull();
      expect(applyBtn.disabled).toBe(false);

      // Invalid draft cleared when selecting preset
      await act(async () => {
        env.setNativeValue(absW, "");
      });
      await act(async () => {
        mustGet(env.container, "canvas-size-preset-square_1_1").click();
      });
      expect(env.container.findByTestId("canvas-size-dimension-error")).toBeNull();
      expect(mustGet(env.container, "canvas-size-width-input").value).toBe("1080");

      // Spec drawer inline error visible inside drawer + aria-invalid on name/memo/custom-name
      await act(async () => {
        mustGet(env.container, "canvas-size-specs-toggle").click();
      });
      const specNameInput = mustGet(env.container, "canvas-size-spec-name-input");
      const specMemoInput = mustGet(env.container, "canvas-size-spec-memo-input");
      const bottomCustomName = mustGet(env.container, "canvas-size-custom-name-input");
      await act(async () => {
        env.setNativeValue(specNameInput, "bad\u0000spec");
      });
      await act(async () => {
        mustGet(env.container, "canvas-size-spec-save-btn").click();
      });
      expect(mustGet(env.container, "canvas-size-spec-error").getAttribute("role")).toBe("alert");
      expect(specNameInput.getAttribute("aria-invalid")).toBe("true");
      expect(bottomCustomName.getAttribute("aria-invalid")).toBe("true");
      await act(async () => {
        env.setNativeValue(specNameInput, "正常規格");
        env.setNativeValue(specMemoInput, "bad\u0085memo");
      });
      expect(specNameInput.getAttribute("aria-invalid")).toBeNull();
      await act(async () => {
        mustGet(env.container, "canvas-size-spec-save-btn").click();
      });
      expect(specMemoInput.getAttribute("aria-invalid")).toBe("true");
      await act(async () => {
        env.setNativeValue(specMemoInput, "正常メモ");
      });
      expect(specMemoInput.getAttribute("aria-invalid")).toBeNull();

      // Partial rejection (rejected > 0) keeps Canvas importText draft & shows alert
      await act(async () => {
        mustGet(env.container, "canvas-size-share-toggle").click();
      });
      const canvasImport = mustGet(env.container, "canvas-size-import-input");
      const partialPack = JSON.stringify({
        schema: CANVAS_SIZE_PACK_SCHEMA,
        version: 1,
        specs: [
          {
            label: "有効規格",
            memo: "ok",
            width: 1000,
            height: 1000,
            anchor: "center",
            fillMode: "solid",
            fillHex: "#141518",
          },
          {
            label: "不正規格",
            width: 10,
            height: 1000,
            anchor: "center",
            fillMode: "solid",
            fillHex: "#141518",
          },
        ],
      });
      await act(async () => {
        env.setNativeValue(canvasImport, partialPack);
      });
      await act(async () => {
        mustGet(env.container, "canvas-size-import-run-btn").click();
      });
      expect(mustGet(env.container, "canvas-size-share-notice").getAttribute("role")).toBe("alert");
      expect(mustGet(env.container, "canvas-size-share-notice").textContent).toContain("一部除外");
      expect(canvasImport.value).toBe(partialPack);

      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      if (root) await act(async () => root?.unmount());
      env.cleanup();
    }
  });

  it("シナリオ 3: FileReader 検証/onerror/onabort/世代競合・コピー失敗＆競合・URL.revokeObjectURL 遅延解放＆アンマウント回収", async () => {
    const env = createHarnessEnv();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const origFileReader = globalThis.FileReader;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const origClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");

    const readers: Array<{
      onload: (() => void) | null;
      onerror: (() => void) | null;
      onabort: (() => void) | null;
      result: unknown;
      aborted: boolean;
      readAsText: () => void;
      abort: () => void;
    }> = [];

    class MockFileReader {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      result: unknown = null;
      aborted = false;
      constructor() {
        readers.push(this);
      }
      readAsText() {}
      abort() {
        this.aborted = true;
      }
    }

    const revoked: string[] = [];
    let urlSeq = 0;
    URL.createObjectURL = vi.fn(() => {
      urlSeq += 1;
      return `blob:test-${urlSeq}`;
    });
    URL.revokeObjectURL = vi.fn((u: string) => {
      revoked.push(u);
    });
    globalThis.FileReader = MockFileReader as unknown as typeof FileReader;

    let root: Root | null = null;
    try {
      const client = createBrowserStudioClient();
      const project = await client.createProject({
        name: "IO_1178",
        canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
      });
      const studio = makeStudio(project);
      root = createRoot(env.container as unknown as Element);

      await act(async () => {
        root?.render(
          createElement(CanvasSizeModal, { open: true, studio, project, onClose: () => {} }),
        );
      });
      await act(async () => {
        mustGet(env.container, "canvas-size-share-toggle").click();
      });

      const fileInput = mustGet(env.container, "canvas-size-import-file-input");
      const importInput = mustGet(env.container, "canvas-size-import-input");
      await act(async () => {
        env.setNativeValue(importInput, "keep-my-draft");
      });

      // Reject wrong extension & keep draft & reset value
      await act(async () => {
        env.fireFileChange(fileInput, [new File(["hello"], "bad.txt", { type: "text/plain" })]);
      });
      expect(mustGet(env.container, "canvas-size-share-notice").getAttribute("role")).toBe("alert");
      expect(importInput.value).toBe("keep-my-draft");
      expect(fileInput.value).toBe("");

      // Reject 0-byte JSON & keep draft
      await act(async () => {
        env.fireFileChange(fileInput, [new File([], "empty.json", { type: "application/json" })]);
      });
      expect(mustGet(env.container, "canvas-size-share-notice").textContent).toContain("0バイト");
      expect(importInput.value).toBe("keep-my-draft");

      // Reject wrong MIME (.json with text/plain) & oversized (>512 KB) keeping draft
      await act(async () => {
        env.fireFileChange(fileInput, [new File(["{}"], "mime.json", { type: "text/plain" })]);
      });
      expect(mustGet(env.container, "canvas-size-share-notice").getAttribute("role")).toBe("alert");
      expect(importInput.value).toBe("keep-my-draft");
      expect(fileInput.value).toBe("");

      await act(async () => {
        env.fireFileChange(fileInput, [
          new File([new Uint8Array(512 * 1024 + 1)], "huge.json", { type: "application/json" }),
        ]);
      });
      expect(mustGet(env.container, "canvas-size-share-notice").textContent).toContain("512 KB");
      expect(importInput.value).toBe("keep-my-draft");

      // Race: slow file A aborted by fast file B (parameterized MIME application/json;charset=utf-8 accepted!)
      await act(async () => {
        env.fireFileChange(fileInput, [
          new File(['{"a":1}'], "slow.json", { type: "application/json;charset=utf-8" }),
        ]);
      });
      await act(async () => {
        env.fireFileChange(fileInput, [
          new File(['{"b":2}'], "fast.json", { type: "application/json" }),
        ]);
      });
      expect(readers[0].aborted).toBe(true);
      await act(async () => {
        readers[1].result = '{"b":2}';
        readers[1].onload?.();
      });
      expect(importInput.value).toBe('{"b":2}');
      await act(async () => {
        readers[0].onabort?.();
      });
      expect(importInput.value).toBe('{"b":2}');
      expect(mustGet(env.container, "canvas-size-share-notice").getAttribute("role")).toBe(
        "status",
      );

      // Non-string FileReader result shows alert & keeps draft
      await act(async () => {
        env.fireFileChange(fileInput, [
          new File(['{"c":3}'], "bin.json", { type: "application/json" }),
        ]);
      });
      await act(async () => {
        readers[2].result = new ArrayBuffer(4);
        readers[2].onload?.();
      });
      expect(mustGet(env.container, "canvas-size-share-notice").getAttribute("role")).toBe("alert");
      expect(importInput.value).toBe('{"b":2}');

      // FileReader onerror shows alert & keeps draft
      await act(async () => {
        env.fireFileChange(fileInput, [
          new File(['{"d":4}'], "err.json", { type: "application/json" }),
        ]);
      });
      await act(async () => {
        readers[3].onerror?.();
      });
      expect(mustGet(env.container, "canvas-size-share-notice").getAttribute("role")).toBe("alert");
      expect(importInput.value).toBe('{"b":2}');

      // Clipboard unavailable -> alert (not fake success!)
      Object.defineProperty(globalThis.navigator, "clipboard", {
        configurable: true,
        value: undefined,
      });
      await act(async () => {
        mustGet(env.container, "canvas-size-share-copy-btn").click();
      });
      expect(mustGet(env.container, "canvas-size-share-notice").getAttribute("role")).toBe("alert");

      // Clipboard race: slow copy A rejected AFTER fast copy B succeeded must NOT overwrite B!
      const copyA = createDeferred<void>();
      const copyB = createDeferred<void>();
      let copyIdx = 0;
      Object.defineProperty(globalThis.navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: () => {
            copyIdx += 1;
            return copyIdx === 1 ? copyA.promise : copyB.promise;
          },
        },
      });
      await act(async () => {
        mustGet(env.container, "canvas-size-share-copy-btn").click();
        mustGet(env.container, "canvas-size-share-copy-btn").click();
        copyB.resolve();
        await Promise.resolve();
      });
      expect(mustGet(env.container, "canvas-size-share-notice").getAttribute("role")).toBe(
        "status",
      );
      await act(async () => {
        copyA.reject(new Error("late copy failure"));
        await Promise.resolve();
      });
      expect(mustGet(env.container, "canvas-size-share-notice").getAttribute("role")).toBe(
        "status",
      );

      // Delayed URL.revokeObjectURL: NOT revoked synchronously, revoked cleanly on unmount
      vi.useFakeTimers();
      await act(async () => {
        mustGet(env.container, "canvas-size-share-export-btn").click();
      });
      expect(revoked).toHaveLength(0);
      await act(async () => {
        root?.unmount();
        root = null;
      });
      expect(revoked).toEqual(["blob:test-1"]);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      if (root) await act(async () => root?.unmount());
      globalThis.FileReader = origFileReader;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      if (origClipboard) Object.defineProperty(globalThis.navigator, "clipboard", origClipboard);
      env.cleanup();
    }
  });

  it("シナリオ 4: duplicate ID 一意キー・スライダー独立ドラッグ無リセット・scope切替・busy/exporting全ロック・repeatラッチ解除・実開閉LIFO・連打ロック・IME保護", async () => {
    const env = createHarnessEnv();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const origToBlob = HarnessElement.prototype.toBlob;
    let root: Root | null = null;
    try {
      const client = createBrowserStudioClient();
      const projA = await client.createProject({
        name: "Scope_A",
        canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
      });
      const projB = await client.createProject({
        name: "Scope_B",
        canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
      });
      const dupVariants = [
        { ...createDefaultSnsVariants()[0], id: "dup_id", enabled: true },
        { ...createDefaultSnsVariants()[1], id: "dup_id", enabled: true },
      ];
      const onClose = vi.fn();
      root = createRoot(env.container as unknown as Element);

      // Duplicate variant IDs render with ZERO duplicate-key console.error
      await act(async () => {
        root?.render(
          createElement(SnsBatchExportModal, {
            open: true,
            studio: makeStudio(projA),
            onClose,
            initialVariants: dupVariants,
            sourceBufferOverride: makeTestSourceBuffer(),
          }),
        );
      });
      expect(errorSpy).not.toHaveBeenCalled();

      // Blocker 1 regression: switch format to JPEG, drag quality + duplicate card focalX sliders -> MUST NOT reset modal!
      await act(async () => {
        mustGet(env.container, "sns-format-jpeg").click();
      });
      const qualitySlider = mustGet(env.container, "sns-quality-slider");
      await act(async () => {
        callProp(qualitySlider, "onPointerDown", {
          pointerId: 1,
          button: 0,
          currentTarget: qualitySlider,
        });
        env.setNativeValue(qualitySlider, "75");
      });
      // Still JPEG (did NOT reset to PNG!), quality slider still mounted & shows draft 75
      expect(mustGet(env.container, "sns-format-jpeg").getAttribute("aria-pressed")).toBe("true");
      expect(mustGet(env.container, "sns-quality-slider").value).toBe("75");
      await act(async () => {
        callProp(qualitySlider, "onPointerUp", {
          pointerId: 1,
          button: 0,
          currentTarget: qualitySlider,
        });
      });
      expect(mustGet(env.container, "sns-quality-slider").value).toBe("75");

      // Duplicate ID sliderScopeKey isolation: dragging card 1 focalX does NOT change card 2 focalX
      const focalXSliders = env.container.findAll(
        (el) => el.getAttribute("data-testid") === "sns-card-focal-x-dup_id",
      );
      expect(focalXSliders).toHaveLength(2);
      await act(async () => {
        callProp(focalXSliders[0], "onPointerDown", {
          pointerId: 2,
          button: 0,
          currentTarget: focalXSliders[0],
        });
        env.setNativeValue(focalXSliders[0], "20");
      });
      expect(focalXSliders[0].value).toBe("20");
      expect(focalXSliders[1].value).toBe("50");
      await act(async () => {
        callProp(focalXSliders[0], "onPointerUp", {
          pointerId: 2,
          button: 0,
          currentTarget: focalXSliders[0],
        });
      });

      // Open bundles drawer, enter draft, switch project -> all reset (including format/deliveryMode/drafts)!
      await act(async () => {
        mustGet(env.container, "sns-bundles-toggle-btn").click();
      });
      await act(async () => {
        env.setNativeValue(mustGet(env.container, "sns-bundle-name-input"), "持ち越し禁止名");
        mustGet(env.container, "sns-delivery-individual").click();
      });
      await act(async () => {
        root?.render(
          createElement(SnsBatchExportModal, {
            open: true,
            studio: makeStudio(projB),
            onClose,
            initialVariants: dupVariants,
            sourceBufferOverride: makeTestSourceBuffer(),
          }),
        );
      });
      expect(env.container.findByTestId("sns-bundles-drawer")).toBeNull();
      expect(mustGet(env.container, "sns-delivery-zip").getAttribute("aria-pressed")).toBe("true");
      await act(async () => {
        mustGet(env.container, "sns-bundles-toggle-btn").click();
      });
      expect(mustGet(env.container, "sns-bundle-name-input").value).toBe("");

      // Sync microtask double-click lock + IME Enter ignored on bundle name
      const bundleName = mustGet(env.container, "sns-bundle-name-input");
      await act(async () => {
        env.setNativeValue(bundleName, "変換中バンドル");
      });
      await act(async () => {
        callProp(
          bundleName,
          "onKeyDown",
          makeSyntheticKeyEvent(bundleName, "Enter", { isComposing: true, keyCode: 229 }),
        );
      });
      expect(bundleName.value).toBe("変換中バンドル");
      await act(async () => {
        mustGet(env.container, "sns-bundle-save-btn").click();
        mustGet(env.container, "sns-bundle-save-btn").click();
      });
      // Saved once, feedback visible, and close button active when idle
      expect(mustGet(env.container, "sns-preset-feedback-close-btn").disabled).toBe(false);

      // Exporting lock disables ALL controls including sns-preset-feedback-close-btn (Blocker 3!)
      const exportDeferred = createDeferred<Blob | null>();
      HarnessElement.prototype.toBlob = (cb: (b: Blob | null) => void) => {
        void exportDeferred.promise.then(cb);
      };
      await act(async () => {
        mustGet(env.container, "sns-batch-export-btn").click();
      });
      expect(mustGet(env.container, "sns-preset-feedback-close-btn").disabled).toBe(true);
      expect(mustGet(env.container, "sns-batch-export-btn").disabled).toBe(true);
      expect(mustGet(env.container, "sns-batch-close-btn").disabled).toBe(true);
      await act(async () => {
        exportDeferred.resolve(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }));
        await new Promise((r) => setTimeout(r, 20));
      });
      HarnessElement.prototype.toBlob = origToBlob;

      // Open-order LIFO in SNS: bundles -> custom => 1st Esc closes custom, 2nd closes bundles
      await act(async () => {
        mustGet(env.container, "sns-add-custom-toggle").click();
      });
      expect(env.container.findByTestId("sns-bundles-drawer")).not.toBeNull();
      expect(env.container.findByTestId("sns-custom-size-form")).not.toBeNull();

      // Modal-level Escape repeat latch suppressed until capture keyup / blur / visibilitychange(hidden)
      const modal = mustGet(env.container, "sns-batch-export-modal");
      await act(async () => {
        callProp(
          modal,
          "onKeyDownCapture",
          makeSyntheticKeyEvent(modal, "Escape", { repeat: true }),
        );
        invokeTopModalEscapeHandler();
      });
      expect(env.container.findByTestId("sns-custom-size-form")).not.toBeNull();

      // Capture keyup (Escape) releases latch -> closes custom form first (LIFO)
      await act(async () => {
        env.dispatchWindowEvent("keyup", { key: "Escape" });
        invokeTopModalEscapeHandler();
      });
      expect(env.container.findByTestId("sns-custom-size-form")).toBeNull();
      expect(env.container.findByTestId("sns-bundles-drawer")).not.toBeNull();

      // visibilitychange(hidden) releases latch -> next Escape closes bundles drawer
      await act(async () => {
        callProp(
          modal,
          "onKeyDownCapture",
          makeSyntheticKeyEvent(modal, "Escape", { repeat: true }),
        );
        invokeTopModalEscapeHandler();
      });
      expect(env.container.findByTestId("sns-bundles-drawer")).not.toBeNull();
      await act(async () => {
        env.document.visibilityState = "hidden";
        env.document.dispatchEvent({ type: "visibilitychange", bubbles: false });
        env.document.visibilityState = "visible";
        invokeTopModalEscapeHandler();
      });
      expect(env.container.findByTestId("sns-bundles-drawer")).toBeNull();
      expect(onClose).not.toHaveBeenCalled();

      // Window blur releases latch -> next Escape closes modal
      await act(async () => {
        callProp(
          modal,
          "onKeyDownCapture",
          makeSyntheticKeyEvent(modal, "Escape", { repeat: true }),
        );
        invokeTopModalEscapeHandler();
      });
      expect(onClose).not.toHaveBeenCalled();
      await act(async () => {
        env.dispatchWindowEvent("blur");
        invokeTopModalEscapeHandler();
      });
      expect(onClose).toHaveBeenCalledTimes(1);

      // --- CanvasSizeModal: busy full control lock + open-order LIFO (share -> specs vs specs -> share) ---
      const applyDeferred = createDeferred<void>();
      await act(async () => {
        root?.render(
          createElement(CanvasSizeModal, {
            open: true,
            studio: makeStudio(projA),
            project: projA,
            onClose: () => {},
            onApply: () => applyDeferred.promise,
          }),
        );
      });
      await act(async () => {
        mustGet(env.container, "canvas-size-share-toggle").click();
        mustGet(env.container, "canvas-size-specs-toggle").click();
      });
      // Opened share -> specs: 1st Esc closes specs, 2nd closes share
      await act(async () => {
        invokeTopModalEscapeHandler();
      });
      expect(env.container.findByTestId("canvas-size-specs-drawer")).toBeNull();
      expect(env.container.findByTestId("canvas-size-share-drawer")).not.toBeNull();
      await act(async () => {
        invokeTopModalEscapeHandler();
      });
      expect(env.container.findByTestId("canvas-size-share-drawer")).toBeNull();

      // Re-open both in reverse order specs -> share, change width, start busy apply -> ALL controls disabled!
      await act(async () => {
        mustGet(env.container, "canvas-size-specs-toggle").click();
        mustGet(env.container, "canvas-size-share-toggle").click();
        env.setNativeValue(mustGet(env.container, "canvas-size-width-input"), "1600");
      });
      await act(async () => {
        mustGet(env.container, "canvas-size-apply-button").click();
      });
      expect(mustGet(env.container, "canvas-size-import-file-input").disabled).toBe(true);
      expect(mustGet(env.container, "canvas-size-conflict-policy").disabled).toBe(true);
      expect(mustGet(env.container, "canvas-size-specs-search").disabled).toBe(true);
      expect(mustGet(env.container, "canvas-size-import-input").disabled).toBe(true);
      await act(async () => {
        applyDeferred.resolve();
        await Promise.resolve();
      });

      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      HarnessElement.prototype.toBlob = origToBlob;
      if (root) await act(async () => root?.unmount());
      env.cleanup();
    }
  });
});
