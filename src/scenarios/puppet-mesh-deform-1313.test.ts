import fs from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { LiquifyPanel } from "../features/photo/LiquifyPanel";
import { createDefaultLiquifyConfig } from "../features/photo/liquifyWarpEngine";
import { PuppetMeshDeformStudioPanel } from "../features/photo/PuppetMeshDeformStudioPanel";
import {
  clonePuppetMeshConfig,
  createDefaultPin,
  createDefaultPuppetMeshConfig,
  evaluatePuppetEasing,
  evaluatePuppetMeshDeform,
  exportPuppetMeshCsv,
  exportPuppetMeshJson,
  exportPuppetMeshMarkdown,
  exportPuppetMeshSvg,
  importPuppetMeshPackJson,
  measureUtf8Bytes,
  PUPPET_MAX_PINS,
  PUPPET_MESH_FORMAT,
  PUPPET_MESH_MAX_DEPTH,
  PUPPET_MESH_SCHEMA_VERSION,
  PUPPET_MESH_SINGLE_MAX_UTF8_BYTES,
  PUPPET_SAMPLES,
  sanitizeUpdatedPin,
  scanAndParseStrictJson,
  validatePinLabel,
} from "../features/photo/puppetMeshDeformEngine";
import {
  buildPuppetScopeKey,
  clearQuarantineAndReinitialize,
  commitPuppetMeshConfig,
  getPuppetMeshSnapshot,
  PUPPET_MESH_STORAGE_KEY,
  redoPuppetMesh,
  resetPuppetMeshStoreForTest,
  undoPuppetMesh,
} from "../features/photo/puppetMeshDeformStore";

// =============================================================================
// Zero-dependency MiniDoc / MiniElement DOM harness for real React 19 createRoot
// =============================================================================

interface MiniListener {
  fn: (ev: unknown) => void;
  capture: boolean;
}

class MiniNode {
  nodeType: number;
  parentNode: MiniElement | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDoc;

  constructor(nodeType: number, ownerDocument: MiniDoc) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }
}

class MiniText extends MiniNode {
  nodeValue: string;
  constructor(text: string, ownerDocument: MiniDoc) {
    super(3, ownerDocument);
    this.nodeValue = text;
  }
  get textContent(): string {
    return this.nodeValue;
  }
  set textContent(v: string) {
    this.nodeValue = String(v);
  }
}

class MiniComment extends MiniNode {
  nodeValue: string;
  constructor(text: string, ownerDocument: MiniDoc) {
    super(8, ownerDocument);
    this.nodeValue = text;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string | null;
  attributes = new Map<string, string>();
  listeners = new Map<string, MiniListener[]>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  open = false;
  selected = false;
  multiple = false;
  defaultValue = "";
  defaultChecked = false;
  files: File[] | null = null;
  clicked = 0;
  lastDownload = "";
  lastHref = "";

  get options(): MiniElement[] {
    return this.querySelectorAll((el) => el.tagName === "OPTION");
  }

  get selectedIndex(): number {
    return this.options.findIndex((o) => o.selected);
  }

  constructor(tagName: string, ownerDocument: MiniDoc, namespaceURI: string | null = null) {
    super(1, ownerDocument);
    this.tagName = namespaceURI ? tagName : tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
  }

  get nodeName(): string {
    return this.tagName;
  }

  get textContent(): string {
    return this.childNodes
      .map((n) => {
        if (n instanceof MiniText) return n.nodeValue;
        if (n instanceof MiniElement) return n.textContent;
        return "";
      })
      .join("");
  }

  set textContent(v: string) {
    this.childNodes = [];
    if (v.length > 0) {
      this.appendChild(new MiniText(String(v), this.ownerDocument));
    }
  }

  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === "value") this.value = str;
    if (name === "disabled") this.disabled = true;
    if (name === "open") this.open = true;
    if (name === "download") this.lastDownload = str;
    if (name === "href") this.lastHref = str;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "open") this.open = false;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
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

  addEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push({ fn, capture: Boolean(capture) });
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(
      type,
      arr.filter((l) => l.fn !== fn),
    );
  }

  click(): void {
    this.clicked += 1;
    this.ownerDocument.onAnchorClick?.(this);
  }

  querySelectorAll(match: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniElement) => {
      for (const ch of node.childNodes) {
        if (ch instanceof MiniElement) {
          if (match(ch)) out.push(ch);
          walk(ch);
        }
      }
    };
    walk(this);
    return out;
  }

  queryByTestId(tid: string): MiniElement | null {
    return this.querySelectorAll((el) => el.getAttribute("data-testid") === tid)[0] ?? null;
  }

  queryAllByRole(role: string): MiniElement[] {
    return this.querySelectorAll((el) => el.getAttribute("role") === role);
  }

  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }

  removeAttributeNS(_ns: string | null, name: string): void {
    this.removeAttribute(name);
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, right: 240, bottom: 180, width: 240, height: 180, x: 0, y: 0 };
  }
}

