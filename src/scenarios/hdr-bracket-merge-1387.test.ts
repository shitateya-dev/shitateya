import fs from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode } from "react";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import {
  HdrBracketMergeStudioPanel,
  isValidHdrBlobUrl,
} from "../features/photo/HdrBracketMergeStudioPanel";
import {
  computeBracketOffsets,
  computeMergedDynamicRangeStops,
  createDefaultHdrConfig,
  escapeHdrCsvCell,
  escapeHdrMarkdownText,
  evaluateAcesFilmic,
  evaluateHdrBracketMerge,
  evaluateReinhardExtended,
  exportHdrMergeCsv,
  exportHdrMergeJson,
  exportHdrMergeMarkdown,
  exportHdrMergeSvg,
  getHdrSampleSpec,
  HDR_MAX_DEPTH,
  HDR_MERGE_FORMAT,
  HDR_MERGE_SCHEMA_VERSION,
  HDR_SAMPLES,
  HDR_SINGLE_MAX_NODES,
  HDR_SINGLE_MAX_UTF8_BYTES,
  HDR_STORAGE_MAX_UTF8_BYTES,
  importHdrPackJson,
  measureUtf8Bytes,
  sanitizeHdrSvgLabel,
  scanAndParseStrictHdrJson,
  stripHdrLocalPaths,
  validateHdrConfigStrict,
  validateHdrJobLabel,
} from "../features/photo/hdrBracketMergeEngine";
import {
  createHdrBracketMergeStore,
  encodeHdrProjectTag,
  getHdrDataKey,
  getHdrQuarantineKey,
  HDR_MERGE_HISTORY_LIMIT,
} from "../features/photo/hdrBracketMergeStore";
import { PhotoDetailDehazePanel } from "../features/photo/PhotoDetailDehazePanel";
import { createDefaultPhotoDetailDehazeSpec } from "../features/photo/photoDetailDehazeEngine";

// =============================================================================
// Zero-dependency MiniDOM Harness for React 19 createRoot + <StrictMode> + act
// =============================================================================

interface MiniListener {
  fn: (ev: MiniEvent) => void;
  capture: boolean;
}

interface MiniEvent {
  type: string;
  target: MiniElement | null;
  currentTarget: MiniElement | null;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented: boolean;
  key?: string;
  code?: string;
  keyCode?: number;
  repeat?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  button?: number;
  nativeEvent?: unknown;
  preventDefault(): void;
  stopPropagation(): void;
}

function makeMiniEvent(type: string, init: Partial<MiniEvent> = {}): MiniEvent {
  const ev: MiniEvent = {
    type,
    target: init.target ?? null,
    currentTarget: init.currentTarget ?? null,
    bubbles: init.bubbles ?? true,
    cancelable: init.cancelable ?? true,
    defaultPrevented: false,
    key: init.key,
    code: init.code,
    keyCode: init.keyCode,
    repeat: init.repeat,
    altKey: init.altKey,
    ctrlKey: init.ctrlKey,
    metaKey: init.metaKey,
    shiftKey: init.shiftKey,
    isComposing: init.isComposing,
    button: init.button,
    nativeEvent: init.nativeEvent,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {},
  };
  return ev;
}

class MiniNode {
  nodeType = 1;
  nodeName = "#node";
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument | null = null;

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
  appendChild(child: MiniNode): MiniNode {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(child: MiniNode, ref: MiniNode | null): MiniNode {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  removeChild(child: MiniNode): MiniNode {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v) {
      const t = new MiniText(v, this.ownerDocument);
      t.parentNode = this;
      this.childNodes.push(t);
    }
  }
}

class MiniText extends MiniNode {
  override nodeType = 3;
  override nodeName = "#text";
  data: string;
  constructor(text: string, doc: MiniDocument | null) {
    super();
    this.data = String(text);
    this.ownerDocument = doc;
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

class MiniElement extends MiniNode {
  override nodeType = 1;
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  // Add oninput property on MiniDocument so React 19 detects native input event support
  oninput: unknown = null;
  listeners = new Map<string, MiniListener[]>();
  style: Record<string, string> = {};
  _value = "";
  checked = false;
  disabled = false;
  selected = false;
  files: File[] | null = null;
  type = "";
  onchange: unknown = null;

  get value(): string {
    return this._value;
  }
  set value(v: string) {
    this._value = String(v);
  }

  get options(): MiniElement[] {
    return this.childNodes.filter(
      (c): c is MiniElement => c instanceof MiniElement && c.tagName === "OPTION",
    );
  }
  get children(): MiniElement[] {
    return this.childNodes.filter((c): c is MiniElement => c instanceof MiniElement);
  }

  constructor(tag: string, doc: MiniDocument | null, ns = "http://www.w3.org/1999/xhtml") {
    super();
    this.tagName = ns === "http://www.w3.org/2000/svg" ? tag : tag.toUpperCase();
    this.nodeName = this.tagName;
    this.ownerDocument = doc;
    this.namespaceURI = ns;
  }
  setAttribute(name: string, val: string): void {
    const s = String(val);
    this.attributes.set(name, s);
    if (name === "value") this.value = s;
    if (name === "type") this.type = s;
    if (name === "disabled") this.disabled = true;
  }
  setAttributeNS(_ns: string | null, name: string, val: string): void {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? (this.attributes.get(name) ?? null) : null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  addEventListener(
    type: string,
    fn: (ev: MiniEvent) => void,
    opts?: boolean | { capture?: boolean },
  ) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(
    type: string,
    fn: (ev: MiniEvent) => void,
    opts?: boolean | { capture?: boolean },
  ) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((e) => e.fn === fn && e.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev: MiniEvent): boolean {
    ev.target = this;
    const chain: MiniElement[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur instanceof MiniElement) chain.push(cur);
      cur = cur.parentNode;
    }
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const node = chain[i];
      ev.currentTarget = node;
      for (const l of [...(node.listeners.get(ev.type) ?? [])]) {
        if (l.capture) l.fn(ev);
      }
    }
    for (let i = 0; i < chain.length; i += 1) {
      const node = chain[i];
      ev.currentTarget = node;
      for (const l of [...(node.listeners.get(ev.type) ?? [])]) {
        if (!l.capture) l.fn(ev);
      }
      if (!ev.bubbles) break;
    }
    if (this.ownerDocument) {
      ev.currentTarget = null;
      for (const l of [...(this.ownerDocument.listeners.get(ev.type) ?? [])]) {
        l.fn(ev);
      }
    }
    return !ev.defaultPrevented;
  }
  click(): void {
    if (this.tagName === "A") this.ownerDocument?.onAnchorClick?.(this);
    if (this.disabled) return;
    this.dispatchEvent(makeMiniEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  }
  focus(): void {}
  blur(): void {
    this.dispatchEvent(makeMiniEvent("blur", { bubbles: false }));
  }
  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const matchAttr = selector.match(/^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/);
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (matchAttr) {
            if (child.getAttribute(matchAttr[1]) === matchAttr[2]) out.push(child);
          } else if (child.tagName.toLowerCase() === selector.toLowerCase()) {
            out.push(child);
          }
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
}

class MiniShadowRoot extends MiniNode {}

class MiniDocument {
  nodeType = 9;
  nodeName = "#document";
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  // Add oninput property on MiniDocument so React 19 detects native input event support
  oninput: unknown = null;
  listeners = new Map<string, MiniListener[]>();
  onAnchorClick?: (el: MiniElement) => void;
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
  addEventListener(
    type: string,
    fn: (ev: MiniEvent) => void,
    opts?: boolean | { capture?: boolean },
  ) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(
    type: string,
    fn: (ev: MiniEvent) => void,
    opts?: boolean | { capture?: boolean },
  ) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((e) => e.fn === fn && e.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  querySelector(sel: string): MiniElement | null {
    return this.body.querySelector(sel);
  }
  querySelectorAll(sel: string): MiniElement[] {
    return this.body.querySelectorAll(sel);
  }
}

function setReactInputValue(el: MiniElement, nextValue: string): void {
  const prev = el.value;
  const protoDesc = Object.getOwnPropertyDescriptor(MiniElement.prototype, "value");
  if (protoDesc?.set) protoDesc.set.call(el, nextValue);
  else el.value = nextValue;
  const tracker = (el as unknown as { _valueTracker?: { setValue: (v: string) => void } })
    ._valueTracker;
  if (tracker) tracker.setValue(prev);
  el.dispatchEvent(makeMiniEvent("input", { bubbles: true }));
  el.dispatchEvent(makeMiniEvent("change", { bubbles: true }));
}

function createMemoryStorage(): Storage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.has(k) ? (map.get(k) ?? null) : null;
    },
    key(idx: number) {
      return Array.from(map.keys())[idx] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, String(v));
    },
  };
}

