import fs from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { BoneDeformEvalPanel } from "../features/photo/BoneDeformEvalPanel";
import { SkeletonIkRigStudioPanel } from "../features/photo/SkeletonIkRigStudioPanel";
import {
  addIkBone,
  cloneIkRigConfig,
  createDefaultIkRigConfig,
  evaluateIkEasing,
  exportIkRigCsv,
  exportIkRigJson,
  exportIkRigMarkdown,
  exportIkRigSvg,
  getIkSampleSpec,
  IK_MAX_BONES,
  IK_MAX_DEPTH,
  IK_MIN_BONES,
  IK_RIG_FORMAT,
  IK_RIG_SCHEMA_VERSION,
  IK_SAMPLES,
  IK_SINGLE_MAX_NODES,
  IK_SINGLE_MAX_UTF8_BYTES,
  IK_STORAGE_MAX_NODES,
  IK_STORAGE_MAX_UTF8_BYTES,
  IK_TOLERANCE_PX,
  importIkRigPackJson,
  measureUtf8Bytes,
  removeIkBone,
  scanAndParseStrictJson,
  shortestAngleDeltaDeg,
  solveSkeletonIkRig,
  updateIkBone,
  validateBoneLabel,
} from "../features/photo/skeletonIkRigEngine";
import {
  buildIkScopeKey,
  clearIkQuarantineAndReinitialize,
  commitIkRigConfig,
  getIkRigSnapshot,
  IK_RIG_HISTORY_LIMIT,
  IK_RIG_STORAGE_KEY,
  redoIkRig,
  resetIkRigStoreForTest,
  undoIkRig,
} from "../features/photo/skeletonIkRigStore";

// =============================================================================
// Zero-dependency MiniDoc / MiniElement harness for real React 19 createRoot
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
  onClickHook: (() => void) | null = null;

  constructor(tagName: string, ownerDocument: MiniDoc, namespaceURI: string | null = null) {
    super(1, ownerDocument);
    this.tagName = namespaceURI ? tagName : tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
  }
  get nodeName(): string {
    return this.tagName;
  }
  get options(): MiniElement[] {
    return this.querySelectorAll((el) => el.tagName === "OPTION");
  }
  get selectedIndex(): number {
    return this.options.findIndex((o) => o.selected);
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
    if (v.length > 0) this.appendChild(new MiniText(String(v), this.ownerDocument));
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
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(v: string) {
    this.attributes.set("class", String(v));
  }
  appendChild<T extends MiniNode>(child: T): T {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    child.parentNode?.removeChild(child);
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
  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((l) => l.fn !== fn || l.capture !== capture),
    );
  }
  dispatchEvent(ev: {
    type: string;
    target?: unknown;
    currentTarget?: unknown;
    bubbles?: boolean;
    cancelable?: boolean;
    defaultPrevented?: boolean;
    preventDefault?: () => void;
    stopPropagation?: () => void;
    [k: string]: unknown;
  }): boolean {
    ev.target ??= this;
    ev.defaultPrevented ??= false;
    let stopped = false;
    ev.preventDefault = () => {
      ev.defaultPrevented = true;
    };
    ev.stopPropagation = () => {
      stopped = true;
    };
    const path: MiniElement[] = [];
    let cur: MiniElement | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    // Capture phase
    for (let i = path.length - 1; i >= 0; i -= 1) {
      const node = path[i];
      ev.currentTarget = node;
      for (const l of [...(node.listeners.get(ev.type) ?? [])]) {
        if (l.capture) l.fn.call(node, ev);
      }
      if (stopped) return !ev.defaultPrevented;
    }
    // Bubble phase
    for (let i = 0; i < path.length; i += 1) {
      const node = path[i];
      ev.currentTarget = node;
      for (const l of [...(node.listeners.get(ev.type) ?? [])]) {
        if (!l.capture) l.fn.call(node, ev);
      }
      if (stopped || ev.bubbles === false) break;
    }
    return !ev.defaultPrevented;
  }
  click(): void {
    this.clicked += 1;
    if (this.onClickHook) this.onClickHook();
    if (this.ownerDocument.onAnchorClick && this.tagName === "A") {
      this.ownerDocument.onAnchorClick(this);
    }
    this.dispatchEvent({ type: "click", bubbles: true, cancelable: true, button: 0 });
  }
  querySelectorAll(pred: (el: MiniElement) => boolean, out: MiniElement[] = []): MiniElement[] {
    for (const ch of this.childNodes) {
      if (ch instanceof MiniElement) {
        if (pred(ch)) out.push(ch);
        ch.querySelectorAll(pred, out);
      }
    }
    return out;
  }
  byTestId(id: string): MiniElement | null {
    return this.querySelectorAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
  allByRole(role: string): MiniElement[] {
    return this.querySelectorAll((el) => el.getAttribute("role") === role);
  }
}

class MiniDoc {
  nodeType = 9;
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  listeners = new Map<string, MiniListener[]>();
  onAnchorClick: ((anchor: MiniElement) => void) | null = null;
  createdAnchors: MiniElement[] = [];

  defaultView: unknown = null;
  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string): MiniElement {
    const el = new MiniElement(tag, this);
    if (el.tagName === "A") this.createdAnchors.push(el);
    return el;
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
  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((l) => l.fn !== fn || l.capture !== capture),
    );
  }
}

class MockStorage implements Storage {
  private map = new Map<string, string>();
  setItemCalls = 0;
  removeItemCalls = 0;
  failNextSetItem = false;
  failNextRemoveItem = false;

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.removeItemCalls += 1;
    if (this.failNextRemoveItem) {
      throw new Error("Simulated removeItem failure");
    }
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.setItemCalls += 1;
    if (this.failNextSetItem) {
      throw new Error("Simulated QuotaExceededError");
    }
    this.map.set(key, String(value));
  }
  seedRaw(key: string, value: string): void {
    this.map.set(key, value);
  }
}

interface MockReaderInstance {
  result: string | ArrayBuffer | null;
  onload: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onabort: ((ev: unknown) => void) | null;
  aborted: boolean;
  readAsText: (file: File, encoding?: string) => void;
  abort: () => void;
}

function getReactPropsKey(el: MiniElement): string | undefined {
  return Object.keys(el).find((k) => k.startsWith("__reactProps$"));
}

