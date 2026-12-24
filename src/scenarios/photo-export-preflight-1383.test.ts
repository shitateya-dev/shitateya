import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { PhotoExportPreflightStudioPanel } from "../features/photo/PhotoExportPreflightStudioPanel";
import {
  buildFormatComparisonSvg,
  buildSharpenEdgeProfileSvg,
  createDefaultPreflightConfig,
  EXPORT_SAMPLE_PRESETS,
  evaluatePhotoExportPreflight,
  exportPreflightCsv,
  exportPreflightJson,
  exportPreflightMarkdown,
  exportPreflightSvg,
  importPreflightPackJson,
  PACK_MAX_UTF8_BYTES,
  PACK_SCAN_LIMITS,
  PHOTO_EXPORT_FORMAT,
  PHOTO_EXPORT_SCHEMA_VERSION,
  STORAGE_MAX_UTF8_BYTES,
  sanitizeCsvCell,
  sanitizeMarkdownText,
  scanAndParseStrictJson,
  stripLocalPathsSinglePass,
  utf8ByteLength,
  validatePreflightConfigStrict,
} from "../features/photo/photoExportPreflightEngine";
import {
  __resetPreflightStoreForTests,
  clearScopeQuarantine,
  clearTopLevelCorruption,
  commitPreflightConfig,
  encodePreflightScopeKey,
  getPreflightSnapshot,
  hydratePreflightFromStorage,
  PREFLIGHT_HISTORY_LIMIT,
  PREFLIGHT_QUARANTINE_KEY,
  PREFLIGHT_STORAGE_KEY,
  redoPreflightConfig,
  undoPreflightConfig,
} from "../features/photo/photoExportPreflightStore";

const REPO_ROOT = process.cwd();

// ---------------------------------------------------------------------------
// Minimal React 19 createRoot + <StrictMode> + act DOM harness (zero deps)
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
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(this.ownerDocument.createTextNode(String(v)));
    }
  }
  appendChild<T extends TestNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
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
  removeChild<T extends TestNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  contains(target: TestNode | null): boolean {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: boolean | { capture?: boolean },
  ) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: boolean | { capture?: boolean },
  ) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((e) => !(e.fn === fn && e.capture === capture)),
    );
  }
  dispatchEvent(rawEv: Record<string, unknown>): boolean {
    let stopped = false;
    let immediateStopped = false;
    const ev: Record<string, unknown> = {
      bubbles: false,
      cancelable: false,
      defaultPrevented: false,
      target: this,
      currentTarget: this,
      ...rawEv,
      preventDefault() {
        ev.defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      stopImmediatePropagation() {
        stopped = true;
        immediateStopped = true;
      },
    };
    const path: TestNode[] = [];
    let cur: TestNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    for (let i = path.length - 1; i >= 0 && !stopped; i -= 1) {
      ev.currentTarget = path[i];
      for (const l of [...(path[i].listeners.get(String(ev.type)) ?? [])]) {
        if (l.capture && !immediateStopped) l.fn(ev);
      }
    }
    for (let i = 0; i < path.length && !stopped; i += 1) {
      ev.currentTarget = path[i];
      for (const l of [...(path[i].listeners.get(String(ev.type)) ?? [])]) {
        if (!l.capture && !immediateStopped) l.fn(ev);
      }
      if (!ev.bubbles && i === 0) break;
    }
    return !ev.defaultPrevented;
  }
}

