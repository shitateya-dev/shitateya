import fs from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { handleStudioPriorityShortcutKeyDown } from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { ExportCompareView } from "../features/topbar/ExportCompareView";
import {
  ExportModal,
  executePhotoExportAction,
  executeRenderQueueJobWithStudio,
} from "../features/topbar/ExportModal";
import {
  BYTES_PER_KB,
  buildCandidateAdoptPatch,
  buildCompareCandidates,
  formatAlphaMatchRate,
  formatExactBytes,
  formatPsnrDb,
  formatSavingsPercent,
  formatSsim,
  normalizePreviewPngDataUrl,
  parsePathInputList,
  parseTargetBudgetBytes,
  resolveCropRect,
} from "../features/topbar/exportCompareEngine";
import { estimateExportSize } from "../features/topbar/exportEstimator";
import {
  countExportSettingsDiff,
  exportDeliverySpecCsv,
  exportDeliverySpecJson,
  exportDeliverySpecMarkdown,
  sanitizeExportSettings,
} from "../features/topbar/exportPresetsStore";
import { MultiProjectBundlePanel } from "../features/topbar/MultiProjectBundlePanel";
import { createCustomRenderJob } from "../features/topbar/renderQueueEngine";
import {
  exportRenderQueueTemplateJson,
  parseAndApplyQueueTemplateImport,
} from "../features/topbar/renderQueueExchangeEngine";
import type {
  ExportComparisonResultDto_Deserialize,
  ExtractedBundleProjectReportDto_Deserialize,
  MultiProjectBundleReportDto_Deserialize,
  ProjectSnapshotDto_Serialize,
} from "../generated/bindings";

// Minimal valid 1x1 transparent PNG base64 (raw, no prefix — matching Rust contract)
const RAW_1X1_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

class MinimalTextNode {
  nodeType = 3;
  data: string;
  parentNode: MinimalElement | null = null;
  constructor(text: string) {
    this.data = text;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(v: string) {
    this.data = v;
  }
}

class MinimalElement {
  nodeType = 1;
  tagName: string;
  namespaceURI: string;
  ownerDocument: MinimalDocument;
  parentNode: MinimalElement | null = null;
  childNodes: (MinimalElement | MinimalTextNode)[] = [];
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tag: string, doc: MinimalDocument, ns = "http://www.w3.org/1999/xhtml") {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.namespaceURI = ns;
  }

