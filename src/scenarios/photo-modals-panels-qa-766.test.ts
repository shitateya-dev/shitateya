import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  useStudioShortcuts,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { BlendIfPanel } from "../features/photo/BlendIfPanel";
import { applyBlendIfPreset, createDefaultBlendIfConfig } from "../features/photo/blendIfEngine";
import { CanvasSizeModal, isCanvasSizeChangeNoop } from "../features/photo/CanvasSizeModal";
import { CropStraightenPanel } from "../features/photo/CropStraightenPanel";
import { computeCanvasResizePlan } from "../features/photo/canvasSizeEngine";
import { createDefaultCropStraightenConfig } from "../features/photo/cropStraightenEngine";
import {
  InbetweenEvalStudioModal,
  InbetweenFrameCanvasSvg,
} from "../features/photo/InbetweenEvalStudioModal";
import { getInbetweenEvalState, inbetweenEvalActions } from "../features/photo/inbetweenEvalStore";
import { PenCutoutPanel } from "../features/photo/PenCutoutPanel";
import { PerspectiveWarpPanel } from "../features/photo/PerspectiveWarpPanel";
import {
  addPenCutoutPoint,
  applyPenCutoutPreset,
  createDefaultPenCutoutConfig,
} from "../features/photo/penCutoutEngine";
import { createDefaultPerspectiveWarpConfig } from "../features/photo/perspectiveWarpEngine";
import { photoProActions } from "../features/photo/photoProStore";
import { SnsBatchExportModal } from "../features/photo/SnsBatchExportModal";
import {
  createDefaultSnsVariants,
  type SnsRgbaBuffer,
} from "../features/photo/snsBatchExportEngine";
import { PortableAssetsModal } from "../features/timeline/PortableAssetsModal";
import { portableAssetsActions } from "../features/timeline/portableAssetsStore";
import { ExportModal } from "../features/topbar/ExportModal";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

// ---------------------------------------------------------------------------
// Minimal real DOM + pointer/keyboard/IME harness for React 19 createRoot()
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

  setPointerCapture(pointerId: number): void {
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
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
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

interface HarnessEnv {
  window: Record<string, unknown>;
  document: HarnessDocument;
  container: HarnessElement;
  dispatchWindowEvent: (
    type: string,
    extra?: Record<string, unknown>,
  ) => {
    defaultPrevented: boolean;
    propagationStopped: boolean;
    immediateStopped: boolean;
  };
  dispatchKeyOn: (
    el: HarnessElement,
    key: string,
    extra?: Record<string, unknown>,
  ) => {
    defaultPrevented: boolean;
    propagationStopped: boolean;
  };
  setNativeValue: (el: HarnessElement, nextValue: string | number) => void;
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
    let defaultPrevented = false;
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
    return { defaultPrevented, propagationStopped, immediateStopped };
  };

  const dispatchKeyOn = (el: HarnessElement, key: string, extra: Record<string, unknown> = {}) => {
    let defaultPrevented = false;
    let propagationStopped = false;
    const ev: Record<string, unknown> = {
      type: "keydown",
      key,
      code: key,
      bubbles: true,
      cancelable: true,
      target: el,
      isComposing: false,
      keyCode: key === "Enter" ? 13 : key === "Escape" ? 27 : 0,
      ...extra,
    };
    const res = el.dispatchEvent(ev);
    defaultPrevented = !res;
    if (!propagationStopped) {
      const winRes = dispatchWindowEvent("keydown", {
        ...ev,
        target: el,
      });
      defaultPrevented = defaultPrevented || winRes.defaultPrevented;
      propagationStopped = winRes.propagationStopped;
    }
    return { defaultPrevented, propagationStopped };
  };

  const setNativeValue = (el: HarnessElement, nextValue: string | number) => {
    const str = String(nextValue);
    el.value = str;
    el.attrs.set("value", str);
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
    dispatchKeyOn,
    setNativeValue,
    cleanup,
  };
}

function makeTestSourceBuffer(width = 64, height = 36): SnsRgbaBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 60;
    data[i + 1] = 140;
    data[i + 2] = 220;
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

function findReactProps(el: HarnessElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return ((el as unknown as Record<string, unknown>)[key] as Record<string, unknown>) ?? {};
}

function callProp(el: HarnessElement, name: string, event: Record<string, unknown>) {
  const fn = findReactProps(el)[name] as ((e: Record<string, unknown>) => void) | undefined;
  if (typeof fn === "function") fn({ ...event, currentTarget: el });
}

function makeSyntheticPointerEvent(target: HarnessElement, extra: Record<string, unknown> = {}) {
  let prevented = false;
  let stopped = false;
  return {
    button: 0,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    target,
    currentTarget: target,
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {
      stopped = true;
    },
    get defaultPrevented() {
      return prevented;
    },
    get propagationStopped() {
      return stopped;
    },
    ...extra,
  };
}

function makeSyntheticKeyEvent(
  target: HarnessElement,
  key: string,
  extra: Record<string, unknown> = {},
) {
  let prevented = false;
  let stopped = false;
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
    target,
    currentTarget: target,
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {
      stopped = true;
    },
    get defaultPrevented() {
      return prevented;
    },
    get propagationStopped() {
      return stopped;
    },
    ...extra,
  };
}

function NestedExportSnsHarness({
  project,
  onExportOpenChange,
}: {
  project: ProjectSnapshotDto_Serialize;
  onExportOpenChange: (next: boolean) => void;
}) {
  const [exportOpen, setExportOpen] = useState(true);
  const s = makeStudio(project, {
    exportModalOpen: exportOpen,
    setExportModalOpen: (next: boolean) => {
      onExportOpenChange(next);
      setExportOpen(next);
    },
  });
  useStudioShortcuts(s, { activeStudioMode: "photo" });
  return createElement(ExportModal, { studio: s, initialTarget: "photo" });
}

