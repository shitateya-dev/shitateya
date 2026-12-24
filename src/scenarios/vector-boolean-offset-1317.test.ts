import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { PenCutoutPanel } from "../features/photo/PenCutoutPanel";
import { createDefaultPenCutoutConfig } from "../features/photo/penCutoutEngine";
import { VectorBooleanOffsetStudioPanel } from "../features/photo/VectorBooleanOffsetStudioPanel";
import {
  applyVboPreset,
  buildVboScopeKey,
  computeSvgPathNetArea,
  createDefaultVboConfig,
  evaluateVectorBoolean,
  exportVboCsv,
  exportVboMarkdown,
  exportVboPackJson,
  exportVboSvg,
  importVboPackJson,
  scanStrictVboJson,
  VBO_MAX_IMPORT_BYTES,
  VBO_MAX_JSON_DEPTH,
  VBO_MAX_JSON_NODES,
  VBO_MAX_STORAGE_BYTES,
  VBO_MAX_STORAGE_DEPTH,
  VBO_MAX_STORAGE_NODES,
  VBO_PRESETS,
  VBO_STORAGE_SCHEMA,
  VBO_UNDO_LIMIT,
  type VectorBooleanOffsetConfig,
  type VectorBooleanOp,
  validateShapeNumericField,
  validateStrictVboLabel,
  validateStyleNumericField,
} from "../features/photo/vectorBooleanOffsetEngine";
import {
  getVectorBooleanScopeSnapshot,
  resetVectorBooleanStoreForTest,
  VBO_STORAGE_KEY,
  vectorBooleanActions,
} from "../features/photo/vectorBooleanOffsetStore";

// ---------------------------------------------------------------------------
// Zero-dependency MiniDOM Harness for real React 19 createRoot + <StrictMode>
// ---------------------------------------------------------------------------

type EventListenerFn = (ev: unknown) => void;

class MiniNode {
  nodeType: number;
  nodeName: string;
  parentNode: MiniElement | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument;

  constructor(nodeType: number, nodeName: string, ownerDocument: MiniDocument) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }

  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(v: string) {
    this.childNodes = v ? [new MiniTextNode(String(v), this.ownerDocument)] : [];
  }
}

class MiniTextNode extends MiniNode {
  private _data: string;
  constructor(data: string, doc: MiniDocument) {
    super(3, "#text", doc);
    this._data = data;
  }
  get data(): string {
    return this._data;
  }
  set data(v: string) {
    this._data = String(v);
  }
  get nodeValue(): string {
    return this._data;
  }
  set nodeValue(v: string) {
    this._data = String(v);
  }
  override get textContent(): string {
    return this._data;
  }
  override set textContent(v: string) {
    this._data = String(v);
  }
}

class MiniCommentNode extends MiniNode {
  data: string;
  constructor(data: string, doc: MiniDocument) {
    super(8, "#comment", doc);
    this.data = data;
  }
  override get textContent(): string {
    return "";
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  listeners = new Map<string, EventListenerFn[]>();
  value = "";
  checked = false;
  disabled = false;
  files: { name: string; size: number; type?: string }[] | null = null;
  clicked = 0;

  constructor(tag: string, doc: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
  }

  get nodeValue(): null {
    return null;
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(v: string) {
    this.attributes.set("class", String(v));
  }

  get options(): MiniElement[] {
    return this.querySelectorAll((el) => el.tagName === "OPTION");
  }

  get selected(): boolean {
    return this.attributes.has("selected");
  }

  set selected(v: boolean) {
    if (v) this.attributes.set("selected", "");
    else this.attributes.delete("selected");
  }

  get innerHTML(): string {
    return "";
  }

  set innerHTML(_v: string) {
    this.childNodes = [];
  }

  setAttribute(k: string, v: string): void {
    const str = String(v);
    this.attributes.set(k, str);
    if (k === "value") this.value = str;
    if (k === "disabled") this.disabled = true;
    if (k === "checked") this.checked = true;
  }

  setAttributeNS(_ns: string | null, k: string, v: string): void {
    this.setAttribute(k, v);
  }

  getAttribute(k: string): string | null {
    return this.attributes.has(k) ? (this.attributes.get(k) ?? null) : null;
  }

  hasAttribute(k: string): boolean {
    return this.attributes.has(k);
  }

  removeAttribute(k: string): void {
    this.attributes.delete(k);
    if (k === "disabled") this.disabled = false;
    if (k === "checked") this.checked = false;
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
    if (idx >= 0) this.childNodes.splice(idx, 0, child);
    else this.childNodes.push(child);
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

  addEventListener(type: string, fn: EventListenerFn): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: EventListenerFn): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }

  dispatchEvent(ev: {
    type: string;
    target?: unknown;
    currentTarget?: unknown;
    bubbles?: boolean;
    defaultPrevented?: boolean;
    preventDefault?: () => void;
    stopPropagation?: () => void;
    [k: string]: unknown;
  }): boolean {
    let stopped = false;
    const eventObj: Record<string, unknown> & {
      defaultPrevented: boolean;
      preventDefault: () => void;
      stopPropagation: () => void;
    } = {
      ...ev,
      target: ev.target ?? this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        eventObj.defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
    };
    const bubble = ev.bubbles !== false;
    let cur: MiniElement | null = this;
    while (cur && !stopped) {
      eventObj.currentTarget = cur;
      const list = cur.listeners.get(ev.type) ?? [];
      for (const fn of [...list]) {
        fn(eventObj);
      }
      if (!bubble) break;
      cur = cur.parentNode;
    }
    return !eventObj.defaultPrevented;
  }

  click(): void {
    this.clicked += 1;
    if (this.tagName === "A" && this.ownerDocument.onAnchorClick) {
      this.ownerDocument.onAnchorClick(this);
    }
    if (this.disabled) return;
    const ev = { type: "click", bubbles: true, cancelable: true, target: this };
    this.dispatchEvent(ev);
  }

  querySelectorAll(predicate: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      if (node instanceof MiniElement) {
        if (predicate(node)) out.push(node);
        for (const c of node.childNodes) walk(c);
      }
    };
    for (const c of this.childNodes) walk(c);
    return out;
  }

