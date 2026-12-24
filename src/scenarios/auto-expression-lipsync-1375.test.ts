import fs from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invokeTopModalEscapeHandler, registerModalEscapeHandler } from "../app/useStudioShortcuts";
import { AutoExpressionLipsyncStudioPanel } from "../features/storyboard/AutoExpressionLipsyncStudioPanel";
import {
  cloneExpressionConfig,
  createDefaultExpressionConfig,
  EXPRESSION_LIPSYNC_PACK_FORMAT,
  EXPRESSION_LIPSYNC_PACK_VERSION,
  EXPRESSION_LIPSYNC_SIMULATION_NOTICE,
  EXPRESSION_MAX_PACK_BYTES,
  EXPRESSION_MAX_PACK_NODES,
  EXPRESSION_MAX_STORAGE_BYTES,
  EXPRESSION_MAX_STORAGE_NODES,
  EXPRESSION_PRESETS,
  type ExpressionLipsyncConfig,
  evaluateExpressionLipsync,
  exportExpressionCsv,
  exportExpressionMarkdown,
  exportExpressionPackJson,
  exportExpressionSvg,
  importExpressionPackJson,
  parseLipsyncPhonemes,
  sanitizeExpressionMarkdownText,
  scanStrictExpressionJson,
  scrubLocalPaths,
  utf8ByteLength,
  validateExpressionLipsyncConfig,
} from "../features/storyboard/autoExpressionLipsyncEngine";
import {
  AUTO_EXPRESSION_MAX_HISTORY,
  AUTO_EXPRESSION_NORMAL_KEY_PREFIX,
  AUTO_EXPRESSION_QUARANTINE_KEY_PREFIX,
  AUTO_EXPRESSION_STORAGE_VERSION,
  autoExpressionLipsyncActions,
  getExpressionProjectSnapshot,
  normalizeExpressionProjectKey,
  resolveExpressionStorageKeys,
} from "../features/storyboard/autoExpressionLipsyncStore";

const ROOT = path.resolve(__dirname, "../..");

// ---------------------------------------------------------------------------
// Zero-dependency minimal DOM harness for React 19 createRoot + <StrictMode>
// ---------------------------------------------------------------------------

interface ListenerEntry {
  fn: (ev: unknown) => void;
  capture: boolean;
}

class MiniNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: MiniDoc | null;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  private listeners = new Map<string, ListenerEntry[]>();

  constructor(nodeType: number, nodeName: string, ownerDocument: MiniDoc | null) {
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
    child.parentNode = this;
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
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  contains(node: MiniNode | null): boolean {
    let cur: MiniNode | null = node;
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
  ): void {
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
  ): void {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(rawEv: Record<string, unknown>): boolean {
    const ev: Record<string, unknown> = {
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        ev.defaultPrevented = true;
      },
      stopPropagation() {
        ev.propagationStopped = true;
      },
      stopImmediatePropagation() {
        ev.propagationStopped = true;
      },
      ...rawEv,
      target: this,
    };
    const pathNodes: MiniNode[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      pathNodes.push(cur);
      cur = cur.parentNode;
    }
    for (let i = pathNodes.length - 1; i >= 0; i -= 1) {
      ev.currentTarget = pathNodes[i];
      for (const entry of [...(pathNodes[i].listeners.get(String(ev.type)) ?? [])]) {
        if (entry.capture) entry.fn(ev);
      }
      if (ev.propagationStopped) return !ev.defaultPrevented;
    }
    for (let i = 0; i < pathNodes.length; i += 1) {
      ev.currentTarget = pathNodes[i];
      for (const entry of [...(pathNodes[i].listeners.get(String(ev.type)) ?? [])]) {
        if (!entry.capture) entry.fn(ev);
      }
      if (ev.propagationStopped) return !ev.defaultPrevented;
    }
    return !ev.defaultPrevented;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(text: string, ownerDocument: MiniDoc) {
    super(3, "#text", ownerDocument);
    this.data = text;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = v;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(v: string) {
    this.data = v;
  }
}

class MiniComment extends MiniNode {
  data: string;
  constructor(text: string, ownerDocument: MiniDoc) {
    super(8, "#comment", ownerDocument);
    this.data = text;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  type = "";
  href = "";
  download = "";
  files: File[] | null = null;
  clickedCount = 0;

  constructor(
    tagName: string,
    ownerDocument: MiniDoc,
    namespaceURI = "http://www.w3.org/1999/xhtml",
  ) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
  }
  get options(): MiniElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => {
        if (c instanceof MiniText) return c.data;
        if (c instanceof MiniElement) return c.textContent;
        return "";
      })
      .join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(new MiniText(v, this.ownerDocument));
    }
  }
  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === "value") this.value = str;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
    if (name === "type") this.type = str;
    if (name === "href") this.href = str;
    if (name === "download") this.download = str;
  }
  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  blur(): void {
    if (this.ownerDocument?.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
    this.dispatchEvent({ type: "blur" });
    this.dispatchEvent({ type: "focusout" });
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  click(): void {
    this.clickedCount += 1;
    this.dispatchEvent({ type: "click" });
  }
  getReactProps(): Record<string, unknown> | null {
    const rec = this as unknown as Record<string, unknown>;
    const key = Object.keys(rec).find((k) => k.startsWith("__reactProps$"));
    return key ? (rec[key] as Record<string, unknown>) : null;
  }
  findAll(pred: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const visit = (n: MiniNode) => {
      if (n instanceof MiniElement) {
        if (pred(n)) out.push(n);
        for (const c of n.childNodes) visit(c);
      }
    };
    visit(this);
    return out;
  }
  findByTestId(id: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
}

class MiniDoc extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown = null;

  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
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
}

function makeMemoryStorage() {
  const map = new Map<string, string>();
  let setCalls = 0;
  let removeCalls = 0;
  let throwOnSet: ((key: string, val: string) => boolean) | null = null;
  let throwOnGet: ((key: string) => boolean) | null = null;
  let corruptReadback: ((key: string, val: string) => string | null) | null = null;
  let silentIgnoreRemove = false;

  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      if (throwOnGet?.(key)) throw new Error("read fail");
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      removeCalls += 1;
      if (silentIgnoreRemove) return;
      map.delete(key);
    },
    setItem(key: string, value: string) {
      setCalls += 1;
      if (throwOnSet?.(key, value)) throw new Error("write fail");
      const altered = corruptReadback?.(key, value);
      map.set(key, altered !== undefined && altered !== null ? altered : value);
    },
  };

  return {
    storage,
    map,
    get setCalls() {
      return setCalls;
    },
    get removeCalls() {
      return removeCalls;
    },
    resetCounters() {
      setCalls = 0;
      removeCalls = 0;
    },
    setThrowOnSet(fn: ((key: string, val: string) => boolean) | null) {
      throwOnSet = fn;
    },
    setThrowOnGet(fn: ((key: string) => boolean) | null) {
      throwOnGet = fn;
    },
    setCorruptReadback(fn: ((key: string, val: string) => string | null) | null) {
      corruptReadback = fn;
    },
    setSilentIgnoreRemove(flag: boolean) {
      silentIgnoreRemove = flag;
    },
  };
}

