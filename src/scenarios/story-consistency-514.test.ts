import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyStoryConsistencyBenchmarkDemo,
  bibleVersionActions,
  type ConsistencyFinding,
  compareSourceIntegrity,
  computeSourceIntegritySnapshot,
  evaluateConsistencyBenchmark,
  extractTimelineCuts,
  filterEvaluatableContradictions,
  getBibleVersionState,
  getShotCastingState,
  getStoryConsistencyState,
  getStoryTimelineState,
  getWorldBibleState,
  isEntryVisibleInContext,
  LICENSED_CONSISTENCY_SAMPLE_ID,
  LICENSED_CONSISTENCY_SAMPLE_TITLE,
  runStoryConsistencyCheck,
  STORY_CONSISTENCY_STORAGE_KEY,
  shotCastingActions,
  storyConsistencyActions,
  storyTimelineActions,
  type WorldBibleContext,
  WorldBibleWorkspace,
  worldBibleActions,
  worldGraphMapActions,
} from "../features/bible";

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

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

/**
 * HTML文字列からタグ属性を除き、利用者が画面上で読むテキストだけを抽出する。
 * 一般制作者向け UI に内部管理 ID (`wb_...`, `cut_...`, `scene_...`, `ste_...`, `stf_...`, `ver_...`, `scd_...`, `scr_...`) が露出していないか検査する。
 */
function stripHtmlTagsToVisibleText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const INTERNAL_ID_PATTERN =
  /\b(?:wb|cut|scene|ste|stf|ver|scd|scr|man|clip|bench)_[a-zA-Z0-9_-]{3,}\b/;

const STORY_CONTEXT: WorldBibleContext = {
  projectId: "proj_ep01_consistency",
  projectTitle: "第1話 潮待ちの回想",
  seriesId: "series_sokai_chronicle",
  seriesTitle: "蒼海年代記",
  sharedScopeId: "scope_sokai_chronicle",
  episodeId: "ep_01",
  episodeTitle: "第1話 潮待ちの回想",
  episodeNumber: 1,
};

function runCheckFromStores(context: WorldBibleContext = STORY_CONTEXT) {
  const scState = getStoryConsistencyState();
  const wbEntries = getWorldBibleState().entries.filter((e) => isEntryVisibleInContext(e, context));
  const castingDoc = getShotCastingState().document;
  const versionDoc = getBibleVersionState().document;
  const timelineDoc = getStoryTimelineState().document;
  const cuts = extractTimelineCuts(null, castingDoc.manualCuts, context.projectId);
  return runStoryConsistencyCheck({
    document: scState.document,
    scopeKey: scState.scopeKey,
    context,
    visibleEntries: wbEntries,
    castingDoc,
    versionDoc,
    timelineDoc,
    timelineCuts: cuts,
  });
}

afterEach(() => {
  storyConsistencyActions.resetAllForTests();
  storyTimelineActions.resetAllForTests();
  worldGraphMapActions.resetAllForTests();
  bibleVersionActions.resetAllForTests();
  shotCastingActions.resetAllForTests();
  worldBibleActions.resetAllForTests();
  vi.restoreAllMocks();
});

