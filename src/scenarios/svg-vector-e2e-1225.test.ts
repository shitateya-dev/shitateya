import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isSvgVectorPath, isSvgzPath } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import {
  filterLayersForPanel,
  isSvgVectorLayer,
  LayersPanel,
} from "../features/layers/LayersPanel";
import { layerGroupActions } from "../features/layers/layerGroupStore";
import { classifyPhotoError } from "../features/photo/photoErrorDiagnostics";
import { MediaPool } from "../features/timeline/MediaPool";
import type {
  LayerDto_Serialize,
  MediaAssetDto_Serialize,
  ProjectSnapshotDto_Serialize,
} from "../generated/bindings";

const REPO_ROOT = process.cwd();

// ---------------------------------------------------------------------------
// Minimal React 19 createRoot + StrictMode DOM harness
// ---------------------------------------------------------------------------
interface ListenerEntry {
  fn: (ev: unknown) => void;
  capture: boolean;
}

class TestNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: TestDocument | null;
  parentNode: TestNode | null = null;
  childNodes: TestNode[] = [];
  private listeners = new Map<string, ListenerEntry[]>();

  constructor(nodeType: number, nodeName: string, doc: TestDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }
  get firstChild(): TestNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): TestNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): TestNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  get previousSibling(): TestNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }
  appendChild<T extends TestNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild<T extends TestNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  insertBefore<T extends TestNode>(child: T, ref: TestNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  contains(node: TestNode | null): boolean {
    let cur: TestNode | null = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(type: string, fn: (ev: unknown) => void, opt?: boolean | { capture?: boolean }) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const arr = this.listeners.get(type) ?? [];
    arr.push({ fn, capture });
    this.listeners.set(type, arr);
  }
  removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | { capture?: boolean },
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(
      type,
      arr.filter((e) => !(e.fn === fn && e.capture === capture)),
    );
  }
  dispatchEvent(ev: {
    type: string;
    target?: unknown;
    currentTarget?: unknown;
    bubbles?: boolean;
  }): boolean {
    if (!ev.target) ev.target = this;
    const path: TestNode[] = [];
    let cur: TestNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    for (let i = path.length - 1; i >= 0; i--) {
      const node = path[i];
      ev.currentTarget = node;
      for (const e of [...(node.listeners.get(ev.type) ?? [])]) {
        if (e.capture) e.fn(ev);
      }
    }
    for (let i = 0; i < path.length; i++) {
      const node = path[i];
      ev.currentTarget = node;
      for (const e of [...(node.listeners.get(ev.type) ?? [])]) {
        if (!e.capture) e.fn(ev);
      }
      if (!ev.bubbles && i === 0) break;
    }
    return true;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(val: string) {
    this.childNodes = [];
    if (val) {
      this.appendChild(new TestText(val, this.ownerDocument));
    }
  }
}

class TestText extends TestNode {
  data: string;
  constructor(data: string, doc: TestDocument | null) {
    super(3, "#text", doc);
    this.data = data;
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
  set nodeValue(val: string | null) {
    this.data = val ?? "";
  }
}

class TestComment extends TestNode {
  data: string;
  constructor(data: string, doc: TestDocument | null) {
    super(8, "#comment", doc);
    this.data = data;
  }
  override get textContent(): string {
    return "";
  }
}

class TestElement extends TestNode {
  tagName: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  disabled = false;
  checked = false;
  files: File[] = [];

