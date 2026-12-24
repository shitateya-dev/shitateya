/**
 * Scenario tests for Issue #1268:
 * Motion Graphics Templates (MOGRT / Essential Graphics / Fusion Titles)
 * and Responsive Design - Time intro/outro protection studio.
 *
 * ZERO environment skips — mounts real React 19 `createRoot` + `<StrictMode>`
 * inside a zero-dependency `MiniDoc` / `MiniElement` DOM harness.
 */

import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { MotionGraphicsTemplatePanel } from "../features/presets/MotionGraphicsTemplatePanel";
import {
  buildStandaloneSvgFrame,
  CSV_UTF8_BOM,
  computeSafeAreaLayout,
  createTemplateFromCategory,
  escapeCsvCell,
  escapeMarkdownCell,
  evaluateEasing,
  evaluateKineticTokens,
  evaluateResponsiveTime,
  evaluateStatCounter,
  exportCssKeyframes,
  exportMotionGraphicsCsv,
  exportMotionGraphicsMarkdown,
  formatFiniteMarkdownNumber,
  inspectStrictJsonObject,
  MAX_MOGRT_JSON_DEPTH,
  MAX_MOGRT_PACK_BYTES,
  MAX_MOGRT_PACK_NODES,
  MAX_MOGRT_STORAGE_BYTES,
  MAX_MOGRT_STORAGE_NODES,
  MAX_MOGRT_TEMPLATES,
  MOGRT_ASPECT_OPTIONS,
  MOGRT_CATEGORIES,
  MOGRT_EASING_OPTIONS,
  MOGRT_PACK_SCHEMA,
  MOGRT_PACK_VERSION,
  MOGRT_STORAGE_KEY,
  MOGRT_STORAGE_SCHEMA,
  MOGRT_STORAGE_VERSION,
  type MotionGraphicsTemplate,
  parseMotionGraphicsPackJson,
  redactLocalPaths,
  serializeMotionGraphicsPackJson,
} from "../features/presets/motionGraphicsTemplateEngine";
import {
  getKnownGoodRawForProject,
  getMogrtSnapshot,
  mogrtStoreActions,
  resetMogrtStoreForTesting,
} from "../features/presets/motionGraphicsTemplateStore";
import { PresetsStudioPanel } from "../features/presets/PresetsStudioPanel";

/* -------------------------------------------------------------------------- */
/* Minimal zero-dependency DOM harness for React 19 createRoot + StrictMode   */
/* -------------------------------------------------------------------------- */

type ListenerFn = (ev: Record<string, unknown>) => void;

class MiniNode {
  nodeType: number;
  nodeName: string;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDoc | null;
  protected listeners = new Map<string, Array<{ fn: ListenerFn; capture: boolean }>>();

  constructor(nodeType: number, nodeName: string, doc: MiniDoc | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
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
  get parentElement(): MiniElement | null {
    return this.parentNode instanceof MiniElement ? this.parentNode : null;
  }
  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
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
    if (idx >= 0) this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  contains(target: MiniNode | null): boolean {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(type: string, fn: ListenerFn, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: ListenerFn, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const next = list.filter((e) => !(e.fn === fn && e.capture === capture));
    if (next.length === 0) this.listeners.delete(type);
    else this.listeners.set(type, next);
  }
  listenerCount(type: string): number {
    return this.listeners.get(type)?.length ?? 0;
  }
  dispatchEvent(ev: Record<string, unknown>): boolean {
    const type = String(ev.type ?? "");
    const event: Record<string, unknown> = {
      bubbles: true,
      cancelable: true,
      defaultPrevented: false,
      target: this,
      currentTarget: this,
      stopPropagation() {
        event.__stopped = true;
      },
      stopImmediatePropagation() {
        event.__stopped = true;
        event.__stoppedImmediate = true;
      },
      preventDefault() {
        event.defaultPrevented = true;
      },
      ...ev,
    };
    const path: MiniNode[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    for (let i = path.length - 1; i >= 0; i -= 1) {
      event.currentTarget = path[i];
      for (const l of [...(path[i].listeners.get(type) ?? [])]) {
        if (!l.capture) continue;
        l.fn.call(path[i], event);
        if (event.__stoppedImmediate) return !event.defaultPrevented;
      }
      if (event.__stopped) return !event.defaultPrevented;
    }
    for (let i = 0; i < path.length; i += 1) {
      event.currentTarget = path[i];
      for (const l of [...(path[i].listeners.get(type) ?? [])]) {
        if (l.capture) continue;
        l.fn.call(path[i], event);
        if (event.__stoppedImmediate) return !event.defaultPrevented;
      }
      if (event.__stopped || !event.bubbles) return !event.defaultPrevented;
    }
    return !event.defaultPrevented;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(new MiniText(v, this.ownerDocument));
    }
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(data: string, doc: MiniDoc) {
    super(3, "#text", doc);
    this.data = data;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = v;
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(v: string) {
    this.data = v;
  }
}

class MiniComment extends MiniNode {
  data: string;
  constructor(data: string, doc: MiniDoc) {
    super(8, "#comment", doc);
    this.data = data;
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
  files: Array<{ size: number; name: string; content?: string }> | null = null;
  type = "";
  download = "";
  href = "";
  multiple = false;
  selected = false;
  selectedIndex = -1;
  clicked = 0;
  onClickHook: (() => void) | null = null;

  get options(): MiniElement[] {
    return this.findAll((el) => el.tagName === "OPTION");
  }

  constructor(tagName: string, doc: MiniDoc, namespaceURI = "http://www.w3.org/1999/xhtml") {
    super(1, tagName.toUpperCase(), doc);
    this.tagName = tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
  }
  get id(): string {
    return this.attributes.get("id") ?? "";
  }
  set id(v: string) {
    this.attributes.set("id", String(v));
  }
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(v: string) {
    this.attributes.set("class", String(v));
  }
  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === "value") this.value = str;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
    if (name === "type") this.type = str;
    if (name === "download") this.download = str;
    if (name === "href") this.href = str;
  }
  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
  click(): void {
    this.clicked += 1;
    if (this.onClickHook) this.onClickHook();
    this.dispatchEvent({ type: "click", bubbles: true, cancelable: true });
  }
  findAll(predicate: (el: MiniElement) => boolean, out: MiniElement[] = []): MiniElement[] {
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        if (predicate(child)) out.push(child);
        child.findAll(predicate, out);
      }
    }
    return out;
  }
  queryByTestId(testId: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === testId)[0] ?? null;
  }
  mustByTestId(testId: string): MiniElement {
    const found = this.queryByTestId(testId);
    if (!found) throw new Error(`Missing element with data-testid="${testId}"`);
    return found;
  }
  queryAllByRole(role: string): MiniElement[] {
    return this.findAll((el) => el.getAttribute("role") === role);
  }
}