function makeFakeWindow() {
  const listeners = new Map<string, ListenerEntry[]>();
  return {
    HTMLIFrameElement: class HTMLIFrameElementStub {},
    addEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opt?: boolean | AddEventListenerOptions,
    ) {
      const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
      const list = listeners.get(type) ?? [];
      list.push({ fn, capture });
      listeners.set(type, list);
    },
    removeEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opt?: boolean | AddEventListenerOptions,
    ) {
      const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.findIndex((i) => i.fn === fn && i.capture === capture);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type: string, ev: Record<string, unknown> = {}) {
      for (const entry of [...(listeners.get(type) ?? [])]) {
        entry.fn({ type, ...ev });
      }
    },
    event: undefined as unknown,
  };
}

function clickEl(el: MiniElement): void {
  const props = el.getReactProps();
  const onClick = props?.onClick as ((ev: unknown) => void) | undefined;
  let prevented = false;
  let stopped = false;
  if (onClick) {
    onClick({
      currentTarget: el,
      target: el,
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
    });
  }
  void prevented;
  void stopped;
}

function triggerKeyDown(el: MiniElement, key: string, extra: Record<string, unknown> = {}) {
  const props = el.getReactProps();
  const onKeyDown = props?.onKeyDown as ((ev: unknown) => void) | undefined;
  let defaultPrevented = false;
  let propagationStopped = false;
  if (onKeyDown) {
    onKeyDown({
      key,
      currentTarget: el,
      target: el,
      repeat: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      isComposing: false,
      nativeEvent: { isComposing: false, keyCode: 0 },
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        propagationStopped = true;
      },
      ...extra,
    });
  }
  return { defaultPrevented, propagationStopped };
}