  constructor(tag: string, doc: TestDocument | null) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
  }
  setAttribute(name: string, val: string) {
    const s = String(val);
    this.attributes.set(name, s);
    if (name === "value") this.value = s;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(v: string) {
    this.attributes.set("class", v);
  }
  get title(): string {
    return this.attributes.get("title") ?? "";
  }
  set title(v: string) {
    this.attributes.set("title", v);
  }
  get type(): string {
    return this.attributes.get("type") ?? "";
  }
  set type(v: string) {
    this.attributes.set("type", v);
  }
  get accept(): string {
    return this.attributes.get("accept") ?? "";
  }
  set accept(v: string) {
    this.attributes.set("accept", v);
  }
  get options(): TestElement[] {
    return this.querySelectorAll("option");
  }
  get selected(): boolean {
    return this.hasAttribute("selected");
  }
  set selected(v: boolean) {
    if (v) this.setAttribute("selected", "");
    else this.removeAttribute("selected");
  }
  focus() {}
  blur() {}
  click() {
    this.dispatchEvent({ type: "click", bubbles: true });
  }
  getBoundingClientRect() {
    return { x: 0, y: 0, top: 0, left: 0, right: 240, bottom: 36, width: 240, height: 36 };
  }
  querySelectorAll(selector: string): TestElement[] {
    const matches: TestElement[] = [];
    const visit = (node: TestNode) => {
      if (node instanceof TestElement && matchesSimpleSelector(node, selector)) {
        matches.push(node);
      }
      for (const child of node.childNodes) visit(child);
    };
    for (const child of this.childNodes) visit(child);
    return matches;
  }
  querySelector(selector: string): TestElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector: string): TestElement | null {
    let cur: TestNode | null = this;
    while (cur) {
      if (cur instanceof TestElement && matchesSimpleSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
}

function matchesSimpleSelector(el: TestElement, selector: string): boolean {
  const trimmed = selector.trim();
  const attrRe = /^([a-zA-Z0-9_-]*)(?:\[([a-zA-Z0-9_-]+)(?:(=|\^=)"([^"]*)")?\])+$/;
  if (trimmed.includes("[")) {
    const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(trimmed);
    if (tagMatch && el.tagName !== tagMatch[1].toUpperCase()) return false;
    const allAttrs = [...trimmed.matchAll(/\[([a-zA-Z0-9_-]+)(?:(=|\^=)"([^"]*)")?\]/g)];
    if (allAttrs.length === 0 && !attrRe.test(trimmed)) return false;
    return allAttrs.every((m) => {
      const val = el.getAttribute(m[1]);
      if (val === null) return false;
      if (!m[2]) return true;
      if (m[2] === "=") return val === m[3];
      if (m[2] === "^=") return val.startsWith(m[3] ?? "");
      return false;
    });
  }
  return el.tagName === trimmed.toUpperCase();
}

class TestDocument extends TestNode {
  documentElement: TestElement;
  head: TestElement;
  body: TestElement;
  activeElement: TestElement | null = null;
  defaultView: unknown = null;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new TestElement("html", this);
    this.head = new TestElement("head", this);
    this.body = new TestElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string): TestElement {
    return new TestElement(tag, this);
  }
  createElementNS(_ns: string, tag: string): TestElement {
    return new TestElement(tag, this);
  }
  createTextNode(text: string): TestText {
    return new TestText(text, this);
  }
  createComment(text: string): TestComment {
    return new TestComment(text, this);
  }
  getElementById(id: string): TestElement | null {
    return this.body.querySelector(`[id="${id}"]`);
  }
}

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    key(i: number) {
      return [...map.keys()][i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, String(v));
    },
  };
}

function makeLayer(
  overrides: Partial<LayerDto_Serialize> & { id: string; name: string },
): LayerDto_Serialize {
  return {
    kind: "image",
    sourcePath: "/assets/brand-logo.svg",
    visible: true,
    opacity: 1,
    blendMode: "normal",
    locked: false,
    transform: {
      offsetX: 0,
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
      rotationDeg: 0,
      flipX: false,
      flipY: false,
    },
    effects: [],
    adjustment: null,
    textSpec: null,
    shapeSpec: null,
    fillHex: null,
    brushStrokes: [],
    model3dSpec: null,
    ...overrides,
  } as unknown as LayerDto_Serialize;
}

function makeAsset(
  overrides: Partial<MediaAssetDto_Serialize> & { id: string; name: string; path: string },
): MediaAssetDto_Serialize {
  return {
    kind: "image",
    width: 64,
    height: 64,
    durationMs: 5000,
    fps: null,
    waveformPeaks: [],
    fileSizeBytes: 512,
    thumbnailUri: null,
    ...overrides,
  } as unknown as MediaAssetDto_Serialize;
}

function makeStudioStub(project: ProjectSnapshotDto_Serialize): StudioStateController {
  const asyncNoop = vi.fn(async () => {});
  return {
    clientMode: "browser",
    density: "desktop",
    project,
    mediaAssets: project.mediaPool,
    mediaPool: project.mediaPool.map((a) => ({
      id: a.id,
      name: a.name,
      sourcePath: a.path,
      kind: a.kind === "image" ? "photo" : a.kind === "psd" ? "composite" : a.kind,
      durationMs: a.durationMs ?? 5000,
      resolution: a.width && a.height ? `${a.width}×${a.height}` : undefined,
      thumbnailUri: a.thumbnailUri ?? undefined,
    })),
    mediaThumbUrls: new Map<string, string>(),
    loadedImages: new Map<string, HTMLImageElement>(),
    selectedLayerId: project.layers[0]?.id ?? null,
    setSelectedLayerId: vi.fn(),
    updateLayer: asyncNoop,
    removeLayer: asyncNoop,
    duplicateLayer: asyncNoop,
    reorderLayers: asyncNoop,
    addLayerOfKind: asyncNoop,
    addTextLayer: vi.fn(async () => null),
    addShapeLayer: vi.fn(async () => null),
    addImageViaDialog: asyncNoop,
    addImageFromFile: asyncNoop,
    addMediaAssetsViaDialog: asyncNoop,
    addMediaAssetsFromFiles: asyncNoop,
    removeMediaAsset: asyncNoop,
    addMediaItemToTimeline: asyncNoop,
    appendMediaClipsToTimeline: asyncNoop,
    importPsdFromFile: asyncNoop,
    importPsdViaDialog: asyncNoop,
    timeline: { tracks: [] },
    selectedClipId: null,
    selectedTrackId: null,
  } as unknown as StudioStateController;
}

describe("Issue #1225 Part 2: 非破壊 SVG ベクター取り込み・識別表示・エラー診断シナリオ", () => {
  let doc: TestDocument;
  let container: TestElement;
  let root: Root | null = null;
  let prevGlobals: Record<string, unknown>;

  beforeEach(() => {
    doc = new TestDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);
    const storage = makeMemoryStorage();
    class HTMLIFrameElementStub {}
    class HTMLInputElementStub extends TestElement {}
    class SVGElementStub extends TestElement {}
    const win = {
      document: doc,
      innerWidth: 1280,
      innerHeight: 800,
      localStorage: storage,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      HTMLElement: TestElement,
      HTMLIFrameElement: HTMLIFrameElementStub,
      HTMLInputElement: HTMLInputElementStub,
      SVGElement: SVGElementStub,
      Element: TestElement,
      Node: TestNode,
      Event: class Event {
        type: string;
        bubbles: boolean;
        constructor(type: string, opts?: { bubbles?: boolean }) {
          this.type = type;
          this.bubbles = Boolean(opts?.bubbles);
        }
      },
      KeyboardEvent: class KeyboardEvent {},
      MouseEvent: class MouseEvent {},
    };
    doc.defaultView = win;
    prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      localStorage: globalThis.localStorage,
      HTMLElement: globalThis.HTMLElement,
      HTMLIFrameElement: (globalThis as Record<string, unknown>).HTMLIFrameElement,
      HTMLInputElement: (globalThis as Record<string, unknown>).HTMLInputElement,
      SVGElement: (globalThis as Record<string, unknown>).SVGElement,
      Element: globalThis.Element,
      Node: globalThis.Node,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
    };
    Object.assign(globalThis, {
      window: win,
      document: doc,
      localStorage: storage,
      HTMLElement: TestElement,
      HTMLIFrameElement: HTMLIFrameElementStub,
      HTMLInputElement: HTMLInputElementStub,
      SVGElement: SVGElementStub,
      Element: TestElement,
      Node: TestNode,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    layerGroupActions.resetLayerGroupStore("proj_svg");
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    Object.assign(globalThis, prevGlobals);
  });

  it("SVG 拡張子判定ヘルパーが .svg / .SVG を受理し .svgz・.png を拒否する", () => {
    expect(isSvgVectorPath("brand-logo.svg")).toBe(true);
    expect(isSvgVectorPath("/assets/BRAND-MARK.SVG")).toBe(true);
    expect(isSvgVectorPath("local://icon.svg?v=2#mark")).toBe(true);
    expect(isSvgVectorPath("archive.svgz")).toBe(false);
    expect(isSvgVectorPath("photo.png")).toBe(false);
    expect(isSvgVectorPath("svg.png")).toBe(false);
    expect(isSvgVectorPath(null)).toBe(false);
    expect(isSvgzPath("archive.svgz")).toBe(true);
    expect(isSvgzPath("ARCHIVE.SVGZ?x=1")).toBe(true);
    expect(isSvgzPath("logo.svg")).toBe(false);
  });

  it("LayersPanel と MediaPool が .svg / .SVG にベクターバッジを表示し、.png / .svgz を誤表示しない", async () => {
    const layers = [
      makeLayer({ id: "l_svg", name: "brand-logo", sourcePath: "/assets/brand-logo.svg" }),
      makeLayer({ id: "l_upper", name: "BRAND-MARK", sourcePath: "/assets/BRAND-MARK.SVG" }),
      makeLayer({ id: "l_png", name: "photo", sourcePath: "/assets/photo.png" }),
      makeLayer({ id: "l_svgz", name: "compressed.svgz", sourcePath: "/assets/compressed.svgz" }),
    ];
    const mediaPool = [
      makeAsset({ id: "a_svg", name: "brand-logo.svg", path: "/assets/brand-logo.svg" }),
      makeAsset({ id: "a_upper", name: "BRAND-MARK.SVG", path: "/assets/BRAND-MARK.SVG" }),
      makeAsset({ id: "a_png", name: "photo.png", path: "/assets/photo.png" }),
      makeAsset({ id: "a_svgz", name: "compressed.svgz", path: "/assets/compressed.svgz" }),
    ];
    const project = {
      id: "proj_svg",
      name: "SVG Demo",
      canvas: { width: 800, height: 800, fps: 30, backgroundHex: "#00000000" },
      layers,
      mediaPool,
      revision: 1,
    } as unknown as ProjectSnapshotDto_Serialize;
    const studio = makeStudioStub(project);

    root = createRoot(container as unknown as HTMLElement);
    await act(async () => {
      root?.render(
        createElement(
          StrictMode,
          null,
          createElement(LayersPanel, { studio }),
          createElement(MediaPool, { studio }),
        ),
      );
    });

    // LayersPanel SVG badges
    expect(container.querySelector('[data-layer-svg-badge="l_svg"]')?.textContent).toBe("SVG");
    expect(container.querySelector('[data-layer-svg-badge="l_svg"]')?.title).toContain(
      "非破壊再描画",
    );
    expect(container.querySelector('[data-layer-svg-badge="l_upper"]')?.textContent).toBe("SVG");
    expect(container.querySelector('[data-layer-svg-badge="l_png"]')).toBeNull();
    expect(container.querySelector('[data-layer-svg-badge="l_svgz"]')).toBeNull();

    // MediaPool SVG badges + explicit .svg accept attribute
    expect(container.querySelector('[data-testid="media-svg-badge-a_svg"]')?.textContent).toBe(
      "SVG",
    );
    expect(container.querySelector('[data-testid="media-svg-badge-a_upper"]')?.textContent).toBe(
      "SVG",
    );
    expect(container.querySelector('[data-testid="media-svg-badge-a_png"]')).toBeNull();
    expect(container.querySelector('[data-testid="media-svg-badge-a_svgz"]')).toBeNull();

    const fileInputs = container.querySelectorAll('input[type="file"][accept]');
    const mediaInput = fileInputs.find((el) => el.getAttribute("accept")?.includes("image/*"));
    expect(mediaInput).toBeDefined();
    expect(mediaInput?.getAttribute("accept")).toContain(".svg");

    // Mixed search filtering for SVG / ベクター / vector excludes .png and .svgz
    expect(isSvgVectorLayer(layers[0])).toBe(true);
    expect(isSvgVectorLayer(layers[1])).toBe(true);
    expect(isSvgVectorLayer(layers[2])).toBe(false);
    expect(isSvgVectorLayer(layers[3])).toBe(false);
    for (const q of ["SVG", "ベクター", "vector"]) {
      const matched = filterLayersForPanel(layers, q, "all").map((l) => l.id);
      expect(matched).toEqual(["l_svg", "l_upper"]);
    }
  });

  it("TopBar・useStudioState・MultiTrackTimeline が .svg を正式に受理し、失敗時は addLayer とキャッシュ登録を中断する", () => {
    const topBarSrc = readFileSync(resolve(REPO_ROOT, "src/features/topbar/TopBar.tsx"), "utf8");
    expect(topBarSrc).toContain('accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg"');

    const studioStateSrc = readFileSync(resolve(REPO_ROOT, "src/app/useStudioState.ts"), "utf8");
    // Dialog filters include "svg"
    expect(studioStateSrc).toMatch(/extensions:\s*\["png",\s*"jpg",\s*"jpeg",\s*"webp",\s*"svg"\]/);
    expect(studioStateSrc).toMatch(/"avif",\s*\n\s*"svg"/);
    // addImageViaDialog no longer swallows addMediaAssets failures
    const dialogBlock = studioStateSrc.slice(
      studioStateSrc.indexOf("const addImageViaDialog = "),
      studioStateSrc.indexOf("const addLayerOfKind = "),
    );
    expect(dialogBlock).not.toContain(".catch(() => {})");
    expect(dialogBlock).toMatch(/if\s*\(!mediaRes\)\s*\{\s*return;\s*\}/);

    // addImageFromFile validates via addMediaAssets BEFORE FileReader / registerBrowserImage
    const fileBlock = studioStateSrc.slice(
      studioStateSrc.indexOf("const addImageFromFile = "),
      studioStateSrc.indexOf("const addImageFromDataUrl = "),
    );
    const addMediaIdx = fileBlock.indexOf("client.addMediaAssets(");
    const registerIdx = fileBlock.indexOf("registerBrowserImage(");
    const addLayerIdx = fileBlock.indexOf("client.addLayer(");
    expect(addMediaIdx).toBeGreaterThan(-1);
    expect(fileBlock).toMatch(/if\s*\(!mediaRes\)\s*\{\s*return;\s*\}/);
    expect(registerIdx).toBeGreaterThan(addMediaIdx);
    expect(addLayerIdx).toBeGreaterThan(addMediaIdx);

    const timelineSrc = readFileSync(
      resolve(REPO_ROOT, "src/features/timeline/MultiTrackTimeline.tsx"),
      "utf8",
    );
    expect(timelineSrc).toContain(
      '["png", "jpg", "jpeg", "webp", "avif", "bmp", "tif", "tiff", "psd", "svg"].includes(ext)',
    );
  });

  it("photoErrorDiagnostics が .svg パス抽出と SVG 検証拒否の corrupt_or_missing_asset 分類を行う", () => {
    const diagInvalidInput = classifyPhotoError(
      {
        code: "invalid_input",
        message: "SVG を読み込めませんでした '/tmp/evil.svg': <script> 要素は許可されていません",
      },
      "export",
    );
    expect(diagInvalidInput.category).toBe("corrupt_or_missing_asset");
    expect(diagInvalidInput.assetPath).toBe("/tmp/evil.svg");

    const diagPlain = classifyPhotoError(
      "Failed to decode SVG thumbnail '/assets/broken.SVG': 圧縮形式の SVGZ（gzip）は非対応です",
      "preview",
    );
    expect(diagPlain.category).toBe("corrupt_or_missing_asset");
    expect(diagPlain.assetPath).toBe("/assets/broken.SVG");

    const diagMissing = classifyPhotoError(
      { code: "not_found", message: "画像ファイル '/assets/logo.svg' が見つかりません" },
      "export",
    );
    expect(diagMissing.category).toBe("corrupt_or_missing_asset");
    expect(diagMissing.assetPath).toBe("/assets/logo.svg");
  });
});