class MiniDoc extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  activeElement: MiniElement | null = null;
  hidden = false;
  defaultView: MiniWindow | null = null;
  lastCreatedAnchor: MiniElement | null = null;
  anchorClickHook: (() => void) | null = null;

  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
  }
  createElement(tag: string): MiniElement {
    const el = new MiniElement(tag, this);
    if (tag.toLowerCase() === "a") {
      this.lastCreatedAnchor = el;
      if (this.anchorClickHook) el.onClickHook = this.anchorClickHook;
    }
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
  createEvent(): Record<string, unknown> {
    return { initEvent() {} };
  }
  querySelectorAll(sel: string): MiniElement[] {
    const match = /^\[data-testid="([^"]+)"\]$/.exec(sel);
    if (match) return this.body.findAll((el) => el.getAttribute("data-testid") === match[1]);
    return [];
  }
  querySelector(sel: string): MiniElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

class MiniWindow extends MiniNode {
  document: MiniDoc;
  HTMLIFrameElement = class {};
  HTMLElement = MiniElement;
  Element = MiniElement;
  Node = MiniNode;
  Text = MiniText;
  constructor(doc: MiniDoc) {
    super(0, "#window", doc);
    this.document = doc;
    doc.defaultView = this;
  }
  override dispatchEvent(ev: Record<string, unknown>): boolean {
    const type = String(ev.type ?? "");
    const event: Record<string, unknown> = {
      bubbles: true,
      cancelable: true,
      defaultPrevented: false,
      target: this,
      currentTarget: this,
      stopPropagation() {
        event.__stopped = true;
      },
      stopImmediatePropagation() {
        event.__stopped = true;
        event.__stoppedImmediate = true;
      },
      preventDefault() {
        event.defaultPrevented = true;
      },
      ...ev,
    };
    for (const l of [...(this.listeners.get(type) ?? [])]) {
      if (!l.capture) continue;
      l.fn.call(this, event);
      if (event.__stoppedImmediate) return !event.defaultPrevented;
    }
    if (event.__stopped) return !event.defaultPrevented;
    for (const l of [...(this.listeners.get(type) ?? [])]) {
      if (l.capture) continue;
      l.fn.call(this, event);
      if (event.__stoppedImmediate) return !event.defaultPrevented;
    }
    return !event.defaultPrevented;
  }
}

class MemoryStorage implements Storage {
  map = new Map<string, string>();
  failNextSet = false;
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
    if (this.failNextSet) {
      throw new Error("QuotaExceededError");
    }
    this.map.set(key, value);
  }
}

interface FakeReaderInstance {
  result: string | ArrayBuffer | null;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  aborted: boolean;
  readStarted: boolean;
  readAsText: (file: { size: number; name: string; content?: string }) => void;
  abort: () => void;
}

function setReactInputValue(el: MiniElement, value: string): void {
  el.value = value;
  el.setAttribute("value", value);
  const propsKey = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (propsKey) {
    const props = (el as unknown as Record<string, Record<string, unknown>>)[propsKey];
    const onChange = props?.onChange as ((e: unknown) => void) | undefined;
    if (onChange) onChange({ target: el, currentTarget: el });
  }
}