  get options(): MinimalElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(v: string) {
    this.attributes.set("class", String(v));
  }
  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(new MinimalTextNode(String(v)));
  }

  setAttribute(name: string, val: string): void {
    const str = String(val);
    this.attributes.set(name, str);
    if (name === "value") this.value = str;
    if (name === "checked") this.checked = true;
    if (name === "disabled") this.disabled = true;
  }
  setAttributeNS(_ns: string | null, name: string, val: string): void {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "checked") this.checked = false;
    if (name === "disabled") this.disabled = false;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
  }
  appendChild<T extends MinimalElement | MinimalTextNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MinimalElement | MinimalTextNode>(
    child: T,
    ref: MinimalElement | MinimalTextNode | null,
  ): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    if (!ref) {
      this.childNodes.push(child);
      return child;
    }
    const idx = this.childNodes.indexOf(ref);
    if (idx >= 0) this.childNodes.splice(idx, 0, child);
    else this.childNodes.push(child);
    return child;
  }
  removeChild<T extends MinimalElement | MinimalTextNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    return this.childNodes.some(
      (c) => c === node || (c instanceof MinimalElement && c.contains(node)),
    );
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((item) => item !== fn),
    );
  }
  dispatchEvent(ev: {
    type: string;
    target?: unknown;
    bubbles?: boolean;
    [k: string]: unknown;
  }): boolean {
    const event = {
      ...ev,
      target: ev.target ?? this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      nativeEvent: ev,
    };
    const handlers = this.listeners.get(ev.type) ?? [];
    for (const h of handlers) h(event);
    if (ev.bubbles && this.parentNode) {
      this.parentNode.dispatchEvent({ ...ev, target: event.target });
    }
    return !event.defaultPrevented;
  }
  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click", bubbles: true, target: this });
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
  findAll(pred: (el: MinimalElement) => boolean): MinimalElement[] {
    const out: MinimalElement[] = [];
    const walk = (el: MinimalElement) => {
      for (const child of el.childNodes) {
        if (child instanceof MinimalElement) {
          if (pred(child)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  findByTestId(id: string): MinimalElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
  requireByTestId(id: string): MinimalElement {
    const found = this.findByTestId(id);
    if (!found) throw new Error(`Missing element with data-testid="${id}"`);
    return found;
  }
}

class MinimalDocument {
  nodeType = 9;
  documentElement: MinimalElement;
  body: MinimalElement;
  activeElement: MinimalElement | null = null;
  defaultView: Record<string, unknown>;
  constructor(view: Record<string, unknown>) {
    this.defaultView = view;
    this.documentElement = new MinimalElement("html", this);
    this.body = new MinimalElement("body", this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }
  createElement(tag: string): MinimalElement {
    return new MinimalElement(tag, this);
  }
  createElementNS(ns: string, tag: string): MinimalElement {
    return new MinimalElement(tag, this, ns);
  }
  createTextNode(text: string): MinimalTextNode {
    return new MinimalTextNode(text);
  }
  createComment(text: string): MinimalTextNode {
    return new MinimalTextNode(text);
  }
  querySelector(): null {
    return null;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}

async function mountWithDom(
  node: ReturnType<typeof createElement>,
  fn: (ctx: {
    container: MinimalElement;
    doc: MinimalDocument;
    setInputValue: (el: MinimalElement, value: string) => Promise<void>;
    toggleCheckbox: (el: MinimalElement, checked: boolean) => Promise<void>;
    clickEl: (el: MinimalElement) => Promise<void>;
    rerender: (next: ReturnType<typeof createElement>) => Promise<void>;
  }) => Promise<void>,
): Promise<void> {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  const prevEl = (globalThis as Record<string, unknown>).Element;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;

  const mockWin: Record<string, unknown> = {
    addEventListener: () => {},
    removeEventListener: () => {},
    location: { search: "" },
    HTMLInputElement: MinimalElement,
    HTMLTextAreaElement: MinimalElement,
    HTMLSelectElement: MinimalElement,
    HTMLIFrameElement: class {},
    HTMLElement: MinimalElement,
    Element: MinimalElement,
    Node: MinimalElement,
  };
  const doc = new MinimalDocument(mockWin);
  mockWin.document = doc;
  const container = doc.createElement("div");
  doc.body.appendChild(container);

  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = mockWin;
  (globalThis as Record<string, unknown>).Element = MinimalElement;
  (globalThis as Record<string, unknown>).Node = MinimalElement;
  (globalThis as Record<string, unknown>).HTMLElement = MinimalElement;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  let root: Root | null = null;
  const triggerReactChange = async (el: MinimalElement, value: string) => {
    const propsKey = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
    el.value = value;
    await act(async () => {
      if (propsKey) {
        const props = (el as unknown as Record<string, Record<string, unknown>>)[propsKey];
        const onChange = props?.onChange as ((ev: unknown) => void) | undefined;
        if (onChange) onChange({ target: el, currentTarget: el });
      }
      el.dispatchEvent({ type: "change", bubbles: true, target: el });
    });
  };
  const toggleCheckbox = async (el: MinimalElement, checked: boolean) => {
    const propsKey = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
    el.checked = checked;
    await act(async () => {
      if (propsKey) {
        const props = (el as unknown as Record<string, Record<string, unknown>>)[propsKey];
        const onChange = props?.onChange as ((ev: unknown) => void) | undefined;
        if (onChange) onChange({ target: el, currentTarget: el });
      }
      el.dispatchEvent({ type: "change", bubbles: true, target: el });
    });
  };
  const clickEl = async (el: MinimalElement) => {
    await act(async () => {
      const propsKey = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
      if (propsKey && !el.disabled) {
        const props = (el as unknown as Record<string, Record<string, unknown>>)[propsKey];
        const onClick = props?.onClick as ((ev: unknown) => void) | undefined;
        if (onClick) {
          onClick({
            target: el,
            currentTarget: el,
            preventDefault() {},
            stopPropagation() {},
          });
          return;
        }
      }
      el.click();
    });
  };

  try {
    root = createRoot(container as unknown as Element);
    await act(async () => {
      root?.render(node);
    });
    const rerender = async (next: ReturnType<typeof createElement>) => {
      await act(async () => {
        root?.render(next);
      });
    };
    await fn({
      container,
      doc,
      setInputValue: triggerReactChange,
      toggleCheckbox,
      clickEl,
      rerender,
    });
  } finally {
    await act(async () => {
      root?.unmount();
    });
    if (prevDoc === undefined) Reflect.deleteProperty(globalThis, "document");
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevWin === undefined) Reflect.deleteProperty(globalThis, "window");
    else (globalThis as Record<string, unknown>).window = prevWin;
    if (prevEl === undefined) Reflect.deleteProperty(globalThis, "Element");
    else (globalThis as Record<string, unknown>).Element = prevEl;
    if (prevNode === undefined) Reflect.deleteProperty(globalThis, "Node");
    else (globalThis as Record<string, unknown>).Node = prevNode;
    if (prevHtmlEl === undefined) Reflect.deleteProperty(globalThis, "HTMLElement");
    else (globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl;
    if (prevAct === undefined) Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    else (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct;
  }
}

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  return {
    clientMode: "tauri",
    appInfo: {
      name: "Shitateya",
      version: "0.0.45",
      mediaProtocolScheme: "shitateya-media",
      mediaBaseUrl: null,
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline: null,
    workspace: "photo",
    density: "desktop",
    viewportWidth: 1280,
    statusMessage: "",
    lastError: null,
    isDirty: false,
    projectFilePath: "/work/ad_variant_a.sht",
    syncStatus: {
      enabled: false,
      running: false,
      port: 0,
      host: "127.0.0.1",
      connectedClients: 0,
      lastEventAt: null,
      endpoint: "",
      protocolVersion: "1",
      sessionId: "",
      revision: 1,
    },
    syncEvents: [],
    exportModalOpen: true,
    setExportModalOpen: () => {},
    exportPhotoImage: async () => null,
    exportPhotoPsd: async () => null,
    exportTimelineVideo: async () => null,
    lastExportSummary: null,
    ...overrides,
  } as unknown as StudioStateController;
}

function makeComparisonResult(
  overrides: Partial<ExportComparisonResultDto_Deserialize> = {},
): ExportComparisonResultDto_Deserialize {
  return {
    width: 1920,
    height: 1080,
    comparedRegion: { x: 480, y: 270, width: 960, height: 540 },
    sourceHasAlpha: true,
    requireAlphaEffective: true,
    targetMaxBytes: 150 * BYTES_PER_KB,
    baselinePngBytes: 420 * BYTES_PER_KB,
    recommendedIndex: 3,
    candidates: [
      {
        index: 0,
        label: "PNG (lossless)",
        format: "png",
        quality: null,
        speed: null,
        qualityApplied: false,
        speedApplied: false,
        byteSize: 420 * BYTES_PER_KB,
        savingsVsPngPercent: 0,
        withinTargetBudget: false,
        psnrDb: 99.0,
        ssim: 1.0,
        maxPixelError: 0,
        sourceHasAlpha: true,
        alphaMatchRate: 1.0,
        alphaLost: false,
        previewPngBase64: RAW_1X1_PNG_BASE64,
      },
      {
        index: 1,
        label: "WebP (lossless)",
        format: "webp",
        quality: null,
        speed: null,
        qualityApplied: false,
        speedApplied: false,
        byteSize: 440 * BYTES_PER_KB,
        savingsVsPngPercent: -4.8,
        withinTargetBudget: false,
        psnrDb: 99.0,
        ssim: 1.0,
        maxPixelError: 0,
        sourceHasAlpha: true,
        alphaMatchRate: 1.0,
        alphaLost: false,
        previewPngBase64: RAW_1X1_PNG_BASE64,
      },
      {
        index: 2,
        label: "JPEG q=85",
        format: "jpeg",
        quality: 85,
        speed: null,
        qualityApplied: true,
        speedApplied: false,
        byteSize: 120 * BYTES_PER_KB,
        savingsVsPngPercent: 71.4,
        withinTargetBudget: true,
        psnrDb: 38.2,
        ssim: 0.9612,
        maxPixelError: 255,
        sourceHasAlpha: true,
        alphaMatchRate: 0.42,
        alphaLost: true,
        previewPngBase64: RAW_1X1_PNG_BASE64,
      },
      {
        index: 3,
        label: "AVIF q=60",
        format: "avif",
        quality: 60,
        speed: 6,
        qualityApplied: true,
        speedApplied: true,
        byteSize: 98 * BYTES_PER_KB,
        savingsVsPngPercent: 76.7,
        withinTargetBudget: true,
        psnrDb: 41.5,
        ssim: 0.9844,
        maxPixelError: 6,
        sourceHasAlpha: true,
        alphaMatchRate: 0.996,
        alphaLost: false,
        previewPngBase64: RAW_1X1_PNG_BASE64,
      },
    ],
    ...overrides,
  };
}

function makeBundleReport(
  overrides: Partial<MultiProjectBundleReportDto_Deserialize> = {},
): MultiProjectBundleReportDto_Deserialize {
  return {
    outputDir: "/delivery/bundle_v1",
    bundledProjects: [
      {
        originalPath: "/work/ad_a.sht",
        bundledProjectPath: "/delivery/bundle_v1/projects/ad_a.sht",
        projectName: "広告案A",
        assetCount: 4,
        missingCount: 0,
        excludedCount: 0,
      },
      {
        originalPath: "/work/ad_b.sht",
        bundledProjectPath: "/delivery/bundle_v1/projects/ad_b.sht",
        projectName: "広告案B",
        assetCount: 4,
        missingCount: 0,
        excludedCount: 0,
      },
    ],
    sharedAssetsDir: "/delivery/bundle_v1/shared_assets",
    uniqueSharedAssets: 5,
    totalAssetReferences: 8,
    deduplicatedReferenceCount: 3,
    naiveIndividualBytes: 10 * 1024 * 1024,
    deduplicatedSharedBytes: 6 * 1024 * 1024,
    dedupSavedBytes: 4 * 1024 * 1024,
    dedupSavedPercent: 40.0,
    savingsKind: "lossless_deduplication",
    excludedNonRedistributable: [],
    missing: [],
    copiedAssets: [],
    reusedAssets: [],
    ...overrides,
  };
}

function makeExtractReport(
  overrides: Partial<ExtractedBundleProjectReportDto_Deserialize> = {},
): ExtractedBundleProjectReportDto_Deserialize {
  return {
    sourceProjectPath: "/delivery/bundle_v1/projects/ad_a.sht",
    outputDir: "/extracted/ad_a",
    extractedProjectPath: "/extracted/ad_a/ad_a.sht",
    assetsDir: "/extracted/ad_a/assets",
    projectName: "広告案A",
    copiedAssets: [
      {
        assetId: "a1",
        originalPath: "/src/bg.png",
        newPath: "/extracted/ad_a/assets/bg.png",
      } as never,
    ],
    reusedAssets: [],
    extractedBytes: 2 * 1024 * 1024,
    excludedNonRedistributable: [],
    missing: [],
    ...overrides,
  };
}

describe("Issue #973 Slice 3: AVIF書き出し・画質×容量並列拡大比較・複数案無劣化バンドル UI", () => {
  it("シナリオ 1: AVIF 選択・品質/速度範囲・WebP 可逆案内・SNS 非対応案内・キュー保持・プリセット整合", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Ad_Campaign_AVIF",
      canvas: { width: 1200, height: 800, fps: 30, backgroundHex: "#141518" },
    });

    const avifHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio: buildMockStudio(project),
        initialTarget: "photo",
        initialPhotoFormat: "avif",
      }),
    );
    expect(avifHtml).toContain('data-export-format="png"');
    expect(avifHtml).toContain('data-export-format="jpeg"');
    expect(avifHtml).toContain('data-export-format="webp"');
    expect(avifHtml).toContain('data-export-format="avif"');
    expect(avifHtml).toContain('data-export-format="psd"');
    expect(avifHtml).toContain('data-testid="avif-speed-slider"');
    expect(avifHtml).toContain("80%");
    expect(avifHtml).toContain("6 / 10");
    expect(avifHtml).toContain("AVIF 非対応のため PNG で起動");
    expect(avifHtml).toContain("1: 高画質・低速");

    const webpHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio: buildMockStudio(project),
        initialTarget: "photo",
        initialPhotoFormat: "webp",
      }),
    );
    expect(webpHtml).toContain('data-testid="webp-lossless-note"');
    expect(webpHtml).not.toContain('data-testid="photo-quality-slider"');

    // Verify speed is forwarded ONLY for avif
    const calls: Array<{ format: string; opts: unknown }> = [];
    const mockExporter = {
      exportPhotoImage: vi.fn(async (format, _name, opts) => {
        calls.push({ format, opts });
        return { outputPath: `out.${format}`, format, width: 1200, height: 800, byteSize: 1024 };
      }),
      exportPhotoPsd: async () => null,
    };
    await executePhotoExportAction(mockExporter, "avif", "banner", { quality: 65, speed: 3 });
    await executePhotoExportAction(mockExporter, "jpeg", "banner", { quality: 82, speed: 3 });
    expect(calls[0].opts).toEqual({ quality: 65, speed: 3 });
    expect(calls[1].opts).toEqual({ quality: 82 });

    // Render queue preserves imageQuality & avifSpeed even when qualityPreset default differs
    const queuedAvif = createCustomRenderJob({
      projectId: project.id,
      format: "avif",
      outputName: "ad_q60_s2",
      width: 1200,
      height: 800,
      fps: 0,
      qualityPreset: "sns_standard",
      loudnessLufs: null,
      durationMs: 0,
      imageQuality: 60,
      avifSpeed: 2,
    });
    expect(queuedAvif.imageQuality).toBe(60);
    expect(queuedAvif.avifSpeed).toBe(2);

    const queueExecSpy = vi.fn(async () => ({
      outputPath: "ad_q60_s2.avif",
      format: "avif" as const,
      width: 1200,
      height: 800,
      byteSize: 51200,
    }));
    await executeRenderQueueJobWithStudio(
      {
        exportPhotoImage: queueExecSpy,
        exportPhotoPsd: async () => null,
        exportTimelineVideo: async () => null,
        lastError: null,
        timeline: null,
      },
      queuedAvif,
    );
    expect(queueExecSpy).toHaveBeenCalledWith("avif", "ad_q60_s2", {
      quality: 60,
      speed: 2,
      outputWidth: 1200,
      outputHeight: 800,
    });

    // Preset sanitizer, diff count, and spec export
    const legacySnap = sanitizeExportSettings({
      target: "photo",
      photoFormat: "avif",
      photoQuality: 140,
      // photoAvifSpeed omitted -> defaults to 6
    });
    expect(legacySnap.photoFormat).toBe("avif");
    expect(legacySnap.photoQuality).toBe(100);
    expect(legacySnap.photoAvifSpeed).toBe(6);

    const changedSpeed = { ...legacySnap, photoAvifSpeed: 3 };
    expect(countExportSettingsDiff(legacySnap, changedSpeed)).toBe(1);

    const md = exportDeliverySpecMarkdown({
      projectTitle: "広告A",
      currentSettings: changedSpeed,
      estimatedBytes: 120000,
      recipes: [],
    });
    const csv = exportDeliverySpecCsv({
      projectTitle: "広告A",
      currentSettings: changedSpeed,
      estimatedBytes: 120000,
      recipes: [],
    });
    const json = exportDeliverySpecJson({
      projectTitle: "広告A",
      currentSettings: changedSpeed,
      estimatedBytes: 120000,
      recipes: [],
    });
    expect(md).toContain("AVIF エンコード速度: 3 / 10");
    expect(csv).toContain("speed=3");
    expect(json).toContain('"photoAvifSpeed": 3');

    // Estimator orders avif smaller than webp
    const estAvif = estimateExportSize({
      format: "avif",
      width: 1920,
      height: 1080,
      qualityPreset: "sns_standard",
      imageQuality: 80,
    });
    const estWebp = estimateExportSize({
      format: "webp",
      width: 1920,
      height: 1080,
      qualityPreset: "sns_standard",
      imageQuality: 80,
    });
    expect(estAvif.estimatedBytes).toBeLessThan(estWebp.estimatedBytes);
  });

  it("シナリオ 2: 比較計算エンジン（素のBase64検証・1KB=1024B・null/負値・appliedフラグ）", () => {
    // Raw strict Base64 (Rust contract) & data URI accepted
    expect(normalizePreviewPngDataUrl(RAW_1X1_PNG_BASE64)).toBe(
      `data:image/png;base64,${RAW_1X1_PNG_BASE64}`,
    );
    expect(normalizePreviewPngDataUrl(`data:image/png;base64,${RAW_1X1_PNG_BASE64}`)).toBe(
      `data:image/png;base64,${RAW_1X1_PNG_BASE64}`,
    );
    // Unsafe / malformed rejected
    expect(normalizePreviewPngDataUrl("https://evil.example/a.png")).toBeNull();
    expect(normalizePreviewPngDataUrl("javascript:alert(1)")).toBeNull();
    expect(normalizePreviewPngDataUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(normalizePreviewPngDataUrl("not-valid-base64!!!")).toBeNull();
    expect(normalizePreviewPngDataUrl("")).toBeNull();

    // Budget 1KB = 1024 B
    expect(parseTargetBudgetBytes("google_150kb", "")).toEqual({
      ok: true,
      targetMaxBytes: 150 * 1024,
    });
    expect(parseTargetBudgetBytes("yahoo_200kb", "")).toEqual({
      ok: true,
      targetMaxBytes: 200 * 1024,
    });
    expect(parseTargetBudgetBytes("custom", "-5").ok).toBe(false);
    expect(parseTargetBudgetBytes("custom", "12.3456").ok).toBe(false);

    // Crop bounds validation
    expect(
      resolveCropRect("custom", { x: "0", y: "0", width: "100", height: "100" }, 100, 100),
    ).toEqual({
      ok: true,
      crop: { x: 0, y: 0, width: 100, height: 100 },
    });
    expect(
      resolveCropRect("custom", { x: "50", y: "0", width: "60", height: "100" }, 100, 100).ok,
    ).toBe(false);
    expect(
      resolveCropRect("custom", { x: "0", y: "0", width: "0", height: "100" }, 100, 100).ok,
    ).toBe(false);

    // Custom candidates validation
    expect(
      buildCompareCandidates({ enabled: true, avifQuality: 0, avifSpeed: 6, jpegQuality: 80 }).ok,
    ).toBe(false);
    expect(
      buildCompareCandidates({ enabled: true, avifQuality: 70, avifSpeed: 11, jpegQuality: 80 }).ok,
    ).toBe(false);

    // Honest formatters (null / NaN / negative savings / 99.0 dB)
    expect(formatExactBytes(null)).toBe("-");
    expect(formatExactBytes(Number.NaN)).toBe("-");
    expect(formatSavingsPercent(-4.8)).toBe("+4.8%（肥大）");
    expect(formatSavingsPercent(null)).toBe("-");
    expect(formatPsnrDb(99.0)).toBe("完全一致 (99.0 dB)");
    expect(formatPsnrDb(Number.POSITIVE_INFINITY)).toBe("-");
    expect(formatSsim(null)).toBe("-");
    expect(formatAlphaMatchRate(null)).toBe("-");

    // qualityApplied / speedApplied strictness
    const pngPatch = buildCandidateAdoptPatch({
      index: 0,
      label: "PNG (lossless)",
      format: "png",
      quality: 50,
      speed: 2,
      qualityApplied: false,
      speedApplied: false,
      byteSize: 1000,
      savingsVsPngPercent: 0,
      withinTargetBudget: true,
      psnrDb: 99,
      ssim: 1,
      maxPixelError: 0,
      sourceHasAlpha: true,
      alphaMatchRate: 1,
      alphaLost: false,
    });
    expect(pngPatch.quality).toBeNull();
    expect(pngPatch.speed).toBeNull();
  });

  it("シナリオ 2 (実 DOM): 未接続alert・拡大/チェッカー/推薦/透過警告・採用・陳腐化・世代トークン保護", async () => {
    // 2-1. Unattached IPC shows role="alert" honestly
    await mountWithDom(
      createElement(ExportCompareView, {
        projectId: "p1",
        projectRevision: 1,
        canvasWidth: 1920,
        canvasHeight: 1080,
        currentAvifSpeed: 6,
        onAdoptCandidate: () => {},
      }),
      async ({ container, clickEl }) => {
        await clickEl(container.requireByTestId("export-compare-toggle"));
        await clickEl(container.requireByTestId("compare-run-btn"));
        expect(container.findByTestId("compare-feedback-alert")).not.toBeNull();
        expect(container.findByTestId("compare-feedback-status")).toBeNull();
        expect(container.findByTestId("compare-results")).toBeNull();
      },
    );

    // 2-2. Full flow + stale response guard
    const adopted: unknown[] = [];
    let resolveFirst!: (v: ExportComparisonResultDto_Deserialize) => void;
    let resolveSecond!: (v: ExportComparisonResultDto_Deserialize) => void;
    let callCount = 0;
    const onCompare = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise<ExportComparisonResultDto_Deserialize>((res) => {
          resolveFirst = res;
        });
      }
      if (callCount === 2) {
        return new Promise<ExportComparisonResultDto_Deserialize>((res) => {
          resolveSecond = res;
        });
      }
      return Promise.resolve(makeComparisonResult({ recommendedIndex: null }));
    });

    await mountWithDom(
      createElement(ExportCompareView, {
        projectId: "p1",
        projectRevision: 1,
        canvasWidth: 1920,
        canvasHeight: 1080,
        currentAvifSpeed: 6,
        onCompare,
        onAdoptCandidate: (p) => adopted.push(p),
      }),
      async ({ container, clickEl, toggleCheckbox }) => {
        await clickEl(container.requireByTestId("export-compare-toggle"));
        await clickEl(container.requireByTestId("compare-budget-google_150kb"));
        await clickEl(container.requireByTestId("compare-run-btn"));
        // Button disabled during run (double-click guard)
        expect(container.findByTestId("compare-run-btn")?.disabled).toBe(true);
        await clickEl(container.requireByTestId("compare-run-btn"));
        expect(onCompare).toHaveBeenCalledTimes(1);

        // Resolve first call and verify UI updates
        await act(async () => {
          resolveFirst(makeComparisonResult());
        });
        expect(container.findByTestId("compare-feedback-status")).not.toBeNull();
        expect(container.findByTestId("compare-feedback-alert")).toBeNull();
        expect(container.findByTestId("compare-recommended-badge-3")).not.toBeNull();
        expect(container.findByTestId("compare-alpha-lost-2")).not.toBeNull();

        // Check raw base64 normalized to data URI
        const imgEl = container.findAll((el) => el.tagName === "IMG")[0];
        expect(imgEl.getAttribute("src")).toBe(`data:image/png;base64,${RAW_1X1_PNG_BASE64}`);

        // Switch zoom to 4x & checker to light
        await clickEl(container.requireByTestId("compare-zoom-4x"));
        await clickEl(container.requireByTestId("compare-checker-light"));
        const preview = container.findByTestId("compare-preview-3");
        expect(preview?.getAttribute("data-zoom")).toBe("4");
        expect(preview?.getAttribute("data-checker")).toBe("light");

        // Budget-only filter hides over-budget PNG & WebP cards
        await toggleCheckbox(container.requireByTestId("compare-budget-only"), true);
        expect(container.findByTestId("compare-card-0")).toBeNull();
        expect(container.findByTestId("compare-card-3")).not.toBeNull();

        // Adopt alphaLost candidate -> warning kept in status message
        await clickEl(container.requireByTestId("compare-adopt-2"));
        expect(adopted[0]).toEqual({
          format: "jpeg",
          quality: 85,
          speed: null,
          label: "JPEG q=85",
          alphaLost: true,
        });
        expect(container.findByTestId("compare-feedback-status")?.textContent).toContain(
          "透過消失警告あり",
        );

        // Change budget -> stale banner appears
        await clickEl(container.requireByTestId("compare-budget-yahoo_200kb"));
        expect(container.findByTestId("compare-stale-banner")).not.toBeNull();

        // Re-run -> recommendedIndex null message
        await clickEl(container.requireByTestId("compare-run-btn"));
        await act(async () => {
          resolveSecond(makeComparisonResult({ recommendedIndex: null }));
        });
        expect(container.findByTestId("compare-no-recommendation")).not.toBeNull();
        expect(container.findByTestId("compare-stale-banner")).toBeNull();
      },
    );
  });

  it("シナリオ 3 (実 DOM): 複数案無劣化バンドル・未保存案内・警告付き完了・個別取り出し", async () => {
    expect(parsePathInputList("  \"/a/1.sht\"\n\n'/a/2.sht'\n/a/1.sht  ")).toEqual([
      "/a/1.sht",
      "/a/2.sht",
    ]);

    // 3-1. Unsaved new project & unattached IPC (both bundle & extract)
    await mountWithDom(
      createElement(MultiProjectBundlePanel, {
        currentProjectFilePath: null,
        isProjectDirty: false,
      }),
      async ({ container, clickEl, setInputValue }) => {
        await clickEl(container.requireByTestId("multi-bundle-toggle"));
        await clickEl(container.requireByTestId("bundle-add-current-btn"));
        expect(container.findByTestId("bundle-feedback-alert")?.textContent).toContain(
          "保存されていません",
        );

        await setInputValue(container.requireByTestId("bundle-project-path-input"), "/a/1.sht");
        await setInputValue(container.requireByTestId("bundle-output-dir-input"), "/out");
        await clickEl(container.requireByTestId("bundle-run-btn"));
        expect(container.findByTestId("bundle-feedback-alert")?.textContent).toContain("Tauri");

        await setInputValue(container.requireByTestId("extract-source-input"), "/out/a.sht");
        await setInputValue(container.requireByTestId("extract-output-dir-input"), "/ext");
        await clickEl(container.requireByTestId("extract-run-btn"));
        expect(container.findByTestId("extract-feedback-alert")?.textContent).toContain("Tauri");
        // Exclusive feedback: previous bundle alert was cleared
        expect(container.findByTestId("bundle-feedback-alert")).toBeNull();
      },
    );

    // 3-2. Dirty warning + warning-qualified completion + null percent (-) + extract exclusivity
    const onBundle = vi.fn(async () =>
      makeBundleReport({
        dedupSavedPercent: null,
        excludedNonRedistributable: [
          { path: "/stock/hero.png", reason: "ライセンス制限", usedByProjects: ["/work/ad_a.sht"] },
        ],
        missing: [{ projectPath: "/work/ad_b.sht", path: "/missing/hand.png", usedBy: [] }],
      }),
    );
    const onExtract = vi.fn(async () => makeExtractReport());

    await mountWithDom(
      createElement(MultiProjectBundlePanel, {
        currentProjectFilePath: "/work/ad_a.sht",
        isProjectDirty: true,
        onBundleProjects: onBundle,
        onExtractBundleProject: onExtract,
      }),
      async ({ container, clickEl, setInputValue }) => {
        await clickEl(container.requireByTestId("multi-bundle-toggle"));
        expect(container.findByTestId("bundle-dirty-warning")).not.toBeNull();

        await clickEl(container.requireByTestId("bundle-add-current-btn"));
        expect(container.findByTestId("bundle-feedback-status")?.getAttribute("data-tone")).toBe(
          "warn",
        );

        await setInputValue(
          container.requireByTestId("bundle-output-dir-input"),
          "/delivery/bundle_v1",
        );
        await clickEl(container.requireByTestId("bundle-run-btn"));
        expect(onBundle).toHaveBeenCalledTimes(1);
        expect(container.findByTestId("bundle-savings-kind")?.textContent).toContain(
          "無劣化の重複排除削減",
        );
        expect(container.findByTestId("bundle-report")?.textContent).toContain("(-)");
        expect(container.findByTestId("bundle-warning-badge")).not.toBeNull();
        expect(container.findByTestId("bundle-excluded-list")).not.toBeNull();
        expect(container.findByTestId("bundle-missing-list")).not.toBeNull();

        // Trigger extract validation error -> clears bundle status (exclusive role="alert" vs role="status")
        await clickEl(container.requireByTestId("extract-run-btn"));
        expect(container.findByTestId("extract-feedback-alert")).not.toBeNull();
        expect(container.findByTestId("bundle-feedback-status")).toBeNull();

        // Extract single project succeeds -> clears extract alert
        await setInputValue(
          container.requireByTestId("extract-source-input"),
          "/delivery/bundle_v1/projects/ad_a.sht",
        );
        await setInputValue(
          container.requireByTestId("extract-output-dir-input"),
          "/extracted/ad_a",
        );
        await clickEl(container.requireByTestId("extract-run-btn"));
        expect(onExtract).toHaveBeenCalledTimes(1);
        expect(container.findByTestId("extract-feedback-alert")).toBeNull();
        expect(container.findByTestId("extract-report")?.textContent).toContain("広告案A");
      },
    );

    // 3-3. Unmount during pending bundle request calls onBusyChange(false) & discards late resolve
    const bundleBusyEvents: boolean[] = [];
    let resolveInflightBundle!: (r: MultiProjectBundleReportDto_Deserialize) => void;
    await mountWithDom(
      createElement(MultiProjectBundlePanel, {
        currentProjectFilePath: "/work/ad_a.sht",
        isProjectDirty: false,
        onBusyChange: (b) => bundleBusyEvents.push(b),
        onBundleProjects: () =>
          new Promise<MultiProjectBundleReportDto_Deserialize>((res) => {
            resolveInflightBundle = res;
          }),
      }),
      async ({ container, clickEl, setInputValue }) => {
        await clickEl(container.requireByTestId("multi-bundle-toggle"));
        await clickEl(container.requireByTestId("bundle-add-current-btn"));
        await setInputValue(container.requireByTestId("bundle-output-dir-input"), "/out");
        await clickEl(container.requireByTestId("bundle-run-btn"));
        expect(container.findByTestId("bundle-run-btn")?.disabled).toBe(true);
        await clickEl(container.requireByTestId("bundle-run-btn"));
      },
    );
    expect(bundleBusyEvents[bundleBusyEvents.length - 1]).toBe(false);
    await act(async () => {
      resolveInflightBundle(makeBundleReport());
    });

    // 3-4. Render queue template JSON round-trip preserves imageQuality & avifSpeed
    const avifJob = createCustomRenderJob({
      projectId: "p1",
      format: "avif",
      outputName: "banner_q60_s2",
      width: 1200,
      height: 628,
      fps: 0,
      qualityPreset: "sns_standard",
      loudnessLufs: null,
      durationMs: 0,
      imageQuality: 60,
      avifSpeed: 2,
    });
    const templateJson = exportRenderQueueTemplateJson([avifJob], "2026-12-23T00:00:00.000Z");
    const imported = parseAndApplyQueueTemplateImport(templateJson, [], {
      projectId: "p2",
      durationMs: 0,
      duplicateMode: "skip",
    });
    expect(imported.summary.added).toBe(1);
    expect(imported.jobs[0].format).toBe("avif");
    expect(imported.jobs[0].imageQuality).toBe(60);
    expect(imported.jobs[0].avifSpeed).toBe(2);
  });

  it("シナリオ 4 & 5: AVIF速度変更の陳腐化・アンマウントbusy解除・実ExportModalのIME/Escape LIFO・テーマ規約", async () => {
    // 4-1. currentAvifSpeed change marks comparison stale + unmount clears busy & ignores late resolve
    const compareBusyEvents: boolean[] = [];
    let resolveLateCompare!: (r: ExportComparisonResultDto_Deserialize) => void;
    let compareCalls = 0;
    const compareFn = vi.fn(() => {
      compareCalls += 1;
      if (compareCalls === 1) return Promise.resolve(makeComparisonResult());
      return new Promise<ExportComparisonResultDto_Deserialize>((res) => {
        resolveLateCompare = res;
      });
    });

    await mountWithDom(
      createElement(ExportCompareView, {
        projectId: "p1",
        projectRevision: 1,
        canvasWidth: 1920,
        canvasHeight: 1080,
        currentAvifSpeed: 6,
        onCompare: compareFn,
        onAdoptCandidate: () => {},
        onBusyChange: (b) => compareBusyEvents.push(b),
      }),
      async ({ container, clickEl, rerender }) => {
        await clickEl(container.requireByTestId("export-compare-toggle"));
        await clickEl(container.requireByTestId("compare-run-btn"));
        expect(container.findByTestId("compare-stale-banner")).toBeNull();

        await rerender(
          createElement(ExportCompareView, {
            projectId: "p1",
            projectRevision: 1,
            canvasWidth: 1920,
            canvasHeight: 1080,
            currentAvifSpeed: 2,
            onCompare: compareFn,
            onAdoptCandidate: () => {},
            onBusyChange: (b) => compareBusyEvents.push(b),
          }),
        );
        expect(container.findByTestId("compare-stale-banner")).not.toBeNull();

        // Start inflight request then unmount
        await clickEl(container.requireByTestId("compare-run-btn"));
        expect(compareBusyEvents[compareBusyEvents.length - 1]).toBe(true);
      },
    );
    expect(compareBusyEvents[compareBusyEvents.length - 1]).toBe(false);
    await act(async () => {
      resolveLateCompare(makeComparisonResult());
    });

    // 4-2. Real static theme hygiene check
    const filesToCheck = [
      "../features/topbar/ExportCompareView.tsx",
      "../features/topbar/MultiProjectBundlePanel.tsx",
      "../features/topbar/ExportModal.tsx",
    ];
    for (const rel of filesToCheck) {
      const src = fs.readFileSync(path.resolve(__dirname, rel), "utf8");
      expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
      expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
      expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
    }

    // 5. Real mounted ExportModal: IME composing Escape ignored -> 1st Escape blurs keeping value -> 2nd Escape closes -> busy disables tabs & ignores Escape
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "IME確認",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const openChanges: boolean[] = [];
    let resolveModalCompare!: (r: ExportComparisonResultDto_Deserialize) => void;
    const modalStudio = buildMockStudio(project, {
      setExportModalOpen: (next) => openChanges.push(next),
      compareImageExportCandidates: () =>
        new Promise<ExportComparisonResultDto_Deserialize>((res) => {
          resolveModalCompare = res;
        }),
    });

    await mountWithDom(
      createElement(ExportModal, {
        studio: modalStudio,
        initialTarget: "photo",
        initialPhotoFormat: "avif",
      }),
      async ({ container, doc, clickEl, setInputValue }) => {
        await clickEl(container.requireByTestId("export-compare-toggle"));
        await clickEl(container.requireByTestId("compare-budget-custom"));
        const kbInput = container.requireByTestId("compare-budget-custom-kb");
        await setInputValue(kbInput, "180");
        kbInput.focus();
        expect(doc.activeElement).toBe(kbInput);

        // IME composing Escape -> ignored (still focused, modal stays open)
        const composingRes = handleStudioPriorityShortcutKeyDown(
          {
            key: "Escape",
            code: "Escape",
            target: kbInput as unknown as EventTarget,
            metaKey: false,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            isComposing: true,
            keyCode: 229,
            preventDefault: () => {},
            stopImmediatePropagation: () => {},
          },
          modalStudio,
        );
        expect(composingRes).toBe(false);
        expect(doc.activeElement).toBe(kbInput);
        expect(openChanges).toEqual([]);

        // Committed Escape #1 -> blurs input & preserves value "180"
        await act(async () => {
          handleStudioPriorityShortcutKeyDown(
            {
              key: "Escape",
              code: "Escape",
              target: kbInput as unknown as EventTarget,
              metaKey: false,
              ctrlKey: false,
              shiftKey: false,
              altKey: false,
              isComposing: false,
              keyCode: 27,
              preventDefault: () => {},
              stopImmediatePropagation: () => {},
            },
            modalStudio,
          );
        });
        expect(doc.activeElement).toBe(doc.body);
        expect(kbInput.value).toBe("180");
        expect(openChanges).toEqual([]);

        // Start compare -> top-level tabs disabled & Escape ignored while busy
        await clickEl(container.requireByTestId("compare-run-btn"));
        expect(container.findByTestId("export-tab-queue")?.disabled).toBe(true);
        await act(async () => {
          handleStudioPriorityShortcutKeyDown(
            {
              key: "Escape",
              code: "Escape",
              target: doc.body as unknown as EventTarget,
              metaKey: false,
              ctrlKey: false,
              shiftKey: false,
              altKey: false,
              isComposing: false,
              keyCode: 27,
              preventDefault: () => {},
              stopImmediatePropagation: () => {},
            },
            modalStudio,
          );
        });
        expect(openChanges).toEqual([]);

        // Resolve compare -> tabs re-enabled -> Escape closes modal
        await act(async () => {
          resolveModalCompare(makeComparisonResult());
        });
        expect(container.findByTestId("export-tab-queue")?.disabled).toBe(false);
        await act(async () => {
          handleStudioPriorityShortcutKeyDown(
            {
              key: "Escape",
              code: "Escape",
              target: doc.body as unknown as EventTarget,
              metaKey: false,
              ctrlKey: false,
              shiftKey: false,
              altKey: false,
              isComposing: false,
              keyCode: 27,
              preventDefault: () => {},
              stopImmediatePropagation: () => {},
            },
            modalStudio,
          );
        });
        expect(openChanges).toEqual([false]);
      },
    );
  });
});
