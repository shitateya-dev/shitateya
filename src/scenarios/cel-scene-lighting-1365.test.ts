import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { CelSceneLightingStudioPanel } from "../features/cel_timesheet/CelSceneLightingStudioPanel";
import {
  CEL_LIGHTING_FORMAT,
  CEL_LIGHTING_PART_IDS,
  CEL_LIGHTING_PRESETS,
  CEL_LIGHTING_SCHEMA_VERSION,
  CEL_LIGHTING_SINGLE_MAX_BYTES,
  CEL_LIGHTING_STORAGE_MAX_BYTES,
  CSV_UTF8_BOM,
  computeCelSceneLighting,
  createDefaultBaseColors,
  createDefaultLightingConfig,
  exportLightingCsv,
  exportLightingJson,
  exportLightingMarkdown,
  exportLightingSvg,
  importLightingPackJson,
  PACK_SCAN_LIMITS,
  sanitizeCsvCell,
  sanitizeMarkdownText,
  scanAndParseStrictJson,
  stripLocalPathsSinglePass,
} from "../features/cel_timesheet/celSceneLightingEngine";
import {
  __resetLightingStoreForTests,
  CEL_LIGHTING_HISTORY_LIMIT,
  CEL_LIGHTING_QUARANTINE_KEY,
  CEL_LIGHTING_STORAGE_KEY,
  clearScopeQuarantine,
  clearTopLevelCorruption,
  commitLightingConfig,
  encodeLightingScopeKey,
  getLightingSnapshot,
  hydrateLightingFromStorage,
  redoLightingConfig,
  undoLightingConfig,
} from "../features/cel_timesheet/celSceneLightingStore";

const REPO_ROOT = process.cwd();