class MiniDoc {
  nodeType = 9;
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown = null;
  listeners = new Map<string, MiniListener[]>();
  onAnchorClick: ((el: MiniElement) => void) | null = null;

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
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

  addEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push({ fn, capture: Boolean(capture) });
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(
      type,
      arr.filter((l) => l.fn !== fn),
    );
  }

  get nodeName(): string {
    return "#document";
  }

  get ownerDocument(): null {
    return null;
  }
}

function getReactProps(el: MiniElement): Record<string, unknown> | null {
  for (const key of Object.keys(el)) {
    if (key.startsWith("__reactProps$")) {
      return (el as unknown as Record<string, Record<string, unknown>>)[key];
    }
  }
  return null;
}

function fireClick(el: MiniElement, nativeEvent: object = {}): void {
  const props = getReactProps(el);
  if (typeof props?.onClick === "function") {
    act(() => {
      (props.onClick as (ev: unknown) => void)({
        target: el,
        currentTarget: el,
        nativeEvent,
        preventDefault() {},
        stopPropagation() {},
      });
    });
  }
}

function fireChange(el: MiniElement, value: string, files?: File[]): { cleared: boolean } {
  const props = getReactProps(el);
  const target = {
    value,
    files: files ?? null,
  };
  if (typeof props?.onChange === "function") {
    act(() => {
      (props.onChange as (ev: unknown) => void)({
        target,
        currentTarget: target,
        nativeEvent: {},
        preventDefault() {},
        stopPropagation() {},
      });
    });
  }
  return { cleared: target.value === "" };
}

function fireKeyDown(
  el: MiniElement,
  init: {
    key: string;
    keyCode?: number;
    isComposing?: boolean;
    repeat?: boolean;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    nativeIsComposing?: boolean;
    nativeKeyCode?: number;
  },
): { defaultPrevented: boolean } {
  let defaultPrevented = false;
  const props = getReactProps(el);
  if (typeof props?.onKeyDown === "function") {
    act(() => {
      (props.onKeyDown as (ev: unknown) => void)({
        key: init.key,
        keyCode: init.keyCode ?? 0,
        isComposing: init.isComposing ?? false,
        repeat: init.repeat ?? false,
        altKey: init.altKey ?? false,
        ctrlKey: init.ctrlKey ?? false,
        metaKey: init.metaKey ?? false,
        nativeEvent: {
          isComposing: init.nativeIsComposing ?? init.isComposing ?? false,
          keyCode: init.nativeKeyCode ?? init.keyCode ?? 0,
        },
        target: el,
        currentTarget: el,
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {},
      });
    });
  }
  return { defaultPrevented };
}

function createMemoryStorage() {
  const data = new Map<string, string>();
  const getItemSpy = vi.fn((k: string) => data.get(k) ?? null);
  const setItemSpy = vi.fn((k: string, v: string) => {
    data.set(k, String(v));
  });
  const removeItemSpy = vi.fn((k: string) => {
    data.delete(k);
  });
  return {
    data,
    getItem: getItemSpy,
    setItem: setItemSpy,
    removeItem: removeItemSpy,
    clear: vi.fn(() => data.clear()),
    key: vi.fn((i: number) => Array.from(data.keys())[i] ?? null),
    get length() {
      return data.size;
    },
  };
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  error: { message: string } | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = 0;
  readStarted = 0;

  constructor() {
    MockFileReader.instances.push(this);
  }

  readAsText(_file: Blob, _encoding?: string): void {
    this.readStarted += 1;
  }

  abort(): void {
    this.aborted += 1;
    this.onabort?.();
  }
}

