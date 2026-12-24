import fs from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { FrameReviewAnnotationsPanel } from "../features/review/FrameReviewAnnotationsPanel";
import { frameReviewStoreActions } from "../features/review/frameReviewStore";
import { ReviewVersionStackPanel } from "../features/review/ReviewVersionStackPanel";
import {
  AGGREGATE_STORAGE_JSON_LIMITS,
  computeVersionCompareDiff,
  escapeCsvCellSafe,
  escapeMarkdownCellSafe,
  evaluateApprovalGate,
  exportReviewVersionStackCsv,
  exportReviewVersionStackEdl,
  exportReviewVersionStackJson,
  exportReviewVersionStackMarkdown,
  filterReviewNotes,
  formatReviewStackTimecode,
  formatSafeMetric,
  parseAndValidateReviewStackPack,
  parseStrictReviewTimecode,
  RVS_CSV_BOM,
  RVS_MAX_IMPORT_BYTES,
  RVS_MAX_JSON_DEPTH,
  RVS_MAX_JSON_NODES,
  RVS_MAX_NOTES,
  RVS_MAX_REPLIES_PER_NOTE,
  RVS_MAX_VERSIONS,
  RVS_PACK_SCHEMA,
  RVS_STORAGE_SCHEMA,
  RVS_SUPPORTED_FPS_OPTIONS,
  redactLocalPathsSafe,
  SINGLE_PACK_JSON_LIMITS,
  scanStrictJsonText,
} from "../features/review/reviewVersionStackEngine";
import {
  getReviewVersionStackProjectSnapshot,
  getReviewVersionStackStoreSnapshot,
  RVS_STORAGE_KEY,
  reviewVersionStackActions,
} from "../features/review/reviewVersionStackStore";

// --- Zero-dependency minimal DOM harness for real React 19 createRoot + <StrictMode> ---
class MiniNode {
  nodeType = 1;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDoc | null = null;
  private listeners = new Map<string, Set<(ev: unknown) => void>>();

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
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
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
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(value: string) {
    this.childNodes = [];
    if (value && this.ownerDocument) {
      this.appendChild(new MiniText(value, this.ownerDocument));
    }
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: Record<string, unknown>): boolean {
    const type = String(ev.type ?? "");
    const eventObj = {
      ...ev,
      target: ev.target ?? this,
      currentTarget: this as MiniNode,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
      stopImmediatePropagation() {
        this.propagationStopped = true;
      },
    };
    const pathNodes: MiniNode[] = [];
    let cur: MiniNode | null = this;
    while (cur) {
      pathNodes.push(cur);
      cur = cur.parentNode;
    }
    for (const node of pathNodes) {
      eventObj.currentTarget = node;
      const set = node.listeners.get(type);
      if (set) {
        for (const fn of Array.from(set)) {
          fn(eventObj);
        }
      }
      if (eventObj.propagationStopped || !ev.bubbles) break;
    }
    return !eventObj.defaultPrevented;
  }
  getReactProps(): Record<string, unknown> | null {
    for (const k of Object.keys(this)) {
      if (k.startsWith("__reactProps$")) {
        return (this as unknown as Record<string, Record<string, unknown>>)[k];
      }
    }
    return null;
  }
}

class MiniText extends MiniNode {
  nodeType = 3;
  nodeValue: string;
  constructor(text: string, doc: MiniDoc) {
    super();
    this.nodeValue = text;
    this.ownerDocument = doc;
  }
  get textContent(): string {
    return this.nodeValue;
  }
  set textContent(value: string) {
    this.nodeValue = value;
  }
}

class MiniComment extends MiniNode {
  nodeType = 8;
  nodeValue: string;
  constructor(text: string, doc: MiniDoc) {
    super();
    this.nodeValue = text;
    this.ownerDocument = doc;
  }
}

class MiniStyle {
  private props = new Map<string, string>();
  setProperty(k: string, v: string): void {
    this.props.set(k, v);
  }
  getPropertyValue(k: string): string {
    return this.props.get(k) ?? "";
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  nodeName: string;
  attributes = new Map<string, string>();
  style = new MiniStyle();
  value = "";
  checked = false;
  disabled = false;
  files: Array<{ name: string; size: number }> | null = null;
  href = "";
  download = "";
  rel = "";
  namespaceURI = "http://www.w3.org/1999/xhtml";
  onClickHook: (() => void) | null = null;

  constructor(tag: string, doc: MiniDoc) {
    super();
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.ownerDocument = doc;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === "value") this.value = String(value);
    if (name === "disabled") this.disabled = true;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {}
  click(): void {
    if (this.onClickHook) {
      this.onClickHook();
      return;
    }
    const props = this.getReactProps();
    if (props && typeof props.onClick === "function") {
      if (this.disabled) return;
      (props.onClick as (ev: Record<string, unknown>) => void)({
        target: this,
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {},
      });
    }
  }
  get options(): MiniElement[] {
    return this.querySelectorAll("option");
  }
  matchesSelector(sel: string): boolean {
    const trimmed = sel.trim();
    const attrExact = /^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/.exec(trimmed);
    if (attrExact) {
      return this.getAttribute(attrExact[1]) === attrExact[2];
    }
    const attrPrefix = /^\[([a-zA-Z0-9_-]+)\^="([^"]*)"\]$/.exec(trimmed);
    if (attrPrefix) {
      return (this.getAttribute(attrPrefix[1]) ?? "").startsWith(attrPrefix[2]);
    }
    const tagAttr = /^([a-zA-Z0-9]+)\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/.exec(trimmed);
    if (tagAttr) {
      return (
        this.tagName === tagAttr[1].toUpperCase() && this.getAttribute(tagAttr[2]) === tagAttr[3]
      );
    }
    return this.tagName === trimmed.toUpperCase();
  }
  querySelectorAll(sel: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (child.matchesSelector(sel)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): MiniElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

class MiniDoc extends MiniNode {
  nodeType = 9;
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown = null;
  createdAnchors: MiniElement[] = [];
  throwOnAnchorClick = false;

  constructor() {
    super();
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string): MiniElement {
    const el = new MiniElement(tag, this);
    if (tag.toLowerCase() === "a") {
      this.createdAnchors.push(el);
      el.onClickHook = () => {
        if (this.throwOnAnchorClick) {
          throw new Error("Simulated anchor.click() error");
        }
      };
    }
    return el;
  }
  createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }
  createComment(text: string): MiniComment {
    return new MiniComment(text, this);
  }
  querySelector(sel: string): MiniElement | null {
    return this.body.querySelector(sel);
  }
  querySelectorAll(sel: string): MiniElement[] {
    return this.body.querySelectorAll(sel);
  }
}

class MemoryStorage {
  private map = new Map<string, string>();
  failGetItem = false;
  failSetItem = false;
  corruptReadBack = false;
  removeCalls: string[] = [];
  setCalls: string[] = [];