  getByTestId(id: string): MiniElement | null {
    return this.querySelectorAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }

  getAllByRole(role: string): MiniElement[] {
    return this.querySelectorAll((el) => el.getAttribute("role") === role);
  }
}

class MiniDocument {
  nodeType = 9;
  nodeName = "#document";
  documentElement: MiniElement;
  body: MiniElement;
  defaultView: unknown;
  listeners = new Map<string, EventListenerFn[]>();
  onAnchorClick: ((a: MiniElement) => void) | null = null;
  createdAnchors: MiniElement[] = [];

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): MiniElement {
    const el = new MiniElement(tag, this);
    if (tag.toLowerCase() === "a") this.createdAnchors.push(el);
    return el;
  }

  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this, ns);
  }

  createTextNode(text: string): MiniTextNode {
    return new MiniTextNode(text, this);
  }

  createComment(text: string): MiniCommentNode {
    return new MiniCommentNode(text, this);
  }

  addEventListener(type: string, fn: EventListenerFn): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: EventListenerFn): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }

  get activeElement(): null {
    return null;
  }
}

class SpyStorage implements Storage {
  private readonly map = new Map<string, string>();
  setItemCalls = 0;
  throwOnSetItem = false;
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.setItemCalls += 1;
    if (this.throwOnSetItem) throw new Error("quota_exceeded");
    this.map.set(key, value);
  }
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;
  readStarted = false;
  readAsText(_file: unknown, _enc?: string): void {
    this.readStarted = true;
    MockFileReader.instances.push(this);
  }
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
}

function getReactProps(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  return key ? ((el as unknown as Record<string, unknown>)[key] as Record<string, unknown>) : {};
}

function mustByTestId(container: MiniElement, id: string): MiniElement {
  const el = container.getByTestId(id);
  if (!el) throw new Error(`Missing element with data-testid="${id}"`);
  return el;
}

function makeUrlProxy(
  origUrl: typeof URL,
  mockUrl: { createObjectURL: () => string; revokeObjectURL: () => void },
) {
  function urlWrapper(u: string) {
    return new origUrl(u);
  }
  return Object.assign(urlWrapper, mockUrl);
}

function fireReactClick(el: MiniElement, overrides?: Record<string, unknown>): void {
  const props = getReactProps(el);
  const onClick = props.onClick as ((e: unknown) => void) | undefined;
  if (!onClick)
    throw new Error(`Missing onClick on ${el.getAttribute("data-testid") ?? el.tagName}`);
  onClick({
    currentTarget: el,
    target: el,
    nativeEvent: { timeStamp: Math.random() },
    preventDefault: () => {},
    stopPropagation: () => {},
    ...overrides,
  });
}

function fireReactChange(el: MiniElement, value: string, checked?: boolean): void {
  const props = getReactProps(el);
  const onChange = props.onChange as ((e: unknown) => void) | undefined;
  if (!onChange)
    throw new Error(`Missing onChange on ${el.getAttribute("data-testid") ?? el.tagName}`);
  if (checked !== undefined) el.checked = checked;
  else el.value = value;
  onChange({
    target: { value, checked: checked ?? el.checked, files: el.files },
    currentTarget: { value, checked: checked ?? el.checked, files: el.files },
  });
}

function fireReactKeyDown(
  el: MiniElement,
  key: string,
  opts?: Partial<{
    isComposing: boolean;
    keyCode: number;
    repeat: boolean;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
  }>,
): { defaultPrevented: boolean } {
  const props = getReactProps(el);
  const onKeyDown = props.onKeyDown as ((e: unknown) => void) | undefined;
  const ev = {
    key,
    isComposing: opts?.isComposing ?? false,
    keyCode: opts?.keyCode ?? 0,
    repeat: opts?.repeat ?? false,
    altKey: opts?.altKey ?? false,
    ctrlKey: opts?.ctrlKey ?? false,
    metaKey: opts?.metaKey ?? false,
    nativeEvent: {
      isComposing: opts?.isComposing ?? false,
      keyCode: opts?.keyCode ?? 0,
    },
    defaultPrevented: false,
    preventDefault() {
      ev.defaultPrevented = true;
    },
    stopPropagation() {},
  };
  onKeyDown?.(ev);
  return { defaultPrevented: ev.defaultPrevented };
}

function setupGlobals() {
  const doc = new MiniDocument();
  const storage = new SpyStorage();
  const windowKeyListeners: string[] = [];
  const win = {
    document: doc,
    HTMLElement: MiniElement,
    HTMLIFrameElement: class MiniIFrame extends MiniElement {},
    SVGElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
    Text: MiniTextNode,
    addEventListener: (t: string) => {
      windowKeyListeners.push(t);
    },
    removeEventListener: () => {},
  };
  doc.defaultView = win;
  const origDescriptors = {
    document: Object.getOwnPropertyDescriptor(globalThis, "document"),
    window: Object.getOwnPropertyDescriptor(globalThis, "window"),
    localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
    FileReader: Object.getOwnPropertyDescriptor(globalThis, "FileReader"),
    HTMLElement: Object.getOwnPropertyDescriptor(globalThis, "HTMLElement"),
    SVGElement: Object.getOwnPropertyDescriptor(globalThis, "SVGElement"),
    Element: Object.getOwnPropertyDescriptor(globalThis, "Element"),
    Node: Object.getOwnPropertyDescriptor(globalThis, "Node"),
    Text: Object.getOwnPropertyDescriptor(globalThis, "Text"),
    IS_REACT_ACT_ENVIRONMENT: Object.getOwnPropertyDescriptor(
      globalThis,
      "IS_REACT_ACT_ENVIRONMENT",
    ),
  };

  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "FileReader", {
    value: MockFileReader,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "HTMLElement", { value: MiniElement, configurable: true });
  Object.defineProperty(globalThis, "SVGElement", { value: MiniElement, configurable: true });
  Object.defineProperty(globalThis, "Element", { value: MiniElement, configurable: true });
  Object.defineProperty(globalThis, "Node", { value: MiniNode, configurable: true });
  Object.defineProperty(globalThis, "Text", { value: MiniTextNode, configurable: true });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    value: true,
    configurable: true,
    writable: true,
  });

  const restore = () => {
    for (const [k, d] of Object.entries(origDescriptors)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  };
  return { doc, storage, windowKeyListeners, restore };
}