function callReactOnChange(el: MiniElement, value: string): void {
  el.value = value;
  const key = getReactPropsKey(el);
  if (!key) throw new Error("Missing React props on element");
  const props = (el as unknown as Record<string, Record<string, unknown>>)[key];
  const fn = props?.onChange as ((ev: unknown) => void) | undefined;
  if (fn) {
    fn({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} });
  }
}

function callReactOnBlur(el: MiniElement): void {
  const key = getReactPropsKey(el);
  if (!key) return;
  const props = (el as unknown as Record<string, Record<string, unknown>>)[key];
  const fn = props?.onBlur as ((ev: unknown) => void) | undefined;
  if (fn) fn({ target: el, currentTarget: el });
}

function callReactOnKeyDown(
  el: MiniElement,
  overrides: Record<string, unknown>,
): { prevented: boolean } {
  const key = getReactPropsKey(el);
  if (!key) throw new Error("Missing React props on element");
  const props = (el as unknown as Record<string, Record<string, unknown>>)[key];
  const fn = props?.onKeyDown as ((ev: unknown) => void) | undefined;
  let prevented = false;
  if (fn) {
    fn({
      key: "Enter",
      repeat: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      isComposing: false,
      nativeEvent: { isComposing: false, keyCode: 13 },
      currentTarget: el,
      target: el,
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {},
      ...overrides,
    });
  }
  return { prevented };
}

function callReactOnClickRaw(el: MiniElement, nativeTag: string): void {
  const key = getReactPropsKey(el);
  if (!key) throw new Error("Missing React props on element");
  const props = (el as unknown as Record<string, Record<string, unknown>>)[key];
  const fn = props?.onClick as ((ev: unknown) => void) | undefined;
  if (fn) {
    fn({
      nativeEvent: { id: nativeTag },
      currentTarget: el,
      target: el,
      preventDefault() {},
      stopPropagation() {},
    });
  }
}

function callReactFileChange(el: MiniElement, file: File | null): void {
  el.files = file ? [file] : [];
  el.value = file ? `C:\\fakepath\\${file.name}` : "";
  const key = getReactPropsKey(el);
  if (!key) throw new Error("Missing React props on element");
  const props = (el as unknown as Record<string, Record<string, unknown>>)[key];
  const fn = props?.onChange as ((ev: unknown) => void) | undefined;
  if (fn) {
    fn({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} });
  }
}

const POLLUTED_6 = [
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
] as const;

let doc: MiniDoc;
let storage: MockStorage;
let readers: MockReaderInstance[];
let prevWindow: unknown;
let prevDocument: unknown;
let prevLocalStorage: unknown;
let prevFileReader: unknown;
let prevActEnv: unknown;
let prevHTMLElement: unknown;
let prevElement: unknown;
let prevCreateObjUrl: unknown;
let prevRevokeObjUrl: unknown;
let windowKeydownCount = 0;