// ---------------------------------------------------------------------------
// Minimal React 19 createRoot + act DOM harness (zero external deps)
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
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(new TestText(v, this.ownerDocument));
    }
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
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  insertBefore<T extends TestNode>(node: T, before: TestNode | null): T {
    if (!before) return this.appendChild(node);
    if (node.parentNode) node.parentNode.removeChild(node);
    const idx = this.childNodes.indexOf(before);
    if (idx < 0) return this.appendChild(node);
    node.parentNode = this;
    this.childNodes.splice(idx, 0, node);
    return node;
  }
  contains(other: TestNode | null): boolean {
    let cur: TestNode | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type) ?? [];
    if (!list.some((item) => item.fn === fn && item.capture === capture)) {
      list.push({ fn, capture });
      this.listeners.set(type, list);
    }
  }
  removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((item) => !(item.fn === fn && item.capture === capture)),
    );
  }
  dispatchEvent(ev: {
    type: string;
    bubbles?: boolean;
    cancelable?: boolean;
    defaultPrevented?: boolean;
    target?: TestNode | null;
    currentTarget?: TestNode | null;
    preventDefault?: () => void;
    stopPropagation?: () => void;
    stopImmediatePropagation?: () => void;
    [k: string]: unknown;
  }): boolean {
    let stopped = false;
    let immediateStopped = false;
    ev.target = this;
    ev.defaultPrevented = false;
    ev.preventDefault = () => {
      if (ev.cancelable !== false) ev.defaultPrevented = true;
    };
    ev.stopPropagation = () => {
      stopped = true;
    };
    ev.stopImmediatePropagation = () => {
      stopped = true;
      immediateStopped = true;
    };
    const path: TestNode[] = [];
    let cur: TestNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    for (let i = path.length - 1; i >= 0 && !stopped; i -= 1) {
      ev.currentTarget = path[i];
      for (const l of [...(path[i].listeners.get(ev.type) ?? [])]) {
        if (l.capture && !immediateStopped) l.fn(ev);
      }
    }
    for (let i = 0; i < path.length && !stopped; i += 1) {
      ev.currentTarget = path[i];
      for (const l of [...(path[i].listeners.get(ev.type) ?? [])]) {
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
  const root: Root = createRoot(container as unknown as Element);

  return {
    doc,
    container,
    root,
    cleanup() {
      act(() => {
        root.unmount();
      });
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete g[k];
        else g[k] = v;
      }
    },
  };
}

describe("Issue #1365 環境光カラーモデル＆影生成スタジオ シナリオ S1〜S7", () => {
  let memStorage: MemoryStorage;
  let harness: ReturnType<typeof setupDomHarness> | null = null;

  beforeEach(() => {
    memStorage = createMemoryStorage();
    setGlobalStorage(memStorage);
    __resetLightingStoreForTests(false);
  });

  afterEach(() => {
    if (harness) {
      harness.cleanup();
      harness = null;
    }
    vi.restoreAllMocks();
    __resetLightingStoreForTests(false);
  });

  it("S1/S2: 恒等変換完全一致・肌色保護単調実質減少・非肌非干渉・厳密明度順序・6種見本単一確定値・監査4条件独立発火", () => {
    const baseColors = createDefaultBaseColors();

    // 1. Identity under extreme non-neutral lighting
    for (const [k, t] of [
      [1800, 100],
      [12000, -100],
    ] as const) {
      const res = computeCelSceneLighting({
        presetId: "custom",
        settings: {
          ...CEL_LIGHTING_PRESETS[0].settings,
          ambientKelvin: k,
          ambientTint: t,
          ambientMixPct: 0,
          exposureEv: 0,
        },
        baseColors,
      });
      expect(res.audit.skinHueDriftDeg).toBe(0);
      for (const p of res.parts) {
        expect(p.litBase.hex).toBe(p.base.hex);
        expect(p.deltaEFromBase).toBe(0);
      }
    }

    // 2. Skin preservation strict monotonic reduction + non-skin non-interference
    for (const presetId of ["golden_sunset", "midnight_moonlight"] as const) {
      const preset = CEL_LIGHTING_PRESETS.find((p) => p.id === presetId);
      if (!preset) throw new Error(`missing preset ${presetId}`);
      const r0 = computeCelSceneLighting({
        presetId,
        settings: { ...preset.settings, skinPreservePct: 0 },
        baseColors,
      });
      const r50 = computeCelSceneLighting({
        presetId,
        settings: { ...preset.settings, skinPreservePct: 50 },
        baseColors,
      });
      const r100 = computeCelSceneLighting({
        presetId,
        settings: { ...preset.settings, skinPreservePct: 100 },
        baseColors,
      });
      expect(r0.audit.skinHueDriftDeg).toBeGreaterThan(0);
      expect(r50.audit.skinHueDriftDeg).toBeLessThanOrEqual(r0.audit.skinHueDriftDeg);
      expect(r100.audit.skinHueDriftDeg).toBeLessThanOrEqual(r50.audit.skinHueDriftDeg);
      expect(r100.audit.skinHueDriftDeg).toBeLessThan(r0.audit.skinHueDriftDeg);
      // Non-skin parts strictly unaffected by skinPreservePct
      for (const id of ["hair", "outfit_main"] as const) {
        const p0 = r0.parts.find((p) => p.id === id);
        const p100 = r100.parts.find((p) => p.id === id);
        if (!p0 || !p100) throw new Error(`missing part ${id}`);
        expect(p100.litBase.hex).toBe(p0.litBase.hex);
      }
    }

    // 3. All 6 presets deterministic expected status & lightness order
    const expectedStatuses: Record<string, "pass" | "warn" | "fail"> = {
      daylight_normal: "pass",
      golden_sunset: "pass",
      midnight_moonlight: "pass",
      fluorescent_classroom: "pass",
      neon_cyber_night: "warn",
      crushed_shadow_stress: "fail",
    };
    for (const preset of CEL_LIGHTING_PRESETS) {
      const res = computeCelSceneLighting({
        presetId: preset.id,
        settings: preset.settings,
        baseColors,
      });
      expect(res.audit.status).toBe(expectedStatuses[preset.id]);
      for (const part of res.parts) {
        expect(part.rimHighlight.lab.l).toBeGreaterThanOrEqual(part.litBase.lab.l - 1e-6);
        expect(part.litBase.lab.l).toBeGreaterThan(part.shadow1.lab.l);
        expect(part.shadow1.lab.l).toBeGreaterThan(part.shadow2.lab.l);
        expect(part.shadow1DeltaL).toBeGreaterThan(0);
        expect(part.shadow2DeltaL).toBeGreaterThan(0);
      }
    }

    // 4. Independent audit triggers
    // (a) shadow1_delta_l warn / fail only
    const basePreset = CEL_LIGHTING_PRESETS[0].settings;
    const shWarn = computeCelSceneLighting({
      presetId: "custom",
      settings: { ...basePreset, shadow1DepthPct: 14 },
      baseColors,
    });
    expect(shWarn.audit.status).toBe("warn");
    expect(shWarn.audit.issues.map((i) => `${i.code}:${i.severity}`)).toEqual([
      "shadow1_delta_l:warn",
    ]);

    const shFail = computeCelSceneLighting({
      presetId: "custom",
      settings: { ...basePreset, shadow1DepthPct: 5 },
      baseColors,
    });
    expect(shFail.audit.status).toBe("fail");
    expect(shFail.audit.issues.map((i) => `${i.code}:${i.severity}`)).toEqual([
      "shadow1_delta_l:fail",
    ]);

    // (b) eye_contrast warn / fail only
    const eyeWarn = computeCelSceneLighting({
      presetId: "custom",
      settings: basePreset,
      baseColors: { ...baseColors, sclera: "#E8E8E8", iris: "#BAC0C8" },
    });
    expect(
      eyeWarn.audit.issues.some((i) => i.code === "eye_contrast" && i.severity === "warn"),
    ).toBe(true);
    const eyeFail = computeCelSceneLighting({
      presetId: "custom",
      settings: basePreset,
      baseColors: { ...baseColors, sclera: "#D8D8D8", iris: "#C8CCD2" },
    });
    expect(
      eyeFail.audit.issues.some((i) => i.code === "eye_contrast" && i.severity === "fail"),
    ).toBe(true);

    // (c) dark_crush only
    const darkCrush = computeCelSceneLighting({
      presetId: "custom",
      settings: { ...basePreset, shadow1DepthPct: 30 },
      baseColors: { ...baseColors, outfit_accent: "#020202" },
    });
    expect(darkCrush.audit.darkCrushCount).toBe(1);
    expect(
      darkCrush.audit.issues.some((i) => i.code === "dark_crush" && i.severity === "fail"),
    ).toBe(true);

    // (d) shadow_blowout only (HDR overexposure > +1.0 EV blows out bright sclera shadow1 > 98 L*)
    const blowout = computeCelSceneLighting({
      presetId: "custom",
      settings: { ...basePreset, exposureEv: 1.5, ambientMixPct: 0, shadow1DepthPct: 5 },
      baseColors: { ...baseColors, sclera: "#FFFFFF" },
    });
    const scleraPart = blowout.parts.find((p) => p.id === "sclera");
    if (!scleraPart) throw new Error("missing sclera");
    expect(scleraPart.shadow1.lab.l).toBeGreaterThan(98.0);
    expect(blowout.audit.shadowBlowoutCount).toBeGreaterThan(0);
    expect(
      blowout.audit.issues.some((i) => i.code === "shadow_blowout" && i.severity === "fail"),
    ).toBe(true);

    // (e) S2.3 strict rim highlight ordering (L*(highlight) > L*(litBase) when rimHighlightPct > 0 on non-white parts)
    const daylightRes = computeCelSceneLighting(createDefaultLightingConfig());
    for (const part of daylightRes.parts) {
      if (part.litBase.lab.l < 99.0) {
        expect(part.rimHighlight.lab.l).toBeGreaterThan(part.litBase.lab.l);
      }
    }
  });

  it("S3: CSV / Markdown / SVG サニタイズ境界と 4 形式書き出し", () => {
    const model = computeCelSceneLighting(createDefaultLightingConfig());

    // Local path single-pass strip preserves https://, v1.0, 1/2, #RRGGBB
    expect(
      stripLocalPathsSinglePass(
        "file:///Users/alice/a.json C:\\Users\\alice\\b.json \\\\srv\\share\\c /Users/alice/d https://example.com/v1.0 1/2 #F4C9AA",
      ),
    ).toBe("[PATH] [PATH] [PATH] [PATH] https://example.com/v1.0 1/2 #F4C9AA");

    // CSV: single BOM, pure negative kept, -1+1 / = / \t neutralized, path stripped before formula check
    const csv = exportLightingCsv(model);
    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(csv.slice(1).includes(CSV_UTF8_BOM)).toBe(false);
    expect(sanitizeCsvCell("-12.34")).toBe("-12.34");
    expect(sanitizeCsvCell("-1+1")).toBe("'-1+1");
    expect(sanitizeCsvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(sanitizeCsvCell("\t=1")).toBe("'\t=1");
    expect(sanitizeCsvCell("/Users/alice/secret.png")).toBe("[PATH]");

    // Markdown: path strip first -> iterative decode (<=8 fail-closed) -> scheme neutralize -> | & < & newline
    expect(sanitizeMarkdownText("a|b\nc<script>")).toBe("a\\|b c&lt;script&gt;");
    expect(sanitizeMarkdownText("javascript&#58;alert(1)")).toBe("javascript\\:alert(1)");
    expect(sanitizeMarkdownText("java&amp;#x09;script&colon;1")).toBe("javascript\\:1");
    // Over-nested double encoding (> 8 iterations) must fail-closed
    let deepAmp = "&#58;";
    for (let i = 0; i < 12; i += 1) deepAmp = deepAmp.replace(/&/g, "&amp;");
    expect(sanitizeMarkdownText(deepAmp)).toBe("[BLOCKED]");
    const md = exportLightingMarkdown(model);
    expect(md).toContain("環境光カラーモデル 色指定仕様書");

    // SVG: zero forbidden tokens, well-formed XML, resolved HEX colors
    const svg = exportLightingSvg(model);
    for (const forbidden of [
      "var(",
      "url(",
      "<clipPath",
      "<script",
      "<foreignObject",
      "<image",
      "<use",
      "href=",
      "xlink:href=",
      "style=",
      "<!DOCTYPE",
      "<!ENTITY",
    ]) {
      expect(svg).not.toContain(forbidden);
    }
    expect(svg).not.toMatch(/\son[a-z]+\s*=/i);
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg.endsWith("</svg>")).toBe(true);
    expect(svg).toMatch(/fill="#[0-9A-F]{6}"/);
    // Verify balanced tag structure (no skip when DOMParser is absent in Node)
    if (typeof DOMParser !== "undefined") {
      const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
      expect(parsed.querySelector("parsererror")).toBeNull();
    } else {
      const openSvg = (svg.match(/<svg\b/g) ?? []).length;
      const closeSvg = (svg.match(/<\/svg>/g) ?? []).length;
      expect(openSvg).toBe(1);
      expect(closeSvg).toBe(1);
      // Verify no unescaped stray '<' or bare '&' inside text content
      const textOnly = svg.replace(/<[^>]+>/g, "");
      expect(textOnly).not.toMatch(/&(?!(?:amp|lt|gt|quot|apos);)/);
    }

    // JSON roundtrip
    const json = exportLightingJson(model);
    const reimported = importLightingPackJson(json);
    expect(reimported.ok).toBe(true);
  });

  it("S4: 厳格 JSON 生スキャナ（BOM・1MiB境界・深さ16/17・10kノード・サロゲート・重複キー・汚染6種・数値・__quarantined）", () => {
    // BOM rules
    expect(scanAndParseStrictJson('\uFEFF{"a":1}').ok).toBe(true);
    expect(scanAndParseStrictJson("\uFEFF").ok).toBe(false);
    expect(scanAndParseStrictJson('\uFEFF\uFEFF{"a":1}').ok).toBe(false);
    expect(scanAndParseStrictJson('{"a":"\uFEFF"}').ok).toBe(false);
    expect(scanAndParseStrictJson('{"a":"\\uFEFF"}').ok).toBe(false);

    // UTF-8 1 MiB exact boundary (before BOM strip)
    const prefix = '\uFEFF"';
    const suffix = '"';
    const okLen = CEL_LIGHTING_SINGLE_MAX_BYTES - Buffer.byteLength(prefix + suffix, "utf8");
    const exact1MiB = prefix + "a".repeat(okLen) + suffix;
    expect(scanAndParseStrictJson(exact1MiB, PACK_SCAN_LIMITS).ok).toBe(true);
    expect(
      scanAndParseStrictJson(prefix + "a".repeat(okLen + 1) + suffix, PACK_SCAN_LIMITS).ok,
    ).toBe(false);

    // Depth 16 with leaf accepted / 17 rejected / unclosed rejected
    const d16 = `${"[".repeat(15)}{"x":1}${"]".repeat(15)}`;
    expect(scanAndParseStrictJson(d16, PACK_SCAN_LIMITS).ok).toBe(true);
    const d17 = `${"[".repeat(16)}{"x":1}${"]".repeat(16)}`;
    expect(scanAndParseStrictJson(d17, PACK_SCAN_LIMITS).ok).toBe(false);
    expect(scanAndParseStrictJson("[".repeat(200), PACK_SCAN_LIMITS).ok).toBe(false);

    // Node limit 10,000 accepted / 10,001 rejected
    const n10k = `[${"0,".repeat(9998)}0]`; // 1 array + 9999 elements = 10000
    expect(scanAndParseStrictJson(n10k, PACK_SCAN_LIMITS).ok).toBe(true);
    const n10001 = `[${"0,".repeat(9999)}0]`;
    expect(scanAndParseStrictJson(n10001, PACK_SCAN_LIMITS).ok).toBe(false);

    // Escapes, control chars, surrogates, duplicate keys
    expect(scanAndParseStrictJson('{"a\\nb":1}').ok).toBe(false); // short escape in key
    expect(scanAndParseStrictJson('{"a":"\\b"}').ok).toBe(false); // \b in value
    expect(scanAndParseStrictJson('{"a":"\\f"}').ok).toBe(false); // \f in value
    expect(scanAndParseStrictJson('{"a":"\u0007"}').ok).toBe(false); // raw control
    expect(scanAndParseStrictJson('{"a":"\\u0000"}').ok).toBe(false); // escaped control
    expect(scanAndParseStrictJson('{"a":"\\uD800"}').ok).toBe(false); // lone high
    expect(scanAndParseStrictJson('{"a":"\\uDC00"}').ok).toBe(false); // lone low
    expect(scanAndParseStrictJson('{"\\uD83D\\uDE00":1,"😀":2}').ok).toBe(false); // dup surrogate pair key

    // All 6 polluted keys rejected (literal & escaped)
    for (const k of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "valueOf",
      "hasOwnProperty",
    ]) {
      expect(scanAndParseStrictJson(`{"${k}":1}`).ok).toBe(false);
    }
    expect(scanAndParseStrictJson('{"\\u005f\\u005fproto\\u005f\\u005f":1}').ok).toBe(false);
    expect(scanAndParseStrictJson('{"__quarantined":true}', PACK_SCAN_LIMITS).ok).toBe(false);

    // Strict numbers & trailing garbage
    for (const bad of ["1e309", "-1e309", "01", "1.", "+1"]) {
      expect(scanAndParseStrictJson(`{"n":${bad}}`).ok).toBe(false);
    }
    expect(scanAndParseStrictJson('{"a":1} trailing').ok).toBe(false);

    // Schema validation rejects missing skin / string numeric / out-of-range
    const validObj = JSON.parse(
      exportLightingJson(computeCelSceneLighting(createDefaultLightingConfig())),
    );
    const missingSkin = structuredClone(validObj);
    delete missingSkin.baseColors.skin;
    expect(importLightingPackJson(JSON.stringify(missingSkin)).ok).toBe(false);

    const strNum = structuredClone(validObj);
    strNum.settings.ambientKelvin = "6500";
    expect(importLightingPackJson(JSON.stringify(strNum)).ok).toBe(false);

    const outRange = structuredClone(validObj);
    outRange.settings.shadow1DepthPct = 99;
    expect(importLightingPackJson(JSON.stringify(outRange)).ok).toBe(false);

    // Strict HEX rejects leading/trailing spaces & control chars (no trim)
    for (const badHex of ["\t#F4C9AA", "\n#F4C9AA", "#F4C9AA\r", " #F4C9AA "]) {
      const badHexObj = structuredClone(validObj);
      badHexObj.baseColors.skin = badHex;
      expect(importLightingPackJson(JSON.stringify(badHexObj)).ok).toBe(false);
    }

    // Invalid audit field rejected
    const badAudit = structuredClone(validObj);
    badAudit.audit = "garbage";
    expect(importLightingPackJson(JSON.stringify(badAudit)).ok).toBe(false);

    // Local path regex handles -/Users/... and non-ASCII UNC paths
    expect(stripLocalPathsSinglePass("-/Users/alice/x.png")).toBe("-[PATH]");
    expect(stripLocalPathsSinglePass("\\\\サーバー\\共有\\ファイル.png")).toBe("[PATH]");

    // Check parts length
    expect(CEL_LIGHTING_PART_IDS.length).toBe(6);
  });

  it("S5: 作品可逆タグ分離・非破壊 hydrate・隔離キー往復・50段Undo・5項目3点ロールバック（clearTopLevelCorruption 不一致含む）", () => {
    // Reversible non-colliding scope keys
    expect(encodeLightingScopeKey(null)).toBe("d:");
    expect(encodeLightingScopeKey("")).toBe("d:");
    expect(encodeLightingScopeKey("   ")).toBe("d:");
    expect(encodeLightingScopeKey("default")).not.toBe("d:");
    expect(encodeLightingScopeKey("__proto__")).toBe("p:__proto__");
    expect(encodeLightingScopeKey("__quarantined")).toBe("p:__quarantined");
    expect(encodeLightingScopeKey("p:foo")).not.toBe(encodeLightingScopeKey("foo"));

    // Unhydrated guard blocks mutations, undo, redo, clear
    expect(commitLightingConfig("p1", createDefaultLightingConfig()).ok).toBe(false);
    expect(undoLightingConfig("p1").ok).toBe(false);
    expect(redoLightingConfig("p1").ok).toBe(false);
    expect(clearScopeQuarantine("p1").ok).toBe(false);
    expect(clearTopLevelCorruption().ok).toBe(false);

    // Hydrate performs ZERO writes/removals
    hydrateLightingFromStorage();
    expect(memStorage.setCalls).toBe(0);
    expect(memStorage.removeCalls).toBe(0);

    // Default bucket unpolluted when saving another project
    const custom = createDefaultLightingConfig();
    custom.presetId; // read
    const sunsetCfg = {
      ...custom,
      presetId: "golden_sunset" as const,
      settings: { ...CEL_LIGHTING_PRESETS[1].settings },
    };
    expect(commitLightingConfig("projA", sunsetCfg).ok).toBe(true);
    expect(getLightingSnapshot("default").config.presetId).toBe("daylight_normal");
    expect(getLightingSnapshot("projA").config.presetId).toBe("golden_sunset");

    // 6 polluted projectIds safely coexist
    for (const pid of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "valueOf",
      "hasOwnProperty",
    ]) {
      const cfg = {
        ...custom,
        presetId: "custom" as const,
        settings: { ...custom.settings, ambientKelvin: 5000 },
      };
      expect(commitLightingConfig(pid, cfg).ok).toBe(true);
    }

    // Same-value no-op does not consume Undo
    const beforeNoop = getLightingSnapshot("projA").undoCount;
    expect(commitLightingConfig("projA", sunsetCfg)).toEqual({
      ok: true,
      changed: false,
      error: null,
    });
    expect(getLightingSnapshot("projA").undoCount).toBe(beforeNoop);

    // 55 edits keep 50 undo steps; 50th undo matches 5th edit; 51st rejected
    __resetLightingStoreForTests(false);
    memStorage.data.clear();
    hydrateLightingFromStorage();
    for (let i = 1; i <= 55; i += 1) {
      commitLightingConfig("hist", {
        ...custom,
        presetId: "custom",
        settings: { ...custom.settings, ambientKelvin: 2000 + i * 100 },
      });
    }
    expect(getLightingSnapshot("hist").undoCount).toBe(CEL_LIGHTING_HISTORY_LIMIT);
    for (let i = 0; i < 50; i += 1) {
      expect(undoLightingConfig("hist").ok).toBe(true);
    }
    expect(getLightingSnapshot("hist").config.settings.ambientKelvin).toBe(2500); // 5th edit
    expect(undoLightingConfig("hist").ok).toBe(false);
    expect(redoLightingConfig("hist").ok).toBe(true);

    // Quarantine-only key non-destructive hydrate + clear + reload roundtrip
    __resetLightingStoreForTests(false);
    memStorage.data.clear();
    memStorage.setCalls = 0;
    memStorage.removeCalls = 0;
    memStorage.data.set(
      CEL_LIGHTING_QUARANTINE_KEY,
      JSON.stringify({
        format: `${CEL_LIGHTING_FORMAT}.quarantine`,
        version: CEL_LIGHTING_SCHEMA_VERSION,
        topLevelCorruptRaw: null,
        entries: [
          [
            encodeLightingScopeKey("badProj"),
            { __quarantined: true, rawPayload: "{bad", reason: "破損隔離テスト" },
          ],
        ],
      }),
    );
    hydrateLightingFromStorage();
    expect(memStorage.setCalls).toBe(0);
    expect(memStorage.removeCalls).toBe(0);
    expect(getLightingSnapshot("badProj").scopeQuarantined).toBe(true);
    expect(commitLightingConfig("badProj", sunsetCfg).ok).toBe(false);
    expect(clearScopeQuarantine("badProj").ok).toBe(true);
    expect(getLightingSnapshot("badProj").scopeQuarantined).toBe(false);
    // Simulate reload
    __resetLightingStoreForTests(false);
    hydrateLightingFromStorage();
    expect(getLightingSnapshot("badProj").scopeQuarantined).toBe(false);

    // clearTopLevelCorruption silent readback mismatch rolls back ALL 5 items including prevLastError
    __resetLightingStoreForTests(false);
    memStorage.data.clear();
    memStorage.data.set(CEL_LIGHTING_STORAGE_KEY, "{corrupt_top_level");
    memStorage.data.set(CEL_LIGHTING_QUARANTINE_KEY, "{corrupt_q");
    hydrateLightingFromStorage();
    const prevErr = getLightingSnapshot("default").lastError;
    expect(prevErr).not.toBeNull();
    expect(getLightingSnapshot("default").topLevelCorrupted).toBe(true);

    const origRemove = memStorage.removeItem.bind(memStorage);
    memStorage.removeItem = () => {
      // Silent failure: pretends to succeed without removing!
    };
    const clearFail = clearTopLevelCorruption();
    memStorage.removeItem = origRemove;
    expect(clearFail.ok).toBe(false);
    expect(getLightingSnapshot("default").topLevelCorrupted).toBe(true);
    expect(getLightingSnapshot("default").lastError).toBe(prevErr);
    expect(memStorage.data.get(CEL_LIGHTING_STORAGE_KEY)).toBe("{corrupt_top_level");
    expect(memStorage.data.get(CEL_LIGHTING_QUARANTINE_KEY)).toBe("{corrupt_q");

    // clearTopLevelCorruption partial single-key removeItem failure rolls back ALL 5 items
    __resetLightingStoreForTests(false);
    memStorage.data.clear();
    memStorage.data.set(CEL_LIGHTING_STORAGE_KEY, "{corrupt_top_level");
    memStorage.data.set(CEL_LIGHTING_QUARANTINE_KEY, "{corrupt_q");
    hydrateLightingFromStorage();
    const prevErrPartial = getLightingSnapshot("default").lastError;
    const origRemovePartial = memStorage.removeItem.bind(memStorage);
    memStorage.removeItem = (k: string) => {
      if (k === CEL_LIGHTING_QUARANTINE_KEY) throw new Error("partial remove failure");
      memStorage.data.delete(k);
    };
    const partialFail = clearTopLevelCorruption();
    memStorage.removeItem = origRemovePartial;
    expect(partialFail.ok).toBe(false);
    expect(getLightingSnapshot("default").topLevelCorrupted).toBe(true);
    expect(getLightingSnapshot("default").lastError).toBe(prevErrPartial);
    expect(memStorage.data.get(CEL_LIGHTING_STORAGE_KEY)).toBe("{corrupt_top_level");
    expect(memStorage.data.get(CEL_LIGHTING_QUARANTINE_KEY)).toBe("{corrupt_q");

    // commit/undo/redo/clearScopeQuarantine write failure rolls back cleanly
    __resetLightingStoreForTests(false);
    memStorage.data.clear();
    hydrateLightingFromStorage();
    expect(commitLightingConfig("rb", sunsetCfg).ok).toBe(true);
    const origSetRb = memStorage.setItem.bind(memStorage);
    memStorage.setItem = () => {
      throw new Error("quota");
    };
    const commitFail = commitLightingConfig("rb", custom);
    memStorage.setItem = origSetRb;
    expect(commitFail.ok).toBe(false);
    expect(getLightingSnapshot("rb").config.presetId).toBe("golden_sunset");
    expect(getLightingSnapshot("rb").undoCount).toBe(1);
    memStorage.setItem = () => {
      throw new Error("quota");
    };
    expect(undoLightingConfig("rb").ok).toBe(false);
    memStorage.setItem = origSetRb;
    expect(getLightingSnapshot("rb").config.presetId).toBe("golden_sunset");
    expect(undoLightingConfig("rb").ok).toBe(true);
    memStorage.setItem = () => {
      throw new Error("quota");
    };
    expect(redoLightingConfig("rb").ok).toBe(false);
    memStorage.setItem = origSetRb;
    expect(getLightingSnapshot("rb").redoCount).toBe(1);

    // Combined 4 MiB storage cap: rejects before writing & rolls back cleanly
    __resetLightingStoreForTests(false);
    memStorage.data.clear();
    const hugeNormal = JSON.stringify({
      format: CEL_LIGHTING_FORMAT,
      version: CEL_LIGHTING_SCHEMA_VERSION,
      entries: [[encodeLightingScopeKey("big"), { config: custom, undoStack: [], redoStack: [] }]],
    });
    const padQ = "あ".repeat(
      Math.floor((CEL_LIGHTING_STORAGE_MAX_BYTES - Buffer.byteLength(hugeNormal, "utf8")) / 3) +
        200,
    );
    memStorage.data.set(CEL_LIGHTING_STORAGE_KEY, hugeNormal);
    memStorage.data.set(
      CEL_LIGHTING_QUARANTINE_KEY,
      JSON.stringify({
        format: `${CEL_LIGHTING_FORMAT}.quarantine`,
        version: CEL_LIGHTING_SCHEMA_VERSION,
        topLevelCorruptRaw: null,
        entries: [
          [encodeLightingScopeKey("qbig"), { __quarantined: true, rawPayload: padQ, reason: "r" }],
        ],
      }),
    );
    hydrateLightingFromStorage();
    const callsBeforeCap = memStorage.setCalls;
    const capRes = commitLightingConfig("big", sunsetCfg);
    expect(capRes.ok).toBe(false);
    expect(memStorage.setCalls).toBe(callsBeforeCap); // Pre-write rejected: zero setItem calls
    expect(getLightingSnapshot("big").config.presetId).toBe("daylight_normal");
  });

  it("S6: 折りたたみゼロ書込・健全時 alert 0 件・隔離バナー常時可視（disabled=true含む）・WeakSet・LIFO Escape・FileReader世代・Blob 3点検証・StrictMode", async () => {
    harness = setupDomHarness();
    memStorage.setCalls = 0;
    memStorage.removeCalls = 0;

    // Collapsed initial render under StrictMode: zero writes, zero alerts
    await act(async () => {
      harness?.root.render(
        createElement(
          StrictMode,
          null,
          createElement(CelSceneLightingStudioPanel, { projectId: "ui-test" }),
        ),
      );
    });
    expect(memStorage.setCalls).toBe(0);
    expect(memStorage.removeCalls).toBe(0);
    expect(
      harness.container
        .querySelector('[data-testid="cel-scene-lighting-toggle"]')
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
    expect(harness.container.querySelectorAll('[role="alert"]').length).toBe(0);

    // Expand panel & select golden_sunset
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-scene-lighting-toggle"]')?.click();
    });
    expect(
      harness.container.querySelector('[data-testid="cel-scene-lighting-matrix-svg"]'),
    ).not.toBeNull();
    expect(
      harness.container.querySelector('[data-testid="cel-scene-lighting-scatter-svg"]'),
    ).not.toBeNull();

    await act(async () => {
      harness?.container
        .querySelector('[data-testid="cel-scene-lighting-sample-golden_sunset"]')
        ?.click();
    });
    expect(getLightingSnapshot("ui-test").config.presetId).toBe("golden_sunset");

    // Confirm modal LIFO Escape & WeakSet double-click guard
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-scene-lighting-reset-btn"]')?.click();
    });
    expect(
      harness.container.querySelector('[data-testid="cel-scene-lighting-confirm-modal"]'),
    ).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(
      harness.container.querySelector('[data-testid="cel-scene-lighting-confirm-modal"]'),
    ).toBeNull();

    // Open confirm modal again & double-click OK in same tick -> undoCount increments EXACTLY once
    const undoBeforeReset = getLightingSnapshot("ui-test").undoCount;
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-scene-lighting-reset-btn"]')?.click();
    });
    await act(async () => {
      const okBtn = harness?.container.querySelector(
        '[data-testid="cel-scene-lighting-confirm-ok"]',
      );
      okBtn?.click();
      okBtn?.click();
    });
    expect(getLightingSnapshot("ui-test").config.presetId).toBe("daylight_normal");
    expect(getLightingSnapshot("ui-test").undoCount).toBe(undoBeforeReset + 1);

    // Failed confirm action releases WeakSet lock so user can retry cleanly
    await act(async () => {
      harness?.container
        .querySelector('[data-testid="cel-scene-lighting-sample-golden_sunset"]')
        ?.click();
    });
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-scene-lighting-reset-btn"]')?.click();
    });
    const origSetModal = memStorage.setItem.bind(memStorage);
    memStorage.setItem = () => {
      throw new Error("quota");
    };
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-scene-lighting-confirm-ok"]')?.click();
    });
    memStorage.setItem = origSetModal;
    expect(getLightingSnapshot("ui-test").config.presetId).toBe("golden_sunset");
    expect(
      harness.container.querySelector('[data-testid="cel-scene-lighting-confirm-modal"]'),
    ).not.toBeNull();
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-scene-lighting-confirm-ok"]')?.click();
    });
    expect(getLightingSnapshot("ui-test").config.presetId).toBe("daylight_normal");

    // Open confirm modal while enabled, then disable=true -> OK button blocked
    await act(async () => {
      harness?.container
        .querySelector('[data-testid="cel-scene-lighting-sample-midnight_moonlight"]')
        ?.click();
    });
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-scene-lighting-reset-btn"]')?.click();
    });
    await act(async () => {
      harness?.root.render(
        createElement(
          StrictMode,
          null,
          createElement(CelSceneLightingStudioPanel, { projectId: "ui-test", disabled: true }),
        ),
      );
    });
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-scene-lighting-confirm-ok"]')?.click();
    });
    expect(getLightingSnapshot("ui-test").config.presetId).toBe("midnight_moonlight");
    await act(async () => {
      harness?.root.render(
        createElement(
          StrictMode,
          null,
          createElement(CelSceneLightingStudioPanel, { projectId: "ui-test", disabled: false }),
        ),
      );
    });
    await act(async () => {
      harness?.container
        .querySelector('[data-testid="cel-scene-lighting-confirm-cancel"]')
        ?.click();
    });

    // Button guard: IME / repeat / modifier leave defaultPrevented===false & block click until pointerdown/keyup/blur clears
    const fmtCsvBtn = harness.container.querySelector('[data-testid="cel-scene-lighting-fmt-csv"]');
    if (!fmtCsvBtn) throw new Error("missing fmt csv btn");
    const imeEv = {
      type: "keydown",
      key: "Enter",
      isComposing: true,
      bubbles: true,
      cancelable: true,
      defaultPrevented: false,
    };
    await act(async () => {
      fmtCsvBtn.dispatchEvent(imeEv);
    });
    expect(imeEv.defaultPrevented).toBe(false);
    await act(async () => {
      fmtCsvBtn.click(); // blocked
    });
    expect(fmtCsvBtn.getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      fmtCsvBtn.dispatchEvent({ type: "pointerdown", bubbles: true });
      fmtCsvBtn.click(); // cleared -> succeeds
    });
    expect(fmtCsvBtn.getAttribute("aria-pressed")).toBe("true");

    // Blob 3-point validation: invalid URLs call neither click() nor revokeObjectURL()
    let clicked = false;
    harness.doc.onClickHook = (el) => {
      if (el.tagName === "A") clicked = true;
    };
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const createSpy = vi.spyOn(URL, "createObjectURL");
    for (const badUrl of [
      "javascript:alert(1)",
      "http://example.com/a",
      "blob:bad url",
      "blob:ok\u0007",
    ]) {
      createSpy.mockReturnValue(badUrl);
      await act(async () => {
        harness?.container
          .querySelector('[data-testid="cel-scene-lighting-download-btn"]')
          ?.click();
      });
      expect(clicked).toBe(false);
      expect(revokeSpy).not.toHaveBeenCalled();
      expect(harness.container.querySelectorAll('[role="alert"]').length).toBe(1);
    }
    // click() throws -> finally schedules revoke and unmount cleans it up
    createSpy.mockReturnValue("blob:null/test-valid-1");
    harness.doc.onClickHook = (el) => {
      if (el.tagName === "A") throw new Error("click boom");
    };
    await act(async () => {
      harness?.container.querySelector('[data-testid="cel-scene-lighting-download-btn"]')?.click();
    });
    expect(harness.container.querySelectorAll('[role="alert"]').length).toBe(1);
    // Keep URL stubbed until unmount check below verifies pending blob cleanup
    const readers: Array<{
      abort: () => void;
      onload: (() => void) | null;
      onabort: (() => void) | null;
      result: unknown;
    }> = [];
    vi.stubGlobal(
      "FileReader",
      class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        result: unknown = null;
        abort = vi.fn(() => {
          this.onabort?.();
        });
        readAsText() {
          readers.push(this);
        }
      },
    );
    const inputEl = harness.container.querySelector(
      '[data-testid="cel-scene-lighting-import-input"]',
    );
    if (!inputEl) throw new Error("missing import input");
    // #1 valid-size -> #2 0B aborts #1
    inputEl.files = [new File(["{}"], "a.json", { type: "application/json" })];
    await act(async () => {
      inputEl.dispatchEvent({ type: "change", bubbles: true });
    });
    expect(readers.length).toBe(1);
    inputEl.files = [new File([], "empty.json", { type: "application/json" })];
    await act(async () => {
      inputEl.dispatchEvent({ type: "change", bubbles: true });
    });
    expect(readers[0].abort).toHaveBeenCalledTimes(1);

    // #3 valid-size -> #4 >1MiB aborts #3
    inputEl.files = [new File(["{}"], "b.json", { type: "application/json" })];
    await act(async () => {
      inputEl.dispatchEvent({ type: "change", bubbles: true });
    });
    expect(readers.length).toBe(2);
    const bigFile = new File(["x"], "huge.json", { type: "application/json" });
    Object.defineProperty(bigFile, "size", { value: CEL_LIGHTING_SINGLE_MAX_BYTES + 1 });
    inputEl.files = [bigFile];
    await act(async () => {
      inputEl.dispatchEvent({ type: "change", bubbles: true });
    });
    expect(readers[1].abort).toHaveBeenCalledTimes(1);

    // Stale onload from #3 with valid preset JSON must be discarded
    const sunsetJson = exportLightingJson(
      computeCelSceneLighting({
        presetId: "golden_sunset",
        settings: { ...CEL_LIGHTING_PRESETS[1].settings },
        baseColors: createDefaultBaseColors(),
      }),
    );
    readers[1].result = sunsetJson;
    await act(async () => {
      readers[1].onload?.();
    });
    expect(getLightingSnapshot("ui-test").config.presetId).toBe("midnight_moonlight");

    // Non-string result rejected with alert
    inputEl.files = [new File(["{}"], "c.json", { type: "application/json" })];
    await act(async () => {
      inputEl.dispatchEvent({ type: "change", bubbles: true });
    });
    readers[2].result = new ArrayBuffer(4);
    await act(async () => {
      readers[2].onload?.();
    });
    expect(harness.container.querySelectorAll('[role="alert"]').length).toBe(1);
    // FileReader cleaned up; URL remains stubbed until unmount check below
    __resetLightingStoreForTests(false);
    memStorage.data.set(CEL_LIGHTING_STORAGE_KEY, "{corrupt!");
    hydrateLightingFromStorage();
    await act(async () => {
      harness?.root.render(
        createElement(CelSceneLightingStudioPanel, {
          projectId: "ui-test",
          disabled: true,
          defaultOpen: false,
        }),
      );
    });
    expect(harness.container.querySelectorAll('[role="alert"]').length).toBe(1);
    expect(
      harness.container.querySelector('[data-testid="cel-scene-lighting-quarantine-clear-btn"]')
        ?.disabled,
    ).toBe(true);
    // Unmount cleans up pending blob timer & revokes valid blob URL
    harness.cleanup();
    harness = null;
    expect(revokeSpy).toHaveBeenCalledWith("blob:null/test-valid-1");
    vi.unstubAllGlobals();
  });

  it("S7: テーマトークン準拠・禁止クラスゼロ・window.addEventListener('keydown') ゼロ静的監査", () => {
    const panelSrc = readFileSync(
      resolve(REPO_ROOT, "src/features/cel_timesheet/CelSceneLightingStudioPanel.tsx"),
      "utf-8",
    );
    const themeSrc = readFileSync(resolve(REPO_ROOT, "src/styles/theme.css"), "utf-8");

    for (const forbidden of [
      "truncate",
      "line-clamp-1",
      "text-white",
      "rgba(",
      'window.addEventListener("keydown"',
      "window.addEventListener('keydown'",
      "<details",
    ]) {
      expect(panelSrc).not.toContain(forbidden);
    }
    expect(panelSrc).not.toMatch(/text-\[[0-9]px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);

    // Every var(--xxx) used in panel must exist in theme.css
    const definedVars = new Set(Array.from(themeSrc.matchAll(/(--[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    const usedVars = new Set(Array.from(panelSrc.matchAll(/var\((--[a-z0-9-]+)\)/gi), (m) => m[1]));
    for (const v of usedVars) {
      expect(definedVars.has(v), `Undefined CSS var in panel: ${v}`).toBe(true);
    }
  });
});