  getItem(key: string): string | null {
    if (this.failGetItem) throw new Error("getItem boom");
    const v = this.map.get(key) ?? null;
    if (this.corruptReadBack && v !== null) return `${v}__BAD__`;
    return v;
  }
  setItem(key: string, value: string): void {
    this.setCalls.push(key);
    if (this.failSetItem) throw new Error("QuotaExceededError");
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.removeCalls.push(key);
    this.map.delete(key);
  }
  rawGet(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  rawSet(key: string, value: string): void {
    this.map.set(key, value);
  }
}

class FakeFileReader {
  static instances: FakeFileReader[] = [];
  onload: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onabort: ((ev: unknown) => void) | null = null;
  result: string | ArrayBuffer | null = null;
  aborted = false;
  readStarted = false;
  lastFile: { name: string; size: number } | null = null;

  constructor() {
    FakeFileReader.instances.push(this);
  }
  readAsText(file: { name: string; size: number }): void {
    this.readStarted = true;
    this.lastFile = file;
  }
  abort(): void {
    this.aborted = true;
    this.onabort?.({});
  }
  triggerLoad(result: string | ArrayBuffer | null): void {
    this.result = result;
    this.onload?.({});
  }
  triggerError(): void {
    this.onerror?.({});
  }
  triggerExternalAbort(): void {
    this.onabort?.({});
  }
}

function setReactInputValue(el: MiniElement, value: string): void {
  el.value = value;
  el.setAttribute("value", value);
  const props = el.getReactProps();
  if (props && typeof props.onChange === "function") {
    (props.onChange as (ev: Record<string, unknown>) => void)({
      target: { value },
      currentTarget: { value },
      preventDefault() {},
      stopPropagation() {},
    });
  }
}

function fireReactKeyDown(
  el: MiniElement,
  init: Record<string, unknown>,
): { defaultPrevented: boolean } {
  let defaultPrevented = false;
  const props = el.getReactProps();
  if (props && typeof props.onKeyDown === "function") {
    (props.onKeyDown as (ev: Record<string, unknown>) => void)({
      key: "",
      code: "",
      repeat: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isComposing: false,
      keyCode: 0,
      nativeEvent: {
        isComposing: Boolean(init.isComposing),
        keyCode: Number(init.keyCode ?? 0),
      },
      ...init,
      target: el,
      currentTarget: el,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {},
    });
  }
  return { defaultPrevented };
}

function fireReactFileChange(el: MiniElement, file: { name: string; size: number }): void {
  el.value = file.name;
  const props = el.getReactProps();
  if (props && typeof props.onChange === "function") {
    (props.onChange as (ev: Record<string, unknown>) => void)({
      target: { files: [file], value: file.name },
      currentTarget: { files: [file], value: file.name },
      preventDefault() {},
      stopPropagation() {},
    });
  }
}

function installMiniDom(): {
  doc: MiniDoc;
  cleanup: () => void;
  createdUrls: string[];
  revokedUrls: string[];
} {
  const doc = new MiniDoc();
  const DummyIFrame = class HTMLIFrameElement {};
  const win = {
    document: doc,
    localStorage: undefined,
    HTMLIFrameElement: DummyIFrame,
    HTMLElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  doc.defaultView = win;

  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  let urlIdx = 0;

  const origDoc = (globalThis as Record<string, unknown>).document;
  const origWin = (globalThis as Record<string, unknown>).window;
  const origHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const origElement = (globalThis as Record<string, unknown>).Element;
  const origNode = (globalThis as Record<string, unknown>).Node;
  const origIFrame = (globalThis as Record<string, unknown>).HTMLIFrameElement;
  const origSVG = (globalThis as Record<string, unknown>).SVGElement;
  const origShadow = (globalThis as Record<string, unknown>).ShadowRoot;
  const origIS_REACT = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  const origCreateObjUrl = URL.createObjectURL;
  const origRevokeObjUrl = URL.revokeObjectURL;

  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).HTMLElement = MiniElement;
  (globalThis as Record<string, unknown>).Element = MiniElement;
  (globalThis as Record<string, unknown>).Node = MiniNode;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = class HTMLIFrameElement {};
  (globalThis as Record<string, unknown>).SVGElement = MiniElement;
  (globalThis as Record<string, unknown>).ShadowRoot = class ShadowRoot {};
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  URL.createObjectURL = () => {
    urlIdx += 1;
    const url = `blob:mock-rvs-${urlIdx}`;
    createdUrls.push(url);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    revokedUrls.push(url);
  };

  return {
    doc,
    createdUrls,
    revokedUrls,
    cleanup: () => {
      (globalThis as Record<string, unknown>).document = origDoc;
      (globalThis as Record<string, unknown>).window = origWin;
      (globalThis as Record<string, unknown>).HTMLElement = origHTMLElement;
      (globalThis as Record<string, unknown>).Element = origElement;
      (globalThis as Record<string, unknown>).Node = origNode;
      (globalThis as Record<string, unknown>).HTMLIFrameElement = origIFrame;
      (globalThis as Record<string, unknown>).SVGElement = origSVG;
      (globalThis as Record<string, unknown>).ShadowRoot = origShadow;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = origIS_REACT;
      URL.createObjectURL = origCreateObjUrl;
      URL.revokeObjectURL = origRevokeObjUrl;
    },
  };
}

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected value for ${label}`);
  }
  return value;
}

describe("Issue #1285: カット版スタック・2版比較・タイムコード連動差し戻し＆承認ロックゲート", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
    FakeFileReader.instances = [];
    reviewVersionStackActions.resetAllForTesting();
    reviewVersionStackActions.setStorageForTesting(storage);
    frameReviewStoreActions.resetAllForTesting();
    // Drain any stray escape handlers
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
  });

  it("S1: 改訂版スタック（最大32版）・重複拒否・2版比較（target-base / 0件='—'）・強制差し戻しゲート", () => {
    const rate = { fps: 30, fpsNum: 30, fpsDen: 1, dropFrameTimecode: false };

    const v1Res = reviewVersionStackActions.addVersion(
      "proj_alpha",
      { versionLabel: "v1", author: "佐藤", role: "director", summary: "初号試写" },
      rate,
    );
    expect(v1Res.ok).toBe(true);
    const v1 = must(v1Res.value, "v1");

    // 重複版番号（大文字小文字トリム正規化）を拒否
    expect(
      reviewVersionStackActions.addVersion(
        "proj_alpha",
        { versionLabel: " V1 ", author: "田中", role: "editor", summary: "" },
        rate,
      ).ok,
    ).toBe(false);

    // 0件時の解決率と2版比較で NaN を漏洩しない
    const v2Res = reviewVersionStackActions.addVersion(
      "proj_alpha",
      { versionLabel: "v2", author: "田中", role: "editor", summary: "色調整済み" },
      rate,
    );
    expect(v2Res.ok).toBe(true);
    const v2 = must(v2Res.value, "v2");

    const emptyDiff = computeVersionCompareDiff(v1, v2, []);
    expect(emptyDiff.baseResolutionLabel).toBe("—");
    expect(emptyDiff.targetResolutionLabel).toBe("—");
    expect(emptyDiff.resolutionDeltaLabel).toBe("—");
    expect(formatSafeMetric(Number.NaN, "%")).toBe("—");

    // v1 に blocker 1件 + major 1件、v2 に blocker 1件を追加
    const nBlockerRes = reviewVersionStackActions.addNote(
      "proj_alpha",
      {
        versionId: v1.id,
        frameIndex: 120,
        author: "鈴木",
        role: "legal",
        category: "legal",
        severity: "blocker",
        assignee: "田中",
        body: "権利表記の確認が必要",
      },
      rate,
    );
    expect(nBlockerRes.ok).toBe(true);
    const nBlocker = must(nBlockerRes.value, "nBlocker");

    const nMinorRes = reviewVersionStackActions.addNote(
      "proj_alpha",
      {
        versionId: v1.id,
        frameIndex: 60,
        author: "高橋",
        role: "audio",
        category: "audio",
        severity: "minor",
        assignee: "高橋",
        body: "環境音を少し上げる",
      },
      rate,
    );
    expect(nMinorRes.ok).toBe(true);
    const nMinor = must(nMinorRes.value, "nMinor");

    // フィルタで minor のみ表示していても、ロック判定は全件から blocker を検出して拒否する
    reviewVersionStackActions.setFilter({ severity: "minor" });
    const historyBeforeRefuse =
      getReviewVersionStackProjectSnapshot("proj_alpha").bucket.past.length;
    expect(
      reviewVersionStackActions.changeVersionApprovalStatus("proj_alpha", v1.id, "approved", rate)
        .ok,
    ).toBe(false);
    expect(
      reviewVersionStackActions.changeVersionApprovalStatus(
        "proj_alpha",
        v1.id,
        "locked_master",
        rate,
      ).ok,
    ).toBe(false);
    // 拒否時は Undo 履歴不変
    expect(getReviewVersionStackProjectSnapshot("proj_alpha").bucket.past.length).toBe(
      historyBeforeRefuse,
    );
    // 別版 v2 は v1 の blocker に巻き込まれない
    expect(
      reviewVersionStackActions.changeVersionApprovalStatus("proj_alpha", v2.id, "approved", rate)
        .ok,
    ).toBe(true);

    // blocker 解決後は approved / locked_master 許可
    expect(
      reviewVersionStackActions.updateNoteStatus("proj_alpha", nBlocker.id, "resolved", rate).ok,
    ).toBe(true);
    expect(
      reviewVersionStackActions.changeVersionApprovalStatus(
        "proj_alpha",
        v1.id,
        "locked_master",
        rate,
      ).ok,
    ).toBe(true);

    // 後発 blocker 再オープン → 強制 needs_changes 差し戻し
    expect(
      reviewVersionStackActions.updateNoteStatus("proj_alpha", nBlocker.id, "open", rate).ok,
    ).toBe(true);
    expect(
      getReviewVersionStackProjectSnapshot("proj_alpha").bucket.versions.find((v) => v.id === v1.id)
        ?.approvalStatus,
    ).toBe("needs_changes");

    // 再度解決→ロック後に minor を blocker へ昇格 → 強制 needs_changes 差し戻し
    expect(
      reviewVersionStackActions.updateNoteStatus("proj_alpha", nBlocker.id, "verified", rate).ok,
    ).toBe(true);
    expect(
      reviewVersionStackActions.changeVersionApprovalStatus(
        "proj_alpha",
        v1.id,
        "locked_master",
        rate,
      ).ok,
    ).toBe(true);
    expect(
      reviewVersionStackActions.updateNoteSeverity("proj_alpha", nMinor.id, "blocker", rate).ok,
    ).toBe(true);
    expect(
      getReviewVersionStackProjectSnapshot("proj_alpha").bucket.versions.find((v) => v.id === v1.id)
        ?.approvalStatus,
    ).toBe("needs_changes");

    // 新規 blocker 追加による v2（approved）の強制差し戻し
    expect(
      reviewVersionStackActions.addNote(
        "proj_alpha",
        {
          versionId: v2.id,
          frameIndex: 10,
          author: "鈴木",
          role: "legal",
          category: "legal",
          severity: "blocker",
          assignee: "田中",
          body: "ロゴ透かし漏れ",
        },
        rate,
      ).ok,
    ).toBe(true);
    expect(
      getReviewVersionStackProjectSnapshot("proj_alpha").bucket.versions.find((v) => v.id === v2.id)
        ?.approvalStatus,
    ).toBe("needs_changes");

    // 2版比較（target - base）
    const snap = getReviewVersionStackProjectSnapshot("proj_alpha").bucket;
    const diff = computeVersionCompareDiff(
      must(
        snap.versions.find((v) => v.id === v1.id),
        "v1 snap",
      ),
      must(
        snap.versions.find((v) => v.id === v2.id),
        "v2 snap",
      ),
      snap.notes,
    );
    expect(diff.totalDelta).toBe(-1); // v2(1) - v1(2)
    expect(diff.baseOpenBlockers).toBe(1);
    expect(diff.targetOpenBlockers).toBe(1);
    expect(diff.openBlockerDelta).toBe(0);
    expect(diff.baseResolutionLabel).toBe("50%");
    expect(diff.targetResolutionLabel).toBe("0%");
    expect(diff.resolutionDeltaLabel).toBe("-50%");

    // 32 版上限（33 版目拒否）
    for (let i = 3; i <= RVS_MAX_VERSIONS; i += 1) {
      expect(
        reviewVersionStackActions.addVersion(
          "proj_alpha",
          { versionLabel: `v${i}`, author: "編集", role: "editor", summary: "" },
          rate,
        ).ok,
      ).toBe(true);
    }
    expect(
      reviewVersionStackActions.addVersion(
        "proj_alpha",
        { versionLabel: "v33", author: "編集", role: "editor", summary: "" },
        rate,
      ).ok,
    ).toBe(false);
  });

  it("S2: 全 7 有理数 FPS 往復一致・29.97/59.94 DF 境界・混在/範囲外拒否・ソート・返信16件/指摘256件上限", () => {
    for (const opt of RVS_SUPPORTED_FPS_OPTIONS) {
      const rate = {
        fps: opt.fps,
        fpsNum: opt.fpsNum,
        fpsDen: opt.fpsDen,
        dropFrameTimecode: opt.dropFrameTimecode,
      };
      const samples =
        opt.key === "29.97DF"
          ? [0, 29, 30, 1798, 1799, 1800, 17982, 17983, 18000]
          : opt.key === "59.94DF"
            ? [0, 59, 60, 3596, 3597, 3598, 3599, 3600, 35964]
            : [0, 1, 23, 24, 59, 1000, 3600];
      for (const f of samples) {
        const tc = formatReviewStackTimecode(f, rate);
        const parsed = parseStrictReviewTimecode(tc, rate);
        expect(parsed.ok, `${opt.key} frame=${f} tc=${tc}`).toBe(true);
        expect(parsed.value, `${opt.key} frame=${f} tc=${tc}`).toBe(f);
      }
    }

    const df2997 = { fps: 30, fpsNum: 30_000, fpsDen: 1_001, dropFrameTimecode: true };
    expect(parseStrictReviewTimecode("00;01;00;00", df2997).ok).toBe(false);
    expect(parseStrictReviewTimecode("00;01;00;01", df2997).ok).toBe(false);
    expect(parseStrictReviewTimecode("00;01;00;02", df2997).ok).toBe(true);
    expect(parseStrictReviewTimecode("00;10;00;00", df2997).ok).toBe(true);
    expect(parseStrictReviewTimecode("00:01;00;00", df2997).ok).toBe(false);
    expect(parseStrictReviewTimecode("00:00:00:00", df2997).ok).toBe(false);

    const df5994 = { fps: 60, fpsNum: 60_000, fpsDen: 1_001, dropFrameTimecode: true };
    expect(parseStrictReviewTimecode("00;01;00;03", df5994).ok).toBe(false);
    expect(parseStrictReviewTimecode("00;01;00;04", df5994).ok).toBe(true);
    expect(parseStrictReviewTimecode("00;10;00;00", df5994).ok).toBe(true);

    const ndf24 = { fps: 24, fpsNum: 24, fpsDen: 1, dropFrameTimecode: false };
    expect(parseStrictReviewTimecode("00:00:00:24", ndf24).ok).toBe(false);
    expect(parseStrictReviewTimecode("00:60:00:00", ndf24).ok).toBe(false);
    expect(parseStrictReviewTimecode("00:00:60:00", ndf24).ok).toBe(false);
    expect(parseStrictReviewTimecode("00;00;00;00", ndf24).ok).toBe(false);

    // 返信上限 16 件 & 指摘上限 256 件
    const v = must(
      reviewVersionStackActions.addVersion(
        "proj_limits",
        { versionLabel: "v1", author: "監督", role: "director", summary: "" },
        ndf24,
      ).value,
      "proj_limits v1",
    );
    const n1 = must(
      reviewVersionStackActions.addNote(
        "proj_limits",
        {
          versionId: v.id,
          frameIndex: 200,
          author: "監督",
          role: "director",
          category: "direction",
          severity: "minor",
          assignee: "編集",
          body: "後半カット",
        },
        ndf24,
      ).value,
      "proj_limits n1",
    );
    for (let i = 1; i <= RVS_MAX_REPLIES_PER_NOTE; i += 1) {
      expect(
        reviewVersionStackActions.addReply(
          "proj_limits",
          n1.id,
          "編集",
          "editor",
          `返信${i}`,
          ndf24,
        ).ok,
      ).toBe(true);
    }
    expect(
      reviewVersionStackActions.addReply("proj_limits", n1.id, "編集", "editor", "17件目", ndf24)
        .ok,
    ).toBe(false);

    // 2 件目を先頭フレームに登録してタイムコードソート確認
    reviewVersionStackActions.addNote(
      "proj_limits",
      {
        versionId: v.id,
        frameIndex: 10,
        author: "音響",
        role: "audio",
        category: "audio",
        severity: "major",
        assignee: "音響",
        body: "冒頭ノイズ",
      },
      ndf24,
    );
    const sorted = filterReviewNotes(
      getReviewVersionStackProjectSnapshot("proj_limits").bucket.notes,
      { versionId: "all", status: "all", severity: "all", role: "all" },
    );
    expect(sorted.map((n) => n.frameIndex)).toEqual([10, 200]);

    // 作品単位上限 256 件（テスト高速化のため専用プロジェクトで検証）
    const pv = must(
      reviewVersionStackActions.addVersion(
        "proj_256",
        { versionLabel: "v1", author: "監督", role: "director", summary: "" },
        ndf24,
      ).value,
      "proj_256 v1",
    );
    for (let i = 1; i <= RVS_MAX_NOTES; i += 1) {
      const res = reviewVersionStackActions.addNote(
        "proj_256",
        {
          versionId: pv.id,
          frameIndex: i,
          author: "監督",
          role: "director",
          category: "qc",
          severity: "minor",
          assignee: "編集",
          body: `指摘${i}`,
        },
        ndf24,
      );
      expect(res.ok, `note ${i}: ${res.error ?? ""}`).toBe(true);
    }
    expect(
      reviewVersionStackActions.addNote(
        "proj_256",
        {
          versionId: pv.id,
          frameIndex: 999,
          author: "監督",
          role: "director",
          category: "qc",
          severity: "minor",
          assignee: "編集",
          body: "257件目",
        },
        ndf24,
      ).ok,
    ).toBe(false);
  });

  it("S3: 作品分離・汚染キー固定キャッシュ・SSR安全・50段Undo/Redo・3点ロールバック・__quarantined保持", () => {
    const rate = { fps: 30, fpsNum: 30, fpsDen: 1, dropFrameTimecode: false };

    // 汚染キー projectId でも固定キャッシュ参照を返して useSyncExternalStore 無限ループを防止
    const pSnap1 = getReviewVersionStackProjectSnapshot("__proto__");
    const pSnap2 = getReviewVersionStackProjectSnapshot("__proto__");
    expect(pSnap1).toBe(pSnap2);
    expect(pSnap1.bucket.versions).toHaveLength(0);
    expect(
      reviewVersionStackActions.addVersion(
        "constructor",
        { versionLabel: "x", author: "a", role: "director", summary: "" },
        rate,
      ).ok,
    ).toBe(false);

    // 既定 projectId 省略/null/空白は同一バケットへ正規化
    reviewVersionStackActions.addVersion(
      null,
      { versionLabel: "v1", author: "監督", role: "director", summary: "" },
      rate,
    );
    expect(getReviewVersionStackProjectSnapshot("   ").bucket.versions).toHaveLength(1);
    expect(getReviewVersionStackProjectSnapshot(undefined).bucket.versions).toHaveLength(1);
    expect(getReviewVersionStackProjectSnapshot("other_proj").bucket.versions).toHaveLength(0);

    // 3点ロールバック（書き込み失敗 & 読み戻し不一致）
    const beforeStorage = storage.rawGet(RVS_STORAGE_KEY);
    storage.failSetItem = true;
    const failWrite = reviewVersionStackActions.addVersion(
      null,
      { versionLabel: "v2", author: "監督", role: "director", summary: "" },
      rate,
    );
    expect(failWrite.ok).toBe(false);
    expect(getReviewVersionStackProjectSnapshot(null).bucket.versions).toHaveLength(1);
    expect(storage.rawGet(RVS_STORAGE_KEY)).toBe(beforeStorage);
    storage.failSetItem = false;

    storage.corruptReadBack = true;
    const failReadBack = reviewVersionStackActions.addVersion(
      null,
      { versionLabel: "v2", author: "監督", role: "director", summary: "" },
      rate,
    );
    expect(failReadBack.ok).toBe(false);
    expect(getReviewVersionStackProjectSnapshot(null).bucket.versions).toHaveLength(1);
    storage.corruptReadBack = false;

    // 50段 Undo/Redo 上限（51段追加→最古破棄）
    const uv = must(
      reviewVersionStackActions.addVersion(
        "proj_undo",
        { versionLabel: "v1", author: "監督", role: "director", summary: "" },
        rate,
      ).value,
      "proj_undo v1",
    );
    for (let i = 1; i <= 51; i += 1) {
      reviewVersionStackActions.addNote(
        "proj_undo",
        {
          versionId: uv.id,
          frameIndex: i,
          author: "監督",
          role: "director",
          category: "qc",
          severity: "minor",
          assignee: "編集",
          body: `u${i}`,
        },
        rate,
      );
    }
    expect(getReviewVersionStackProjectSnapshot("proj_undo").bucket.past.length).toBe(50);
    expect(reviewVersionStackActions.undo("proj_undo", rate).ok).toBe(true);
    expect(getReviewVersionStackProjectSnapshot("proj_undo").bucket.notes).toHaveLength(50);
    expect(reviewVersionStackActions.redo("proj_undo", rate).ok).toBe(true);
    expect(getReviewVersionStackProjectSnapshot("proj_undo").bucket.notes).toHaveLength(51);

    // 作品単位隔離: 1作品だけ破損していても他作品は健全に読み書き＆隔離マーカー維持
    const validPack = JSON.parse(exportReviewVersionStackJson([uv], [], rate));
    reviewVersionStackActions.resetAllForTesting();
    const corruptStore = new MemoryStorage();
    corruptStore.rawSet(
      RVS_STORAGE_KEY,
      JSON.stringify({
        schema: RVS_STORAGE_SCHEMA,
        projects: {
          healthy: validPack,
          broken_proj: { schema: "broken.v0", invalid: true },
        },
      }),
    );
    reviewVersionStackActions.setStorageForTesting(corruptStore);
    reviewVersionStackActions.hydrate();
    expect(getReviewVersionStackStoreSnapshot().quarantinedProjectKeys).toEqual(["broken_proj"]);
    expect(getReviewVersionStackProjectSnapshot("healthy").bucket.versions).toHaveLength(1);
    expect(
      reviewVersionStackActions.addVersion(
        "healthy",
        { versionLabel: "v2", author: "編集", role: "editor", summary: "" },
        rate,
      ).ok,
    ).toBe(true);
    const persisted = JSON.parse(must(corruptStore.rawGet(RVS_STORAGE_KEY), "persisted raw"));
    expect(persisted.projects.broken_proj.__quarantined).toBe(true);

    // トップレベル破損時は生データを上書き消去せず保持
    reviewVersionStackActions.resetAllForTesting();
    const topCorruptStore = new MemoryStorage();
    topCorruptStore.rawSet(RVS_STORAGE_KEY, "{CORRUPT_RAW");
    reviewVersionStackActions.setStorageForTesting(topCorruptStore);
    reviewVersionStackActions.hydrate();
    expect(getReviewVersionStackStoreSnapshot().topLevelCorrupt).toBe(true);
    expect(
      reviewVersionStackActions.addVersion(
        "any",
        { versionLabel: "v1", author: "監督", role: "director", summary: "" },
        rate,
      ).ok,
    ).toBe(false);
    expect(topCorruptStore.rawGet(RVS_STORAGE_KEY)).toBe("{CORRUPT_RAW");
    expect(topCorruptStore.removeCalls).toHaveLength(0);

    // getItem 例外時も removeItem しない
    reviewVersionStackActions.resetAllForTesting();
    const failingGetStore = new MemoryStorage();
    failingGetStore.failGetItem = true;
    reviewVersionStackActions.setStorageForTesting(failingGetStore);
    reviewVersionStackActions.hydrate();
    expect(getReviewVersionStackStoreSnapshot().topLevelCorrupt).toBe(true);
    expect(failingGetStore.removeCalls).toHaveLength(0);

    // SSR 安全（storage === null でも例外なく動作し、hydrated === false のまま）
    reviewVersionStackActions.resetAllForTesting();
    reviewVersionStackActions.setStorageForTesting(null);
    reviewVersionStackActions.hydrate();
    expect(getReviewVersionStackStoreSnapshot().hydrated).toBe(false);
    expect(
      reviewVersionStackActions.addVersion(
        "ssr_proj",
        { versionLabel: "v1", author: "監督", role: "director", summary: "" },
        rate,
      ).ok,
    ).toBe(true);
  });

  it("S4: 厳格 JSON スキャン（上限分離・深さ16/17・重複復号キー・サロゲート・矛盾パック）・CSV/MD/EDL 防御", () => {
    // 深さ 16 受理 / 17 拒否
    const depth16 = `${"[".repeat(RVS_MAX_JSON_DEPTH)}${"]".repeat(RVS_MAX_JSON_DEPTH)}`;
    const depth17 = `${"[".repeat(RVS_MAX_JSON_DEPTH + 1)}${"]".repeat(RVS_MAX_JSON_DEPTH + 1)}`;
    expect(scanStrictJsonText(depth16, SINGLE_PACK_JSON_LIMITS).ok).toBe(true);
    expect(scanStrictJsonText(depth17, SINGLE_PACK_JSON_LIMITS).ok).toBe(false);

    // 単一パック 10,000 ノード超拒否 / 合算ストレージ 100,000 ノード枠は受理
    const arr10000 = `[${Array(10_000).fill("0").join(",")}]`;
    expect(scanStrictJsonText(arr10000, SINGLE_PACK_JSON_LIMITS).ok).toBe(false); // 1 array + 10000 nums = 10001
    expect(scanStrictJsonText(arr10000, AGGREGATE_STORAGE_JSON_LIMITS).ok).toBe(true);
    const arr9999 = `[${Array(RVS_MAX_JSON_NODES - 1)
      .fill("0")
      .join(",")}]`;
    expect(scanStrictJsonText(arr9999, SINGLE_PACK_JSON_LIMITS).ok).toBe(true);

    // 末尾文字・重複復号キー・汚染キー・制御文字・孤立サロゲート・非有限数拒否・絵文字ペア受理
    expect(scanStrictJsonText('{"a":1} trailing').ok).toBe(false);
    expect(scanStrictJsonText('{"a":1,"\\u0061":2}').ok).toBe(false);
    expect(scanStrictJsonText('{"\\u005f\\u005fproto\\u005f\\u005f":{}}').ok).toBe(false);
    expect(scanStrictJsonText('{"a":"bad\u0007"}').ok).toBe(false);
    expect(scanStrictJsonText('{"a":"bad\u007f"}').ok).toBe(false);
    expect(scanStrictJsonText('{"a":"\\uD800"}').ok).toBe(false);
    expect(scanStrictJsonText('{"a":"\\uDC00\\uD800"}').ok).toBe(false);
    expect(scanStrictJsonText('{"a":"\\uD83D\\uDE00"}').ok).toBe(true); // valid emoji surrogate pair
    expect(scanStrictJsonText('{"n":1e400}').ok).toBe(false);

    // 矛盾パック拒否（locked_master + 未解決 blocker）
    const badPack = JSON.stringify({
      schema: RVS_PACK_SCHEMA,
      exportedAt: "2026-12-24T00:00:00.000Z",
      fps: 30,
      fpsNum: 30,
      fpsDen: 1,
      dropFrameTimecode: false,
      versions: [
        {
          id: "rv_1",
          versionLabel: "v1",
          author: "監督",
          role: "director",
          summary: "",
          approvalStatus: "locked_master",
          createdAt: "2026-12-24T00:00:00.000Z",
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
      ],
      notes: [
        {
          id: "rn_1",
          versionId: "rv_1",
          frameIndex: 0,
          author: "法務",
          role: "legal",
          category: "legal",
          severity: "blocker",
          assignee: "編集",
          status: "open",
          body: "未解決重大",
          replies: [],
          createdAt: "2026-12-24T00:00:00.000Z",
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
      ],
    });
    expect(parseAndValidateReviewStackPack(badPack).ok).toBe(false);

    // 別指摘間の重複返信 ID 拒否
    const dupReplyAcrossNotesPack = JSON.stringify({
      schema: RVS_PACK_SCHEMA,
      exportedAt: "2026-12-24T00:00:00.000Z",
      fps: 30,
      fpsNum: 30,
      fpsDen: 1,
      dropFrameTimecode: false,
      versions: [
        {
          id: "rv_1",
          versionLabel: "v1",
          author: "監督",
          role: "director",
          summary: "",
          approvalStatus: "in_review",
          createdAt: "2026-12-24T00:00:00.000Z",
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
      ],
      notes: [
        {
          id: "rn_1",
          versionId: "rv_1",
          frameIndex: 0,
          author: "監督",
          role: "director",
          category: "direction",
          severity: "minor",
          assignee: "編集",
          status: "open",
          body: "指摘1",
          replies: [
            {
              id: "rr_dup",
              author: "編集",
              role: "editor",
              body: "返信1",
              createdAt: "2026-12-24T00:00:00.000Z",
            },
          ],
          createdAt: "2026-12-24T00:00:00.000Z",
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
        {
          id: "rn_2",
          versionId: "rv_1",
          frameIndex: 10,
          author: "音響",
          role: "audio",
          category: "audio",
          severity: "minor",
          assignee: "音響",
          status: "open",
          body: "指摘2",
          replies: [
            {
              id: "rr_dup",
              author: "音響",
              role: "audio",
              body: "返信2",
              createdAt: "2026-12-24T00:00:00.000Z",
            },
          ],
          createdAt: "2026-12-24T00:00:00.000Z",
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
      ],
    });
    expect(parseAndValidateReviewStackPack(dupReplyAcrossNotesPack).ok).toBe(false);

    // ローカルパス除去（http/https URL・通常文 v1.0 / 1/2・拡張子なし file:/// 後続文を誤削除しない）
    const redacted = redactLocalPathsSafe(
      "参照 https://example.com/review http://example.org/a file:///Users/alice/cut.mov file://server/share/b.mp4 file:///確認事項 v1.0 速度 1/2 /Users/bob/secret.png C:\\Users\\eve\\clip.mov",
    );
    expect(redacted).toContain("https://example.com/review");
    expect(redacted).toContain("http://example.org/a");
    expect(redacted).toContain("file:///確認事項");
    expect(redacted).toContain("v1.0");
    expect(redacted).toContain("1/2");
    expect(redacted).not.toContain("/Users/alice/cut.mov");
    expect(redacted).not.toContain("file://server/share/b.mp4");
    expect(redacted).not.toContain("/Users/bob/secret.png");
    expect(redacted).not.toContain("C:\\Users\\eve\\clip.mov");

    // busy 中の importPackJson 拒否
    reviewVersionStackActions.setBusy(true);
    expect(reviewVersionStackActions.importPackJson("busy_proj", badPack, "replace").ok).toBe(
      false,
    );
    reviewVersionStackActions.setBusy(false);

    // 隔離作品への undo / redo 拒否
    reviewVersionStackActions.resetAllForTesting();
    const qStore = new MemoryStorage();
    qStore.rawSet(
      RVS_STORAGE_KEY,
      JSON.stringify({
        schema: RVS_STORAGE_SCHEMA,
        projects: {
          q_proj: { schema: "broken.v0", invalid: true },
        },
      }),
    );
    reviewVersionStackActions.setStorageForTesting(qStore);
    reviewVersionStackActions.hydrate();
    expect(reviewVersionStackActions.undo("q_proj").ok).toBe(false);
    expect(reviewVersionStackActions.redo("q_proj").ok).toBe(false);
    reviewVersionStackActions.resetAllForTesting();
    reviewVersionStackActions.setStorageForTesting(storage);

    // CSV 数式防御 & 単一 BOM
    expect(escapeCsvCellSafe("\u3000=SUM(A1:A2)")).toBe("'\u3000=SUM(A1:A2)");
    expect(escapeCsvCellSafe("\u00A0+cmd")).toBe("'\u00A0+cmd");
    expect(escapeCsvCellSafe("\uFEFF@evil")).toBe("'\uFEFF@evil");
    expect(escapeCsvCellSafe("\t123")).toBe("'\t123");
    expect(escapeCsvCellSafe("\r=1")).toBe('"\'\r=1"');
    expect(escapeCsvCellSafe("-3.5")).toBe("-3.5");

    // Markdown BOM 混入スキーム遮断 & 単一パスエスケープ
    const mdCell = escapeMarkdownCellSafe("ja\uFEFFvascript:alert(1) <script>a|b</script>\nline2");
    expect(mdCell).toContain("[危険スキーム遮断]:");
    expect(mdCell).not.toContain("<script>");
    expect(mdCell).toContain("&lt;script&gt;");
    expect(mdCell).not.toContain("&amp;lt;");
    expect(mdCell).toContain("\\|");
    expect(mdCell).not.toContain("\n");

    const dfRate = { fps: 30, fpsNum: 30_000, fpsDen: 1_001, dropFrameTimecode: true };
    const csvOut = exportReviewVersionStackCsv([], [], dfRate);
    expect(csvOut.startsWith(RVS_CSV_BOM)).toBe(true);
    expect(csvOut.slice(1).startsWith(RVS_CSV_BOM)).toBe(false);

    const mdOut = exportReviewVersionStackMarkdown([], [], dfRate);
    expect(mdOut).not.toContain("NaN");

    // EDL ヘッダと改行平坦化（行注入防止）
    const edlOut = exportReviewVersionStackEdl(
      [
        {
          id: "rv_1",
          versionLabel: "v1\n* INJECTED",
          author: "監督",
          role: "director",
          summary: "",
          approvalStatus: "in_review",
          createdAt: "2026-12-24T00:00:00.000Z",
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
      ],
      [
        {
          id: "rn_1",
          versionId: "rv_1",
          frameIndex: 1800,
          author: "監督",
          role: "director",
          category: "direction",
          severity: "blocker",
          assignee: "編集",
          status: "open",
          body: "行1\n* FROM CLIP NAME: EVIL",
          replies: [],
          createdAt: "2026-12-24T00:00:00.000Z",
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
      ],
      dfRate,
    );
    expect(edlOut).toContain("FCM: DROP FRAME");
    expect(edlOut.split("\n").filter((l) => l.startsWith("* FROM CLIP NAME:")).length).toBe(1);
    expect(edlOut).not.toContain("\n* INJECTED");
  });

  it("S5: 実 DOM (MiniDoc + React 19 createRoot + StrictMode) で LIFO Escape・単一アラート・確認モーダル・FileReader・blob:・キーボード防御を検証", () => {
    const env = installMiniDom();
    const container = env.doc.createElement("div");
    env.doc.body.appendChild(container);
    let root: Root | null = null;
    const rate = { fps: 30, fpsNum: 30, fpsDen: 1, dropFrameTimecode: false };
    const onSeek = vi.fn();

    try {
      // 1. StrictMode + 破損連続 2 回読取でも role="alert" はパネル内最大 1 個
      storage.rawSet(RVS_STORAGE_KEY, "{BROKEN_1");
      reviewVersionStackActions.hydrate();
      reviewVersionStackActions.hydrate();
      frameReviewStoreActions.setError("注釈側エラー同時発生");

      act(() => {
        root = createRoot(container as unknown as Element);
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(FrameReviewAnnotationsPanel, {
              open: true,
              layout: "overlay",
              projectId: "dom_proj",
              currentFrame: 42,
              rate,
              exportWidth: 1920,
              exportHeight: 1080,
              getMediaSource: () => null,
              onSeekToFrame: onSeek,
              onClose: () => {},
            }),
          ),
        );
      });

      expect(env.doc.querySelectorAll('[role="alert"]').length).toBe(1);
      // 版・承認タブへ切り替えても両ストア同時エラーで role="alert" は最大 1 個
      const versionTab = must(
        env.doc.querySelector('[data-testid="review-tab-versions"]'),
        "review-tab-versions",
      );
      act(() => {
        versionTab.click();
      });
      expect(env.doc.querySelectorAll('[role="alert"]').length).toBe(1);
      act(() => {
        root?.unmount();
      });
      root = null;
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // 2. 正常ストレージで ReviewVersionStackPanel を StrictMode マウント
      reviewVersionStackActions.resetAllForTesting();
      const freshStorage = new MemoryStorage();
      reviewVersionStackActions.setStorageForTesting(freshStorage);
      let panelClosed = 0;

      const renderStack = (open: boolean, parentTick = 0) => {
        act(() => {
          root = root ?? createRoot(container as unknown as Element);
          root.render(
            createElement(
              StrictMode,
              null,
              createElement(ReviewVersionStackPanel, {
                open,
                projectId: `dom_p2`,
                currentFrame: 30 + parentTick,
                rate,
                onSeekToFrame: onSeek,
                fileReaderFactory: () => new FakeFileReader() as unknown as FileReader,
              }),
            ),
          );
        });
      };
      renderStack(true, 0);

      // 新規版フォームを開き、IME/Ctrl+S/Alt+1 が遮断されず Escape LIFO で閉じる
      act(() => {
        must(env.doc.querySelector('[data-testid="rvs-version-add-toggle"]'), "add-toggle").click();
      });
      expect(env.doc.querySelector('[data-testid="rvs-version-form"]')).not.toBeNull();
      const labelInput = must(
        env.doc.querySelector('[data-testid="rvs-version-label-input"]'),
        "label-input",
      );
      act(() => {
        setReactInputValue(labelInput, "v1 初号");
      });
      // IME 変換中 Enter や repeat / Alt+1 / Ctrl+S では誤確定・遮断しない
      expect(
        fireReactKeyDown(labelInput, { key: "Enter", ctrlKey: true, isComposing: true })
          .defaultPrevented,
      ).toBe(false);
      expect(
        fireReactKeyDown(labelInput, { key: "Enter", ctrlKey: true, repeat: true })
          .defaultPrevented,
      ).toBe(false);
      expect(fireReactKeyDown(labelInput, { key: "s", ctrlKey: true }).defaultPrevented).toBe(
        false,
      );
      expect(fireReactKeyDown(labelInput, { key: "1", altKey: true }).defaultPrevented).toBe(false);

      // 登録実行
      act(() => {
        must(env.doc.querySelector('[data-testid="rvs-version-submit"]'), "version-submit").click();
      });
      expect(getReviewVersionStackProjectSnapshot("dom_p2").bucket.versions).toHaveLength(1);

      // 削除確認モーダル: Cancel 不変 → Confirm 連打安全
      const verId = getReviewVersionStackProjectSnapshot("dom_p2").bucket.versions[0].id;
      act(() => {
        must(
          env.doc.querySelector(`[data-testid="rvs-version-delete-${verId}"]`),
          "version-delete",
        ).click();
      });
      expect(env.doc.querySelector('[data-testid="rvs-confirm-modal"]')).not.toBeNull();
      // Escape でモーダルだけ閉じる
      act(() => {
        invokeTopModalEscapeHandler();
      });
      expect(env.doc.querySelector('[data-testid="rvs-confirm-modal"]')).toBeNull();
      expect(getReviewVersionStackProjectSnapshot("dom_p2").bucket.versions).toHaveLength(1);

      // Cancel ボタンでも不変
      act(() => {
        must(
          env.doc.querySelector(`[data-testid="rvs-version-delete-${verId}"]`),
          "version-delete-2",
        ).click();
      });
      act(() => {
        must(env.doc.querySelector('[data-testid="rvs-confirm-cancel"]'), "confirm-cancel").click();
      });
      expect(getReviewVersionStackProjectSnapshot("dom_p2").bucket.versions).toHaveLength(1);

      // Confirm 連打安全（同一モーダルで同期 2 回クリックしても二重削除・誤エラーなし・Undo 履歴 +1 のみ）
      reviewVersionStackActions.setFilter({ versionId: verId });
      const pastBeforeDelete = getReviewVersionStackProjectSnapshot("dom_p2").bucket.past.length;
      act(() => {
        must(
          env.doc.querySelector(`[data-testid="rvs-version-delete-${verId}"]`),
          "version-delete-3",
        ).click();
      });
      const confirmBtn = must(
        env.doc.querySelector('[data-testid="rvs-confirm-ok"]'),
        "confirm-ok",
      );
      // Native button keyguard: repeat/IME prevented on Enter
      expect(fireReactKeyDown(confirmBtn, { key: "Enter", repeat: true }).defaultPrevented).toBe(
        true,
      );
      expect(
        fireReactKeyDown(confirmBtn, { key: "Enter", isComposing: true }).defaultPrevented,
      ).toBe(true);
      act(() => {
        confirmBtn.click();
        confirmBtn.click();
      });
      expect(getReviewVersionStackProjectSnapshot("dom_p2").bucket.versions).toHaveLength(0);
      expect(getReviewVersionStackProjectSnapshot("dom_p2").bucket.past.length).toBe(
        pastBeforeDelete + 1,
      );
      expect(env.doc.querySelector('[data-testid="rvs-error-alert"]')).toBeNull();
      // 削除された版の孤立フィルタが "all" へ戻っていること
      expect(getReviewVersionStackStoreSnapshot().filter.versionId).toBe("all");

      // FileReader 境界: 1,048,577 拒否 / 空ファイル拒否 / 1,048,576 受理 / 競合 abort & 遅着無視 / 外部 onabort 通知
      act(() => {
        must(env.doc.querySelector('[data-testid="rvs-import-toggle"]'), "import-toggle").click();
      });
      const fileInput = must(
        env.doc.querySelector('[data-testid="rvs-import-file-input"]'),
        "file-input",
      );

      act(() => {
        fireReactFileChange(fileInput, { name: "too-big.json", size: RVS_MAX_IMPORT_BYTES + 1 });
      });
      expect(FakeFileReader.instances).toHaveLength(0);
      expect(env.doc.querySelector('[data-testid="rvs-error-alert"]')?.textContent).toContain(
        "上限",
      );

      act(() => {
        fireReactFileChange(fileInput, { name: "empty.json", size: 0 });
      });
      expect(FakeFileReader.instances).toHaveLength(0);

      // 1,048,576 ちょうどは readAsText が呼ばれる & 競合読込で先発が abort される
      act(() => {
        fireReactFileChange(fileInput, { name: "first.json", size: RVS_MAX_IMPORT_BYTES });
      });
      expect(FakeFileReader.instances).toHaveLength(1);
      const r1 = FakeFileReader.instances[0];
      act(() => {
        fireReactFileChange(fileInput, { name: "second.json", size: 64 });
      });
      expect(r1.aborted).toBe(true);
      const r2 = FakeFileReader.instances[1];
      // 遅着 r1.onload は無視される
      act(() => {
        r1.triggerLoad('{"stale":true}');
      });
      expect(
        (env.doc.querySelector('[data-testid="rvs-import-textarea"]') as MiniElement).value,
      ).toBe("");
      // 空文字エラー
      act(() => {
        r2.triggerLoad("   ");
      });
      expect(env.doc.querySelector('[data-testid="rvs-error-alert"]')?.textContent).toContain("空");
      // 外部要因 onabort 通知
      act(() => {
        fireReactFileChange(fileInput, { name: "third.json", size: 32 });
      });
      const r3 = FakeFileReader.instances[2];
      act(() => {
        r3.triggerExternalAbort();
      });
      expect(env.doc.querySelector('[data-testid="rvs-error-alert"]')?.textContent).toContain(
        "中断",
      );

      // blob: anchor.click() 例外時も try/finally で removeChild & revokeObjectURL 実行、かつエラー通知が出て成功通知で握り潰されない
      env.doc.throwOnAnchorClick = true;
      act(() => {
        must(env.doc.querySelector('[data-testid="rvs-export-csv"]'), "export-csv").click();
      });
      expect(env.createdUrls.length).toBeGreaterThan(0);
      expect(env.revokedUrls.length).toBe(env.createdUrls.length);
      expect(
        env.doc.body.childNodes.filter((n) => n instanceof MiniElement && n.tagName === "A"),
      ).toHaveLength(0);
      expect(env.doc.querySelector('[data-testid="rvs-error-alert"]')).not.toBeNull();
      expect(env.doc.querySelector('[data-testid="rvs-notice"]')).toBeNull();

      // 作品切替でエラーと versionId フィルタがリセットされること
      reviewVersionStackActions.setFilter({ versionId: "stale_ver_id" });
      act(() => {
        root?.render(
          createElement(
            StrictMode,
            null,
            createElement(ReviewVersionStackPanel, {
              open: true,
              projectId: "dom_p3_switched",
              currentFrame: 0,
              rate,
              onSeekToFrame: onSeek,
            }),
          ),
        );
      });
      expect(getReviewVersionStackStoreSnapshot().errorMessage).toBeNull();
      expect(getReviewVersionStackStoreSnapshot().filter.versionId).toBe("all");

      // 折りたたみ閉鎖・アンマウント後に Escape ハンドラ残留ゼロ
      env.doc.throwOnAnchorClick = false;
      renderStack(false, 1);
      expect(hasActiveModalEscapeHandler()).toBe(false);
      act(() => {
        root?.unmount();
      });
      expect(panelClosed).toBe(0);
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // 親再レンダーでもオーバーレイ LIFO Escape 順序が壊れないこと
      root = null;
      const overlayRoot = createRoot(container as unknown as Element);
      const renderOverlay = (tick: number) => {
        act(() => {
          overlayRoot.render(
            createElement(
              StrictMode,
              null,
              createElement(FrameReviewAnnotationsPanel, {
                open: true,
                layout: "overlay",
                projectId: "dom_p2",
                currentFrame: tick,
                rate,
                exportWidth: 1920,
                exportHeight: 1080,
                getMediaSource: () => null,
                onSeekToFrame: onSeek,
                onClose: () => {
                  panelClosed += 1;
                },
              }),
            ),
          );
        });
      };
      renderOverlay(1);
      act(() => {
        must(env.doc.querySelector('[data-testid="review-tab-versions"]'), "tab-versions").click();
      });
      act(() => {
        must(
          env.doc.querySelector('[data-testid="rvs-version-add-toggle"]'),
          "add-toggle-2",
        ).click();
      });
      // 親が再レンダー（新しい inline onClose）しても Escape はまず内側フォームを閉じる！
      renderOverlay(2);
      act(() => {
        invokeTopModalEscapeHandler();
      });
      expect(panelClosed).toBe(0);
      expect(env.doc.querySelector('[data-testid="rvs-version-form"]')).toBeNull();
      act(() => {
        invokeTopModalEscapeHandler();
      });
      expect(panelClosed).toBe(1);
      act(() => {
        overlayRoot.unmount();
      });
      expect(hasActiveModalEscapeHandler()).toBe(false);
    } finally {
      env.cleanup();
    }
  });

  it("静的テーマ規約検査: ReviewVersionStackPanel / FrameReviewAnnotationsPanel の定義済み CSS 変数準拠", () => {
    const themeCss = fs.readFileSync(path.resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    const definedVars = new Set(themeCss.match(/--[a-z0-9-]+/g) ?? []);
    const files = [
      "src/features/review/ReviewVersionStackPanel.tsx",
      "src/features/review/FrameReviewAnnotationsPanel.tsx",
    ];
    for (const rel of files) {
      const code = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(code, `${rel} must not contain rgba(`).not.toContain("rgba(");
      expect(code, `${rel} must not contain raw hex`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(code, `${rel} must not contain <10px font`).not.toMatch(
        /text-\[(?:[0-9](?:\.\d+)?)px\]/,
      );
      expect(code, `${rel} must not contain disabled:opacity-`).not.toContain("disabled:opacity-");
      const usedVars = code.match(/var\((--[a-z0-9-]+)\)/g) ?? [];
      for (const expr of usedVars) {
        const name = expr.slice(4, -1);
        expect(definedVars.has(name), `${rel} uses undefined CSS var ${name}`).toBe(true);
      }
    }

    // SSR smoke check
    const html = renderToStaticMarkup(
      createElement(ReviewVersionStackPanel, {
        open: true,
        projectId: "ssr_smoke",
        currentFrame: 0,
        rate: { fps: 30, fpsNum: 30, fpsDen: 1, dropFrameTimecode: false },
        onSeekToFrame: () => {},
      }),
    );
    expect(html).toContain('data-testid="review-version-stack-panel"');
    expect(evaluateApprovalGate("none", []).resolutionPercentLabel).toBe("—");
  });
});
