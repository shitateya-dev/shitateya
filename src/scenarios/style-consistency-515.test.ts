import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  applyRevisionToSelectedScopes,
  createEmptyBibleVersionDocument,
  createEmptyShotCastingDocument,
  createEntryRevision,
  createWorldBibleEntry,
  ensureBaselineRevision,
  overrideField,
  registerEpisodeAdoption,
  setCastMemberFieldOverride,
  setConditionFieldOverride,
} from "../features/bible";
import {
  addLicensedEvaluationRecord,
  adoptSceneCandidate,
  assetLibraryActions,
  attemptOverwriteProtectedAsset,
  buildEvaluationSummaryMarkdown,
  buildExternalHandoffItemsForScene,
  buildSceneStyleReferencePack,
  CONSISTENCY_ASPECT_ORDER,
  createBrowserAssetLibraryClient,
  createSeedLibraryEntries,
  createStarterStyleConsistencyDocument,
  evaluateConsistencyBenchmark,
  evaluateExternalHandoffPreflight,
  executeExternalStyleHandoff,
  getSelectedCandidate,
  getStyleConsistencyState,
  resolveSceneTargetWithBibleAndCasting,
  rollbackSceneCandidate,
  SharedAssetLibraryModal,
  styleConsistencyActions,
  updateSceneAspectCheck,
} from "../features/library";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
): StudioStateController {
  const noop = vi.fn();
  const asyncNoop = vi.fn(async () => {});
  const asyncNull = vi.fn(async () => null);
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.25",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "photo",
    activeStudioMode: "photo",
    density: "laptop",
    viewportWidth: 1366,
    statusMessage: "準備完了",
    lastError: null,
    isDirty: false,
    projectFilePath: project.filePath ?? null,
    syncStatus: {
      mcpReady: true,
      cliReady: true,
      liveSyncEnabled: true,
      connectedProjectId: project.id,
      lastRevision: project.revision,
      recentEventCount: 0,
    },
    syncEvents: [],
    exportModalOpen: false,
    setExportModalOpen: noop,
    presetsPanelOpen: false,
    setPresetsPanelOpen: noop,
    togglePresetsPanel: noop,
    applyCreativePreset: asyncNoop,
    lastExportSummary: null,
    activeTool: "select",
    setActiveTool: noop,
    zoom: 1,
    setZoom: noop,
    fitMode: true,
    setFitMode: noop,
    zoomIn: noop,
    zoomOut: noop,
    zoomFit: noop,
    zoomActual: noop,
    showSafeGuides: false,
    setShowSafeGuides: noop,
    showRulers: true,
    setShowRulers: noop,
    compareBefore: false,
    setCompareBefore: noop,
    docksHidden: false,
    setDocksHidden: noop,
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
    setSelectedLayerId: noop,
    histogram: null,
    setHistogram: noop,
    cursorInfo: null,
    setCursorInfo: noop,
    loadedImages: new Map(),
    timelineTool: "select",
    setTimelineTool: noop,
    snapEnabled: true,
    setSnapEnabled: noop,
    playheadMs: 0,
    setPlayheadMs: noop,
    isPlaying: false,
    setIsPlaying: noop,
    togglePlayback: noop,
    stepFrames: noop,
    loopPlayback: false,
    setLoopPlayback: noop,
    timelineZoom: 1,
    setTimelineZoom: noop,
    monitorAspectId: "landscape_16_9",
    setMonitorAspectId: noop,
    previewScale: "full",
    setPreviewScale: noop,
    selectedTrackId: null,
    selectedClipId: null,
    selectClip: noop,
    clearClipSelection: noop,
    selectedSubtitleCueId: null,
    setSelectedSubtitleCueId: noop,
    mediaAssets: project.mediaPool,
    mediaPool: [],
    mediaThumbUrls: new Map(),
    compactDrawer: "media",
    setCompactDrawer: noop,
    createNewProject: asyncNoop,
    openProject: asyncNoop,
    openExistingProject: asyncNoop,
    saveProject: asyncNoop,
    saveProjectAs: asyncNoop,
    saveCurrentProject: asyncNoop,
    switchWorkspace: asyncNoop,
    addMediaAssetsViaDialog: asyncNoop,
    addMediaAssetsFromPaths: asyncNoop,
    addMediaAssetsFromFiles: asyncNoop,
    removeMediaAsset: asyncNoop,
    addImageFromFile: asyncNoop,
    addImageViaDialog: asyncNoop,
    addLayerOfKind: asyncNoop,
    importPsdViaDialog: asyncNoop,
    importPsdFromFile: asyncNoop,
    updateLayer: asyncNoop,
    moveLayerOrder: asyncNoop,
    applyMasterAdjustment: asyncNoop,
    applyCrop: asyncNoop,
    undo: asyncNoop,
    redo: asyncNoop,
    exportPhotoImage: asyncNull,
    exportPhotoPsd: asyncNull,
    addMediaItemToTimeline: asyncNoop,
    appendMediaClipsToTimeline: asyncNoop,
    addTrack: asyncNoop,
    toggleTrackMute: asyncNoop,
    toggleTrackSolo: asyncNoop,
    toggleTrackVisible: asyncNoop,
    moveTimelineClip: asyncNoop,
    trimTimelineClip: asyncNoop,
    splitTimelineClip: asyncNoop,
    splitClipAtPlayhead: asyncNoop,
    removeTimelineClip: asyncNoop,
    removeSelectedTimelineClip: asyncNoop,
    updateSelectedClipTransform: asyncNoop,
    updateSelectedClipAdjustment: asyncNoop,
    updateClipAdjustment: asyncNoop,
    batchUpdateClipAdjustments: asyncNoop,
    setSelectedClipTransition: asyncNoop,
    setClipBlendMode: asyncNoop,
    upsertClipKeyframe: asyncNoop,
    updateClipKeyframe: asyncNoop,
    removeClipKeyframe: asyncNoop,
    addClipEffect: asyncNoop,
    removeClipEffect: asyncNoop,
    upsertDuckingRule: asyncNoop,
    setAudioMixPreset: asyncNoop,
    upsertSubtitleCue: asyncNoop,
    removeSubtitleCue: asyncNoop,
    importSubtitlesSrt: asyncNoop,
    exportSubtitlesSrt: asyncNull,
    exportTimelineVideo: asyncNull,
  };
}