function assertWellFormedSvgXml(svg: string): void {
  const stripped = svg.trim();
  expect(stripped.startsWith("<svg")).toBe(true);
  expect(stripped.endsWith("</svg>")).toBe(true);
  // Check raw unescaped '<' inside attribute values or text nodes
  const tagRe = /<!--[\s\S]*?-->|<\/?([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>/g;
  const stack: string[] = [];
  let lastIndex = 0;
  let m: RegExpExecArray | null = tagRe.exec(stripped);
  while (m !== null) {
    const between = stripped.slice(lastIndex, m.index);
    expect(between).not.toContain("<");
    expect(between).not.toContain(">");
    // Unescaped bare ampersands disallowed
    expect(between).not.toMatch(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/);
    if (!m[1]) {
      lastIndex = tagRe.lastIndex;
      m = tagRe.exec(stripped);
      continue;
    }
    const isClosing = m[0].startsWith("</");
    const isSelf = m[3] === "/";
    if (isClosing) {
      expect(stack.pop()).toBe(m[1]);
    } else if (!isSelf) {
      stack.push(m[1]);
    }
    lastIndex = tagRe.lastIndex;
    m = tagRe.exec(stripped);
  }
  expect(lastIndex).toBe(stripped.length);
  expect(stack).toEqual([]);
}

let origDoc: unknown;
let origWin: unknown;
let origLsDesc: PropertyDescriptor | undefined;
let origHtmlEl: unknown;
let origHtmlIframeEl: unknown;
let origActEnv: unknown;
let origCreateObjUrl: unknown;
let origRevokeObjUrl: unknown;

const activeRoots: Array<{ root: Root; container: MiniElement }> = [];
let fakeWin: ReturnType<typeof makeFakeWindow>;
let doc: MiniDoc;
let mem: ReturnType<typeof makeMemoryStorage>;

beforeEach(() => {
  origDoc = (globalThis as Record<string, unknown>).document;
  origWin = (globalThis as Record<string, unknown>).window;
  origLsDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  origHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;
  origHtmlIframeEl = (globalThis as Record<string, unknown>).HTMLIFrameElement;
  origActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  origCreateObjUrl = URL.createObjectURL;
  origRevokeObjUrl = URL.revokeObjectURL;

  mem = makeMemoryStorage();
  doc = new MiniDoc();
  fakeWin = makeFakeWindow();
  doc.defaultView = fakeWin;

  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).HTMLElement = MiniElement;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = class HTMLIFrameElementStub {};
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(globalThis, "localStorage", { value: mem.storage, configurable: true });
  autoExpressionLipsyncActions.resetForTesting(true);
});

afterEach(() => {
  while (activeRoots.length > 0) {
    const item = activeRoots.pop();
    if (item) {
      act(() => {
        item.root.unmount();
      });
      item.container.remove();
    }
  }
  (globalThis as Record<string, unknown>).document = origDoc;
  (globalThis as Record<string, unknown>).window = origWin;
  (globalThis as Record<string, unknown>).HTMLElement = origHtmlEl;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = origHtmlIframeEl;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = origActEnv;
  URL.createObjectURL = origCreateObjUrl as typeof URL.createObjectURL;
  URL.revokeObjectURL = origRevokeObjUrl as typeof URL.revokeObjectURL;
  if (origLsDesc) {
    Object.defineProperty(globalThis, "localStorage", origLsDesc);
  }
  vi.restoreAllMocks();
});

function mountStrict(props: {
  projectId?: string | null;
  disabled?: boolean;
  defaultOpen?: boolean;
}) {
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  act(() => {
    root.render(
      createElement(StrictMode, null, createElement(AutoExpressionLipsyncStudioPanel, props)),
    );
  });
  activeRoots.push({ root, container });
  return container;
}

describe("Issue #1375 自動リップシンク音素・副次表情スタジオ シナリオ検証", () => {
  it("S1: 日本語6口形・英語Preston Blair 10口形の決定論的解析と範囲外/無効入力拒否", () => {
    const ja = parseLipsyncPhonemes("ja_vowel_6", "ｱｲｳ、きゃーっん！a! 明日");
    expect(ja.languageMode).toBe("ja_vowel_6");
    expect(ja.unmappedCharCount).toBe(2);
    expect(ja.tokens.some((t) => t.viseme === "A" && t.emphasis)).toBe(true);
    expect(ja.tokens.some((t) => t.source === "ー" && t.viseme === "A")).toBe(true);
    expect(ja.tokens.some((t) => t.viseme === "Rest")).toBe(true);
    expect(ja.phonemeCount).toBe(ja.tokens.filter((t) => t.viseme !== "Rest").length);

    const en = parseLipsyncPhonemes(
      "en_preston_blair_10",
      "HEY queen! See cool owl photo 123's make.",
    );
    expect(en.languageMode).toBe("en_preston_blair_10");
    const visemes = new Set(en.tokens.map((t) => t.viseme));
    expect(visemes.has("WQ")).toBe(true);
    expect(visemes.has("I")).toBe(true);
    expect(visemes.has("U")).toBe(true);
    expect(visemes.has("O")).toBe(true);
    expect(visemes.has("FV")).toBe(true);
    expect(visemes.has("BMP")).toBe(true);
    expect(visemes.has("L")).toBe(true);
    expect(en.tokens.some((t) => t.emphasis)).toBe(true);
    expect(parseLipsyncPhonemes("en_preston_blair_10", "make").tokens.map((t) => t.viseme)).toEqual(
      ["BMP", "A", "L"],
    );

    const base = createDefaultExpressionConfig();
    expect(validateExpressionLipsyncConfig({ ...base, scriptText: "   " }).ok).toBe(false);
    expect(validateExpressionLipsyncConfig({ ...base, scriptText: "！？、。" }).ok).toBe(false);
    expect(validateExpressionLipsyncConfig({ ...base, scriptText: "漢字東京" }).ok).toBe(false);
    expect(validateExpressionLipsyncConfig({ ...base, scriptText: "あ".repeat(501) }).ok).toBe(
      false,
    );
    expect(validateExpressionLipsyncConfig({ ...base, durationSec: 0.49 }).ok).toBe(false);
    expect(validateExpressionLipsyncConfig({ ...base, durationSec: 15.01 }).ok).toBe(false);
    expect(validateExpressionLipsyncConfig({ ...base, durationSec: Number.NaN }).ok).toBe(false);
    expect(validateExpressionLipsyncConfig({ ...base, minVisemeHoldFrames: 2.5 }).ok).toBe(false);
    expect(validateExpressionLipsyncConfig({ ...base, minVisemeHoldFrames: 7 }).ok).toBe(false);
    expect(validateExpressionLipsyncConfig({ ...base, blinkIntervalSec: 0.4 }).ok).toBe(false);
    expect(validateExpressionLipsyncConfig({ ...base, blinkDurationFrames: 1 }).ok).toBe(false);
    expect(validateExpressionLipsyncConfig({ ...base, browEmphasisGain: 1.1 }).ok).toBe(false);
    expect(validateExpressionLipsyncConfig({ ...base, headNodGain: -0.1 }).ok).toBe(false);
    expect(validateExpressionLipsyncConfig({ ...base, fps: 60 }).ok).toBe(false);
    expect(validateExpressionLipsyncConfig({ ...base, komaStep: 4 }).ok).toBe(false);
  });

  it("S2: 6見本の期待判定・minVisemeHoldFrames単調非増加・副次表情リグ", () => {
    for (const preset of EXPRESSION_PRESETS) {
      const ev = evaluateExpressionLipsync(preset.config);
      expect(ev.verdict, `preset ${preset.id}: ${ev.findings.join(" / ")}`).toBe(
        preset.expectedVerdict,
      );
      expect(ev.frames.length).toBe(ev.totalFrames);
    }

    const warnPreset = EXPRESSION_PRESETS.find((p) => p.id === "rapid_chatter_warn");
    if (!warnPreset) throw new Error("rapid_chatter_warn preset missing");
    let prevChatter = Number.POSITIVE_INFINITY;
    let prevChanges = Number.POSITIVE_INFINITY;
    let prevShort2 = Number.POSITIVE_INFINITY;
    for (let k = 1; k <= 6; k += 1) {
      const ev = evaluateExpressionLipsync({ ...warnPreset.config, minVisemeHoldFrames: k });
      expect(ev.chatterTransitionCount).toBeLessThanOrEqual(prevChatter);
      expect(ev.visemeChangeCount).toBeLessThanOrEqual(prevChanges);
      expect(ev.shortRun2FrameCount).toBeLessThanOrEqual(prevShort2);
      if (k >= 2) expect(ev.chatterTransitionCount).toBe(0);
      prevChatter = ev.chatterTransitionCount;
      prevChanges = ev.visemeChangeCount;
      prevShort2 = ev.shortRun2FrameCount;
    }

    const enBase: ExpressionLipsyncConfig = {
      ...createDefaultExpressionConfig(),
      languageMode: "en_preston_blair_10",
      scriptText: "ba da ma fa wa la pa ta qa!",
      durationSec: 1.5,
      fps: 24,
      komaStep: 1,
    };
    let enPrevCh = Number.POSITIVE_INFINITY;
    let enPrevCv = Number.POSITIVE_INFINITY;
    for (let k = 1; k <= 6; k += 1) {
      const ev = evaluateExpressionLipsync({ ...enBase, minVisemeHoldFrames: k });
      expect(ev.chatterTransitionCount).toBeLessThanOrEqual(enPrevCh);
      expect(ev.visemeChangeCount).toBeLessThanOrEqual(enPrevCv);
      enPrevCh = ev.chatterTransitionCount;
      enPrevCv = ev.visemeChangeCount;
    }

    const colCfg: ExpressionLipsyncConfig = {
      ...createDefaultExpressionConfig(),
      scriptText: "ああああ！あああ！あああ！あああ！",
      durationSec: 2.0,
      blinkIntervalSec: 0.6,
      blinkDurationFrames: 3,
      avoidBlinkOnEmphasis: false,
    };
    const evNoAvoid = evaluateExpressionLipsync(colCfg);
    const evAvoid = evaluateExpressionLipsync({ ...colCfg, avoidBlinkOnEmphasis: true });
    expect(evAvoid.emphasisBlinkCollisionCount).toBeLessThanOrEqual(
      evNoAvoid.emphasisBlinkCollisionCount,
    );

    const evZero = evaluateExpressionLipsync({ ...colCfg, browEmphasisGain: 0, headNodGain: 0 });
    expect(evZero.frames.every((f) => Object.is(f.browOffset, 0))).toBe(true);
    expect(evZero.frames.every((f) => Object.is(f.headPitchDeg, 0))).toBe(true);
    expect(evZero.frames.every((f) => Object.is(f.headRollDeg, 0))).toBe(true);

    const evHigh = evaluateExpressionLipsync({ ...colCfg, browEmphasisGain: 1, headNodGain: 1 });
    expect(evHigh.frames.some((f) => f.browOffset > 0)).toBe(true);
    expect(evHigh.frames.some((f) => f.headPitchDeg !== 0)).toBe(true);
    expect(evHigh.frames.every((f) => f.browOffset >= -1 && f.browOffset <= 1)).toBe(true);
    expect(evHigh.frames.every((f) => f.headPitchDeg >= -15 && f.headPitchDeg <= 15)).toBe(true);
    expect(evHigh.frames.every((f) => f.headRollDeg >= -12 && f.headRollDeg <= 12)).toBe(true);
  });

  it("S3: 4形式書き出し（JSON/CSV/Markdown/SVG）のサニタイズとXML整形式検査", () => {
    const trickyLabel = "file:///tmp/s.txt /Users/a/p C:\\s\\b.wav https://ex.com/v1.0 1/2 -12.3";
    const trickyScript = "あいう！\\\\srv\\share\\c ~/doc";
    const cfg: ExpressionLipsyncConfig = {
      ...createDefaultExpressionConfig(),
      label: trickyLabel,
      scriptText: trickyScript,
    };
    const ev = evaluateExpressionLipsync(cfg);

    const jsonText = exportExpressionPackJson(cfg, ev);
    expect(jsonText.charCodeAt(0)).not.toBe(0xfeff);
    expect(jsonText).toContain(EXPRESSION_LIPSYNC_SIMULATION_NOTICE);
    expect(importExpressionPackJson(jsonText).ok).toBe(true);

    const csv = exportExpressionCsv(cfg, ev);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.charCodeAt(1)).not.toBe(0xfeff);
    expect(csv).not.toContain("/Users/a/p");
    expect(csv).not.toContain("file:///tmp/s.txt");
    expect(csv).not.toContain("C:\\s\\b.wav");
    expect(csv).not.toContain("\\\\srv\\share");
    expect(csv).not.toContain("~/doc");
    expect(csv).toContain("https://ex.com/v1.0");
    expect(csv).toContain("1/2");

    expect(exportExpressionCsv({ ...cfg, label: "-12.3" }, ev)).toContain(",-12.3,");
    expect(exportExpressionCsv({ ...cfg, label: " -12.3" }, ev)).toContain(",' -12.3,");
    expect(exportExpressionCsv({ ...cfg, label: "\t-42" }, ev)).toContain("'\t-42");
    expect(exportExpressionCsv({ ...cfg, label: "\u2060=1+1" }, ev)).toContain("'\u2060=1+1");
    expect(exportExpressionCsv({ ...cfg, label: "-1+cmd" }, ev)).toContain("'-1+cmd");

    const scrubbed = scrubLocalPaths("https://example.com/x /home/bob/p file:///a.txt v1.0 1/2");
    expect(scrubbed).toContain("https://example.com/x");
    expect(scrubbed).not.toContain("/home/bob/p");
    expect(scrubbed).not.toContain("file:///a.txt");
    expect(scrubbed).toContain("v1.0 1/2");

    expect(sanitizeExpressionMarkdownText("javascript&colon;alert(1)").ok).toBe(false);
    expect(sanitizeExpressionMarkdownText("java&tab;script&colon;alert(1)").ok).toBe(false);
    expect(sanitizeExpressionMarkdownText("&#x6a;avascript:alert(1)").ok).toBe(false);
    expect(sanitizeExpressionMarkdownText("&amp;amp;amp;amp;amp;amp;amp;amp;amp;lt;").ok).toBe(
      false,
    );
    expect(
      exportExpressionMarkdown({ ...cfg, label: "data&colon;text/html,<script>" }, ev).ok,
    ).toBe(false);

    const mdSafe = exportExpressionMarkdown(
      { ...cfg, label: "通常<tag>&amp;テスト https://example.com" },
      ev,
    );
    expect(mdSafe.ok).toBe(true);
    if (mdSafe.ok) {
      expect(mdSafe.markdown).not.toContain("<tag>");
      expect(mdSafe.markdown).toContain("https://example\\.com");
    }

    const brokenEv = {
      ...ev,
      avgFramesPerPhoneme: Number.NaN,
      blinkCoveragePct: Number.POSITIVE_INFINITY,
    };
    const mdNan = exportExpressionMarkdown(createDefaultExpressionConfig(), brokenEv);
    expect(mdNan.ok).toBe(true);
    if (mdNan.ok) expect(mdNan.markdown).toContain("—");
    const jsonNan = JSON.parse(exportExpressionPackJson(createDefaultExpressionConfig(), brokenEv));
    expect(jsonNan.metrics.avgFramesPerPhoneme).toBeNull();
    expect(jsonNan.metrics.blinkCoveragePct).toBeNull();

    const xssCfg = {
      ...createDefaultExpressionConfig(),
      label: `テスト<script>alert(1)</script>onload="x"&'<>\x00`,
    };
    const svgDark = exportExpressionSvg(xssCfg, evaluateExpressionLipsync(xssCfg), "dark");
    const svgLight = exportExpressionSvg(xssCfg, evaluateExpressionLipsync(xssCfg), "light");
    for (const svg of [svgDark, svgLight]) {
      expect(svg).not.toMatch(
        /var\(--|url\(|<clipPath|<script|<foreignObject|<animate|<set|<image|<style|xlink:href/i,
      );
      // Verify zero actual on* event handler attributes on any XML tag
      const openTagRe = /<[A-Za-z_][\w:.-]*\s+([^>]*?)>/g;
      let tm: RegExpExecArray | null = openTagRe.exec(svg);
      while (tm !== null) {
        const attrNames = [...tm[1].matchAll(/([\w:.-]+)="[^"]*"/g)].map((m) => m[1].toLowerCase());
        expect(attrNames.some((n) => n.startsWith("on"))).toBe(false);
        tm = openTagRe.exec(svg);
      }
      expect(svg).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
      assertWellFormedSvgXml(svg);
    }
  });

  it("S4: 厳格JSONスキャナの境界・汚染キー・BOM・深さ・非再帰耐性", () => {
    const prefix = '{"a":"';
    const suffix = '"}';
    const padLen = EXPRESSION_MAX_PACK_BYTES - utf8ByteLength(prefix) - utf8ByteLength(suffix);
    const exact1Mb = `${prefix}${"x".repeat(padLen)}${suffix}`;
    expect(utf8ByteLength(exact1Mb)).toBe(EXPRESSION_MAX_PACK_BYTES);
    expect(scanStrictExpressionJson(exact1Mb).ok).toBe(true);
    expect(scanStrictExpressionJson(`${exact1Mb} `).ok).toBe(false);

    // Pre-BOM-strip UTF-8 1 MiB check: BOM (3B) + 1,048,573B = 1,048,576B (OK), +1B = 1,048,577B (NG)
    const bomPadOk =
      EXPRESSION_MAX_PACK_BYTES - 3 - utf8ByteLength(prefix) - utf8ByteLength(suffix);
    const bomExact = `\uFEFF${prefix}${"x".repeat(bomPadOk)}${suffix}`;
    expect(utf8ByteLength(bomExact)).toBe(EXPRESSION_MAX_PACK_BYTES);
    expect(scanStrictExpressionJson(bomExact).ok).toBe(true);
    const bomOver = `\uFEFF${prefix}${"x".repeat(bomPadOk + 1)}${suffix}`;
    expect(utf8ByteLength(bomOver)).toBe(EXPRESSION_MAX_PACK_BYTES + 1);
    expect(scanStrictExpressionJson(bomOver).ok).toBe(false);

    expect(scanStrictExpressionJson('\uFEFF{"a":1}').ok).toBe(true);
    expect(scanStrictExpressionJson("\uFEFF").ok).toBe(false);
    expect(scanStrictExpressionJson('\uFEFF\uFEFF{"a":1}').ok).toBe(false);
    expect(scanStrictExpressionJson('{"a":"\uFEFF"}').ok).toBe(false);
    expect(scanStrictExpressionJson('{"a":"\\uFEFF"}').ok).toBe(false);

    const makeNested = (d: number, leaf: string) => `${"[".repeat(d)}${leaf}${"]".repeat(d)}`;
    expect(scanStrictExpressionJson(makeNested(16, "1")).ok).toBe(true);
    expect(scanStrictExpressionJson(makeNested(17, "1")).ok).toBe(false);
    expect(scanStrictExpressionJson("[".repeat(5000)).ok).toBe(false);

    const exactNodes = `[${new Array(EXPRESSION_MAX_PACK_NODES - 1).fill("0").join(",")}]`;
    expect(scanStrictExpressionJson(exactNodes).ok).toBe(true);
    const overNodes = `[${new Array(EXPRESSION_MAX_PACK_NODES).fill("0").join(",")}]`;
    expect(scanStrictExpressionJson(overNodes).ok).toBe(false);

    for (const esc of ["b", "f", "n", "r", "t"]) {
      expect(scanStrictExpressionJson(`{"a\\${esc}b":1}`).ok).toBe(false);
    }
    expect(scanStrictExpressionJson('{"a":"\\b"}').ok).toBe(false);
    expect(scanStrictExpressionJson('{"a":"\\f"}').ok).toBe(false);
    expect(scanStrictExpressionJson('{"a":"x\\ny\\rz\\tw"}').ok).toBe(true);
    expect(scanStrictExpressionJson('{"a":"x\ny"}').ok).toBe(false);

    expect(scanStrictExpressionJson('{"a":"\\uD800"}').ok).toBe(false);
    expect(scanStrictExpressionJson('{"a":"\\uDC00"}').ok).toBe(false);
    expect(scanStrictExpressionJson('{"a":"\\uD83D\\uDE00"}').ok).toBe(true);

    expect(scanStrictExpressionJson('{"a":1,"\\u0061":2}').ok).toBe(false);
    for (const k of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "hasOwnProperty",
      "valueOf",
    ]) {
      expect(scanStrictExpressionJson(`{"${k}":1}`).ok).toBe(false);
      const escKey = `\\u00${k.charCodeAt(0).toString(16)}${k.slice(1)}`;
      expect(scanStrictExpressionJson(`{"${escKey}":1}`).ok).toBe(false);
    }
    expect(scanStrictExpressionJson('{"\\u005f_quarantined":true}').ok).toBe(false);
    expect(scanStrictExpressionJson('{"a":1} trailing').ok).toBe(false);
    expect(scanStrictExpressionJson('{"a":1e309}').ok).toBe(false);
    expect(scanStrictExpressionJson('{"a":-1e309}').ok).toBe(false);
    expect(scanStrictExpressionJson('{"a":01}').ok).toBe(false);
    expect(scanStrictExpressionJson('{"a":+1}').ok).toBe(false);

    expect(
      importExpressionPackJson(
        JSON.stringify({
          format: EXPRESSION_LIPSYNC_PACK_FORMAT,
          version: EXPRESSION_LIPSYNC_PACK_VERSION,
          simulationNotice: EXPRESSION_LIPSYNC_SIMULATION_NOTICE,
          config: createDefaultExpressionConfig(),
          extra: 1,
        }),
      ).ok,
    ).toBe(false);
  });

  it("S5: 作品別永続化・50段Undo/Redo・隔離非破壊復元・完全両キー3点ロールバック", () => {
    const keyA = normalizeExpressionProjectKey("proj:A/1!*()__proto__");
    const keyB = normalizeExpressionProjectKey("proj:B/2");
    expect(keyA).not.toBe(keyB);
    expect(keyA).not.toContain(":");
    expect(keyA).not.toContain("/");
    expect(keyA).not.toContain("!");

    for (let i = 1; i <= 51; i += 1) {
      expect(
        autoExpressionLipsyncActions.commitConfig("projA", {
          ...createDefaultExpressionConfig(),
          label: `step-${i}`,
        }).ok,
      ).toBe(true);
    }
    expect(getExpressionProjectSnapshot("projA").undoCount).toBe(AUTO_EXPRESSION_MAX_HISTORY);
    expect(
      autoExpressionLipsyncActions.commitConfig(
        "projA",
        getExpressionProjectSnapshot("projA").config,
      ).ok,
    ).toBe(true);
    expect(getExpressionProjectSnapshot("projA").undoCount).toBe(AUTO_EXPRESSION_MAX_HISTORY);

    expect(autoExpressionLipsyncActions.undo("projA").ok).toBe(true);
    expect(getExpressionProjectSnapshot("projA").redoCount).toBe(1);
    expect(
      autoExpressionLipsyncActions.commitConfig("projA", {
        ...createDefaultExpressionConfig(),
        label: "branch-edit",
      }).ok,
    ).toBe(true);
    expect(getExpressionProjectSnapshot("projA").redoCount).toBe(0);

    const keysA = resolveExpressionStorageKeys("projA");
    mem.map.set(keysA.normalKey, "{corrupted");
    autoExpressionLipsyncActions.resetForTesting(false);
    expect(getExpressionProjectSnapshot("projA").storageCorrupted).toBe(true);
    expect(getExpressionProjectSnapshot("projB").storageCorrupted).toBe(false);
    expect(autoExpressionLipsyncActions.applyPreset("projB", "vtuber_en_fast").ok).toBe(true);

    const keysQ = resolveExpressionStorageKeys("projQ");
    mem.map.set(
      keysQ.quarantineKey,
      JSON.stringify({
        version: AUTO_EXPRESSION_STORAGE_VERSION,
        projectKey: keysQ.projectKey,
        reason: "破損隔離テスト",
        rawText: "bad",
      }),
    );
    mem.resetCounters();
    expect(getExpressionProjectSnapshot("projQ").quarantined).toBe(true);
    expect(mem.setCalls).toBe(0);
    expect(mem.removeCalls).toBe(0);
    expect(autoExpressionLipsyncActions.applyPreset("projQ", "vtuber_en_fast").ok).toBe(false);

    // Silent readback mismatch during clearTopLevelCorruption rolls back BOTH keys and lastError
    const keysC = resolveExpressionStorageKeys("projC");
    mem.map.set(keysC.normalKey, "{bad");
    autoExpressionLipsyncActions.resetForTesting(false);
    const prevErr = getExpressionProjectSnapshot("projC").lastError;
    mem.setSilentIgnoreRemove(true);
    expect(autoExpressionLipsyncActions.clearTopLevelCorruption("projC").ok).toBe(false);
    expect(getExpressionProjectSnapshot("projC").storageCorrupted).toBe(true);
    expect(getExpressionProjectSnapshot("projC").lastError).toBe(prevErr);
    expect(mem.map.get(keysC.normalKey)).toBe("{bad");
    mem.setSilentIgnoreRemove(false);

    // Also verify silent readback mismatch on setItem (commitConfig) rolls back state & lastError
    const keysM = resolveExpressionStorageKeys("projM");
    autoExpressionLipsyncActions.resetForTesting(false);
    const prevErrM = getExpressionProjectSnapshot("projM").lastError;
    mem.setCorruptReadback(() => "tampered");
    expect(autoExpressionLipsyncActions.applyPreset("projM", "vtuber_en_fast").ok).toBe(false);
    expect(mem.map.has(keysM.normalKey)).toBe(false);
    expect(getExpressionProjectSnapshot("projM").lastError).toBe(prevErrM);
    mem.setCorruptReadback(null);

    // Clear quarantine persists across reload
    expect(autoExpressionLipsyncActions.clearScopeQuarantine("projQ").ok).toBe(true);
    expect(mem.map.has(keysQ.quarantineKey)).toBe(false);
    autoExpressionLipsyncActions.resetForTesting(false);
    expect(getExpressionProjectSnapshot("projQ").quarantined).toBe(false);

    // Dual-key simultaneous corruption must NOT deadlock recovery
    const keysDual = resolveExpressionStorageKeys("projDual");
    mem.map.set(keysDual.normalKey, "{corrupt-normal");
    mem.map.set(keysDual.quarantineKey, "{corrupt-quarantine");
    autoExpressionLipsyncActions.resetForTesting(false);
    const dualSnap = getExpressionProjectSnapshot("projDual");
    expect(dualSnap.storageCorrupted).toBe(true);
    expect(dualSnap.quarantined).toBe(true);
    expect(autoExpressionLipsyncActions.clearTopLevelCorruption("projDual").ok).toBe(true);
    expect(getExpressionProjectSnapshot("projDual").storageCorrupted).toBe(false);
    expect(getExpressionProjectSnapshot("projDual").quarantined).toBe(true);
    expect(autoExpressionLipsyncActions.clearScopeQuarantine("projDual").ok).toBe(true);
    expect(getExpressionProjectSnapshot("projDual").quarantined).toBe(false);
    expect(mem.map.has(keysDual.quarantineKey)).toBe(false);

    // Unknown envelope key / missing required key / version mismatch -> storageCorrupted
    for (const [tag, badPayload] of [
      [
        "unknownKey",
        {
          version: AUTO_EXPRESSION_STORAGE_VERSION,
          projectKey: resolveExpressionStorageKeys("projEnv-unknownKey").projectKey,
          updatedAt: "2026-12-24T00:00:00.000Z",
          config: createDefaultExpressionConfig(),
          extraField: true,
        },
      ],
      [
        "missingKey",
        {
          version: AUTO_EXPRESSION_STORAGE_VERSION,
          projectKey: resolveExpressionStorageKeys("projEnv-missingKey").projectKey,
          config: createDefaultExpressionConfig(),
        },
      ],
      [
        "badVersion",
        {
          version: 99,
          projectKey: resolveExpressionStorageKeys("projEnv-badVersion").projectKey,
          updatedAt: "2026-12-24T00:00:00.000Z",
          config: createDefaultExpressionConfig(),
        },
      ],
    ] as const) {
      const pid = `projEnv-${tag}`;
      const ks = resolveExpressionStorageKeys(pid);
      mem.map.set(ks.normalKey, JSON.stringify(badPayload));
      autoExpressionLipsyncActions.resetForTesting(false);
      expect(getExpressionProjectSnapshot(pid).storageCorrupted).toBe(true);
    }

    // Corrupt quarantineKey non-destructive restore (zero setItem/removeItem)
    const keysBadQ = resolveExpressionStorageKeys("projBadQ");
    mem.map.set(keysBadQ.quarantineKey, "{broken-q");
    autoExpressionLipsyncActions.resetForTesting(false);
    mem.resetCounters();
    expect(getExpressionProjectSnapshot("projBadQ").quarantined).toBe(true);
    expect(mem.setCalls).toBe(0);
    expect(mem.removeCalls).toBe(0);

    // Combined 4 MiB / 100,000 node check enforced before write (real scan test)
    expect(EXPRESSION_MAX_STORAGE_BYTES).toBe(4_194_304);
    expect(EXPRESSION_MAX_STORAGE_NODES).toBe(100_000);
    const exact100k = `[${new Array(EXPRESSION_MAX_STORAGE_NODES - 1).fill("0").join(",")}]`;
    const over100k = `[${new Array(EXPRESSION_MAX_STORAGE_NODES).fill("0").join(",")}]`;
    expect(
      scanStrictExpressionJson(exact100k, {
        maxBytes: EXPRESSION_MAX_STORAGE_BYTES,
        maxNodes: EXPRESSION_MAX_STORAGE_NODES,
        maxDepth: 16,
      }).ok,
    ).toBe(true);
    expect(
      scanStrictExpressionJson(over100k, {
        maxBytes: EXPRESSION_MAX_STORAGE_BYTES,
        maxNodes: EXPRESSION_MAX_STORAGE_NODES,
        maxDepth: 16,
      }).ok,
    ).toBe(false);

    // Secondary exception thrown inside rollback setItem/removeItem must NOT leak
    const keysRb = resolveExpressionStorageKeys("projRb");
    autoExpressionLipsyncActions.resetForTesting(false);
    expect(autoExpressionLipsyncActions.applyPreset("projRb", "anime_ja_dialogue").ok).toBe(true);
    const origNormal = mem.map.get(keysRb.normalKey);
    mem.setThrowOnSet(() => true);
    const rbRes = autoExpressionLipsyncActions.applyPreset("projRb", "vtuber_en_fast");
    expect(rbRes.ok).toBe(false);
    expect(getExpressionProjectSnapshot("projRb").config.presetId).toBe("anime_ja_dialogue");
    expect(mem.map.get(keysRb.normalKey)).toBe(origNormal);
    mem.setThrowOnSet(null);

    const keysBig = resolveExpressionStorageKeys("projBig");
    mem.map.set(
      keysBig.normalKey,
      JSON.stringify({
        version: AUTO_EXPRESSION_STORAGE_VERSION,
        projectKey: keysBig.projectKey,
        updatedAt: "2026-12-24T00:00:00.000Z",
        config: createDefaultExpressionConfig(),
      }),
    );
    expect(
      autoExpressionLipsyncActions.quarantineProjectData(
        "projBig",
        "oversize",
        "あ".repeat(1_500_000),
      ).ok,
    ).toBe(false);
    expect(mem.map.has(keysBig.quarantineKey)).toBe(false);

    // prevRead failure rejects early
    mem.setThrowOnGet(() => true);
    autoExpressionLipsyncActions.resetForTesting(false);
    expect(getExpressionProjectSnapshot("projReadFail").hydrated).toBe(false);
    expect(autoExpressionLipsyncActions.applyPreset("projReadFail", "anime_ja_dialogue").ok).toBe(
      false,
    );
    mem.setThrowOnGet(null);

    // Absent key removeItem rollback on write failure
    const keysAbs = resolveExpressionStorageKeys("projAbs");
    autoExpressionLipsyncActions.resetForTesting(false);
    mem.setThrowOnSet((k) => k === keysAbs.normalKey);
    expect(autoExpressionLipsyncActions.applyPreset("projAbs", "vtuber_en_fast").ok).toBe(false);
    expect(mem.map.has(keysAbs.normalKey)).toBe(false);
    expect(mem.map.has(keysAbs.quarantineKey)).toBe(false);
    expect(getExpressionProjectSnapshot("projAbs").undoCount).toBe(0);
    mem.setThrowOnSet(null);

    expect(AUTO_EXPRESSION_NORMAL_KEY_PREFIX).not.toBe(AUTO_EXPRESSION_QUARANTINE_KEY_PREFIX);
  });

  it("S6: StrictMode下折りたたみ書込0回・隔離可視維持・2連打防止・LIFO Escape・blob 3点検証・スタイル監査", () => {
    const container = mountStrict({ projectId: "ui-test" });
    expect(mem.setCalls).toBe(0);
    expect(mem.removeCalls).toBe(0);
    expect(container.findAll((el) => el.getAttribute("role") === "alert")).toHaveLength(0);
    expect(container.findByTestId("auto-expression-lipsync-body")).toBeNull();

    const requireEl = (id: string): MiniElement => {
      const found = container.findByTestId(id);
      if (!found) throw new Error(`missing testid: ${id}`);
      return found;
    };

    const toggle = requireEl("auto-expression-lipsync-toggle");
    act(() => {
      clickEl(toggle);
    });
    expect(container.findByTestId("auto-expression-lipsync-body")).not.toBeNull();
    expect(container.findByTestId("auto-expression-xsheet-svg")).not.toBeNull();
    expect(container.findByTestId("auto-expression-aperture-svg")).not.toBeNull();

    // Invalid script -> aria-invalid + aria-describedby + single role="alert"
    const scriptInput = requireEl("auto-expression-script-input");
    act(() => {
      const props = scriptInput.getReactProps();
      (props?.onBlur as ((ev: unknown) => void) | undefined)?.({
        currentTarget: { ...scriptInput, value: "！？" },
      });
    });
    expect(scriptInput.getAttribute("aria-invalid")).toBe("true");
    expect(scriptInput.getAttribute("aria-describedby")).toBeTruthy();
    expect(container.findAll((el) => el.getAttribute("role") === "alert")).toHaveLength(1);

    // Invalid blob URL -> revokeObjectURL NOT called, alert preserved
    const revokeSpy = vi.fn();
    URL.createObjectURL = (() => "javascript:alert(1)") as typeof URL.createObjectURL;
    URL.revokeObjectURL = revokeSpy as typeof URL.revokeObjectURL;
    act(() => {
      clickEl(requireEl("auto-expression-export-json"));
    });
    expect(revokeSpy).not.toHaveBeenCalled();
    expect(container.findAll((el) => el.getAttribute("role") === "alert")).toHaveLength(1);
    expect(container.findAll((el) => el.getAttribute("role") === "status")).toHaveLength(0);

    // Confirm modal LIFO Escape stacking with parent handler + same-batch double click guard
    const parentEscSpy = vi.fn();
    const unregisterParent = registerModalEscapeHandler(parentEscSpy);
    try {
      act(() => {
        clickEl(requireEl("auto-expression-reset-btn"));
      });
      expect(container.findByTestId("auto-expression-confirm-modal")).not.toBeNull();
      act(() => {
        invokeTopModalEscapeHandler();
      });
      expect(container.findByTestId("auto-expression-confirm-modal")).toBeNull();
      expect(parentEscSpy).not.toHaveBeenCalled();
      act(() => {
        invokeTopModalEscapeHandler();
      });
      expect(parentEscSpy).toHaveBeenCalledTimes(1);

      // Same-batch double click executes once
      act(() => {
        autoExpressionLipsyncActions.applyPreset("ui-test", "vtuber_en_fast");
      });
      act(() => {
        clickEl(requireEl("auto-expression-reset-btn"));
      });
      const okBtn = requireEl("auto-expression-confirm-ok");
      const resetSpy = vi.spyOn(autoExpressionLipsyncActions, "resetProject");
      act(() => {
        clickEl(okBtn);
        clickEl(okBtn);
      });
      expect(resetSpy).toHaveBeenCalledTimes(1);
    } finally {
      unregisterParent();
    }

    // IME / repeat / modifier pass-through (preventDefault NOT called)
    const expBtn = requireEl("auto-expression-export-json");
    expect(triggerKeyDown(expBtn, "Enter", { repeat: true }).defaultPrevented).toBe(false);
    expect(
      triggerKeyDown(expBtn, "Enter", {
        isComposing: true,
        nativeEvent: { isComposing: true, keyCode: 229 },
      }).defaultPrevented,
    ).toBe(false);
    expect(triggerKeyDown(expBtn, "Enter", { ctrlKey: true }).defaultPrevented).toBe(false);

    // Locked / disabled button dual guard + release on keyup / blur / pointerdown
    // First clear undo stack so redo/undo boundary is deterministic, then test locked undo button
    const undoBtn = requireEl("auto-expression-undo-btn");
    const undoSpy = vi.spyOn(autoExpressionLipsyncActions, "undo");
    const initialUndoCount = getExpressionProjectSnapshot("ui-test").undoCount;
    for (let i = 0; i < initialUndoCount; i += 1) {
      act(() => {
        autoExpressionLipsyncActions.undo("ui-test");
      });
    }
    undoSpy.mockClear();
    const lockedUndoBtn = requireEl("auto-expression-undo-btn");
    expect(lockedUndoBtn.disabled).toBe(true);
    const lockedKey = triggerKeyDown(lockedUndoBtn, "Enter");
    expect(lockedKey.propagationStopped).toBe(true);
    expect(lockedKey.defaultPrevented).toBe(false);
    act(() => {
      clickEl(lockedUndoBtn);
    });
    expect(undoSpy).not.toHaveBeenCalled();
    act(() => {
      fakeWin.dispatch("keyup", { key: "Enter" });
      fakeWin.dispatch("blur");
      fakeWin.dispatch("pointerdown");
    });
    void undoBtn;

    // FileReader lifecycle: 0B / >1MiB pre-check, self-abort WeakSet, generation guard, project change & import confirm round-trip
    const origFileReader = (globalThis as Record<string, unknown>).FileReader;
    const readerInstances: FakeFileReader[] = [];
    class FakeFileReader {
      result: string | ArrayBuffer | null = null;
      onabort: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onload: (() => void) | null = null;
      aborted = false;
      constructor() {
        readerInstances.push(this);
      }
      readAsText(_file: Blob, _enc?: string) {}
      abort() {
        this.aborted = true;
        this.onabort?.();
      }
    }
    (globalThis as Record<string, unknown>).FileReader = FakeFileReader;
    try {
      const fileInput = requireEl("auto-expression-file-input");
      const fireFileChange = (file: { size: number; name?: string }) => {
        const props = fileInput.getReactProps();
        const onChange = props?.onChange as ((ev: unknown) => void) | undefined;
        fileInput.files = [file as unknown as File];
        onChange?.({ currentTarget: fileInput, target: fileInput });
      };

      // 0B file rejected before FileReader created
      act(() => {
        fireFileChange({ size: 0 });
      });
      expect(readerInstances).toHaveLength(0);
      expect(container.findAll((el) => el.getAttribute("role") === "alert")).toHaveLength(1);

      // >1MiB file rejected before FileReader created
      act(() => {
        fireFileChange({ size: EXPRESSION_MAX_PACK_BYTES + 1 });
      });
      expect(readerInstances).toHaveLength(0);

      // Starting second read self-aborts first (no false alert from self-abort) & ignores stale onload
      act(() => {
        fireFileChange({ size: 128 });
      });
      const r1 = readerInstances[0];
      act(() => {
        fireFileChange({ size: 256 });
      });
      const r2 = readerInstances[1];
      expect(r1.aborted).toBe(true);
      const validCfg = { ...createDefaultExpressionConfig(), label: "インポート検証" };
      const validPack = exportExpressionPackJson(validCfg, evaluateExpressionLipsync(validCfg));
      r1.result = validPack;
      act(() => {
        r1.onload?.();
      });
      expect(container.findByTestId("auto-expression-confirm-modal")).toBeNull();

      // Valid read opens confirm modal; cancel keeps config unchanged; re-read & OK applies
      r2.result = validPack;
      act(() => {
        r2.onload?.();
      });
      expect(container.findByTestId("auto-expression-confirm-modal")).not.toBeNull();
      act(() => {
        clickEl(requireEl("auto-expression-confirm-cancel"));
      });
      expect(getExpressionProjectSnapshot("ui-test").config.label).not.toBe("インポート検証");

      act(() => {
        fireFileChange({ size: 256 });
      });
      const r3 = readerInstances[2];
      r3.result = validPack;
      act(() => {
        r3.onload?.();
      });
      act(() => {
        clickEl(requireEl("auto-expression-confirm-ok"));
      });
      expect(getExpressionProjectSnapshot("ui-test").config.label).toBe("インポート検証");

      // Protection transition mid-read aborts reader & blocks onload re-check
      act(() => {
        fireFileChange({ size: 256 });
      });
      const r4 = readerInstances[3];
      act(() => {
        autoExpressionLipsyncActions.quarantineProjectData("ui-test", "保護遷移", "raw");
      });
      expect(r4.aborted).toBe(true);
      r4.result = validPack;
      act(() => {
        r4.onload?.();
      });
      expect(container.findByTestId("auto-expression-confirm-modal")).toBeNull();
    } finally {
      (globalThis as Record<string, unknown>).FileReader = origFileReader;
    }

    // Quarantine banner AND clear confirm modal stay visible when collapsed & disabled={true}; confirm-ok disabled
    const qKeys = resolveExpressionStorageKeys("ui-q");
    mem.map.set(
      qKeys.quarantineKey,
      JSON.stringify({
        version: AUTO_EXPRESSION_STORAGE_VERSION,
        projectKey: qKeys.projectKey,
        reason: "隔離テスト",
        rawText: "corrupt",
      }),
    );
    act(() => {
      autoExpressionLipsyncActions.resetForTesting(false);
    });
    const qContainer = mountStrict({ projectId: "ui-q", disabled: false });
    const qBanner = qContainer.findByTestId("auto-expression-protection-banner");
    const qClearBtn = qContainer.findByTestId("auto-expression-clear-protection-btn");
    expect(qBanner).not.toBeNull();
    expect(qClearBtn).not.toBeNull();
    act(() => {
      if (qClearBtn) clickEl(qClearBtn);
    });
    expect(qContainer.findByTestId("auto-expression-confirm-modal")).not.toBeNull();
    const qRoot = activeRoots[activeRoots.length - 1];
    act(() => {
      qRoot.root.render(
        createElement(
          StrictMode,
          null,
          createElement(AutoExpressionLipsyncStudioPanel, { projectId: "ui-q", disabled: true }),
        ),
      );
    });
    expect(qContainer.findByTestId("auto-expression-confirm-modal")).not.toBeNull();
    expect(qContainer.findByTestId("auto-expression-confirm-ok")?.disabled).toBe(true);
    expect(qContainer.findByTestId("auto-expression-clear-protection-btn")?.disabled).toBe(true);

    // Static style & event audit on NEW panel only
    const src = fs.readFileSync(
      path.join(ROOT, "src/features/storyboard/AutoExpressionLipsyncStudioPanel.tsx"),
      "utf8",
    );
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(codeOnly).not.toMatch(/window\.addEventListener\(\s*["']keydown["']/);
    expect(codeOnly).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(codeOnly).not.toMatch(/rgba?\(/i);
    expect(codeOnly).not.toMatch(/text-\[[0-9](?:\.\d+)?px\]/);
    expect(codeOnly).not.toMatch(/brightness-|opacity-55|opacity-75|text-\[var\(--text-muted\)\]/);
    expect(codeOnly).not.toMatch(/disabled:opacity-[0-9]{1,2}\b/);
  });

  it("S7: 既存テスト対象のLipsyncEvalPanelが新規スタジオを非破壊末尾配置している", () => {
    const lipsyncSrc = fs.readFileSync(
      path.join(ROOT, "src/features/storyboard/LipsyncEvalPanel.tsx"),
      "utf8",
    );
    expect(lipsyncSrc).toContain("<AutoExpressionLipsyncStudioPanel");
    expect(cloneExpressionConfig(createDefaultExpressionConfig()).fps).toBe(24);
  });
});
