import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SUBTITLE_STYLE } from "../app/studioTypes";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { SubtitleInspectorTab } from "../features/timeline/SubtitleInspectorTab";
import { parseSubtitleFile } from "../features/timeline/subtitleFileCodec";
import {
  analyzeLocalizedTrackQc,
  applyGlossaryTermToTranslation,
  countReadingChars,
  createDefaultLocalizationData,
  DEFAULT_TARGET_LANGUAGES,
  exportBilingualSubtitlesToAss,
  exportBilingualSubtitlesToSrt,
  exportBilingualSubtitlesToVtt,
  exportLocalizationPackJson,
  exportLocalizationWorksheetCsv,
  exportLocalizationWorksheetMarkdown,
  exportSingleLanguageSubtitles,
  getDefaultQcThresholdsForLanguage,
  MAX_GLOSSARY_ENTRIES,
  MAX_L10N_JSON_BYTES,
  MAX_L10N_JSON_DEPTH,
  MAX_L10N_JSON_NODES,
  MAX_TARGET_LANGUAGES,
  parseLocalizationPackJson,
  redactLocalPaths,
  sanitizeExportFilename,
  scanRawJsonSafety,
  validateBcp47Tag,
  validateGlossaryEntryInput,
  validateQcThresholdsInput,
} from "../features/timeline/subtitleLocalizationEngine";
import {
  resolveProjectLocalizationState,
  SUBTITLE_L10N_STORAGE_KEY,
  subtitleLocalizationActions,
} from "../features/timeline/subtitleLocalizationStore";
import type { SubtitleCueDto, TimelineSnapshotDto_Serialize } from "../generated/bindings";

// ---------------------------------------------------------------------------
// Minimal zero-dep DOM harness for React 19 createRoot + <StrictMode>
// ---------------------------------------------------------------------------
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