class FakeFileReader {
  static instances: FakeFileReader[] = [];
  static autoReadText: ((fr: FakeFileReader, file: File) => void) | null = null;
  result: string | ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;
  constructor() {
    FakeFileReader.instances.push(this);
  }
  readAsText(file: File): void {
    FakeFileReader.autoReadText?.(this, file);
  }
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
}

let savedGlobals: Record<string, PropertyDescriptor | undefined> = {};
let testDoc: MiniDocument;
let activeRoot: Root | null = null;
let activeContainer: MiniElement | null = null;
let stderrErrors: string[] = [];

function installDom() {
  testDoc = new MiniDocument();
  const keys = [
    "window",
    "document",
    "HTMLElement",
    "Element",
    "Node",
    "ShadowRoot",
    "IS_REACT_ACT_ENVIRONMENT",
    "FileReader",
  ];
  savedGlobals = {};
  for (const k of keys) {
    savedGlobals[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  }
  const win = {
    document: testDoc,
    HTMLIFrameElement: class {},
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    Event: class {},
  };
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "document", {
    value: testDoc,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "HTMLElement", {
    value: MiniElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "Element", {
    value: MiniElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "Node", {
    value: MiniNode,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "ShadowRoot", {
    value: MiniShadowRoot,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    value: true,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "FileReader", {
    value: FakeFileReader,
    configurable: true,
    writable: true,
  });
}

function restoreDom() {
  for (const [k, desc] of Object.entries(savedGlobals)) {
    if (desc) Object.defineProperty(globalThis, k, desc);
    else delete (globalThis as Record<string, unknown>)[k];
  }
}

async function mountStrict(node: React.ReactElement): Promise<MiniElement> {
  if (!activeContainer) {
    activeContainer = testDoc.createElement("div");
    testDoc.body.appendChild(activeContainer);
  }
  if (!activeRoot) {
    const { createRoot } = await import("react-dom/client");
    activeRoot = createRoot(activeContainer as unknown as Element);
  }
  await act(async () => {
    activeRoot?.render(createElement(StrictMode, null, node));
  });
  return activeContainer;
}

async function unmountActive() {
  const root = activeRoot;
  activeRoot = null;
  if (root) {
    await act(async () => {
      root.unmount();
    });
  }
  activeContainer?.remove();
  activeContainer = null;
}

const origConsoleError = console.error;

describe("Issue #1387: 32-bit HDR ブラケット合成・Mertens 融合＆トーン圧縮・動体ゴースト除去スタジオ", () => {
  beforeEach(() => {
    FakeFileReader.instances = [];
    FakeFileReader.autoReadText = null;
    stderrErrors = [];
    console.error = (...args: unknown[]) => {
      stderrErrors.push(args.map(String).join(" "));
    };
    installDom();
  });

  afterEach(async () => {
    await unmountActive();
    console.error = origConsoleError;
    restoreDom();
    expect(stderrErrors.filter((s) => s.includes("act("))).toEqual([]);
  });

  it("S1: 初期折りたたみ・ゼロ保存副作用・常時可視の隔離/破損アラート・6種見本・UI個別操作連動", async () => {
    const storage = createMemoryStorage();
    const setSpy = vi.spyOn(storage, "setItem");
    const rmSpy = vi.spyOn(storage, "removeItem");
    const store = createHdrBracketMergeStore(storage);

    // 1. SSR without localStorage
    const ssrHtml = renderToStaticMarkup(
      createElement(PhotoDetailDehazePanel, {
        spec: createDefaultPhotoDetailDehazeSpec(),
        onUpdateParams: () => {},
        onApplyPreset: () => {},
        onToggleEnabled: () => {},
        onToggleShowBeforeOriginal: () => {},
        onReset: () => {},
      }),
    );
    expect(ssrHtml).toContain("HDR ブラケット合成・トーン圧縮スタジオ");
    expect(ssrHtml).toContain('aria-expanded="false"');

    // 2. StrictMode mount collapsed -> 0 writes, prop switches & toggle open/close -> 0 writes
    const root = await mountStrict(
      createElement(HdrBracketMergeStudioPanel, {
        projectId: "proj-a",
        disabled: false,
        storage,
        store,
      }),
    );
    expect(setSpy).toHaveBeenCalledTimes(0);
    expect(rmSpy).toHaveBeenCalledTimes(0);
    const toggle = root.querySelector('[data-testid="hdr-bracket-merge-toggle"]');
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(toggle?.getAttribute("aria-controls")).toBeTruthy();

    await mountStrict(
      createElement(HdrBracketMergeStudioPanel, {
        projectId: "proj-b",
        disabled: true,
        storage,
        store,
      }),
    );
    expect(setSpy).toHaveBeenCalledTimes(0);
    expect(rmSpy).toHaveBeenCalledTimes(0);

    await act(async () => {
      toggle?.click();
    });
    expect(root.querySelector('[data-testid="hdr-bracket-merge-panel"]')).not.toBeNull();
    await act(async () => {
      toggle?.click();
    });
    expect(setSpy).toHaveBeenCalledTimes(0);

    // 3. Re-mount enabled with corrupt data while collapsed & disabled=true -> alert & modal visible, confirm disabled
    await unmountActive();
    const corruptStorage = createMemoryStorage();
    const cSetSpy = vi.spyOn(corruptStorage, "setItem");
    corruptStorage.map.set(getHdrDataKey("bad-proj"), "{corrupt-json");
    const cStore = createHdrBracketMergeStore(corruptStorage);
    const cRoot = await mountStrict(
      createElement(HdrBracketMergeStudioPanel, {
        projectId: "bad-proj",
        disabled: true,
        storage: corruptStorage,
        store: cStore,
      }),
    );
    expect(cSetSpy).toHaveBeenCalledTimes(0);
    const alerts = cRoot.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    const launchBtn = cRoot.querySelector('[data-testid="hdr-bracket-merge-open-recovery-btn"]');
    expect(launchBtn).not.toBeNull();
    expect(launchBtn?.disabled).toBe(false);
    await act(async () => {
      launchBtn?.click();
    });
    expect(cRoot.querySelector('[data-testid="hdr-confirm-modal"]')).not.toBeNull();
    expect(cRoot.querySelector('[data-testid="hdr-confirm-ok-btn"]')?.disabled).toBe(true);
    await act(async () => {
      cRoot.querySelector('[data-testid="hdr-confirm-cancel-btn"]')?.click();
    });

    // 4. All 6 pro presets match required verdicts
    await unmountActive();
    const activeStorage = createMemoryStorage();
    const activeStore = createHdrBracketMergeStore(activeStorage);
    const pRoot = await mountStrict(
      createElement(HdrBracketMergeStudioPanel, {
        projectId: "preset-proj",
        storage: activeStorage,
        store: activeStore,
        defaultOpen: true,
      }),
    );

    const expected: Record<string, string> = {
      arch_interior_3ev_pass: "合格",
      sunset_landscape_5ev_pass: "合格",
      night_city_reinhard_pass: "合格",
      moving_crowd_deghost_pass: "合格",
      overcooked_halo_warn: "警告",
      severe_ghost_clip_fail: "不合格",
    };
    const sampleSelect = pRoot.querySelector('[data-testid="hdr-sample-select"]');
    if (!sampleSelect) throw new Error("missing sample select");
    for (const s of HDR_SAMPLES) {
      await act(async () => {
        setReactInputValue(sampleSelect, s.id);
      });
      const verdict = pRoot.querySelector('[data-testid="hdr-audit-verdict-badge"]')?.textContent;
      expect(verdict).toBe(expected[s.id]);
    }

    // 5. Individual DOM control updates SVG & metrics
    const prevCurveD = pRoot
      .querySelector('[data-testid="hdr-tone-curve-path"]')
      ?.getAttribute("d");
    const countSelect = pRoot.querySelector('[data-testid="hdr-bracket-count-select"]');
    const toneSelect = pRoot.querySelector('[data-testid="hdr-tonemap-select"]');
    const deghostInput = pRoot.querySelector('[data-testid="hdr-deghost-strength-input"]');
    if (!countSelect || !toneSelect || !deghostInput) throw new Error("missing controls");

    await act(async () => {
      setReactInputValue(countSelect, "3");
    });
    await act(async () => {
      setReactInputValue(toneSelect, "aces_filmic");
    });
    await act(async () => {
      setReactInputValue(deghostInput, "90");
    });
    const nextCurveD = pRoot
      .querySelector('[data-testid="hdr-tone-curve-path"]')
      ?.getAttribute("d");
    expect(nextCurveD).not.toBe(prevCurveD);
    // S1-extra: PhotoDetailDehazePanel scopeKey forwarding & 2-project isolation
    await unmountActive();
    const dehazeStorage = createMemoryStorage();
    const p1 = createElement(PhotoDetailDehazePanel, {
      spec: createDefaultPhotoDetailDehazeSpec(),
      scopeKey: "scope-alpha",
      onUpdateParams: () => {},
      onApplyPreset: () => {},
      onToggleEnabled: () => {},
      onToggleShowBeforeOriginal: () => {},
      onReset: () => {},
    });
    const dRoot1 = await mountStrict(p1);
    const dToggle = dRoot1.querySelector('[data-testid="hdr-bracket-merge-toggle"]');
    await act(async () => {
      dToggle?.click();
    });
    expect(dRoot1.querySelector('[data-testid="hdr-bracket-merge-panel"]')).not.toBeNull();
    const dSample = dRoot1.querySelector('[data-testid="hdr-sample-select"]');
    if (dSample) {
      await act(async () => {
        setReactInputValue(dSample, "night_city_reinhard_pass");
      });
    }
    expect(dRoot1.querySelector('[data-testid="hdr-metric-dr"]')?.textContent).toContain("15.5");
    await mountStrict(
      createElement(PhotoDetailDehazePanel, {
        spec: createDefaultPhotoDetailDehazeSpec(),
        scopeKey: "scope-beta",
        onUpdateParams: () => {},
        onApplyPreset: () => {},
        onToggleEnabled: () => {},
        onToggleShowBeforeOriginal: () => {},
        onReset: () => {},
      }),
    );
    expect(dRoot1.querySelector('[data-testid="hdr-metric-dr"]')?.textContent).toContain("16.0");
    expect(dehazeStorage.map.size).toBe(0);
  });

  it("S2: ブラケット幾何・3種トーン圧縮・単調性・Mertens全0安全・確定判定閾値", () => {
    expect(computeBracketOffsets(3, 2.0)).toEqual([-2, 0, 2]);
    expect(computeBracketOffsets(5, 1.5)).toEqual([-3, -1.5, 0, 1.5, 3]);

    // DR strictly increases in both bracketCount and evStep
    expect(computeMergedDynamicRangeStops(12, 3, 1.0)).toBeLessThan(
      computeMergedDynamicRangeStops(12, 3, 2.0),
    );
    expect(computeMergedDynamicRangeStops(12, 3, 2.0)).toBeLessThan(
      computeMergedDynamicRangeStops(12, 5, 2.0),
    );

    // Tone curve clamping & monotonicity across all 3 operators
    expect(evaluateAcesFilmic(16)).toBeLessThanOrEqual(1);
    expect(evaluateReinhardExtended(16, 1.5)).toBeLessThanOrEqual(1);
    expect(evaluateReinhardExtended(8, 2.0)).toBeGreaterThan(evaluateReinhardExtended(8, 12.0));

    const base = createDefaultHdrConfig();
    for (const mode of ["aces_filmic", "reinhard_extended", "mertens_fusion"] as const) {
      const ev = evaluateHdrBracketMerge({ ...base, toneMapMode: mode });
      for (let i = 1; i < ev.curve.length; i += 1) {
        expect(ev.curve[i].outputSdr).toBeGreaterThanOrEqual(0);
        expect(ev.curve[i].outputSdr).toBeLessThanOrEqual(1);
        expect(ev.curve[i].outputSdr).toBeGreaterThanOrEqual(ev.curve[i - 1].outputSdr - 1e-6);
      }
    }

    // Mertens all-zero weights never produce NaN and weights change curve
    const zeroW = evaluateHdrBracketMerge({
      ...base,
      toneMapMode: "mertens_fusion",
      contrastWeight: 0,
      saturationWeight: 0,
      wellExposedWeight: 0,
    });
    expect(zeroW.curve.every((pt) => Number.isFinite(pt.outputSdr))).toBe(true);
    const highWell = evaluateHdrBracketMerge({
      ...base,
      toneMapMode: "mertens_fusion",
      contrastWeight: 0,
      saturationWeight: 0,
      wellExposedWeight: 2,
    });
    expect(highWell.curve[20].rawToneMap).not.toBe(zeroW.curve[20].rawToneMap);

    // Deghost strict monotonicity + 0% when motion=0
    expect(
      evaluateHdrBracketMerge({ ...base, sceneMotionLevelPct: 0, deghostStrengthPct: 0 })
        .residualGhostPct,
    ).toBe(0);
    let prevGhost = Number.POSITIVE_INFINITY;
    for (const d of [0, 25, 50, 75, 100]) {
      const g = evaluateHdrBracketMerge({
        ...base,
        sceneMotionLevelPct: 60,
        deghostStrengthPct: d,
      }).residualGhostPct;
      expect(g).toBeLessThan(prevGhost);
      prevGhost = g;
    }

    // Halo risk strictly increases from localContrast 0 -> 1.5
    const h0 = evaluateHdrBracketMerge({ ...base, localContrastStrength: 0 }).haloRiskPct;
    const h075 = evaluateHdrBracketMerge({ ...base, localContrastStrength: 0.75 }).haloRiskPct;
    const h15 = evaluateHdrBracketMerge({ ...base, localContrastStrength: 1.5 }).haloRiskPct;
    expect(h0).toBeLessThan(h075);
    expect(h075).toBeLessThan(h15);

    // Shadow lift & highlight roll-off non-constant monotonic effects
    const sLow = evaluateHdrBracketMerge({ ...base, shadowLiftPct: 0 });
    const sHigh = evaluateHdrBracketMerge({ ...base, shadowLiftPct: 100 });
    expect(sHigh.darkOutputAt005).toBeGreaterThan(sLow.darkOutputAt005);
    expect(sHigh.shadowCrushPct).toBeLessThanOrEqual(sLow.shadowCrushPct);

    const hlLow = evaluateHdrBracketMerge({ ...base, highlightRollOffPct: 0 });
    const hlHigh = evaluateHdrBracketMerge({ ...base, highlightRollOffPct: 100 });
    expect(hlHigh.brightOutputAt12).toBeLessThan(hlLow.brightOutputAt12);
    expect(hlHigh.highlightClipPct).toBeLessThanOrEqual(hlLow.highlightClipPct);

    // EV gap threshold (<=2.5 clean, >2.5 warn never pass)
    const noGap = evaluateHdrBracketMerge({ ...base, evStep: 2.5 });
    expect(noGap.evSpanGaps).toBe(0);
    const hasGap = evaluateHdrBracketMerge({ ...base, evStep: 2.6 });
    expect(hasGap.evSpanGaps).toBeGreaterThan(0);
    expect(hasGap.status).not.toBe("pass");

    // Verify all 6 presets
    expect(evaluateHdrBracketMerge(getHdrSampleSpec("arch_interior_3ev_pass").config).status).toBe(
      "pass",
    );
    expect(
      evaluateHdrBracketMerge(getHdrSampleSpec("sunset_landscape_5ev_pass").config).status,
    ).toBe("pass");
    expect(
      evaluateHdrBracketMerge(getHdrSampleSpec("night_city_reinhard_pass").config).status,
    ).toBe("pass");
    expect(
      evaluateHdrBracketMerge(getHdrSampleSpec("moving_crowd_deghost_pass").config).status,
    ).toBe("pass");
    expect(evaluateHdrBracketMerge(getHdrSampleSpec("overcooked_halo_warn").config).status).toBe(
      "warn",
    );
    expect(evaluateHdrBracketMerge(getHdrSampleSpec("severe_ghost_clip_fail").config).status).toBe(
      "fail",
    );

    // Worst-case deghost strict monotonicity (motion=100, 5 brackets, 3.0 EV)
    let prevMaxGhost = Number.POSITIVE_INFINITY;
    for (const d of [0, 10, 20, 50, 100]) {
      const g = evaluateHdrBracketMerge({
        ...base,
        bracketCount: 5,
        evStep: 3.0,
        sceneMotionLevelPct: 100,
        deghostStrengthPct: d,
      }).residualGhostPct;
      expect(g).toBeLessThan(prevMaxGhost);
      prevMaxGhost = g;
    }
    expect(prevMaxGhost).toBe(0);

    // Strict non-constant shadowCrushPct & highlightClipPct decreases
    expect(sHigh.shadowCrushPct).toBeLessThan(sLow.shadowCrushPct);
    expect(hlHigh.highlightClipPct).toBeLessThan(hlLow.highlightClipPct);
  });

  it("S3: バリデーション・aria-invalid/aria-describedby・IME/repeat/修飾キー非遮断ガード", async () => {
    expect(validateHdrJobLabel("a\u0007b").ok).toBe(false);
    expect(validateHdrJobLabel("a\uD800b").ok).toBe(false);
    expect(validateHdrConfigStrict({ ...createDefaultHdrConfig(), evStep: 5 }).ok).toBe(false);
    expect(validateHdrConfigStrict({ ...createDefaultHdrConfig(), bracketCount: 4 }).ok).toBe(
      false,
    );

    const storage = createMemoryStorage();
    const store = createHdrBracketMergeStore(storage);
    const root = await mountStrict(
      createElement(HdrBracketMergeStudioPanel, {
        projectId: "a11y-proj",
        storage,
        store,
        defaultOpen: true,
      }),
    );

    const evInput = root.querySelector('[data-testid="hdr-ev-step-input"]');
    if (!evInput) throw new Error("missing ev input");
    await act(async () => {
      setReactInputValue(evInput, "9.9");
    });
    expect(evInput.getAttribute("aria-invalid")).toBe("true");
    const alertId = root.querySelector('[role="alert"]')?.getAttribute("id");
    expect(evInput.getAttribute("aria-describedby")).toBe(alertId);

    // Keyboard guard on <select> does NOT call preventDefault() and consumes next change
    const sampleSelect = root.querySelector('[data-testid="hdr-sample-select"]');
    if (!sampleSelect) throw new Error("missing sample select");
    const kd = makeMiniEvent("keydown", { key: "Enter", repeat: true });
    await act(async () => {
      sampleSelect.dispatchEvent(kd);
    });
    expect(kd.defaultPrevented).toBe(false);
    await act(async () => {
      setReactInputValue(sampleSelect, "severe_ghost_clip_fail");
    });
    expect(store.getSnapshot("a11y-proj", storage).config.sampleId).toBe("arch_interior_3ev_pass");

    // Next normal change succeeds
    await act(async () => {
      setReactInputValue(sampleSelect, "night_city_reinhard_pass");
    });
    expect(store.getSnapshot("a11y-proj", storage).config.sampleId).toBe(
      "night_city_reinhard_pass",
    );

    // S3-extra: Fixing invalid numeric input AND invalid job label clears aria-invalid & role="alert"
    await act(async () => {
      setReactInputValue(evInput, "2.0");
    });
    expect(evInput.getAttribute("aria-invalid")).toBeNull();
    expect(root.querySelector('[role="alert"]')).toBeNull();

    const labelInput = root.querySelector('[data-testid="hdr-job-label-input"]');
    if (!labelInput) throw new Error("missing label input");
    await act(async () => {
      setReactInputValue(labelInput, "bad\u0007label");
    });
    expect(labelInput.getAttribute("aria-invalid")).toBe("true");
    expect(root.querySelector('[role="alert"]')).not.toBeNull();
    await act(async () => {
      setReactInputValue(labelInput, "正常ラベル");
    });
    expect(labelInput.getAttribute("aria-invalid")).toBeNull();
    expect(root.querySelector('[role="alert"]')).toBeNull();

    // S3-extra: <select> ArrowDown with repeat/IME/modifier blocked without preventDefault(), normal ArrowDown clears
    const arrowRepeat = makeMiniEvent("keydown", { key: "ArrowDown", repeat: true });
    await act(async () => {
      sampleSelect.dispatchEvent(arrowRepeat);
    });
    expect(arrowRepeat.defaultPrevented).toBe(false);
    await act(async () => {
      setReactInputValue(sampleSelect, "severe_ghost_clip_fail");
    });
    expect(store.getSnapshot("a11y-proj", storage).config.sampleId).toBe(
      "night_city_reinhard_pass",
    );

    const enterBlock = makeMiniEvent("keydown", { key: "Enter", keyCode: 229 });
    const arrowNormal = makeMiniEvent("keydown", { key: "ArrowDown" });
    await act(async () => {
      sampleSelect.dispatchEvent(enterBlock);
      sampleSelect.dispatchEvent(arrowNormal);
    });
    expect(enterBlock.defaultPrevented).toBe(false);
    await act(async () => {
      setReactInputValue(sampleSelect, "sunset_landscape_5ev_pass");
    });
    expect(store.getSnapshot("a11y-proj", storage).config.sampleId).toBe(
      "sunset_landscape_5ev_pass",
    );

    // S3-extra: Button IME block cleared on pointerdown / blur
    const undoBtn = root.querySelector('[data-testid="hdr-undo-btn"]');
    if (!undoBtn) throw new Error("missing undo btn");
    const countBefore = store.getSnapshot("a11y-proj", storage).undoCount;
    await act(async () => {
      undoBtn.dispatchEvent(makeMiniEvent("keydown", { key: "Enter", isComposing: true }));
      undoBtn.click();
    });
    expect(store.getSnapshot("a11y-proj", storage).undoCount).toBe(countBefore);
    await act(async () => {
      undoBtn.dispatchEvent(makeMiniEvent("keydown", { key: " ", ctrlKey: true }));
      undoBtn.dispatchEvent(makeMiniEvent("pointerdown", { bubbles: true }));
      undoBtn.click();
    });
    expect(store.getSnapshot("a11y-proj", storage).undoCount).toBe(countBefore - 1);
  });

  it("S4: 作品別分離・汚染キー6種・50段Undo/Redo・破損3パターン・両キー完全3点ロールバック", () => {
    const storage = createMemoryStorage();
    const store = createHdrBracketMergeStore(storage);

    // Collision-free reversible encoding & 6 polluted keys as projectId
    const tags = new Set(
      [
        null,
        undefined,
        "",
        "null",
        "a:b",
        "a_b",
        "__proto__",
        "constructor",
        "prototype",
        "toString",
        "valueOf",
        "hasOwnProperty",
      ].map((p) => encodeHdrProjectTag(p)),
    );
    expect(tags.size).toBe(12);

    // Unhydrated write rejected
    expect(store.commitConfig("unhydrated", createDefaultHdrConfig(), storage).ok).toBe(false);

    // Polluted key projectId safe round-trip + 50-step Undo/Redo eviction
    const pid = "__proto__";
    store.getSnapshot(pid, storage);
    for (let i = 1; i <= 52; i += 1) {
      const res = store.commitConfig(
        pid,
        { ...createDefaultHdrConfig(), shadowLiftPct: i },
        storage,
      );
      expect(res.ok).toBe(true);
    }
    const snap52 = store.getSnapshot(pid, storage);
    expect(snap52.undoCount).toBe(HDR_MERGE_HISTORY_LIMIT);
    expect(snap52.config.shadowLiftPct).toBe(52);
    // Sibling untouched
    expect(store.getSnapshot("constructor", storage).config.shadowLiftPct).toBe(35);

    // Undo / redo
    expect(store.undo(pid, storage).ok).toBe(true);
    expect(store.getSnapshot(pid, storage).config.shadowLiftPct).toBe(51);
    expect(store.redo(pid, storage).ok).toBe(true);
    expect(store.getSnapshot(pid, storage).config.shadowLiftPct).toBe(52);

    // Corrupt BOTH keys simultaneously -> clearScopeQuarantine guards topLevelCorrupted (0 writes)
    const dualStorage = createMemoryStorage();
    dualStorage.map.set(getHdrDataKey("dual"), "{bad-data");
    dualStorage.map.set(getHdrQuarantineKey("dual"), "{bad-q");
    const dStore = createHdrBracketMergeStore(dualStorage);
    const dSnap = dStore.getSnapshot("dual", dualStorage);
    expect(dSnap.isTopLevelCorrupted).toBe(true);
    expect(dSnap.isQuarantined).toBe(true);
    const dSetSpy = vi.spyOn(dualStorage, "setItem");
    const dRmSpy = vi.spyOn(dualStorage, "removeItem");
    expect(dStore.clearScopeQuarantine("dual", dualStorage).ok).toBe(false);
    expect(dSetSpy).toHaveBeenCalledTimes(0);
    expect(dRmSpy).toHaveBeenCalledTimes(0);

    // Silent readback mismatch on clearTopLevelCorruption -> full 3-point rollback incl. lastError
    const rbStorage = createMemoryStorage();
    rbStorage.map.set(getHdrDataKey("rb"), "{corrupt");
    const rbStore = createHdrBracketMergeStore(rbStorage);
    const beforeSnap = rbStore.getSnapshot("rb", rbStorage);
    const prevErr = beforeSnap.lastError;
    const origGet = rbStorage.getItem.bind(rbStorage);
    let failReadback = true;
    rbStorage.getItem = (k: string) => {
      if (failReadback && k === getHdrDataKey("rb")) return "{corrupt";
      return origGet(k);
    };
    const clearFail = rbStore.clearTopLevelCorruption("rb", rbStorage);
    expect(clearFail.ok).toBe(false);
    const afterFailSnap = rbStore.getSnapshot("rb", rbStorage);
    expect(afterFailSnap.isTopLevelCorrupted).toBe(true);
    expect(afterFailSnap.lastError).toBe(prevErr);
    expect(rbStorage.map.get(getHdrDataKey("rb"))).toBe("{corrupt");
    expect(rbStorage.map.has(getHdrQuarantineKey("rb"))).toBe(false);

    // Now succeed
    failReadback = false;
    rbStorage.getItem = origGet;
    const clearOk = rbStore.clearTopLevelCorruption("rb", rbStorage);
    expect(clearOk.ok).toBe(true);
    expect(rbStore.getSnapshot("rb", rbStorage).isTopLevelCorrupted).toBe(false);

    // S4-extra: Real multi-byte UTF-8 > 4 MiB (UTF-16 < 4M) rejected on hydrate AND commitConfig
    const jpPad = "あ".repeat(1_400_000); // 1.4M UTF-16 chars = 4.2M UTF-8 bytes
    expect(jpPad.length).toBeLessThan(HDR_STORAGE_MAX_UTF8_BYTES);
    expect(measureUtf8Bytes(jpPad)).toBeGreaterThan(HDR_STORAGE_MAX_UTF8_BYTES);

    const budgetStorage = createMemoryStorage();
    budgetStorage.map.set(
      getHdrDataKey("mb-over"),
      JSON.stringify({
        format: HDR_MERGE_FORMAT,
        schemaVersion: HDR_MERGE_SCHEMA_VERSION,
        config: { ...createDefaultHdrConfig(), jobLabel: jpPad },
        undoStack: [],
        redoStack: [],
      }),
    );
    const bStore = createHdrBracketMergeStore(budgetStorage);
    expect(bStore.getSnapshot("mb-over", budgetStorage).isTopLevelCorrupted).toBe(true);

    // S4-extra: Valid quarantine-only key + clearScopeQuarantine succeeds & removes qKey
    const qOnlyStorage = createMemoryStorage();
    qOnlyStorage.map.set(
      getHdrQuarantineKey("qonly"),
      JSON.stringify({ __quarantined: true, reason: "テスト隔離", rawPayload: null }),
    );
    const qStore = createHdrBracketMergeStore(qOnlyStorage);
    const qSnap = qStore.getSnapshot("qonly", qOnlyStorage);
    expect(qSnap.isQuarantined).toBe(true);
    expect(qSnap.isTopLevelCorrupted).toBe(false);
    expect(qStore.clearScopeQuarantine("qonly", qOnlyStorage).ok).toBe(true);
    expect(qOnlyStorage.map.has(getHdrQuarantineKey("qonly"))).toBe(false);
    expect(qStore.getSnapshot("qonly", qOnlyStorage).isQuarantined).toBe(false);

    // S4-extra: getServerSnapshot isolated from client mutations
    const isoStorage = createMemoryStorage();
    const isoStore = createHdrBracketMergeStore(isoStorage);
    const srvBefore = isoStore.getServerSnapshot("iso");
    isoStore.getSnapshot("iso", isoStorage);
    isoStore.commitConfig("iso", { ...createDefaultHdrConfig(), shadowLiftPct: 88 }, isoStorage);
    const srvAfter = isoStore.getServerSnapshot("iso");
    expect(srvAfter).toBe(srvBefore);
    expect(srvAfter.config.shadowLiftPct).toBe(35);

    // S4-extra: prevRead failure rejects write early (0 writes)
    const errReadStorage = createMemoryStorage();
    const erStore = createHdrBracketMergeStore(errReadStorage);
    erStore.getSnapshot("er", errReadStorage);
    const origErGet = errReadStorage.getItem.bind(errReadStorage);
    const erSetSpy = vi.spyOn(errReadStorage, "setItem");
    errReadStorage.getItem = () => {
      throw new Error("read failure");
    };
    expect(
      erStore.commitConfig("er", { ...createDefaultHdrConfig(), shadowLiftPct: 77 }, errReadStorage)
        .ok,
    ).toBe(false);
    expect(erSetSpy).toHaveBeenCalledTimes(0);
    errReadStorage.getItem = origErGet;

    // S4-extra: Partial 1-key write throw rolls back absent key via removeItem & absorbs rollback throw
    const partStorage = createMemoryStorage();
    const pStore = createHdrBracketMergeStore(partStorage);
    pStore.getSnapshot("pt", partStorage);
    const origRm = partStorage.removeItem.bind(partStorage);
    let rmCalls = 0;
    partStorage.removeItem = (k: string) => {
      rmCalls += 1;
      if (rmCalls === 1) {
        throw new Error("disk full on second key remove");
      }
      origRm(k);
    };
    const partRes = pStore.commitConfig(
      "pt",
      { ...createDefaultHdrConfig(), shadowLiftPct: 66 },
      partStorage,
    );
    expect(partRes.ok).toBe(false);
    expect(partStorage.map.has(getHdrDataKey("pt"))).toBe(false);
    expect(pStore.getSnapshot("pt", partStorage).config.shadowLiftPct).toBe(35);
    // Secondary rollback throw absorbed cleanly
    rmCalls = 0;
    partStorage.removeItem = () => {
      throw new Error("always fail remove");
    };
    expect(
      pStore.commitConfig("pt", { ...createDefaultHdrConfig(), shadowLiftPct: 77 }, partStorage).ok,
    ).toBe(false);
    expect(pStore.getSnapshot("pt", partStorage).config.shadowLiftPct).toBe(35);
    partStorage.removeItem = origRm;

    // S4-extra: Post-reload history preserved
    const relStorage = createMemoryStorage();
    const relStore1 = createHdrBracketMergeStore(relStorage);
    relStore1.getSnapshot("rel", relStorage);
    relStore1.commitConfig("rel", { ...createDefaultHdrConfig(), shadowLiftPct: 44 }, relStorage);
    relStore1.commitConfig("rel", { ...createDefaultHdrConfig(), shadowLiftPct: 55 }, relStorage);
    const relStore2 = createHdrBracketMergeStore(relStorage);
    const relSnap = relStore2.getSnapshot("rel", relStorage);
    expect(relSnap.config.shadowLiftPct).toBe(55);
    expect(relSnap.undoCount).toBe(2);
    expect(relStore2.undo("rel", relStorage).ok).toBe(true);
    expect(relStore2.getSnapshot("rel", relStorage).config.shadowLiftPct).toBe(44);
  });

  it("S5: 確認モーダル2連打防止・LIFO Escape・FileReader世代管理・blob: 3点検証", async () => {
    // blob URL 3-point validation
    expect(isValidHdrBlobUrl("blob:https://example.com/1234")).toBe(true);
    expect(isValidHdrBlobUrl("blob:")).toBe(false);
    expect(isValidHdrBlobUrl("BLOB:https://example.com/1234")).toBe(false);
    expect(isValidHdrBlobUrl("blob: https://example.com/1234")).toBe(false);
    expect(isValidHdrBlobUrl("javascript:alert(1)")).toBe(false);

    const storage = createMemoryStorage();
    const store = createHdrBracketMergeStore(storage);
    store.getSnapshot("m-proj", storage);
    store.commitConfig("m-proj", getHdrSampleSpec("night_city_reinhard_pass").config, storage);
    const setSpy = vi.spyOn(storage, "setItem");

    const root = await mountStrict(
      createElement(HdrBracketMergeStudioPanel, {
        projectId: "m-proj",
        storage,
        store,
        defaultOpen: true,
        blobRevokeGraceMs: 0,
      }),
    );

    // LIFO Escape closes confirm modal without window.addEventListener("keydown")
    await act(async () => {
      root.querySelector('[data-testid="hdr-reset-btn"]')?.click();
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(root.querySelector('[data-testid="hdr-confirm-modal"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Double-click confirm executes once
    await act(async () => {
      root.querySelector('[data-testid="hdr-reset-btn"]')?.click();
    });
    const okBtn = root.querySelector('[data-testid="hdr-confirm-ok-btn"]');
    if (!okBtn) throw new Error("missing confirm ok btn");
    const callsBefore = setSpy.mock.calls.length;
    await act(async () => {
      okBtn.dispatchEvent(makeMiniEvent("click", { bubbles: true, nativeEvent: { id: 1 } }));
      okBtn.dispatchEvent(makeMiniEvent("click", { bubbles: true, nativeEvent: { id: 2 } }));
    });
    expect(setSpy.mock.calls.length - callsBefore).toBe(1);

    // Stale FileReader aborted on project switch does not overwrite new project alert
    const fileInput = root.querySelector('[data-testid="hdr-import-file-input"]');
    if (!fileInput) throw new Error("missing file input");
    const f1 = new File(['{"a":1}'], "pack.json", { type: "application/json" });
    fileInput.files = [f1];
    await act(async () => {
      fileInput.dispatchEvent(makeMiniEvent("change", { bubbles: true }));
    });
    const reader1 = FakeFileReader.instances[0];
    await mountStrict(
      createElement(HdrBracketMergeStudioPanel, {
        projectId: "m-proj-2",
        storage,
        store,
        defaultOpen: true,
        blobRevokeGraceMs: 0,
      }),
    );
    expect(reader1?.aborted).toBe(true);
    await act(async () => {
      reader1.result = exportHdrMergeJson(getHdrSampleSpec("severe_ghost_clip_fail").config, "x");
      reader1.onload?.();
    });
    expect(root.querySelector('[data-testid="hdr-confirm-modal"]')).toBeNull();

    // Blob download throws on click -> still revokes valid URL safely in finally
    const origCreateUrl = URL.createObjectURL;
    const origRevokeUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:https://example.com/ok-uuid");
    const revokeSpy = vi.fn();
    URL.revokeObjectURL = revokeSpy;
    testDoc.onAnchorClick = () => {
      throw new Error("blocked click");
    };
    try {
      await act(async () => {
        root.querySelector('[data-testid="hdr-export-json-btn"]')?.click();
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(revokeSpy).toHaveBeenCalledWith("blob:https://example.com/ok-uuid");
    } finally {
      testDoc.onAnchorClick = undefined;
      URL.createObjectURL = origCreateUrl;
      URL.revokeObjectURL = origRevokeUrl;
    }

    // S5-extra: 0 B and >1 MiB rejected BEFORE FileReader.readAsText
    const countReadersBefore = FakeFileReader.instances.length;
    fileInput.files = [new File([], "empty.json", { type: "application/json" })];
    await act(async () => {
      fileInput.dispatchEvent(makeMiniEvent("change", { bubbles: true }));
    });
    expect(FakeFileReader.instances.length).toBe(countReadersBefore);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain("0 B");

    const bigFile = new File(["x".repeat(HDR_SINGLE_MAX_UTF8_BYTES + 1)], "big.json", {
      type: "application/json",
    });
    fileInput.files = [bigFile];
    await act(async () => {
      fileInput.dispatchEvent(makeMiniEvent("change", { bubbles: true }));
    });
    expect(FakeFileReader.instances.length).toBe(countReadersBefore);

    // Late onerror / onabort from aborted reader does NOT overwrite current alert
    const alertBeforeLate = root.querySelector('[role="alert"]')?.textContent;
    await act(async () => {
      reader1.onerror?.();
      reader1.onabort?.();
    });
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(alertBeforeLate);

    // Invalid blob URL is NOT revoked and does NOT overwrite existing role="alert"
    const origCreateUrlBad = URL.createObjectURL;
    const origRevokeUrlBad = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "BLOB:https://example.com/bad");
    const revokeBadSpy = vi.fn();
    URL.revokeObjectURL = revokeBadSpy;
    try {
      await act(async () => {
        root.querySelector('[data-testid="hdr-export-json-btn"]')?.click();
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(revokeBadSpy).toHaveBeenCalledTimes(0);
      expect(root.querySelector('[role="alert"]')?.textContent).toBe(alertBeforeLate);
    } finally {
      URL.createObjectURL = origCreateUrlBad;
      URL.revokeObjectURL = origRevokeUrlBad;
    }

    // Re-open modal after close allows executing again (lock released)
    await act(async () => {
      root.querySelector('[data-testid="hdr-reset-btn"]')?.click();
    });
    expect(root.querySelector('[data-testid="hdr-confirm-modal"]')).not.toBeNull();
    await act(async () => {
      root.querySelector('[data-testid="hdr-confirm-cancel-btn"]')?.click();
    });
    expect(root.querySelector('[data-testid="hdr-confirm-modal"]')).toBeNull();
  });

  it("S6: 4形式書き出し往復・厳格JSONスキャナ・CSV/Markdown/SVGサニタイズ", () => {
    const cfg = getHdrSampleSpec("sunset_landscape_5ev_pass").config;
    const exportedJson = exportHdrMergeJson(cfg, "proj/alpha");
    const imported = importHdrPackJson(exportedJson);
    expect(imported.ok).toBe(true);
    if (imported.ok) expect(imported.config).toEqual(cfg);

    // Strict JSON scanner checks
    expect(
      scanAndParseStrictHdrJson("\uFEFF", { maxUtf8Bytes: 100, maxNodes: 100, maxDepth: 16 }).ok,
    ).toBe(false);
    expect(
      scanAndParseStrictHdrJson("\uFEFF\uFEFF{}", {
        maxUtf8Bytes: 100,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(false);
    expect(
      scanAndParseStrictHdrJson('\uFEFF{"a":"x\\ny"}', {
        maxUtf8Bytes: 100,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(true);
    expect(
      scanAndParseStrictHdrJson('{"a":"x\\by"}', { maxUtf8Bytes: 100, maxNodes: 100, maxDepth: 16 })
        .ok,
    ).toBe(false);
    expect(
      scanAndParseStrictHdrJson('{"a\\nb":1}', { maxUtf8Bytes: 100, maxNodes: 100, maxDepth: 16 })
        .ok,
    ).toBe(false);
    expect(
      scanAndParseStrictHdrJson('{"\\u005f\\u005fproto\\u005f\\u005f":1}', {
        maxUtf8Bytes: 100,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(false);
    expect(
      scanAndParseStrictHdrJson('{"__quarantined":true}', {
        maxUtf8Bytes: 100,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(false);
    expect(
      scanAndParseStrictHdrJson('{"a":1,"a":2}', { maxUtf8Bytes: 100, maxNodes: 100, maxDepth: 16 })
        .ok,
    ).toBe(false);
    expect(
      scanAndParseStrictHdrJson('{"a":1e309}', { maxUtf8Bytes: 100, maxNodes: 100, maxDepth: 16 })
        .ok,
    ).toBe(false);
    expect(
      scanAndParseStrictHdrJson('{"a":-1e309}', { maxUtf8Bytes: 100, maxNodes: 100, maxDepth: 16 })
        .ok,
    ).toBe(false);
    expect(
      scanAndParseStrictHdrJson("{} trailing", { maxUtf8Bytes: 100, maxNodes: 100, maxDepth: 16 })
        .ok,
    ).toBe(false);
    expect(
      scanAndParseStrictHdrJson('{"a":"\\u0000"}', {
        maxUtf8Bytes: 100,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(false);
    expect(
      scanAndParseStrictHdrJson('{"a":"\\uFEFF"}', {
        maxUtf8Bytes: 100,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(false);

    // Depth 16 w/ leaf accepted, 17 rejected, unclosed deep safe (no stack overflow)
    const d16 = `${"[".repeat(HDR_MAX_DEPTH)}1${"]".repeat(HDR_MAX_DEPTH)}`;
    const d17 = `${"[".repeat(HDR_MAX_DEPTH + 1)}1${"]".repeat(HDR_MAX_DEPTH + 1)}`;
    expect(
      scanAndParseStrictHdrJson(d16, { maxUtf8Bytes: 1024, maxNodes: 100, maxDepth: HDR_MAX_DEPTH })
        .ok,
    ).toBe(true);
    expect(
      scanAndParseStrictHdrJson(d17, { maxUtf8Bytes: 1024, maxNodes: 100, maxDepth: HDR_MAX_DEPTH })
        .ok,
    ).toBe(false);
    expect(
      scanAndParseStrictHdrJson("[".repeat(5000), {
        maxUtf8Bytes: 10000,
        maxNodes: 10000,
        maxDepth: HDR_MAX_DEPTH,
      }).ok,
    ).toBe(false);

    // Node count 10,000 vs 10,001
    const arrOk = `[${Array(HDR_SINGLE_MAX_NODES - 1)
      .fill("1")
      .join(",")}]`;
    const arrFail = `[${Array(HDR_SINGLE_MAX_NODES).fill("1").join(",")}]`;
    expect(
      scanAndParseStrictHdrJson(arrOk, {
        maxUtf8Bytes: HDR_SINGLE_MAX_UTF8_BYTES,
        maxNodes: HDR_SINGLE_MAX_NODES,
        maxDepth: HDR_MAX_DEPTH,
      }).ok,
    ).toBe(true);
    expect(
      scanAndParseStrictHdrJson(arrFail, {
        maxUtf8Bytes: HDR_SINGLE_MAX_UTF8_BYTES,
        maxNodes: HDR_SINGLE_MAX_NODES,
        maxDepth: HDR_MAX_DEPTH,
      }).ok,
    ).toBe(false);

    // CSV checks
    const csv = exportHdrMergeCsv(
      cfg,
      "file:///Users/alice/secret.png https://example.com v1.0 1/2",
    );
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).not.toContain("/Users/alice");
    expect(csv).toContain("https://example.com");
    expect(csv).toContain("v1.0");
    expect(csv).toContain("1/2");
    expect(escapeHdrCsvCell("-12.5")).toBe("-12.5");
    expect(escapeHdrCsvCell("\u2060=SUM(A1)")).toBe("'\u2060=SUM(A1)");
    expect(escapeHdrCsvCell("\tCMD")).toBe("'\tCMD");
    expect(escapeHdrCsvCell('a,b"c')).toBe('"a,b""c"');

    // Markdown checks
    expect(escapeHdrMarkdownText("j&tab;ava&newline;script:alert(1)")).toBe("[危険スキーム遮断]");
    expect(escapeHdrMarkdownText("&#x6a;avascript:alert(1)")).toBe("[危険スキーム遮断]");
    expect(escapeHdrMarkdownText("```js\ncode\n```")).not.toContain("```");
    expect(
      stripHdrLocalPaths(
        "file:///tmp/x.png C:\\Users\\a\\b.png /home/u/c.png https://ok.example/a",
      ),
    ).toBe("[パス非表示] [パス非表示] [パス非表示] https://ok.example/a");
    const md = exportHdrMergeMarkdown({ ...cfg, jobLabel: "<script>alert(1)</script>" }, "scope");
    expect(md).not.toContain("<script>");

    // SVG checks
    const svg = exportHdrMergeSvg(
      {
        ...cfg,
        jobLabel: "x<script>alert(1)</script> onclick=x var(--a) url(#b) data:text/html\uFFFE",
      },
      "scope",
    );
    expect(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(svg).not.toMatch(
      /var\(|url\(|<clipPath|<script|<foreignObject|\bon[a-z]+=|\bsrc=|\bhref=|\bstyle=|data:/i,
    );
    // S6-extra: BOM counts toward UTF-8 1 MiB limit BEFORE stripping
    const exact1MiB = `{"a":"${"x".repeat(HDR_SINGLE_MAX_UTF8_BYTES - 8)}"}`;
    expect(measureUtf8Bytes(exact1MiB)).toBe(HDR_SINGLE_MAX_UTF8_BYTES);
    expect(
      scanAndParseStrictHdrJson(exact1MiB, {
        maxUtf8Bytes: HDR_SINGLE_MAX_UTF8_BYTES,
        maxNodes: HDR_SINGLE_MAX_NODES,
        maxDepth: HDR_MAX_DEPTH,
      }).ok,
    ).toBe(true);
    expect(
      scanAndParseStrictHdrJson(`\uFEFF${exact1MiB}`, {
        maxUtf8Bytes: HDR_SINGLE_MAX_UTF8_BYTES,
        maxNodes: HDR_SINGLE_MAX_NODES,
        maxDepth: HDR_MAX_DEPTH,
      }).ok,
    ).toBe(false);

    // S6-extra: All 6 polluted keys & lone surrogates rejected
    for (const pk of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "valueOf",
      "hasOwnProperty",
    ]) {
      expect(
        scanAndParseStrictHdrJson(`{"${pk}":1}`, { maxUtf8Bytes: 200, maxNodes: 100, maxDepth: 16 })
          .ok,
      ).toBe(false);
    }
    expect(
      scanAndParseStrictHdrJson('{"a":"\\uD800"}', {
        maxUtf8Bytes: 100,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(false);
    expect(
      scanAndParseStrictHdrJson('{"a":"\uD800"}', {
        maxUtf8Bytes: 100,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(false);

    // S6-extra: Markdown double entity, U+2060, surrogate ref, non-convergent (>8 passes), NaN -> "—"
    expect(escapeHdrMarkdownText("java&amp;#x73;cript:alert(1)")).toBe("[危険スキーム遮断]");
    expect(escapeHdrMarkdownText("java\u2060script:alert(1)")).toBe("[危険スキーム遮断]");
    expect(escapeHdrMarkdownText("&#xD800;")).toBe("&#xD800;");
    expect(escapeHdrMarkdownText("&amp;&amp;&amp;&amp;&amp;&amp;&amp;&amp;&amp;&amp;colon;")).toBe(
      "&amp;&amp;&amp;&amp;&amp;&amp;&amp;&amp;&amp;&amp;colon;",
    );
    expect(escapeHdrMarkdownText("&amp;amp;amp;amp;amp;amp;amp;amp;amp;amp;colon;")).toBe(
      "[危険スキーム遮断]",
    );
    const mdNan = exportHdrMergeMarkdown(
      { ...cfg, evStep: Number.NaN, localContrastStrength: Number.POSITIVE_INFINITY },
      "scope",
    );
    expect(mdNan).toContain("—");

    // S6-extra: SVG well-formedness (balanced opening/closing tags & xmlns)
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg.trim().endsWith("</svg>")).toBe(true);
    expect(sanitizeHdrSvgLabel("javascript:alert(1)")).toBe("[除去]alert(1)");
  });

  it("S7: theme.css 変数整合・ハードコード色ゼロ・10px未満ゼロ", () => {
    const rootDir = path.resolve(__dirname, "../..");
    const themeCss = fs.readFileSync(path.join(rootDir, "src/styles/theme.css"), "utf8");
    const definedVars = new Set(
      Array.from(themeCss.matchAll(/(--[a-z0-9-]+)\s*:/gi)).map((m) => m[1]),
    );
    const panelSrc = fs.readFileSync(
      path.join(rootDir, "src/features/photo/HdrBracketMergeStudioPanel.tsx"),
      "utf8",
    );
    const usedVars = Array.from(panelSrc.matchAll(/var\((--[a-z0-9-]+)\)/gi)).map((m) => m[1]);
    for (const v of usedVars) {
      expect(definedVars.has(v), `Undefined CSS var: ${v}`).toBe(true);
    }
    const panelCodeNoComments = panelSrc
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\n]*/g, "");
    expect(panelCodeNoComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelCodeNoComments).not.toMatch(/text-\[(?:[0-9]|9\.\d+)px\]/);
    expect(panelCodeNoComments).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelCodeNoComments).not.toMatch(/window\.addEventListener\(\s*["']keydown["']/);
  });
});