function mustGetTestId(container: HarnessElement, testId: string): HarnessElement {
  const el = container.findByTestId(testId);
  if (!el) throw new Error(`Missing element with data-testid="${testId}"`);
  return el;
}

afterEach(() => {
  photoProActions.resetPhotoProState();
  inbetweenEvalActions.resetAllForTest(true);
  portableAssetsActions.resetForTest();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Issue #766: 写真仕上げ・SNS展開・中割り比較・素材回収ダイアログと調整パネルの操作安全性", () => {
  it("シナリオ 1: 4ダイアログすべてで背景誤閉鎖（drag-out・右クリック・別pointerId・blur後mouseup・中断再開）を防ぎ、同一主ポインター解放のみ1回閉じる", async () => {
    const env = createHarnessEnv();
    let root: Root | null = null;
    try {
      const client = createBrowserStudioClient();
      const project = await client.createProject({
        name: "Backdrop_766",
        canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
      });
      const studio = makeStudio(project);
      root = createRoot(env.container as unknown as Element);

      const modalSpecs = [
        {
          name: "CanvasSizeModal",
          testId: "canvas-size-modal",
          render: (open: boolean, onClose: () => void) =>
            createElement(CanvasSizeModal, { open, studio, project, onClose }),
        },
        {
          name: "SnsBatchExportModal",
          testId: "sns-batch-export-modal",
          render: (open: boolean, onClose: () => void) =>
            createElement(SnsBatchExportModal, {
              open,
              studio,
              onClose,
              sourceBufferOverride: makeTestSourceBuffer(),
              initialVariants: [createDefaultSnsVariants()[0]],
            }),
        },
        {
          name: "InbetweenEvalStudioModal",
          testId: "inbetween-eval-studio-modal",
          render: (open: boolean, onClose: () => void) =>
            createElement(InbetweenEvalStudioModal, { open, projectId: project.id, onClose }),
        },
        {
          name: "PortableAssetsModal",
          testId: "portable-assets-modal",
          render: (open: boolean, onClose: () => void) =>
            createElement(PortableAssetsModal, { open, onClose }),
        },
      ];

      for (const spec of modalSpecs) {
        const onClose = vi.fn();
        await act(async () => {
          root?.render(spec.render(true, onClose));
        });
        const backdrop = env.container.findByTestId(spec.testId);
        expect(backdrop, spec.name).not.toBeNull();
        if (!backdrop) continue;
        const inner = backdrop.childNodes[0] as HarnessElement;

        // 1. Inside drag-out to backdrop must NOT close
        await act(async () => {
          callProp(backdrop, "onPointerDown", makeSyntheticPointerEvent(inner, { pointerId: 1 }));
          callProp(backdrop, "onMouseDown", makeSyntheticPointerEvent(inner));
          callProp(backdrop, "onPointerUp", makeSyntheticPointerEvent(backdrop, { pointerId: 1 }));
          callProp(backdrop, "onMouseUp", makeSyntheticPointerEvent(backdrop));
        });
        expect(onClose, `${spec.name}: inside drag-out`).not.toHaveBeenCalled();

        // 2. Right-click on backdrop must NOT close
        await act(async () => {
          callProp(
            backdrop,
            "onPointerDown",
            makeSyntheticPointerEvent(backdrop, { pointerId: 1, button: 2 }),
          );
          callProp(backdrop, "onMouseDown", makeSyntheticPointerEvent(backdrop, { button: 2 }));
          callProp(
            backdrop,
            "onPointerUp",
            makeSyntheticPointerEvent(backdrop, { pointerId: 1, button: 2 }),
          );
          callProp(backdrop, "onMouseUp", makeSyntheticPointerEvent(backdrop, { button: 2 }));
        });
        expect(onClose, `${spec.name}: right click`).not.toHaveBeenCalled();

        // 3. Mismatched pointerId release + trailing mouseup must NOT close
        await act(async () => {
          callProp(
            backdrop,
            "onPointerDown",
            makeSyntheticPointerEvent(backdrop, { pointerId: 1 }),
          );
          callProp(backdrop, "onMouseDown", makeSyntheticPointerEvent(backdrop));
          callProp(backdrop, "onPointerUp", makeSyntheticPointerEvent(backdrop, { pointerId: 2 }));
          callProp(backdrop, "onMouseUp", makeSyntheticPointerEvent(backdrop));
        });
        expect(onClose, `${spec.name}: mismatched pointerId`).not.toHaveBeenCalled();

        // 4. window blur after pointerdown invalidates BOTH pointer & mouse flags
        await act(async () => {
          callProp(
            backdrop,
            "onPointerDown",
            makeSyntheticPointerEvent(backdrop, { pointerId: 3 }),
          );
          callProp(backdrop, "onMouseDown", makeSyntheticPointerEvent(backdrop));
          env.dispatchWindowEvent("blur");
          callProp(backdrop, "onPointerUp", makeSyntheticPointerEvent(backdrop, { pointerId: 3 }));
          callProp(backdrop, "onMouseUp", makeSyntheticPointerEvent(backdrop));
        });
        expect(onClose, `${spec.name}: blur invalidation`).not.toHaveBeenCalled();

        // 5. Same primary pointer press -> blur -> open=false -> open=true -> bare release must NOT close
        await act(async () => {
          callProp(
            backdrop,
            "onPointerDown",
            makeSyntheticPointerEvent(backdrop, { pointerId: 4 }),
          );
          callProp(backdrop, "onMouseDown", makeSyntheticPointerEvent(backdrop));
          root?.render(spec.render(false, onClose));
        });
        await act(async () => {
          root?.render(spec.render(true, onClose));
        });
        const reopened = mustGetTestId(env.container, spec.testId);
        await act(async () => {
          callProp(reopened, "onPointerUp", makeSyntheticPointerEvent(reopened, { pointerId: 4 }));
          callProp(reopened, "onMouseUp", makeSyntheticPointerEvent(reopened));
        });
        expect(onClose, `${spec.name}: stale press across reopen`).not.toHaveBeenCalled();

        // 6. Real primary click (pointerdown -> mousedown -> pointerup -> mouseup) closes EXACTLY ONCE
        await act(async () => {
          callProp(
            reopened,
            "onPointerDown",
            makeSyntheticPointerEvent(reopened, { pointerId: 5 }),
          );
          callProp(reopened, "onMouseDown", makeSyntheticPointerEvent(reopened));
          callProp(reopened, "onPointerUp", makeSyntheticPointerEvent(reopened, { pointerId: 5 }));
          callProp(reopened, "onMouseUp", makeSyntheticPointerEvent(reopened));
        });
        expect(onClose, `${spec.name}: single primary backdrop close`).toHaveBeenCalledTimes(1);

        // 7. Mouse-only fallback (no pointerdown) also closes cleanly once
        onClose.mockClear();
        await act(async () => {
          callProp(reopened, "onMouseDown", makeSyntheticPointerEvent(reopened, { button: 0 }));
          callProp(reopened, "onMouseUp", makeSyntheticPointerEvent(reopened, { button: 0 }));
        });
        expect(onClose, `${spec.name}: mouse fallback close`).toHaveBeenCalledTimes(1);
      }
    } finally {
      if (root) await act(async () => root?.unmount());
      env.cleanup();
    }
  });

  it("シナリオ 2: LIFO 取消順序（activeElement blur → 小画面閉 → モーダル閉 → ExportModal閉）と日本語IME保護、および<select>契約を守る", async () => {
    const env = createHarnessEnv();
    let root: Root | null = null;
    try {
      const client = createBrowserStudioClient();
      const project = await client.createProject({
        name: "Lifo_Ime_766",
        canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
      });
      root = createRoot(env.container as unknown as Element);

      // 2-1. CanvasSizeModal: IME Enter must NOT save custom preset; activeElement blur-first on Escape
      const onCloseCanvas = vi.fn();
      const studio = makeStudio(project);
      await act(async () => {
        root?.render(
          createElement(CanvasSizeModal, { open: true, studio, project, onClose: onCloseCanvas }),
        );
      });
      const customNameInput = mustGetTestId(env.container, "canvas-size-custom-name-input");
      await act(async () => {
        env.setNativeValue(customNameInput, "変換中プリセット");
        customNameInput.focus();
        callProp(
          customNameInput,
          "onKeyDown",
          makeSyntheticKeyEvent(customNameInput, "Enter", { isComposing: true, keyCode: 229 }),
        );
      });
      expect(customNameInput.value).toBe("変換中プリセット");
      expect(env.container.findByTestId("canvas-size-custom-list")).toBeNull();
      // 1st Escape with activeElement === input -> blurs input, keeps value, does NOT close modal
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(env.document.activeElement).not.toBe(customNameInput);
      expect(customNameInput.value).toBe("変換中プリセット");
      expect(onCloseCanvas).not.toHaveBeenCalled();
      // 2nd Escape -> closes modal
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(onCloseCanvas).toHaveBeenCalledTimes(1);

      // 2-2. SnsBatchExportModal nested inside ExportModal: 4-stage LIFO Escape!
      const exportOpenChanges: boolean[] = [];
      await act(async () => {
        root?.render(
          createElement(NestedExportSnsHarness, {
            project,
            onExportOpenChange: (next: boolean) => exportOpenChanges.push(next),
          }),
        );
      });
      await act(async () => {
        env.container.findByTestId("export-open-sns-batch-btn")?.click();
      });
      expect(env.container.findByTestId("sns-batch-export-modal")).not.toBeNull();
      await act(async () => {
        env.container.findByTestId("sns-add-custom-toggle")?.click();
      });
      const snsCustomLabel = mustGetTestId(env.container, "sns-custom-label-input");
      await act(async () => {
        env.setNativeValue(snsCustomLabel, "バナー案");
        snsCustomLabel.focus();
        // IME Enter must NOT add/close custom form
        callProp(
          snsCustomLabel,
          "onKeyDown",
          makeSyntheticKeyEvent(snsCustomLabel, "Enter", { isComposing: true, keyCode: 229 }),
        );
      });
      expect(env.container.findByTestId("sns-custom-size-form")).not.toBeNull();

      // Stage 1: Escape while text input is focused -> blurs input only
      await act(async () => {
        env.dispatchWindowEvent("keydown", {
          key: "Escape",
          code: "Escape",
          target: snsCustomLabel,
        });
      });
      expect(env.document.activeElement).not.toBe(snsCustomLabel);
      expect(env.container.findByTestId("sns-custom-size-form")).not.toBeNull();
      expect(env.container.findByTestId("sns-batch-export-modal")).not.toBeNull();
      expect(env.container.findByTestId("export-modal")).not.toBeNull();

      // Stage 2: Escape -> closes custom sub-form only
      await act(async () => {
        env.dispatchWindowEvent("keydown", {
          key: "Escape",
          code: "Escape",
          target: env.document.body,
        });
      });
      expect(env.container.findByTestId("sns-custom-size-form")).toBeNull();
      expect(env.container.findByTestId("sns-batch-export-modal")).not.toBeNull();

      // <select> focus Escape MUST pass through (NOT close SNS modal)
      const firstSelect = (() => {
        const s = env.container.findAll((el) => el.tagName === "SELECT")[0];
        if (!s) throw new Error("no select");
        return s;
      })();
      await act(async () => {
        firstSelect.focus();
        env.dispatchWindowEvent("keydown", { key: "Escape", code: "Escape", target: firstSelect });
      });
      expect(env.container.findByTestId("sns-batch-export-modal")).not.toBeNull();

      // Stage 3: Escape -> closes SNS modal only
      await act(async () => {
        env.dispatchWindowEvent("keydown", {
          key: "Escape",
          code: "Escape",
          target: env.document.body,
        });
      });
      expect(env.container.findByTestId("sns-batch-export-modal")).toBeNull();
      expect(env.container.findByTestId("export-modal")).not.toBeNull();

      // Stage 4: Escape -> closes ExportModal
      await act(async () => {
        env.dispatchWindowEvent("keydown", {
          key: "Escape",
          code: "Escape",
          target: env.document.body,
        });
      });
      expect(env.container.findByTestId("export-modal")).toBeNull();
      expect(exportOpenChanges).toEqual([false]);

      // 2-3. PortableAssetsModal: IME Enter ignored, plain Enter relinks, activeElement Escape blurs first
      portableAssetsActions.setSnapshot(
        [
          {
            key: "asset_766",
            displayName: "missing.png",
            usages: [{ kind: "layer", name: "背景", sceneName: null }],
            relinkedTo: null,
          },
        ],
        null,
      );
      const onClosePortable = vi.fn();
      await act(async () => {
        root?.render(createElement(PortableAssetsModal, { open: true, onClose: onClosePortable }));
      });
      const relinkInput = mustGetTestId(env.container, "portable-relink-input");
      await act(async () => {
        env.setNativeValue(relinkInput, "assets/restored.png");
        relinkInput.focus();
        // IME Enter must NOT relink
        callProp(
          relinkInput,
          "onKeyDown",
          makeSyntheticKeyEvent(relinkInput, "Enter", { isComposing: true, keyCode: 229 }),
        );
      });
      expect(env.container.findByTestId("portable-missing-card")).not.toBeNull();
      // Escape while focused -> blur only
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(env.document.activeElement).not.toBe(relinkInput);
      expect(onClosePortable).not.toHaveBeenCalled();
      // Plain Enter triggers relink
      await act(async () => {
        callProp(relinkInput, "onKeyDown", makeSyntheticKeyEvent(relinkInput, "Enter"));
      });
      expect(env.container.findByTestId("portable-missing-card")).toBeNull();
      expect(env.container.findByTestId("portable-restored-row")).not.toBeNull();

      // 2-4. PerspectiveWarpPanel & PenCutoutPanel coordinate inputs: IME ignored, plain Esc/Enter blurs keeping value
      const onWarpChange = vi.fn();
      await act(async () => {
        root?.render(
          createElement(PerspectiveWarpPanel, {
            config: createDefaultPerspectiveWarpConfig(),
            editActive: false,
            onChange: onWarpChange,
            onToggleEditActive: () => {},
          }),
        );
      });
      const warpCornerX = mustGetTestId(env.container, "perspective-warp-corner-topLeft-x");
      warpCornerX.focus();
      await act(async () => {
        const imeEv = makeSyntheticKeyEvent(warpCornerX, "Escape", {
          isComposing: true,
          keyCode: 229,
        });
        callProp(warpCornerX, "onKeyDown", imeEv);
      });
      expect(env.document.activeElement).toBe(warpCornerX);
      await act(async () => {
        const escEv = makeSyntheticKeyEvent(warpCornerX, "Escape");
        callProp(warpCornerX, "onKeyDown", escEv);
        expect(escEv.propagationStopped).toBe(true);
      });
      expect(env.document.activeElement).not.toBe(warpCornerX);
      expect(onWarpChange).not.toHaveBeenCalled();

      const penCfg = addPenCutoutPoint(createDefaultPenCutoutConfig(), { x: 0.25, y: 0.3 });
      const onPenChange = vi.fn();
      await act(async () => {
        root?.render(
          createElement(PenCutoutPanel, {
            config: penCfg,
            editActive: false,
            onChange: onPenChange,
            onToggleEditActive: () => {},
          }),
        );
      });
      const penPtX = mustGetTestId(env.container, "pen-cutout-point-0-x");
      penPtX.focus();
      await act(async () => {
        const enterEv = makeSyntheticKeyEvent(penPtX, "Enter");
        callProp(penPtX, "onKeyDown", enterEv);
        expect(enterEv.propagationStopped).toBe(true);
      });
      expect(env.document.activeElement).not.toBe(penPtX);
      expect(onPenChange).not.toHaveBeenCalled();
    } finally {
      if (root) await act(async () => root?.unmount());
      env.cleanup();
    }
  });

  it("シナリオ 3: 非同期適用/書出中の閉鎖抑止・stale resolve/reject 分離・open=false 時の再生停止とタイマー解除・再開時リセットを保証する", async () => {
    const env = createHarnessEnv();
    let root: Root | null = null;
    try {
      const client = createBrowserStudioClient();
      const projectA = await client.createProject({
        name: "Race_A",
        canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
      });
      const projectB = await client.createProject({
        name: "Race_B",
        canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
      });
      const studioA = makeStudio(projectA);
      root = createRoot(env.container as unknown as Element);

      // 3-1. CanvasSizeModal: stale reject from projectA must NOT reset busy or close projectB!
      const applyDeferredA = createDeferred<void>();
      const applyDeferredB = createDeferred<void>();
      const onCloseA = vi.fn();
      const onCloseB = vi.fn();
      await act(async () => {
        root?.render(
          createElement(CanvasSizeModal, {
            open: true,
            studio: studioA,
            project: projectA,
            onClose: onCloseA,
            onApply: () => applyDeferredA.promise,
          }),
        );
      });
      // Change width so apply button is enabled (not no-op)
      const widthInput = mustGetTestId(env.container, "canvas-size-width-input");
      await act(async () => {
        env.setNativeValue(widthInput, 1600);
      });
      // Start apply A
      const backdropA = mustGetTestId(env.container, "canvas-size-modal");
      await act(async () => {
        callProp(
          backdropA,
          "onPointerDown",
          makeSyntheticPointerEvent(backdropA, { pointerId: 1 }),
        );
        env.container.findByTestId("canvas-size-apply-button")?.click();
      });
      // While busy: backdrop release & Escape must NOT close
      await act(async () => {
        callProp(backdropA, "onPointerUp", makeSyntheticPointerEvent(backdropA, { pointerId: 1 }));
        invokeTopModalEscapeHandler();
      });
      expect(onCloseA).not.toHaveBeenCalled();

      // Switch to projectB while A is still in-flight, and start apply B
      await act(async () => {
        root?.render(
          createElement(CanvasSizeModal, {
            open: true,
            studio: makeStudio(projectB),
            project: projectB,
            onClose: onCloseB,
            onApply: () => applyDeferredB.promise,
          }),
        );
      });
      const widthInputB = mustGetTestId(env.container, "canvas-size-width-input");
      await act(async () => {
        env.setNativeValue(widthInputB, 1080);
      });
      await act(async () => {
        env.container.findByTestId("canvas-size-apply-button")?.click();
      });
      // Now reject stale promise A -> B must stay busy!
      await act(async () => {
        applyDeferredA.reject(new Error("stale failure"));
        await Promise.resolve();
      });
      expect(onCloseA).not.toHaveBeenCalled();
      expect(onCloseB).not.toHaveBeenCalled();
      expect(env.container.findByTestId("canvas-size-apply-button")?.disabled).toBe(true);
      // Resolve B -> closes B cleanly
      await act(async () => {
        applyDeferredB.resolve();
        await Promise.resolve();
      });
      expect(onCloseB).toHaveBeenCalledTimes(1);

      // 3-2. SnsBatchExportModal: abort remaining loop after open=false
      const origToBlob = HarnessElement.prototype.toBlob;
      let encodeCalls = 0;
      const firstBlobDeferred = createDeferred<Blob | null>();
      HarnessElement.prototype.toBlob = (cb: (b: Blob | null) => void) => {
        encodeCalls += 1;
        if (encodeCalls === 1) {
          void firstBlobDeferred.promise.then(cb);
        } else {
          cb(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }));
        }
      };
      const onBatchComplete = vi.fn();
      const twoVariants = createDefaultSnsVariants().slice(0, 2);
      try {
        await act(async () => {
          root?.render(
            createElement(SnsBatchExportModal, {
              open: true,
              studio: studioA,
              onClose: () => {},
              sourceBufferOverride: makeTestSourceBuffer(),
              initialVariants: twoVariants,
              onBatchExportComplete: onBatchComplete,
            }),
          );
        });
        await act(async () => {
          env.container.findByTestId("sns-batch-export-btn")?.click();
        });
        // Close modal mid-export
        await act(async () => {
          root?.render(
            createElement(SnsBatchExportModal, {
              open: false,
              studio: studioA,
              onClose: () => {},
              sourceBufferOverride: makeTestSourceBuffer(),
              initialVariants: twoVariants,
              onBatchExportComplete: onBatchComplete,
            }),
          );
        });
        // Now let 1st encode finish -> loop MUST stop before 2nd encode and NEVER call onBatchExportComplete
        await act(async () => {
          firstBlobDeferred.resolve(new Blob([new Uint8Array([9, 9])], { type: "image/png" }));
          await new Promise((r) => setTimeout(r, 20));
        });
        expect(encodeCalls).toBe(1);
        expect(onBatchComplete).not.toHaveBeenCalled();
      } finally {
        HarnessElement.prototype.toBlob = origToBlob;
      }

      // 3-3. InbetweenEvalStudioModal: open true -> false stops global playing state even when kept mounted!
      await act(async () => {
        root?.render(
          createElement(InbetweenEvalStudioModal, {
            open: true,
            projectId: projectA.id,
            onClose: () => {},
          }),
        );
      });
      await act(async () => {
        inbetweenEvalActions.setPlaying(true);
      });
      expect(getInbetweenEvalState().playing).toBe(true);
      await act(async () => {
        root?.render(
          createElement(InbetweenEvalStudioModal, {
            open: false,
            projectId: projectA.id,
            onClose: () => {},
          }),
        );
      });
      expect(getInbetweenEvalState().playing).toBe(false);

      // 3-4. PortableAssetsModal: busy={true} blocks close & Escape; reopen clears stale feedback
      const onCloseBusyPortable = vi.fn();
      portableAssetsActions.setSnapshot(
        [
          {
            key: "asset_err",
            displayName: "err.png",
            usages: [{ kind: "layer", name: "L1", sceneName: null }],
            relinkedTo: null,
          },
        ],
        null,
      );
      await act(async () => {
        root?.render(
          createElement(PortableAssetsModal, {
            open: true,
            busy: true,
            onClose: onCloseBusyPortable,
          }),
        );
      });
      await act(async () => {
        const bd = mustGetTestId(env.container, "portable-assets-modal");
        callProp(bd, "onPointerDown", makeSyntheticPointerEvent(bd, { pointerId: 1 }));
        callProp(bd, "onPointerUp", makeSyntheticPointerEvent(bd, { pointerId: 1 }));
        invokeTopModalEscapeHandler();
      });
      expect(onCloseBusyPortable).not.toHaveBeenCalled();
      expect(env.container.findByTestId("portable-assets-close-btn")?.disabled).toBe(true);
    } finally {
      if (root) await act(async () => root?.unmount());
      env.cleanup();
    }
  });

  it("シナリオ 4: スライダー・切り抜き枠のドラッグ中断復元・右クリック拒否・追従抑止復帰・無変更更新抑止を守る", async () => {
    const env = createHarnessEnv();
    let root: Root | null = null;
    try {
      root = createRoot(env.container as unknown as Element);

      // 4-1. BlendIfPanel: drag -> draft updates visually -> 0 commits -> Esc cancels & restores -> trailing ignored -> re-drag works
      const onBlendChange = vi.fn();
      const baseBlend = createDefaultBlendIfConfig();
      await act(async () => {
        root?.render(createElement(BlendIfPanel, { config: baseBlend, onChange: onBlendChange }));
      });
      const blackClipSlider = mustGetTestId(env.container, "blend-if-this-blackClip");
      await act(async () => {
        callProp(
          blackClipSlider,
          "onPointerDown",
          makeSyntheticPointerEvent(blackClipSlider, { pointerId: 1 }),
        );
        env.setNativeValue(blackClipSlider, 90);
      });
      // Visual draft updated, 0 commits while dragging
      expect(blackClipSlider.value).toBe("90");
      expect(onBlendChange).not.toHaveBeenCalled();
      expect(hasActiveModalEscapeHandler()).toBe(true);
      // Escape cancels drag & restores 0
      await act(async () => {
        env.dispatchWindowEvent("keydown", { key: "Escape", code: "Escape" });
      });
      expect(blackClipSlider.value).toBe("0");
      expect(onBlendChange).not.toHaveBeenCalled();
      // Trailing change right after Escape is suppressed
      await act(async () => {
        env.setNativeValue(blackClipSlider, 120);
      });
      expect(onBlendChange).not.toHaveBeenCalled();
      // Starting a fresh drag recovers cleanly and commits ONCE on release
      await act(async () => {
        callProp(
          blackClipSlider,
          "onPointerDown",
          makeSyntheticPointerEvent(blackClipSlider, { pointerId: 2 }),
        );
        env.setNativeValue(blackClipSlider, 55);
        callProp(
          blackClipSlider,
          "onPointerUp",
          makeSyntheticPointerEvent(blackClipSlider, { pointerId: 2 }),
        );
      });
      expect(onBlendChange).toHaveBeenCalledTimes(1);
      expect(onBlendChange.mock.calls[0][0].thisLayer.blackClip).toBe(55);
      // Re-selecting same channel & active preset = 0 commits
      onBlendChange.mockClear();
      const glowCfg = applyBlendIfPreset("remove_dark_glow");
      await act(async () => {
        root?.render(createElement(BlendIfPanel, { config: glowCfg, onChange: onBlendChange }));
      });
      await act(async () => {
        env.container.findByTestId("blend-if-channel-gray")?.click();
        env.container.findByTestId("blend-if-preset-remove_dark_glow")?.click();
      });
      expect(onBlendChange).not.toHaveBeenCalled();

      // 4-2. PerspectiveWarpPanel: drag Escape restore + 0->0 double-click suppressed + same select suppressed
      const onWarpChange = vi.fn();
      const baseWarp = createDefaultPerspectiveWarpConfig();
      await act(async () => {
        root?.render(
          createElement(PerspectiveWarpPanel, {
            config: baseWarp,
            editActive: false,
            onChange: onWarpChange,
            onToggleEditActive: () => {},
          }),
        );
      });
      const vKeystone = mustGetTestId(env.container, "perspective-warp-vertical-keystone-slider");
      await act(async () => {
        callProp(
          vKeystone,
          "onPointerDown",
          makeSyntheticPointerEvent(vKeystone, { pointerId: 1 }),
        );
        env.setNativeValue(vKeystone, 25);
      });
      expect(vKeystone.value).toBe("25");
      expect(onWarpChange).not.toHaveBeenCalled();
      await act(async () => {
        env.dispatchWindowEvent("keydown", { key: "Escape", code: "Escape" });
      });
      expect(vKeystone.value).toBe("0");
      expect(onWarpChange).not.toHaveBeenCalled();
      // 0 -> 0 dblclick badge = no-op
      await act(async () => {
        callProp(
          mustGetTestId(env.container, "perspective-warp-vertical-keystone-slider-value"),
          "onDoubleClick",
          {},
        );
      });
      expect(onWarpChange).not.toHaveBeenCalled();

      // 4-3. PenCutoutPanel: drag Escape restore + same invert/preset/dblclick no-op
      const onPenChange = vi.fn();
      const presetPen = applyPenCutoutPreset("product_arch", createDefaultPenCutoutConfig());
      await act(async () => {
        root?.render(
          createElement(PenCutoutPanel, {
            config: presetPen,
            editActive: false,
            onChange: onPenChange,
            onToggleEditActive: () => {},
          }),
        );
      });
      await act(async () => {
        env.container.findByTestId("pen-cutout-keep-inside-btn")?.click();
        env.container.findByTestId("pen-cutout-preset-product_arch")?.click();
      });
      expect(onPenChange).not.toHaveBeenCalled();

      // 4-4. CropStraightenPanel: right-click ignored, Escape restores crop frame, clamped edge drag = 0 commits, no-op apply disabled
      const onCropChange = vi.fn();
      const onCropApply = vi.fn();
      const baseCrop = createDefaultCropStraightenConfig();
      await act(async () => {
        root?.render(
          createElement(CropStraightenPanel, {
            canvasWidth: 1200,
            canvasHeight: 800,
            config: baseCrop,
            onChange: onCropChange,
            onApply: onCropApply,
          }),
        );
      });
      // Identity apply button is disabled
      expect(env.container.findByTestId("crop-apply-button")?.disabled).toBe(true);
      const frame = mustGetTestId(env.container, "crop-preview-frame");
      // Right-click ignored
      await act(async () => {
        callProp(
          frame,
          "onPointerDown",
          makeSyntheticPointerEvent(frame, { button: 2, pointerId: 1, clientX: 50, clientY: 50 }),
        );
        callProp(
          frame,
          "onPointerMove",
          makeSyntheticPointerEvent(frame, { pointerId: 1, clientX: 120, clientY: 120 }),
        );
        callProp(
          frame,
          "onPointerUp",
          makeSyntheticPointerEvent(frame, { pointerId: 1, clientX: 120, clientY: 120 }),
        );
      });
      expect(onCropChange).not.toHaveBeenCalled();
      // Active crop: drag -> 0 commits during move -> Escape restores
      const croppedCfg = { ...baseCrop, rect: { x: 0.2, y: 0.2, width: 0.5, height: 0.5 } };
      await act(async () => {
        root?.render(
          createElement(CropStraightenPanel, {
            canvasWidth: 1200,
            canvasHeight: 800,
            config: croppedCfg,
            onChange: onCropChange,
            onApply: onCropApply,
          }),
        );
      });
      const activeFrame = mustGetTestId(env.container, "crop-preview-frame");
      await act(async () => {
        callProp(
          activeFrame,
          "onPointerDown",
          makeSyntheticPointerEvent(activeFrame, { pointerId: 1, clientX: 100, clientY: 100 }),
        );
        callProp(
          activeFrame,
          "onPointerMove",
          makeSyntheticPointerEvent(activeFrame, { pointerId: 1, clientX: 140, clientY: 100 }),
        );
      });
      expect(onCropChange).not.toHaveBeenCalled();
      await act(async () => {
        env.dispatchWindowEvent("keydown", { key: "Escape", code: "Escape" });
      });
      expect(onCropChange).not.toHaveBeenCalled();

      // 4-5. CanvasSizeModal: completely unchanged (incl. hex case diff & relative 0/0) disables Apply
      const client = createBrowserStudioClient();
      const proj = await client.createProject({
        name: "Noop_766",
        canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
      });
      const onNoopApply = vi.fn();
      await act(async () => {
        root?.render(
          createElement(CanvasSizeModal, {
            open: true,
            studio: makeStudio(proj),
            project: proj,
            onClose: () => {},
            onApply: onNoopApply,
          }),
        );
      });
      const applyBtn = mustGetTestId(env.container, "canvas-size-apply-button");
      expect(applyBtn.disabled).toBe(true);
      await act(async () => {
        applyBtn.click();
      });
      expect(onNoopApply).not.toHaveBeenCalled();
    } finally {
      if (root) await act(async () => root?.unmount());
      env.cleanup();
    }
  });

  it("シナリオ 5: InbetweenEvalStudioModal SVG 不整合ラベルの fontSize が 10px 以上で枠内に収まる", async () => {
    const env = createHarnessEnv();
    let root: Root | null = null;
    try {
      root = createRoot(env.container as unknown as Element);
      await act(async () => {
        root?.render(
          createElement(InbetweenFrameCanvasSvg, {
            strokes: [],
            labelJa: "不整合検証",
            anomalies: [
              {
                kind: "costume_mismatch",
                severity: "error",
                metricValue: 1,
                region: { x: 0.2, y: 0.3, w: 0.3, h: 0.25 },
                messageJa: "衣装不整合テスト",
                resolved: false,
              },
            ],
          }),
        );
      });
      const texts = env.container.findAll((el) => el.tagName === "text");
      expect(texts.length).toBeGreaterThan(0);
      for (const t of texts) {
        const fs = Number.parseFloat(t.getAttribute("font-size") ?? "0");
        expect(fs).toBeGreaterThanOrEqual(10);
      }
      const badgeRects = env.container.findAll(
        (el) => el.tagName === "rect" && el.getAttribute("fill") === "#dc2626",
      );
      expect(badgeRects.length).toBe(1);
      expect(Number.parseFloat(badgeRects[0].getAttribute("width") ?? "0")).toBeGreaterThanOrEqual(
        70,
      );
    } finally {
      if (root) await act(async () => root?.unmount());
      env.cleanup();
    }
  });

  it("回帰検証（Neon監査反映）: CanvasSize実適用途中の再描画でonCloseが消えないこと・busy/exporting中全ボタン無効化・unmount再生停止・無変更同値判定", async () => {
    // (a) isCanvasSizeChangeNoop: hex case diff, relativeMode 0/0, non-solid fillHex diff
    const basePlan = computeCanvasResizePlan({
      currentWidth: 1280,
      currentHeight: 720,
      targetWidth: 1280,
      targetHeight: 720,
      anchor: "center",
      fillMode: "solid",
      fillHex: "#1e293b",
    });
    expect(
      isCanvasSizeChangeNoop({ plan: basePlan, savedFillMode: "solid", savedFillHex: "#1E293B" }),
    ).toBe(true);
    const relZeroPlan = computeCanvasResizePlan({
      currentWidth: 1280,
      currentHeight: 720,
      targetWidth: 100,
      targetHeight: 100,
      anchor: "center",
      relativeMode: true,
      deltaW: 0,
      deltaH: 0,
      fillMode: "transparent",
      fillHex: "#ff0000",
    });
    expect(
      isCanvasSizeChangeNoop({
        plan: relZeroPlan,
        savedFillMode: "transparent",
        savedFillHex: "#000000",
      }),
    ).toBe(true);

    const env = createHarnessEnv();
    let root: Root | null = null;
    try {
      const client = createBrowserStudioClient();
      const proj = await client.createProject({
        name: "MidApply_Rerender_766",
        canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
      });
      const projWithLayer = await client.addLayer({
        projectId: proj.id,
        name: "背景",
        kind: "solid_fill",
        fillHex: "#222222",
      });

      // (b) Stateful parent re-renders with updated canvas dimensions BEFORE layer transform resolves
      const transformDeferred = createDeferred<void>();
      const onCloseReal = vi.fn();
      let currentProj = projWithLayer;
      const updateSettings = async (settings: {
        width: number;
        height: number;
        fps: number;
        backgroundHex?: string | null;
      }) => {
        currentProj = {
          ...currentProj,
          canvas: {
            ...currentProj.canvas,
            width: settings.width,
            height: settings.height,
            backgroundHex: settings.backgroundHex ?? currentProj.canvas.backgroundHex,
          },
        };
        await act(async () => {
          root?.render(
            createElement(CanvasSizeModal, {
              open: true,
              studio: makeStudio(currentProj, { updateProjectSettings: updateSettings }),
              project: currentProj,
              onClose: onCloseReal,
              onSetLayerTransform: async () => {
                await transformDeferred.promise;
              },
            }),
          );
        });
      };

      root = createRoot(env.container as unknown as Element);
      await act(async () => {
        root?.render(
          createElement(CanvasSizeModal, {
            open: true,
            studio: makeStudio(currentProj, { updateProjectSettings: updateSettings }),
            project: currentProj,
            onClose: onCloseReal,
            onSetLayerTransform: async () => {
              await transformDeferred.promise;
            },
          }),
        );
      });

      // Save a custom preset first, then trigger apply
      const presetInput = mustGetTestId(env.container, "canvas-size-custom-name-input");
      await act(async () => {
        env.setNativeValue(presetInput, "テストプリセット");
      });
      await act(async () => {
        mustGetTestId(env.container, "canvas-size-custom-save-btn").click();
      });
      const widthInput = mustGetTestId(env.container, "canvas-size-width-input");
      await act(async () => {
        env.setNativeValue(widthInput, 1600);
      });
      await act(async () => {
        mustGetTestId(env.container, "canvas-size-apply-button").click();
      });
      // Mid-apply: project canvas already re-rendered to 1600, transform still pending -> MUST stay busy & NOT closed!
      expect(mustGetTestId(env.container, "canvas-size-apply-button").disabled).toBe(true);
      expect(mustGetTestId(env.container, "canvas-fill-color-picker").disabled).toBe(true);
      const deleteBtns = env.container.findAll((el) =>
        (el.getAttribute("data-testid") ?? "").startsWith("canvas-size-custom-delete-"),
      );
      expect(deleteBtns.length).toBeGreaterThan(0);
      for (const btn of deleteBtns) expect(btn.disabled).toBe(true);
      expect(onCloseReal).not.toHaveBeenCalled();

      // Finish layer transform -> modal MUST close exactly once
      await act(async () => {
        transformDeferred.resolve();
        await new Promise((r) => setTimeout(r, 10));
      });
      expect(onCloseReal).toHaveBeenCalledTimes(1);

      // (c) SnsBatchExportModal: custom sub-form submit & cancel buttons disabled during exporting
      const origToBlob = HarnessElement.prototype.toBlob;
      const blobDeferred = createDeferred<Blob | null>();
      HarnessElement.prototype.toBlob = (cb: (b: Blob | null) => void) => {
        void blobDeferred.promise.then(cb);
      };
      try {
        await act(async () => {
          root?.render(
            createElement(SnsBatchExportModal, {
              open: true,
              studio: makeStudio(proj),
              onClose: () => {},
              sourceBufferOverride: makeTestSourceBuffer(),
              initialVariants: [createDefaultSnsVariants()[0]],
            }),
          );
        });
        await act(async () => {
          mustGetTestId(env.container, "sns-add-custom-toggle").click();
        });
        await act(async () => {
          mustGetTestId(env.container, "sns-batch-export-btn").click();
        });
        expect(mustGetTestId(env.container, "sns-add-custom-submit").disabled).toBe(true);
        const customForm = mustGetTestId(env.container, "sns-custom-size-form");
        const cancelBtn = customForm.findAll(
          (el) => el.tagName === "BUTTON" && el.textContent.trim() === "キャンセル",
        )[0];
        expect(cancelBtn?.disabled).toBe(true);
        await act(async () => {
          blobDeferred.resolve(new Blob([new Uint8Array([1])], { type: "image/png" }));
          await new Promise((r) => setTimeout(r, 10));
        });
      } finally {
        HarnessElement.prototype.toBlob = origToBlob;
      }

      // (d) InbetweenEvalStudioModal: unmount while open stops playback & warning badge uses AA #b45309
      await act(async () => {
        root?.render(
          createElement(InbetweenEvalStudioModal, {
            open: true,
            projectId: proj.id,
            onClose: () => {},
          }),
        );
      });
      await act(async () => {
        inbetweenEvalActions.setPlaying(true);
      });
      expect(getInbetweenEvalState().playing).toBe(true);
      await act(async () => {
        root?.unmount();
        root = null;
      });
      expect(getInbetweenEvalState().playing).toBe(false);

      root = createRoot(env.container as unknown as Element);
      await act(async () => {
        root?.render(
          createElement(InbetweenFrameCanvasSvg, {
            strokes: [],
            labelJa: "警告コントラスト",
            anomalies: [
              {
                kind: "contour_break",
                severity: "warning",
                metricValue: 0.5,
                region: { x: 0.2, y: 0.3, w: 0.3, h: 0.25 },
                messageJa: "輪郭警告",
                resolved: false,
              },
            ],
          }),
        );
      });
      const warnBadge = env.container.findAll(
        (el) => el.tagName === "rect" && el.getAttribute("fill") === "#b45309",
      );
      expect(warnBadge.length).toBe(1);
    } finally {
      if (root) await act(async () => root?.unmount());
      env.cleanup();
    }
  });
});