class TestText extends TestNode {
  data: string;
  constructor(text: string, doc: TestDocument) {
    super(3, "#text", doc);
    this.data = text;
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

class TestElement extends TestNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  files: File[] = [];
  href = "";
  download = "";
  selected = false;
  get options(): TestElement[] {
    return this.querySelectorAll("option");
  }
  constructor(tag: string, doc: TestDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }
  setAttribute(name: string, val: string) {
    this.attributes.set(name, String(val));
    if (name === "value") this.value = String(val);
    if (name === "disabled") this.disabled = true;
    if (name === "href") this.href = String(val);
    if (name === "download") this.download = String(val);
  }
  setAttributeNS(_ns: string | null, name: string, val: string) {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  click() {
    if (this.disabled) return;
    this.ownerDocument?.onClickHook?.(this);
    this.dispatchEvent({ type: "click", bubbles: true, cancelable: true });
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur() {
    this.dispatchEvent({ type: "blur", bubbles: false });
  }
  querySelectorAll(selector: string): TestElement[] {
    const out: TestElement[] = [];
    const match = (el: TestElement): boolean => {
      const attrMatch = selector.match(/^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/);
      if (attrMatch) return el.getAttribute(attrMatch[1]) === attrMatch[2];
      const attrExists = selector.match(/^\[([a-zA-Z0-9_-]+)\]$/);
      if (attrExists) return el.hasAttribute(attrExists[1]);
      return el.tagName === selector.toUpperCase();
    };
    const walk = (node: TestNode) => {
      for (const ch of node.childNodes) {
        if (ch instanceof TestElement) {
          if (match(ch)) out.push(ch);
          walk(ch);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): TestElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class TestDocument extends TestNode {
  body: TestElement;
  documentElement: TestElement;
  activeElement: TestElement | null = null;
  defaultView: unknown = null;
  onClickHook: ((el: TestElement) => void) | null = null;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new TestElement("html", this);
    this.body = new TestElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string): TestElement {
    return new TestElement(tag, this);
  }
  createElementNS(ns: string, tag: string): TestElement {
    return new TestElement(tag, this, ns);
  }
  createTextNode(text: string): TestText {
    return new TestText(text, this);
  }
  createEvent(_name: string) {
    return { initEvent() {} };
  }
}

interface MemoryStorage extends Storage {
  data: Map<string, string>;
  setCalls: number;
  removeCalls: number;
}

function createMemoryStorage(): MemoryStorage {
  const data = new Map<string, string>();
  const storage: MemoryStorage = {
    data,
    setCalls: 0,
    removeCalls: 0,
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? (data.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      storage.removeCalls += 1;
      data.delete(key);
    },
    setItem(key: string, value: string) {
      storage.setCalls += 1;
      data.set(key, String(value));
    },
  };
  return storage;
}

function setGlobalStorage(storage: Storage | undefined) {
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
}

function setupDomHarness() {
  const doc = new TestDocument();
  const win = {
    document: doc,
    HTMLElement: TestElement,
    Element: TestElement,
    Node: TestNode,
    ShadowRoot: class {},
    HTMLIFrameElement: class {},
    HTMLInputElement: TestElement,
    HTMLSelectElement: TestElement,
    HTMLButtonElement: TestElement,
    localStorage: globalThis.localStorage,
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
  };
  doc.defaultView = win;
  const g = globalThis as Record<string, unknown>;
  const saved = {
    window: g.window,
    document: g.document,
    HTMLElement: g.HTMLElement,
    Element: g.Element,
    Node: g.Node,
    ShadowRoot: g.ShadowRoot,
    IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
  };
  g.window = win;
  g.document = doc;
  g.HTMLElement = TestElement;
  g.Element = TestElement;
  g.Node = TestNode;
  g.ShadowRoot = win.ShadowRoot;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  let root: Root | null = createRoot(container as unknown as Element);

  return {
    doc,
    container,
    render(el: ReturnType<typeof createElement>) {
      act(() => {
        root?.render(createElement(StrictMode, null, el));
      });
    },
    cleanup() {
      act(() => {
        root?.unmount();
      });
      root = null;
      g.window = saved.window;
      g.document = saved.document;
      g.HTMLElement = saved.HTMLElement;
      g.Element = saved.Element;
      g.Node = saved.Node;
      g.ShadowRoot = saved.ShadowRoot;
      g.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT;
    },
  };
}

function getReactProps(el: TestElement): Record<string, unknown> {
  const rec = el as unknown as Record<string, unknown>;
  const key = Object.keys(rec).find((k) => k.startsWith("__reactProps$"));
  return key ? (rec[key] as Record<string, unknown>) : {};
}

function fireReactKeyDown(el: TestElement, init: Record<string, unknown>) {
  const fn = getReactProps(el).onKeyDown as ((ev: Record<string, unknown>) => void) | undefined;
  let prevented = false;
  fn?.({
    currentTarget: el,
    target: el,
    nativeEvent: {
      isComposing: false,
      keyCode: 0,
      ...(init.nativeEvent as Record<string, unknown>),
    },
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    key: "Enter",
    ...init,
    preventDefault() {
      prevented = true;
    },
  });
  return prevented;
}

function fireReactClick(el: TestElement) {
  const fn = getReactProps(el).onClick as ((ev: Record<string, unknown>) => void) | undefined;
  fn?.({ currentTarget: el, target: el, preventDefault() {} });
}

function fireReactChange(el: TestElement, value: string) {
  el.value = value;
  const fn = getReactProps(el).onChange as ((ev: Record<string, unknown>) => void) | undefined;
  fn?.({ currentTarget: el, target: el });
}

function fireReactKeyUp(el: TestElement) {
  const fn = getReactProps(el).onKeyUp as ((ev: Record<string, unknown>) => void) | undefined;
  fn?.({ currentTarget: el, target: el });
}

function assertCleanSvgString(svg: string) {
  expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
  expect(svg.endsWith("</svg>")).toBe(true);
  const forbidden = [
    "var(",
    "url(",
    "<clipPath",
    "<script",
    "<foreignObject",
    "<image",
    "<feImage",
    "<use",
    "<style",
    "<animate",
    "<set",
    "<metadata",
    "href=",
    "xlink:href=",
    "src=",
    "formaction=",
    "style=",
    "javascript:",
    "vbscript:",
    "data:",
    "<!DOCTYPE",
    "<!ENTITY",
  ];
  const lower = svg.toLowerCase();
  for (const tok of forbidden) {
    expect(lower.includes(tok.toLowerCase()), `Forbidden SVG token: ${tok}`).toBe(false);
  }
  expect(/\bon[a-z]+\s*=/i.test(svg)).toBe(false);
  expect(
    /(j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t|v\s*b\s*s\s*c\s*r\s*i\s*p\s*t|d\s*a\s*t\s*a)\s*:/i.test(
      svg,
    ),
  ).toBe(false);
  expect(/\b(var|url)\s*\(/i.test(svg)).toBe(false);
  for (let i = 0; i < svg.length; i += 1) {
    const c = svg.charCodeAt(i);
    const bad =
      c <= 0x08 ||
      c === 0x0b ||
      c === 0x0c ||
      (c >= 0x0e && c <= 0x1f) ||
      (c >= 0x7f && c <= 0x9f) ||
      c === 0xfffe ||
      c === 0xffff;
    expect(bad, `Invalid XML char code 0x${c.toString(16)}`).toBe(false);
  }
}

// ---------------------------------------------------------------------------
// Tests S1 - S7
// ---------------------------------------------------------------------------

describe("PhotoExportPreflightStudio (Issue #1383)", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = createMemoryStorage();
    setGlobalStorage(storage);
    __resetPreflightStoreForTests(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    __resetPreflightStoreForTests(false);
  });

  it("S1/S2: 6 種プロ見本の確定合否・USM ハロ単調性・4 形式容量順序・品質/ビット深度単調性", () => {
    for (const preset of EXPORT_SAMPLE_PRESETS) {
      const res = evaluatePhotoExportPreflight(preset.config);
      expect(res.status, preset.id).toBe(preset.expectedStatus);
      expect(res.edgeProfile).toHaveLength(21);
      expect(res.formatEstimates).toHaveLength(4);
    }

    // USM halo monotonicity (threshold=0 strictly increasing, amount=0 strictly 0.0%)
    const base = createDefaultPreflightConfig();
    const zeroHalo = evaluatePhotoExportPreflight({
      ...base,
      usmAmountPct: 0,
      usmThreshold: 0,
    });
    expect(zeroHalo.haloOvershootPct).toBe(0);
    expect(zeroHalo.highlightClipPct).toBe(0);

    const amounts = [0, 50, 100, 200, 350, 500];
    const halos = amounts.map(
      (usmAmountPct) =>
        evaluatePhotoExportPreflight({ ...base, usmAmountPct, usmRadiusPx: 1.5, usmThreshold: 0 })
          .haloOvershootPct,
    );
    for (let i = 1; i < halos.length; i += 1) {
      expect(halos[i]).toBeGreaterThan(halos[i - 1]);
    }

    // With threshold > 0, non-decreasing guaranteed
    const halosThr = amounts.map(
      (usmAmountPct) =>
        evaluatePhotoExportPreflight({ ...base, usmAmountPct, usmRadiusPx: 1.5, usmThreshold: 12 })
          .haloOvershootPct,
    );
    for (let i = 1; i < halosThr.length; i += 1) {
      expect(halosThr[i]).toBeGreaterThanOrEqual(halosThr[i - 1]);
    }

    // Format relative efficiency: avif < webp < jpeg < png strictly
    const getByFmt = (res: ReturnType<typeof evaluatePhotoExportPreflight>, fmt: string) =>
      res.formatEstimates.find((f) => f.format === fmt)?.estimatedBytes ?? 0;
    const defRes = evaluatePhotoExportPreflight(base);
    expect(getByFmt(defRes, "avif")).toBeLessThan(getByFmt(defRes, "webp"));
    expect(getByFmt(defRes, "webp")).toBeLessThan(getByFmt(defRes, "jpeg"));
    expect(getByFmt(defRes, "jpeg")).toBeLessThan(getByFmt(defRes, "png"));

    // Quality monotonicity across [10, 30, 60, 85, 100]
    const quals = [10, 30, 60, 85, 100];
    for (const fmt of ["avif", "webp", "jpeg", "png"] as const) {
      const sizes = quals.map((qualityPct) =>
        getByFmt(evaluatePhotoExportPreflight({ ...base, qualityPct }), fmt),
      );
      for (let i = 1; i < sizes.length; i += 1) {
        expect(sizes[i]).toBeGreaterThan(sizes[i - 1]);
      }
    }

    // 16-bit strictly larger than 8-bit
    const res8 = evaluatePhotoExportPreflight({ ...base, bitDepth: 8 });
    const res16 = evaluatePhotoExportPreflight({ ...base, bitDepth: 16 });
    expect(res16.selectedFormatEstimate.estimatedBytes).toBeGreaterThan(
      res8.selectedFormatEstimate.estimatedBytes,
    );

    // 16-bit JPEG triggers warn
    const jpeg16 = evaluatePhotoExportPreflight({
      ...base,
      exportFormat: "jpeg",
      bitDepth: 16,
    });
    expect(jpeg16.findings.some((f) => f.code === "FORMAT_16BIT_QUANT_WARN")).toBe(true);

    // Nyquist aliasing warn on aggressive downscale + high radius sharpen
    const alias = evaluatePhotoExportPreflight({
      ...base,
      sourceWidthPx: 4000,
      sourceHeightPx: 4000,
      targetWidthPx: 600,
      targetHeightPx: 600,
      usmAmountPct: 60,
      usmRadiusPx: 2.0,
    });
    expect(alias.nyquistAliasRisk).toBe(true);
    expect(alias.findings.some((f) => f.code === "NYQUIST_ALIAS_WARN")).toBe(true);

    // Independent fail conditions
    expect(
      evaluatePhotoExportPreflight({ ...base, targetColorSpace: "adobe_rgb" }).findings.some(
        (f) => f.code === "COLOR_ADOBE_WEB_FAIL",
      ),
    ).toBe(true);
    expect(
      evaluatePhotoExportPreflight({
        ...base,
        targetColorSpace: "display_p3",
        embedIccProfile: false,
      }).findings.some((f) => f.code === "ICC_MISSING_WIDE_FAIL"),
    ).toBe(true);
    expect(
      evaluatePhotoExportPreflight({ ...base, stripGps: false }).findings.some(
        (f) => f.code === "META_GPS_LEAK_FAIL",
      ),
    ).toBe(true);
    expect(validatePreflightConfigStrict({ ...base, sourceWidthPx: 10 }).ok).toBe(false);
    expect(validatePreflightConfigStrict({ ...base, usmAmountPct: 501 }).ok).toBe(false);
    expect(validatePreflightConfigStrict({ ...base, jobLabel: "bad\nline" }).ok).toBe(false);
  });

  it("S3: 2 種リアルタイム SVG・4 形式出力と多層サニタイズ（CSV/Markdown/SVG/パス除去）", () => {
    const poisoned = evaluatePhotoExportPreflight({
      ...createDefaultPreflightConfig(),
      jobLabel:
        "file:///Users/alice/secret.psd =1+1 <script>alert(1)</script> https://example.com/v1.0",
    });
    const svgPoisoned = evaluatePhotoExportPreflight({
      ...createDefaultPreflightConfig(),
      jobLabel:
        "x onload=1 javascript:alert(1) var(--a) url(#b) href=c src=e formaction=f style=d data:text/html",
    });

    const edgeSvg = buildSharpenEdgeProfileSvg(poisoned);
    const barSvg = buildFormatComparisonSvg(poisoned);
    const fullSvg = exportPreflightSvg(poisoned);
    const attrSvg = exportPreflightSvg(svgPoisoned);
    assertCleanSvgString(edgeSvg);
    assertCleanSvgString(barSvg);
    assertCleanSvgString(fullSvg);
    assertCleanSvgString(attrSvg);
    expect(fullSvg).not.toContain("/Users/alice");

    // Local path single-pass keeps https?://, v1.0, 1/2
    const stripped = stripLocalPathsSinglePass(
      "ok https://example.com/a v1.0 1/2 file:///Users/bob/x.png /home/bob/y.jpg C:\\Users\\bob\\z.png \\\\srv\\share\\f.png",
    );
    expect(stripped).toContain("https://example.com/a");
    expect(stripped).toContain("v1.0");
    expect(stripped).toContain("1/2");
    expect(stripped).not.toContain("/Users/bob");
    expect(stripped).not.toContain("/home/bob");
    expect(stripped).not.toContain("C:\\Users\\bob");
    expect(stripped).not.toContain("\\\\srv\\share");

    // CSV: single BOM, path strip -> formula neutralize, 0x0020/0x2060 skip, \t/\r/\n NOT skipped, pure neg exempt
    const csv = exportPreflightCsv(poisoned);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.startsWith("\uFEFF\uFEFF")).toBe(false);
    expect(sanitizeCsvCell("-12.34")).toBe("-12.34");
    expect(sanitizeCsvCell(" -12.34")).toBe("' -12.34");
    expect(sanitizeCsvCell("\u2060=1+1")).toBe("'\u2060=1+1");
    expect(sanitizeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(sanitizeCsvCell("\r=1+1")).toBe('"\'\\r=1+1"'.replace("\\r", "\r"));
    expect(sanitizeCsvCell("\n+1")).toBe('"\'\n+1"');
    expect(sanitizeCsvCell("-1+1")).toBe("'-1+1");

    // Markdown: entity decode + 0x2060..0x2069 strip + re-path strip + scheme & fence neutralize + fail-closed
    const mdRaw =
      "&#102;&#105;&#108;&#101;&#58;//Users/x/a.png java\tscript:alert(1) ```js\ncode\n``` | col | <b>x</b> \u2066hi";
    const mdSafe = sanitizeMarkdownText(mdRaw);
    expect(mdSafe).not.toContain("/Users/x/a.png");
    expect(mdSafe).not.toContain("```");
    expect(mdSafe).not.toContain("<b>");
    expect(mdSafe).toContain("\\|");
    expect(mdSafe).not.toContain("\u2066");
    expect(mdSafe).not.toMatch(/javascript\s*:/i);

    const loopEntity = "&amp;amp;amp;amp;amp;amp;amp;amp;amp;amp;amp;lt;";
    expect(sanitizeMarkdownText(loopEntity)).toBe("[BLOCKED]");

    const mdDoc = exportPreflightMarkdown(poisoned);
    expect(mdDoc).toContain("# 写真書き出し前チェック仕様書");
    expect(mdDoc).not.toContain("/Users/alice");
    expect(mdDoc).not.toContain("<script>");

    // JSON roundtrip
    const jsonStr = exportPreflightJson(poisoned);
    const reimp = importPreflightPackJson(jsonStr);
    expect(reimp.ok).toBe(true);
  });

  it("S4: 厳格 JSON スキャナ（BOM・1 MiB・深さ 16/17・重複キー・汚染キー 6 種・短縮エスケープ・数値）", () => {
    // Single leading BOM accepted; BOM-only, double BOM, internal/escaped BOM rejected
    expect(scanAndParseStrictJson('\uFEFF{"a":1}', PACK_SCAN_LIMITS).ok).toBe(true);
    expect(scanAndParseStrictJson("\uFEFF", PACK_SCAN_LIMITS).ok).toBe(false);
    expect(scanAndParseStrictJson('\uFEFF\uFEFF{"a":1}', PACK_SCAN_LIMITS).ok).toBe(false);
    expect(scanAndParseStrictJson('{"a":"\uFEFF"}', PACK_SCAN_LIMITS).ok).toBe(false);
    expect(scanAndParseStrictJson('{"a":"\\uFEFF"}', PACK_SCAN_LIMITS).ok).toBe(false);

    // 1 MiB exact boundary BEFORE BOM strip
    const bom = "\uFEFF";
    const prefix = '{"a":"';
    const suffix = '"}';
    const padExact = PACK_MAX_UTF8_BYTES - utf8ByteLength(bom + prefix + suffix);
    expect(
      scanAndParseStrictJson(bom + prefix + "x".repeat(padExact) + suffix, PACK_SCAN_LIMITS).ok,
    ).toBe(true);
    expect(
      scanAndParseStrictJson(bom + prefix + "x".repeat(padExact + 1) + suffix, PACK_SCAN_LIMITS).ok,
    ).toBe(false);

    // Depth 16 with leaf accepted, depth 17 rejected, unclosed deep no stack overflow
    const d16 = `${"[".repeat(16)}1${"]".repeat(16)}`;
    const d17 = `${"[".repeat(17)}1${"]".repeat(17)}`;
    expect(scanAndParseStrictJson(d16, PACK_SCAN_LIMITS).ok).toBe(true);
    expect(scanAndParseStrictJson(d17, PACK_SCAN_LIMITS).ok).toBe(false);
    expect(scanAndParseStrictJson("[".repeat(5000), PACK_SCAN_LIMITS).ok).toBe(false);

    // Key short escapes 5 types rejected; value \b/\f rejected; value \n/\r/\t decoded
    for (const esc of ["b", "f", "n", "r", "t"]) {
      expect(scanAndParseStrictJson(`{"a\\${esc}b":1}`, PACK_SCAN_LIMITS).ok).toBe(false);
    }
    expect(scanAndParseStrictJson('{"a":"x\\by"}', PACK_SCAN_LIMITS).ok).toBe(false);
    expect(scanAndParseStrictJson('{"a":"x\\fy"}', PACK_SCAN_LIMITS).ok).toBe(false);
    const nlRes = scanAndParseStrictJson('{"a":"x\\ny\\rz\\t1"}', PACK_SCAN_LIMITS);
    expect(nlRes.ok).toBe(true);

    // Polluted keys 6 types (incl. \uXXXX escaped) & duplicate decoded keys & __quarantined & 1e309
    for (const bad of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "valueOf",
      "hasOwnProperty",
    ]) {
      expect(scanAndParseStrictJson(`{"${bad}":1}`, PACK_SCAN_LIMITS).ok).toBe(false);
    }
    expect(scanAndParseStrictJson('{"\\u005f_proto__":1}', PACK_SCAN_LIMITS).ok).toBe(false);
    expect(scanAndParseStrictJson('{"__quarantined":true}', PACK_SCAN_LIMITS).ok).toBe(false);
    expect(scanAndParseStrictJson('{"a":1,"\\u0061":2}', PACK_SCAN_LIMITS).ok).toBe(false);
    expect(scanAndParseStrictJson('{"a":1e309}', PACK_SCAN_LIMITS).ok).toBe(false);
    expect(scanAndParseStrictJson('{"a":1} trailing', PACK_SCAN_LIMITS).ok).toBe(false);
    expect(scanAndParseStrictJson('{"a":"\\uD800"}', PACK_SCAN_LIMITS).ok).toBe(false);
  });

  it("S5: 作品分離・汚染キー共存・隔離非破壊復元・両キー同時破損解除・50段Undo/Redo・3点ロールバック", () => {
    // Reversible projectId keys never collide
    const keys = [
      encodePreflightScopeKey(null),
      encodePreflightScopeKey(""),
      encodePreflightScopeKey("default"),
      encodePreflightScopeKey("d:"),
      encodePreflightScopeKey("__proto__"),
      encodePreflightScopeKey("constructor"),
      encodePreflightScopeKey("prototype"),
      encodePreflightScopeKey("toString"),
      encodePreflightScopeKey("valueOf"),
      encodePreflightScopeKey("hasOwnProperty"),
      encodePreflightScopeKey("__quarantined"),
    ];
    expect(keys[0]).toBe(keys[1]);
    expect(new Set(keys.slice(1)).size).toBe(keys.length - 1);

    // Unhydrated guard early reject
    expect(commitPreflightConfig("p1", createDefaultPreflightConfig()).ok).toBe(false);

    // Zero writes during hydrate
    hydratePreflightFromStorage();
    expect(storage.setCalls).toBe(0);
    expect(storage.removeCalls).toBe(0);

    // 55 commits -> retains 50 undo steps; same-value commit is no-op
    const base = createDefaultPreflightConfig();
    for (let i = 1; i <= 55; i += 1) {
      const res = commitPreflightConfig("projA", { ...base, usmAmountPct: i });
      expect(res.ok).toBe(true);
    }
    expect(getPreflightSnapshot("projA").undoCount).toBe(PREFLIGHT_HISTORY_LIMIT);
    expect(commitPreflightConfig("projA", { ...base, usmAmountPct: 55 }).changed).toBe(false);
    expect(undoPreflightConfig("projA").ok).toBe(true);
    expect(getPreflightSnapshot("projA").config.usmAmountPct).toBe(54);
    expect(redoPreflightConfig("projA").ok).toBe(true);
    expect(getPreflightSnapshot("projA").config.usmAmountPct).toBe(55);

    // Polluted projectId coexists safely with normal projectId
    expect(commitPreflightConfig("__proto__", { ...base, usmAmountPct: 77 }).ok).toBe(true);
    expect(getPreflightSnapshot("projA").config.usmAmountPct).toBe(55);
    expect(getPreflightSnapshot("__proto__").config.usmAmountPct).toBe(77);

    // Rollback on silent readback mismatch
    const prevRaw = storage.data.get(PREFLIGHT_STORAGE_KEY);
    const origSet = storage.setItem.bind(storage);
    storage.setItem = (_k: string, _v: string) => {
      // Silent drop: do nothing!
    };
    const failRes = commitPreflightConfig("projA", { ...base, usmAmountPct: 99 });
    expect(failRes.ok).toBe(false);
    expect(getPreflightSnapshot("projA").config.usmAmountPct).toBe(55);
    expect(storage.data.get(PREFLIGHT_STORAGE_KEY)).toBe(prevRaw);
    storage.setItem = origSet;

    // External write preservation (no double rollback overwriting live prevRead)
    __resetPreflightStoreForTests(false);
    storage.data.clear();
    hydratePreflightFromStorage(); // prevRawCache is null
    const externalPayload = JSON.stringify({
      format: PHOTO_EXPORT_FORMAT,
      version: PHOTO_EXPORT_SCHEMA_VERSION,
      entries: [[encodePreflightScopeKey("ext"), { config: base, undoStack: [], redoStack: [] }]],
    });
    storage.data.set(PREFLIGHT_STORAGE_KEY, externalPayload);
    const origSet2 = storage.setItem.bind(storage);
    storage.setItem = () => {
      throw new Error("QuotaExceeded");
    };
    expect(commitPreflightConfig("projA", { ...base, usmAmountPct: 88 }).ok).toBe(false);
    expect(storage.data.get(PREFLIGHT_STORAGE_KEY)).toBe(externalPayload);
    storage.setItem = origSet2;

    // prevRead failure early rejection
    const origGet = storage.getItem.bind(storage);
    storage.getItem = () => {
      throw new Error("SecurityError");
    };
    expect(commitPreflightConfig("projA", { ...base, usmAmountPct: 66 }).ok).toBe(false);
    storage.getItem = origGet;

    // SecurityError recovery clears snapshotCache on re-hydrate
    __resetPreflightStoreForTests(false);
    storage.getItem = () => {
      throw new Error("SecurityError");
    };
    expect(getPreflightSnapshot("projA").topLevelCorrupted).toBe(true);
    storage.getItem = origGet;
    __resetPreflightStoreForTests(false);
    expect(getPreflightSnapshot("projA").topLevelCorrupted).toBe(false);

    // clearScopeQuarantine refuses when topLevelCorrupted is true (does not wipe corrupt disk payload)
    __resetPreflightStoreForTests(false);
    storage.data.set(PREFLIGHT_STORAGE_KEY, "{broken");
    storage.data.set(PREFLIGHT_QUARANTINE_KEY, "{also_broken");
    hydratePreflightFromStorage();
    expect(getPreflightSnapshot("projA").topLevelCorrupted).toBe(true);
    expect(clearScopeQuarantine("projA").ok).toBe(false);
    expect(storage.data.get(PREFLIGHT_STORAGE_KEY)).toBe("{broken");
    expect(commitPreflightConfig("projA", { ...base, usmAmountPct: 12 }).ok).toBe(false);

    // removeItem exception + secondary rollback exception absorbed cleanly
    const origRemove = storage.removeItem.bind(storage);
    storage.removeItem = () => {
      throw new Error("RemoveDenied");
    };
    storage.setItem = () => {
      throw new Error("RestoreDenied");
    };
    const failedClear = clearTopLevelCorruption();
    expect(failedClear.ok).toBe(false);
    expect(getPreflightSnapshot("projA").topLevelCorrupted).toBe(true);
    storage.removeItem = origRemove;
    storage.setItem = origSet2;

    // Real clear succeeds cleanly & re-hydrate stays clean
    expect(clearTopLevelCorruption().ok).toBe(true);
    expect(storage.data.has(PREFLIGHT_STORAGE_KEY)).toBe(false);
    expect(storage.data.has(PREFLIGHT_QUARANTINE_KEY)).toBe(false);
    __resetPreflightStoreForTests(false);
    hydratePreflightFromStorage();
    expect(getPreflightSnapshot("projA").topLevelCorrupted).toBe(false);

    // Quarantine-only key non-destructive hydrate
    __resetPreflightStoreForTests(false);
    storage.data.set(
      PREFLIGHT_QUARANTINE_KEY,
      JSON.stringify({
        format: `${PHOTO_EXPORT_FORMAT}.quarantine`,
        version: PHOTO_EXPORT_SCHEMA_VERSION,
        topLevelCorruptRaw: null,
        entries: [
          [encodePreflightScopeKey("q1"), { __quarantined: true, rawPayload: "x", reason: "破損" }],
        ],
      }),
    );
    const setsBefore = storage.setCalls;
    hydratePreflightFromStorage();
    expect(storage.setCalls).toBe(setsBefore);
    expect(getPreflightSnapshot("q1").scopeQuarantined).toBe(true);
    expect(getPreflightSnapshot("other").scopeQuarantined).toBe(false);
    expect(clearScopeQuarantine("q1").ok).toBe(true);
    expect(getPreflightSnapshot("q1").scopeQuarantined).toBe(false);
  });

  it("S6: 折りたたみ時 0 書込・隔離バナー常時可視(disabled時含む)・単一 alert・モーダル連打/LIFO・IME ガード・FileReader・blob 3点検証", () => {
    const dom = setupDomHarness();
    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // 1. Collapsed initial render = 0 localStorage writes, 0 role="alert"
      dom.render(
        createElement(PhotoExportPreflightStudioPanel, {
          projectId: "ui-p1",
          sourceWidthPx: 1920,
          sourceHeightPx: 1080,
        }),
      );
      const toggle = dom.container.querySelector('[data-testid="photo-export-preflight-toggle"]');
      expect(toggle?.getAttribute("aria-expanded")).toBe("false");
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);
      expect(dom.container.querySelectorAll('[role="alert"]')).toHaveLength(0);

      // 2. IME / repeat blocked without calling preventDefault, then cleared on keyup
      expect(toggle).not.toBeNull();
      if (toggle) {
        const prevented = fireReactKeyDown(toggle, {
          key: " ",
          nativeEvent: { isComposing: true, keyCode: 229 },
        });
        expect(prevented).toBe(false);
        // Even after keyup (Space order: keydown -> keyup -> click), blocked key is still consumed!
        act(() => {
          fireReactKeyUp(toggle);
          fireReactClick(toggle);
        });
        expect(toggle.getAttribute("aria-expanded")).toBe("false");

        act(() => {
          toggle.blur();
          fireReactClick(toggle);
        });
        expect(toggle.getAttribute("aria-expanded")).toBe("true");
      }

      // 3. <select> keyboard guard also consumes blocked key on onChange
      const sampleSelect = dom.container.querySelector(
        '[data-testid="photo-export-preflight-sample-select"]',
      );
      expect(sampleSelect).not.toBeNull();
      if (sampleSelect) {
        const prev = fireReactKeyDown(sampleSelect, { key: "ArrowDown", repeat: true });
        expect(prev).toBe(false);
        act(() => fireReactChange(sampleSelect, "gps_leak_adobe_web_fail"));
        // Blocked -> badge stays pass
        expect(
          dom.container.querySelector('[data-testid="photo-export-preflight-badge"]')?.textContent,
        ).toContain("PASS");

        // Normal change works after blur
        act(() => {
          sampleSelect.blur();
          fireReactChange(sampleSelect, "gps_leak_adobe_web_fail");
        });
        expect(
          dom.container.querySelector('[data-testid="photo-export-preflight-badge"]')?.textContent,
        ).toContain("FAIL");
      }

      // 4. Confirm modal double-click lock & LIFO Escape
      const resetBtn = dom.container.querySelector(
        '[data-testid="photo-export-preflight-reset-btn"]',
      );
      act(() => {
        if (resetBtn) fireReactClick(resetBtn);
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);
      act(() => {
        invokeTopModalEscapeHandler();
      });
      expect(
        dom.container.querySelector('[data-testid="photo-export-preflight-confirm-modal"]'),
      ).toBeNull();

      // Re-open and double-click confirm in same batch -> single execution
      act(() => {
        if (resetBtn) fireReactClick(resetBtn);
      });
      const confirmBtn = dom.container.querySelector(
        '[data-testid="photo-export-preflight-modal-confirm"]',
      );
      act(() => {
        if (confirmBtn) {
          fireReactClick(confirmBtn);
          fireReactClick(confirmBtn);
        }
      });
      expect(
        dom.container.querySelector('[data-testid="photo-export-preflight-confirm-modal"]'),
      ).toBeNull();
      expect(
        dom.container.querySelector('[data-testid="photo-export-preflight-badge"]')?.textContent,
      ).toContain("PASS");

      // 5. FileReader: 0B reject, >1 MiB reject, generation race (A -> B), self-abort
      const createdReaders: Array<{
        result: string | ArrayBuffer | null;
        onload: (() => void) | null;
        onerror: (() => void) | null;
        onabort: (() => void) | null;
        onloadend: (() => void) | null;
        aborted: boolean;
      }> = [];
      class FakeFileReader {
        result: string | ArrayBuffer | null = null;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        onloadend: (() => void) | null = null;
        aborted = false;
        constructor() {
          createdReaders.push(this);
        }
        abort() {
          this.aborted = true;
          this.onabort?.();
          this.onloadend?.();
        }
        readAsText(_file: Blob) {}
      }
      const origFileReader = globalThis.FileReader;
      globalThis.FileReader = FakeFileReader as unknown as typeof FileReader;
      const fileInput = dom.container.querySelector(
        '[data-testid="photo-export-preflight-file-input"]',
      );
      expect(fileInput).not.toBeNull();
      if (fileInput) {
        // 0 B rejected before creating FileReader
        fileInput.files = [{ size: 0, name: "empty.json" } as unknown as File];
        act(() => fireReactChange(fileInput, ""));
        expect(createdReaders).toHaveLength(0);
        expect(dom.container.querySelector('[role="alert"]')?.textContent).toContain("0 B");

        // > 1 MiB rejected before creating FileReader
        fileInput.files = [{ size: PACK_MAX_UTF8_BYTES + 1, name: "huge.json" } as unknown as File];
        act(() => fireReactChange(fileInput, ""));
        expect(createdReaders).toHaveLength(0);

        // Start read A then read B -> A aborted silently & stale onload ignored
        fileInput.files = [{ size: 128, name: "a.json" } as unknown as File];
        act(() => fireReactChange(fileInput, ""));
        fileInput.files = [{ size: 128, name: "b.json" } as unknown as File];
        act(() => fireReactChange(fileInput, ""));
        expect(createdReaders).toHaveLength(2);
        expect(createdReaders[0].aborted).toBe(true);
        const failJson = exportPreflightJson(
          evaluatePhotoExportPreflight(EXPORT_SAMPLE_PRESETS[5].config),
        );
        createdReaders[0].result = failJson;
        act(() => {
          createdReaders[0].onload?.();
        });
        expect(
          dom.container.querySelector('[data-testid="photo-export-preflight-badge"]')?.textContent,
        ).toContain("PASS");

        // B completes validly -> applies FAIL sample
        createdReaders[1].result = failJson;
        act(() => {
          createdReaders[1].onload?.();
          createdReaders[1].onloadend?.();
        });
        expect(
          dom.container.querySelector('[data-testid="photo-export-preflight-badge"]')?.textContent,
        ).toContain("FAIL");
      }
      globalThis.FileReader = origFileReader;

      // 6. Invalid blob URL never calls click() or revokeObjectURL(), and never overwrites existing alert
      const origCreateUrl = URL.createObjectURL;
      const origRevokeUrl = URL.revokeObjectURL;
      const revokeSpy = vi.fn();
      const clickSpy = vi.fn();
      dom.doc.onClickHook = (el) => {
        if (el.tagName === "A") clickSpy();
      };
      // Trigger an existing alert first (empty 0B file)
      if (fileInput) {
        fileInput.files = [{ size: 0, name: "e.json" } as unknown as File];
        act(() => fireReactChange(fileInput, ""));
      }
      const existingAlert = dom.container.querySelector('[role="alert"]')?.textContent;
      expect(existingAlert).toContain("0 B");

      URL.createObjectURL = () => "javascript:alert(1)";
      URL.revokeObjectURL = revokeSpy;
      const exportJsonBtn = dom.container.querySelector(
        '[data-testid="photo-export-preflight-export-json"]',
      );
      act(() => {
        if (exportJsonBtn) fireReactClick(exportJsonBtn);
      });
      expect(clickSpy).not.toHaveBeenCalled();
      expect(revokeSpy).not.toHaveBeenCalled();
      expect(dom.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
      expect(dom.container.querySelector('[role="alert"]')?.textContent).toBe(existingAlert);

      // Valid blob URL clicks anchor & revokes cleanly on unmount
      URL.createObjectURL = () => "blob:https://shitateya.local/test-1";
      act(() => {
        if (exportJsonBtn) fireReactClick(exportJsonBtn);
      });
      expect(clickSpy).toHaveBeenCalledTimes(1);
      dom.doc.onClickHook = null;
      URL.createObjectURL = origCreateUrl;
      URL.revokeObjectURL = origRevokeUrl;

      // 7. Quarantine banner ALWAYS visible on a FRESH collapsed mount even when disabled={true}
      const domCollapsed = setupDomHarness();
      try {
        __resetPreflightStoreForTests(false);
        storage.data.set(PREFLIGHT_STORAGE_KEY, "{corrupt");
        domCollapsed.render(
          createElement(PhotoExportPreflightStudioPanel, {
            projectId: "ui-p-collapsed",
            disabled: true,
            defaultOpen: false,
          }),
        );
        const colToggle = domCollapsed.container.querySelector(
          '[data-testid="photo-export-preflight-toggle"]',
        );
        expect(colToggle?.getAttribute("aria-expanded")).toBe("false");
        expect(
          domCollapsed.container.querySelector('[data-testid="photo-export-preflight-body"]'),
        ).toBeNull();
        expect(
          domCollapsed.container.querySelector(
            '[data-testid="photo-export-preflight-quarantine-banner"]',
          ),
        ).not.toBeNull();
        expect(domCollapsed.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
        const qBtn = domCollapsed.container.querySelector(
          '[data-testid="photo-export-preflight-quarantine-clear-btn"]',
        );
        expect(qBtn?.hasAttribute("disabled")).toBe(true);
      } finally {
        domCollapsed.cleanup();
      }

      // Ensure zero act(...) warnings
      const actWarns = stderrSpy.mock.calls.filter((args) =>
        args.some((a) => String(a).includes("not wrapped in act")),
      );
      expect(actWarns).toHaveLength(0);
    } finally {
      stderrSpy.mockRestore();
      dom.cleanup();
    }
  });

  it("S7: 静的テーマ変数・禁止クラス・window keydown ゼロ監査", () => {
    const themeCss = readFileSync(resolve(REPO_ROOT, "src/styles/theme.css"), "utf8");
    const definedVars = new Set(Array.from(themeCss.matchAll(/(--[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    const rawPanelSrc = readFileSync(
      resolve(REPO_ROOT, "src/features/photo/PhotoExportPreflightStudioPanel.tsx"),
      "utf8",
    );
    const panelSrc = rawPanelSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    const usedVars = Array.from(panelSrc.matchAll(/var\((--[a-z0-9-]+)\)/gi), (m) => m[1]);
    for (const v of usedVars) {
      expect(definedVars.has(v), `Undefined CSS var: ${v}`).toBe(true);
    }
    expect(panelSrc).not.toContain("window.addEventListener");
    expect(/\b(truncate|line-clamp-1|text-white)\b/.test(panelSrc)).toBe(false);
    expect(/disabled:opacity-(?!100\b)\d+/.test(panelSrc)).toBe(false);
    expect(/#[0-9a-fA-F]{3,8}\b/.test(panelSrc)).toBe(false);
    expect(/rgba?\(/.test(panelSrc)).toBe(false);
    expect(/text-\[[0-9]px\]/.test(panelSrc)).toBe(false);
    expect(utf8ByteLength(JSON.stringify({ ok: true }))).toBeLessThan(STORAGE_MAX_UTF8_BYTES);
  });
});