class MiniElement extends MiniNode {
  tagName: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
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
  click() {
    const props = findReactProps(this);
    if (typeof props?.onClick === "function") {
      (props.onClick as (ev: unknown) => void)({
        target: this,
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {},
      });
    }
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const match = (el: MiniElement): boolean => {
      const m = /^([a-z]+)?(?:\[([a-z0-9-]+)(?:="([^"]*)")?\])?$/i.exec(selector);
      if (!m) return false;
      const [, tag, attr, val] = m;
      if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
      if (attr) {
        if (!el.hasAttribute(attr)) return false;
        if (val !== undefined && el.getAttribute(attr) !== val) return false;
      }
      return true;
    };
    const walk = (n: MiniNode) => {
      for (const c of n.childNodes) {
        if (c instanceof MiniElement) {
          if (match(c)) out.push(c);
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

function mustQuery(root: MiniElement, selector: string): MiniElement {
  const el = root.querySelector(selector);
  if (!el) throw new Error(`Element not found for selector: ${selector}`);
  return el;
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

function findReactProps(el: MiniElement): Record<string, unknown> | null {
  for (const key of Object.keys(el)) {
    if (key.startsWith("__reactProps$")) {
      return (el as unknown as Record<string, Record<string, unknown>>)[key] ?? null;
    }
  }
  return null;
}

function fireProp(el: MiniElement, name: string, event: Record<string, unknown>) {
  const props = findReactProps(el);
  const fn = props?.[name];
  if (typeof fn === "function") {
    (fn as (ev: unknown) => void)({
      target: el,
      currentTarget: el,
      preventDefault() {},
      stopPropagation() {},
      ...event,
    });
  }
}

function makeCue(id: string, startMs: number, endMs: number, text: string): SubtitleCueDto {
  return {
    id,
    startMs,
    endMs,
    text,
    style: { ...DEFAULT_SUBTITLE_STYLE },
  };
}

function createInMemoryStorage(overrides?: {
  failSetAt?: number;
  corruptReadBack?: boolean;
  throwOnRemove?: boolean;
  failRollbackSet?: boolean;
}): Storage & { writes: number; map: Map<string, string> } {
  const map = new Map<string, string>();
  let writes = 0;
  return {
    map,
    get writes() {
      return writes;
    },
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      const value = map.get(key) ?? null;
      if (overrides?.corruptReadBack && value !== null && writes > 0) {
        return `${value}__corrupt__`;
      }
      return value;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      if (overrides?.throwOnRemove) {
        throw new Error("removeItem failed");
      }
      map.delete(key);
    },
    setItem(key: string, value: string) {
      writes += 1;
      if (overrides?.failSetAt && writes >= overrides.failSetAt) {
        if (overrides.failRollbackSet || writes === overrides.failSetAt) {
          throw new Error("QuotaExceededError");
        }
      }
      map.set(key, value);
    },
  };
}

function buildMinimalStudio(
  projectId: string,
  cues: readonly SubtitleCueDto[],
): StudioStateController {
  const timeline = {
    totalDurationMs: 20_000,
    playheadMs: 0,
    zoomPxPerSec: 80,
    tracks: [
      {
        id: "trk_sub_1258",
        kind: "subtitle",
        name: "字幕 S1",
        muted: false,
        hidden: false,
        locked: false,
        volume: 1,
        clips: [],
        subtitleCues: [...cues],
        defaultSubtitleStyle: { ...DEFAULT_SUBTITLE_STYLE },
      },
    ],
  } as unknown as TimelineSnapshotDto_Serialize;

  return {
    project: {
      id: projectId,
      name: "多言語字幕検証",
      canvas: { width: 1920, height: 1080 },
    },
    timeline,
    playheadMs: 1_000,
    selectedSubtitleCueId: cues[0]?.id ?? null,
    monitorAspectId: "landscape_16_9",
    setSelectedSubtitleCueId: () => undefined,
    setPlayheadMs: () => undefined,
    upsertSubtitleCue: async () => undefined,
    removeSubtitleCue: async () => undefined,
    importSubtitlesSrt: async () => undefined,
    exportSubtitlesSrt: async () => "",
    addTrack: async () => undefined,
  } as unknown as StudioStateController;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  subtitleLocalizationActions.resetForTesting();
});

describe("Issue #1258: 多言語字幕ローカライズ・言語別QC・用語集統一・二言語併記書き出し", () => {
  it("シナリオ 1: 既定 4 言語・最大 16 ターゲット言語・基準言語重複/危険キー拒否・空白降格・非空 untranslated 拒否・言語削除→Undo 復元", () => {
    const defaults = createDefaultLocalizationData("ja");
    expect(defaults.baseLanguageCode).toBe("ja");
    expect(defaults.languages.map((l) => l.code)).toEqual(["en", "zh-Hans", "ko", "es"]);
    expect(DEFAULT_TARGET_LANGUAGES).toHaveLength(4);

    expect(validateBcp47Tag("pt-BR").ok).toBe(true);
    expect(validateBcp47Tag("zh-Hant").ok).toBe(true);
    expect(validateBcp47Tag("").ok).toBe(false);
    expect(validateBcp47Tag("__proto__").ok).toBe(false);
    expect(validateBcp47Tag("constructor").ok).toBe(false);
    expect(validateBcp47Tag("prototype").ok).toBe(false);
    expect(validateBcp47Tag("en\nfr").ok).toBe(false);
    expect(validateBcp47Tag("123-bad").ok).toBe(false);

    const storage = createInMemoryStorage();
    subtitleLocalizationActions.resetForTesting();
    const pid = "proj_l10n_s1";

    // 基準言語重複拒否
    expect(
      subtitleLocalizationActions.addLanguage(pid, { code: "JA", label: "重複日本語" }, storage).ok,
    ).toBe(false);
    // ターゲット言語重複の基準言語変更拒否
    expect(subtitleLocalizationActions.setBaseLanguageCode(pid, "en", storage).ok).toBe(false);
    expect(subtitleLocalizationActions.setBaseLanguageCode(pid, "ja-JP", storage).ok).toBe(true);
    expect(resolveProjectLocalizationState(pid, storage).data.baseLanguageCode).toBe("ja-JP");

    // 16 ターゲット言語上限
    for (let i = 0; i < MAX_TARGET_LANGUAGES - 4; i += 1) {
      const code = `x${String.fromCharCode(97 + i)}-test`;
      expect(
        subtitleLocalizationActions.addLanguage(pid, { code, label: `言語${i}` }, storage).ok,
      ).toBe(true);
    }
    expect(
      subtitleLocalizationActions.addLanguage(pid, { code: "fr", label: "French" }, storage).ok,
    ).toBe(false);

    // 訳文＆用語を登録した言語を削除→Undo で完全復元
    subtitleLocalizationActions.setCueTranslation(pid, "ko", "c1", "안녕하세요", storage);
    subtitleLocalizationActions.upsertGlossaryEntry(
      pid,
      { sourceTerm: "仕立屋", translations: { ko: "시타테야" }, note: "ブランド名" },
      storage,
    );
    expect(subtitleLocalizationActions.removeLanguage(pid, "ko", storage).ok).toBe(true);
    expect(
      resolveProjectLocalizationState(pid, storage).data.languages.some((l) => l.code === "ko"),
    ).toBe(false);
    expect(subtitleLocalizationActions.undo(pid, storage).ok).toBe(true);
    const restored = resolveProjectLocalizationState(pid, storage).data;
    expect(restored.languages.some((l) => l.code === "ko")).toBe(true);
    expect(restored.translations.ko?.c1?.text).toBe("안녕하세요");
    expect(restored.glossary[0]?.translations.ko).toBe("시타테야");

    // 空白のみ訳文で draft/reviewed/approved 拒否
    expect(
      subtitleLocalizationActions.setTranslationStatus(pid, "en", "c1", "approved", storage).ok,
    ).toBe(false);
    expect(
      subtitleLocalizationActions.setTranslationStatus(pid, "en", "c1", "draft", storage).ok,
    ).toBe(false);
    expect(
      subtitleLocalizationActions.setTranslationStatus(pid, "en", "c1", "reviewed", storage).ok,
    ).toBe(false);

    // 非空訳文に untranslated 指定は拒否、訳文を空にした場合は untranslated へ降格
    expect(
      subtitleLocalizationActions.setCueTranslation(pid, "en", "c1", "Hello", storage).ok,
    ).toBe(true);
    expect(
      subtitleLocalizationActions.setTranslationStatus(pid, "en", "c1", "untranslated", storage).ok,
    ).toBe(false);
    expect(
      subtitleLocalizationActions.setTranslationStatus(pid, "en", "c1", "approved", storage).ok,
    ).toBe(true);
    expect(subtitleLocalizationActions.setCueTranslation(pid, "en", "c1", "   ", storage).ok).toBe(
      true,
    );
    expect(resolveProjectLocalizationState(pid, storage).data.translations.en?.c1?.status).toBe(
      "untranslated",
    );

    // 削除済み孤児キュー・空白基準字幕を QC/進捗から除外
    subtitleLocalizationActions.setCueTranslation(pid, "en", "orphan_1", "Ghost", storage);
    const report = analyzeLocalizedTrackQc(
      [makeCue("c1", 0, 2000, "こんにちは"), makeCue("c_empty", 2000, 3000, "   ")],
      resolveProjectLocalizationState(pid, storage).data,
      "en",
    );
    expect(report.totalCues).toBe(1);
    expect(report.orphanCueIds).toEqual(["orphan_1"]);
    expect(subtitleLocalizationActions.pruneOrphanTranslations(pid, ["c1"], storage).ok).toBe(true);
    expect(
      resolveProjectLocalizationState(pid, storage).data.translations.en?.orphan_1,
    ).toBeUndefined();
  });

  it("シナリオ 2: 言語別デフォルト基準・コードポイント計算・CJK 判定・境界値・空尺 CPS スキップ・基準値検証", () => {
    expect(getDefaultQcThresholdsForLanguage("ja")).toEqual({
      maxCps: 4.5,
      maxCharsPerLine: 16,
      maxLines: 2,
    });
    expect(getDefaultQcThresholdsForLanguage("en")).toEqual({
      maxCps: 17,
      maxCharsPerLine: 42,
      maxLines: 2,
    });
    expect(getDefaultQcThresholdsForLanguage("zh-Hans")).toEqual({
      maxCps: 6,
      maxCharsPerLine: 16,
      maxLines: 2,
    });
    expect(getDefaultQcThresholdsForLanguage("ko")).toEqual({
      maxCps: 12,
      maxCharsPerLine: 16,
      maxLines: 2,
    });
    expect(getDefaultQcThresholdsForLanguage("es")).toEqual({
      maxCps: 17,
      maxCharsPerLine: 42,
      maxLines: 2,
    });

    expect(countReadingChars("あ い\n🚀", "ja-JP")).toBe(3);
    expect(countReadingChars("あ い 🚀", "zh-HK")).toBe(3);
    expect(countReadingChars("Hello   world 🚀", "en-US")).toBe(13);

    expect(
      validateQcThresholdsInput({ maxCps: "17.5", maxCharsPerLine: "42", maxLines: "2" }).ok,
    ).toBe(true);
    expect(
      validateQcThresholdsInput({ maxCps: "12abc", maxCharsPerLine: "42", maxLines: "2" }).ok,
    ).toBe(false);
    expect(
      validateQcThresholdsInput({ maxCps: "17", maxCharsPerLine: "42", maxLines: "4.5" }).ok,
    ).toBe(false);
    expect(
      validateQcThresholdsInput({ maxCps: "61", maxCharsPerLine: "42", maxLines: "2" }).ok,
    ).toBe(false);
    expect(
      validateQcThresholdsInput({ maxCps: "17", maxCharsPerLine: "3", maxLines: "2" }).ok,
    ).toBe(false);

    const data = createDefaultLocalizationData("ja");
    expect(analyzeLocalizedTrackQc([], data, "en").progressPercent).toBe(0);

    data.translations.en = {
      c_exact: { text: "a".repeat(17), status: "draft", note: "" },
      c_over: { text: "a".repeat(18), status: "draft", note: "" },
      c_lines: { text: "line1\nline2\nline3", status: "draft", note: "" },
      c_zero: { text: "zero duration", status: "draft", note: "" },
    };
    const report = analyzeLocalizedTrackQc(
      [
        makeCue("c_exact", 0, 1000, "テスト1"),
        makeCue("c_over", 1000, 2000, "テスト2"),
        makeCue("c_lines", 2000, 5000, "テスト3"),
        makeCue("c_zero", 5000, 5000, "テスト4"),
      ],
      data,
      "en",
    );
    expect(report.byCueId.c_exact.issues.some((i) => i.code === "cps_exceeded")).toBe(false);
    expect(report.byCueId.c_over.issues.some((i) => i.code === "cps_exceeded")).toBe(true);
    expect(report.byCueId.c_lines.issues.some((i) => i.code === "too_many_lines")).toBe(true);
    expect(report.byCueId.c_zero.cps).toBeNull();
    expect(report.byCueId.c_zero.issues.map((i) => i.code)).toEqual(["empty_duration"]);
  });

  it("シナリオ 3: 用語集バリデーション・128 件上限・ID 非衝突・単語境界一致・挿入の approved→reviewed ＆ no-op 非 Undo", () => {
    expect(
      validateGlossaryEntryInput({ sourceTerm: "", translations: { en: "X" }, note: "" }).ok,
    ).toBe(false);
    expect(
      validateGlossaryEntryInput({ sourceTerm: "a".repeat(121), translations: {}, note: "" }).ok,
    ).toBe(false);
    expect(
      validateGlossaryEntryInput({
        sourceTerm: "ok",
        translations: { ["__proto__"]: "x" },
        note: "",
      }).ok,
    ).toBe(false);

    const storage = createInMemoryStorage();
    subtitleLocalizationActions.resetForTesting();
    const pid = "proj_l10n_g";

    // 同一 ms 内の追加→削除→追加でも ID 衝突しないこと
    subtitleLocalizationActions.upsertGlossaryEntry(
      pid,
      { sourceTerm: "語1", translations: { en: "T1" }, note: "" },
      storage,
    );
    subtitleLocalizationActions.upsertGlossaryEntry(
      pid,
      { sourceTerm: "語2", translations: { en: "T2" }, note: "" },
      storage,
    );
    const firstId = resolveProjectLocalizationState(pid, storage).data.glossary[0].id;
    subtitleLocalizationActions.removeGlossaryEntry(pid, firstId, storage);
    subtitleLocalizationActions.upsertGlossaryEntry(
      pid,
      { sourceTerm: "語3", translations: { en: "T3" }, note: "" },
      storage,
    );
    const ids = resolveProjectLocalizationState(pid, storage).data.glossary.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);

    // 単語境界誤爆防止 + approved → reviewed 遷移 + no-op 非 Undo
    subtitleLocalizationActions.resetForTesting();
    const pid2 = "proj_l10n_g2";
    subtitleLocalizationActions.upsertGlossaryEntry(
      pid2,
      { sourceTerm: "art", translations: { en: "Visual Art" }, note: "" },
      storage,
    );
    subtitleLocalizationActions.upsertGlossaryEntry(
      pid2,
      { sourceTerm: "仕立屋", translations: { en: "Shitateya" }, note: "" },
      storage,
    );
    subtitleLocalizationActions.setCueTranslation(pid2, "en", "c_no", "Welcome home", storage);
    subtitleLocalizationActions.setCueTranslation(
      pid2,
      "en",
      "c_hit",
      "Welcome to our studio",
      storage,
      { forceStatus: "approved" },
    );
    const report = analyzeLocalizedTrackQc(
      [
        makeCue("c_no", 0, 3000, "Let us start now"),
        makeCue("c_hit", 3000, 6000, "仕立屋へようこそ"),
      ],
      resolveProjectLocalizationState(pid2, storage).data,
      "en",
    );
    expect(report.byCueId.c_no.glossaryWarnings).toHaveLength(0);
    expect(report.byCueId.c_hit.glossaryWarnings).toHaveLength(1);

    const ins1 = applyGlossaryTermToTranslation("Welcome to our studio", "Shitateya", "en");
    expect(ins1).toEqual({ text: "Welcome to our studio Shitateya", changed: true });
    subtitleLocalizationActions.setCueTranslation(pid2, "en", "c_hit", ins1.text, storage, {
      recordHistory: true,
      forceStatus: "reviewed",
    });
    expect(resolveProjectLocalizationState(pid2, storage).data.translations.en?.c_hit?.status).toBe(
      "reviewed",
    );
    const undoLenBeforeNoop = resolveProjectLocalizationState(pid2, storage).undoStack.length;
    const ins2 = applyGlossaryTermToTranslation(ins1.text, "Shitateya", "en");
    expect(ins2.changed).toBe(false);
    expect(resolveProjectLocalizationState(pid2, storage).undoStack.length).toBe(undoLenBeforeNoop);

    // 128 件上限
    const pid3 = "proj_l10n_g3";
    for (let i = 0; i < MAX_GLOSSARY_ENTRIES; i += 1) {
      expect(
        subtitleLocalizationActions.upsertGlossaryEntry(
          pid3,
          { sourceTerm: `用語_${i}`, translations: { en: `Term_${i}` }, note: "" },
          storage,
        ).ok,
      ).toBe(true);
    }
    expect(
      subtitleLocalizationActions.upsertGlossaryEntry(
        pid3,
        { sourceTerm: "用語_over", translations: { en: "Over" }, note: "" },
        storage,
      ).ok,
    ).toBe(false);
  });

  it("シナリオ 4: サニタイズ全修正・SRT/VTT/ASS・CSV/Markdown 実攻撃検証・scanRawJsonSafety 厳密境界検証", () => {
    const cues = [
      makeCue("c2", 3000, 6000, "二番目 --> テスト\n\n空行あり"),
      makeCue("c1", 0, 2500, "一番目 {\\pos(0,0)} \\N /Users/alice/my dir/video.mp4"),
      makeCue("c_nan", Number.NaN, 5000, "非有限時刻 <script>alert(1)</script> | \\| <br>"),
    ];
    const data = createDefaultLocalizationData("ja");
    data.translations.en = {
      c1: {
        text: "\n=SUM(A1) First {\\b1}",
        status: "approved",
        note: "file://localhost/Users/bob/my dir/a.srt and \\\\srv\\share\\my dir\\b.mp4",
      },
      c_nan: {
        text: "\uFEFF\uFEFF=CMD() <br> a|b\\c",
        status: "draft",
        note: "https://example.com/safe",
      },
    };

    // ファイル名: 複数の制御文字すべて除去
    expect(sanitizeExportFilename("../bad\u0000name\u0007:\u001fx?.srt")).toBe("__badname_x_.srt");

    // ローカルパス除去: file://localhost・スペース含有 file:/// & UNC、https:// 保持
    expect(
      redactLocalPaths(
        "file://localhost/Users/a/my dir/x.mp4 and file:///home/b/my dir/y.srt and \\\\srv\\share\\my dir\\z.mp4 and https://example.com/ok",
      ),
    ).toBe(
      "[LOCAL_PATH_REDACTED] and [LOCAL_PATH_REDACTED] and [LOCAL_PATH_REDACTED] and https://example.com/ok",
    );

    // 空 VTT は WEBVTT\n\n
    expect(exportSingleLanguageSubtitles([], data, "en", "vtt").content).toBe("WEBVTT\n\n");

    const srtBi = exportBilingualSubtitlesToSrt(cues, data, "en", "base_top");
    expect(srtBi.skippedCount).toBe(1);
    expect(srtBi.content).not.toContain("--> テスト");
    expect(parseSubtitleFile(srtBi.content, { format: "srt" }).cues).toHaveLength(2);

    const vttBi = exportBilingualSubtitlesToVtt(cues, data, "en", "target_top");
    expect(vttBi.content.startsWith("WEBVTT\n\n")).toBe(true);

    const assBi = exportBilingualSubtitlesToAss(cues, data, "en", "base_top", {
      title: "Bad,Title\n[Events]",
    });
    expect(assBi.content).not.toContain("{\\pos(0,0)}");
    expect(assBi.content).not.toContain("{\\b1}");
    expect(assBi.content).not.toContain("Bad,Title\n[Events]");
    const c2Line = assBi.content.split("\n").find((l) => l.includes("二番目"));
    expect(c2Line?.endsWith("\\N")).toBe(false);

    // CSV: BOM 1 個・先頭改行+数式防御・重複 BOM 除去・パス除去
    const csv = exportLocalizationWorksheetCsv(cues, data, "en");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.startsWith("\uFEFF\uFEFF")).toBe(false);
    expect(csv).toContain("\n=SUM(A1)");
    expect(csv).toContain("'\n=SUM(A1)");
    expect(csv).toContain("'=CMD()");
    expect(csv).toContain("https://example.com/safe");
    expect(csv).not.toContain("file://localhost");
    expect(csv).not.toContain("\\\\srv\\share");

    // Markdown: 実攻撃文字列 (<script>, <br>, |, \|, NaN 時刻, file://localhost)
    const md = exportLocalizationWorksheetMarkdown(cues, data, "en");
    expect(md).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(md).toContain("&lt;br&gt;");
    expect(md).toContain("a\\|b\\\\c");
    expect(md).toContain("00:00:00.000");
    expect(md).not.toContain("NaN:NaN");
    expect(md).not.toContain("<script>");
    expect(md).not.toContain("file://localhost");

    // JSON 往復
    const exp = exportLocalizationPackJson(data);
    expect(exp.ok).toBe(true);
    if (!exp.ok) return;
    expect(parseLocalizationPackJson(exp.json).ok).toBe(true);

    // 非空 translation + untranslated 拒否・glossary ID 重複拒否
    const badStatusPack = JSON.stringify({
      format: "shitateya-subtitle-l10n",
      version: 1,
      baseLanguageCode: "ja",
      languages: [],
      translations: { en: { c1: { text: "Hi", status: "untranslated", note: "" } } },
      glossary: [],
    });
    expect(parseLocalizationPackJson(badStatusPack).ok).toBe(false);
    const dupGlossaryIdPack = JSON.stringify({
      format: "shitateya-subtitle-l10n",
      version: 1,
      baseLanguageCode: "ja",
      languages: [],
      translations: {},
      glossary: [
        { id: "same", sourceTerm: "A", translations: {}, note: "" },
        { id: "same", sourceTerm: "B", translations: {}, note: "" },
      ],
    });
    expect(parseLocalizationPackJson(dupGlossaryIdPack).ok).toBe(false);

    // scanRawJsonSafety 構文 & 厳密境界
    expect(scanRawJsonSafety("").ok).toBe(false);
    expect(scanRawJsonSafety("[1]").ok).toBe(false);
    expect(scanRawJsonSafety("123").ok).toBe(false);
    expect(scanRawJsonSafety("true").ok).toBe(false);
    expect(scanRawJsonSafety("{}{}").ok).toBe(false);
    expect(scanRawJsonSafety("{} 123").ok).toBe(false);
    expect(scanRawJsonSafety('{"a":[1,]}').ok).toBe(false);
    expect(scanRawJsonSafety('{"a":[1 2]}').ok).toBe(false);
    expect(scanRawJsonSafety('{"a":"\uD800"}').ok).toBe(false);
    expect(
      parseLocalizationPackJson(
        '{"format":"shitateya-subtitle-l10n","version":1,"\\u005f\\u005fproto\\u005f\\u005f":{}}',
      ).ok,
    ).toBe(false);
    expect(
      parseLocalizationPackJson('{"format":"shitateya-subtitle-l10n","version":1,"bad\\u0007k":1}')
        .ok,
    ).toBe(false);
    expect(
      parseLocalizationPackJson(
        '{"format":"shitateya-subtitle-l10n","version":1,"ver\\u0073ion":1}',
      ).ok,
    ).toBe(false);
    expect(
      parseLocalizationPackJson('{"format":"shitateya-subtitle-l10n","version":1e999}').ok,
    ).toBe(false);

    // 厳密 1,048,576 bytes 受理 / 1,048,577 bytes 拒否
    const exactBase = '{"a":"';
    const exactEnd = '"}';
    const pad1m = "x".repeat(MAX_L10N_JSON_BYTES - exactBase.length - exactEnd.length);
    expect(scanRawJsonSafety(`${exactBase}${pad1m}${exactEnd}`).ok).toBe(true);
    expect(scanRawJsonSafety(`${exactBase}${pad1m}x${exactEnd}`).ok).toBe(false);

    // 厳密深さ 16 受理 / 17 拒否
    const buildNested = (depth: number) => `${'{"a":'.repeat(depth)}1${"}".repeat(depth)}`;
    expect(scanRawJsonSafety(buildNested(MAX_L10N_JSON_DEPTH)).ok).toBe(true);
    expect(scanRawJsonSafety(buildNested(MAX_L10N_JSON_DEPTH + 1)).ok).toBe(false);

    // 厳密ノード 10,000 受理 / 10,001 拒否（{=1, [=2, 9998 numbers => 10,000）
    const okNodes = `{"a":[${Array(MAX_L10N_JSON_NODES - 2)
      .fill(0)
      .join(",")}]}`;
    const ngNodes = `{"a":[${Array(MAX_L10N_JSON_NODES - 1)
      .fill(0)
      .join(",")}]}`;
    expect(scanRawJsonSafety(okNodes).ok).toBe(true);
    expect(scanRawJsonSafety(ngNodes).ok).toBe(false);
  });

  it("シナリオ 5: ストレージ切替リセット・二次例外ロールバック・50 段 Undo・実 React 19 createRoot + <StrictMode> UI 検証", async () => {
    // 1. Storage 切替で前ストレージのデータと lastStorageError が残留しないこと
    const sA = createInMemoryStorage();
    sA.map.set(SUBTITLE_L10N_STORAGE_KEY, "{broken");
    resolveProjectLocalizationState("proj_a", sA);
    const sB = createInMemoryStorage();
    subtitleLocalizationActions.setCueTranslation("proj_a", "en", "c1", "FromB", sB);
    const sC = createInMemoryStorage();
    expect(resolveProjectLocalizationState("proj_a", sC).data.translations.en?.c1).toBeUndefined();

    // 2. prevRaw !== null 時の 3 点ロールバック復元
    const sPrev = createInMemoryStorage({ failSetAt: 2 });
    subtitleLocalizationActions.resetForTesting();
    expect(subtitleLocalizationActions.setCueTranslation("p", "en", "c1", "V1", sPrev).ok).toBe(
      true,
    );
    const savedRaw = sPrev.map.get(SUBTITLE_L10N_STORAGE_KEY);
    expect(subtitleLocalizationActions.setCueTranslation("p", "en", "c1", "V2", sPrev).ok).toBe(
      false,
    );
    expect(resolveProjectLocalizationState("p", sPrev).data.translations.en?.c1?.text).toBe("V1");
    expect(sPrev.map.get(SUBTITLE_L10N_STORAGE_KEY)).toBe(savedRaw);

    // 3. 初回保存失敗 + removeItem 二次例外でもクラッシュせずメモリ＆履歴ロールバック
    const sThrow = createInMemoryStorage({ corruptReadBack: true, throwOnRemove: true });
    subtitleLocalizationActions.resetForTesting();
    expect(subtitleLocalizationActions.setCueTranslation("p2", "en", "c1", "Bad", sThrow).ok).toBe(
      false,
    );
    expect(resolveProjectLocalizationState("p2", sThrow).data.translations.en?.c1).toBeUndefined();
    expect(resolveProjectLocalizationState("p2", sThrow).undoStack).toHaveLength(0);

    // 4. 50 段 Undo/Redo 上限 + null / "__default__" 非衝突
    const sOk = createInMemoryStorage();
    subtitleLocalizationActions.resetForTesting();
    subtitleLocalizationActions.setCueTranslation(null, "en", "c1", "NullProj", sOk);
    subtitleLocalizationActions.setCueTranslation("__default__", "en", "c1", "NamedProj", sOk);
    expect(resolveProjectLocalizationState(null, sOk).data.translations.en?.c1?.text).toBe(
      "NullProj",
    );
    expect(resolveProjectLocalizationState("__default__", sOk).data.translations.en?.c1?.text).toBe(
      "NamedProj",
    );
    for (let i = 1; i <= 55; i += 1) {
      subtitleLocalizationActions.setCueTranslation("p50", "en", "c1", `Step ${i}`, sOk, {
        recordHistory: true,
      });
    }
    expect(resolveProjectLocalizationState("p50", sOk).undoStack.length).toBe(50);

    // 5. Real React 19 createRoot + <StrictMode> UI 検証
    const doc = new MiniDoc();
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    vi.useFakeTimers();
    const fakeWindow = {
      document: doc,
      Element: MiniElement,
      HTMLElement: MiniElement,
      HTMLIFrameElement: class {},
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };
    doc.defaultView = fakeWindow;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("Element", MiniElement);
    vi.stubGlobal("HTMLElement", MiniElement);
    vi.stubGlobal("HTMLIFrameElement", fakeWindow.HTMLIFrameElement);
    vi.stubGlobal("window", fakeWindow);
    vi.stubGlobal("URL", {
      createObjectURL: () => {
        const u = `blob:test-${createdUrls.length + 1}`;
        createdUrls.push(u);
        return u;
      },
      revokeObjectURL: (u: string) => {
        revokedUrls.push(u);
      },
    });

    const uiStorage = createInMemoryStorage();
    subtitleLocalizationActions.resetForTesting();
    const studio = buildMinimalStudio("proj_dom", [makeCue("c1", 0, 2000, "仕立屋のテスト")]);
    const root: Root = createRoot(container as unknown as Element);

    await act(async () => {
      root.render(
        createElement(
          StrictMode,
          null,
          createElement(SubtitleInspectorTab, {
            studio,
            initialView: "l10n",
            l10nStorage: uiStorage,
          }),
        ),
      );
    });

    // 基準言語編集 UI + 無効入力 aria-invalid + LIFO Escape
    const editBaseBtn = mustQuery(container, '[data-testid="l10n-edit-base-lang"]');
    await act(async () => {
      editBaseBtn.click();
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    const baseInput = mustQuery(container, '[data-testid="l10n-base-lang-input"]');
    await act(async () => {
      baseInput.value = "en";
      fireProp(baseInput, "onChange", { target: baseInput });
    });
    await act(async () => {
      // IME / repeat Enter 遮断
      fireProp(baseInput, "onKeyDown", { key: "Enter", isComposing: true });
      fireProp(baseInput, "onKeyDown", { key: "Enter", repeat: true });
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await act(async () => {
      mustQuery(container, '[data-testid="l10n-save-base-lang"]').click();
    });
    expect(baseInput.getAttribute("aria-invalid")).toBe("true");
    expect(container.querySelectorAll('[role="alert"]').length).toBe(1);
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(container.querySelector('[data-testid="l10n-base-lang-input"]')).toBeNull();

    // 用語集: 登録 → 言語切替 → 編集して 2 言語目追記（1 言語目保持）
    await act(async () => {
      mustQuery(container, '[data-testid="l10n-open-glossary"]').click();
    });
    const gSrc = mustQuery(container, 'input[aria-label="原文用語"]');
    const gTgt = mustQuery(container, 'input[aria-label="指定訳語"]');
    await act(async () => {
      gSrc.value = "仕立屋";
      fireProp(gSrc, "onChange", { target: gSrc });
      gTgt.value = "Shitateya";
      fireProp(gTgt, "onChange", { target: gTgt });
    });
    await act(async () => {
      mustQuery(container, '[data-testid="l10n-add-glossary"]').click();
    });
    const termId = resolveProjectLocalizationState("proj_dom", uiStorage).data.glossary[0].id;
    await act(async () => {
      mustQuery(container, '[data-testid="l10n-lang-btn-ko"]').click();
      mustQuery(container, `[data-testid="l10n-edit-glossary-${termId}"]`).click();
    });
    const gTgt2 = mustQuery(container, 'input[aria-label="指定訳語"]');
    await act(async () => {
      gTgt2.value = "시타테야";
      fireProp(gTgt2, "onChange", { target: gTgt2 });
    });
    await act(async () => {
      mustQuery(container, '[data-testid="l10n-add-glossary"]').click();
    });
    const updatedGlossary = resolveProjectLocalizationState("proj_dom", uiStorage).data.glossary[0];
    expect(updatedGlossary.translations.en).toBe("Shitateya");
    expect(updatedGlossary.translations.ko).toBe("시타테야");

    // blob: ダウンロード & アンマウント時の回収
    await act(async () => {
      mustQuery(container, '[data-testid="l10n-export-srt"]').click();
    });
    expect(createdUrls.length).toBe(1);
    expect(revokedUrls.length).toBe(0);
    await act(async () => {
      root.unmount();
    });
    expect(revokedUrls).toEqual(createdUrls);
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // SSR & テーマトークン静的検査
    const html = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, { studio, initialView: "l10n", l10nStorage: uiStorage }),
    );
    expect(html).toContain('data-testid="subtitle-subtab-l10n"');
    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/features/timeline/SubtitleLocalizationPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    expect(panelSrc).not.toContain("rgba(");
    expect(panelSrc).not.toMatch(/text-\[[0-9]px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelSrc).toContain('role="alert"');
  });
});
