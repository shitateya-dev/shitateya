import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { SubtitleTimingQcStudioPanel } from "../features/timeline/SubtitleTimingQcStudioPanel";
import {
  autoRepairSubtitleCues,
  evaluateSubtitleTimingQc,
  exportSubtitleQcCsv,
  exportSubtitleQcMarkdown,
  exportSubtitleQcPackJson,
  getSubtitleQcSample,
  POLLUTED_OBJECT_KEYS,
  parseSubtitleQcPackJson,
  renderCpsBarChartSvg,
  renderTimelineShotCutSvg,
  SUBTITLE_QC_MAX_PACK_BYTES,
  SUBTITLE_QC_MAX_STORAGE_BYTES,
  SUBTITLE_QC_MAX_STORAGE_NODES,
  sanitizeCsvCell,
  sanitizeMarkdownText,
  scanStrictSubtitleQcJson,
} from "../features/timeline/subtitleTimingQcEngine";
import {
  resolveSubtitleTimingQcProjectKey,
  SUBTITLE_TIMING_QC_MAX_HISTORY,
  SUBTITLE_TIMING_QC_QUARANTINE_KEY,
  SUBTITLE_TIMING_QC_STORAGE_KEY,
  subtitleTimingQcActions,
} from "../features/timeline/subtitleTimingQcStore";

// ---------------------------------------------------------------------------
// Minimal deterministic in-memory Storage & DOM harness (zero external deps)
// ---------------------------------------------------------------------------

function createMemoryStorage(initial?: Record<string, string>): Storage & {
  setItemCalls: number;
  removeItemCalls: number;
  rawMap: Map<string, string>;
} {
  const rawMap = new Map<string, string>(Object.entries(initial ?? {}));
  const store = {
    setItemCalls: 0,
    removeItemCalls: 0,
    rawMap,
    get length() {
      return rawMap.size;
    },
    clear() {
      rawMap.clear();
    },
    getItem(key: string) {
      return rawMap.has(key) ? (rawMap.get(key) ?? null) : null;
    },
    key(idx: number) {
      return Array.from(rawMap.keys())[idx] ?? null;
    },
    removeItem(key: string) {
      store.removeItemCalls += 1;
      rawMap.delete(key);
    },
    setItem(key: string, value: string) {
      store.setItemCalls += 1;
      rawMap.set(key, String(value));
    },
  };
  return store;
}

class MiniNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: MiniDoc | null;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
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
  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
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
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx === -1) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(val: string) {
    this.childNodes = [];
    if (val) this.appendChild(new MiniText(val, this.ownerDocument));
  }
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() {
    return true;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(text: string, doc: MiniDoc | null) {
    super(3, "#text", doc);
    this.data = text;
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

function findReactProps(el: MiniElement): Record<string, unknown> | null {
  for (const key of Object.keys(el)) {
    if (key.startsWith("__reactProps$")) {
      return (el as unknown as Record<string, Record<string, unknown>>)[key] ?? null;
    }
  }
  return null;
}

class MiniElement extends MiniNode {
  tagName: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  innerHTML = "";
  value = "";
  disabled = false;
  selected = false;
  files: File[] | null = null;
  get options(): MiniElement[] {
    return this.querySelectorAll("option");
  }
  constructor(tag: string, doc: MiniDoc) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
  }
  get namespaceURI() {
    return "http://www.w3.org/1999/xhtml";
  }
  setAttribute(k: string, v: string) {
    const val = String(v);
    this.attributes.set(k, val);
    if (k === "value") this.value = val;
    if (k === "disabled") this.disabled = true;
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attributes.delete(k);
    if (k === "disabled") this.disabled = false;
  }
  hasAttribute(k: string) {
    return this.attributes.has(k);
  }
  focus() {}
  blur() {}
  click(extraEvent?: Record<string, unknown>) {
    const props = findReactProps(this);
    if (typeof props?.onClick === "function") {
      (props.onClick as (ev: unknown) => void)({
        target: this,
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {},
        ...extraEvent,
      });
    }
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const m = /^([a-z]+)?(?:\[([a-z0-9-]+)(?:="([^"]*)")?\])?$/i.exec(selector);
    if (!m) return out;
    const [, tag, attr, val] = m;
    const walk = (n: MiniNode) => {
      for (const c of n.childNodes) {
        if (c instanceof MiniElement) {
          let ok = true;
          if (tag && c.tagName.toLowerCase() !== tag.toLowerCase()) ok = false;
          if (ok && attr) {
            if (!c.hasAttribute(attr)) ok = false;
            if (ok && val !== undefined && c.getAttribute(attr) !== val) ok = false;
          }
          if (ok) out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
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
  }
  createElement(tag: string) {
    return new MiniElement(tag, this);
  }
  createElementNS(_ns: string, tag: string) {
    return new MiniElement(tag, this);
  }
  createTextNode(text: string) {
    return new MiniText(text, this);
  }
  createComment(text: string) {
    return new MiniText(text, this);
  }
}

function mustQuery(root: MiniElement, selector: string): MiniElement {
  const el = root.querySelector(selector);
  if (!el) throw new Error(`Element not found: ${selector}`);
  return el;
}

function assertXmlWellFormed(svg: string): void {
  expect(svg.startsWith("<svg ")).toBe(true);
  expect(svg.endsWith("</svg>")).toBe(true);
  expect(svg).not.toContain("var(");
  expect(svg).not.toContain("url(");
  expect(svg).not.toContain("<clipPath");
  expect(svg).not.toContain("<script");
  expect(svg).not.toContain("<foreignObject");
  // Check tag attributes do not contain on*=
  const tagMatches = svg.match(/<[^>]+>/g) ?? [];
  for (const tag of tagMatches) {
    expect(tag).not.toMatch(/\son[a-z]+\s*=/i);
  }
  // Balanced tag check (simple XML stack)
  const tokenRe = /<(\/?)([a-zA-Z0-9:-]+)[^>]*?(\/?)>/g;
  const stack: string[] = [];
  for (const m of svg.matchAll(tokenRe)) {
    const [, closing, name, selfClosing] = m;
    if (selfClosing) continue;
    if (closing) {
      expect(stack.pop()).toBe(name);
    } else {
      stack.push(name);
    }
  }
  expect(stack.length).toBe(0);
}

let activeRoot: Root | null = null;
const savedGlobals: Record<string, unknown> = {};

function installMiniDom(): MiniDoc {
  savedGlobals.document = globalThis.document;
  savedGlobals.window = globalThis.window;
  savedGlobals.Node = globalThis.Node;
  savedGlobals.Element = globalThis.Element;
  savedGlobals.HTMLElement = globalThis.HTMLElement;
  savedGlobals.IS_REACT_ACT_ENVIRONMENT = (
    globalThis as Record<string, unknown>
  ).IS_REACT_ACT_ENVIRONMENT;
  const doc = new MiniDoc();
  const win = {
    document: doc,
    location: { origin: "http://localhost:1420" },
    HTMLIFrameElement: class MiniIFrameElement {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  doc.defaultView = win;
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "Node", {
    value: MiniNode,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "Element", {
    value: MiniElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "HTMLElement", {
    value: MiniElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    value: true,
    configurable: true,
    writable: true,
  });
  return doc;
}

afterEach(async () => {
  if (activeRoot) {
    await act(async () => {
      activeRoot?.unmount();
    });
    activeRoot = null;
  }
  subtitleTimingQcActions.resetForTesting(true, null);
  for (const [k, v] of Object.entries(savedGlobals)) {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// S1: 4 Profiles × 7 Violation Types & 6 Real-world Samples + Input Validation
// ---------------------------------------------------------------------------
describe("S1: 4 規格×7 種違反の定量検査と 6 見本契約", () => {
  it("6 種見本が期待判定と必須違反種別をすべて満たす", () => {
    const jaClean = evaluateSubtitleTimingQc(getSubtitleQcSample("ja_drama_clean").config);
    expect(jaClean.verdict).toBe("pass");
    expect(jaClean.violations.length).toBe(0);

    const enClean = evaluateSubtitleTimingQc(getSubtitleQcSample("en_doc_clean").config);
    expect(enClean.verdict).toBe("pass");
    expect(enClean.violations.length).toBe(0);

    const animeWarn = evaluateSubtitleTimingQc(
      getSubtitleQcSample("anime_fast_dialogue_warn").config,
    );
    expect(animeWarn.verdict).toBe("warn");
    expect(animeWarn.countsByKind.cps_exceeded).toBeGreaterThan(0);

    const shotOverlap = evaluateSubtitleTimingQc(
      getSubtitleQcSample("shot_cross_overlap_fail").config,
    );
    expect(shotOverlap.verdict).toBe("fail");
    expect(shotOverlap.countsByKind.overlap).toBeGreaterThan(0);
    expect(shotOverlap.countsByKind.gap_too_short).toBeGreaterThan(0);
    expect(shotOverlap.countsByKind.shot_cross_unsafe).toBeGreaterThan(0);

    const nhkFail = evaluateSubtitleTimingQc(
      getSubtitleQcSample("broadcast_line_overflow_fail").config,
    );
    expect(nhkFail.verdict).toBe("fail");
    expect(nhkFail.countsByKind.line_overflow).toBeGreaterThan(0);
    expect(nhkFail.countsByKind.duration_too_short).toBeGreaterThan(0);

    const stress = evaluateSubtitleTimingQc(getSubtitleQcSample("bilingual_timing_stress").config);
    expect(stress.cueResults.length).toBe(6);
    expect(stress.fps).toBe(29.97);
  });

  it("非隣接の時刻重なり (A=[0,5000], B=[1000,2000], C=[3000,4000]) を漏らさず検出する", () => {
    const report = evaluateSubtitleTimingQc({
      profileId: "netflix_ja",
      languageMode: "ja",
      fps: 24,
      snapFrames: 2,
      cues: [
        { id: "A", startMs: 0, endMs: 5000, text: "長い字幕" },
        { id: "B", startMs: 1000, endMs: 2000, text: "内側一つ目" },
        { id: "C", startMs: 3000, endMs: 4000, text: "内側二つ目" },
      ],
      shotCutMs: [],
    });
    expect(report.countsByKind.overlap).toBe(2);
    expect(
      report.violations.some(
        (v) => v.kind === "overlap" && v.cueId === "C" && v.relatedCueId === "A",
      ),
    ).toBe(true);
  });

  it("最長表示超過 (duration_too_long) および範囲外/非有限入力を厳密に検査・拒否する", () => {
    const longReport = evaluateSubtitleTimingQc({
      profileId: "broadcast_nhk_ja",
      languageMode: "ja",
      fps: 30,
      snapFrames: 2,
      cues: [{ id: "long1", startMs: 0, endMs: 7500, text: "長すぎる表示" }],
      shotCutMs: [],
    });
    expect(longReport.countsByKind.duration_too_long).toBe(1);
    expect(longReport.verdict).toBe("warn");

    expect(() =>
      evaluateSubtitleTimingQc({
        profileId: "netflix_ja",
        languageMode: "ja",
        fps: 24,
        snapFrames: 2,
        cues: [{ id: "bad", startMs: 2000, endMs: 1000, text: "逆転" }],
        shotCutMs: [],
      }),
    ).toThrow();
    expect(() =>
      evaluateSubtitleTimingQc({
        profileId: "netflix_ja",
        languageMode: "ja",
        fps: 99 as 24,
        snapFrames: 2,
        cues: [],
        shotCutMs: [],
      }),
    ).toThrow();
    expect(() =>
      evaluateSubtitleTimingQc({
        profileId: "netflix_ja",
        languageMode: "ja",
        fps: 24,
        snapFrames: 2,
        cues: [{ id: "nan", startMs: Number.NaN, endMs: 1000, text: "NaN" }],
        shotCutMs: [],
      }),
    ).toThrow();
    expect(() =>
      evaluateSubtitleTimingQc({
        profileId: "netflix_ja",
        languageMode: "ja",
        fps: 24,
        snapFrames: 2,
        cues: [],
        shotCutMs: [Number.POSITIVE_INFINITY],
      }),
    ).toThrow();
  });
});

// ---------------------------------------------------------------------------
// S2: Deterministic Auto-Repair Convergence, Invariance & Idempotency
// ---------------------------------------------------------------------------
describe("S2: 決定論的自動整列修復の収束・完全不変・冪等性", () => {
  it("shot_cross_overlap_fail を重なり/ギャップ/ショット跨ぎ 0 件へ収束し、再実行は冪等", () => {
    const sample = getSubtitleQcSample("shot_cross_overlap_fail").config;
    const res1 = autoRepairSubtitleCues(sample);
    expect(res1.changedCount).toBeGreaterThan(0);
    expect(res1.reportAfter.countsByKind.overlap).toBe(0);
    expect(res1.reportAfter.countsByKind.gap_too_short).toBe(0);
    expect(res1.reportAfter.countsByKind.shot_cross_unsafe).toBe(0);
    expect(res1.unresolvableCount).toBe(0);
    // Text & ID preserved verbatim
    for (let i = 0; i < sample.cues.length; i++) {
      expect(res1.repairedCues[i].id).toBe(sample.cues[i].id);
      expect(res1.repairedCues[i].text).toBe(sample.cues[i].text);
    }
    // Idempotency
    const res2 = autoRepairSubtitleCues({ ...sample, cues: res1.repairedCues });
    expect(res2.changedCount).toBe(0);
  });

  it("合格見本は 1ms も変化せず完全不変", () => {
    for (const id of ["ja_drama_clean", "en_doc_clean"] as const) {
      const cfg = getSubtitleQcSample(id).config;
      const res = autoRepairSubtitleCues(cfg);
      expect(res.changedCount).toBe(0);
      expect(res.passesExecuted).toBe(0);
      expect(res.repairedCues).toEqual(cfg.cues);
    }
  });

  it("minGapMs < shotSnapWindowMs や 0ms 境界でも負時刻ゼロで収束、密カットは unresolvableCount 明示", () => {
    const ytEdge = autoRepairSubtitleCues({
      profileId: "youtube_fast",
      languageMode: "en",
      fps: 29.97,
      snapFrames: 6,
      cues: [
        { id: "e1", startMs: 20, endMs: 1050, text: "Near zero" },
        { id: "e2", startMs: 1060, endMs: 2100, text: "Second line" },
      ],
      shotCutMs: [40, 1040],
    });
    for (const c of ytEdge.repairedCues) {
      expect(c.startMs).toBeGreaterThanOrEqual(0);
      expect(c.endMs).toBeGreaterThan(c.startMs);
    }
    expect(ytEdge.reportAfter.countsByKind.overlap).toBe(0);
    expect(ytEdge.reportAfter.countsByKind.gap_too_short).toBe(0);

    // Mathematically unresolvable dense cuts right at MAX_TIMESTAMP_MS boundary
    const dense = autoRepairSubtitleCues({
      profileId: "netflix_ja",
      languageMode: "ja",
      fps: 30,
      snapFrames: 6,
      cues: [{ id: "d1", startMs: 86_399_900, endMs: 86_399_990, text: "密カット" }],
      shotCutMs: [86_399_750, 86_399_800, 86_399_850, 86_399_900, 86_399_950, 86_400_000],
    });
    expect(dense.unresolvableCount).toBeGreaterThan(0);
    expect(dense.repairedCues[0].endMs).toBeGreaterThan(dense.repairedCues[0].startMs);
  });
});

// ---------------------------------------------------------------------------
// S3: 2 Live SVGs, 4 Export Formats & XSS / Formula / Local-Path Sanitization
// ---------------------------------------------------------------------------
describe("S3: SVG 2 種・4 形式書き出しとサニタイズ", () => {
  it("タイムライン図・CPS 棒グラフの HEX 解決・XML 整形式・0 キュー耐性", () => {
    const sample = getSubtitleQcSample("shot_cross_overlap_fail").config;
    const repair = autoRepairSubtitleCues(sample);
    assertXmlWellFormed(renderTimelineShotCutSvg(repair.reportBefore, repair.reportAfter, "dark"));
    assertXmlWellFormed(renderTimelineShotCutSvg(repair.reportBefore, null, "light"));
    assertXmlWellFormed(renderCpsBarChartSvg(repair.reportBefore, "dark"));
    assertXmlWellFormed(renderCpsBarChartSvg(repair.reportBefore, "light"));

    // Control chars & XSS payload in cue ID / text
    const evilReport = evaluateSubtitleTimingQc({
      profileId: "netflix_ja",
      languageMode: "ja",
      fps: 24,
      snapFrames: 2,
      cues: [
        {
          id: "a<script>&\"'\x01",
          startMs: 100,
          endMs: 1500,
          text: "<script>alert(1)</script>\x00\x0B",
        },
      ],
      shotCutMs: [],
    });
    const evilSvg = renderTimelineShotCutSvg(evilReport, null, "dark");
    assertXmlWellFormed(evilSvg);
    expect(evilSvg).toContain("&lt;script&gt;");

    // 0 cues
    const emptyReport = evaluateSubtitleTimingQc({
      profileId: "netflix_ja",
      languageMode: "ja",
      fps: 24,
      snapFrames: 2,
      cues: [],
      shotCutMs: [],
    });
    assertXmlWellFormed(renderTimelineShotCutSvg(emptyReport, null, "dark"));
    assertXmlWellFormed(renderCpsBarChartSvg(emptyReport, "dark"));
  });

  it("CSV 数式注入防御・ローカルパス除去・URL/v1.0/1/2 保持・Markdown 反復復号", () => {
    // CSV BOM + formula guard + pure negative kept
    expect(sanitizeCsvCell("-42.5")).toBe("-42.5");
    expect(sanitizeCsvCell("\t-42")).toBe("'\t-42");
    expect(sanitizeCsvCell("\r-1")).toBe('"\'\r-1"');
    expect(sanitizeCsvCell("\n-5")).toBe('"\'\n-5"');
    expect(sanitizeCsvCell(" -42")).toBe("' -42");
    expect(sanitizeCsvCell("\u2060-42")).toBe("'\u2060-42");
    expect(sanitizeCsvCell(" =SUM(A1)")).toBe("' =SUM(A1)");
    expect(sanitizeCsvCell("\u2060=1+1")).toBe("'\u2060=1+1");
    expect(sanitizeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(sanitizeCsvCell("\r=HYPERLINK(1)")).toBe('"\'\r=HYPERLINK(1)"');
    expect(sanitizeCsvCell("\n+1")).toBe('"\'\n+1"');
    expect(sanitizeCsvCell("file:///Users/alice/secret.srt")).toBe("[local-path]");
    expect(sanitizeCsvCell("https://example.com/v1.0 1/2")).toBe("https://example.com/v1.0 1/2");

    const sample = getSubtitleQcSample("ja_drama_clean").config;
    const report = evaluateSubtitleTimingQc(sample);
    const csv = exportSubtitleQcCsv(report);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1).includes("\uFEFF")).toBe(false);

    // Markdown iterative decode + re-redact + '<' escape
    const mdClean = sanitizeMarkdownText(
      "file&#x3a;//Users/bob/a.mp4 &amp;lt;img&amp;gt; \u2060ok",
    );
    expect(mdClean).not.toContain("/Users/bob");
    expect(mdClean).not.toContain("<img");
    expect(mdClean).toContain("&lt;img");
    expect(mdClean).not.toContain("\u2060");
    // Unconverged > 8 nesting fails closed
    expect(sanitizeMarkdownText("&amp;amp;amp;amp;amp;amp;amp;amp;amp;lt;")).toBe("[sanitized]");

    // Markdown &tab;/&newline; scheme neutralization + SRT fence escape / encoded path re-redact
    expect(sanitizeMarkdownText("java&tab;script&colon;alert(1)")).toContain("javascript_blocked:");
    expect(sanitizeMarkdownText("java&newline;script&colon;alert(1)")).toContain(
      "javascript_blocked:",
    );
    const evilMdCfg = {
      ...sample,
      cues: [
        {
          id: "evil",
          startMs: 1000,
          endMs: 3000,
          text: "```\nfile&#x3a;//Users/eve/a.srt\njava&tab;script&colon;alert(1)\n```",
        },
      ],
    };
    const evilMd = exportSubtitleQcMarkdown(evilMdCfg, evaluateSubtitleTimingQc(evilMdCfg));
    expect(evilMd).not.toContain("/Users/eve");
    expect(evilMd).not.toMatch(/javascript\s*:/i);
    // Only opening & closing SRT fence triple backticks allowed (2 occurrences)
    expect((evilMd.match(/```/g) ?? []).length).toBe(2);

    const md = exportSubtitleQcMarkdown(sample, report);
    expect(md).toContain("## SRT プレビュー");
    expect(md).toContain("00:00:01,000 --> 00:00:04,000");

    // JSON round-trip
    const jsonOut = exportSubtitleQcPackJson(sample);
    expect(jsonOut.ok).toBe(true);
    if (jsonOut.ok) {
      const parsed = parseSubtitleQcPackJson(jsonOut.value);
      expect(parsed.ok).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// S4: Strict Iterative JSON Scanner Boundaries
// ---------------------------------------------------------------------------
describe("S4: 厳格 JSON スキャナ境界", () => {
  it("BOM・サイズ・深さ 16/17・ノード上限・キー短縮/\\b/\\f・汚染キー 6 種・__quarantined・1e309 を厳密検査", () => {
    // Single leading BOM accepted
    expect(scanStrictSubtitleQcJson('\uFEFF{"a":1}').ok).toBe(true);
    // BOM-only / double BOM / embedded raw BOM / escaped BOM rejected
    expect(scanStrictSubtitleQcJson("\uFEFF").ok).toBe(false);
    expect(scanStrictSubtitleQcJson('\uFEFF\uFEFF{"a":1}').ok).toBe(false);
    expect(scanStrictSubtitleQcJson('{"a":"\uFEFF"}').ok).toBe(false);
    expect(scanStrictSubtitleQcJson('{"a":"\\uFEFF"}').ok).toBe(false);
    // Byte limit checked before BOM strip
    const exactOver = `\uFEFF${" ".repeat(SUBTITLE_QC_MAX_PACK_BYTES)}`;
    expect(scanStrictSubtitleQcJson(exactOver).ok).toBe(false);
    // Depth 16 with leaf accepted; 17 rejected
    const d16 = `${"[".repeat(16)}1${"]".repeat(16)}`;
    const d17 = `${"[".repeat(17)}1${"]".repeat(17)}`;
    expect(scanStrictSubtitleQcJson(d16).ok).toBe(true);
    expect(scanStrictSubtitleQcJson(d17).ok).toBe(false);
    // Deep unclosed rejected immediately without stack overflow
    expect(scanStrictSubtitleQcJson("[".repeat(5000)).ok).toBe(false);
    // Key shortened escapes & value \b/\f rejected
    expect(scanStrictSubtitleQcJson('{"a\\nb":1}').ok).toBe(false);
    expect(scanStrictSubtitleQcJson('{"a":"\\b"}').ok).toBe(false);
    expect(scanStrictSubtitleQcJson('{"a":"\\f"}').ok).toBe(false);
    // Control chars / lone surrogates / duplicate decoded keys / trailing garbage / 1e309
    expect(scanStrictSubtitleQcJson('{"a":"\x01"}').ok).toBe(false);
    expect(scanStrictSubtitleQcJson('{"a":"\\uD800"}').ok).toBe(false);
    expect(scanStrictSubtitleQcJson('{"a":1,"\\u0061":2}').ok).toBe(false);
    expect(scanStrictSubtitleQcJson('{"a":1} trailing').ok).toBe(false);
    expect(scanStrictSubtitleQcJson('{"a":1e309}').ok).toBe(false);
    // All 6 polluted keys (raw and escaped)
    for (const key of POLLUTED_OBJECT_KEYS) {
      expect(scanStrictSubtitleQcJson(`{"${key}":1}`).ok).toBe(false);
      const firstEsc = `\\u${key.charCodeAt(0).toString(16).padStart(4, "0")}${key.slice(1)}`;
      expect(scanStrictSubtitleQcJson(`{"${firstEsc}":1}`).ok).toBe(false);
    }
    // __quarantined rejected in single-pack mode
    expect(scanStrictSubtitleQcJson('{"__quarantined":true}').ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// S5: Storage Isolation, Quarantine Key Separation, 3-Point Rollback & Undo/Redo
// ---------------------------------------------------------------------------
describe("S5: 永続化ストアの分離・隔離・3 点ロールバック・Undo/Redo", () => {
  it("projectId 可逆分離・50 段 Undo/Redo・汚染キー 6 種ラウンドトリップ", () => {
    const storage = createMemoryStorage();
    subtitleTimingQcActions.resetForTesting(true, storage);
    expect(resolveSubtitleTimingQcProjectKey(null)).toBe("__default__");
    expect(resolveSubtitleTimingQcProjectKey("proj/a")).not.toBe(
      resolveSubtitleTimingQcProjectKey("proj/b"),
    );

    // Push > 50 edits to verify cap
    for (let i = 0; i < SUBTITLE_TIMING_QC_MAX_HISTORY + 5; i++) {
      const snapFrames = i % 7;
      const res = subtitleTimingQcActions.updateConfig("proj_hist", { snapFrames }, storage);
      expect(res.ok).toBe(true);
    }
    expect(subtitleTimingQcActions.getSnapshot("proj_hist", storage).undoCount).toBe(
      SUBTITLE_TIMING_QC_MAX_HISTORY,
    );
    expect(subtitleTimingQcActions.undo("proj_hist", storage).ok).toBe(true);
    expect(subtitleTimingQcActions.redo("proj_hist", storage).ok).toBe(true);

    // Round-trip all 6 polluted keys as projectIds via entry-array serialization
    for (const pk of POLLUTED_OBJECT_KEYS) {
      expect(subtitleTimingQcActions.updateConfig(pk, { snapFrames: 4 }, storage).ok).toBe(true);
    }
    subtitleTimingQcActions.resetForTesting(false, storage);
    for (const pk of POLLUTED_OBJECT_KEYS) {
      expect(subtitleTimingQcActions.getSnapshot(pk, storage).config.snapFrames).toBe(4);
    }
  });

  it("通常/隔離キー物理分離・非破壊ハイドレート・解除後リロード維持", () => {
    const storage = createMemoryStorage({
      [SUBTITLE_TIMING_QC_STORAGE_KEY]: JSON.stringify({
        version: 1,
        entries: [
          {
            projectKey: resolveSubtitleTimingQcProjectKey("healthy"),
            config: getSubtitleQcSample("en_doc_clean").config,
            updatedAt: "2026-12-24T00:00:00.000Z",
          },
        ],
      }),
      [SUBTITLE_TIMING_QC_QUARANTINE_KEY]: JSON.stringify({
        version: 1,
        entries: [
          {
            projectKey: resolveSubtitleTimingQcProjectKey("broken"),
            raw: { corrupt: true },
            reason: "破損テスト",
          },
        ],
      }),
    });
    subtitleTimingQcActions.resetForTesting(false, storage);
    const brokenSnap = subtitleTimingQcActions.getSnapshot("broken", storage);
    const healthySnap = subtitleTimingQcActions.getSnapshot("healthy", storage);
    // Read-only hydration: ZERO setItem / removeItem calls
    expect(storage.setItemCalls).toBe(0);
    expect(storage.removeItemCalls).toBe(0);
    expect(brokenSnap.quarantined).toBe(true);
    expect(healthySnap.quarantined).toBe(false);
    expect(healthySnap.config.profileId).toBe("netflix_en");
    // Writes blocked on quarantined project, allowed on healthy sibling
    expect(subtitleTimingQcActions.updateConfig("broken", { snapFrames: 5 }, storage).ok).toBe(
      false,
    );
    expect(subtitleTimingQcActions.updateConfig("healthy", { snapFrames: 5 }, storage).ok).toBe(
      true,
    );
    // Quarantine preserved across healthy sibling write
    expect(storage.rawMap.get(SUBTITLE_TIMING_QC_QUARANTINE_KEY)).toContain("broken");
    // Clear quarantine persists & removes quarantine key
    expect(subtitleTimingQcActions.clearProjectQuarantine("broken", storage).ok).toBe(true);
    expect(storage.rawMap.has(SUBTITLE_TIMING_QC_QUARANTINE_KEY)).toBe(false);
    subtitleTimingQcActions.resetForTesting(false, storage);
    expect(subtitleTimingQcActions.getSnapshot("broken", storage).quarantined).toBe(false);
  });

  it("サイレントリードバック不一致を含む両キー 3 点ロールバック & clearTopLevelCorruption 保護", () => {
    const baseData = JSON.stringify({
      version: 1,
      entries: [
        {
          projectKey: resolveSubtitleTimingQcProjectKey("p1"),
          config: getSubtitleQcSample("ja_drama_clean").config,
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
      ],
    });
    const inner = createMemoryStorage({ [SUBTITLE_TIMING_QC_STORAGE_KEY]: baseData });
    let corruptNextWrite = false;
    const flakyStorage: Storage = {
      ...inner,
      get length() {
        return inner.length;
      },
      clear: () => inner.clear(),
      key: (i) => inner.key(i),
      removeItem: (k) => inner.removeItem(k),
      getItem: (k) => inner.getItem(k),
      setItem: (k, v) => {
        if (corruptNextWrite && k === SUBTITLE_TIMING_QC_STORAGE_KEY) {
          corruptNextWrite = false; // Corrupt only the attempted write, not rollback
          inner.setItem(k, '{"silent":"mismatch"}');
          return;
        }
        inner.setItem(k, v);
      },
    };
    subtitleTimingQcActions.resetForTesting(false, flakyStorage);
    const before = subtitleTimingQcActions.getSnapshot("p1", flakyStorage);
    corruptNextWrite = true;
    const res = subtitleTimingQcActions.updateConfig("p1", { snapFrames: 6 }, flakyStorage);
    expect(res.ok).toBe(false);
    expect(inner.rawMap.get(SUBTITLE_TIMING_QC_STORAGE_KEY)).toBe(baseData);
    expect(subtitleTimingQcActions.getSnapshot("p1", flakyStorage).config.snapFrames).toBe(
      before.config.snapFrames,
    );
    expect(subtitleTimingQcActions.getSnapshot("p1", flakyStorage).undoCount).toBe(0);

    // clearTopLevelCorruption rollback preserves storageCorrupted & lastError
    const badRaw = "{corrupt-top";
    inner.rawMap.set(SUBTITLE_TIMING_QC_STORAGE_KEY, badRaw);
    subtitleTimingQcActions.resetForTesting(false, flakyStorage);
    const prevSnap = subtitleTimingQcActions.getSnapshot("p1", flakyStorage);
    expect(prevSnap.storageCorrupted).toBe(true);
    corruptNextWrite = true;
    const clrRes = subtitleTimingQcActions.clearTopLevelCorruption(flakyStorage);
    expect(clrRes.ok).toBe(false);
    const afterRollback = subtitleTimingQcActions.getSnapshot("p1", flakyStorage);
    expect(afterRollback.storageCorrupted).toBe(true);
    expect(afterRollback.lastError).toBe(prevSnap.lastError);
    expect(inner.rawMap.get(SUBTITLE_TIMING_QC_STORAGE_KEY)).toBe(badRaw);
    expect(SUBTITLE_QC_MAX_STORAGE_BYTES).toBe(4_194_304);
    expect(SUBTITLE_QC_MAX_STORAGE_NODES).toBe(100_000);

    // applyAutoRepair rejected on corrupted / quarantined storage
    expect(subtitleTimingQcActions.applyAutoRepair("p1", flakyStorage).ok).toBe(false);
    const qStore = createMemoryStorage({
      [SUBTITLE_TIMING_QC_QUARANTINE_KEY]: JSON.stringify({
        version: 1,
        entries: [
          {
            projectKey: resolveSubtitleTimingQcProjectKey("q1"),
            raw: { broken: true },
            reason: "隔離中",
          },
        ],
      }),
    });
    subtitleTimingQcActions.resetForTesting(false, qStore);
    expect(subtitleTimingQcActions.applyAutoRepair("q1", qStore).ok).toBe(false);

    // Combined > 100,000 nodes across normal + quarantine keys rejected
    const manyCues = Array.from({ length: 499 }, (_, i) => ({
      id: `c${i}`,
      startMs: i * 1000,
      endMs: i * 1000 + 800,
      text: "x",
    }));
    const hugeQStore = createMemoryStorage({
      [SUBTITLE_TIMING_QC_QUARANTINE_KEY]: JSON.stringify({
        version: 1,
        entries: [
          {
            projectKey: resolveSubtitleTimingQcProjectKey("big_q"),
            raw: Array.from({ length: 99_990 }, () => 0),
            reason: "大規模隔離",
          },
        ],
      }),
    });
    subtitleTimingQcActions.resetForTesting(false, hugeQStore);
    expect(subtitleTimingQcActions.updateConfig("p_ok", { cues: manyCues }, hugeQStore).ok).toBe(
      false,
    );

    // SSR / SecurityError storage leaves hydrated === false and rejects writes
    const prevLsDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });
    try {
      subtitleTimingQcActions.resetForTesting(false);
      expect(subtitleTimingQcActions.getSnapshot("ssr").hydrated).toBe(false);
      expect(subtitleTimingQcActions.updateConfig("ssr", { snapFrames: 3 }).ok).toBe(false);
    } finally {
      if (prevLsDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLsDesc);
      }
    }

    // prevRead failure early reject
    let failGet = false;
    const readFailBase = createMemoryStorage({
      [SUBTITLE_TIMING_QC_STORAGE_KEY]: baseData,
    });
    const readFailStorage: Storage = {
      ...readFailBase,
      get length() {
        return readFailBase.length;
      },
      clear: () => readFailBase.clear(),
      key: (i) => readFailBase.key(i),
      removeItem: (k) => readFailBase.removeItem(k),
      setItem: (k, v) => readFailBase.setItem(k, v),
      getItem: (k) => {
        if (failGet) throw new Error("Read failure");
        return readFailBase.getItem(k);
      },
    };
    subtitleTimingQcActions.resetForTesting(false, readFailStorage);
    subtitleTimingQcActions.getSnapshot("p1", readFailStorage);
    failGet = true;
    expect(subtitleTimingQcActions.updateConfig("p1", { snapFrames: 4 }, readFailStorage).ok).toBe(
      false,
    );
    failGet = false;
    expect(readFailBase.rawMap.get(SUBTITLE_TIMING_QC_STORAGE_KEY)).toBe(baseData);
  });
});

// ---------------------------------------------------------------------------
// S6: React 19 <StrictMode> + Modal + LIFO Escape + Disabled Quarantine + Key Guards
// ---------------------------------------------------------------------------
describe("S6: UI 実操作・StrictMode・モーダル・LIFO Escape・キー保護", () => {
  it("初期折りたたみ時は保存 I/O 0 回、展開→見本読込→自動整列→Undo→Redo が連動する", async () => {
    const doc = installMiniDom();
    const storage = createMemoryStorage();
    subtitleTimingQcActions.resetForTesting(true, storage);
    storage.setItemCalls = 0;
    storage.removeItemCalls = 0;
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    activeRoot = createRoot(container as unknown as Element);

    await act(async () => {
      activeRoot?.render(
        createElement(
          StrictMode,
          null,
          createElement(SubtitleTimingQcStudioPanel, { projectId: "ui_p1", storage }),
        ),
      );
    });
    expect(storage.setItemCalls).toBe(0);
    expect(storage.removeItemCalls).toBe(0);
    expect(mustQuery(container, '[data-testid="subqc-toggle"]').getAttribute("aria-expanded")).toBe(
      "false",
    );

    await act(async () => {
      mustQuery(container, '[data-testid="subqc-toggle"]').click();
    });
    expect(mustQuery(container, '[data-testid="subqc-toggle"]').getAttribute("aria-expanded")).toBe(
      "true",
    );
    // Load compound fail sample
    const sel = mustQuery(container, '[data-testid="subqc-sample-select"]');
    const selProps = findReactProps(sel);
    await act(async () => {
      sel.value = "shot_cross_overlap_fail";
      (selProps?.onChange as (e: unknown) => void)?.({ target: sel });
    });
    await act(async () => {
      mustQuery(container, '[data-testid="subqc-load-sample-btn"]').click();
    });
    expect(mustQuery(container, '[data-testid="subqc-verdict-badge"]').textContent).toBe("fail");

    await act(async () => {
      mustQuery(container, '[data-testid="subqc-autorepair-btn"]').click();
    });
    expect(subtitleTimingQcActions.getSnapshot("ui_p1", storage).undoCount).toBe(2);
    await act(async () => {
      mustQuery(container, '[data-testid="subqc-undo-btn"]').click();
    });
    expect(subtitleTimingQcActions.getSnapshot("ui_p1", storage).redoCount).toBe(1);
    await act(async () => {
      mustQuery(container, '[data-testid="subqc-redo-btn"]').click();
    });
    expect(subtitleTimingQcActions.getSnapshot("ui_p1", storage).redoCount).toBe(0);
  });

  it("親 disabled={true} でも破損バナー可視・ボタン無効化、確認モーダル 2 連打防止・LIFO Escape", async () => {
    const doc = installMiniDom();
    const storage = createMemoryStorage({
      [SUBTITLE_TIMING_QC_STORAGE_KEY]: "{broken-json",
    });
    subtitleTimingQcActions.resetForTesting(false, storage);
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    activeRoot = createRoot(container as unknown as Element);

    await act(async () => {
      activeRoot?.render(
        createElement(SubtitleTimingQcStudioPanel, {
          projectId: "p_dis",
          storage,
          disabled: true,
        }),
      );
    });
    expect(mustQuery(container, '[data-testid="subqc-corruption-banner"]')).toBeTruthy();
    expect(mustQuery(container, '[data-testid="subqc-open-recovery-btn"]').disabled).toBe(true);

    // Re-render enabled to open confirm modal and test Escape + double click lock
    await act(async () => {
      activeRoot?.render(
        createElement(SubtitleTimingQcStudioPanel, {
          projectId: "p_dis",
          storage,
          disabled: false,
        }),
      );
    });
    await act(async () => {
      mustQuery(container, '[data-testid="subqc-open-recovery-btn"]').click();
    });
    expect(mustQuery(container, '[data-testid="subqc-recovery-modal"]')).toBeTruthy();
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(container.querySelector('[data-testid="subqc-recovery-modal"]')).toBeNull();

    // Same-batch double click on confirm executes clearTopLevelCorruption exactly once
    const clearSpy = vi.spyOn(subtitleTimingQcActions, "clearTopLevelCorruption");
    await act(async () => {
      mustQuery(container, '[data-testid="subqc-open-recovery-btn"]').click();
    });
    await act(async () => {
      const confirmBtn = mustQuery(container, '[data-testid="subqc-recovery-confirm"]');
      confirmBtn.click();
      confirmBtn.click();
    });
    expect(clearSpy).toHaveBeenCalledTimes(1);
    clearSpy.mockRestore();

    // Blob 3-point validation: unsafe URL is NOT revoked & role="alert" is NOT overwritten by status
    const prevCreate = URL.createObjectURL;
    const prevRevoke = URL.revokeObjectURL;
    const revokeSpy = vi.fn();
    URL.createObjectURL = vi.fn(() => "javascript:alert(1)");
    URL.revokeObjectURL = revokeSpy;
    try {
      await act(async () => {
        mustQuery(container, '[data-testid="subqc-toggle"]').click();
      });
      await act(async () => {
        mustQuery(container, '[data-testid="subqc-export-json"]').click();
      });
      expect(revokeSpy).not.toHaveBeenCalled();
      expect(mustQuery(container, '[data-testid="subqc-alert"]')).toBeTruthy();
      expect(container.querySelector('[data-testid="subqc-status"]')).toBeNull();
    } finally {
      URL.createObjectURL = prevCreate;
      URL.revokeObjectURL = prevRevoke;
    }

    // IME / repeat key non-block (defaultPrevented === false) + click consume + pointerdown release
    const sampleBtn = mustQuery(container, '[data-testid="subqc-load-sample-btn"]');
    const sampleProps = findReactProps(sampleBtn);
    const loadSpy = vi.spyOn(subtitleTimingQcActions, "loadSample");
    let prevented = false;
    await act(async () => {
      (sampleProps?.onKeyDown as (e: unknown) => void)?.({
        key: "Enter",
        repeat: true,
        defaultPrevented: false,
        currentTarget: sampleBtn,
        preventDefault() {
          prevented = true;
        },
        nativeEvent: { isComposing: false },
      });
    });
    expect(prevented).toBe(false);
    await act(async () => {
      sampleBtn.click(); // consumed because repeat Enter blocked target
    });
    expect(loadSpy).not.toHaveBeenCalled();
    await act(async () => {
      (sampleProps?.onPointerDown as (e: unknown) => void)?.({ currentTarget: sampleBtn });
      sampleBtn.click();
    });
    expect(loadSpy).toHaveBeenCalledTimes(1);
    loadSpy.mockRestore();

    // FileReader > 1 MiB early reject before readAsText
    const fileInput = mustQuery(container, '[data-testid="subqc-file-input"]');
    const fileProps = findReactProps(fileInput);
    const bigFile = new File(["x".repeat(SUBTITLE_QC_MAX_PACK_BYTES + 1)], "huge.json", {
      type: "application/json",
    });
    await act(async () => {
      (fileProps?.onChange as (e: unknown) => void)?.({
        target: { files: [bigFile], value: "huge.json" },
      });
    });
    expect(mustQuery(container, '[data-testid="subqc-alert"]').textContent).toContain("上限");
  });
});

// ---------------------------------------------------------------------------
// S7: Static Theme Tokens, ZERO window keydown, Non-destructive Mounting
// ---------------------------------------------------------------------------
describe("S7: 静的テーマ・設計契約 & SSR", () => {
  it("theme.css 変数のみ使用、ハードコード色・10px 未満・禁止 opacity・window keydown ゼロ", () => {
    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/features/timeline/SubtitleTimingQcStudioPanel.tsx"),
      "utf8",
    );
    const panelCodeOnly = panelSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    expect(panelCodeOnly).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    expect(panelCodeOnly).not.toContain("rgba(");
    expect(panelCodeOnly).not.toMatch(/text-\[[0-9]px\]/);
    expect(panelCodeOnly).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelCodeOnly).not.toContain('window.addEventListener("keydown"');
    expect(panelSrc).toContain('role="alert"');
    expect(panelSrc).toContain("WeakSet");

    // SSR renders cleanly without touching localStorage
    const html = renderToStaticMarkup(
      createElement(SubtitleTimingQcStudioPanel, { projectId: "ssr_p1", storage: null }),
    );
    expect(html).toContain('data-testid="subqc-panel"');
    expect(html).toContain('aria-expanded="false"');
  });
});