function triggerReactClick(el: MiniElement): void {
  const propsKey = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (propsKey) {
    const props = (el as unknown as Record<string, Record<string, unknown>>)[propsKey];
    const onClick = props?.onClick as ((e: unknown) => void) | undefined;
    if (onClick)
      onClick({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
    return;
  }
  el.click();
}

function triggerReactFileChange(
  el: MiniElement,
  file: { size: number; name: string; content?: string },
): void {
  el.files = [file];
  const propsKey = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (propsKey) {
    const props = (el as unknown as Record<string, Record<string, unknown>>)[propsKey];
    const onChange = props?.onChange as ((e: unknown) => void) | undefined;
    if (onChange) onChange({ target: el, currentTarget: el });
  }
}

/* -------------------------------------------------------------------------- */
/* 1. Pure Engine Tests                                                       */
/* -------------------------------------------------------------------------- */

describe("MOGRT Engine: 6 categories, Responsive Design - Time, Easing, Stagger, Counter, Safe Area", () => {
  it("6 カテゴリすべてのテンプレートが初期作成でき、日本語ラベルと内部 ID が揃う", () => {
    expect(MOGRT_CATEGORIES).toHaveLength(6);
    const ids = MOGRT_CATEGORIES.map((c) => c.id);
    expect(ids).toEqual([
      "lower-third",
      "kinetic-type",
      "promo-badge",
      "title-card",
      "social-cta",
      "stat-counter",
    ]);
    for (let i = 0; i < MOGRT_CATEGORIES.length; i += 1) {
      const tpl = createTemplateFromCategory(MOGRT_CATEGORIES[i].id, i + 1);
      expect(tpl.category).toBe(MOGRT_CATEGORIES[i].id);
      expect(tpl.primaryText.length).toBeGreaterThan(0);
    }
  });

  it("時間追従保護: 全体尺を 3.0s → 10.0s に伸ばしてもイントロ／アウトロ実秒速度が厳密一致し、短尺時は安全比例縮小される", () => {
    const shortTotal = evaluateResponsiveTime(
      { introSec: 0.8, outroSec: 0.6, totalDurationSec: 3.0, easing: "ease-out-cubic" },
      0.4,
    );
    const longTotal = evaluateResponsiveTime(
      { introSec: 0.8, outroSec: 0.6, totalDurationSec: 10.0, easing: "ease-out-cubic" },
      0.4,
    );
    expect(shortTotal.phase).toBe("intro");
    expect(longTotal.phase).toBe("intro");
    expect(Math.abs(shortTotal.easedProgress - longTotal.easedProgress)).toBeLessThan(1e-9);
    expect(shortTotal.scale).toBe(1);
    expect(longTotal.scale).toBe(1);

    const shortOutro = evaluateResponsiveTime(
      { introSec: 0.8, outroSec: 0.6, totalDurationSec: 3.0, easing: "ease-out-cubic" },
      3.0 - 0.3,
    );
    const longOutro = evaluateResponsiveTime(
      { introSec: 0.8, outroSec: 0.6, totalDurationSec: 10.0, easing: "ease-out-cubic" },
      10.0 - 0.3,
    );
    expect(shortOutro.phase).toBe("outro");
    expect(longOutro.phase).toBe("outro");
    expect(Math.abs(shortOutro.easedProgress - longOutro.easedProgress)).toBeLessThan(1e-9);

    const holdMid = evaluateResponsiveTime(
      { introSec: 0.8, outroSec: 0.6, totalDurationSec: 10.0, easing: "ease-out-cubic" },
      5.0,
    );
    expect(holdMid.phase).toBe("hold");
    expect(holdMid.easedProgress).toBe(1);

    // Total shorter than intro + outro (0.7 < 1.4 => scale 0.5, holdSec 0)
    const compressed = evaluateResponsiveTime(
      { introSec: 0.8, outroSec: 0.6, totalDurationSec: 0.7, easing: "linear" },
      0.2,
    );
    expect(compressed.scale).toBeCloseTo(0.5, 9);
    expect(compressed.effectiveIntroSec).toBeCloseTo(0.4, 9);
    expect(compressed.effectiveOutroSec).toBeCloseTo(0.3, 9);
    expect(compressed.holdSec).toBe(0);
    expect(compressed.phase).toBe("intro");
    expect(compressed.rawProgress).toBeCloseTo(0.5, 9);
    expect(Number.isFinite(compressed.easedProgress)).toBe(true);

    // Non-finite inputs safely fall back
    const safeNan = evaluateResponsiveTime(
      {
        introSec: Number.NaN,
        outroSec: Number.POSITIVE_INFINITY,
        totalDurationSec: Number.NaN,
        easing: "linear",
      },
      Number.NaN,
    );
    expect(Number.isFinite(safeNan.easedProgress)).toBe(true);
  });

  it("5 種イージング曲線が f(0)=0 / f(1)=1 を満たし、基本 3 種は [0,1] 固定・2 種はオーバーシュートを許容する", () => {
    for (const opt of MOGRT_EASING_OPTIONS) {
      expect(evaluateEasing(opt.id, 0)).toBe(0);
      expect(evaluateEasing(opt.id, 1)).toBe(1);
      expect(evaluateEasing(opt.id, -5)).toBe(0);
      expect(evaluateEasing(opt.id, 9)).toBe(1);
      expect(Number.isFinite(evaluateEasing(opt.id, 0.42))).toBe(true);
    }
    for (const id of ["linear", "ease-out-cubic", "ease-in-out-cubic"] as const) {
      for (let i = 0; i <= 20; i += 1) {
        const y = evaluateEasing(id, i / 20);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(1);
      }
    }
    let backOver = false;
    let springOver = false;
    for (let i = 1; i < 40; i += 1) {
      if (evaluateEasing("overshoot-back", i / 40) > 1.001) backOver = true;
      if (evaluateEasing("spring-snap", i / 40) > 1.001) springOver = true;
    }
    expect(backOver).toBe(true);
    expect(springOver).toBe(true);
  });

  it("キネティックスタッガー（語/文字・サロゲートペア・負 staggerSec・introSec=0 ガード）と数値カウントアップが厳密動作する", () => {
    const kt = createTemplateFromCategory("kinetic-type", 1);
    const charTpl: MotionGraphicsTemplate = {
      ...kt,
      kineticUnit: "char",
      primaryText: "A🚀B",
      staggerSec: -1,
    };
    const introEnd = evaluateResponsiveTime(charTpl.timing, charTpl.timing.introSec);
    const statesEnd = evaluateKineticTokens(charTpl, introEnd);
    expect(statesEnd.map((s) => s.token)).toEqual(["A", "🚀", "B"]);
    for (const s of statesEnd) {
      expect(s.progress).toBe(1);
    }

    const zeroIntro: MotionGraphicsTemplate = {
      ...charTpl,
      timing: { ...charTpl.timing, introSec: 0 },
    };
    const zEval = evaluateResponsiveTime(zeroIntro.timing, 0);
    expect(evaluateKineticTokens(zeroIntro, zEval).every((s) => s.progress === 1)).toBe(true);

    // Stat counter: comma grouping, decimals, negative/reversed, exact endpoints, -0 normalized
    const c1 = evaluateStatCounter(
      {
        startValue: 100.5,
        endValue: -50.25,
        decimals: 2,
        useGrouping: true,
        prefix: "¥",
        suffix: "円",
      },
      0,
    );
    expect(c1.formatted).toBe("¥100.50円");
    const cEnd = evaluateStatCounter(
      {
        startValue: 100.5,
        endValue: -50.25,
        decimals: 2,
        useGrouping: true,
        prefix: "¥",
        suffix: "円",
      },
      1,
    );
    expect(cEnd.formatted).toBe("¥-50.25円");
    const cZero = evaluateStatCounter(
      {
        startValue: -0,
        endValue: 1234567,
        decimals: 0,
        useGrouping: true,
        prefix: "",
        suffix: "件",
      },
      0,
    );
    expect(Object.is(cZero.numericValue, 0)).toBe(true);
    expect(cZero.formatted).toBe("0件");
    expect(
      evaluateStatCounter(
        {
          startValue: 0,
          endValue: 1234567,
          decimals: 0,
          useGrouping: true,
          prefix: "",
          suffix: "件",
        },
        1,
      ).formatted,
    ).toBe("1,234,567件");
  });

  it("16:9 / 9:16 / 1:1 のセーフエリア自動リフローが全比率でボックスを保護枠内に収める", () => {
    for (const cat of MOGRT_CATEGORIES) {
      const tpl = { ...createTemplateFromCategory(cat.id, 1), offsetXPct: 50, offsetYPct: 50 };
      for (const opt of MOGRT_ASPECT_OPTIONS) {
        const g = computeSafeAreaLayout(tpl, opt.id);
        expect(g.width).toBe(opt.width);
        expect(g.height).toBe(opt.height);
        expect(g.boxX).toBeGreaterThanOrEqual(g.safeX - 0.01);
        expect(g.boxY).toBeGreaterThanOrEqual(g.safeY - 0.01);
        expect(g.boxX + g.boxW).toBeLessThanOrEqual(g.safeX + g.safeW + 0.01);
        expect(g.boxY + g.boxH).toBeLessThanOrEqual(g.safeY + g.safeH + 0.01);
      }
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 2. Security: Strict JSON, SVG, CSS, CSV, Markdown                          */
/* -------------------------------------------------------------------------- */

describe("MOGRT Security: strict JSON limits, SVG/CSS/CSV/Markdown defenses", () => {
  it("厳格 JSON 検証が配列ルート・末尾ゴミ・汚染キー・重複復号キー・制御文字・生/\\uXXXX孤立サロゲート・非有限数・上限超過をすべて拒否する", () => {
    const valid = serializeMotionGraphicsPackJson([createTemplateFromCategory("lower-third", 1)]);
    expect(parseMotionGraphicsPackJson(valid).ok).toBe(true);

    // Array root
    expect(parseMotionGraphicsPackJson("[]").ok).toBe(false);
    // Trailing garbage
    expect(parseMotionGraphicsPackJson(`${valid} trailing`).ok).toBe(false);
    // Prototype pollution
    expect(
      parseMotionGraphicsPackJson(
        `{"__proto__":{"x":1},"schema":"${MOGRT_PACK_SCHEMA}","version":1,"templates":[]}`,
      ).ok,
    ).toBe(false);
    expect(
      parseMotionGraphicsPackJson(
        `{"constructor":{},"schema":"${MOGRT_PACK_SCHEMA}","version":1,"templates":[]}`,
      ).ok,
    ).toBe(false);
    // Duplicate decoded key (\u0073 == s)
    expect(
      inspectStrictJsonObject('{"\\u0073":1,"s":2}', {
        maxBytes: MAX_MOGRT_PACK_BYTES,
        maxNodes: MAX_MOGRT_PACK_NODES,
        maxDepth: MAX_MOGRT_JSON_DEPTH,
      }).ok,
    ).toBe(false);
    // Unescaped control char
    expect(parseMotionGraphicsPackJson(`{"schema":"a\nb","version":1,"templates":[]}`).ok).toBe(
      false,
    );
    // Raw lone surrogate
    expect(parseMotionGraphicsPackJson(`{"schema":"x\uD800y","version":1,"templates":[]}`).ok).toBe(
      false,
    );
    // Escaped lone surrogate
    expect(
      parseMotionGraphicsPackJson(`{"schema":"x\\uD800y","version":1,"templates":[]}`).ok,
    ).toBe(false);
    // Non-finite literal
    expect(
      parseMotionGraphicsPackJson(`{"schema":"${MOGRT_PACK_SCHEMA}","version":NaN,"templates":[]}`)
        .ok,
    ).toBe(false);
    // Single pack byte limit
    const huge = `{"schema":"${MOGRT_PACK_SCHEMA}","version":1,"pad":"${"a".repeat(MAX_MOGRT_PACK_BYTES)}","templates":[]}`;
    expect(parseMotionGraphicsPackJson(huge).ok).toBe(false);
    // Depth limit > 16
    const deep = `${'{"a":'.repeat(18)}1${"}".repeat(18)}`;
    expect(
      inspectStrictJsonObject(deep, {
        maxBytes: MAX_MOGRT_PACK_BYTES,
        maxNodes: MAX_MOGRT_PACK_NODES,
        maxDepth: MAX_MOGRT_JSON_DEPTH,
      }).ok,
    ).toBe(false);
  });

  it("SVG XML エスケープ・CSS キーフレーム注入防御・CSV 単一BOM/数式防御/ローカルパス除去(1/2保持)・Markdown 非有限値ガードが機能する", () => {
    const evil: MotionGraphicsTemplate = {
      ...createTemplateFromCategory("lower-third", 1),
      name: "<script>alert(1)</script>",
      primaryText:
        "\u00A0\uFEFF=CMD|' /C calc'!A0 file:///Users/alice/my video.mp4 比率 1/2 の解説",
      secondaryText: "file://localhost/tmp/secret.mov と \\\\server\\share\\a.txt と通常文",
      timing: {
        ...createTemplateFromCategory("lower-third", 1).timing,
        totalDurationSec: Number.NaN,
      },
    };

    const svgEvil: MotionGraphicsTemplate = {
      ...evil,
      primaryText: '<script>alert(1)</script> & "x"',
    };
    const svg = buildStandaloneSvgFrame(svgEvil, "16:9", 1, true);
    expect(svg).not.toContain("<script>");
    expect(svg).not.toContain("alert(1)</script>");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain("&amp;");

    const css = exportCssKeyframes(evil);
    expect(css).not.toContain("@import");
    expect(css).not.toContain("url(");
    expect(css).toContain("@keyframes mogrt-lower-third");

    const csv = exportMotionGraphicsCsv([evil], "16:9");
    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(csv.slice(1)).not.toContain(CSV_UTF8_BOM);
    expect(escapeCsvCell("\u00A0\uFEFF=SUM(A1)")).toMatch(/^'/);
    expect(escapeCsvCell("\t+1")).toMatch(/^'/);
    expect(redactLocalPaths("file:///Users/alice/my video.mp4 比率 1/2 の解説")).toBe(
      "[パス除去] 比率 1/2 の解説",
    );
    expect(redactLocalPaths("file:///Users/alice/dir/noext 説明文 v1.0 です")).toBe(
      "[パス除去] 説明文 v1.0 です",
    );
    expect(redactLocalPaths("file://localhost/tmp/secret.mov 通常文")).toBe("[パス除去] 通常文");
    expect(redactLocalPaths("\\\\server\\share\\dir\\a.txt 残り")).toBe("[パス除去] 残り");
    expect(redactLocalPaths("比率 1/2 そのまま")).toBe("比率 1/2 そのまま");

    // NB-2: DEL (0x7F) rejected inside strict JSON strings
    expect(
      inspectStrictJsonObject(`{"a":"x\u007fy"}`, {
        maxBytes: MAX_MOGRT_PACK_BYTES,
        maxNodes: MAX_MOGRT_PACK_NODES,
        maxDepth: MAX_MOGRT_JSON_DEPTH,
      }).ok,
    ).toBe(false);

    const md = exportMotionGraphicsMarkdown([evil], "16:9");
    expect(md).not.toContain("NaN");
    expect(md).not.toContain("Infinity");
    expect(md).toContain("—");
    expect(formatFiniteMarkdownNumber(Number.NaN)).toBe("—");
    expect(escapeMarkdownCell("a|b*c_d`e<f>[g]")).toBe("a\\|b\\*c\\_d\\`e\\<f\\>\\[g\\]");
  });
});

/* -------------------------------------------------------------------------- */
/* 3. Store Persistence, Rollback, Limits Separation, Per-Project Isolation   */
/* -------------------------------------------------------------------------- */

describe("MOGRT Store: hydration safety, 50-step Undo/Redo, 3-point rollback, per-project isolation", () => {
  let storage: MemoryStorage;
  let origLocalStorage: PropertyDescriptor | undefined;

  beforeEach(() => {
    storage = new MemoryStorage();
    origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });
    resetMogrtStoreForTesting(storage);
  });

  afterEach(() => {
    if (origLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", origLocalStorage);
    } else {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
  });

  it("50 段 Undo/Redo 上限、24 件上限、ロック保護、書込失敗時の 3 点ロールバックが機能する", () => {
    const pid = "proj-a";
    const initialCount = getMogrtSnapshot(pid).templates.length;
    expect(initialCount).toBe(3);

    // Push 55 mutations -> undo count caps at 50
    const firstId = getMogrtSnapshot(pid).templates[0].id;
    for (let i = 1; i <= 55; i += 1) {
      const res = mogrtStoreActions.updateTemplate(
        pid,
        firstId,
        (t) => ({ ...t, name: `更新 ${i}` }),
        storage,
      );
      expect(res.ok).toBe(true);
    }
    expect(getMogrtSnapshot(pid).undoCount).toBe(50);

    // Undo once then fail next write -> 3-point rollback preserves memory, history, and alert
    storage.failNextSet = true;
    const beforeFail = getMogrtSnapshot(pid);
    const failedRes = mogrtStoreActions.updateTemplate(
      pid,
      firstId,
      (t) => ({ ...t, name: "失敗" }),
      storage,
    );
    expect(failedRes.ok).toBe(false);
    const afterFail = getMogrtSnapshot(pid);
    expect(afterFail.templates[0].name).toBe(beforeFail.templates[0].name);
    expect(afterFail.undoCount).toBe(beforeFail.undoCount);
    expect(afterFail.activeAlertJa).toContain("失敗");
    storage.failNextSet = false;

    // Fill up to MAX_MOGRT_TEMPLATES (24), then 25th is rejected
    while (getMogrtSnapshot(pid).templates.length < MAX_MOGRT_TEMPLATES) {
      const idx = getMogrtSnapshot(pid).templates.length + 1;
      const r = mogrtStoreActions.addTemplate(
        pid,
        createTemplateFromCategory("promo-badge", idx),
        storage,
      );
      expect(r.ok).toBe(true);
    }
    const over = mogrtStoreActions.addTemplate(
      pid,
      createTemplateFromCategory("social-cta", 99),
      storage,
    );
    expect(over.ok).toBe(false);
    expect(getMogrtSnapshot(pid).templates.length).toBe(MAX_MOGRT_TEMPLATES);

    // Lock blocks edit/delete, allows unlock
    mogrtStoreActions.toggleLock(pid, firstId, storage);
    expect(
      mogrtStoreActions.updateTemplate(pid, firstId, (t) => ({ ...t, name: "NG" }), storage).ok,
    ).toBe(false);
    expect(mogrtStoreActions.deleteTemplate(pid, firstId, storage).ok).toBe(false);
  });

  it("1 作品のみ汚染キー／破損していても作品単位で隔離され、正常作品の knownGoodRaw と連続読取時アラートが維持される", () => {
    const goodTpl = createTemplateFromCategory("lower-third", 10);
    const raw = `{"schema":"${MOGRT_STORAGE_SCHEMA}","version":${MOGRT_STORAGE_VERSION},"projects":{"good":{"templates":${JSON.stringify([goodTpl])}},"bad":{"__proto__":{"polluted":true},"templates":[]}}}`;
    storage.setItem(MOGRT_STORAGE_KEY, raw);
    resetMogrtStoreForTesting(storage);

    const goodSnap1 = getMogrtSnapshot("good");
    const badSnap1 = getMogrtSnapshot("bad");
    const badSnap2 = getMogrtSnapshot("bad");

    expect(goodSnap1.readOnlyCacheCorrupted).toBe(false);
    expect(goodSnap1.templates[0].id).toBe(goodTpl.id);
    expect(getKnownGoodRawForProject("good")).toContain(goodTpl.id);

    // Consecutive reads keep corrupted flag and alert intact (non-destructive read)
    expect(badSnap1.readOnlyCacheCorrupted).toBe(true);
    expect(badSnap2.readOnlyCacheCorrupted).toBe(true);
    expect(badSnap1.activeAlertJa).toBeTruthy();
    expect(badSnap2.activeAlertJa).toBe(badSnap1.activeAlertJa);

    // Editing good project still works without touching bad isolation
    expect(
      mogrtStoreActions.updateTemplate(
        "good",
        goodTpl.id,
        (t) => ({ ...t, primaryText: "更新OK" }),
        storage,
      ).ok,
    ).toBe(true);
    expect(getMogrtSnapshot("bad").readOnlyCacheCorrupted).toBe(true);

    // B-3: Re-hydrating from storage AFTER editing "good" MUST keep "bad" quarantined
    // and MUST NOT re-emit polluted __proto__ keys into localStorage.
    const persistedRaw = storage.getItem(MOGRT_STORAGE_KEY) ?? "";
    expect(persistedRaw).not.toContain("__proto__");
    resetMogrtStoreForTesting(storage);
    expect(getMogrtSnapshot("good").readOnlyCacheCorrupted).toBe(false);
    expect(getMogrtSnapshot("good").templates[0].primaryText).toBe("更新OK");
    expect(getMogrtSnapshot("bad").readOnlyCacheCorrupted).toBe(true);
    expect(getMogrtSnapshot("bad").activeAlertJa).toBeTruthy();

    // B-4: Envelope tampering (wrong version + trailing garbage, top-level __proto__)
    // and duplicate project keys MUST NOT silently drop or pass through.
    storage.setItem(
      MOGRT_STORAGE_KEY,
      `{"schema":"${MOGRT_STORAGE_SCHEMA}","version":999,"projects":{"good":{"templates":${JSON.stringify([goodTpl])}}}} trailing`,
    );
    resetMogrtStoreForTesting(storage);
    expect(getMogrtSnapshot("good").readOnlyCacheCorrupted).toBe(true);

    storage.setItem(
      MOGRT_STORAGE_KEY,
      `{"schema":"${MOGRT_STORAGE_SCHEMA}","version":${MOGRT_STORAGE_VERSION},"__proto__":{"x":1},"projects":{"good":{"templates":${JSON.stringify([goodTpl])}}}}`,
    );
    resetMogrtStoreForTesting(storage);
    expect(getMogrtSnapshot("good").readOnlyCacheCorrupted).toBe(true);

    storage.setItem(
      MOGRT_STORAGE_KEY,
      `{"schema":"${MOGRT_STORAGE_SCHEMA}","version":${MOGRT_STORAGE_VERSION},"projects":{"good":{"templates":${JSON.stringify([goodTpl])}},"dup":{"templates":[]},"dup":{"templates":[]}}}`,
    );
    resetMogrtStoreForTesting(storage);
    expect(getMogrtSnapshot("good").readOnlyCacheCorrupted).toBe(false);
    expect(getMogrtSnapshot("dup").readOnlyCacheCorrupted).toBe(true);
  });

  it("未ハイドレート状態（resetMogrtStoreForTesting(null)後）からの更新・Undo・Redo が既存保存を上書き消失させない", () => {
    const saved = createTemplateFromCategory("title-card", 42);
    storage.setItem(
      MOGRT_STORAGE_KEY,
      `{"schema":"${MOGRT_STORAGE_SCHEMA}","version":${MOGRT_STORAGE_VERSION},"projects":{"p1":{"templates":${JSON.stringify([saved])}}}}`,
    );
    // Leave store unhydrated
    resetMogrtStoreForTesting(null);
    expect(
      mogrtStoreActions.addTemplate("p1", createTemplateFromCategory("promo-badge", 43), storage)
        .ok,
    ).toBe(true);
    expect(getMogrtSnapshot("p1").templates.some((t) => t.id === saved.id)).toBe(true);
    expect(mogrtStoreActions.undo("p1", storage).ok).toBe(true);
    expect(getMogrtSnapshot("p1").templates).toHaveLength(1);
    expect(getMogrtSnapshot("p1").templates[0].id).toBe(saved.id);
    expect(mogrtStoreActions.redo("p1", storage).ok).toBe(true);
    expect(getMogrtSnapshot("p1").templates).toHaveLength(2);
  });

  it("重複テンプレート ID と空のテンプレート名／主文言をストア境界で拒否する", () => {
    const pid = "inv-p";
    const existing = getMogrtSnapshot(pid).templates[0];
    expect(
      mogrtStoreActions.addTemplate(
        pid,
        { ...createTemplateFromCategory("promo-badge", 99), id: existing.id },
        storage,
      ).ok,
    ).toBe(false);
    expect(mogrtStoreActions.duplicateTemplate(pid, existing.id, existing.id, storage).ok).toBe(
      false,
    );
    expect(
      mogrtStoreActions.updateTemplate(pid, existing.id, (t) => ({ ...t, name: "   " }), storage)
        .ok,
    ).toBe(false);
    expect(
      mogrtStoreActions.updateTemplate(
        pid,
        existing.id,
        (t) => ({ ...t, primaryText: "" }),
        storage,
      ).ok,
    ).toBe(false);
    resetMogrtStoreForTesting(storage);
    expect(getMogrtSnapshot(pid).readOnlyCacheCorrupted).toBe(false);
  });

  it("合算ストレージ上限（4 MiB）超過を単一パック上限（1 MiB）と分離して保護モード停止する", () => {
    // 1.2 MiB valid JSON object exceeds single-pack (1 MiB) but fits under combined storage limit (4 MiB)
    const midSized = `{"schema":"${MOGRT_PACK_SCHEMA}","version":${MOGRT_PACK_VERSION},"pad":"${"a".repeat(1_200_000)}","templates":[]}`;
    expect(parseMotionGraphicsPackJson(midSized).ok).toBe(false);
    expect(MAX_MOGRT_STORAGE_BYTES).toBeGreaterThan(MAX_MOGRT_PACK_BYTES);
    expect(MAX_MOGRT_STORAGE_NODES).toBeGreaterThan(MAX_MOGRT_PACK_NODES);

    // > 4 MiB storage payload triggers readOnlyCacheCorrupted protection
    storage.setItem(MOGRT_STORAGE_KEY, "x".repeat(MAX_MOGRT_STORAGE_BYTES + 10));
    resetMogrtStoreForTesting(storage);
    expect(getMogrtSnapshot("default").readOnlyCacheCorrupted).toBe(true);
    expect(getMogrtSnapshot("default").activeAlertJa).toContain("4 MiB");
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Real React 19 + StrictMode + MiniDoc Integration Tests                  */
/* -------------------------------------------------------------------------- */

describe("MOGRT UI (MiniDoc + React 19 createRoot + StrictMode, ZERO skips)", () => {
  let doc: MiniDoc;
  let win: MiniWindow;
  let container: MiniElement;
  let root: Root | null;
  let storage: MemoryStorage;
  let rafQueue: Map<number, (ts: number) => void>;
  let nextRafId: number;
  let createdReaders: FakeReaderInstance[];
  let createdBlobUrls: string[];
  let revokedBlobUrls: string[];
  let origGlobals: Record<string, PropertyDescriptor | undefined>;

  const saveGlobal = (key: string, value: unknown) => {
    if (!(key in origGlobals)) {
      origGlobals[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    }
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };

  beforeEach(() => {
    origGlobals = {};
    doc = new MiniDoc();
    win = new MiniWindow(doc);
    container = doc.createElement("div");
    doc.body.appendChild(container);
    root = null;
    storage = new MemoryStorage();
    rafQueue = new Map();
    nextRafId = 1;
    createdReaders = [];
    createdBlobUrls = [];
    revokedBlobUrls = [];

    saveGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    saveGlobal("document", doc);
    saveGlobal("window", win);
    saveGlobal("localStorage", storage);
    saveGlobal("HTMLElement", MiniElement);
    saveGlobal("Element", MiniElement);
    saveGlobal("Node", MiniNode);
    saveGlobal("Text", MiniText);
    saveGlobal("requestAnimationFrame", (cb: (ts: number) => void) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    saveGlobal("cancelAnimationFrame", (id: number) => {
      rafQueue.delete(id);
    });
    saveGlobal(
      "FileReader",
      class FakeFileReader implements FakeReaderInstance {
        result: string | ArrayBuffer | null = null;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        aborted = false;
        readStarted = false;
        constructor() {
          createdReaders.push(this);
        }
        readAsText(file: { size: number; name: string; content?: string }): void {
          this.readStarted = true;
          this.result = file.content ?? "";
        }
        abort(): void {
          this.aborted = true;
          if (this.onabort) this.onabort();
        }
      },
    );
    saveGlobal("URL", {
      createObjectURL: () => {
        const u = `blob:mock-${createdBlobUrls.length + 1}`;
        createdBlobUrls.push(u);
        return u;
      },
      revokeObjectURL: (u: string) => {
        revokedBlobUrls.push(u);
      },
    });

    resetMogrtStoreForTesting(storage);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    for (const [key, desc] of Object.entries(origGlobals)) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  });

  const mountStrict = async (node: ReturnType<typeof createElement>) => {
    await act(async () => {
      root = createRoot(container as unknown as Element);
      root.render(createElement(StrictMode, null, node));
    });
  };

  it("StrictMode 下で破損時の単一 role='alert' が維持され、LIFO Escape・IME/repeat/修飾キーガード・アンマウント解除が動作する", async () => {
    storage.setItem(MOGRT_STORAGE_KEY, "{broken-json");
    resetMogrtStoreForTesting(storage);

    await mountStrict(createElement(MotionGraphicsTemplatePanel, { projectId: "corrupt-p" }));
    expect(container.queryAllByRole("alert")).toHaveLength(1);
    expect(container.queryByTestId("mogrt-reset-corrupted-button")).not.toBeNull();

    // Recover explicitly
    await act(async () => {
      triggerReactClick(container.mustByTestId("mogrt-reset-corrupted-button"));
    });
    expect(container.queryAllByRole("alert")).toHaveLength(0);

    // Open export -> import (LIFO) -> delete modal
    await act(async () => {
      triggerReactClick(container.mustByTestId("mogrt-export-open-button"));
    });
    expect(container.queryByTestId("mogrt-export-drawer")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    // IME composing / keyCode 229 / repeat / altKey / ctrlKey must NOT close drawer
    for (const guardEv of [
      { type: "keydown", key: "Escape", isComposing: true },
      { type: "keydown", key: "Escape", keyCode: 229 },
      { type: "keydown", key: "Escape", repeat: true },
      { type: "keydown", key: "Escape", altKey: true },
      { type: "keydown", key: "Escape", ctrlKey: true },
    ]) {
      await act(async () => {
        win.dispatchEvent(guardEv);
      });
      expect(container.queryByTestId("mogrt-export-drawer")).not.toBeNull();
    }

    // Open delete modal on top of export drawer
    await act(async () => {
      triggerReactClick(container.mustByTestId("mogrt-delete-0"));
    });
    expect(container.queryByTestId("mogrt-delete-confirm-modal")).not.toBeNull();

    // 1st Escape via shared stack closes delete modal only
    await act(async () => {
      expect(invokeTopModalEscapeHandler()).toBe(true);
    });
    expect(container.queryByTestId("mogrt-delete-confirm-modal")).toBeNull();
    expect(container.queryByTestId("mogrt-export-drawer")).not.toBeNull();

    // 2nd Escape via window capture closes export drawer
    await act(async () => {
      win.dispatchEvent({ type: "keydown", key: "Escape" });
    });
    expect(container.queryByTestId("mogrt-export-drawer")).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Delete confirm modal auto-clears if target disappears via external store action
    await act(async () => {
      triggerReactClick(container.mustByTestId("mogrt-delete-0"));
    });
    expect(container.queryByTestId("mogrt-delete-confirm-modal")).not.toBeNull();
    const targetId = getMogrtSnapshot("corrupt-p").templates[0].id;
    await act(async () => {
      mogrtStoreActions.deleteTemplate("corrupt-p", targetId, storage);
    });
    expect(container.queryByTestId("mogrt-delete-confirm-modal")).toBeNull();

    // Unmount leaves zero active Escape handlers / window listeners
    await act(async () => {
      root?.unmount();
      root = null;
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(win.listenerCount("keydown")).toBe(0);
  });

  it("rAF 再生と visibilitychange 自動停止・アンマウント解除が動作する", async () => {
    await mountStrict(createElement(MotionGraphicsTemplatePanel, { projectId: "play-p" }));
    await act(async () => {
      triggerReactClick(container.mustByTestId("mogrt-play-toggle"));
    });
    expect(rafQueue.size).toBeGreaterThan(0);

    // Fire one rAF tick
    await act(async () => {
      const [id, cb] = rafQueue.entries().next().value as [number, (ts: number) => void];
      rafQueue.delete(id);
      cb(100);
    });
    expect(rafQueue.size).toBeGreaterThan(0);

    // Hidden tab pauses playback automatically
    await act(async () => {
      doc.hidden = true;
      doc.dispatchEvent({ type: "visibilitychange" });
    });
    expect(rafQueue.size).toBe(0);

    // Resume then unmount cleans up rAF and listeners
    await act(async () => {
      doc.hidden = false;
      triggerReactClick(container.mustByTestId("mogrt-play-toggle"));
    });
    expect(rafQueue.size).toBeGreaterThan(0);
    await act(async () => {
      root?.unmount();
      root = null;
    });
    expect(rafQueue.size).toBe(0);
    expect(doc.listenerCount("visibilitychange")).toBe(0);
  });

  it("FileReader 1,048,576/1,048,577 事前拒否・競合 abort・遅着無視・空文字エラー・blob: 例外回収を検証する", async () => {
    await mountStrict(createElement(MotionGraphicsTemplatePanel, { projectId: "io-p" }));
    await act(async () => {
      triggerReactClick(container.mustByTestId("mogrt-import-open-button"));
    });
    const fileInput = container.mustByTestId("mogrt-import-file-input");

    // 1,048,577 B rejected BEFORE FileReader creation
    await act(async () => {
      triggerReactFileChange(fileInput, {
        size: MAX_MOGRT_PACK_BYTES + 1,
        name: "huge.json",
        content: "{}",
      });
    });
    expect(createdReaders).toHaveLength(0);
    expect(container.queryAllByRole("alert")).toHaveLength(1);

    // 1,048,576 B accepted to start reading
    const validPack = serializeMotionGraphicsPackJson([
      createTemplateFromCategory("promo-badge", 7),
    ]);
    await act(async () => {
      triggerReactFileChange(fileInput, {
        size: MAX_MOGRT_PACK_BYTES,
        name: "exact.json",
        content: validPack,
      });
    });
    expect(createdReaders).toHaveLength(1);
    const r1 = createdReaders[0];

    // Second read aborts first reader; late onload from r1 MUST be ignored
    await act(async () => {
      triggerReactFileChange(fileInput, {
        size: 10,
        name: "empty.json",
        content: "   ",
      });
    });
    expect(r1.aborted).toBe(true);
    expect(createdReaders).toHaveLength(2);
    const r2 = createdReaders[1];

    // Empty content shows error
    await act(async () => {
      r2.onload?.();
    });
    expect(container.queryAllByRole("alert")).toHaveLength(1);

    // Late r1 onload MUST NOT overwrite state
    await act(async () => {
      r1.onload?.();
    });
    expect(getMogrtSnapshot("io-p").templates).toHaveLength(3);

    // Live edit via input (including temporary empty draft) + project switch isolation
    expect(container.queryByTestId("mogrt-import-drawer")).not.toBeNull();
    await act(async () => {
      setReactInputValue(container.mustByTestId("mogrt-name-input"), "");
      setReactInputValue(container.mustByTestId("mogrt-primary-text-input"), "");
    });
    // Temporarily clearing inputs MUST NOT persist empty values or corrupt storage on reload
    expect(getMogrtSnapshot("io-p").templates[0].name.trim().length).toBeGreaterThan(0);
    expect(getMogrtSnapshot("io-p").templates[0].primaryText.trim().length).toBeGreaterThan(0);

    await act(async () => {
      setReactInputValue(container.mustByTestId("mogrt-primary-text-input"), "差し替えテスト");
    });
    expect(getMogrtSnapshot("io-p").templates[0].primaryText).toBe("差し替えテスト");

    // B-1: Create & duplicate, unmount/remount, create & duplicate again -> reload MUST stay healthy
    await act(async () => {
      triggerReactClick(container.mustByTestId("mogrt-create-lower-third"));
    });
    await act(async () => {
      root?.unmount();
      root = null;
    });
    await mountStrict(createElement(MotionGraphicsTemplatePanel, { projectId: "io-p" }));
    await act(async () => {
      triggerReactClick(container.mustByTestId("mogrt-create-lower-third"));
    });
    resetMogrtStoreForTesting(storage);
    expect(getMogrtSnapshot("io-p").readOnlyCacheCorrupted).toBe(false);
    const reloadedIds = getMogrtSnapshot("io-p").templates.map((t) => t.id);
    expect(new Set(reloadedIds).size).toBe(reloadedIds.length);

    await act(async () => {
      root?.render(
        createElement(
          StrictMode,
          null,
          createElement(MotionGraphicsTemplatePanel, { projectId: "io-p2" }),
        ),
      );
    });
    expect(container.queryByTestId("mogrt-import-drawer")).toBeNull();
    expect(getMogrtSnapshot("io-p2").templates[0].primaryText).not.toBe("差し替えテスト");

    // Export blob: URL revoked even when anchor.click throws
    await act(async () => {
      triggerReactClick(container.mustByTestId("mogrt-export-open-button"));
    });
    doc.anchorClickHook = () => {
      throw new Error("download blocked");
    };
    await act(async () => {
      triggerReactClick(container.mustByTestId("mogrt-export-download-button"));
    });
    expect(createdBlobUrls.length).toBe(1);
    expect(revokedBlobUrls).toEqual(createdBlobUrls);
    expect(container.queryAllByRole("alert")).toHaveLength(1);
  });

  it("PresetsStudioPanel に新タブ『動き付きテロップ』が統合され、内部英語 ID を露出せず既存タブを保持する", () => {
    const catalogHtml = renderToStaticMarkup(createElement(PresetsStudioPanel));
    expect(catalogHtml).toContain('data-testid="presets-studio-tab-catalog"');
    expect(catalogHtml).toContain('data-testid="presets-studio-tab-actions"');
    expect(catalogHtml).toContain('data-testid="presets-studio-tab-mogrt"');
    expect(catalogHtml).not.toContain("text-[9px]");

    const mogrtHtml = renderToStaticMarkup(
      createElement(PresetsStudioPanel, { initialViewTab: "mogrt", projectId: "ssr-test" }),
    );
    expect(mogrtHtml).toContain('data-testid="mogrt-studio-panel"');
    expect(mogrtHtml).toContain("ローワーサード");
    expect(mogrtHtml).toContain("キネティックタイポ");
    expect(mogrtHtml).toContain("訴求バッジ");
    expect(mogrtHtml).toContain("タイトルカード");
    expect(mogrtHtml).toContain("SNS 誘導バー");
    expect(mogrtHtml).toContain("数値カウントアップ");
    // Visible UI text must not leak raw internal category/ID strings
    const visibleText = mogrtHtml.replace(/<[^>]+>/g, " ");
    for (const leaked of [
      "lower-third",
      "kinetic-type",
      "promo-badge",
      "title-card",
      "social-cta",
      "stat-counter",
      "mogrt_",
    ]) {
      expect(visibleText).not.toContain(leaked);
    }
    vi.restoreAllMocks();
  });
});
