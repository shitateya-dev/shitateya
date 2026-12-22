import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createEmptyBibleVersionDocument,
  createEmptyShotCastingDocument,
  createEntryRevision,
  createWorldBibleEntry,
  ensureBaselineRevision,
  overrideField,
  registerEpisodeAdoption,
  setCastMemberFieldOverride,
} from "../features/bible";
import {
  buildCelExposureSheet,
  buildLipsyncEvaluationReportMarkdown,
  compareWithAndWithoutSettings,
  computeEvaluationMetrics,
  evaluateAdoptionDecision,
  getLipsyncEvalState,
  LIPSYNC_FPS,
  LIPSYNC_TOTAL_FRAMES,
  lipsyncEvalActions,
  StoryboardWorkspace,
  storyboardActions,
  syncCharacterProfilesWithBible,
  verifyCharacterMouthIsolation,
} from "../features/storyboard";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function stripHtmlTags(markup: string): string {
  return markup.replace(/<[^>]+>/g, " ");
}

afterEach(() => {
  lipsyncEvalActions.resetStore();
  storyboardActions.resetAllForTests();
  vi.restoreAllMocks();
});

describe("会話音声からの口パク・まばたき下準備 分離評価 利用者シナリオ (Issue #500)", () => {
  it("シナリオ 1（条件 1）: 許諾済み 5 秒・120 コマ会話で口形とまばたきをローカル完結で分離提案し、手作業との作業時間・直しコマ数・無音誤開閉を比較できる", () => {
    vi.stubGlobal("localStorage", createMemoryStorage());
    lipsyncEvalActions.resetStore();

    const initial = getLipsyncEvalState().document;
    expect(initial.sample.fps).toBe(LIPSYNC_FPS);
    expect(initial.sample.durationSeconds).toBe(5);
    expect(initial.sample.totalFrames).toBe(LIPSYNC_TOTAL_FRAMES);
    expect(initial.sample.licenseStatus).toBe("licensed");
    expect(initial.externalTransmissionCount).toBe(0);

    // 発話区間と明確な無音区間の両方を含む
    const speechFrames = initial.sample.frames.filter((f) => f.isGroundTruthSpeech);
    const silenceFrames = initial.sample.frames.filter((f) => !f.isGroundTruthSpeech);
    expect(speechFrames.length).toBe(72);
    expect(silenceFrames.length).toBe(48);

    // ローカル音声振幅・母音フォルマントから 6 種の口形（閉/あ/い/う/え/お）が提案される
    const detectedVisemes = new Set(initial.mouthFrames.map((f) => f.viseme));
    expect(detectedVisemes.has("closed")).toBe(true);
    expect(detectedVisemes.has("a")).toBe(true);
    expect(detectedVisemes.has("i")).toBe(true);
    expect(detectedVisemes.has("u")).toBe(true);
    expect(detectedVisemes.has("e")).toBe(true);
    expect(detectedVisemes.has("o")).toBe(true);

    // まばたき候補は演技の無音・間から独立提案される
    const blinkActiveFrames = initial.blinkFrames.filter((b) => b.blinkState !== "open");
    expect(blinkActiveFrames.length).toBeGreaterThanOrEqual(6);
    for (const blinkFrame of blinkActiveFrames) {
      expect(initial.sample.frames[blinkFrame.frameIndex].isGroundTruthSpeech).toBe(false);
    }

    // 標準閾値では無音誤開閉 0 コマかつ手作業比で大幅な時間短縮・直しコマ削減を確認
    const baselineMetrics = computeEvaluationMetrics(initial);
    expect(baselineMetrics.localOnlyGuaranteed).toBe(true);
    expect(baselineMetrics.externalTransmissionCount).toBe(0);
    expect(baselineMetrics.manualWorkSeconds).toBe(420);
    expect(baselineMetrics.manualEditedFrames).toBe(120);
    expect(baselineMetrics.candidateSilenceFalseOpenCount).toBe(0);
    expect(baselineMetrics.candidateTotalWorkSeconds).toBeLessThan(
      baselineMetrics.manualWorkSeconds,
    );
    expect(baselineMetrics.candidateCorrectedFrames).toBeLessThan(
      baselineMetrics.manualEditedFrames,
    );
    expect(baselineMetrics.timeReductionPercent).toBeGreaterThanOrEqual(70);

    // 無音ゲート閾値を下げすぎると無音区間リップルで誤開閉が明確に検出される
    lipsyncEvalActions.updateMouthParamsAndRepropose({ silenceGateThreshold: 0.03 });
    const noisyDoc = getLipsyncEvalState().document;
    const noisyMetrics = computeEvaluationMetrics(noisyDoc);
    expect(noisyMetrics.candidateSilenceFalseOpenCount).toBeGreaterThan(0);
    expect(noisyMetrics.candidateSilenceFalseOpenFrames.length).toBe(
      noisyMetrics.candidateSilenceFalseOpenCount,
    );

    // 閾値を適正値へ戻して再提案すると誤開閉が 0 コマへ収束する
    lipsyncEvalActions.updateMouthParamsAndRepropose({ silenceGateThreshold: 0.08 });
    const recoveredMetrics = computeEvaluationMetrics(getLipsyncEvalState().document);
    expect(recoveredMetrics.candidateSilenceFalseOpenCount).toBe(0);
  });

  it("シナリオ 2（条件 2）: 口と目を別々に採用・却下して採用分だけセル露出指定へ変換でき、再提案しても手動修正コマと手決め止めは絶対に上書きされない", () => {
    vi.stubGlobal("localStorage", createMemoryStorage());
    lipsyncEvalActions.resetStore();

    // 口のみ採用・目は却下 → セル露出指定は口のみ変換され、目の非ロックコマは未適用のまま
    lipsyncEvalActions.setMouthAdoption("adopted");
    lipsyncEvalActions.setBlinkAdoption("rejected");
    const mouthOnlyDoc = getLipsyncEvalState().document;
    const mouthOnlySheet = buildCelExposureSheet(mouthOnlyDoc);

    expect(mouthOnlySheet).toHaveLength(120);
    expect(mouthOnlySheet.every((row) => row.mouthCelLabelJa !== null)).toBe(true);
    // 初期ロックの 40F 以外の目セルは却下されているため未適用（null）
    const nonLockedEyeRows = mouthOnlySheet.filter((row) => !row.isLockedHold);
    expect(nonLockedEyeRows.every((row) => row.eyeCelLabelJa === null)).toBe(true);
    expect(nonLockedEyeRows.every((row) => row.eyeSource === "unapplied")).toBe(true);

    // 逆に口を却下・目を採用 → 目のみ変換され、口の非ロックコマは未適用へ切り替わる
    lipsyncEvalActions.setMouthAdoption("rejected");
    lipsyncEvalActions.setBlinkAdoption("adopted");
    const blinkOnlySheet = buildCelExposureSheet(getLipsyncEvalState().document);
    const nonLockedMouthRows = blinkOnlySheet.filter((row) => !row.isLockedHold);
    expect(nonLockedMouthRows.every((row) => row.mouthCelLabelJa === null)).toBe(true);
    expect(blinkOnlySheet.every((row) => row.eyeCelLabelJa !== null)).toBe(true);

    // 手動修正コマ（口: 12F → "i"、目: 47F → "open"）と手で決めた止め（25F）を設定
    lipsyncEvalActions.manualEditMouth(12, "i");
    lipsyncEvalActions.manualEditBlink(47, "open");
    lipsyncEvalActions.toggleLockedHold(25, "決め台詞の止め");

    const locked25MouthBefore = getLipsyncEvalState().document.mouthFrames[25].viseme;
    const locked25BlinkBefore = getLipsyncEvalState().document.blinkFrames[25].blinkState;
    const locked40MouthBefore = getLipsyncEvalState().document.mouthFrames[40].viseme;
    const locked40BlinkBefore = getLipsyncEvalState().document.blinkFrames[40].blinkState;

    // 閾値・感度・保持コマ・まばたき間隔を大きく変えて繰り返し再提案を実行
    lipsyncEvalActions.updateMouthParamsAndRepropose({
      silenceGateThreshold: 0.19,
      vowelSensitivity: 1.5,
      minHoldFrames: 4,
    });
    lipsyncEvalActions.updateBlinkParamsAndRepropose({
      minPauseFrames: 5,
      blinkCadenceFrames: 20,
      blinkSensitivity: 1.4,
    });
    lipsyncEvalActions.reproposeBoth();

    const afterRepropose = getLipsyncEvalState().document;
    // 手動修正コマは絶対に上書きされない
    expect(afterRepropose.mouthFrames[12].viseme).toBe("i");
    expect(afterRepropose.mouthFrames[12].source).toBe("manual_edit");
    expect(afterRepropose.blinkFrames[47].blinkState).toBe("open");
    expect(afterRepropose.blinkFrames[47].source).toBe("manual_edit");

    // 手で決めた止め（25F と初期 40F）も絶対に上書きされない
    expect(afterRepropose.mouthFrames[25].viseme).toBe(locked25MouthBefore);
    expect(afterRepropose.mouthFrames[25].source).toBe("locked_hold");
    expect(afterRepropose.blinkFrames[25].blinkState).toBe(locked25BlinkBefore);
    expect(afterRepropose.blinkFrames[25].source).toBe("locked_hold");

    expect(afterRepropose.mouthFrames[40].viseme).toBe(locked40MouthBefore);
    expect(afterRepropose.mouthFrames[40].source).toBe("locked_hold");
    expect(afterRepropose.blinkFrames[40].blinkState).toBe(locked40BlinkBefore);
    expect(afterRepropose.blinkFrames[40].source).toBe("locked_hold");
  });

  it("シナリオ 3（条件 3）: 24fps 確認再生と修正込み計測から時間短縮と承認済み芝居維持の両立を判定し、採用／見送りの理由を根拠付きで記録・レポート出力できる", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    lipsyncEvalActions.resetStore();

    // 24fps コマ送り・スクラブ操作
    lipsyncEvalActions.setCurrentFrameIndex(46);
    expect(getLipsyncEvalState().currentFrameIndex).toBe(46);
    lipsyncEvalActions.stepFrame(1);
    expect(getLipsyncEvalState().currentFrameIndex).toBe(47);

    // 適正状態では「採用推奨（時間短縮と承認済み芝居の維持を両立）」
    lipsyncEvalActions.setMouthAdoption("adopted");
    lipsyncEvalActions.setBlinkAdoption("adopted");
    const adoptRec = evaluateAdoptionDecision(getLipsyncEvalState().document);
    expect(adoptRec.code).toBe("adopt_both");
    expect(adoptRec.timeReductionAchieved).toBe(true);
    expect(adoptRec.actingIntegrityPreserved).toBe(true);
    expect(adoptRec.reasonsJa.length).toBeGreaterThanOrEqual(3);

    // 無音誤開閉が多発する状態では「見送り推奨」へ切り替わる
    lipsyncEvalActions.updateMouthParamsAndRepropose({ silenceGateThreshold: 0.03 });
    const deferRec = evaluateAdoptionDecision(getLipsyncEvalState().document);
    expect(deferRec.code).toBe("defer");
    expect(deferRec.actingIntegrityPreserved).toBe(false);

    // 閾値を戻して採用判断を根拠付きで記録
    lipsyncEvalActions.updateMouthParamsAndRepropose({ silenceGateThreshold: 0.08 });
    lipsyncEvalActions.recordDecision(
      "adopt",
      "修正込みで75%以上の時間短縮を達成し、無音誤開閉0コマと手決め止め保護を確認できたため本採用する。",
    );

    const savedDoc = getLipsyncEvalState().document;
    expect(savedDoc.decisionRecord?.verdict).toBe("adopt");
    expect(savedDoc.decisionRecord?.silenceFalseOpenCount).toBe(0);
    expect(savedDoc.decisionRecord?.foreignCharacterMixCount).toBe(0);
    expect(savedDoc.decisionRecord?.actingIntegrityPreserved).toBe(true);

    // Markdown レポートに全根拠が出力される
    const report = buildLipsyncEvaluationReportMarkdown(savedDoc);
    expect(report).toContain("口パク・まばたき下準備 分離評価レポート");
    expect(report).toContain("自動外部送信: 0件");
    expect(report).toContain("別人物の口・目セル混入: 0 件");
    expect(report).toContain("設定連携あり修正負荷");
    expect(report).toContain("設定連携なし修正負荷");
    expect(report).toContain("本採用する");
  });

  it("シナリオ 4（条件 4）: 同じ声の波形でも対象人物（#508/#509 参照）と許可表情だけに限定して別人物混入 0 件を保ち、設定あり／なしの作業量比較を算出できる", () => {
    vi.stubGlobal("localStorage", createMemoryStorage());
    lipsyncEvalActions.resetStore();

    // 1) 主人公 アオイの「抑えめな微笑み（大口制限）」へ切替 → 大口（あ・え）が許可口形へ自動抑制され違反 0 件
    lipsyncEvalActions.selectCharacter("char_aoi", "exp_aoi_soft_smile");
    const aoiSoftDoc = getLipsyncEvalState().document;
    const aoiSoftAudit = verifyCharacterMouthIsolation(aoiSoftDoc);
    expect(aoiSoftAudit.passed).toBe(true);
    expect(aoiSoftAudit.foreignCharacterMixCount).toBe(0);
    expect(aoiSoftAudit.disallowedExpressionViolationCount).toBe(0);
    expect(aoiSoftAudit.clampedByExpressionCount).toBeGreaterThan(0);
    expect(aoiSoftAudit.lockedHoldViolationCount).toBe(0);
    expect(aoiSoftDoc.mouthFrames.every((m) => m.viseme !== "a" && m.viseme !== "e")).toBe(true);
    expect(aoiSoftDoc.mouthFrames.every((m) => m.celLabelJa.startsWith("アオイ口-"))).toBe(true);

    // 2) まったく同じ 5 秒音声波形のまま対象人物を「先輩 レン（真剣な眼差し・小口限定）」へ切替
    lipsyncEvalActions.selectCharacter("char_ren", "exp_ren_serious");
    const renDoc = getLipsyncEvalState().document;
    const renAudit = verifyCharacterMouthIsolation(renDoc);
    expect(renAudit.passed).toBe(true);
    expect(renAudit.foreignCharacterMixCount).toBe(0);
    expect(renAudit.disallowedExpressionViolationCount).toBe(0);
    expect(renAudit.lockedHoldViolationCount).toBe(0);
    // アオイの口・目セルが 1 コマも混入していないことを全 120 コマで検証
    expect(renDoc.mouthFrames.every((m) => m.ownerCharacterId === "char_ren")).toBe(true);
    expect(renDoc.mouthFrames.every((m) => m.celLabelJa.startsWith("レン口-"))).toBe(true);
    expect(renDoc.mouthFrames.some((m) => m.celLabelJa.includes("アオイ"))).toBe(false);
    expect(renDoc.blinkFrames.every((b) => b.celLabelJa.startsWith("レン目-"))).toBe(true);

    // 3) 設定連携あり vs 設定連携なしの作業量比較
    const settingsComparison = compareWithAndWithoutSettings(renDoc);
    expect(settingsComparison.withSettings.foreignCharacterMixCount).toBe(0);
    expect(settingsComparison.withoutSettings.foreignCharacterMixCount).toBeGreaterThan(0);
    expect(settingsComparison.withoutSettings.disallowedExpressionFixFrames).toBeGreaterThan(0);
    expect(settingsComparison.savedFixFramesBySettings).toBeGreaterThan(0);
    expect(settingsComparison.savedSecondsBySettings).toBeGreaterThan(0);
    expect(settingsComparison.withSettings.totalWorkSeconds).toBeLessThan(
      settingsComparison.withoutSettings.totalWorkSeconds,
    );

    // 4) World Bible（#508 カット例外 / #509 採用版）との読み取り専用連携
    const bibleEntry = createWorldBibleEntry({
      kind: "character",
      title: "先輩 レン",
      summary: "落ち着いた語り口の先輩",
      scope: "series",
      seriesId: "series_demo",
    });
    let versionDoc = createEmptyBibleVersionDocument();
    const baseRes = ensureBaselineRevision(versionDoc, bibleEntry);
    versionDoc = baseRes.document;
    const rev2 = createEntryRevision(versionDoc, bibleEntry, {
      changeReason: "夕景カット用の口形基準を確定",
    });
    versionDoc = rev2.document;
    versionDoc = registerEpisodeAdoption(versionDoc, {
      entryId: bibleEntry.entryId,
      scopeKind: "episode",
      scopeId: "ep_current",
      scopeTitle: "第2話",
      adoptedVersionId: rev2.revision.versionId,
      pinned: true,
    }).document;

    let castingDoc = createEmptyShotCastingDocument();
    castingDoc = setCastMemberFieldOverride(
      castingDoc,
      "cut",
      "cut_c003",
      {
        entryId: bibleEntry.entryId,
        subjectKind: "character",
        fallbackTitle: bibleEntry.title,
      },
      "costumeOrColor",
      overrideField("写真部ジャケット（夕景）", "夕景照明に合わせた色味"),
    );

    const synced = syncCharacterProfilesWithBible(renDoc.characters, {
      bibleEntries: [bibleEntry],
      bibleVersionDoc: versionDoc,
      castingDoc,
      activeCutId: "cut_c003",
    });
    const syncedRen = synced.find((c) => c.characterId === "char_ren");
    expect(syncedRen?.adoptedVersionLabelJa).toContain("v2");
    expect(syncedRen?.adoptedVersionLabelJa).toContain("固定");
    expect(syncedRen?.cutExceptionSummaryJa).toContain("写真部ジャケット");
  });

  it("シナリオ 5（UI 統合・生 ID 非露出・両テーマトークン準拠）: 絵コンテの「口パク・まばたき評価」タブから全 3 セクションを描画でき、内部 ID が画面へ露出しない", () => {
    vi.stubGlobal("localStorage", createMemoryStorage());
    lipsyncEvalActions.resetStore();
    storyboardActions.setActiveProject("proj_lipsync_ui_500");

    const sections = ["preview_sheet", "character_isolation", "metrics_report"] as const;
    for (const section of sections) {
      lipsyncEvalActions.setActiveSection(section);
      const html = renderToStaticMarkup(
        createElement(StoryboardWorkspace, {
          projectId: "proj_lipsync_ui_500",
          fps: 24,
          initialViewMode: "lipsync",
          mediaPool: [],
          mediaThumbUrls: new Map(),
          onSyncToTimeline: async () => null,
        }),
      );
      const visibleText = stripHtmlTags(html);

      expect(visibleText).toContain("口パク・まばたき評価");
      expect(visibleText).toContain("許諾済み 5秒・120コマ");
      expect(visibleText).toContain("ローカル完結・自動外部送信 0件");

      // 内部管理 ID の生断片が一般制作者向け UI テキストに露出していないこと
      expect(visibleText).not.toContain("char_aoi");
      expect(visibleText).not.toContain("char_ren");
      expect(visibleText).not.toContain("char_mina");
      expect(visibleText).not.toContain("exp_aoi_");
      expect(visibleText).not.toContain("exp_ren_");
      expect(visibleText).not.toContain("sample_reunion_5s_licensed");

      if (section === "preview_sheet") {
        expect(visibleText).toContain("24fps 確認再生");
        expect(visibleText).toContain("口を採用");
        expect(visibleText).toContain("目を採用");
        expect(visibleText).toContain("セル露出指定変換プレビュー");
      } else if (section === "character_isolation") {
        expect(visibleText).toContain("人物別口形隔離・表情制約の監査");
        expect(visibleText).toContain("設定連携あり vs 設定連携なし 作業量比較");
        expect(visibleText).toContain("別人物セル混入");
      } else {
        expect(visibleText).toContain("手作業 vs 候補使用（修正込み）計測比較");
        expect(visibleText).toContain("採否判定・根拠記録");
        expect(visibleText).toContain("根拠付き評価レポート出力");
      }
    }

    // Light / Dark 両テーマ対応のため CSS 変数トークンを使用していることをソース検査
    const panelSource = readFileSync(
      resolve("src/features/storyboard/LipsyncEvalPanel.tsx"),
      "utf-8",
    );
    expect(panelSource).toContain("var(--bg-canvas)");
    expect(panelSource).toContain("var(--bg-panel)");
    expect(panelSource).toContain("var(--text-primary)");
    expect(panelSource).toContain("var(--tone-emerald-fg)");
    expect(panelSource).not.toMatch(/text-white\b/);
  });
});