describe("セリフ・行動と設定・年表の整合性検査と根拠追跡・比較評価 利用者シナリオ (Issue #514)", () => {
  it("シナリオ 1 (クローズ条件 1): 出会う前の知識・口調・衣装・季節の 4 種不一致を根拠付きで検出し、各指摘から該当カット・根拠設定・採用版・作中時点へ戻れる（内部ID非露出）", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const demo = applyStoryConsistencyBenchmarkDemo(STORY_CONTEXT);
    const result = runCheckFromStores();

    // 1. 4 種の不一致すべてが「矛盾の疑い」として根拠付きで検出される
    const byCategory = new Map(result.contradictionSuspects.map((f) => [f.category, f]));
    const prematureKnowledge = requireValue(
      byCategory.get("premature_knowledge"),
      "premature_knowledge finding",
    );
    const speechTone = requireValue(
      byCategory.get("speech_tone_mismatch"),
      "speech_tone_mismatch finding",
    );
    const costumeMismatch = requireValue(
      byCategory.get("costume_mismatch"),
      "costume_mismatch finding",
    );
    const seasonMismatch = requireValue(
      byCategory.get("season_mismatch"),
      "season_mismatch finding",
    );

    expect(result.contradictionSuspects).toHaveLength(4);
    expect(result.blockedUntraceableCount).toBe(0);
    expect(result.evidenceTraceablePercent).toBe(100);

    // 2. 4 種それぞれが該当カット・根拠設定・採用版(#509)・作中時点(#512)へ戻れる根拠鎖を持つ
    expect(prematureKnowledge.evidence.cutId).toBe(demo.cutFlashbackId);
    expect(prematureKnowledge.evidence.entryId).toBe(demo.aoiId);
    expect(prematureKnowledge.evidence.versionPinned).toBe(true);
    expect(prematureKnowledge.evidence.versionLabel).toContain("承認済み・固定");
    expect(prematureKnowledge.evidence.eventId).toBe(demo.eventEncounterId);
    expect(prematureKnowledge.evidence.phase).toBe("before");

    expect(speechTone.evidence.cutId).toBe(demo.cutFlashbackId);
    expect(speechTone.evidence.entryId).toBe(demo.aoiId);
    expect(speechTone.evidence.versionPinned).toBe(true);
    expect(speechTone.evidence.eventId).toBe(demo.eventEncounterId);

    expect(costumeMismatch.evidence.cutId).toBe(demo.cutEncounterId);
    expect(costumeMismatch.evidence.entryId).toBe(demo.aoiId);
    expect(costumeMismatch.evidence.eventId).toBe(demo.eventEncounterId);
    expect(costumeMismatch.evidence.quotedSourceJa).toContain("民間レインコート");

    expect(seasonMismatch.evidence.cutId).toBe(demo.cutPresentId);
    expect(seasonMismatch.evidence.entryId).toBe(demo.alleyLocationId);
    expect(seasonMismatch.evidence.eventId).toBe(demo.eventCostumeId);
    expect(seasonMismatch.evidence.storyPointLabelJa).toContain("冬");

    // 3. 該当カット・根拠設定・採用版・年表時点の 4 経路ジャンプ先がすべて実在し遷移可能
    shotCastingActions.selectScope("cut", {
      sceneId: prematureKnowledge.evidence.sceneId,
      clipId: prematureKnowledge.evidence.cutId,
    });
    expect(getShotCastingState().selectedClipId).toBe(demo.cutFlashbackId);

    worldBibleActions.selectEntry(requireValue(prematureKnowledge.evidence.entryId, "entryId"));
    expect(getWorldBibleState().selectedEntryId).toBe(demo.aoiId);

    storyTimelineActions.selectEvent(
      prematureKnowledge.evidence.eventId,
      prematureKnowledge.evidence.phase ?? "at",
    );
    storyTimelineActions.selectCut(prematureKnowledge.evidence.cutId);
    expect(getStoryTimelineState().selectedEventId).toBe(demo.eventEncounterId);
    expect(getStoryTimelineState().selectedPhase).toBe("before");
    expect(getStoryTimelineState().selectedCutId).toBe(demo.cutFlashbackId);

    // 4. UI 描画と一般制作者向け画面での内部 ID 非露出を検証
    const html = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context: STORY_CONTEXT,
        initialTab: "consistency",
      }),
    );
    const visibleText = stripHtmlTagsToVisibleText(html);
    expect(visibleText).toContain("整合性検査");
    expect(visibleText).toContain("出会う前の知識");
    expect(visibleText).toContain("口調の不一致");
    expect(visibleText).toContain("衣装の不一致");
    expect(visibleText).toContain("季節の不一致");
    expect(visibleText).toContain("該当カットへ戻る");
    expect(visibleText).toContain("根拠の設定へ");
    expect(visibleText).toContain("採用版へ");
    expect(visibleText).toContain("年表の時点へ");
    expect(visibleText).not.toMatch(INTERNAL_ID_PATTERN);
  });

  it("シナリオ 2 (クローズ条件 2): 設定不足と矛盾の疑いを区別し、意図的例外を除外でき、再確認時も脚本・絵・設定・固定版を改変しない（空振り防止の負の検証3種を含む）", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const demo = applyStoryConsistencyBenchmarkDemo(STORY_CONTEXT);
    const initial = runCheckFromStores();

    // 1. 設定不足（時点曖昧カット C04、口調・衣装ルール未登録のミナ C05）は矛盾の疑いに混ざらず別分類される
    expect(initial.missingSettings.length).toBeGreaterThanOrEqual(2);
    expect(initial.missingSettings.some((f) => f.evidence.cutId === demo.cutAmbiguousId)).toBe(
      true,
    );
    expect(initial.missingSettings.some((f) => f.evidence.cutId === demo.cutUnconfiguredId)).toBe(
      true,
    );
    expect(
      initial.contradictionSuspects.some(
        (f) =>
          f.evidence.cutId === demo.cutAmbiguousId || f.evidence.cutId === demo.cutUnconfiguredId,
      ),
    ).toBe(false);

    // 2. #508 カット固有例外（C01 制服の襟を立てた状態・レン非表示）は矛盾と誤指摘されず意図的例外枠へ尊重される
    expect(
      initial.excludedByException.some(
        (f) => f.exceptionSource === "shot_casting_508" && f.evidence.cutId === demo.cutFlashbackId,
      ),
    ).toBe(true);
    expect(
      initial.contradictionSuspects.some(
        (f) => f.category === "costume_mismatch" && f.evidence.cutId === demo.cutFlashbackId,
      ),
    ).toBe(false);

    // 3. 監督が理由空欄で意図的例外登録を試みると拒否される（入力ガード）
    const targetCostume = requireValue(
      initial.contradictionSuspects.find((f) => f.category === "costume_mismatch"),
      "costume finding",
    );
    const emptyReasonRes = storyConsistencyActions.registerIntentionalException({
      findingKey: targetCostume.findingKey,
      cutTitle: targetCostume.evidence.cutTitle,
      category: targetCostume.category,
      reason: "   ",
    });
    expect(emptyReasonRes.ok).toBe(false);

    // 4. 理由付きで意図的例外へ除外 ＋ 別指摘を保留にする
    const beforeIntegrity = initial.integritySnapshot;
    const regRes = storyConsistencyActions.registerIntentionalException({
      findingKey: targetCostume.findingKey,
      cutTitle: targetCostume.evidence.cutTitle,
      category: targetCostume.category,
      reason: "回想に現在衣装が一瞬重なる心理演出として意図的に残す",
    });
    expect(regRes.ok).toBe(true);

    const targetTone = requireValue(
      initial.contradictionSuspects.find((f) => f.category === "speech_tone_mismatch"),
      "tone finding",
    );
    storyConsistencyActions.setFindingDecision({
      findingKey: targetTone.findingKey,
      status: "deferred",
      note: "脚本会議で言い回しを再検討するまで保留",
    });

    // 5. 再確認を実行しても意図的例外は除外維持・保留も維持され、脚本・絵・設定・固定版・年表は一切改変されない
    const afterRecheck = runCheckFromStores();
    expect(
      afterRecheck.contradictionSuspects.some((f) => f.findingKey === targetCostume.findingKey),
    ).toBe(false);
    expect(
      afterRecheck.excludedByException.some(
        (f) =>
          f.findingKey === targetCostume.findingKey &&
          f.exceptionSource === "director_rule" &&
          f.exceptionReason.includes("心理演出"),
      ),
    ).toBe(true);
    expect(
      afterRecheck.deferredFindings.some(
        (f) => f.findingKey === targetTone.findingKey && f.disposition === "deferred",
      ),
    ).toBe(true);

    const integrityDiff = compareSourceIntegrity(beforeIntegrity, afterRecheck.integritySnapshot);
    expect(integrityDiff.unchanged).toBe(true);
    expect(integrityDiff.changedDomains).toHaveLength(0);

    // 6. 空振り防止の負の検証 (a): 例外を解除して再確認すると矛盾の疑いが再び復活検出される
    storyConsistencyActions.removeIntentionalException(targetCostume.findingKey);
    const afterRemoveException = runCheckFromStores();
    expect(
      afterRemoveException.contradictionSuspects.some(
        (f) => f.findingKey === targetCostume.findingKey,
      ),
    ).toBe(true);

    // 7. 空振り防止の負の検証 (b): 仮にセリフが1文字でも改変された場合、不変性チェックが即座に異常検知する
    const scState = getStoryConsistencyState();
    const mutatedDrafts = scState.document.drafts.map((d, idx) =>
      idx === 0 ? { ...d, dialogueText: `${d.dialogueText}！` } : d,
    );
    const mutatedIntegrity = computeSourceIntegritySnapshot({
      drafts: mutatedDrafts,
      visibleEntries: getWorldBibleState().entries.filter((e) =>
        isEntryVisibleInContext(e, STORY_CONTEXT),
      ),
      castingDoc: getShotCastingState().document,
      versionDoc: getBibleVersionState().document,
      timelineDoc: getStoryTimelineState().document,
    });
    const mutatedDiff = compareSourceIntegrity(beforeIntegrity, mutatedIntegrity);
    expect(mutatedDiff.unchanged).toBe(false);
    expect(mutatedDiff.changedDomains).toContain("カットのセリフ・描写");

    // 8. 空振り防止の負の検証 (c): 根拠（設定・版・時点）が欠けた仮想指摘候補は確定矛盾から遮断される
    const untraceableCandidate: ConsistencyFinding = {
      ...targetCostume,
      findingKey: "untraceable_fake_finding",
      evidence: {
        ...targetCostume.evidence,
        entryId: null,
        entryTitle: null,
        eventId: null,
        eventTitle: null,
        storyPointLabelJa: null,
        traceable: true, // 仮にフラグが立っていても実根拠が欠落していれば遮断される
      },
    };
    const filtered = filterEvaluatableContradictions([targetCostume, untraceableCandidate]);
    expect(filtered.evaluatable).toHaveLength(1);
    expect(filtered.blockedUntraceable).toHaveLength(1);
    expect(filtered.blockedUntraceable[0]?.findingKey).toBe("untraceable_fake_finding");
  });

  it("シナリオ 3 (クローズ条件 3): 使用許可のある同一見本で人単独と検査支援を比較記録して採否と理由を示せ、未許可・別見本・悪化時の負の検証および永続化復元と Undo/Redo が成立する", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    applyStoryConsistencyBenchmarkDemo(STORY_CONTEXT);
    const scState = getStoryConsistencyState();
    const initialRecords = scState.document.comparisonRecords;
    const sampleMeta = scState.document.sampleMetaByScope[scState.scopeKey];
    expect(initialRecords).toHaveLength(1);
    expect(sampleMeta?.licenseStatus).toBe("licensed");

    // 1. 許諾済み同一見本での集計結果: 見落とし削減・修正込み総時間短縮・根拠追跡率100%で「採用」判定と理由が出る
    const report = evaluateConsistencyBenchmark(initialRecords, sampleMeta);
    expect(report.eligibleRecordCount).toBe(1);
    expect(report.manualTotals.missedCount).toBe(2);
    expect(report.assistedTotals.missedCount).toBe(0);
    expect(report.missedDelta).toBe(-2);
    expect(report.manualTotals.totalMinutes).toBe(38);
    expect(report.assistedTotals.totalMinutes).toBe(21);
    expect(report.totalMinutesSaved).toBe(17);
    expect(report.timeReductionPercent).toBeGreaterThan(40);
    expect(report.evidenceTraceablePercent).toBe(100);
    expect(report.verdict).toBe("adopt");
    expect(report.verdictLabelJa).toBe("採用");
    expect(report.verdictReasonJa).toContain("見落としを 2 件削減");

    // 2. 空振り防止の負の検証 (a): 未許可・社内限定の見本は比較評価へ登録できない
    const unlicensedRes = storyConsistencyActions.recordComparisonResult({
      sampleId: LICENSED_CONSISTENCY_SAMPLE_ID,
      sampleTitle: LICENSED_CONSISTENCY_SAMPLE_TITLE,
      licenseStatus: "unlicensed",
      licenseNote: "許諾未取得の外部脚本",
      manualMissedCount: 2,
      manualFalsePositiveCount: 0,
      manualReviewMinutes: 20,
      manualFixMinutes: 10,
      assistedMissedCount: 0,
      assistedFalsePositiveCount: 0,
      assistedReviewMinutes: 10,
      assistedFixMinutes: 10,
      assistedEvidenceTraceableCount: 4,
      assistedTotalEvaluatedFindings: 4,
    });
    expect(unlicensedRes.ok).toBe(false);
    expect(unlicensedRes.errorJa).toContain("使用許可のない見本");

    const restrictedRes = storyConsistencyActions.recordComparisonResult({
      sampleId: LICENSED_CONSISTENCY_SAMPLE_ID,
      sampleTitle: LICENSED_CONSISTENCY_SAMPLE_TITLE,
      licenseStatus: "restricted",
      licenseNote: "社内限定素材",
      manualMissedCount: 2,
      manualFalsePositiveCount: 0,
      manualReviewMinutes: 20,
      manualFixMinutes: 10,
      assistedMissedCount: 0,
      assistedFalsePositiveCount: 0,
      assistedReviewMinutes: 10,
      assistedFixMinutes: 10,
      assistedEvidenceTraceableCount: 4,
      assistedTotalEvaluatedFindings: 4,
    });
    expect(restrictedRes.ok).toBe(false);

    // 3. 空振り防止の負の検証 (b): 同一見本でない（別見本ID）比較はブロックされる
    const mismatchSampleRes = storyConsistencyActions.recordComparisonResult({
      sampleId: "different_sample_v2",
      sampleTitle: "別の検証見本",
      licenseStatus: "licensed",
      licenseNote: "使用許可済み",
      manualMissedCount: 2,
      manualFalsePositiveCount: 0,
      manualReviewMinutes: 20,
      manualFixMinutes: 10,
      assistedMissedCount: 0,
      assistedFalsePositiveCount: 0,
      assistedReviewMinutes: 10,
      assistedFixMinutes: 10,
      assistedEvidenceTraceableCount: 4,
      assistedTotalEvaluatedFindings: 4,
    });
    expect(mismatchSampleRes.ok).toBe(false);
    expect(mismatchSampleRes.errorJa).toContain("同一の見本");

    // 4. 空振り防止の負の検証 (c): 誤指摘過多・総時間悪化・見落とし改善なしでは「見送り」判定と理由になる
    const badReport = evaluateConsistencyBenchmark(
      [
        {
          recordId: "scr_bad_case",
          scopeKey: scState.scopeKey,
          sampleId: LICENSED_CONSISTENCY_SAMPLE_ID,
          sampleTitle: LICENSED_CONSISTENCY_SAMPLE_TITLE,
          licenseStatus: "licensed",
          licenseNote: "使用許可済み",
          recordedAtIso: "2026-12-23T00:00:00Z",
          manualBaseline: {
            missedCount: 1,
            falsePositiveCount: 1,
            reviewMinutes: 18,
            fixMinutes: 10,
            totalMinutes: 28,
          },
          assistedResult: {
            missedCount: 2,
            falsePositiveCount: 6,
            reviewMinutes: 26,
            fixMinutes: 14,
            totalMinutes: 40,
            evidenceTraceableCount: 3,
            totalEvaluatedFindings: 4,
          },
          directorMemo: "誤指摘が多く確認時間が悪化した",
        },
      ],
      sampleMeta,
    );
    expect(badReport.verdict).toBe("reject");
    expect(badReport.verdictLabelJa).toBe("見送り");
    expect(badReport.verdictReasonJa).toContain("見送り");

    // 5. 比較評価ビューの UI 描画に採否・比較表が含まれ内部 ID が露出しない
    storyConsistencyActions.setActiveSubView("evaluation");
    const evalHtml = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context: STORY_CONTEXT,
        initialTab: "consistency",
      }),
    );
    const evalVisibleText = stripHtmlTagsToVisibleText(evalHtml);
    expect(evalVisibleText).toContain("使用許可済み");
    expect(evalVisibleText).toContain("採用");
    expect(evalVisibleText).toContain("修正込みの総時間");
    expect(evalVisibleText).not.toMatch(INTERNAL_ID_PATTERN);

    // 6. 意図的例外＋比較記録追加後に永続化(localStorage)から完全復元でき、Undo / Redo も効く
    const finding = requireValue(runCheckFromStores().contradictionSuspects[0], "first finding");
    storyConsistencyActions.registerIntentionalException({
      findingKey: finding.findingKey,
      cutTitle: finding.evidence.cutTitle,
      category: finding.category,
      reason: "永続化テスト用の意図的例外",
    });
    expect(storyConsistencyActions.undo()).toBe(true);
    expect(getStoryConsistencyState().document.exceptionRules).toHaveLength(0);
    expect(storyConsistencyActions.redo()).toBe(true);
    expect(getStoryConsistencyState().document.exceptionRules).toHaveLength(1);

    const rawSaved = storage.getItem(STORY_CONSISTENCY_STORAGE_KEY);
    expect(rawSaved).toBeTruthy();

    // メモリをクリアしてストレージから再読込（ハイドレート）
    storyConsistencyActions.resetAllForTests({ clearStorage: false });
    storyConsistencyActions.syncContext(STORY_CONTEXT);
    const restored = getStoryConsistencyState();
    expect(restored.document.drafts).toHaveLength(5);
    expect(restored.document.exceptionRules).toHaveLength(1);
    expect(restored.document.exceptionRules[0]?.reason).toBe("永続化テスト用の意図的例外");
    expect(restored.document.comparisonRecords).toHaveLength(1);
    expect(restored.document.sampleMetaByScope[restored.scopeKey]?.licenseStatus).toBe("licensed");
  });

  it("シナリオ 4: 整合性検査を使わない通常作品（単発商品紹介）では自動投入や不要警告が起きず既存編集に支障がない", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const plainContext: WorldBibleContext = {
      projectId: "proj_single_product_promo",
      projectTitle: "単発商品紹介動画",
      seriesId: null,
      seriesTitle: null,
      sharedScopeId: null,
      episodeId: null,
      episodeTitle: null,
      episodeNumber: null,
    };

    worldBibleActions.syncContext(plainContext, { seedIfEmpty: false });
    storyConsistencyActions.syncContext(plainContext);

    const emptyCheck = runCheckFromStores(plainContext);
    expect(emptyCheck.contradictionSuspects).toHaveLength(0);
    expect(emptyCheck.missingSettings).toHaveLength(0);
    expect(emptyCheck.excludedByException).toHaveLength(0);

    const html = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context: plainContext,
        initialTab: "consistency",
      }),
    );
    const visibleText = stripHtmlTagsToVisibleText(html);
    expect(visibleText).toContain("単発動画や商品紹介など整合性検査を使わない作品では");
    expect(visibleText).toContain("使用許可済みの検証見本を読み込んで試す");
    expect(visibleText).not.toMatch(INTERNAL_ID_PATTERN);
  });
});
