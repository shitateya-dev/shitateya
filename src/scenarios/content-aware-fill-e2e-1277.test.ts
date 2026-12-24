import fs from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { PHOTO_INSPECTOR_CATEGORIES, PhotoInspector } from "../features/inspector/PhotoInspector";
import {
  type ContentAwareFillNativeRunnerParams,
  ContentAwareFillPanel,
} from "../features/photo/ContentAwareFillPanel";
import {
  buildCfillIpcPayload,
  computeMaskedPsnrDb,
  DEFAULT_CFILL_PARAMS,
  extractRectsFromMask,
  paintRectOnMask,
  runBrowserFallbackContentAwareFill,
  toIpcColorAdaptation,
} from "../features/photo/contentAwareFillEngine";
import {
  contentAwareFillActions,
  getContentAwareFillLayerState,
} from "../features/photo/contentAwareFillStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";
import { commands } from "../generated/bindings";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// --- Zero-dependency minimal DOM harness for React 19 createRoot + StrictMode ---
class MiniNode {
  nodeType = 1;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDoc | null = null;
  private listeners = new Map<string, Set<(ev: unknown) => void>>();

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
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(value: string) {
    this.childNodes = [];
    if (value && this.ownerDocument) {
      this.appendChild(new MiniText(value, this.ownerDocument));
    }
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
  dispatchEvent(ev: { type: string }): boolean {
    const set = this.listeners.get(ev.type);
    if (set) {
      for (const fn of Array.from(set)) fn(ev);
    }
    return true;
  }
}

class MiniText extends MiniNode {
  override nodeType = 3;
  nodeValue: string;
  constructor(text: string, doc: MiniDoc) {
    super();
    this.nodeValue = text;
    this.ownerDocument = doc;
  }
  override get textContent(): string {
    return this.nodeValue;
  }
  override set textContent(v: string) {
    this.nodeValue = v;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  value = "";
  checked = false;
  disabled = false;
  type = "";
  className = "";
  width = 0;
  height = 0;

  constructor(tag: string, doc: MiniDoc) {
    super();
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === "value") this.value = str;
    if (name === "class") this.className = str;
    if (name === "type") this.type = str;
    if (name === "disabled") this.disabled = true;
    if (name === "width") this.width = Number(str);
    if (name === "height") this.height = Number(str);
  }
  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "disabled") this.disabled = false;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  getContext(): null {
    return null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 96, height: 64, right: 96, bottom: 64, x: 0, y: 0 };
  }
  matchesSelector(sel: string): boolean {
    const tagEq = sel.match(/^([a-zA-Z0-9_-]+)\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
    if (tagEq) {
      return this.tagName === tagEq[1].toUpperCase() && this.getAttribute(tagEq[2]) === tagEq[3];
    }
    const eqMatch = sel.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
    if (eqMatch) return this.getAttribute(eqMatch[1]) === eqMatch[2];
    const hasMatch = sel.match(/^\[([a-zA-Z0-9_-]+)\]$/);
    if (hasMatch) return this.getAttribute(hasMatch[1]) !== null;
    return this.tagName === sel.toUpperCase();
  }
  querySelectorAll(sel: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (child.matchesSelector(sel)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): MiniElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  private reactProps(): Record<string, unknown> | null {
    const key = Object.keys(this).find((k) => k.startsWith("__reactProps$"));
    return key ? (this as unknown as Record<string, Record<string, unknown>>)[key] : null;
  }
  click(): void {
    if (this.disabled) return;
    const onClick = this.reactProps()?.onClick;
    if (typeof onClick === "function") {
      (onClick as (e: unknown) => void)({
        target: this,
        currentTarget: this,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    }
  }
  fireChange(value: string): void {
    this.value = value;
    const onChange = this.reactProps()?.onChange;
    if (typeof onChange === "function") {
      (onChange as (e: unknown) => void)({
        target: { value },
        currentTarget: { value },
      });
    }
  }
  fireKeyDown(ev: Record<string, unknown>): { prevented: boolean } {
    let prevented = false;
    const onKeyDown = this.reactProps()?.onKeyDown;
    if (typeof onKeyDown === "function") {
      (onKeyDown as (e: unknown) => void)({
        target: this,
        currentTarget: this,
        preventDefault: () => {
          prevented = true;
        },
        stopPropagation: () => {},
        ...ev,
      });
    }
    return { prevented };
  }
}

class MiniDoc extends MiniNode {
  override nodeType = 9;
  body: MiniElement;
  documentElement: MiniElement;
  defaultView: Record<string, unknown> | null = null;
  activeElement: MiniElement | null = null;

  constructor() {
    super();
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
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

function installMiniDom(): { doc: MiniDoc; container: MiniElement; restore: () => void } {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevSvg = (globalThis as Record<string, unknown>).SVGElement;
  const prevIframe = (globalThis as Record<string, unknown>).HTMLIFrameElement;
  const prevEvent = (globalThis as Record<string, unknown>).Event;

  const doc = new MiniDoc();
  class MiniIFrame {}
  const win = {
    document: doc,
    HTMLIFrameElement: MiniIFrame,
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: () => ({}),
  };
  doc.defaultView = win;

  Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
  Object.defineProperty(globalThis, "window", { value: win, configurable: true });
  Object.defineProperty(globalThis, "HTMLElement", { value: MiniElement, configurable: true });
  Object.defineProperty(globalThis, "Node", { value: MiniNode, configurable: true });
  Object.defineProperty(globalThis, "SVGElement", { value: MiniElement, configurable: true });
  Object.defineProperty(globalThis, "HTMLIFrameElement", {
    value: MiniIFrame,
    configurable: true,
  });
  if (typeof prevEvent === "undefined") {
    Object.defineProperty(globalThis, "Event", {
      value: class MiniEvent {
        type: string;
        constructor(type: string) {
          this.type = type;
        }
      },
      configurable: true,
    });
  }

  const container = doc.createElement("div");
  doc.body.appendChild(container);

  return {
    doc,
    container,
    restore: () => {
      Object.defineProperty(globalThis, "document", { value: prevDoc, configurable: true });
      Object.defineProperty(globalThis, "window", { value: prevWin, configurable: true });
      Object.defineProperty(globalThis, "HTMLElement", { value: prevHtmlEl, configurable: true });
      Object.defineProperty(globalThis, "Node", { value: prevNode, configurable: true });
      Object.defineProperty(globalThis, "SVGElement", { value: prevSvg, configurable: true });
      Object.defineProperty(globalThis, "HTMLIFrameElement", {
        value: prevIframe,
        configurable: true,
      });
      if (typeof prevEvent === "undefined") {
        Reflect.deleteProperty(globalThis, "Event");
      }
    },
  };
}

function buildMockStudio(project: ProjectSnapshotDto_Serialize): StudioStateController {
  const noopAsync = async () => {};
  return {
    clientMode: "web",
    workspace: "photo",
    setWorkspace: () => {},
    activeStudioMode: "photo",
    setActiveStudioMode: () => {},
    density: "laptop",
    compactDrawer: "none",
    setCompactDrawer: () => {},
    docksHidden: false,
    setDocksHidden: () => {},
    project,
    timeline: null,
    selectedLayerId: project.layers[0]?.id ?? null,
    setSelectedLayerId: () => {},
    selectedClipId: null,
    setSelectedClipId: () => {},
    selectedClipIds: [],
    setSelectedClipIds: () => {},
    activeTool: "select",
    setActiveTool: () => {},
    timelineTool: "select",
    setTimelineTool: () => {},
    timelineZoom: 1,
    setTimelineZoom: () => {},
    magneticSnap: true,
    setMagneticSnap: () => {},
    activeTrackId: null,
    setActiveTrackId: () => {},
    timelineSelection: null,
    setTimelineSelection: () => {},
    zoom: 1,
    setZoom: () => {},
    fitMode: true,
    setFitMode: () => {},
    showRulers: true,
    setShowRulers: () => {},
    compareBefore: false,
    setCompareBefore: () => {},
    playing: false,
    setPlaying: () => {},
    playheadMs: 0,
    setPlayheadMs: () => {},
    inPointMs: null,
    setInPointMs: () => {},
    outPointMs: null,
    setOutPointMs: () => {},
    cursorInfo: null,
    setCursorInfo: () => {},
    histogram: null,
    setHistogram: () => {},
    loadedImages: new Map(),
    exportModalOpen: false,
    setExportModalOpen: () => {},
    busy: false,
    error: null,
    clearError: () => {},
    createNewProject: noopAsync,
    openProjectFromFile: noopAsync,
    saveProject: noopAsync,
    addImageFromFile: noopAsync,
    addImageViaDialog: noopAsync,
    importPsdFromFile: noopAsync,
    importPsdViaDialog: noopAsync,
    addLayerQuick: noopAsync,
    deleteLayer: noopAsync,
    setLayerVisibility: noopAsync,
    setLayerOpacity: noopAsync,
    setLayerBlendMode: noopAsync,
    reorderLayers: noopAsync,
    applyMasterAdjustment: noopAsync,
    applyColorWheels: noopAsync,
    applyCrop: noopAsync,
    undo: noopAsync,
    redo: noopAsync,
    exportAsset: async () => null,
  } as unknown as StudioStateController;
}

afterEach(() => {
  contentAwareFillActions.resetAll();
});

describe("Issue #1277: コンテンツに応じた塗りつぶし・不要物除去 E2E シナリオ", () => {
  it("S1/エンジン: 正解背景比 PSNR 改善・除外色摂動不変性・マスク外ビット完全一致・Straight Alpha 保持・異常拒否・単位変換", () => {
    const w = 32;
    const h = 24;
    const clean = new Uint8ClampedArray(w * h * 4);
    const degradedA = new Uint8ClampedArray(w * h * 4);
    const degradedB = new Uint8ClampedArray(w * h * 4);
    const fillMask = new Uint8Array(w * h);
    const exMask = new Uint8Array(w * h);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const p = i * 4;
        const r = 40 + x * 2;
        const g = 90 + y * 2;
        const b = 150;
        clean[p] = r;
        clean[p + 1] = g;
        clean[p + 2] = b;
        clean[p + 3] = 255;
        degradedA.set([r, g, b, 255], p);
        degradedB.set([r, g, b, 255], p);

        if (x >= 12 && x < 18 && y >= 8 && y < 14) {
          degradedA.set([235, 30, 30, 255], p);
          degradedB.set([235, 30, 30, 255], p);
          fillMask[i] = 255;
        }
        if (x >= 19 && x < 24 && y >= 8 && y < 14) {
          degradedA.set([255, 0, 220, 255], p);
          degradedB.set([0, 240, 220, 255], p);
          exMask[i] = 255;
        }
      }
    }
    // Straight alpha hidden RGB on non-masked pixel
    degradedA.set([111, 222, 33, 0], 4);
    degradedB.set([111, 222, 33, 0], 4);

    const basePsnr = computeMaskedPsnrDb(degradedA, clean, fillMask);
    const resA1 = runBrowserFallbackContentAwareFill(
      degradedA,
      w,
      h,
      fillMask,
      exMask,
      DEFAULT_CFILL_PARAMS,
    );
    const resA2 = runBrowserFallbackContentAwareFill(
      degradedA,
      w,
      h,
      fillMask,
      exMask,
      DEFAULT_CFILL_PARAMS,
    );
    const resB = runBrowserFallbackContentAwareFill(
      degradedB,
      w,
      h,
      fillMask,
      exMask,
      DEFAULT_CFILL_PARAMS,
    );
    expect(resA1.ok).toBe(true);
    expect(resA2.ok).toBe(true);
    expect(resB.ok).toBe(true);
    if (!resA1.ok || !resA2.ok || !resB.ok) return;

    // Determinism
    expect(Array.from(resA1.result.rgba)).toEqual(Array.from(resA2.result.rgba));

    // Masked PSNR improves >= +6 dB
    const outPsnr = computeMaskedPsnrDb(resA1.result.rgba, clean, fillMask);
    expect(outPsnr - basePsnr).toBeGreaterThanOrEqual(6.0);

    // Bit-exact outside fill_mask + straight alpha hidden RGB preserved
    for (let i = 0; i < w * h; i++) {
      if (fillMask[i] === 0) {
        const p = i * 4;
        expect(Array.from(resA1.result.rgba.slice(p, p + 4))).toEqual(
          Array.from(degradedA.slice(p, p + 4)),
        );
      } else {
        // Exclusion color perturbation invariance
        const p = i * 4;
        expect(Array.from(resA1.result.rgba.slice(p, p + 4))).toEqual(
          Array.from(resB.result.rgba.slice(p, p + 4)),
        );
      }
    }
    expect(Array.from(resA1.result.rgba.slice(4, 8))).toEqual([111, 222, 33, 0]);

    // Parameter unit conversion & strict rejections
    expect(toIpcColorAdaptation(35)).toBeCloseTo(0.35, 6);
    expect(() => toIpcColorAdaptation(120)).toThrow();
    expect(() => toIpcColorAdaptation(Number.NaN)).toThrow();
    const ipcPayload = buildCfillIpcPayload("/in.png", "/out.png", DEFAULT_CFILL_PARAMS, {
      fillRects: [{ x: 1, y: 2, width: 3, height: 4 }],
    });
    expect(ipcPayload.colorAdaptation).toBeCloseTo(0.35, 6);

    expect(
      runBrowserFallbackContentAwareFill(
        degradedA,
        w,
        h,
        new Uint8Array(w * h),
        exMask,
        DEFAULT_CFILL_PARAMS,
      ).ok,
    ).toBe(false);
    expect(
      runBrowserFallbackContentAwareFill(
        degradedA,
        w,
        h,
        new Uint8Array(w * h).fill(255),
        exMask,
        DEFAULT_CFILL_PARAMS,
      ).ok,
    ).toBe(false);
    expect(
      runBrowserFallbackContentAwareFill(
        degradedA,
        w,
        h,
        fillMask,
        new Uint8Array(w * h).fill(255),
        DEFAULT_CFILL_PARAMS,
      ).ok,
    ).toBe(false);
    expect(
      paintRectOnMask(new Uint8Array(w * h), w, h, { x: 0, y: 0, width: 0, height: 5 }, 255).ok,
    ).toBe(false);
    expect(
      paintRectOnMask(new Uint8Array(w * h), w, h, { x: 30, y: 0, width: 5, height: 5 }, 255).ok,
    ).toBe(false);
  });

  it("S1/表示ゲート: effects カテゴリのみマウントされ、他カテゴリ契約と完全非退行", async () => {
    const client = createBrowserStudioClient();
    const base = await client.createProject({
      name: "CfillGate1277",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: base.id,
      name: "看板写真.png",
      kind: "image",
      sourcePath: "/samples/sign.png",
    });

    const effectsCat = PHOTO_INSPECTOR_CATEGORIES.find((c) => c.id === "effects");
    expect(effectsCat?.sections).toEqual([
      "layerStyles",
      "magicWand",
      "liquify",
      "filters",
      "transform",
    ]);

    const effectsHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudio(project),
        initialOpenSection: "liquify",
      }),
    );
    expect(effectsHtml).toContain('data-testid="photo-inspector-content-aware-fill-section"');
    expect(effectsHtml).toContain('data-testid="content-aware-fill-panel"');

    const colorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudio(project),
        initialOpenSection: "grade",
      }),
    );
    expect(colorHtml).not.toContain('data-testid="content-aware-fill-panel"');
  });

  it("S1/実DOM: React 19 createRoot + StrictMode でマスク編集・前後比較・適用・Undo/Redo・単一 alert・LIFO Escape・IME/repeat/修飾キー・Tauri IPC 切替を検証", async () => {
    const dom = installMiniDom();
    let root: Root | null = null;
    try {
      const onApplied = vi.fn();
      const onRunNativeFill = vi.fn(async (req: ContentAwareFillNativeRunnerParams) => {
        expect(req.colorAdaptation).toBeCloseTo(0.35, 6);
        return {
          rgba: new Uint8ClampedArray(req.sourceRgba),
          stats: {
            backend: "tauri" as const,
            width: req.width,
            height: req.height,
            filledPixels: 440,
            excludedPixels: 400,
            iterations: 12,
          },
        };
      });

      root = createRoot(dom.container as unknown as Element);
      // 0. Collapsed panel (isOpen=false) must NOT hijack global Escape even when toolMode === "fill"
      await act(async () => {
        root?.render(
          createElement(
            StrictMode,
            null,
            createElement(ContentAwareFillPanel, {
              projectId: "proj-a",
              layerId: "layer-1",
              layerName: "看板.png",
              isOpen: false,
              onApplied,
            }),
          ),
        );
      });
      expect(hasActiveModalEscapeHandler()).toBe(false);

      await act(async () => {
        root?.render(
          createElement(
            StrictMode,
            null,
            createElement(ContentAwareFillPanel, {
              projectId: "proj-a",
              layerId: "layer-1",
              layerName: "看板.png",
              isOpen: true,
              onApplied,
            }),
          ),
        );
      });

      // Browser fallback badge explicitly shown
      expect(dom.container.querySelector('[data-testid="cfill-backend-badge"]')?.textContent).toBe(
        "ブラウザ簡易プレビュー（デスクトップ版で高精度補完）",
      );

      // 1. Empty mask preview triggers single role="alert" banner
      await act(async () => {
        dom.container.querySelector('[data-testid="cfill-preview-btn"]')?.click();
      });
      expect(dom.container.querySelectorAll('[role="alert"]').length).toBe(1);

      // 2. LIFO Escape dismisses alert first, then switches active paint mode to "none"
      let handled1 = false;
      let handled2 = false;
      await act(async () => {
        handled1 = invokeTopModalEscapeHandler();
      });
      expect(handled1).toBe(true);
      expect(dom.container.querySelectorAll('[role="alert"]').length).toBe(0);
      await act(async () => {
        handled2 = invokeTopModalEscapeHandler();
      });
      expect(handled2).toBe(true);
      expect(getContentAwareFillLayerState("proj-a", "layer-1").toolMode).toBe("none");
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // 3. IME / repeat / altKey / ctrlKey must NOT trigger action buttons
      const previewBtn = dom.container.querySelector('[data-testid="cfill-preview-btn"]');
      expect(previewBtn).not.toBeNull();
      await act(async () => {
        expect(previewBtn?.fireKeyDown({ key: "Enter", isComposing: true }).prevented).toBe(true);
        expect(previewBtn?.fireKeyDown({ key: "Enter", repeat: true }).prevented).toBe(true);
        expect(previewBtn?.fireKeyDown({ key: " ", altKey: true }).prevented).toBe(true);
        expect(previewBtn?.fireKeyDown({ key: "Enter", ctrlKey: true }).prevented).toBe(true);
      });
      expect(dom.container.querySelectorAll('[role="alert"]').length).toBe(0);

      // 4. Add red fill rect + green exclude rect, then preview + apply
      await act(async () => {
        dom.container.querySelector('[data-testid="cfill-add-fill-rect-btn"]')?.click();
      });
      await act(async () => {
        dom.container.querySelector('[data-testid="cfill-rect-x"]')?.fireChange("8");
        dom.container.querySelector('[data-testid="cfill-rect-y"]')?.fireChange("8");
        dom.container.querySelector('[data-testid="cfill-rect-w"]')?.fireChange("12");
        dom.container.querySelector('[data-testid="cfill-rect-h"]')?.fireChange("12");
      });
      await act(async () => {
        dom.container.querySelector('[data-testid="cfill-add-exclude-rect-btn"]')?.click();
      });
      expect(dom.container.querySelector('[data-testid="cfill-mask-counts"]')?.textContent).toBe(
        "赤マスク 440px / 緑除外 144px",
      );

      await act(async () => {
        dom.container.querySelector('[data-testid="cfill-apply-btn"]')?.click();
      });
      expect(onApplied).toHaveBeenCalledTimes(1);
      expect(getContentAwareFillLayerState("proj-a", "layer-1").applied).toBe(true);

      // 5. Split compare mode renders divider and slider
      await act(async () => {
        dom.container.querySelector('[data-testid="cfill-compare-split"]')?.click();
      });
      expect(dom.container.querySelector('[data-testid="cfill-split-divider"]')).not.toBeNull();
      await act(async () => {
        dom.container.querySelector('[data-testid="cfill-split-slider"]')?.fireChange("30");
      });
      expect(getContentAwareFillLayerState("proj-a", "layer-1").splitPositionPct).toBe(30);

      // 6. Undo / Redo round-trip restores applied flag
      await act(async () => {
        dom.container.querySelector('[data-testid="cfill-undo-btn"]')?.click();
      });
      expect(getContentAwareFillLayerState("proj-a", "layer-1").applied).toBe(false);
      await act(async () => {
        dom.container.querySelector('[data-testid="cfill-redo-btn"]')?.click();
      });
      expect(getContentAwareFillLayerState("proj-a", "layer-1").applied).toBe(true);

      // 7. Layer isolation: layer-2 stays completely clean & drag coalescing creates 1 undo step
      expect(getContentAwareFillLayerState("proj-a", "layer-2").applied).toBe(false);
      expect(getContentAwareFillLayerState("proj-a", "layer-2").undoStack.length).toBe(0);
      contentAwareFillActions.paintAt("proj-a", "layer-2", 10, 10, "fill", { recordUndo: true });
      contentAwareFillActions.paintAt("proj-a", "layer-2", 12, 10, "fill", { recordUndo: false });
      contentAwareFillActions.paintAt("proj-a", "layer-2", 14, 10, "fill", { recordUndo: false });
      expect(getContentAwareFillLayerState("proj-a", "layer-2").undoStack.length).toBe(1);

      // 8. Native Tauri runner hook mode & badge
      await act(async () => {
        root?.render(
          createElement(
            StrictMode,
            null,
            createElement(ContentAwareFillPanel, {
              projectId: "proj-a",
              layerId: "layer-1",
              layerName: "看板.png",
              onRunNativeFill,
              onApplied,
            }),
          ),
        );
      });
      expect(dom.container.querySelector('[data-testid="cfill-backend-badge"]')?.textContent).toBe(
        "デスクトップ高精度補完",
      );
      await act(async () => {
        dom.container.querySelector('[data-testid="cfill-apply-btn"]')?.click();
      });
      expect(onRunNativeFill).toHaveBeenCalledTimes(1);
      expect(dom.container.querySelectorAll('[role="alert"]').length).toBe(0);

      // 9. Real Tauri IPC path (commands.contentAwareFillImage): empty mask rejected & red/green masks forwarded accurately
      const prevTauri = (globalThis.window as unknown as Record<string, unknown>)
        .__TAURI_INTERNALS__;
      const ipcSpy = vi.spyOn(commands, "contentAwareFillImage").mockResolvedValue({
        outputPath: "/work/sign-cfill.png",
        width: 96,
        height: 64,
        filledPixels: 440,
        excludedPixels: 144,
        iterations: 10,
        candidatePatches: 1200,
      });
      try {
        (globalThis.window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
        await act(async () => {
          root?.render(
            createElement(
              StrictMode,
              null,
              createElement(ContentAwareFillPanel, {
                projectId: "proj-ipc",
                layerId: "layer-ipc",
                layerName: "看板.png",
                isOpen: true,
                sourceFilePath: "/work/sign.png",
              }),
            ),
          );
        });
        expect(
          dom.container.querySelector('[data-testid="cfill-backend-badge"]')?.textContent,
        ).toBe("デスクトップ高精度補完");

        // 9a. Empty mask must fail with single alert and NOT invoke IPC
        await act(async () => {
          dom.container.querySelector('[data-testid="cfill-apply-btn"]')?.click();
        });
        expect(dom.container.querySelectorAll('[role="alert"]').length).toBe(1);
        expect(ipcSpy).not.toHaveBeenCalled();

        // 9b. Red fill + green exclusion rects are forwarded verbatim to IPC, and preview snapshot is updated (not sourceRgba)
        await act(async () => {
          contentAwareFillActions.addRect("proj-ipc", "layer-ipc", "fill", {
            x: 38,
            y: 26,
            width: 20,
            height: 22,
          });
          contentAwareFillActions.addRect("proj-ipc", "layer-ipc", "exclude", {
            x: 8,
            y: 8,
            width: 12,
            height: 12,
          });
        });
        await act(async () => {
          dom.container.querySelector('[data-testid="cfill-apply-btn"]')?.click();
        });
        expect(ipcSpy).toHaveBeenCalledTimes(1);
        const sentInput = ipcSpy.mock.calls[0][0];
        expect(sentInput.inputPath).toBe("/work/sign.png");
        expect(sentInput.outputPath).toBe("/work/sign-cfill.png");
        expect(sentInput.fillRects).toEqual([{ x: 38, y: 26, width: 20, height: 22 }]);
        expect(sentInput.exclusionRects).toEqual([{ x: 8, y: 8, width: 12, height: 12 }]);
        expect(sentInput.colorAdaptation).toBeCloseTo(0.35, 6);
        const ipcState = getContentAwareFillLayerState("proj-ipc", "layer-ipc");
        expect(ipcState.applied).toBe(true);
        expect(ipcState.resultRgba).not.toBeNull();
        expect(Array.from(ipcState.resultRgba ?? [])).not.toEqual(Array.from(ipcState.sourceRgba));

        // 9c. extractRectsFromMask explicitly rejects > maxRects complexity
        const checker = new Uint8Array(64 * 4);
        for (let y = 0; y < 4; y++) {
          for (let x = 0; x < 64; x++) {
            if ((x + y) % 2 === 0) checker[y * 64 + x] = 255;
          }
        }
        expect(extractRectsFromMask(checker, 64, 4, 16).ok).toBe(false);
      } finally {
        ipcSpy.mockRestore();
        if (typeof prevTauri === "undefined") {
          Reflect.deleteProperty(
            globalThis.window as unknown as Record<string, unknown>,
            "__TAURI_INTERNALS__",
          );
        } else {
          (globalThis.window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = prevTauri;
        }
      }
    } finally {
      await act(async () => {
        root?.unmount();
      });
      dom.restore();
    }
  });

  it("S1/テーマ規約: ContentAwareFillPanel.tsx に直色・rgba()・10px 未満・透過 disabled がゼロ", () => {
    const tsxPath = path.resolve(__dirname, "../features/photo/ContentAwareFillPanel.tsx");
    const src = fs.readFileSync(tsxPath, "utf8");
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).not.toContain("rgba(");
    expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
  });
});
