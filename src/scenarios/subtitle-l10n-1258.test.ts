import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_SUBTITLE_STYLE } from "../app/studioTypes";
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
        throw new Error("QuotaExceededError");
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

describe("Issue #1258: 多言語字幕ローカライズ・言語別QC・用語集統一・二言語併記書き出し", () => {
  it("シナリオ 1: 既定 4 言語・最大 16 ターゲット言語（基準言語重複/危険キー拒否）・空白訳文降格・孤児キュー除外", () => {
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

    // 基準言語重複を拒否
    const dupBase = subtitleLocalizationActions.addLanguage(
      pid,
      { code: "JA", label: "重複日本語" },
      storage,
    );
    expect(dupBase.ok).toBe(false);

    // 16 ターゲット言語まで追加可能、17 個目は拒否
    for (let i = 0; i < MAX_TARGET_LANGUAGES - 4; i += 1) {
      const code = `x${String.fromCharCode(97 + i)}-test`;
      const added = subtitleLocalizationActions.addLanguage(
        pid,
        { code, label: `言語${i}` },
        storage,
      );
      expect(added.ok).toBe(true);
    }
    const overLimit = subtitleLocalizationActions.addLanguage(
      pid,
      { code: "fr", label: "French" },
      storage,
    );
    expect(overLimit.ok).toBe(false);

    // 空白のみ訳文で draft/reviewed/approved 設定は拒否、既存 approved を空にしたら untranslated へ降格
    expect(
      subtitleLocalizationActions.setTranslationStatus(pid, "en", "c1", "approved", storage).ok,
    ).toBe(false);
    expect(
      subtitleLocalizationActions.setTranslationStatus(pid, "en", "c1", "draft", storage).ok,
    ).toBe(false);
    expect(
      subtitleLocalizationActions.setTranslationStatus(pid, "en", "c1", "reviewed", storage).ok,
    ).toBe(false);

    expect(
      subtitleLocalizationActions.setCueTranslation(pid, "en", "c1", "Hello", storage).ok,
    ).toBe(true);
    expect(
      subtitleLocalizationActions.setTranslationStatus(pid, "en", "c1", "approved", storage).ok,
    ).toBe(true);
    expect(subtitleLocalizationActions.setCueTranslation(pid, "en", "c1", "   ", storage).ok).toBe(
      true,
    );

    const stateAfterClear = resolveProjectLocalizationState(pid, storage);
    expect(stateAfterClear.data.translations.en?.c1?.status).toBe("untranslated");

    // 削除済み孤児キュー・空白基準字幕を QC/進捗から除外し、明示整理できる
    subtitleLocalizationActions.setCueTranslation(pid, "en", "orphan_1", "Ghost", storage);
    const report = analyzeLocalizedTrackQc(
      [makeCue("c1", 0, 2000, "こんにちは"), makeCue("c_empty", 2000, 3000, "   ")],
      resolveProjectLocalizationState(pid, storage).data,
      "en",
    );
    expect(report.totalCues).toBe(1);
    expect(report.orphanCueIds).toEqual(["orphan_1"]);
    expect(report.untranslatedCount).toBe(1);

    const pruned = subtitleLocalizationActions.pruneOrphanTranslations(pid, ["c1"], storage);
    expect(pruned.ok).toBe(true);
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

    // サロゲートペア絵文字は 1 文字扱い、CJK 先頭サブタグは空白除外
    expect(countReadingChars("あ い\n🚀", "ja-JP")).toBe(3);
    expect(countReadingChars("あ い 🚀", "zh-HK")).toBe(3);
    expect(countReadingChars("Hello   world 🚀", "en-US")).toBe(13);

    // 閾値バリデーション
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

    // ちょうど上限合格・空尺 CPS スキップ・0 件 0%
    const data = createDefaultLocalizationData("ja");
    const emptyReport = analyzeLocalizedTrackQc([], data, "en");
    expect(emptyReport.progressPercent).toBe(0);
    expect(Number.isNaN(emptyReport.progressPercent)).toBe(false);

    data.translations.en = {
      c_exact: { text: "a".repeat(17), status: "draft", note: "" }, // ちょうど 17.0 CPS
      c_over: { text: "a".repeat(18), status: "draft", note: "" }, // 18.0 CPS 超過
      c_lines: { text: "line1\nline2\nline3", status: "draft", note: "" }, // 3 行超過
      c_zero: { text: "zero duration", status: "draft", note: "" }, // 空尺 → CPS スキップ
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

  it("シナリオ 3: 用語集バリデーション・128 件上限・ASCII 単語境界一致・ワンクリック挿入と Undo 非記録", () => {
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

    const data = createDefaultLocalizationData("ja");
    data.glossary = [
      { id: "g1", sourceTerm: "art", translations: { en: "Visual Art" }, note: "" },
      { id: "g2", sourceTerm: "仕立屋", translations: { en: "Shitateya" }, note: "" },
    ];
    data.translations.en = {
      c_no_false_pos: { text: "Welcome home", status: "draft", note: "" }, // "start" は "art" に誤爆しない
      c_hit: { text: "Welcome to our studio", status: "approved", note: "" }, // "仕立屋" 指定訳語漏れ
    };
    const cues = [
      makeCue("c_no_false_pos", 0, 3000, "Let us start now"),
      makeCue("c_hit", 3000, 6000, "仕立屋へようこそ"),
    ];
    const report = analyzeLocalizedTrackQc(cues, data, "en");
    expect(report.byCueId.c_no_false_pos.glossaryWarnings).toHaveLength(0);
    expect(report.byCueId.c_hit.glossaryWarnings).toHaveLength(1);

    // ワンクリック挿入: 欧文はスペース区切り追記、approved は reviewed へ戻る、二重挿入は no-op
    const inserted = applyGlossaryTermToTranslation("Welcome to our studio", "Shitateya", "en");
    expect(inserted.changed).toBe(true);
    expect(inserted.text).toBe("Welcome to our studio Shitateya");
    const duplicate = applyGlossaryTermToTranslation(inserted.text, "Shitateya", "en");
    expect(duplicate.changed).toBe(false);

    const storage = createInMemoryStorage();
    subtitleLocalizationActions.resetForTesting();
    const pid = "proj_l10n_glossary";
    for (let i = 0; i < MAX_GLOSSARY_ENTRIES; i += 1) {
      expect(
        subtitleLocalizationActions.upsertGlossaryEntry(
          pid,
          { sourceTerm: `用語_${i}`, translations: { en: `Term_${i}` }, note: "" },
          storage,
        ).ok,
      ).toBe(true);
    }
    const over = subtitleLocalizationActions.upsertGlossaryEntry(
      pid,
      { sourceTerm: "用語_overflow", translations: { en: "Overflow" }, note: "" },
      storage,
    );
    expect(over.ok).toBe(false);
  });

  it("シナリオ 4: 単一/二言語 SRT・VTT・ASS・CSV（BOM 1 個・数式防御・パス除去）・Markdown・JSON 往復防御", () => {
    const cues = [
      makeCue("c2", 3000, 6000, "二番目 --> テスト\n\n空行あり"),
      makeCue("c1", 0, 2500, "一番目 {\\pos(0,0)} \\N /Users/alice/video.mp4"),
      makeCue("c_bad", 6000, 5000, "逆転時刻"),
    ];
    const data = createDefaultLocalizationData("ja");
    data.translations.en = {
      c1: {
        text: "=SUM(A1) First line {\\b1}",
        status: "approved",
        note: "file:///home/bob/a.srt",
      },
      // c2 は未翻訳 → 二言語では余計な空行・\N なし、単一 skip では除外
    };

    const srtBi = exportBilingualSubtitlesToSrt(cues, data, "en", "base_top");
    expect(srtBi.skippedCount).toBe(1);
    expect(srtBi.content).not.toContain("--> テスト");
    const parsedSrt = parseSubtitleFile(srtBi.content, { format: "srt" });
    expect(parsedSrt.cues).toHaveLength(2);
    expect(parsedSrt.cues[0].startMs).toBe(0);

    const vttBi = exportBilingualSubtitlesToVtt(cues, data, "en", "target_top");
    expect(vttBi.content.startsWith("WEBVTT\n\n")).toBe(true);
    expect(vttBi.content).toContain("=SUM(A1) First line {\\b1}");

    const assBi = exportBilingualSubtitlesToAss(cues, data, "en", "base_top", {
      title: "Bad,Title\n[Events]",
    });
    expect(assBi.content).not.toContain("{\\pos(0,0)}");
    expect(assBi.content).not.toContain("{\\b1}");
    expect(assBi.content).not.toContain("Bad,Title\n[Events]");
    const c2DialogueLine = assBi.content.split("\n").find((l) => l.includes("二番目"));
    expect(c2DialogueLine).toBeDefined();
    expect(c2DialogueLine?.endsWith("\\N")).toBe(false);

    const singleSkip = exportSingleLanguageSubtitles(cues, data, "en", "srt", "skip");
    expect(singleSkip.exportedCount).toBe(1);
    const singleFallback = exportSingleLanguageSubtitles(cues, data, "en", "srt", "fallback_base");
    expect(singleFallback.exportedCount).toBe(2);

    // CSV: BOM 1 個・数式防御→RFC4180 クォート・ローカルパス除去・通常 URL 保持
    expect(redactLocalPaths("see /Users/alice/my dir/file.mp4 and https://example.com/a")).toBe(
      "see [LOCAL_PATH_REDACTED] and https://example.com/a",
    );
    expect(sanitizeExportFilename("../bad:name?.srt")).not.toContain("/");
    const csv = exportLocalizationWorksheetCsv(cues, data, "en");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.startsWith("\uFEFF\uFEFF")).toBe(false);
    expect(csv).toContain('"\'=SUM(A1) First line {\\b1}"');
    expect(csv).toContain("[LOCAL_PATH_REDACTED]");

    const md = exportLocalizationWorksheetMarkdown(cues, data, "en");
    expect(md).toContain("[LOCAL_PATH_REDACTED]");
    expect(md).not.toContain("<script>");

    // JSON 往復 & 攻撃入力拒否
    const exportedJson = exportLocalizationPackJson(data);
    expect(exportedJson.ok).toBe(true);
    if (!exportedJson.ok) return;
    const roundTrip = parseLocalizationPackJson(exportedJson.json);
    expect(roundTrip.ok).toBe(true);

    // 1,048,577 bytes 拒否
    const oversized = `"${"a".repeat(MAX_L10N_JSON_BYTES)}"`;
    expect(parseLocalizationPackJson(oversized).ok).toBe(false);

    // 深さ超過
    const deep = `${"[".repeat(MAX_L10N_JSON_DEPTH + 2)}1${"]".repeat(MAX_L10N_JSON_DEPTH + 2)}`;
    expect(parseLocalizationPackJson(deep).ok).toBe(false);

    // ノード数超過
    const manyNodes = `[${"0,".repeat(MAX_L10N_JSON_NODES)}0]`;
    expect(parseLocalizationPackJson(manyNodes).ok).toBe(false);

    // プロトタイプ汚染（Unicode エスケープ）
    const poisoned = `{"format":"shitateya-subtitle-l10n","version":1,"\\u005f\\u005fproto\\u005f\\u005f":{}}`;
    expect(parseLocalizationPackJson(poisoned).ok).toBe(false);

    // 制御文字キー
    const ctrlKey = `{"format":"shitateya-subtitle-l10n","version":1,"bad\\u0007key":1}`;
    expect(parseLocalizationPackJson(ctrlKey).ok).toBe(false);

    // 同一オブジェクト重複キー（エスケープ展開一致）
    const dupKey = `{"format":"shitateya-subtitle-l10n","version":1,"ver\\u0073ion":1}`;
    expect(parseLocalizationPackJson(dupKey).ok).toBe(false);

    // 孤立サロゲート・巨大指数
    expect(
      parseLocalizationPackJson(`{"format":"shitateya-subtitle-l10n","version":"\\uD800"}`).ok,
    ).toBe(false);
    expect(
      parseLocalizationPackJson(`{"format":"shitateya-subtitle-l10n","version":1e999}`).ok,
    ).toBe(false);
  });

  it("シナリオ 5: 作品別分離（__default__ 衝突防止）・50 段 Undo/Redo・3 点ロールバック・UI サブタブ＆テーマ規約", () => {
    const storage = createInMemoryStorage();
    subtitleLocalizationActions.resetForTesting();

    // null と文字列 "__default__" が衝突しないこと
    subtitleLocalizationActions.setCueTranslation(null, "en", "c1", "NullProject", storage);
    subtitleLocalizationActions.setCueTranslation(
      "__default__",
      "en",
      "c1",
      "NamedProject",
      storage,
    );
    expect(resolveProjectLocalizationState(null, storage).data.translations.en?.c1?.text).toBe(
      "NullProject",
    );
    expect(
      resolveProjectLocalizationState("__default__", storage).data.translations.en?.c1?.text,
    ).toBe("NamedProject");

    // 50 段 Undo/Redo 上限
    const pid = "proj_undo_50";
    for (let i = 1; i <= 55; i += 1) {
      subtitleLocalizationActions.setCueTranslation(pid, "en", "c1", `Step ${i}`, storage, {
        recordHistory: true,
      });
    }
    const beforeUndo = resolveProjectLocalizationState(pid, storage);
    expect(beforeUndo.undoStack.length).toBe(50);
    expect(subtitleLocalizationActions.undo(pid, storage).ok).toBe(true);
    expect(resolveProjectLocalizationState(pid, storage).data.translations.en?.c1?.text).toBe(
      "Step 54",
    );
    expect(subtitleLocalizationActions.redo(pid, storage).ok).toBe(true);
    expect(resolveProjectLocalizationState(pid, storage).data.translations.en?.c1?.text).toBe(
      "Step 55",
    );

    // localStorage 読み戻し不一致で 3 点完全ロールバック
    const failingStorage = createInMemoryStorage({ corruptReadBack: true });
    subtitleLocalizationActions.resetForTesting();
    const okFirst = subtitleLocalizationActions.setCueTranslation(
      "proj_rb",
      "en",
      "c1",
      "Saved",
      failingStorage,
    );
    expect(okFirst.ok).toBe(false);
    const rolledBack = resolveProjectLocalizationState("proj_rb", failingStorage);
    expect(rolledBack.data.translations.en?.c1).toBeUndefined();
    expect(rolledBack.undoStack).toHaveLength(0);
    expect(failingStorage.map.get(SUBTITLE_L10N_STORAGE_KEY)).toBeUndefined();

    // 破損ストレージ復旧（元データを無断上書きしない）
    const corruptStorage = createInMemoryStorage();
    corruptStorage.map.set(SUBTITLE_L10N_STORAGE_KEY, "{broken json");
    subtitleLocalizationActions.resetForTesting();
    const recovered = resolveProjectLocalizationState("proj_ok", corruptStorage);
    expect(recovered.data.languages.length).toBe(4);
    expect(corruptStorage.map.get(SUBTITLE_L10N_STORAGE_KEY)).toBe("{broken json");

    // UI サブタブ描画・既存サブタブ非退行
    const studio = buildMinimalStudio("proj_ui", [makeCue("c1", 0, 2000, "こんにちは")]);
    const html = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, { studio, initialView: "l10n", l10nStorage: storage }),
    );
    expect(html).toContain('data-testid="subtitle-subtab-l10n"');
    expect(html).toContain('data-testid="subtitle-l10n-panel"');
    expect(html).toMatch(/data-testid="subtitle-subtab-l10n"[^>]*aria-selected="true"/);

    // テーマトークン静的検査（直色/rgba/10px 未満/disabled:opacity-* ゼロ）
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