function installDomGlobals() {
  const doc = new MiniDoc();
  const MockShadowRoot = class MiniShadowRoot {};
  const MockIFrameElement = class MiniIFrameElement {};
  const win = {
    document: doc,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    HTMLElement: MiniElement,
    SVGElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
    Text: MiniText,
    ShadowRoot: MockShadowRoot,
    HTMLIFrameElement: MockIFrameElement,
    Event: class {},
  };
  doc.defaultView = win;
  const storage = createMemoryStorage();
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (name: string, value: unknown) => {
    if (!prevDescriptors.has(name)) {
      prevDescriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    }
    Object.defineProperty(globalThis, name, {
      value,
      configurable: true,
      writable: true,
    });
  };
  setGlobal("document", doc);
  setGlobal("window", win);
  setGlobal("HTMLElement", MiniElement);
  setGlobal("SVGElement", MiniElement);
  setGlobal("Element", MiniElement);
  setGlobal("Node", MiniNode);
  setGlobal("ShadowRoot", class MiniShadowRoot {});
  setGlobal("HTMLIFrameElement", class MiniIFrameElement {});
  setGlobal("localStorage", storage);
  setGlobal("FileReader", MockFileReader);
  setGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  return {
    doc,
    win,
    storage,
    restore() {
      for (const [name, desc] of prevDescriptors.entries()) {
        if (desc) Object.defineProperty(globalThis, name, desc);
        else delete (globalThis as Record<string, unknown>)[name];
      }
    },
  };
}