function extractVisibleText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

describe("Issue #515: 見本画像ベースの別場面・同人物/同商品見た目統一支援＆評価", () => {
  afterEach(() => {
    styleConsistencyActions.resetStore();
    assetLibraryActions.resetStore();
  });

  it("条件1: 同一人物（通常/回想）と同一商品（標準/限定広告）で、採用版・カット例外(#508/#509)に絞り込んだ見本と候補を並列比較し場面条件付き指示書を生成できる", () => {
    const doc = createStarterStyleConsistencyDocument();
    expect(doc.scenes.map((s) => s.category)).toEqual([
      "character_normal",
      "character_flashback",
      "product_standard_ad",
      "product_variant_ad",
    ]);

    // #507/#508/#509 の読み取り連携（採用版 v2 + カット例外）が採用見本と指示書へ反映されることを検証
    const charEntry = createWorldBibleEntry({
      entryId: "wb_starter_char_aoi",
      kind: "character",
      title: "主人公 アオイ",
      summary: "第2話改訂：目元の透明感と右分け前髪を厳守する",
      rules: ["右分け前髪を維持", "回想以外は左耳の銀イヤーカフを付ける"],
      scope: "project",
      projectId: "proj_ep2",
    });
    let versionDoc = createEmptyBibleVersionDocument();
    const base = ensureBaselineRevision(versionDoc, charEntry, {
      nowIso: "2026-12-20T00:00:00.000Z",
    });
    versionDoc = base.document;
    const rev2 = createEntryRevision(versionDoc, charEntry, {
      changeReason: "第2話から作画基準を新版 v2 へ更新",
      snapshotPatch: {
        summary: "第2話新版 v2：目元のハイライト位置と濃紺コートの襟比率を厳守",
        rules: ["前髪右分けを統一", "目元ハイライトは左上基準", "襟の折り返し幅を統一"],
      },
      nowIso: "2026-12-21T00:00:00.000Z",
    });
    versionDoc = rev2.document;
    const reg = registerEpisodeAdoption(versionDoc, {
      entryId: charEntry.entryId,
      scopeKind: "cut",
      scopeId: "cut_ep2_c02_flashback",
      projectId: "proj_ep2",
      projectTitle: "第2話",
      scopeTitle: "第2話・カット2（回想）",
      adoptedVersionId: base.revision.versionId,
      adoptedReason: "初期登録",
    });
    versionDoc = reg.document;
    expect(reg.record).not.toBeNull();
    if (!reg.record) return;
    const applied = applyRevisionToSelectedScopes(versionDoc, {
      entryId: charEntry.entryId,
      targetVersionId: rev2.revision.versionId,
      selectedRecordIds: [reg.record.recordId],
      reason: "第2話の回想カットも顔立ち基準を v2 へ統一",
    });
    versionDoc = applied.document;

    let castingDoc = createEmptyShotCastingDocument();
    castingDoc = setCastMemberFieldOverride(
      castingDoc,
      "cut",
      "cut_ep2_c02_flashback",
      {
        entryId: charEntry.entryId,
        subjectKind: "character",
        fallbackTitle: "主人公 アオイ",
      },
      "costumeOrColor",
      overrideField("冬の紺色ダッフルコート（回想特別仕様）", "回想シーンの防寒演出"),
    );
    castingDoc = setConditionFieldOverride(
      castingDoc,
      "cut",
      "cut_ep2_c02_flashback",
      "timeOfDay",
      overrideField("黄昏時・雨上がり", "ノスタルジー演出"),
    );

    const flashbackScene = doc.scenes.find((s) => s.category === "character_flashback");
    expect(flashbackScene).toBeDefined();
    if (!flashbackScene) return;

    const resolvedFlashback = resolveSceneTargetWithBibleAndCasting(flashbackScene, {
      bibleEntries: [charEntry],
      bibleVersionDoc: versionDoc,
      castingDoc,
      context: { projectId: "proj_ep2", projectTitle: "第2話", seriesId: null },
    });

    expect(resolvedFlashback.adoptedVersionNumber).toBe(2);
    expect(resolvedFlashback.adoptedVersionReason).toContain("v2");
    expect(resolvedFlashback.referenceAsset.rulesToPreserve).toContain("目元ハイライトは左上基準");
    expect(
      resolvedFlashback.cutExceptions.some((ex) =>
        ex.valueJa.includes("冬の紺色ダッフルコート（回想特別仕様）"),
      ),
    ).toBe(true);
    expect(
      resolvedFlashback.cutExceptions.some((ex) => ex.valueJa.includes("黄昏時・雨上がり")),
    ).toBe(true);

    const pack = buildSceneStyleReferencePack(resolvedFlashback);
    expect(pack.markdown).toContain("場面条件付き 統一制作指示書");
    expect(pack.markdown).toContain("主人公 アオイ");
    expect(pack.markdown).toContain("回想場面（雨上がりの通学路）");
    expect(pack.markdown).toContain("採用版 v2");
    expect(pack.markdown).toContain("冬の紺色ダッフルコート（回想特別仕様）");
    expect(pack.markdown).toContain("意図的に変える要素");
    // 一般制作者向け指示書に生の内部管理 ID が露出しないこと
    expect(pack.markdown).not.toMatch(/\b(wb_|asset_|lib_|cut_|cand_|ref_|eval_)[a-z0-9_]+/i);

    // 商品別パターン広告も同様に場面条件付き指示書を生成できること
    const variantAd = doc.scenes.find((s) => s.category === "product_variant_ad");
    expect(variantAd).toBeDefined();
    if (!variantAd) return;
    const adPack = buildSceneStyleReferencePack(variantAd);
    expect(adPack.markdown).toContain("ポータブルスピーカー S1");
    expect(adPack.markdown).toContain("限定シャンパンゴールド");
    expect(adPack.markdown).not.toMatch(/\b(wb_|asset_|lib_|cut_|cand_|ref_|eval_)[a-z0-9_]+/i);
  });

  it("条件2: 4観点チェック記録・場面別の選択採用と取消・原画/承認済み素材の不変保護・外部送信同意ゲート(未許可ブロック含む)が厳格に機能する", () => {
    let doc = createStarterStyleConsistencyDocument();
    const normalBefore = structuredClone(
      doc.scenes.find((s) => s.category === "character_normal")?.referenceAsset,
    );
    const flashbackRefBefore = structuredClone(
      doc.scenes.find((s) => s.category === "character_flashback")?.referenceAsset,
    );
    const stdAdRefBefore = structuredClone(
      doc.scenes.find((s) => s.category === "product_standard_ad")?.referenceAsset,
    );

    // 1) 4 観点（顔・衣装/パッケージ・色調・背景位置関係）すべてを更新・記録できる
    expect(CONSISTENCY_ASPECT_ORDER).toEqual([
      "face_form",
      "costume_package",
      "color_palette",
      "background_placement",
    ]);
    doc = updateSceneAspectCheck(doc, {
      sceneKey: "scene_char_flashback",
      aspect: "background_placement",
      verdict: "needs_fix",
      note: "ガードレール高さを肩ラインの下まで 15px 下げて再確認",
      nowIso: "2026-12-23T02:00:00.000Z",
    });
    doc = updateSceneAspectCheck(doc, {
      sceneKey: "scene_char_flashback",
      aspect: "background_placement",
      verdict: "match",
      note: "ガードレール修正後の位置関係一致を確認",
      nowIso: "2026-12-23T02:05:00.000Z",
    });
    const updatedFlashback = doc.scenes.find((s) => s.sceneKey === "scene_char_flashback");
    expect(updatedFlashback?.aspectChecks.background_placement.verdict).toBe("match");
    expect(updatedFlashback?.aspectChecks.background_placement.note).toContain(
      "ガードレール修正後",
    );

    // 2) 回想場面と限定カラー広告だけを選択採用 → 通常場面と標準広告は未採用のまま維持
    doc = adoptSceneCandidate(doc, {
      sceneKey: "scene_char_flashback",
      reason: "回想場面の4観点確認完了のため採用",
      nowIso: "2026-12-23T02:10:00.000Z",
    });
    doc = adoptSceneCandidate(doc, {
      sceneKey: "scene_product_variant_ad",
      reason: "限定シャンパンゴールド広告の夜間カフェ表現を採用",
      nowIso: "2026-12-23T02:12:00.000Z",
    });

    expect(
      doc.scenes.find((s) => s.sceneKey === "scene_char_flashback")?.adoptionState.status,
    ).toBe("adopted");
    expect(doc.scenes.find((s) => s.sceneKey === "scene_char_normal")?.adoptionState.status).toBe(
      "pending",
    );
    expect(
      doc.scenes.find((s) => s.sceneKey === "scene_product_variant_ad")?.adoptionState.status,
    ).toBe("adopted");
    expect(
      doc.scenes.find((s) => s.sceneKey === "scene_product_standard_ad")?.adoptionState.status,
    ).toBe("pending");

    // 3) 回想場面だけを取り消し（ロールバック）→ 限定カラー広告は採用済みのまま維持
    doc = rollbackSceneCandidate(doc, {
      sceneKey: "scene_char_flashback",
      reason: "夕方の逆光強度を再調整するため回想場面のみ採用取消",
      nowIso: "2026-12-23T02:15:00.000Z",
    });
    const rolledBack = doc.scenes.find((s) => s.sceneKey === "scene_char_flashback");
    expect(rolledBack?.adoptionState.status).toBe("rolled_back");
    expect(rolledBack?.adoptionState.adoptedCandidateId).toBeNull();
    expect(rolledBack?.adoptionState.history.length).toBe(2);
    expect(
      doc.scenes.find((s) => s.sceneKey === "scene_product_variant_ad")?.adoptionState.status,
    ).toBe("adopted");

    // 4) 原画および承認済み素材は採用・取消の前後で一切変化しない＋直接上書きは拒否される
    expect(doc.scenes.find((s) => s.category === "character_normal")?.referenceAsset).toEqual(
      normalBefore,
    );
    expect(doc.scenes.find((s) => s.category === "character_flashback")?.referenceAsset).toEqual(
      flashbackRefBefore,
    );
    expect(doc.scenes.find((s) => s.category === "product_standard_ad")?.referenceAsset).toEqual(
      stdAdRefBefore,
    );

    const normalRef = doc.scenes.find((s) => s.category === "character_normal")?.referenceAsset;
    expect(normalRef).toBeDefined();
    if (!normalRef) return;
    const overwriteAttempt = attemptOverwriteProtectedAsset(normalRef, {
      displayName: "勝手に上書きした原画",
      styleSummary: "破壊的変更",
    });
    expect(overwriteAttempt.ok).toBe(false);
    expect(overwriteAttempt.blockedReason).toBe("protected_original_or_approved");
    expect(overwriteAttempt.messageJa).toContain("上書き保護");
    expect(overwriteAttempt.preservedAsset).toEqual(normalBefore);

    // 5) 外部送信同意ゲート：未同意ブロック・未許可素材混入ブロック・同意後のみ許可
    const flashback = doc.scenes.find((s) => s.sceneKey === "scene_char_flashback");
    expect(flashback).toBeDefined();
    if (!flashback) return;

    const licensedItems = buildExternalHandoffItemsForScene(flashback);
    const preflightOk = evaluateExternalHandoffPreflight("adobe_firefly", licensedItems);
    expect(preflightOk.canProceedWithConsent).toBe(true);
    expect(preflightOk.destinationLabelJa).toContain("Adobe Firefly");
    expect(preflightOk.items.length).toBe(3);

    // (a) 明示的同意なし → ブロック
    const noConsentResult = executeExternalStyleHandoff(doc, {
      sceneKey: flashback.sceneKey,
      destinationId: "adobe_firefly",
      items: licensedItems,
      agreedByUser: false,
    });
    expect(noConsentResult.ok).toBe(false);
    expect(noConsentResult.blockedReason).toBe("consent_required");
    expect(noConsentResult.nextDocument.externalHandoffLog.length).toBe(0);

    // (b) 未許可素材を含む場合 → 同意チェックがあっても送信ブロック＋日本語理由提示
    const mixedItems = buildExternalHandoffItemsForScene(flashback, doc.extraExternalItems, [
      "ext_unlicensed_ref_sample",
    ]);
    const preflightBlocked = evaluateExternalHandoffPreflight("adobe_firefly", mixedItems);
    expect(preflightBlocked.canProceedWithConsent).toBe(false);
    expect(preflightBlocked.blockedItems.length).toBe(1);
    expect(preflightBlocked.blockedSummaryJa).toContain("未許可");

    const unlicensedSend = executeExternalStyleHandoff(doc, {
      sceneKey: flashback.sceneKey,
      destinationId: "adobe_firefly",
      items: mixedItems,
      agreedByUser: true,
    });
    expect(unlicensedSend.ok).toBe(false);
    expect(unlicensedSend.blockedReason).toBe("unlicensed_asset");
    expect(unlicensedSend.messageJa).toContain("参考スクラップ画像");
    expect(unlicensedSend.nextDocument.externalHandoffLog.length).toBe(0);

    // (c) 全件使用許可済み＋明示的同意あり → 送信成功＆監査記録残存
    const approvedSend = executeExternalStyleHandoff(doc, {
      sceneKey: flashback.sceneKey,
      destinationId: "adobe_firefly",
      items: licensedItems,
      agreedByUser: true,
      consentNote: "送信先と使用許可を確認して承認",
      nowIso: "2026-12-23T02:20:00.000Z",
    });
    expect(approvedSend.ok).toBe(true);
    expect(approvedSend.record?.destinationId).toBe("adobe_firefly");
    expect(approvedSend.nextDocument.externalHandoffLog.length).toBe(1);
    expect(approvedSend.exportedPackMarkdown).toContain("場面条件付き 統一制作指示書");
  });

  it("条件3: 使用許可済み素材のみを対象に準備時間・手直し時間・見落とし・誤指摘を集計比較し、採用推奨範囲を判定出力できる", () => {
    const doc = createStarterStyleConsistencyDocument();

    // 未許可素材や社内限定素材の評価記録追加は拒否される
    const unlicensedEval = addLicensedEvaluationRecord(doc, {
      category: "character_normal",
      sceneTitle: "未許可テスト場面",
      subjectName: "外部キャラ",
      assetTitle: "外部スクラップ画像",
      licenseStatus: "unlicensed",
      baselinePrepMinutes: 30,
      assistedPrepMinutes: 10,
      baselineReworkMinutes: 40,
      assistedReworkMinutes: 15,
      baselineMissedIssues: 2,
      assistedMissedIssues: 0,
      baselineFalsePositives: 0,
      assistedFalsePositives: 0,
    });
    expect(unlicensedEval.ok).toBe(false);
    expect(unlicensedEval.blockedReason).toBe("non_licensed_asset");
    expect(unlicensedEval.messageJa).toContain("使用許可済み素材のみ");

    const restrictedEval = addLicensedEvaluationRecord(doc, {
      category: "product_standard_ad",
      sceneTitle: "社内限定テスト場面",
      subjectName: "未公開商品",
      assetTitle: "社内限定ラフ",
      licenseStatus: "restricted",
      baselinePrepMinutes: 30,
      assistedPrepMinutes: 10,
      baselineReworkMinutes: 40,
      assistedReworkMinutes: 15,
      baselineMissedIssues: 2,
      assistedMissedIssues: 0,
      baselineFalsePositives: 0,
      assistedFalsePositives: 0,
    });
    expect(restrictedEval.ok).toBe(false);
    expect(restrictedEval.blockedReason).toBe("non_licensed_asset");

    // 使用許可済み素材の追加評価記録は受理される
    const added = addLicensedEvaluationRecord(doc, {
      category: "product_standard_ad",
      sceneTitle: "標準広告（追加カット）",
      subjectName: "ポータブルスピーカー S1",
      assetTitle: "スピーカー S1 公式基準カット（承認済み）",
      licenseStatus: "licensed",
      baselinePrepMinutes: 30,
      assistedPrepMinutes: 10,
      baselineReworkMinutes: 40,
      assistedReworkMinutes: 16,
      baselineMissedIssues: 2,
      assistedMissedIssues: 0,
      baselineFalsePositives: 1,
      assistedFalsePositives: 0,
      nowIso: "2026-12-23T02:30:00.000Z",
    });
    expect(added.ok).toBe(true);

    // 仮に未許可レコードが混入した配列が渡されても集計から自動除外される（多層防御）
    const summary = evaluateConsistencyBenchmark([
      ...added.nextDocument.evaluationRecords,
      {
        recordId: "eval_tampered_unlicensed",
        category: "character_normal",
        sceneTitle: "混入テスト",
        subjectName: "未許可",
        assetTitle: "未許可素材",
        licenseStatus: "unlicensed",
        baselinePrepMinutes: 999,
        assistedPrepMinutes: 1,
        baselineReworkMinutes: 999,
        assistedReworkMinutes: 1,
        baselineMissedIssues: 99,
        assistedMissedIssues: 0,
        baselineFalsePositives: 0,
        assistedFalsePositives: 0,
        memo: "",
        recordedAtIso: "2026-12-23T02:31:00.000Z",
      },
    ]);

    expect(summary.excludedNonLicensedCount).toBe(1);
    expect(summary.licensedCaseCount).toBe(5);
    expect(summary.prepReductionPct).toBeGreaterThan(50);
    expect(summary.reworkReductionPct).toBeGreaterThan(50);
    expect(summary.totalAssistedMissedIssues).toBeLessThan(summary.totalBaselineMissedIssues);

    // 人物通常・商品標準・商品限定は積極採用推奨、回想場面（誤指摘+1）は条件付き採用と判定される
    expect(summary.recommendedCategories).toContain("character_normal");
    expect(summary.recommendedCategories).toContain("product_standard_ad");
    expect(summary.recommendedCategories).toContain("product_variant_ad");
    expect(summary.conditionalCategories).toContain("character_flashback");
    expect(summary.recommendedScopeSummaryJa).toContain("積極採用");
    expect(summary.recommendedScopeSummaryJa).toContain("条件付き採用");

    const reportMd = buildEvaluationSummaryMarkdown(summary);
    expect(reportMd).toContain("見本統一支援 比較評価＆採用範囲判定レポート");
    expect(reportMd).toContain("使用許可済み素材のみ");
    expect(reportMd).toContain("見本準備時間");
    expect(reportMd).toContain("手直し時間");
    expect(reportMd).toContain("見落とし件数");
    expect(reportMd).toContain("誤指摘件数");
    expect(reportMd).toContain("推奨採用範囲");
  });

  it("UI統合・無生ID露出・Light/Dark両テーマ高コントラストトークン準拠を実レンダリングで検証する", async () => {
    const studioClient = createBrowserStudioClient();
    const project = await studioClient.createProject({
      name: "第2話_見本統一検証",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await studioClient.getTimeline(project.id);
    const studio = buildMockStudio(project, timeline);

    const libClient = createBrowserAssetLibraryClient({
      initialEntries: createSeedLibraryEntries(),
    });
    assetLibraryActions.resetStore(libClient);
    await assetLibraryActions.loadEntries();
    assetLibraryActions.openStyleConsistencyMode();
    styleConsistencyActions.resetStore();

    // 1) 場面比較・制作指示書タブ（並置 / スプリット / 差分確認）
    for (const mode of ["side_by_side", "split_wipe", "diff_inspect"] as const) {
      styleConsistencyActions.setActiveSection("compare_brief");
      styleConsistencyActions.setCompareMode(mode);
      const html = renderToStaticMarkup(
        createElement(SharedAssetLibraryModal, {
          open: true,
          studio,
          onClose: () => {},
        }),
      );
      expect(html).toContain('data-testid="asset-library-mode-style-consistency"');
      expect(html).toContain('data-testid="style-consistency-panel"');
      expect(html).toContain(`data-testid="style-compare-${mode.replaceAll("_", "-")}"`);
      const visible = extractVisibleText(html);
      expect(visible).toContain("見本統一支援・整合性評価");
      expect(visible).toContain("場面条件付き 統一制作指示書");
      // 一般制作者向け UI の可視テキストに生 ID が露出しないこと
      expect(visible).not.toMatch(/\b(wb_|asset_|lib_|cut_|cand_|ref_|eval_)[a-z0-9_]+/i);
    }

    // 2) 4観点チェック・採否＆外部同意タブ
    styleConsistencyActions.setActiveSection("inspect_consent");
    styleConsistencyActions.selectScene("scene_char_flashback");
    const inspectHtml = renderToStaticMarkup(
      createElement(SharedAssetLibraryModal, {
        open: true,
        studio,
        onClose: () => {},
      }),
    );
    expect(inspectHtml).toContain('data-testid="style-four-aspects-section"');
    expect(inspectHtml).toContain('data-testid="style-external-consent-gate"');
    const inspectVisible = extractVisibleText(inspectHtml);
    expect(inspectVisible).toContain("顔（造形・特徴）");
    expect(inspectVisible).toContain("衣装・パッケージ");
    expect(inspectVisible).toContain("色調・配色");
    expect(inspectVisible).toContain("背景との位置関係");
    expect(inspectVisible).toContain("外部送信・持ち出し同意ゲート");
    expect(inspectVisible).not.toMatch(/\b(wb_|asset_|lib_|cut_|cand_|ref_|eval_)[a-z0-9_]+/i);

    // 3) 効果測定・採用範囲タブ
    styleConsistencyActions.setActiveSection("evaluation");
    const evalHtml = renderToStaticMarkup(
      createElement(SharedAssetLibraryModal, {
        open: true,
        studio,
        onClose: () => {},
      }),
    );
    expect(evalHtml).toContain('data-testid="style-evaluation-panel"');
    expect(evalHtml).toContain('data-testid="style-adoption-scope-verdict"');
    const evalVisible = extractVisibleText(evalHtml);
    expect(evalVisible).toContain("使用許可済み素材のみ対象");
    expect(evalVisible).toContain("採用推奨範囲の判定結果");
    expect(evalVisible).not.toMatch(/\b(wb_|asset_|lib_|cut_|cand_|ref_|eval_)[a-z0-9_]+/i);

    // 4) StyleConsistencyPanel.tsx が暗背景・白文字直書きを含まず CSS テーマ変数で統一されていること
    const panelSource = readFileSync(
      resolve(process.cwd(), "src/features/library/StyleConsistencyPanel.tsx"),
      "utf-8",
    );
    expect(panelSource).not.toMatch(/\bbg-\[#[0-9a-fA-F]{3,8}\]/);
    expect(panelSource).not.toMatch(/\btext-\[#[0-9a-fA-F]{3,8}\]/);
    expect(panelSource).not.toMatch(/\btext-white\b/);
    expect(panelSource).toContain("var(--bg-surface)");
    expect(panelSource).toContain("var(--text-primary)");
    expect(panelSource).toContain("var(--tone-emerald-fg)");
    expect(panelSource).toContain("var(--btn-danger-fg)");

    // 5) ストア経由の操作でも原画保護と選択採用が機能すること
    const storeBefore = getStyleConsistencyState();
    const cand = getSelectedCandidate(storeBefore.document.scenes[1]);
    styleConsistencyActions.adoptScene({
      sceneKey: "scene_char_flashback",
      candidateId: cand.candidateId,
      reason: "ストア経由採用確認",
    });
    expect(
      getStyleConsistencyState().document.scenes.find((s) => s.sceneKey === "scene_char_flashback")
        ?.adoptionState.status,
    ).toBe("adopted");
    expect(
      getStyleConsistencyState().document.scenes.find((s) => s.sceneKey === "scene_char_normal")
        ?.adoptionState.status,
    ).toBe("pending");
  });
});