function mountStrict(
  element: ReturnType<typeof createElement>,
  doc: MiniDocument,
): {
  container: MiniElement;
  root: Root;
  rerender: (next: ReturnType<typeof createElement>) => void;
  unmount: () => void;
} {
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  let root!: Root;
  act(() => {
    root = createRoot(container as unknown as Element);
    root.render(createElement(StrictMode, null, element));
  });
  return {
    container,
    root,
    rerender: (next) => {
      act(() => {
        root.render(createElement(StrictMode, null, next));
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      if (container.parentNode) container.parentNode.removeChild(container);
    },
  };
}

describe("Issue #1317: 2Dベクターパス・ブーリアン演算＆オフセット・破線・線端／角結合スタジオ", () => {
  let env: ReturnType<typeof setupGlobals>;

  beforeEach(() => {
    MockFileReader.instances = [];
    resetVectorBooleanStoreForTest();
    env = setupGlobals();
  });

  afterEach(() => {
    env.restore();
    resetVectorBooleanStoreForTest();
  });

  it("S1: 6種見本・4演算の包含排除恒等式・4配置・非可換性・穴保持・SVG path再計算一致", () => {
    expect(VBO_PRESETS).toHaveLength(6);

    for (const preset of VBO_PRESETS) {
      const ev = evaluateVectorBoolean(preset.config);
      const m = ev.metrics;
      expect(Math.abs(m.unionArea - (m.baseArea + m.opArea - m.intersectArea))).toBeLessThanOrEqual(
        0.02,
      );
      expect(Math.abs(m.subtractArea - (m.baseArea - m.intersectArea))).toBeLessThanOrEqual(0.02);
      expect(Math.abs(m.excludeArea - (m.unionArea - m.intersectArea))).toBeLessThanOrEqual(0.02);
      const svgPathArea = computeSvgPathNetArea(ev.resultPathD);
      expect(Math.abs(svgPathArea - m.resultArea)).toBeLessThanOrEqual(0.5);
    }

    const runOps = (cfg: VectorBooleanOffsetConfig) => {
      const res: Record<VectorBooleanOp, ReturnType<typeof evaluateVectorBoolean>> = {
        union: evaluateVectorBoolean({ ...cfg, op: "union" }),
        subtract: evaluateVectorBoolean({ ...cfg, op: "subtract" }),
        intersect: evaluateVectorBoolean({ ...cfg, op: "intersect" }),
        exclude: evaluateVectorBoolean({ ...cfg, op: "exclude" }),
      };
      return res;
    };

    const base = createDefaultVboConfig();
    const sqA = {
      kind: "rounded_rect" as const,
      cx: 40,
      cy: 50,
      width: 40,
      height: 40,
      rotationDeg: 0,
      cornerRadiusPct: 0,
      sides: 4,
      innerRadiusPct: 50,
    };

    // 1. 部分重複: A=[20,60]x[30,70] (1600), B=[45,75]x[30,70] (1200), overlap=[45,60]x[30,70] (600)
    const partial = runOps({ ...base, baseShape: sqA, opShape: { ...sqA, cx: 60, width: 30 } });
    expect(partial.intersect.metrics.resultArea).toBeCloseTo(600, 1); // 15 x 40
    expect(partial.union.metrics.resultArea).toBeCloseTo(2200, 1); // 1600 + 1200 - 600
    expect(partial.subtract.metrics.resultArea).toBeCloseTo(1000, 1); // 1600 - 600
    expect(partial.exclude.metrics.resultArea).toBeCloseTo(1600, 1); // 2200 - 600

    // 非可換性: subtract(A, B) !== subtract(B, A)
    const revSub = evaluateVectorBoolean({
      ...base,
      op: "subtract",
      baseShape: { ...sqA, cx: 60, width: 30 },
      opShape: sqA,
    });
    expect(revSub.metrics.resultArea).toBeCloseTo(600, 1);
    expect(
      Math.abs(partial.subtract.metrics.resultArea - revSub.metrics.resultArea),
    ).toBeGreaterThan(300);

    // 2. 包含 B ⊂ A (穴保持)
    const contained = runOps({
      ...base,
      baseShape: { ...sqA, cx: 50, width: 60, height: 60 },
      opShape: { ...sqA, cx: 50, width: 20, height: 20 },
    });
    expect(contained.intersect.metrics.resultArea).toBeCloseTo(400, 1);
    expect(contained.union.metrics.resultArea).toBeCloseTo(3600, 1);
    expect(contained.subtract.metrics.resultArea).toBeCloseTo(3200, 1);
    expect(contained.subtract.metrics.contourCount).toBe(2);
    expect(contained.subtract.metrics.holeCount).toBe(1);
    expect(contained.exclude.metrics.contourCount).toBe(2);
    expect(contained.exclude.metrics.holeCount).toBe(1);

    // 3. 包含 A ⊂ B
    const reverseContained = runOps({
      ...base,
      baseShape: { ...sqA, cx: 50, width: 20, height: 20 },
      opShape: { ...sqA, cx: 50, width: 60, height: 60 },
    });
    expect(reverseContained.subtract.metrics.resultArea).toBeCloseTo(0, 1);
    expect(reverseContained.intersect.metrics.resultArea).toBeCloseTo(400, 1);
    expect(reverseContained.exclude.metrics.contourCount).toBe(2);

    // 4. 非重複
    const disjoint = runOps({
      ...base,
      baseShape: { ...sqA, cx: 22, width: 20, height: 20 },
      opShape: { ...sqA, cx: 78, width: 20, height: 20 },
    });
    expect(disjoint.intersect.metrics.resultArea).toBe(0);
    expect(disjoint.union.metrics.resultArea).toBeCloseTo(800, 1);
    expect(disjoint.subtract.metrics.resultArea).toBeCloseTo(400, 1);
    expect(disjoint.exclude.metrics.resultArea).toBeCloseTo(800, 1);

    // 5. 同一図形
    const identical = runOps({ ...base, baseShape: sqA, opShape: sqA });
    expect(identical.union.metrics.resultArea).toBeCloseTo(1600, 1);
    expect(identical.intersect.metrics.resultArea).toBeCloseTo(1600, 1);
    expect(identical.subtract.metrics.resultArea).toBeCloseTo(0, 1);
    expect(identical.exclude.metrics.resultArea).toBeCloseTo(0, 1);
  });

  it("S2: オフセット単調性・縮退クランプ・破線0扱い・SVG必須属性一致・fill-rule反映", () => {
    const base = applyVboPreset("icon_intersect_lens");
    const r0 = evaluateVectorBoolean({ ...base, offsetPx: 0 });
    const rPos = evaluateVectorBoolean({ ...base, offsetPx: 6 });
    const rNeg = evaluateVectorBoolean({ ...base, offsetPx: -6 });
    const rCollapse = evaluateVectorBoolean({ ...base, offsetPx: -24 });

    expect(Math.abs(r0.metrics.offsetArea - r0.metrics.resultArea)).toBeLessThanOrEqual(0.01);
    expect(rPos.metrics.offsetArea).toBeGreaterThan(r0.metrics.resultArea);
    expect(rNeg.metrics.offsetArea).toBeLessThan(r0.metrics.resultArea);
    expect(rCollapse.metrics.offsetArea).toBe(0);
    expect(rCollapse.offsetPathD).toBe("");
    expect(exportVboSvg({ ...base, offsetPx: -24 })).not.toContain("NaN");

    // Regression: over-shrinking 40x40 square / circle, sns_badge_cutout, sticker_double_offset, and CW hole inversion
    const sq40 = {
      ...base,
      op: "union" as const,
      baseShape: {
        kind: "rounded_rect" as const,
        cx: 50,
        cy: 50,
        width: 40,
        height: 40,
        rotationDeg: 0,
        cornerRadiusPct: 0,
        sides: 4,
        innerRadiusPct: 50,
      },
      opShape: {
        kind: "rounded_rect" as const,
        cx: 50,
        cy: 50,
        width: 40,
        height: 40,
        rotationDeg: 0,
        cornerRadiusPct: 0,
        sides: 4,
        innerRadiusPct: 50,
      },
    };
    expect(evaluateVectorBoolean({ ...sq40, offsetPx: -20 }).metrics.offsetArea).toBe(0);
    expect(evaluateVectorBoolean({ ...sq40, offsetPx: -21 }).metrics.offsetArea).toBe(0);
    expect(evaluateVectorBoolean({ ...sq40, offsetPx: -24 }).metrics.offsetArea).toBe(0);
    const circle40 = {
      ...sq40,
      baseShape: { ...sq40.baseShape, kind: "ellipse" as const },
      opShape: { ...sq40.opShape, kind: "ellipse" as const },
    };
    expect(evaluateVectorBoolean({ ...circle40, offsetPx: -24 }).metrics.offsetArea).toBe(0);
    expect(
      evaluateVectorBoolean({ ...applyVboPreset("sns_badge_cutout"), offsetPx: -24 }).metrics
        .offsetArea,
    ).toBe(0);
    const stickerNeg12 = evaluateVectorBoolean({
      ...applyVboPreset("sticker_double_offset"),
      offsetPx: -12,
    }).metrics.offsetArea;
    const stickerNeg18 = evaluateVectorBoolean({
      ...applyVboPreset("sticker_double_offset"),
      offsetPx: -18,
    }).metrics.offsetArea;
    expect(stickerNeg18).toBeLessThanOrEqual(stickerNeg12);
    // 60x60 with 20x20 CW hole: at offset=+24 hole vanishes cleanly => (60 + 48)^2 = 11664
    const ringCfg = {
      ...base,
      op: "subtract" as const,
      baseShape: { ...sq40.baseShape, width: 60, height: 60 },
      opShape: { ...sq40.opShape, width: 20, height: 20 },
      offsetPx: 24,
    };
    expect(evaluateVectorBoolean(ringCfg).metrics.offsetArea).toBeCloseTo(11664, 1);

    // Dash 0 => solid (no stroke-dasharray on result path; also verify guides off removes guide paths)
    const solidSvg = exportVboSvg({ ...base, dashLengthPx: 5, dashGapPx: 0 });
    const solidResultPath = solidSvg.match(/<path data-role="result"[^>]*>/)?.[0] ?? "";
    expect(solidResultPath).not.toBe("");
    expect(solidResultPath).not.toContain("stroke-dasharray=");
    const noGuideSolidSvg = exportVboSvg({
      ...base,
      showSourceGuides: false,
      dashLengthPx: 5,
      dashGapPx: 0,
    });
    expect(noGuideSolidSvg).not.toContain("stroke-dasharray=");
    const zeroStrokeSvg = exportVboSvg({ ...base, strokeWidthPx: 0 });
    expect(zeroStrokeSvg).toContain('stroke="none" stroke-width="0"');

    // Dash & lineCap/lineJoin/miterLimit/fill-rule exact match
    const dashedCfg: VectorBooleanOffsetConfig = {
      ...base,
      fillRule: "nonzero",
      strokeWidthPx: 3,
      dashLengthPx: 6,
      dashGapPx: 4,
      dashOffsetPx: -5,
      lineCap: "square",
      lineJoin: "bevel",
      miterLimit: 2.5,
      offsetPx: 4,
    };
    const dashedSvg = exportVboSvg(dashedCfg);
    expect(dashedSvg).toContain('fill-rule="nonzero"');
    expect(dashedSvg).toContain('stroke-width="3"');
    expect(dashedSvg).toContain('stroke-dasharray="6 4"');
    expect(dashedSvg).toContain('stroke-dashoffset="-5"');
    expect(dashedSvg).toContain('stroke-linecap="square"');
    expect(dashedSvg).toContain('stroke-linejoin="bevel"');
    expect(dashedSvg).toContain('stroke-miterlimit="2.5"');
    expect(dashedSvg).not.toContain("var(--");
    expect(dashedSvg).not.toContain("-0");
  });

  it("S3: ラベル・数値バリデーション（制御文字/孤立サロゲート/非有限値/範囲外）と-0正規化", () => {
    expect(validateStrictVboLabel("  通常ラベル  ")).toEqual({ ok: true, value: "通常ラベル" });
    expect(validateStrictVboLabel("\u0000先頭制御").ok).toBe(false);
    expect(validateStrictVboLabel("末尾\u0007").ok).toBe(false);
    expect(validateStrictVboLabel("孤立\uD800").ok).toBe(false);
    expect(validateStrictVboLabel("a".repeat(81)).ok).toBe(false);

    expect(validateShapeNumericField("cx", Number.NaN).ok).toBe(false);
    expect(validateShapeNumericField("cx", Number.POSITIVE_INFINITY).ok).toBe(false);
    expect(validateShapeNumericField("cx", 101).ok).toBe(false);
    expect(validateShapeNumericField("sides", 3.5).ok).toBe(false);
    const zeroRes = validateStyleNumericField("offsetPx", -0);
    expect(zeroRes.ok && Object.is(zeroRes.value, 0)).toBe(true);
    expect(validateStyleNumericField("strokeWidthPx", -1).ok).toBe(false);
  });

  it("S4: scopeKey非衝突・汚染キー6種・隔離維持・トップレベル破損3点ロールバック・50段履歴", () => {
    expect(buildVboScopeKey("a:b", "c")).not.toBe(buildVboScopeKey("a", "b:c"));

    // Save 55 undo steps => capped at 50
    for (let i = 1; i <= VBO_UNDO_LIMIT + 5; i += 1) {
      const cfg = createDefaultVboConfig();
      const res = vectorBooleanActions.updateConfig("projA", "layer1", {
        ...cfg,
        offsetPx: (i % 48) - 24,
        presetId: null,
      });
      expect(res.ok).toBe(true);
    }
    expect(getVectorBooleanScopeSnapshot("projA", "layer1").undoCount).toBe(VBO_UNDO_LIMIT);
    expect(vectorBooleanActions.undo("projA", "layer1").ok).toBe(true);
    expect(getVectorBooleanScopeSnapshot("projA", "layer1").redoCount).toBe(1);
    expect(vectorBooleanActions.redo("projA", "layer1").ok).toBe(true);

    // Pollution keys as projectId / layerName do not pollute Object.prototype
    for (const k of [
      "toString",
      "__proto__",
      "constructor",
      "prototype",
      "hasOwnProperty",
      "valueOf",
    ]) {
      const snap = getVectorBooleanScopeSnapshot(k, k);
      expect(snap.projectId).toBe("__default__");
      expect(snap.layerName).toBe("__default__");
    }

    // Single scope quarantine preserved across sibling write & remount
    resetVectorBooleanStoreForTest();
    const goodCfg = applyVboPreset("logo_exclude_mark");
    const badScopeKey = buildVboScopeKey("p1", "broken");
    const goodScopeKey = buildVboScopeKey("p1", "healthy");
    const scopesObj: Record<string, unknown> = Object.create(null);
    scopesObj[badScopeKey] = { config: { broken: true }, updatedAt: "2026-12-24T00:00:00Z" };
    scopesObj[goodScopeKey] = { config: goodCfg, updatedAt: "2026-12-24T00:00:00Z" };
    env.storage.setItem(
      VBO_STORAGE_KEY,
      JSON.stringify({ schema: VBO_STORAGE_SCHEMA, scopes: scopesObj }),
    );

    const badSnap = getVectorBooleanScopeSnapshot("p1", "broken");
    expect(badSnap.quarantined).toBe(true);
    expect(vectorBooleanActions.updateConfig("p1", "broken", goodCfg).ok).toBe(false);
    expect(vectorBooleanActions.undo("p1", "broken").ok).toBe(true);
    expect(vectorBooleanActions.importPackJson("p1", "broken", exportVboPackJson(goodCfg)).ok).toBe(
      false,
    );

    // Sibling write succeeds and preserves __quarantined marker after reload
    expect(vectorBooleanActions.applyPreset("p1", "healthy", "stamp_dashed_frame").ok).toBe(true);
    const persistedRaw = env.storage.getItem(VBO_STORAGE_KEY) ?? "";
    expect(persistedRaw).toContain('"__quarantined":true');
    resetVectorBooleanStoreForTest();
    expect(getVectorBooleanScopeSnapshot("p1", "broken").quarantined).toBe(true);
    expect(getVectorBooleanScopeSnapshot("p1", "healthy").config.presetId).toBe(
      "stamp_dashed_frame",
    );

    // Top-level corruption clear failure => full 3-point rollback
    resetVectorBooleanStoreForTest();
    env.storage.setItem(VBO_STORAGE_KEY, "{not-valid-json");
    const corruptSnap = getVectorBooleanScopeSnapshot("p1", "l1");
    expect(corruptSnap.storageCorrupted).toBe(true);
    env.storage.throwOnSetItem = true;
    const clearFail = vectorBooleanActions.clearTopLevelCorruption();
    expect(clearFail.ok).toBe(false);
    expect(getVectorBooleanScopeSnapshot("p1", "l1").storageCorrupted).toBe(true);
    expect(env.storage.getItem(VBO_STORAGE_KEY)).toBe("{not-valid-json");
  });

  it("S5: 4形式書き出し・ラウンドトリップ・厳格JSONスキャナ・CSV/Markdown防御", () => {
    const cfg: VectorBooleanOffsetConfig = {
      ...applyVboPreset("stamp_dashed_frame"),
      label: "作品ラベル v1.0 & <tag>",
    };
    const json = exportVboPackJson(cfg);
    const imported = importVboPackJson(json);
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.value).toEqual(cfg);
      expect(evaluateVectorBoolean(imported.value).metrics).toEqual(
        evaluateVectorBoolean(cfg).metrics,
      );
    }

    // Label present & escaped across all 4 formats
    const svg = exportVboSvg(cfg);
    expect(svg).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain("&amp; &lt;tag&gt;");
    expect(json).toContain("作品ラベル v1.0 & <tag>");

    // Strict JSON scanner rejections
    const scanOpts = {
      maxBytes: VBO_MAX_IMPORT_BYTES,
      maxNodes: VBO_MAX_JSON_NODES,
      maxDepth: VBO_MAX_JSON_DEPTH,
      rejectQuarantined: true,
    };
    expect(scanStrictVboJson('{"a\\nb":1}', scanOpts).ok).toBe(false);
    expect(scanStrictVboJson('{"a\\tb":1}', scanOpts).ok).toBe(false);
    expect(scanStrictVboJson('{"a\\rb":1}', scanOpts).ok).toBe(false);
    expect(scanStrictVboJson('{"a\\bb":1}', scanOpts).ok).toBe(false);
    expect(scanStrictVboJson('{"a\\fb":1}', scanOpts).ok).toBe(false);
    expect(scanStrictVboJson('{"a":"\u007f"}', scanOpts).ok).toBe(false);
    expect(scanStrictVboJson('{"a":"\u0085"}', scanOpts).ok).toBe(false);
    expect(scanStrictVboJson('{"a":"\uFEFF"}', scanOpts).ok).toBe(false);
    expect(scanStrictVboJson('{"\\u005f\\u005fproto\\u005f\\u005f":1}', scanOpts).ok).toBe(false);
    expect(scanStrictVboJson('{"toString":1}', scanOpts).ok).toBe(false);
    expect(scanStrictVboJson('{"hasOwnProperty":1}', scanOpts).ok).toBe(false);
    expect(scanStrictVboJson('{"valueOf":1}', scanOpts).ok).toBe(false);
    expect(scanStrictVboJson('{"\\u005f\\u005fquarantined":true}', scanOpts).ok).toBe(false);
    expect(scanStrictVboJson('{"a":1e309}', scanOpts).ok).toBe(false);
    expect(scanStrictVboJson('{"a":1,"\\u0061":2}', scanOpts).ok).toBe(false);
    // Ordinary string value "__proto__" allowed
    expect(scanStrictVboJson('{"label":"__proto__"}', scanOpts).ok).toBe(true);
    // BOM-prefixed > 1 MiB rejected before stripping
    const bigBomJson = `\uFEFF${" ".repeat(VBO_MAX_IMPORT_BYTES)}`;
    expect(importVboPackJson(bigBomJson).ok).toBe(false);

    // Storage limits separated (1 MiB pack vs 4 MiB storage)
    expect(VBO_MAX_STORAGE_BYTES).toBe(4 * VBO_MAX_IMPORT_BYTES);
    expect(VBO_MAX_STORAGE_NODES).toBe(100_000);
    expect(VBO_MAX_STORAGE_DEPTH).toBe(16);

    // CSV defense (single BOM, invisible + \t/\r NOT skipped, plain negative preserved, URL kept, local path redacted, trailing v1.0 kept)
    const csvTestCfg: VectorBooleanOffsetConfig = {
      ...cfg,
      label: "\u00A0\tCMD https://example.com/a file://localhost/Users/me/doc v1.0 1/2",
      offsetPx: -12.5,
    };
    const csv = exportVboCsv(csvTestCfg);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1)).not.toContain("\uFEFF");
    expect(csv).toContain("'\u00A0\tCMD");
    expect(csv).toContain("https://example.com/a");
    expect(csv).toContain("[ローカルパス除去]");
    expect(csv).not.toContain("/Users/me/doc");
    expect(csv).toContain("v1.0");
    expect(csv).toContain("1/2");
    expect(csv).toContain(",-12.5,");
    expect(exportVboCsv({ ...cfg, label: "\u3000\t1+1" })).toContain("'\u3000\t1+1");
    expect(exportVboCsv({ ...cfg, label: "\u200B\rfoo" })).toContain("'\u200B\rfoo");

    // Markdown defense (numeric & named entity chains of arbitrary length, no double escape of markers)
    const mdPayloads = [
      "&#106;avascript:alert(1)",
      "&#x6a;avascript:alert(1)",
      "java&#115;cript:alert(1)",
      "d&#x61;ta:text/html,foo",
      "j&newline;&newline;&newline;avascript:alert(1)",
      "java&tab;&nbsp;script&colon;alert(1)",
      "j\u00ADavascript:alert(1)",
      "j&#173;avascript:alert(1)",
      "j\u202Favascript:alert(1)",
      "j&#x202f;avascript:alert(1)",
      "java&#x73;javascript:cript:alert(1)",
      "/Users/secret/file.png",
    ];
    for (const p of mdPayloads) {
      const md = exportVboMarkdown({ ...cfg, label: p });
      expect(md).not.toMatch(/javascript:|vbscript:|data:|file:/i);
      expect(md).not.toContain("/Users/secret");
      expect(md).not.toContain("\\[ローカルパス除去\\]");
      expect(md).not.toContain("\\[危険スキーム遮断\\]");
    }
  });

  it("DOM/StrictMode: 折りたたみ可視性・単一role=alert/status・LIFO Escape・WeakSet単回・FileReader境界・blob検証・キーボード防御", () => {
    // 1. Collapsed initial render via PenCutoutPanel executes localStorage.setItem 0 times under StrictMode
    const penMounted = mountStrict(
      createElement(PenCutoutPanel, {
        config: createDefaultPenCutoutConfig(),
        layerName: "背景レイヤー",
        editActive: false,
        onChange: () => {},
        onToggleEditActive: () => {},
      }),
      env.doc,
    );
    expect(env.storage.setItemCalls).toBe(0);
    expect(
      penMounted.container
        .getByTestId("vector-boolean-offset-toggle")
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
    expect(env.windowKeyListeners).toEqual([]);
    penMounted.unmount();

    // 2. Corrupted storage banner + clear modal visible & operable WHILE COLLAPSED + double read StrictMode single role="alert"
    resetVectorBooleanStoreForTest();
    env.storage.setItem(VBO_STORAGE_KEY, "{broken");
    const corruptMounted = mountStrict(
      createElement(VectorBooleanOffsetStudioPanel, {
        projectId: "p1",
        layerName: "l1",
        defaultOpen: false,
      }),
      env.doc,
    );
    expect(corruptMounted.container.getByTestId("vbo-studio-body")).toBeNull();
    expect(corruptMounted.container.getAllByRole("alert")).toHaveLength(1);
    expect(corruptMounted.container.getAllByRole("status")).toHaveLength(0);
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Open clear confirm modal while collapsed, verify LIFO Escape
    const clearBtn = mustByTestId(corruptMounted.container, "vbo-clear-corruption-btn");
    act(() => fireReactClick(clearBtn));
    expect(corruptMounted.container.getByTestId("vbo-confirm-modal")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    const outerEsc = registerModalEscapeHandler(() => {});
    // Actually register inner modal then push outer to verify LIFO:
    outerEsc();
    let outerHit = false;
    const popOuter = registerModalEscapeHandler(() => {
      outerHit = true;
    });
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(outerHit).toBe(true);
    // Modal should still be open because outer was on top
    expect(corruptMounted.container.getByTestId("vbo-confirm-modal")).not.toBeNull();
    popOuter();
    // Now Escape closes modal
    act(() => {
      invokeTopModalEscapeHandler();
    });
    expect(corruptMounted.container.getByTestId("vbo-confirm-modal")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Re-open, double-click OK with different nativeEvents => single setItem execution!
    act(() => fireReactClick(mustByTestId(corruptMounted.container, "vbo-clear-corruption-btn")));
    const okBtn = mustByTestId(corruptMounted.container, "vbo-confirm-ok-btn");
    env.storage.setItemCalls = 0;
    act(() => {
      fireReactClick(okBtn, { nativeEvent: { id: 1 } });
      fireReactClick(okBtn, { nativeEvent: { id: 2 } });
    });
    expect(env.storage.setItemCalls).toBe(1);
    expect(corruptMounted.container.getAllByRole("alert")).toHaveLength(0);
    expect(corruptMounted.container.getAllByRole("status")).toHaveLength(1);
    corruptMounted.unmount();

    // 3. Expanded UI: keyboard guards, blob: 3-point validation, try/finally cleanup, FileReader abort-before-size-check & self/external abort
    const mounted = mountStrict(
      createElement(VectorBooleanOffsetStudioPanel, {
        projectId: "projX",
        layerName: "layerX",
        defaultOpen: true,
      }),
      env.doc,
    );
    const presetBtn = mustByTestId(mounted.container, "vbo-preset-manga_speech_bubble");
    expect(fireReactKeyDown(presetBtn, "Enter", { isComposing: true }).defaultPrevented).toBe(true);
    expect(fireReactKeyDown(presetBtn, "Enter", { keyCode: 229 }).defaultPrevented).toBe(true);
    expect(fireReactKeyDown(presetBtn, " ", { repeat: true }).defaultPrevented).toBe(true);
    expect(fireReactKeyDown(presetBtn, "Enter", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(fireReactKeyDown(presetBtn, "s", { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(fireReactKeyDown(presetBtn, "1", { altKey: true }).defaultPrevented).toBe(false);
    expect(fireReactKeyDown(presetBtn, "s", { metaKey: true }).defaultPrevented).toBe(false);

    // Cancel confirm modal leaves state unchanged, re-open confirms cleanly
    act(() => fireReactClick(mustByTestId(mounted.container, "vbo-preset-logo_exclude_mark")));
    expect(getVectorBooleanScopeSnapshot("projX", "layerX").config.presetId).toBe(
      "logo_exclude_mark",
    );
    act(() => fireReactClick(mustByTestId(mounted.container, "vbo-reset-btn")));
    expect(mounted.container.getByTestId("vbo-confirm-modal")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);
    // Regression: collapsing panel closes body-scoped reset modal & clears Escape handler
    act(() => fireReactClick(mustByTestId(mounted.container, "vector-boolean-offset-toggle")));
    expect(mounted.container.getByTestId("vbo-confirm-modal")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    // Re-expand and verify reset modal cancel + confirm
    act(() => fireReactClick(mustByTestId(mounted.container, "vector-boolean-offset-toggle")));
    act(() => fireReactClick(mustByTestId(mounted.container, "vbo-reset-btn")));
    act(() => fireReactClick(mustByTestId(mounted.container, "vbo-confirm-cancel-btn")));
    expect(getVectorBooleanScopeSnapshot("projX", "layerX").config.presetId).toBe(
      "logo_exclude_mark",
    );
    act(() => fireReactClick(mustByTestId(mounted.container, "vbo-reset-btn")));
    act(() => fireReactClick(mustByTestId(mounted.container, "vbo-confirm-ok-btn")));
    expect(getVectorBooleanScopeSnapshot("projX", "layerX").config.presetId).toBe(
      "sns_badge_cutout",
    );

    // blob: URL 3-point validation + try/finally anchor removal
    const origUrl = globalThis.URL;
    let revokedCount = 0;
    const mockUrl = {
      createObjectURL: () => "https://evil.example/not-blob",
      revokeObjectURL: () => {
        revokedCount += 1;
      },
    };
    Object.defineProperty(globalThis, "URL", {
      value: makeUrlProxy(origUrl, mockUrl),
      configurable: true,
    });
    act(() => fireReactClick(mustByTestId(mounted.container, "vbo-export-svg-btn")));
    expect(mounted.container.getAllByRole("alert")).toHaveLength(1);
    expect(mounted.container.getAllByRole("status")).toHaveLength(0);

    // Valid blob URL succeeds and removes anchor + revokes URL
    (globalThis.URL as unknown as { createObjectURL: () => string }).createObjectURL = () =>
      "blob:https://app.local/12345";
    revokedCount = 0;
    act(() => fireReactClick(mustByTestId(mounted.container, "vbo-export-svg-btn")));
    expect(revokedCount).toBe(1);
    expect(mounted.container.getAllByRole("status")).toHaveLength(1);
    expect(env.doc.body.querySelectorAll((el) => el.tagName === "A")).toHaveLength(0);
    Object.defineProperty(globalThis, "URL", { value: origUrl, configurable: true });

    // FileReader: abort active reader BEFORE 0B / oversized check; self abort silent vs external abort error
    const fileInput = mustByTestId(mounted.container, "vbo-import-file-input");
    fileInput.files = [{ name: "a.json", size: 100 }];
    act(() => fireReactChange(fileInput, ""));
    const reader1 = MockFileReader.instances[0];
    expect(reader1).toBeDefined();

    // Oversized file (1,048,577 B) aborts reader1 first!
    fileInput.files = [{ name: "big.json", size: VBO_MAX_IMPORT_BYTES + 1 }];
    act(() => fireReactChange(fileInput, ""));
    expect(reader1.aborted).toBe(true);
    expect(mounted.container.getAllByRole("alert")[0].textContent).toContain("上限");

    // 0 B file rejected after starting a valid reader
    fileInput.files = [{ name: "b.json", size: 50 }];
    act(() => fireReactChange(fileInput, ""));
    const reader2 = MockFileReader.instances[1];
    fileInput.files = [{ name: "empty.json", size: 0 }];
    act(() => fireReactChange(fileInput, ""));
    expect(reader2.aborted).toBe(true);
    expect(mounted.container.getAllByRole("alert")[0].textContent).toContain("空のファイル");

    // Late onload from aborted reader2 is ignored
    reader2.result = exportVboPackJson(applyVboPreset("icon_intersect_lens"));
    act(() => reader2.onload?.());
    expect(mounted.container.getByTestId("vbo-confirm-modal")).toBeNull();

    // External onabort shows error
    fileInput.files = [{ name: "c.json", size: 50 }];
    act(() => fireReactChange(fileInput, ""));
    const reader3 = MockFileReader.instances[2];
    act(() => reader3.onabort?.());
    expect(mounted.container.getAllByRole("alert")[0].textContent).toContain("中断");

    // BOM-only rejected & decoded UTF-8 > 1 MiB rejected
    fileInput.files = [{ name: "bom.json", size: 3 }];
    act(() => fireReactChange(fileInput, ""));
    const reader4 = MockFileReader.instances[3];
    reader4.result = "\uFEFF   ";
    act(() => reader4.onload?.());
    expect(mounted.container.getAllByRole("alert")[0].textContent).toContain("BOMのみ");

    fileInput.files = [{ name: "utf8.json", size: 100 }];
    act(() => fireReactChange(fileInput, ""));
    const reader5 = MockFileReader.instances[4];
    reader5.result = `{"x":"${"あ".repeat(400_000)}"}`;
    act(() => reader5.onload?.());
    expect(mounted.container.getAllByRole("alert")[0].textContent).toContain("復号後");

    // Unmount cleans up modal Escape & aborts active reader
    fileInput.files = [{ name: "d.json", size: 50 }];
    act(() => fireReactChange(fileInput, ""));
    const reader6 = MockFileReader.instances[5];
    mounted.unmount();
    expect(reader6.aborted).toBe(true);
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(env.windowKeyListeners).toEqual([]);
  });

  it("S6: 新規ファイル規約（theme.css変数のみ・禁止CSS/属性ゼロ）と既存閉鎖HTML契約", () => {
    const themeCss = readFileSync(resolve("src/styles/theme.css"), "utf8");
    const definedVars = new Set(
      Array.from(themeCss.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)).map((m) => m[1]),
    );
    const panelSrc = readFileSync(
      resolve("src/features/photo/VectorBooleanOffsetStudioPanel.tsx"),
      "utf8",
    );

    // Every var(--xxx) used in panelSrc must be defined in theme.css
    const usedVars = Array.from(panelSrc.matchAll(/var\((--[a-zA-Z0-9-]+)\)/g)).map((m) => m[1]);
    for (const v of usedVars) {
      expect(definedVars.has(v), `Undefined CSS var: ${v}`).toBe(true);
    }

    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    expect(panelSrc).not.toContain("rgba(");
    expect(panelSrc).not.toMatch(/text-\[(?:[0-9]|0?\.\d+)px\]/);
    expect(panelSrc).not.toMatch(/\d+\.\d+px/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelSrc).not.toMatch(/\bopacity-(?:30|40|45|50|60|70|80|95)\b/);
    expect(panelSrc).not.toContain("truncate");
    expect(panelSrc).not.toContain("maxLength=");
    expect(panelSrc).not.toMatch(/\b(?:bg|border|text)-(?:white|black)\b/);
    expect(panelSrc).not.toContain('window.addEventListener("keydown"');
    expect(panelSrc).toContain("useId()");
    expect(panelSrc).toContain("break-words");

    // Existing PenCutoutPanel closed HTML contract
    const closedHtml = renderToStaticMarkup(
      createElement(PenCutoutPanel, {
        config: createDefaultPenCutoutConfig(),
        layerName: "テスト",
        editActive: false,
        onChange: () => {},
        onToggleEditActive: () => {},
      }),
    );
    expect(closedHtml).not.toContain("重複時");
    expect(closedHtml).not.toContain("text-[var(--text-muted)]");
    expect(closedHtml).not.toContain("disabled:opacity-45");
  });
});