function installEnv(): void {
  const g = globalThis as Record<string, unknown>;
  prevWindow = g.window;
  prevDocument = g.document;
  prevLocalStorage = g.localStorage;
  prevFileReader = g.FileReader;
  prevActEnv = g.IS_REACT_ACT_ENVIRONMENT;
  prevHTMLElement = g.HTMLElement;
  prevElement = g.Element;
  prevCreateObjUrl = URL.createObjectURL;
  prevRevokeObjUrl = URL.revokeObjectURL;

  doc = new MiniDoc();
  storage = new MockStorage();
  readers = [];
  windowKeydownCount = 0;

  const mockWindow = {
    document: doc,
    localStorage: storage,
    HTMLIFrameElement: class MockIFrame {},
    addEventListener(type: string) {
      if (type === "keydown") windowKeydownCount += 1;
    },
    removeEventListener() {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  doc.defaultView = mockWindow;

  class MockFileReader implements MockReaderInstance {
    result: string | ArrayBuffer | null = null;
    onload: ((ev: unknown) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    onabort: ((ev: unknown) => void) | null = null;
    aborted = false;
    defaultView: unknown = null;
    constructor() {
      readers.push(this);
    }
    readAsText() {}
    abort() {
      this.aborted = true;
      if (this.onabort) this.onabort({});
    }
  }

  g.IS_REACT_ACT_ENVIRONMENT = true;
  g.document = doc;
  g.window = mockWindow;
  g.localStorage = storage;
  g.FileReader = MockFileReader;
  g.HTMLElement = MiniElement;
  g.Element = MiniElement;

  resetIkRigStoreForTest();
}

function restoreEnv(): void {
  const g = globalThis as Record<string, unknown>;
  g.window = prevWindow;
  g.document = prevDocument;
  g.localStorage = prevLocalStorage;
  g.FileReader = prevFileReader;
  g.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  g.HTMLElement = prevHTMLElement;
  g.Element = prevElement;
  URL.createObjectURL = prevCreateObjUrl as typeof URL.createObjectURL;
  URL.revokeObjectURL = prevRevokeObjUrl as typeof URL.revokeObjectURL;
  resetIkRigStoreForTest();
}

function mountStrict(el: ReturnType<typeof createElement>) {
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  act(() => {
    root.render(createElement(StrictMode, null, el));
  });
  return {
    container,
    rerender(next: ReturnType<typeof createElement>) {
      act(() => {
        root.render(createElement(StrictMode, null, next));
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

const REPO_ROOT = path.resolve(__dirname, "../..");

beforeEach(() => {
  installEnv();
});

afterEach(() => {
  while (hasActiveModalEscapeHandler()) {
    invokeTopModalEscapeHandler();
  }
  restoreEnv();
});

describe("Issue #1333: 2DスケルトンIKリギングスタジオ総合シナリオ", () => {
  it("シナリオ 1: 初期折りたたみゼロ書込・切替ゼロ書込・破損時の常時可視性とモーダル開閉契約", () => {
    const h = mountStrict(
      createElement(BoneDeformEvalPanel, { projectId: "proj-a", disabled: false }),
    );
    expect(h.container.byTestId("skeleton-ik-rig-panel")).not.toBeNull();
    expect(h.container.byTestId("skeleton-ik-rig-toggle")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(h.container.byTestId("skeleton-ik-rig-body")).toBeNull();
    expect(storage.setItemCalls).toBe(0);
    expect(windowKeydownCount).toBe(0);

    // 折りたたみ維持のまま projectId A -> B 切替でも 0 書込
    h.rerender(createElement(BoneDeformEvalPanel, { projectId: "proj-b", disabled: false }));
    expect(storage.setItemCalls).toBe(0);
    h.unmount();

    // 破損データ投入 -> 初期折りたたみ状態でも setItem 0回 & role="alert" バナーと解除確認モーダルが可視
    resetIkRigStoreForTest();
    storage.seedRaw(IK_RIG_STORAGE_KEY, "{corrupt-envelope");
    const h2 = mountStrict(
      createElement(SkeletonIkRigStudioPanel, { projectId: "proj-corrupt", disabled: false }),
    );
    expect(storage.setItemCalls).toBe(0);
    expect(h2.container.byTestId("skeleton-ik-rig-toggle")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(h2.container.byTestId("skeleton-ik-quarantine-banner")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(h2.container.allByRole("alert")).toHaveLength(1);

    // 折りたたみ状態のまま解除確認モーダルを開く -> 可視 & Escape 登録済み
    act(() => {
      h2.container.byTestId("skeleton-ik-quarantine-clear-btn")?.click();
    });
    expect(h2.container.byTestId("skeleton-ik-confirm-modal")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // 展開 -> 再度折りたたむと隔離解除確認モーダルは維持される
    act(() => {
      h2.container.byTestId("skeleton-ik-rig-toggle")?.click();
    });
    expect(h2.container.byTestId("skeleton-ik-rig-body")).not.toBeNull();
    act(() => {
      h2.container.byTestId("skeleton-ik-rig-toggle")?.click();
    });
    expect(h2.container.byTestId("skeleton-ik-rig-body")).toBeNull();
    expect(h2.container.byTestId("skeleton-ik-confirm-modal")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // Escape で閉じられる
    act(() => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(h2.container.byTestId("skeleton-ik-confirm-modal")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(storage.setItemCalls).toBe(0);
    h2.unmount();

    // 正常時に展開して本体専用確認モーダル（初期化）を開いた状態で折りたたむと自動閉鎖され Escape も解除される
    resetIkRigStoreForTest();
    storage.clear();
    const h3 = mountStrict(
      createElement(SkeletonIkRigStudioPanel, { projectId: "proj-normal", disabled: false }),
    );
    act(() => {
      h3.container.byTestId("skeleton-ik-rig-toggle")?.click();
    });
    act(() => {
      h3.container.byTestId("skeleton-ik-reset-btn")?.click();
    });
    expect(h3.container.byTestId("skeleton-ik-confirm-modal")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);
    act(() => {
      h3.container.byTestId("skeleton-ik-rig-toggle")?.click();
    });
    expect(h3.container.byTestId("skeleton-ik-confirm-modal")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    h3.unmount();
  });

  it("シナリオ 2: 6種見本・2-Bone余弦定理厳密解・ポール外積反転・特異点・角度制限・FABRIK定量検証", () => {
    expect(IK_SAMPLES).toHaveLength(6);
    for (const s of IK_SAMPLES) {
      const sol = solveSkeletonIkRig(s.config);
      expect(Number.isFinite(sol.metrics.endEffectorErrorPx)).toBe(true);
      expect(Number.isFinite(sol.metrics.effectiveStretchRatio)).toBe(true);
      expect(sol.joints[0].x).toBeCloseTo(s.config.rootX, 6);
      expect(sol.joints[0].y).toBeCloseTo(s.config.rootY, 6);
    }

    // 2-Bone 到達圏内厳密解 (< 1e-4 px) & ポール方向反転 (符号付き外積の符号反転)
    const armCw = getIkSampleSpec("character_arm_reach").config;
    const armCcw = { ...cloneIkRigConfig(armCw), poleDirection: "ccw" as const };
    const solCw = solveSkeletonIkRig(armCw);
    const solCcw = solveSkeletonIkRig(armCcw);
    expect(solCw.metrics.endEffectorErrorPx).toBeLessThan(1e-4);
    expect(solCcw.metrics.endEffectorErrorPx).toBeLessThan(1e-4);
    expect(solCw.metrics.effectiveStretchRatio).toBe(1);
    expect(Math.sign(solCw.poleCrossProduct)).toBe(-Math.sign(solCcw.poleCrossProduct));
    expect(Math.abs(solCw.poleCrossProduct)).toBeGreaterThan(1);

    // 2-Bone 特異点 (target === root / 内側限界 |L1-L2| / 外側限界 L1+L2 / L1<L2 内側限界) 非 NaN & 精密収束
    for (const pt of [
      { x: armCw.rootX, y: armCw.rootY },
      { x: armCw.rootX + 12, y: armCw.rootY },
      { x: armCw.rootX + 164, y: armCw.rootY },
    ]) {
      const singSol = solveSkeletonIkRig({
        ...cloneIkRigConfig(armCw),
        targetX: pt.x,
        targetY: pt.y,
      });
      for (const j of singSol.joints) {
        expect(Number.isFinite(j.x)).toBe(true);
        expect(Number.isFinite(j.y)).toBe(true);
      }
      expect(Number.isFinite(singSol.metrics.endEffectorErrorPx)).toBe(true);
    }
    // L1 < L2 内側限界 (L1=40, L2=100, target=(60,0)) で跳ねなく到達誤差 < 1e-4 px
    const innerShortFirst = solveSkeletonIkRig({
      ...cloneIkRigConfig(armCw),
      rootX: 0,
      rootY: 0,
      targetX: 60,
      targetY: 0,
      bones: [
        { ...armCw.bones[0], lengthPx: 40, minAngleDeg: -180, maxAngleDeg: 180, locked: false },
        { ...armCw.bones[1], lengthPx: 100, minAngleDeg: -180, maxAngleDeg: 180, locked: false },
      ],
    });
    expect(innerShortFirst.metrics.endEffectorErrorPx).toBeLessThan(1e-4);

    // 2-Bone ストレッチ有効/無効 & 上限頭打ち
    const stretchCfg = getIkSampleSpec("elastic_stretch_punch").config;
    const stretched = solveSkeletonIkRig(stretchCfg);
    expect(stretched.metrics.effectiveStretchRatio).toBeGreaterThan(1);
    expect(stretched.metrics.effectiveStretchRatio).toBeLessThanOrEqual(stretchCfg.maxStretchRatio);

    const farStretch = solveSkeletonIkRig({
      ...cloneIkRigConfig(stretchCfg),
      targetX: stretchCfg.rootX + 600,
      targetY: stretchCfg.rootY,
    });
    expect(farStretch.metrics.effectiveStretchRatio).toBeCloseTo(stretchCfg.maxStretchRatio, 6);

    const noStretchFar = solveSkeletonIkRig({
      ...cloneIkRigConfig(stretchCfg),
      allowStretch: false,
      targetX: stretchCfg.rootX + 400,
      targetY: stretchCfg.rootY,
    });
    expect(noStretchFar.metrics.effectiveStretchRatio).toBe(1);
    const tipNoStretch = noStretchFar.joints[noStretchFar.joints.length - 1];
    expect(
      Math.hypot(tipNoStretch.x - stretchCfg.rootX, tipNoStretch.y - stretchCfg.rootY),
    ).toBeCloseTo(noStretchFar.metrics.totalChainLengthPx, 4);

    // 2-Bone 3本以上チェーン時は上位ボーンが FK 角度維持
    const threeBone2Bone = solveSkeletonIkRig({
      ...cloneIkRigConfig(getIkSampleSpec("robot_arm_clamped").config),
      solverMode: "two_bone_analytic",
    });
    expect(threeBone2Bone.bones[0].relativeAngleDeg).toBeCloseTo(
      threeBone2Bone.bones[0].fkRelativeAngleDeg,
      6,
    );

    // 2-Bone ロック時はロック関節角度を厳密維持
    const lockFirst = cloneIkRigConfig(armCw);
    const lockFirstBones = lockFirst.bones.map((b, i) => (i === 0 ? { ...b, locked: true } : b));
    const solLockFirst = solveSkeletonIkRig({ ...lockFirst, bones: lockFirstBones });
    expect(solLockFirst.bones[0].relativeAngleDeg).toBeCloseTo(lockFirstBones[0].fkAngleDeg, 6);

    // FABRIK 5関節尻尾 & 6関節リボン定量収束検証
    for (const sid of ["tail_5joint_chain", "ribbon_wave_chain"] as const) {
      const cfg = getIkSampleSpec(sid).config;
      const sol = solveSkeletonIkRig(cfg);
      expect(sol.metrics.endEffectorErrorPx).toBeLessThanOrEqual(IK_TOLERANCE_PX);
      expect(sol.metrics.iterationsUsed).toBeGreaterThanOrEqual(1);
      expect(sol.metrics.iterationsUsed).toBeLessThanOrEqual(cfg.maxIterations);
      expect(sol.joints[0].x).toBeCloseTo(cfg.rootX, 6);
      expect(sol.joints[0].y).toBeCloseTo(cfg.rootY, 6);
      for (const b of sol.bones) {
        expect(Math.hypot(b.endX - b.startX, b.endY - b.startY)).toBeCloseTo(b.restLengthPx, 3);
        expect(b.relativeAngleDeg).toBeGreaterThanOrEqual(b.minAngleDeg - 1e-6);
        expect(b.relativeAngleDeg).toBeLessThanOrEqual(b.maxAngleDeg + 1e-6);
      }
      expect(sol.metrics.clampedJointCount).toBe(sol.bones.filter((b) => b.clamped).length);
    }

    // FABRIK 全ボーンロック時は FK 不変・反復 0 回
    const robot = getIkSampleSpec("robot_arm_clamped").config;
    const allLocked = solveSkeletonIkRig({
      ...cloneIkRigConfig(robot),
      bones: robot.bones.map((b) => ({ ...b, locked: true })),
    });
    expect(allLocked.metrics.iterationsUsed).toBe(0);
    for (const b of allLocked.bones) {
      expect(b.relativeAngleDeg).toBeCloseTo(b.fkRelativeAngleDeg, 6);
    }
    // ロボットアーム角度制限ヒット数と実クランプ件数一致
    const robotSol = solveSkeletonIkRig(robot);
    expect(robotSol.metrics.clampedJointCount).toBeGreaterThanOrEqual(1);
    expect(robotSol.metrics.clampedJointCount).toBe(robotSol.bones.filter((b) => b.clamped).length);
  });

  it("シナリオ 3: FK/IK 最短弧ブレンド・ポーズ補間イージング・ボーン編集バリデーション", () => {
    // 最短弧補間: -170° -> +170° の 50% は 0° 側でなく ±180° 側を通る
    expect(Math.abs(shortestAngleDeltaDeg(-170, 170))).toBe(20);
    const baseCfg = cloneIkRigConfig(getIkSampleSpec("character_arm_reach").config);
    const solFk = solveSkeletonIkRig({ ...baseCfg, fkIkBlendPct: 0 });
    const solIk = solveSkeletonIkRig({ ...baseCfg, fkIkBlendPct: 100 });
    const fkTip = solFk.fkJoints[solFk.fkJoints.length - 1];
    const blendedTip0 = solFk.joints[solFk.joints.length - 1];
    const ikTip = solIk.ikJoints[solIk.ikJoints.length - 1];
    const blendedTip100 = solIk.joints[solIk.joints.length - 1];
    expect(Math.hypot(fkTip.x - blendedTip0.x, fkTip.y - blendedTip0.y)).toBeLessThan(1e-6);
    expect(Math.hypot(ikTip.x - blendedTip100.x, ikTip.y - blendedTip100.y)).toBeLessThan(1e-6);
    expect(solIk.metrics.fkIkTipDeltaPx).toBeCloseTo(
      Math.hypot(fkTip.x - ikTip.x, fkTip.y - ikTip.y),
      6,
    );

    // イージング差・ease_out_back オーバーシュート
    expect(evaluateIkEasing("linear", 0)).toBe(0);
    expect(evaluateIkEasing("linear", 100)).toBe(1);
    expect(evaluateIkEasing("linear", 25)).not.toBeCloseTo(evaluateIkEasing("ease_in_out", 25), 3);
    expect(evaluateIkEasing("ease_out_back", 60)).toBeGreaterThan(1);

    // ボーン追加上限8・削除下限2・min>max 拒否・不正ラベル拒否
    let cfg = createDefaultIkRigConfig();
    while (cfg.bones.length < IK_MAX_BONES) {
      const added = addIkBone(cfg);
      expect(added.ok).toBe(true);
      if (added.ok) cfg = added.config;
    }
    expect(addIkBone(cfg).ok).toBe(false);
    while (cfg.bones.length > IK_MIN_BONES) {
      const rem = removeIkBone(cfg, cfg.bones[cfg.bones.length - 1].id);
      expect(rem.ok).toBe(true);
      if (rem.ok) cfg = rem.config;
    }
    expect(removeIkBone(cfg, cfg.bones[0].id).ok).toBe(false);
    expect(updateIkBone(cfg, cfg.bones[0].id, { minAngleDeg: 50, maxAngleDeg: -10 }).ok).toBe(
      false,
    );
    expect(validateBoneLabel("   ").ok).toBe(false);
    expect(validateBoneLabel("bad\u0000label").ok).toBe(false);
    expect(validateBoneLabel("bad\uD800label").ok).toBe(false);

    // 無効数値入力 -> role="alert" 表示 -> onBlur で解除 & 復旧
    const h = mountStrict(
      createElement(SkeletonIkRigStudioPanel, { projectId: "proj-num", disabled: false }),
    );
    act(() => {
      h.container.byTestId("skeleton-ik-rig-toggle")?.click();
    });
    const txInput = h.container.byTestId("skeleton-ik-target-x");
    if (!txInput) throw new Error("missing targetX input");
    act(() => {
      callReactOnChange(txInput, "99999");
    });
    expect(h.container.byTestId("skeleton-ik-notice")?.getAttribute("role")).toBe("alert");
    act(() => {
      callReactOnBlur(txInput);
    });
    expect(h.container.byTestId("skeleton-ik-notice")).toBeNull();
    expect(txInput.value).toBe(String(createDefaultIkRigConfig().targetX));

    // 無効数値入力のまま onBlur せず別作品 (同じ targetX=212) へ切替 -> 下書きが有効値へ復帰
    act(() => {
      callReactOnChange(txInput, "99999");
    });
    expect(txInput.value).toBe("99999");
    h.rerender(
      createElement(SkeletonIkRigStudioPanel, { projectId: "proj-num-b", disabled: false }),
    );
    expect(h.container.byTestId("skeleton-ik-notice")).toBeNull();
    expect(h.container.byTestId("skeleton-ik-target-x")?.value).toBe(
      String(createDefaultIkRigConfig().targetX),
    );
    h.unmount();
  });

  it("シナリオ 4: 汚染キー6種同時共存復元・50段Undo/Redo・3点ロールバック・容量分離・作品切替分離", () => {
    // 汚染キー6種 + 通常キーを同一ストレージへ保存 -> 再ハイドレート -> 1件更新
    const normalKey = buildIkScopeKey("proj-normal");
    for (const k of POLLUTED_6) {
      const sk = buildIkScopeKey(k);
      const custom = { ...createDefaultIkRigConfig(), targetX: 100 + POLLUTED_6.indexOf(k) * 10 };
      expect(commitIkRigConfig(sk, custom).ok).toBe(true);
    }
    expect(commitIkRigConfig(normalKey, { ...createDefaultIkRigConfig(), targetX: 250 }).ok).toBe(
      true,
    );

    const savedRaw = storage.getItem(IK_RIG_STORAGE_KEY);
    resetIkRigStoreForTest();
    if (savedRaw) storage.seedRaw(IK_RIG_STORAGE_KEY, savedRaw);
    for (const k of POLLUTED_6) {
      const snap = getIkRigSnapshot(buildIkScopeKey(k));
      expect(snap.quarantined).toBe(false);
      expect(snap.config.targetX).toBe(100 + POLLUTED_6.indexOf(k) * 10);
    }
    expect(getIkRigSnapshot(normalKey).config.targetX).toBe(250);
    expect(({} as Record<string, unknown>).__quarantined).toBeUndefined();

    // 50段 Undo/Redo 上限 & 同値抑止 & 失敗時3点ロールバック
    resetIkRigStoreForTest();
    storage.clear();
    storage.setItemCalls = 0;
    const sk = buildIkScopeKey("proj-hist");
    const sameRes = commitIkRigConfig(sk, createDefaultIkRigConfig());
    expect(sameRes.changed).toBe(false);
    expect(storage.setItemCalls).toBe(0);
    for (let i = 1; i <= 55; i += 1) {
      commitIkRigConfig(sk, { ...createDefaultIkRigConfig(), targetX: 120 + i });
    }
    expect(getIkRigSnapshot(sk).undoCount).toBe(IK_RIG_HISTORY_LIMIT);

    // 書込失敗時の3点ロールバック（通常更新・Undo・Redo）
    const beforeFail = getIkRigSnapshot(sk);
    storage.failNextSetItem = true;
    expect(commitIkRigConfig(sk, { ...beforeFail.config, targetX: 300 }).ok).toBe(false);
    expect(getIkRigSnapshot(sk).config.targetX).toBe(beforeFail.config.targetX);
    expect(undoIkRig(sk).ok).toBe(false);
    expect(getIkRigSnapshot(sk).undoCount).toBe(beforeFail.undoCount);
    storage.failNextSetItem = false;
    expect(undoIkRig(sk).ok).toBe(true);
    expect(redoIkRig(sk).ok).toBe(true);

    // 単一スコープ隔離 + 兄弟正常維持 + 隔離中ブロック
    const corruptEnvelope = JSON.stringify({
      format: IK_RIG_FORMAT,
      schemaVersion: IK_RIG_SCHEMA_VERSION,
      entries: [
        [
          buildIkScopeKey("good-p"),
          { config: createDefaultIkRigConfig(), undoStack: [], redoStack: [] },
        ],
        [buildIkScopeKey("bad-p"), { config: { invalid: true }, undoStack: [], redoStack: [] }],
      ],
    });
    resetIkRigStoreForTest();
    storage.seedRaw(IK_RIG_STORAGE_KEY, corruptEnvelope);
    expect(getIkRigSnapshot(buildIkScopeKey("good-p")).quarantined).toBe(false);
    expect(getIkRigSnapshot(buildIkScopeKey("bad-p")).quarantined).toBe(true);
    expect(commitIkRigConfig(buildIkScopeKey("bad-p"), createDefaultIkRigConfig()).ok).toBe(false);
    expect(undoIkRig(buildIkScopeKey("bad-p")).ok).toBe(false);
    expect(redoIkRig(buildIkScopeKey("bad-p")).ok).toBe(false);
    // 単一スコープ解除失敗時ロールバック
    storage.failNextSetItem = true;
    expect(clearIkQuarantineAndReinitialize(buildIkScopeKey("bad-p")).ok).toBe(false);
    expect(getIkRigSnapshot(buildIkScopeKey("bad-p")).quarantined).toBe(true);
    storage.failNextSetItem = false;
    expect(clearIkQuarantineAndReinitialize(buildIkScopeKey("bad-p")).ok).toBe(true);
    expect(getIkRigSnapshot(buildIkScopeKey("bad-p")).quarantined).toBe(false);

    // トップレベル破損解除失敗時 3 点ロールバック & 生データ保持 -> 復旧後再確定成功
    resetIkRigStoreForTest();
    storage.seedRaw(IK_RIG_STORAGE_KEY, "{top-corrupt");
    storage.failNextRemoveItem = true;
    expect(clearIkQuarantineAndReinitialize(buildIkScopeKey("any")).ok).toBe(false);
    expect(getIkRigSnapshot(buildIkScopeKey("any")).quarantined).toBe(true);
    expect(storage.getItem(IK_RIG_STORAGE_KEY)).toBe("{top-corrupt");
    storage.failNextRemoveItem = false;
    expect(clearIkQuarantineAndReinitialize(buildIkScopeKey("any")).ok).toBe(true);
    expect(getIkRigSnapshot(buildIkScopeKey("any")).quarantined).toBe(false);

    // 容量分離（単一 1 MiB vs 合算 4 MiB）
    const singleOk = `"${"a".repeat(IK_SINGLE_MAX_UTF8_BYTES - 2)}"`;
    expect(
      scanAndParseStrictJson(singleOk, {
        maxUtf8Bytes: IK_SINGLE_MAX_UTF8_BYTES,
        maxNodes: IK_SINGLE_MAX_NODES,
        maxDepth: IK_MAX_DEPTH,
      }).ok,
    ).toBe(true);
    const singleNg = `"${"a".repeat(IK_SINGLE_MAX_UTF8_BYTES - 1)}"`;
    expect(
      scanAndParseStrictJson(singleNg, {
        maxUtf8Bytes: IK_SINGLE_MAX_UTF8_BYTES,
        maxNodes: IK_SINGLE_MAX_NODES,
        maxDepth: IK_MAX_DEPTH,
      }).ok,
    ).toBe(false);
    const storageOnly = `"${"b".repeat(IK_SINGLE_MAX_UTF8_BYTES + 100)}"`;
    expect(
      scanAndParseStrictJson(storageOnly, {
        maxUtf8Bytes: IK_SINGLE_MAX_UTF8_BYTES,
        maxNodes: IK_SINGLE_MAX_NODES,
        maxDepth: IK_MAX_DEPTH,
      }).ok,
    ).toBe(false);
    expect(
      scanAndParseStrictJson(storageOnly, {
        maxUtf8Bytes: IK_STORAGE_MAX_UTF8_BYTES,
        maxNodes: IK_STORAGE_MAX_NODES,
        maxDepth: IK_MAX_DEPTH,
      }).ok,
    ).toBe(true);

    // マルチバイト UTF-8 境界（UTF-16 長は上限以下だが UTF-8 は超過）
    const jpOver = `"${"あ".repeat(400_000)}"`;
    expect(jpOver.length).toBeLessThan(IK_SINGLE_MAX_UTF8_BYTES);
    expect(measureUtf8Bytes(jpOver)).toBeGreaterThan(IK_SINGLE_MAX_UTF8_BYTES);
    expect(
      scanAndParseStrictJson(jpOver, {
        maxUtf8Bytes: IK_SINGLE_MAX_UTF8_BYTES,
        maxNodes: IK_SINGLE_MAX_NODES,
        maxDepth: IK_MAX_DEPTH,
      }).ok,
    ).toBe(false);

    // 重複 scopeKey & 未知エンベロープキーはエンベロープ隔離
    resetIkRigStoreForTest();
    storage.seedRaw(
      IK_RIG_STORAGE_KEY,
      JSON.stringify({
        format: IK_RIG_FORMAT,
        schemaVersion: IK_RIG_SCHEMA_VERSION,
        entries: [
          [
            buildIkScopeKey("dup-p"),
            { config: createDefaultIkRigConfig(), undoStack: [], redoStack: [] },
          ],
          [buildIkScopeKey("dup-p"), { config: { invalid: true }, undoStack: [], redoStack: [] }],
        ],
      }),
    );
    expect(getIkRigSnapshot(buildIkScopeKey("dup-p")).quarantined).toBe(true);

    resetIkRigStoreForTest();
    storage.seedRaw(
      IK_RIG_STORAGE_KEY,
      JSON.stringify({
        format: IK_RIG_FORMAT,
        schemaVersion: IK_RIG_SCHEMA_VERSION,
        extraUnknown: 123,
        entries: [],
      }),
    );
    expect(getIkRigSnapshot(buildIkScopeKey("any-p")).quarantined).toBe(true);

    // 作品切替時に隔離解除モーダル・通知・進行中 FileReader 非持ち越し
    resetIkRigStoreForTest();
    storage.seedRaw(
      IK_RIG_STORAGE_KEY,
      JSON.stringify({
        format: IK_RIG_FORMAT,
        schemaVersion: IK_RIG_SCHEMA_VERSION,
        entries: [
          [
            buildIkScopeKey("proj-bad"),
            { __quarantined: true, rawPayload: "x", reason: "破損隔離" },
          ],
        ],
      }),
    );
    const h = mountStrict(
      createElement(SkeletonIkRigStudioPanel, { projectId: "proj-bad", disabled: false }),
    );
    expect(h.container.byTestId("skeleton-ik-quarantine-banner")?.getAttribute("role")).toBe(
      "alert",
    );
    act(() => {
      h.container.byTestId("skeleton-ik-quarantine-clear-btn")?.click();
    });
    expect(h.container.byTestId("skeleton-ik-confirm-modal")).not.toBeNull();
    h.rerender(
      createElement(SkeletonIkRigStudioPanel, { projectId: "proj-good", disabled: false }),
    );
    expect(h.container.byTestId("skeleton-ik-confirm-modal")).toBeNull();
    expect(h.container.byTestId("skeleton-ik-quarantine-banner")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    h.unmount();
  });

  it("シナリオ 5: 確認モーダル WeakSet 単回実行・LIFO Escape・キーボード防御", () => {
    const h = mountStrict(
      createElement(SkeletonIkRigStudioPanel, { projectId: "proj-modal", disabled: false }),
    );
    act(() => {
      h.container.byTestId("skeleton-ik-rig-toggle")?.click();
    });
    // 変更を 1 件作って初期化対象にする
    act(() => {
      h.container.byTestId("skeleton-ik-sample-tail_5joint_chain")?.click();
    });
    const callsBefore = storage.setItemCalls;

    // キャンセル不変 & 再オープン再確定正常
    act(() => {
      h.container.byTestId("skeleton-ik-reset-btn")?.click();
    });
    act(() => {
      h.container.byTestId("skeleton-ik-confirm-cancel")?.click();
    });
    expect(storage.setItemCalls).toBe(callsBefore);

    // 2重登録 LIFO Escape 確認
    let outerEsc = 0;
    const unregOuter = registerModalEscapeHandler(() => {
      outerEsc += 1;
    });
    act(() => {
      h.container.byTestId("skeleton-ik-reset-btn")?.click();
    });
    act(() => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(h.container.byTestId("skeleton-ik-confirm-modal")).toBeNull();
    expect(outerEsc).toBe(0);
    expect(hasActiveModalEscapeHandler()).toBe(true);
    unregOuter();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // 別 nativeEvent 高速 2 連打 -> WeakSet 単回実行 (setItemCalls === +1)
    act(() => {
      h.container.byTestId("skeleton-ik-reset-btn")?.click();
    });
    const okBtn = h.container.byTestId("skeleton-ik-confirm-ok");
    if (!okBtn) throw new Error("missing confirm ok");
    const callsAtOpen = storage.setItemCalls;
    act(() => {
      callReactOnClickRaw(okBtn, "ev-1");
      callReactOnClickRaw(okBtn, "ev-2");
    });
    expect(storage.setItemCalls).toBe(callsAtOpen + 1);

    // キーボード防御: IME / keyCode=229 / repeat / Ctrl+S / Alt+1 では preventDefault せず非発火
    const addBtn = h.container.byTestId("skeleton-ik-bone-add");
    if (!addBtn) throw new Error("missing bone add btn");
    const beforeBones = getIkRigSnapshot(buildIkScopeKey("proj-modal")).config.bones.length;
    for (const evPatch of [
      { isComposing: true, nativeEvent: { isComposing: true, keyCode: 229 } },
      { nativeEvent: { isComposing: false, keyCode: 229 } },
      { repeat: true },
      { ctrlKey: true, key: "s" },
      { altKey: true, key: "1" },
      { metaKey: true, key: "s" },
    ]) {
      const res = callReactOnKeyDown(addBtn, evPatch);
      expect(res.prevented).toBe(false);
    }
    expect(getIkRigSnapshot(buildIkScopeKey("proj-modal")).config.bones.length).toBe(beforeBones);
    h.unmount();
  });

  it("シナリオ 6: 厳格JSONスキャナ・FileReader競合・CSV/MD/SVGサニタイズ・blob: 3点検証", () => {
    // BOM除去前 1 MiB 境界 (BOM 3B + 1,048,574B = 1,048,577B 拒否)
    const bomOver = `\uFEFF${"a".repeat(IK_SINGLE_MAX_UTF8_BYTES - 2)}`;
    expect(measureUtf8Bytes(bomOver)).toBe(IK_SINGLE_MAX_UTF8_BYTES + 1);
    expect(importIkRigPackJson(bomOver).ok).toBe(false);

    // 厳格 JSON スキャナ拒否ケース
    for (const bad of [
      '{"a\\nb":1}',
      '{"a\\tb":1}',
      '{"a\\rb":1}',
      '{"a\\bb":1}',
      '{"a\\fb":1}',
      '{"\\u005f\\u005fproto__":1}',
      '{"\\u005f\\u005fquarantined":true}',
      '{"a":1,"a":2}',
      '{"a":1e309}',
      '{"a":-1e309}',
      '{"a":"\\u0000"}',
      '{"a":"\\u0080"}',
      '{"a":"\\uFEFF"}',
      '{"a":"\\uD800"}',
      '{"a":1} trailing',
      `${"[".repeat(IK_MAX_DEPTH + 1)}0${"]".repeat(IK_MAX_DEPTH + 1)}`,
    ]) {
      expect(
        scanAndParseStrictJson(bad, {
          maxUtf8Bytes: IK_SINGLE_MAX_UTF8_BYTES,
          maxNodes: IK_SINGLE_MAX_NODES,
          maxDepth: IK_MAX_DEPTH,
        }).ok,
      ).toBe(false);
    }

    // CSV: 単一 BOM、純負数保持、数式防御（\u3000/\u200b/-\t）、URL 保護 & ローカルパス除去
    const csv = exportIkRigCsv(
      {
        ...createDefaultIkRigConfig(),
        bones: [
          {
            id: "b1",
            label: "\u3000=SUM(1) https://example.com/a /Users/alice/rig.psd v1.0",
            lengthPx: 80,
            fkAngleDeg: -45,
            minAngleDeg: -90,
            maxAngleDeg: 90,
            locked: false,
          },
          {
            id: "b2",
            label: "\u200b@cmd",
            lengthPx: 70,
            fkAngleDeg: -12.5,
            minAngleDeg: -90,
            maxAngleDeg: 90,
            locked: false,
          },
        ],
      },
      "proj-csv",
    );
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.startsWith("\uFEFF\uFEFF")).toBe(false);
    expect(csv).toContain("https://example.com/a");
    expect(csv).toContain("v1.0");
    expect(csv).not.toContain("/Users/alice");
    expect(csv).toContain("'\u3000=SUM(1)");
    expect(csv).toContain("'\u200b@cmd");
    expect(csv).toContain(",-45,");
    expect(csv).toContain(",-12.5,");

    // Markdown: 危険スキーム遮断 & 9重エンコード fail-closed & 内部マーカー非二重エスケープ
    const mdDanger = exportIkRigMarkdown(
      createDefaultIkRigConfig(),
      "&#x6a;ava\u200bscript:alert(1)",
    );
    expect(mdDanger).toContain("[危険スキーム遮断]");
    expect(mdDanger).not.toContain("\\[危険スキーム遮断\\]");

    const mdDeep = exportIkRigMarkdown(
      createDefaultIkRigConfig(),
      "&#38;#38;#38;#38;#38;#38;#38;#38;#38;test",
    );
    expect(mdDeep).toContain("[危険スキーム遮断]");

    const mdPath = exportIkRigMarkdown(createDefaultIkRigConfig(), "/home/bob/secret.json");
    expect(mdPath).toContain("[パス非表示]");
    expect(mdPath).not.toContain("/home/bob");
    expect(mdPath).not.toContain("\\[パス非表示\\]");

    // SVG: HEX 解決・var(-- 0件・rgba( 0件・外部参照 0件・XML エスケープ・孤立サロゲート除去
    const svg = exportIkRigSvg(createDefaultIkRigConfig(), "<script>alert(1)</script>\uD800");
    expect(svg).not.toContain("var(--");
    expect(svg).not.toContain("rgba(");
    expect(svg).not.toContain("href=");
    expect(svg).not.toContain("url(");
    expect(svg).not.toContain("<script>");
    expect(svg).not.toContain("\uD800");
    expect(svg).toContain("&lt;script&gt;");

    // FileReader 競合: 1本目読込中に 2本目 0B 選択 -> 1本目 abort() & 遅着 onload 無視 & input.value === ""
    const h = mountStrict(
      createElement(SkeletonIkRigStudioPanel, { projectId: "proj-io", disabled: false }),
    );
    act(() => {
      h.container.byTestId("skeleton-ik-rig-toggle")?.click();
    });
    const fileInput = h.container.byTestId("skeleton-ik-file-input");
    if (!fileInput) throw new Error("missing file input");
    const validPack = exportIkRigJson(createDefaultIkRigConfig(), "proj-io");
    const f1 = new File([validPack], "ok.json", { type: "application/json" });
    const f0 = new File([], "empty.json", { type: "application/json" });
    act(() => {
      callReactFileChange(fileInput, f1);
    });
    expect(readers).toHaveLength(1);
    act(() => {
      callReactFileChange(fileInput, f0);
    });
    expect(readers[0].aborted).toBe(true);
    expect(fileInput.value).toBe("");
    act(() => {
      readers[0].result = validPack;
      readers[0].onload?.({});
    });
    expect(h.container.byTestId("skeleton-ik-confirm-modal")).toBeNull();
    expect(h.container.byTestId("skeleton-ik-notice")?.textContent).toContain("0 B");

    // 遅着 onabort（旧世代リーダー）が最新リーダー・通知を上書きしない
    act(() => {
      callReactFileChange(fileInput, f1);
    });
    const r2 = readers[readers.length - 1];
    act(() => {
      callReactFileChange(fileInput, f1);
    });
    const r3 = readers[readers.length - 1];
    expect(r2).not.toBe(r3);
    act(() => {
      r2.onabort?.({});
    });
    expect(h.container.byTestId("skeleton-ik-notice")?.textContent).not.toContain("外部要因");
    act(() => {
      r3.result = validPack;
      r3.onload?.({});
    });
    expect(h.container.byTestId("skeleton-ik-confirm-modal")).not.toBeNull();
    act(() => {
      h.container.byTestId("skeleton-ik-confirm-cancel")?.click();
    });

    // blob: URL 不正返却時は click() 非実行 & エラー通知
    const createSpy = vi.fn(() => "javascript:alert(1)");
    const revokeSpy = vi.fn();
    URL.createObjectURL = createSpy as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = revokeSpy as unknown as typeof URL.revokeObjectURL;
    const anchorCountBefore = doc.createdAnchors.length;
    act(() => {
      h.container.byTestId("skeleton-ik-export-json")?.click();
    });
    expect(doc.createdAnchors.length).toBe(anchorCountBefore);
    expect(h.container.byTestId("skeleton-ik-notice")?.getAttribute("role")).toBe("alert");

    // blob: URL 正常返却 + 全 4 形式検証 + click() throw 時の finally 後始末
    URL.createObjectURL = vi.fn(
      () => "blob:https://shitateya.local/test-id",
    ) as typeof URL.createObjectURL;
    for (const fmt of ["json", "csv", "markdown", "svg"] as const) {
      act(() => {
        h.container.byTestId(`skeleton-ik-export-${fmt}`)?.click();
      });
      expect(h.container.byTestId("skeleton-ik-notice")?.getAttribute("role")).toBe("status");
    }
    doc.onAnchorClick = () => {
      throw new Error("click boom");
    };
    act(() => {
      h.container.byTestId("skeleton-ik-export-json")?.click();
    });
    doc.onAnchorClick = null;
    expect(h.container.byTestId("skeleton-ik-notice")?.getAttribute("role")).toBe("alert");
    h.unmount();
  });

  it("シナリオ 7: テーマ規約・未定義CSS変数ゼロ・禁止パターンゼロ検証", () => {
    const panelSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/features/photo/SkeletonIkRigStudioPanel.tsx"),
      "utf-8",
    );
    const themeSrc = fs.readFileSync(path.join(REPO_ROOT, "src/styles/theme.css"), "utf-8");

    const definedVars = new Set(Array.from(themeSrc.matchAll(/(--[a-z0-9-]+)\s*:/g), (m) => m[1]));
    const usedVars = new Set(Array.from(panelSrc.matchAll(/var\((--[a-z0-9-]+)\)/g), (m) => m[1]));
    expect(Array.from(usedVars).filter((v) => !definedVars.has(v))).toEqual([]);

    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    expect(panelSrc).not.toContain("rgba(");
    expect(panelSrc).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(panelSrc).not.toMatch(/text-\[\d+\.\d+px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelSrc).not.toMatch(/(?<![\w-])opacity-(?:30|40|45|50|60|70|80|95)\b/);
    expect(panelSrc).not.toContain("truncate");
    expect(panelSrc).not.toContain("maxLength=");
    expect(panelSrc).not.toMatch(/\b(?:bg|border|text)-(?:white|black)\b/);
    expect(panelSrc).not.toContain('addEventListener("keydown"');
    expect(panelSrc).not.toContain("<details");
    expect(panelSrc).toContain("break-words");
    expect(panelSrc).toContain("useId()");
  });
});
