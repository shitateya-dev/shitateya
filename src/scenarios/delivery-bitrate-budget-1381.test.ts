import { readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { DeliveryBitrateBudgetStudioPanel } from "../features/topbar/DeliveryBitrateBudgetStudioPanel";
import {
  createDefaultDbbConfig,
  createSampleDbbConfig,
  DBB_CSV_BOM,
  DBB_MAX_PACK_BYTES,
  DBB_MAX_STORAGE_BYTES,
  DBB_PACK_SCHEMA,
  DBB_PACK_VERSION,
  DBB_QUARANTINE_SCHEMA,
  DBB_QUARANTINE_VERSION,
  DBB_STORAGE_SCHEMA,
  DBB_STORAGE_VERSION,
  DBB_UNDO_LIMIT,
  type DbbConfig,
  encodeProjectScopeKey,
  escapeDbbCsvCell,
  evaluateDeliveryBitrateBudget,
  exportDeliveryBitrateBudgetCsv,
  exportDeliveryBitrateBudgetJson,
  exportDeliveryBitrateBudgetMarkdown,
  exportDeliveryBudgetComparisonSvg,
  exportDeliveryQualityLoudnessSvg,
  importDeliveryBitrateBudgetJson,
  neutralizeMarkdownText,
  scanStrictJsonText,
  stripLocalPathsPreservingUrls,
  validateDbbConfig,
  validateDbbLabel,
} from "../features/topbar/deliveryBitrateBudgetEngine";
import {
  DBB_QUARANTINE_STORAGE_KEY,
  DBB_STORAGE_KEY,
  deliveryBitrateBudgetActions,
  getDbbProjectSnapshot,
} from "../features/topbar/deliveryBitrateBudgetStore";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

// ============================================================
// Zero-dependency MiniDoc / MiniElement harness for React 19 createRoot + StrictMode
// ============================================================

function getReactProps(el: MiniElement): Record<string, unknown> {
  const rec = el as unknown as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    if (k.startsWith("__reactProps$")) {
      const v = rec[k];
      if (v && typeof v === "object") return v as Record<string, unknown>;
    }
  }
  return {};
}

class MiniNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: MiniDoc | null;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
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
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
  }
  get isConnected(): boolean {
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur === this.ownerDocument?.body || cur === this.ownerDocument?.documentElement) {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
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
  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(new MiniText(String(v), this.ownerDocument));
    }
  }
  addEventListener(_t: string, _f: (e: unknown) => void) {}
  removeEventListener(_t: string, _f: (e: unknown) => void) {}
  contains(node: MiniNode | null): boolean {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(text: string, ownerDocument: MiniDoc) {
    super(3, "#text", ownerDocument);
    this.data = text;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(v: string) {
    this.data = String(v);
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = String(v);
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  defaultValue = "";
  checked = false;
  disabled = false;
  type = "";
  name = "";
  href = "";
  download = "";
  selected = false;
  files: unknown[] | null = null;
  onclickCount = 0;
  listeners = new Map<string, Array<(e: unknown) => void>>();
  constructor(tagName: string, ownerDocument: MiniDoc, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = ns.includes("svg") ? tagName : tagName.toUpperCase();
    this.namespaceURI = ns;
  }
  get localName(): string {
    return this.tagName.toLowerCase();
  }
  get options(): MiniElement[] {
    return this.findAll((el) => el.localName === "option");
  }
  get className(): string {
    return this.attrs.get("class") ?? "";
  }
  set className(v: string) {
    this.attrs.set("class", String(v));
  }
  setAttribute(name: string, val: string) {
    const s = String(val);
    this.attrs.set(name, s);
    if (name === "value") this.value = s;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
    if (name === "type") this.type = s;
    if (name === "href") this.href = s;
    if (name === "download") this.download = s;
  }
  setAttributeNS(_ns: string | null, name: string, val: string) {
    this.setAttribute(name, val);
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (e: unknown) => void) {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  click() {
    this.onclickCount += 1;
    if (this.ownerDocument) {
      this.ownerDocument.lastClickedAnchor = this;
    }
    const props = getReactProps(this);
    if (typeof props.onClick === "function" && !this.disabled) {
      (props.onClick as (e: unknown) => void)({
        type: "click",
        target: this,
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {},
      });
    }
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  findAll(pred: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      if (node instanceof MiniElement) {
        if (pred(node)) out.push(node);
      }
      for (const ch of node.childNodes) walk(ch);
    };
    walk(this);
    return out;
  }
  findByTestId(id: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
}

class MiniDoc {
  nodeType = 9;
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  lastClickedAnchor: MiniElement | null = null;
  listeners = new Map<string, Array<(e: unknown) => void>>();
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
  createEvent() {
    return { initEvent() {} };
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (e: unknown) => void) {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  contains(node: MiniNode | null): boolean {
    return this.documentElement.contains(node);
  }
  querySelector(sel: string): MiniElement | null {
    if (sel.startsWith('[data-testid="') && sel.endsWith('"]')) {
      return this.body.findByTestId(sel.slice(14, -2));
    }
    return null;
  }
}

function createMockStorage() {
  const data = new Map<string, string>();
  let setCalls = 0;
  let removeCalls = 0;
  let failGet = false;
  let failSetCount = 0;
  let silentCorruptSetCount = 0;
  const storage: Storage = {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      if (failGet) throw new Error("getItem failed");
      return data.has(key) ? (data.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      removeCalls += 1;
      data.delete(key);
    },
    setItem(key: string, value: string) {
      setCalls += 1;
      if (failSetCount > 0) {
        failSetCount -= 1;
        throw new Error("QuotaExceededError");
      }
      if (silentCorruptSetCount > 0) {
        silentCorruptSetCount -= 1;
        data.set(key, `${value}__corrupt`);
        return;
      }
      data.set(key, value);
    },
  };
  return {
    storage,
    data,
    getSetCalls: () => setCalls,
    getRemoveCalls: () => removeCalls,
    resetCounters: () => {
      setCalls = 0;
      removeCalls = 0;
    },
    setFailGet: (v: boolean) => {
      failGet = v;
    },
    setFailSetCount: (n: number) => {
      failSetCount = n;
    },
    setSilentCorruptSetCount: (n: number) => {
      silentCorruptSetCount = n;
    },
  };
}

class MockFileReader {
  static instances: MockFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  onload: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onabort: ((ev: unknown) => void) | null = null;
  aborted = false;
  lastFile: { name?: string; size?: number } | null = null;
  constructor() {
    MockFileReader.instances.push(this);
  }
  readAsText(file: { name?: string; size?: number }) {
    this.lastFile = file;
  }
  abort() {
    this.aborted = true;
    this.onabort?.({});
  }
  emitLoad(content: string) {
    this.result = content;
    this.onload?.({});
  }
}

describe("Issue #1381: マルチプラットフォーム納品ビットレート・BPP・容量・音量適合予算スタジオ", () => {
  let doc: MiniDoc;
  let container: MiniElement;
  let root: Root | null = null;
  let mockStore: ReturnType<typeof createMockStorage>;
  let origGlobals: Record<string, unknown>;
  let windowKeydownCount = 0;

  const flushRender = async (el: ReturnType<typeof createElement>) => {
    await act(async () => {
      root?.render(createElement(StrictMode, null, el));
    });
  };

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    doc = new MiniDoc();
    container = doc.createElement("div");
    doc.body.appendChild(container);
    mockStore = createMockStorage();
    MockFileReader.instances = [];
    windowKeydownCount = 0;

    origGlobals = {
      document: (globalThis as Record<string, unknown>).document,
      window: (globalThis as Record<string, unknown>).window,
      localStorage: (globalThis as Record<string, unknown>).localStorage,
      FileReader: (globalThis as Record<string, unknown>).FileReader,
      HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
      Node: (globalThis as Record<string, unknown>).Node,
      ShadowRoot: (globalThis as Record<string, unknown>).ShadowRoot,
    };

    const mockWindow = {
      document: doc,
      HTMLIFrameElement: class MockHTMLIFrameElement {},
      HTMLElement: MiniElement,
      Element: MiniElement,
      Node: MiniNode,
      SVGElement: MiniElement,
      addEventListener(type: string) {
        if (type === "keydown") windowKeydownCount += 1;
      },
      removeEventListener() {},
    };
    (doc as unknown as Record<string, unknown>).defaultView = mockWindow;

    (globalThis as Record<string, unknown>).document = doc;
    (globalThis as Record<string, unknown>).window = mockWindow;
    (globalThis as Record<string, unknown>).localStorage = mockStore.storage;
    (globalThis as Record<string, unknown>).FileReader = MockFileReader;
    (globalThis as Record<string, unknown>).HTMLElement = MiniElement;
    (globalThis as Record<string, unknown>).Node = MiniNode;
    (globalThis as Record<string, unknown>).ShadowRoot = class MockShadowRoot {};

    deliveryBitrateBudgetActions.resetMemoryCacheForTests();
    root = createRoot(container as unknown as Element);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    vi.restoreAllMocks();
    for (const [k, v] of Object.entries(origGlobals)) {
      if (v === undefined) delete (globalThis as Record<string, unknown>)[k];
      else (globalThis as Record<string, unknown>)[k] = v;
    }
    deliveryBitrateBudgetActions.resetMemoryCacheForTests();
  });

  // ============================================================
  // S1: Initial collapsed state (0 writes), 6 standards & 6 samples
  // ============================================================
  it("S1: 初期折りたたみ時に書込 0 回で、6 種プロ納品見本が厳密に pass/warn/fail 判定される", async () => {
    await flushRender(
      createElement(DeliveryBitrateBudgetStudioPanel, {
        projectId: "proj-s1",
        defaultOpen: false,
      }),
    );

    expect(mockStore.getSetCalls()).toBe(0);
    expect(mockStore.getRemoveCalls()).toBe(0);
    expect(container.findByTestId("dbb-body")).toBeNull();
    const toggle = container.findByTestId("delivery-bitrate-budget-toggle");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");

    // 4 pass samples
    for (const id of [
      "yt_4k_master_pass",
      "yt_4k_hdr_10bit_pass",
      "tiktok_short_pass",
      "broadcast_xdcam_pass",
    ] as const) {
      const cfg = createSampleDbbConfig(id);
      const ev = evaluateDeliveryBitrateBudget(cfg);
      expect(ev.overallStatus, `${id} should pass`).toBe("pass");
      expect(ev.issues).toHaveLength(0);
    }

    // Warn sample MUST fire BOTH bpp_low_warn AND gop_long_warn
    const warnEv = evaluateDeliveryBitrateBudget(createSampleDbbConfig("low_bpp_gop_warn"));
    expect(warnEv.overallStatus).toBe("warn");
    expect(warnEv.failCount).toBe(0);
    const warnCodes = warnEv.issues.map((i) => i.code);
    expect(warnCodes).toContain("bpp_low_warn");
    expect(warnCodes).toContain("gop_long_warn");

    // Fail sample MUST fire ALL 5 expected fail codes
    const failEv = evaluateDeliveryBitrateBudget(createSampleDbbConfig("size_loudness_hdr_fail"));
    expect(failEv.overallStatus).toBe("fail");
    expect(failEv.estimatedFileSizeMiB).toBeCloseTo(875.8278, 2);
    const failCodes = failEv.issues.map((i) => i.code);
    expect(failCodes).toContain("file_size_over");
    expect(failCodes).toContain("true_peak_over");
    expect(failCodes).toContain("bit_depth_low");
    expect(failCodes).toContain("hdr_transfer_missing");
    expect(failCodes).toContain("loudness_out_of_range");
  });

  // ============================================================
  // S2: Strict monotonicity, BPP codec efficiency, ProRes/XDCAM rules
  // ============================================================
  it("S2: 容量単調増加・コーデック効率係数・GOP/閉GOP/境界値・非正入力拒否が厳密に成り立つ", () => {
    const base = createDefaultDbbConfig();
    const durations = [10, 10.5, 60, 120, 600, 3600];
    let prevSize = -1;
    for (const d of durations) {
      const ev = evaluateDeliveryBitrateBudget({ ...base, durationSec: d });
      expect(ev.estimatedFileSizeMiB).toBeGreaterThan(prevSize);
      prevSize = ev.estimatedFileSizeMiB;
    }

    const bitrates = [1000, 1001, 10000, 45000, 100000];
    prevSize = -1;
    for (const br of bitrates) {
      const ev = evaluateDeliveryBitrateBudget({ ...base, videoBitrateKbps: br });
      expect(ev.estimatedFileSizeMiB).toBeGreaterThan(prevSize);
      prevSize = ev.estimatedFileSizeMiB;
    }

    const h264 = evaluateDeliveryBitrateBudget({ ...base, codec: "h264" });
    const hevc = evaluateDeliveryBitrateBudget({ ...base, codec: "hevc" });
    const av1 = evaluateDeliveryBitrateBudget({ ...base, codec: "av1" });
    expect(hevc.effectiveBpp / h264.effectiveBpp).toBeCloseTo(1.55, 6);
    expect(av1.effectiveBpp / h264.effectiveBpp).toBeCloseTo(1.9, 6);

    // ProRes Intra GOP=1 / 10-bit / PCM required
    const proresFail = evaluateDeliveryBitrateBudget({
      ...base,
      profileId: "prores_422_hq_master",
      codec: "prores_422_hq",
      container: "mov",
      audioCodec: "aac",
      gopFrames: 15,
      bitDepth: 8,
      videoBitrateKbps: 220_000,
    });
    expect(proresFail.overallStatus).toBe("fail");
    expect(proresFail.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(["gop_intra_required", "bit_depth_low", "audio_codec_mismatch"]),
    );

    // Broadcast XDCAM closedGop=false & fps mismatch
    const xdcamFail = evaluateDeliveryBitrateBudget({
      ...createSampleDbbConfig("broadcast_xdcam_pass"),
      fps: 30,
      closedGop: false,
      gopFrames: 20,
    });
    expect(xdcamFail.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(["fps_mismatch", "open_gop_broadcast", "gop_frames_over"]),
    );

    // Reject invalid / non-finite / out-of-range values
    expect(validateDbbConfig({ ...base, durationSec: 0 }).ok).toBe(false);
    expect(validateDbbConfig({ ...base, videoBitrateKbps: -100 }).ok).toBe(false);
    expect(validateDbbConfig({ ...base, customMaxFileSizeMiB: 0 }).ok).toBe(false);
    expect(validateDbbConfig({ ...base, customMaxFileSizeMiB: Number.NaN }).ok).toBe(false);
    expect(validateDbbConfig({ ...base, colorTransfer: "unknown_hdr" }).ok).toBe(false);
    expect(validateDbbConfig({ ...base, extraUnknownField: 1 }).ok).toBe(false);
    expect(validateDbbLabel("ok\nline").ok).toBe(false);
    expect(validateDbbLabel("\uFEFFbad").ok).toBe(false);
    expect(validateDbbLabel("\ud800").ok).toBe(false);
  });

  // ============================================================
  // S3: 50-step Undo/Redo & reversible projectId scope isolation
  // ============================================================
  it("S3: 50 段 Undo/Redo と可逆タグ付き projectId 分離永続化（汚染キー名含む）が混線しない", () => {
    expect(encodeProjectScopeKey("")).not.toBe(encodeProjectScopeKey(undefined));
    expect(encodeProjectScopeKey("a")).not.toBe(encodeProjectScopeKey("a "));
    expect(encodeProjectScopeKey("__default__")).not.toBe(encodeProjectScopeKey(null));

    const pA = "proj-alpha";
    const pB = "__proto__";

    for (let i = 1; i <= 55; i += 1) {
      const res = deliveryBitrateBudgetActions.updateConfig(pA, (prev) => ({
        ...prev,
        durationSec: 100 + i,
      }));
      expect(res.ok).toBe(true);
    }
    deliveryBitrateBudgetActions.applySample(pB, "tiktok_short_pass");

    const snapA = getDbbProjectSnapshot(pA);
    const snapB = getDbbProjectSnapshot(pB);
    expect(snapA.undoCount).toBe(DBB_UNDO_LIMIT);
    expect(snapA.config.durationSec).toBe(155);
    expect(snapB.config.profileId).toBe("tiktok_reels_vertical");

    const undoRes = deliveryBitrateBudgetActions.undo(pA);
    expect(undoRes.ok && undoRes.value.durationSec).toBe(154);
    expect(getDbbProjectSnapshot(pB).config.profileId).toBe("tiktok_reels_vertical");

    const redoRes = deliveryBitrateBudgetActions.redo(pA);
    expect(redoRes.ok && redoRes.value.durationSec).toBe(155);

    // Simulate reload hydration
    deliveryBitrateBudgetActions.resetMemoryCacheForTests();
    expect(getDbbProjectSnapshot(pA).config.durationSec).toBe(155);
    expect(getDbbProjectSnapshot(pB).config.profileId).toBe("tiktok_reels_vertical");
    expect(mockStore.data.has(DBB_STORAGE_KEY)).toBe(true);
  });

  // ============================================================
  // S4: Dual-key quarantine separation, rollback, deadlock avoidance
  // ============================================================
  it("S4: 通常/隔離 2 キー分離・破損非破壊復元・両キー同時破損解除・3 点ロールバック（lastError 復元）が成立する", async () => {
    // Seed valid main + separate valid quarantine entry
    const mainPayload = {
      schema: DBB_STORAGE_SCHEMA,
      version: DBB_STORAGE_VERSION,
      scopes: [
        {
          scopeKey: encodeProjectScopeKey("healthy"),
          config: createSampleDbbConfig("tiktok_short_pass"),
          updatedAt: "2026-12-24T01:00:00.000Z",
        },
      ],
    };
    const quarPayload = {
      schema: DBB_QUARANTINE_SCHEMA,
      version: DBB_QUARANTINE_VERSION,
      entries: [
        {
          scopeKey: encodeProjectScopeKey("broken"),
          raw: { bad: true },
          reason: "テスト隔離理由",
        },
      ],
    };
    mockStore.data.set(DBB_STORAGE_KEY, JSON.stringify(mainPayload));
    mockStore.data.set(DBB_QUARANTINE_STORAGE_KEY, JSON.stringify(quarPayload));
    deliveryBitrateBudgetActions.resetMemoryCacheForTests();

    expect(getDbbProjectSnapshot("healthy").quarantined).toBe(false);
    expect(getDbbProjectSnapshot("healthy").config.profileId).toBe("tiktok_reels_vertical");
    expect(getDbbProjectSnapshot("broken").quarantined).toBe(true);

    // Collapsed & parent disabled={true} MUST STILL show quarantine banner with disabled button
    await flushRender(
      createElement(DeliveryBitrateBudgetStudioPanel, {
        projectId: "broken",
        disabled: true,
        defaultOpen: false,
      }),
    );
    const banner = container.findByTestId("dbb-alert-banner");
    expect(banner?.getAttribute("role")).toBe("alert");
    const clearBtn = container.findByTestId("dbb-clear-quarantine-btn");
    expect(clearBtn?.disabled).toBe(true);

    // Unmount before testing raw storage corruption & rollback outside React state
    await act(async () => {
      root?.unmount();
    });
    root = createRoot(container as unknown as Element);

    // Both keys simultaneously corrupted -> silent readback mismatch rolls back BOTH keys & prev lastError
    mockStore.data.set(DBB_STORAGE_KEY, "{broken-main");
    mockStore.data.set(DBB_QUARANTINE_STORAGE_KEY, "{broken-quar");
    deliveryBitrateBudgetActions.resetMemoryCacheForTests();
    const corruptSnap = getDbbProjectSnapshot("healthy");
    expect(corruptSnap.storageCorrupted).toBe(true);
    expect(corruptSnap.mainCorrupted).toBe(true);
    expect(corruptSnap.quarantineCorrupted).toBe(true);
    const prevErr = corruptSnap.lastError;
    expect(prevErr).toBeTruthy();

    mockStore.setSilentCorruptSetCount(1);
    const rollbackRes = deliveryBitrateBudgetActions.clearTopLevelCorruption("healthy");
    expect(rollbackRes.ok).toBe(false);

    expect(mockStore.data.get(DBB_STORAGE_KEY)).toBe("{broken-main");
    expect(mockStore.data.get(DBB_QUARANTINE_STORAGE_KEY)).toBe("{broken-quar");
    expect(getDbbProjectSnapshot("healthy").lastError).toBe(prevErr);

    // Now clear succeeds and survives reload
    const okClear = deliveryBitrateBudgetActions.clearTopLevelCorruption("healthy");
    expect(okClear.ok).toBe(true);
    deliveryBitrateBudgetActions.resetMemoryCacheForTests();
    expect(getDbbProjectSnapshot("healthy").storageCorrupted).toBe(false);
    expect(mockStore.data.has(DBB_QUARANTINE_STORAGE_KEY)).toBe(false);

    // Regression: quarantine-only corruption preserves healthy non-quarantined scopes from main key
    mockStore.data.set(DBB_STORAGE_KEY, JSON.stringify(mainPayload));
    mockStore.data.set(DBB_QUARANTINE_STORAGE_KEY, "{broken-quar-only");
    deliveryBitrateBudgetActions.resetMemoryCacheForTests();
    const qOnlySnap = getDbbProjectSnapshot("healthy");
    expect(qOnlySnap.mainCorrupted).toBe(false);
    expect(qOnlySnap.quarantineCorrupted).toBe(true);
    expect(deliveryBitrateBudgetActions.clearTopLevelCorruption("other").ok).toBe(true);
    deliveryBitrateBudgetActions.resetMemoryCacheForTests();
    expect(getDbbProjectSnapshot("healthy").config.profileId).toBe("tiktok_reels_vertical");

    // Regression: transient getItem failure (!hydrated) -> clearTopLevelCorruption rejected without overwriting main key
    const healthyRawBefore = mockStore.data.get(DBB_STORAGE_KEY);
    deliveryBitrateBudgetActions.resetMemoryCacheForTests();
    mockStore.setFailGet(true);
    // Custom flaky storage: fail hydrate getItem (2 calls), then recover for prevRead
    let getAttempts = 0;
    const origGetItem = mockStore.storage.getItem.bind(mockStore.storage);
    mockStore.setFailGet(false);
    mockStore.storage.getItem = (k: string) => {
      getAttempts += 1;
      if (getAttempts <= 2) throw new Error("transient getItem error");
      return origGetItem(k);
    };
    const unhydratedClear = deliveryBitrateBudgetActions.clearTopLevelCorruption("other");
    mockStore.storage.getItem = origGetItem;
    expect(unhydratedClear.ok).toBe(false);
    expect(mockStore.data.get(DBB_STORAGE_KEY)).toBe(healthyRawBefore);
  });

  // ============================================================
  // S5: Strict JSON scanner + CSV / Markdown / SVG sanitization
  // ============================================================
  it("S5: 厳格 JSON スキャナと CSV/Markdown/SVG サニタイズが全攻撃パターンを遮断する", () => {
    const opts = { maxBytes: DBB_MAX_PACK_BYTES, maxNodes: 10_000, maxDepth: 16 };

    // BOM rules
    expect(scanStrictJsonText("\uFEFF{}", opts).ok).toBe(true);
    expect(scanStrictJsonText("\uFEFF", opts).ok).toBe(false);
    expect(scanStrictJsonText("\uFEFF\uFEFF{}", opts).ok).toBe(false);
    expect(scanStrictJsonText('{"a":"x\uFEFFy"}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"a":"\\uFEFF"}', opts).ok).toBe(false);

    // Depth 16 with leaf accepted, 17 rejected, unclosed deep JSON no stack overflow
    const d16 = `${"[".repeat(16)}1${"]".repeat(16)}`;
    const d17 = `${"[".repeat(17)}1${"]".repeat(17)}`;
    expect(scanStrictJsonText(d16, opts).ok).toBe(true);
    expect(scanStrictJsonText(d17, opts).ok).toBe(false);
    expect(scanStrictJsonText("[".repeat(50_000), opts).ok).toBe(false);

    // Key short escapes 5 types rejected; value \b/\f rejected; value \n/\r/\t allowed
    for (const esc of ["\\b", "\\f", "\\n", "\\r", "\\t"]) {
      expect(scanStrictJsonText(`{"a${esc}b":1}`, opts).ok).toBe(false);
    }
    expect(scanStrictJsonText('{"a":"x\\by"}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"a":"x\\fy"}', opts).ok).toBe(false);
    const valOk = scanStrictJsonText('{"a":"x\\ny\\rz\\t!"}', opts);
    expect(valOk.ok).toBe(true);

    // Pollution keys incl. \uXXXX escape, duplicate key, overflow 1e309, trailing garbage
    expect(scanStrictJsonText('{"\\u005f\\u005fproto\\u005f\\u005f":1}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"constructor":1}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"toString":1}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"a":1,"a":2}', opts).ok).toBe(false);
    expect(scanStrictJsonText('{"a":1e309}', opts).ok).toBe(false);
    expect(scanStrictJsonText("{} extra", opts).ok).toBe(false);

    // Valid pack round-trip + schema rejection
    const cfg = createSampleDbbConfig("yt_4k_master_pass");
    const exported = exportDeliveryBitrateBudgetJson(cfg);
    expect(exported.ok).toBe(true);
    if (exported.ok) {
      const imp = importDeliveryBitrateBudgetJson(exported.value);
      expect(imp.ok).toBe(true);
    }
    const badPack = JSON.stringify({
      schema: DBB_PACK_SCHEMA,
      version: DBB_PACK_VERSION,
      config: { ...cfg, videoBitrateKbps: -500 },
    });
    expect(importDeliveryBitrateBudgetJson(badPack).ok).toBe(false);

    // CSV: single BOM, negative number exemption only for pure negatives, \t/\r/\n caught, 0x2060 skipped
    const csv = exportDeliveryBitrateBudgetCsv(cfg, evaluateDeliveryBitrateBudget(cfg));
    expect(csv.startsWith(DBB_CSV_BOM)).toBe(true);
    expect(csv.slice(1).includes(DBB_CSV_BOM)).toBe(false);
    expect(escapeDbbCsvCell("-14.0")).toBe('"-14.0"');
    expect(escapeDbbCsvCell("-14.0+cmd")).toBe('"\'-14.0+cmd"');
    expect(escapeDbbCsvCell("\u2060=SUM(1,2)")).toBe('"\'\u2060=SUM(1,2)"');
    expect(escapeDbbCsvCell("\t=SUM(1,2)")).toBe('"\'\t=SUM(1,2)"');
    expect(escapeDbbCsvCell("\r=1")).toBe('"\'\r=1"');
    expect(
      stripLocalPathsPreservingUrls(
        "file:///Users/a/b.mov /Users/a/c.mp4 https://example.com/v1.0 1/2",
      ),
    ).toBe("[パス除去] [パス除去] https://example.com/v1.0 1/2");

    // Markdown: dangerous scheme (incl. HTML entities & tab/newline) + code fence + '<' escape + non-finite
    expect(neutralizeMarkdownText("java&#x09;script&colon;alert(1)")).toBe(
      "\\[危険スキーム遮断\\]",
    );
    expect(neutralizeMarkdownText("java\tscript:alert(1)")).toBe("\\[危険スキーム遮断\\]");
    expect(neutralizeMarkdownText("```js\n<script>")).not.toContain("```");
    expect(neutralizeMarkdownText("<script>")).toContain("\\<script\\>");
    expect(neutralizeMarkdownText(Number.NaN)).toBe("—");
    const md = exportDeliveryBitrateBudgetMarkdown(cfg, evaluateDeliveryBitrateBudget(cfg));
    expect(md).toContain("納品エンコード仕様書");

    // SVG: zero var(/url(/<clipPath/<script/on*=, XML 5 chars, invalid 0xFFFE/0xFFFF stripped
    const evilCfg: DbbConfig = { ...cfg, label: "a<b&c\"'d\ufffe\uffff" };
    const ev = evaluateDeliveryBitrateBudget(evilCfg);
    for (const svg of [
      exportDeliveryBudgetComparisonSvg(evilCfg, ev),
      exportDeliveryQualityLoudnessSvg(evilCfg, ev),
    ]) {
      expect(svg).not.toMatch(
        /var\(|url\(|<clipPath|<script|<foreignObject|<image|<animate|<style|\bon[a-z]+\s*=/i,
      );
      expect(svg).not.toContain("\ufffe");
      expect(svg).not.toContain("\uffff");
      expect(svg).not.toContain("NaN");
      expect(svg).not.toContain("Infinity");
    }
    expect(DBB_MAX_STORAGE_BYTES).toBe(4_194_304);
  });

  // ============================================================
  // S6: UI modal double-click guard, LIFO Escape, FileReader & key guards
  // ============================================================
  it("S6: 確認モーダル・LIFO Escape・window keydown ゼロ・FileReader 世代管理・select/button ガードが機能する", async () => {
    await flushRender(
      createElement(DeliveryBitrateBudgetStudioPanel, {
        projectId: "proj-ui",
        defaultOpen: true,
      }),
    );
    expect(windowKeydownCount).toBe(0);

    // Trigger reset confirm dialog & test LIFO Escape
    const resetBtn = container.findByTestId("dbb-reset-btn");
    await act(async () => {
      resetBtn?.click();
    });
    expect(container.findByTestId("dbb-confirm-dialog")).not.toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    const outer = vi.fn();
    const unregOuter = registerModalEscapeHandler(outer);
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(outer).toHaveBeenCalledTimes(1);
    unregOuter();
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(container.findByTestId("dbb-confirm-dialog")).toBeNull();

    // IME / repeat keydown on <select> does NOT call preventDefault() and blocks next onChange
    const fpsSelect = container.findByTestId("dbb-select-fps");
    expect(fpsSelect).not.toBeNull();
    const selectProps = fpsSelect ? getReactProps(fpsSelect) : {};
    let prevented = false;
    await act(async () => {
      (selectProps.onKeyDown as (e: unknown) => void)?.({
        key: "ArrowDown",
        repeat: true,
        isComposing: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        currentTarget: fpsSelect,
        preventDefault: () => {
          prevented = true;
        },
      });
    });
    expect(prevented).toBe(false);
    await act(async () => {
      (selectProps.onChange as (e: unknown) => void)?.({
        target: { value: "60" },
        currentTarget: fpsSelect,
      });
    });
    expect(getDbbProjectSnapshot("proj-ui").config.fps).toBe(30);

    // Next normal change succeeds
    await act(async () => {
      (selectProps.onChange as (e: unknown) => void)?.({
        target: { value: "60" },
        currentTarget: fpsSelect,
      });
    });
    expect(getDbbProjectSnapshot("proj-ui").config.fps).toBe(60);

    // FileReader stale onload ignored after new file selection
    const fileInput = container.findByTestId("dbb-file-input");
    const fileProps = fileInput ? getReactProps(fileInput) : {};
    await act(async () => {
      (fileProps.onChange as (e: unknown) => void)?.({
        target: { files: [{ name: "a.json", size: 100 }], value: "C:\\a.json" },
      });
    });
    const r1 = MockFileReader.instances[0];
    await act(async () => {
      (fileProps.onChange as (e: unknown) => void)?.({
        target: { files: [{ name: "b.json", size: 100 }], value: "C:\\b.json" },
      });
    });
    expect(r1.aborted).toBe(true);
    await act(async () => {
      r1.emitLoad('{"stale":true}');
    });
    expect(container.findByTestId("dbb-confirm-dialog")).toBeNull();

    // Button Space sequence guard: keydown(repeat) -> click stays blocked
    const sampleBtn = container.findByTestId("dbb-sample-tiktok_short_pass");
    expect(sampleBtn).not.toBeNull();
    const sampleBtnProps = sampleBtn ? getReactProps(sampleBtn) : {};
    let btnPrevented = false;
    await act(async () => {
      (sampleBtnProps.onKeyDown as (e: unknown) => void)?.({
        key: " ",
        repeat: true,
        isComposing: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        currentTarget: sampleBtn,
        preventDefault: () => {
          btnPrevented = true;
        },
      });
    });
    expect(btnPrevented).toBe(false);
    await act(async () => {
      (sampleBtnProps.onClick as (e: unknown) => void)?.({
        currentTarget: sampleBtn,
      });
    });
    expect(getDbbProjectSnapshot("proj-ui").config.profileId).not.toBe("tiktok_reels_vertical");

    // Confirmation modal same-batch double-click guard (WeakSet)
    const resetSpy = vi.spyOn(deliveryBitrateBudgetActions, "resetScope");
    await act(async () => {
      resetBtn?.click();
    });
    const okBtn = container.findByTestId("dbb-confirm-ok-btn");
    const okProps = okBtn ? getReactProps(okBtn) : {};
    await act(async () => {
      (okProps.onClick as (e: unknown) => void)?.({ currentTarget: okBtn });
      (okProps.onClick as (e: unknown) => void)?.({ currentTarget: okBtn });
    });
    expect(resetSpy).toHaveBeenCalledTimes(1);

    // Invalid numeric input sets aria-invalid & aria-describedby; blob bad URL NOT revoked & alert preserved
    const widthInput = container.findByTestId("dbb-input-width");
    const widthProps = widthInput ? getReactProps(widthInput) : {};
    await act(async () => {
      (widthProps.onChange as (e: unknown) => void)?.({ target: { value: "10" } });
    });
    const freshWidthProps = getReactProps(container.findByTestId("dbb-input-width") as MiniElement);
    await act(async () => {
      (freshWidthProps.onBlur as () => void)?.();
    });
    const updatedWidth = container.findByTestId("dbb-input-width");
    expect(updatedWidth?.getAttribute("aria-invalid")).toBe("true");
    const descId = updatedWidth?.getAttribute("aria-describedby");
    expect(descId).toBeTruthy();
    const existingAlertText = container.findByTestId("dbb-alert-banner")?.textContent;
    expect(existingAlertText).toBeTruthy();

    const revokeSpy = vi.fn();
    const createSpy = vi.fn(() => "javascript:alert(1)");
    const origUrl = (globalThis as Record<string, unknown>).URL;
    (globalThis as Record<string, unknown>).URL = {
      createObjectURL: createSpy,
      revokeObjectURL: revokeSpy,
    };
    const origUrlCtor = origUrl as { new (s: string): { protocol: string } } | undefined;
    try {
      const csvBtn = container.findByTestId("dbb-export-csv-btn");
      await act(async () => {
        csvBtn?.click();
      });
      expect(revokeSpy).not.toHaveBeenCalled();
      expect(container.findByTestId("dbb-alert-banner")?.textContent).toBe(existingAlertText);
    } finally {
      if (origUrlCtor === undefined) delete (globalThis as Record<string, unknown>).URL;
      else (globalThis as Record<string, unknown>).URL = origUrlCtor;
    }
  });

  // ============================================================
  // S7: Minimal DeliveryQcPanel wiring & theme tokens check
  // ============================================================
  it("S7: DeliveryQcPanel 末尾へ最小配線され、UI パネルにハードコード色・10px 未満フォント・window keydown が無い", () => {
    const qcPanelSrc = readFileSync(
      path.join(REPO_ROOT, "src/features/topbar/DeliveryQcPanel.tsx"),
      "utf8",
    );
    expect(qcPanelSrc).toContain("DeliveryBitrateBudgetStudioPanel");

    const panelSrc = readFileSync(
      path.join(REPO_ROOT, "src/features/topbar/DeliveryBitrateBudgetStudioPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toContain('window.addEventListener("keydown"');
    expect(panelSrc).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(panelSrc).not.toContain("dangerouslySetInnerHTML");
  });
});