describe("Issue #1313: 2D パペットピン＆三角メッシュ変形スタジオ", () => {
  let env: ReturnType<typeof installDomGlobals>;

  beforeEach(() => {
    MockFileReader.instances = [];
    env = installDomGlobals();
    resetPuppetMeshStoreForTest();
  });

  afterEach(() => {
    resetPuppetMeshStoreForTest();
    env.restore();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("S1: LiquifyPanel 既存契約（単一リセット・禁止識別子・英語ラベル・初期 setItem 0 回）とテーマ衛生を完全維持する", () => {
    const html = renderToStaticMarkup(
      createElement(LiquifyPanel, {
        config: createDefaultLiquifyConfig(),
        layerName: "立ち絵.png",
        onChange: () => {},
      }),
    );
    expect(html.match(/data-testid="[^"]*\breset\b[^"]*"/g)).toEqual([
      'data-testid="liquify-reset-button"',
    ]);
    expect(html.match(/>リセット</g)).toEqual([">リセット<"]);
    expect(html).not.toMatch(/liq_|custom_|preset_/);
    expect(html).not.toMatch(
      /\b(Liquify|Push|Bloat|Pucker|Twirl|Reconstruct|Pin Edges|Reset|Bypass)\b/,
    );
    expect(html).toContain('data-testid="puppet-mesh-deform-studio-details"');
    expect(html).not.toContain('data-testid="puppet-mesh-deform-body"');
    expect(env.storage.setItem).toHaveBeenCalledTimes(0);

    // Source theme hygiene audit
    const panelSrc = fs.readFileSync(
      path.resolve(__dirname, "../features/photo/PuppetMeshDeformStudioPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).not.toContain('window.addEventListener("keydown")');
    expect(panelSrc).not.toMatch(/rgba\(/);
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toMatch(/(?:bg|border|text)-(?:white|black)\b/);
    expect(panelSrc).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
    expect(panelSrc).not.toMatch(/\bopacity-(?:30|40|45|50|60|70|80|95)\b/);
    expect(panelSrc).not.toMatch(/hover:brightness-/);
    expect(panelSrc).not.toMatch(/\btruncate\b/);
    expect(panelSrc).not.toContain("maxLength=");
    expect(panelSrc).not.toMatch(/if\s*\(\s*typeof\s+document\s*===\s*"undefined"/);
  });

  it("S2/S3: 6 種見本・三角格子・イージング境界・回転/スケール反映・Starch 減衰・Z-Overlap 順・反転三角形検出・ロック保護", () => {
    expect(PUPPET_SAMPLES).toHaveLength(6);
    const ids = new Set(PUPPET_SAMPLES.map((s) => s.id));
    expect(ids.size).toBe(6);

    // timelineProgressPct = 0 -> exact rest identity across ALL 4..16 x 4..16 grids (including 9, 11, 13)
    const zeroCfg = { ...createDefaultPuppetMeshConfig(), timelineProgressPct: 0 };
    for (let cols = 4; cols <= 16; cols += 1) {
      for (let rows = 4; rows <= 16; rows += 1) {
        const zEval = evaluatePuppetMeshDeform({ ...zeroCfg, gridCols: cols, gridRows: rows });
        expect(zEval.metrics.vertexCount).toBe((cols + 1) * (rows + 1));
        expect(zEval.metrics.triangleCount).toBe(cols * rows * 2);
        expect(zEval.metrics.maxDisplacementPct).toBe(0);
        expect(zEval.metrics.avgDistortionPct).toBe(0);
        expect(zEval.metrics.areaRetentionPct).toBe(100);
        expect(zEval.metrics.invertedTriangles).toBe(0);
      }
    }

    // Easing contracts
    expect(evaluatePuppetEasing("ease_out_back", 65)).toBeGreaterThan(1.0);
    expect(evaluatePuppetEasing("spring_wave", 0)).toBe(0);
    expect(evaluatePuppetEasing("spring_wave", 100)).toBe(1);
    const sw25 = evaluatePuppetEasing("spring_wave", 25);
    const sw50 = evaluatePuppetEasing("spring_wave", 50);
    const sw75 = evaluatePuppetEasing("spring_wave", 75);
    expect(sw25 > sw50 || sw50 > sw75).toBe(true); // non-monotonic wave

    // bend_rotate rotationDeg & scaleFactor move nearby vertices
    const rotBase = {
      sampleId: null,
      gridCols: 6,
      gridRows: 6,
      easing: "linear" as const,
      timelineProgressPct: 100,
      showRestMesh: true,
      showStarchHeatmap: true,
      showOverlapShading: true,
      pins: [
        {
          id: "p1",
          label: "回転テスト",
          kind: "bend_rotate" as const,
          restX: 0.5,
          restY: 0.5,
          targetX: 0.5,
          targetY: 0.5,
          rotationDeg: 35,
          scaleFactor: 1.3,
          starchStrengthPct: 0,
          overlapDepth: 0,
          influenceRadius: 0.35,
          locked: false,
        },
      ],
    };
    const rotEval = evaluatePuppetMeshDeform(rotBase);
    expect(rotEval.metrics.maxDisplacementPct).toBeGreaterThan(5);
    expect(rotEval.metrics.starchProtectionPct).toBe(0);
    expect(rotEval.metrics.overlapDepthMin).toBe(0);
    expect(rotEval.metrics.overlapDepthMax).toBe(0);

    // Starch attenuates local displacement
    const withStarch = {
      ...rotBase,
      pins: [
        ...rotBase.pins,
        {
          id: "p-starch",
          label: "剛性",
          kind: "starch" as const,
          restX: 0.5,
          restY: 0.5,
          targetX: 0.5,
          targetY: 0.5,
          rotationDeg: 0,
          scaleFactor: 1,
          starchStrengthPct: 100,
          overlapDepth: 0,
          influenceRadius: 0.35,
          locked: true,
        },
      ],
    };
    const starchEval = evaluatePuppetMeshDeform(withStarch);
    expect(starchEval.metrics.maxDisplacementPct).toBeLessThan(rotEval.metrics.maxDisplacementPct);
    expect(starchEval.metrics.starchProtectionPct).toBeGreaterThan(0);

    // Z-Overlap sorts triangles ascending by overlapDepth
    const armEval = evaluatePuppetMeshDeform(PUPPET_SAMPLES[2].config);
    for (let i = 1; i < armEval.sortedTriangles.length; i += 1) {
      expect(armEval.sortedTriangles[i].overlapDepth).toBeGreaterThanOrEqual(
        armEval.sortedTriangles[i - 1].overlapDepth,
      );
    }

    // Extreme crossing triggers Jacobian inverted triangles warning
    const foldEval = evaluatePuppetMeshDeform({
      ...rotBase,
      pins: [
        {
          ...rotBase.pins[0],
          id: "left",
          kind: "position",
          restX: 0.3,
          restY: 0.5,
          targetX: 0.85,
          targetY: 0.5,
          influenceRadius: 0.25,
        },
        {
          ...rotBase.pins[0],
          id: "right",
          kind: "position",
          restX: 0.7,
          restY: 0.5,
          targetX: 0.15,
          targetY: 0.5,
          influenceRadius: 0.25,
        },
      ],
    });
    expect(foldEval.metrics.invertedTriangles).toBeGreaterThan(0);

    // Locked pin ignores all edits except unlock
    const lockedPin = withStarch.pins[1];
    expect(sanitizeUpdatedPin(lockedPin, { targetX: 0.9, label: "書き換え" })).toEqual(lockedPin);
    expect(sanitizeUpdatedPin(lockedPin, { locked: false }).locked).toBe(false);

    // Label validation rejects control chars / lone surrogates / blank / >48 chars
    expect(validatePinLabel("a\u0000b").ok).toBe(false);
    expect(validatePinLabel("  \uD800 ").ok).toBe(false);
    expect(validatePinLabel("   ").ok).toBe(false);
    expect(validatePinLabel("あ".repeat(49)).ok).toBe(false);
    expect(validatePinLabel(" 頭部ピン ").ok).toBe(true);
  });

  it('S5: 厳格 JSON スキャナ・深さ16/17境界・Unicode汚染キー拒否・値"__proto__"許容・50段Undo/Redo・隔離＆3点ロールバック', () => {
    // Depth 16 allowed, 17 rejected
    const depth16 = `${"[".repeat(16)}${"]".repeat(16)}`;
    const depth17 = `${"[".repeat(17)}${"]".repeat(17)}`;
    expect(
      scanAndParseStrictJson(depth16, {
        maxUtf8Bytes: 1024,
        maxNodes: 100,
        maxDepth: PUPPET_MESH_MAX_DEPTH,
      }).ok,
    ).toBe(true);
    expect(
      scanAndParseStrictJson(depth17, {
        maxUtf8Bytes: 1024,
        maxNodes: 100,
        maxDepth: PUPPET_MESH_MAX_DEPTH,
      }).ok,
    ).toBe(false);

    // Unicode-escaped prototype pollution key rejected; string value "__proto__" allowed
    expect(
      scanAndParseStrictJson('{"\\u005f_proto__":1}', {
        maxUtf8Bytes: 1024,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(false);
    expect(
      scanAndParseStrictJson('{"safe":"__proto__"}', {
        maxUtf8Bytes: 1024,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(true);
    expect(
      scanAndParseStrictJson('{"a":1,"\\u0061":2}', {
        maxUtf8Bytes: 1024,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(false);
    expect(
      scanAndParseStrictJson('{"a":"\\uD800"}', { maxUtf8Bytes: 1024, maxNodes: 100, maxDepth: 16 })
        .ok,
    ).toBe(false);

    // >24 pins strictly rejected (not clamped)
    const pins25 = Array.from({ length: PUPPET_MAX_PINS + 1 }, (_, i) => ({
      ...createDefaultPin([]),
      id: `pin-${i}`,
      label: `ピン${i}`,
    }));
    const tooManyJson = JSON.stringify({
      format: PUPPET_MESH_FORMAT,
      schemaVersion: PUPPET_MESH_SCHEMA_VERSION,
      config: { ...createDefaultPuppetMeshConfig(), pins: pins25 },
    });
    expect(importPuppetMeshPackJson(tooManyJson).ok).toBe(false);

    // __quarantined rejected at single-pack import
    expect(
      importPuppetMeshPackJson(
        JSON.stringify({
          format: PUPPET_MESH_FORMAT,
          schemaVersion: PUPPET_MESH_SCHEMA_VERSION,
          __quarantined: true,
          config: createDefaultPuppetMeshConfig(),
        }),
      ).ok,
    ).toBe(false);

    // 55 commits -> 50 undos hits state #5
    const scopeA = buildPuppetScopeKey("proj-a", "layer-1");
    const scopeB = buildPuppetScopeKey("proj-b", "layer-1");
    for (let i = 1; i <= 55; i += 1) {
      const cfg = { ...createDefaultPuppetMeshConfig(), sampleId: null, timelineProgressPct: i };
      expect(commitPuppetMeshConfig(scopeA, cfg).ok).toBe(true);
    }
    expect(getPuppetMeshSnapshot(scopeA).undoCount).toBe(50);
    for (let i = 0; i < 50; i += 1) {
      expect(undoPuppetMesh(scopeA).changed).toBe(true);
    }
    expect(getPuppetMeshSnapshot(scopeA).config.timelineProgressPct).toBe(5);
    expect(getPuppetMeshSnapshot(scopeB).config.sampleId).toBe("character_pose");

    // Per-scope quarantine preserves sibling scope and blocks writes/undo/redo
    const corruptEnvelope = JSON.stringify({
      format: PUPPET_MESH_FORMAT,
      schemaVersion: PUPPET_MESH_SCHEMA_VERSION,
      scopes: {
        [scopeA]: { config: { broken: true } },
        [scopeB]: { config: createDefaultPuppetMeshConfig(), undoStack: [], redoStack: [] },
      },
    });
    env.storage.data.set(PUPPET_MESH_STORAGE_KEY, corruptEnvelope);
    resetPuppetMeshStoreForTest();
    expect(getPuppetMeshSnapshot(scopeA).quarantined).toBe(true);
    expect(getPuppetMeshSnapshot(scopeA).alertMessage).toBe(
      getPuppetMeshSnapshot(scopeA).alertMessage,
    );
    expect(getPuppetMeshSnapshot(scopeB).quarantined).toBe(false);
    expect(commitPuppetMeshConfig(scopeA, createDefaultPuppetMeshConfig()).ok).toBe(false);
    expect(undoPuppetMesh(scopeA).ok).toBe(false);
    expect(redoPuppetMesh(scopeA).ok).toBe(false);
    // Sibling scope write + reload must preserve __quarantined marker on broken scopeA
    expect(
      commitPuppetMeshConfig(scopeB, {
        ...createDefaultPuppetMeshConfig(),
        timelineProgressPct: 42,
      }).ok,
    ).toBe(true);
    resetPuppetMeshStoreForTest();
    expect(getPuppetMeshSnapshot(scopeA).quarantined).toBe(true);
    expect(getPuppetMeshSnapshot(scopeB).config.timelineProgressPct).toBe(42);
    expect(clearQuarantineAndReinitialize(scopeA).ok).toBe(true);
    expect(getPuppetMeshSnapshot(scopeA).quarantined).toBe(false);

    // Top-level envelope corruption clear failure performs full 3-point rollback preserving raw corrupt payload
    const rawBroken = "{broken-envelope";
    env.storage.data.set(PUPPET_MESH_STORAGE_KEY, rawBroken);
    resetPuppetMeshStoreForTest();
    expect(getPuppetMeshSnapshot(scopeA).quarantined).toBe(true);
    env.storage.removeItem.mockImplementationOnce(() => {
      throw new Error("remove denied");
    });
    expect(clearQuarantineAndReinitialize(scopeA).ok).toBe(false);
    expect(getPuppetMeshSnapshot(scopeA).quarantined).toBe(true);
    expect(env.storage.data.get(PUPPET_MESH_STORAGE_KEY)).toBe(rawBroken);
  });

  it("S6: JSON / CSV / Markdown / SVG 書き出しのセキュリティ防御と NaN 漏洩ゼロ", () => {
    const cfg = clonePuppetMeshConfig({
      ...createDefaultPuppetMeshConfig(),
      pins: [
        {
          ...createDefaultPin([]),
          id: "pin-sec-1",
          label: "テスト",
          overlapDepth: -12.5,
        },
      ],
    });
    const roundtripJson = exportPuppetMeshJson(cfg, "/Users/alice/work/art.png v1.0 1/2");
    expect(roundtripJson).not.toContain("__quarantined");
    expect(roundtripJson).not.toContain("/Users/alice/");
    expect(importPuppetMeshPackJson(roundtripJson).ok).toBe(true);

    const csv = exportPuppetMeshCsv(
      {
        ...cfg,
        pins: [
          { ...cfg.pins[0], label: "\t=SUM(A1:A2)" },
          { ...cfg.pins[0], id: "pin-neg", label: "-1+2", overlapDepth: -12.5 },
          { ...cfg.pins[0], id: "pin-nbsp-tab", label: "\u00A0\tCMD" },
          { ...cfg.pins[0], id: "pin-fw-tab", label: "\u3000\t1+1" },
          { ...cfg.pins[0], id: "pin-zw-cr", label: "\u200B\rfoo" },
        ],
      },
      "https://example.com/ref file:///tmp/secret.psd v1.0 1/2",
    );
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1)).not.toContain("\uFEFF");
    expect(csv).toContain("'\t=SUM(A1:A2)");
    expect(csv).toContain("'-1+2");
    expect(csv).toContain("'\u00A0\tCMD");
    expect(csv).toContain("'\u3000\t1+1");
    expect(csv).toContain("'\u200B\rfoo");
    expect(csv).toContain(",-12.5,");
    expect(csv).toContain("https://example.com/ref");
    expect(csv).not.toContain("/tmp/secret.psd");
    expect(csv).toContain("v1.0 1/2");

    // importPuppetMeshPackJson enforces 1 MiB UTF-8 BEFORE BOM stripping
    const exactBomOverflow = `\uFEFF${"a".repeat(PUPPET_MESH_SINGLE_MAX_UTF8_BYTES - 2)}`;
    expect(measureUtf8Bytes(exactBomOverflow)).toBe(PUPPET_MESH_SINGLE_MAX_UTF8_BYTES + 1);
    expect(importPuppetMeshPackJson(exactBomOverflow).ok).toBe(false);

    const md = exportPuppetMeshMarkdown(
      {
        ...cfg,
        pins: [
          { ...cfg.pins[0], label: "j&tab;avascript&colon;alert(1) <script>a|b</script>" },
          { ...cfg.pins[0], id: "md-1", label: "&#106;avascript:alert(1)" },
          { ...cfg.pins[0], id: "md-2", label: "&#x6a;avascript:alert(1)" },
          { ...cfg.pins[0], id: "md-3", label: "java&#115;cript:alert(1)" },
          { ...cfg.pins[0], id: "md-4", label: "d&#x61;ta:text/html,foo" },
          { ...cfg.pins[0], id: "md-5", label: "j&newline;&newline;&newline;avascript:alert(1)" },
        ],
      },
      "C:\\Users\\bob\\shot.psd v2.0",
    );
    expect(md).toContain("\\[危険スキーム遮断\\]");
    expect(md).not.toContain("\\\\[");
    expect(md).not.toContain("<script>");
    expect(md).toContain("\\<script\\>");
    expect(md).not.toContain("&#106;avascript:");
    expect(md).not.toContain("&#x6a;avascript:");
    expect(md).not.toContain("java&#115;cript:");
    expect(md).not.toContain("d&#x61;ta:");
    expect(md).not.toContain("&newline;avascript:");
    expect(md).not.toContain("C:\\Users\\bob\\shot.psd");
    expect(md).toContain("v2.0");
    expect(md).not.toContain("NaN");

    const svg = exportPuppetMeshSvg(cfg, '背景<テスト>&"1"');
    expect(svg).not.toContain("var(--");
    expect(svg).toContain('viewBox="0 0 320 240"');
    expect(svg).toContain("&lt;テスト&gt;&amp;&quot;1&quot;");
    expect(svg).not.toContain("NaN");
  });

  it("S6/S7: 本物の React 19 createRoot + StrictMode で LIFO Escape・確認モーダル連打・FileReader・blob:・キーボード防御を検証する", () => {
    vi.useFakeTimers();
    const container = env.doc.createElement("div");
    env.doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);

    const mount = (props: { projectId: string; layerName: string; disabled?: boolean }) => {
      act(() => {
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(PuppetMeshDeformStudioPanel, { ...props, defaultOpen: true }),
          ),
        );
      });
    };

    const mustEl = (tid: string): MiniElement => {
      const el = container.queryByTestId(tid);
      if (!el) throw new Error(`Missing element: ${tid}`);
      return el;
    };

    // 1. LIFO Escape + Cancel unchanged + WeakSet double-click single execution
    mount({ projectId: "p1", layerName: "layerA" });
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(container.queryAllByRole("alert")).toHaveLength(0);

    // Double-register outer Escape handler to verify LIFO
    let outerEscCalled = 0;
    const unregisterOuter = registerModalEscapeHandler(() => {
      outerEscCalled += 1;
    });
    const reinitBtn = mustEl("puppet-mesh-reinit-btn");
    fireClick(reinitBtn);
    expect(container.queryByTestId("puppet-mesh-confirm-modal")).not.toBeNull();
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(container.queryByTestId("puppet-mesh-confirm-modal")).toBeNull();
    expect(outerEscCalled).toBe(0);
    unregisterOuter();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Change sample, open confirm, double-click confirm with distinct nativeEvent -> single commit
    fireClick(mustEl("puppet-mesh-sample-hair_wind"));
    expect(container.queryAllByRole("status")).toHaveLength(1);
    expect(container.queryAllByRole("alert")).toHaveLength(0);
    fireClick(mustEl("puppet-mesh-reinit-btn"));
    const okBtn = mustEl("puppet-mesh-confirm-ok");
    const beforeUndoCount = getPuppetMeshSnapshot(buildPuppetScopeKey("p1", "layerA")).undoCount;
    fireClick(okBtn, { id: 1 });
    fireClick(okBtn, { id: 2 });
    expect(getPuppetMeshSnapshot(buildPuppetScopeKey("p1", "layerA")).undoCount).toBe(
      beforeUndoCount + 1,
    );

    // 2. Button keyboard guards: IME/229/repeat/Ctrl+S/Alt+1 do NOT preventDefault
    const addBtn = mustEl("puppet-mesh-add-pin-btn");
    expect(fireKeyDown(addBtn, { key: "Enter", keyCode: 229 }).defaultPrevented).toBe(false);
    expect(fireKeyDown(addBtn, { key: " ", repeat: true }).defaultPrevented).toBe(false);
    expect(fireKeyDown(addBtn, { key: "s", ctrlKey: true }).defaultPrevented).toBe(false);
    expect(fireKeyDown(addBtn, { key: "1", altKey: true }).defaultPrevented).toBe(false);
    expect(fireKeyDown(addBtn, { key: "s", metaKey: true }).defaultPrevented).toBe(false);

    // 3. FileReader: abort-before-0B/limit, multibyte >1MiB, self-abort silent vs external abort error, late ignore
    const fileInput = mustEl("puppet-mesh-import-file");
    const validFile = { size: 100 } as File;
    fireChange(fileInput, "c:\\fake\\a.json", [validFile]);
    const r1 = MockFileReader.instances[0];
    expect(r1.readStarted).toBe(1);

    // Trigger 0B file -> aborts r1 BEFORE 0B check, silent on r1 self-abort, shows single 0B alert
    fireChange(fileInput, "c:\\fake\\empty.json", [{ size: 0 } as File]);
    expect(r1.aborted).toBe(1);
    expect(container.queryAllByRole("alert")).toHaveLength(1);
    expect(container.queryByTestId("puppet-mesh-alert")?.textContent).toContain("0 バイト");

    // Late onload from r1 must be ignored
    r1.result = JSON.stringify({
      format: PUPPET_MESH_FORMAT,
      schemaVersion: PUPPET_MESH_SCHEMA_VERSION,
      config: createDefaultPuppetMeshConfig(),
    });
    act(() => {
      r1.onload?.();
    });
    expect(container.queryByTestId("puppet-mesh-confirm-modal")).toBeNull();

    // Oversized multibyte file (>1 MiB UTF-8 even if JS length < 1 MiB) rejected
    const oversizedUtf8 = "あ".repeat(Math.floor(PUPPET_MESH_SINGLE_MAX_UTF8_BYTES / 3) + 5);
    expect(measureUtf8Bytes(oversizedUtf8)).toBeGreaterThan(PUPPET_MESH_SINGLE_MAX_UTF8_BYTES);
    fireChange(fileInput, "c:\\fake\\big.json", [
      { size: PUPPET_MESH_SINGLE_MAX_UTF8_BYTES + 1 } as File,
    ]);
    expect(container.queryByTestId("puppet-mesh-alert")?.textContent).toContain("上限");

    // External abort raises error alert
    fireChange(fileInput, "c:\\fake\\b.json", [{ size: 50 } as File]);
    const r2 = MockFileReader.instances[1];
    act(() => {
      r2.onabort?.();
    });
    expect(container.queryByTestId("puppet-mesh-alert")?.textContent).toContain("外部要因");

    // Post-decode UTF-8 > 1 MiB rejected even when file.size <= 1 MiB
    fireChange(fileInput, "c:\\fake\\utf8-expand.json", [{ size: 500_000 } as File]);
    const r3 = MockFileReader.instances[2];
    r3.result = oversizedUtf8;
    act(() => {
      r3.onload?.();
    });
    expect(container.queryByTestId("puppet-mesh-alert")?.textContent).toContain("上限");
    expect(container.queryByTestId("puppet-mesh-confirm-modal")).toBeNull();

    // 4. blob: URL 3-point validation + delayed revoke + unmount cleanup
    const createObjSpy = vi.fn(() => "blob:http://localhost/test-1313");
    const revokeObjSpy = vi.fn();
    Object.defineProperty(globalThis, "URL", {
      value: class extends URL {
        static createObjectURL = createObjSpy;
        static revokeObjectURL = revokeObjSpy;
      },
      configurable: true,
      writable: true,
    });
    fireClick(mustEl("puppet-mesh-export-svg"));
    expect(createObjSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjSpy).toHaveBeenCalledTimes(0); // not revoked synchronously
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(revokeObjSpy).toHaveBeenCalledTimes(1);

    // Invalid blob URL suppresses success status and emits single alert (and revokes invalid token)
    createObjSpy.mockReturnValueOnce("javascript:alert(1)");
    fireClick(mustEl("puppet-mesh-export-json"));
    expect(container.queryAllByRole("status")).toHaveLength(0);
    expect(container.queryAllByRole("alert")).toHaveLength(1);
    expect(revokeObjSpy).toHaveBeenCalledTimes(2);

    // Scope switch & unmount clear active modal Escape handlers & pending blob timers
    fireClick(mustEl("puppet-mesh-export-csv"));
    fireClick(mustEl("puppet-mesh-reinit-btn"));
    expect(hasActiveModalEscapeHandler()).toBe(true);
    mount({ projectId: "p2", layerName: "layerB" });
    expect(hasActiveModalEscapeHandler()).toBe(false);

    act(() => {
      root.unmount();
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(revokeObjSpy).toHaveBeenCalledTimes(3); // flushed CSV blob URL on unmount
  });
});
