import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BIBLE_VERSIONS_STORAGE_KEY,
  bibleVersionActions,
  buildRevisionImpactPreview,
  canDeleteRevision,
  getBibleVersionState,
  getEntryRevisions,
  getShotCastingState,
  overrideField,
  resolveAdoptedEntrySnapshot,
  resolveShotCastingContext,
  shotCastingActions,
  type WorldBibleContext,
  WorldBibleWorkspace,
  worldBibleActions,
} from "../features/bible";
import { createSeedLibraryEntries } from "../features/library";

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

afterEach(() => {
  bibleVersionActions.resetAllForTests();
  shotCastingActions.resetAllForTests();
  worldBibleActions.resetAllForTests();
  vi.restoreAllMocks();
});

describe("設定の版管理・選択的改訂・採用版固定 利用者シナリオ (Issue #509)", () => {
  it("シナリオ 1 (クローズ条件 1): 衣装設定 v1 を第1話(承認済固定)と第2話(作業中・カット固有例外あり)で採用した状態から新版 v2 を作成し、更新前に説明・見本の差分と影響する作品・話・場面・カット・採用版を一覧確認できる", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const library = createSeedLibraryEntries();
    const sampleOld = requireValue(library[0], "sampleOld");
    const sampleAdded = requireValue(library[1], "sampleAdded");
    const sampleKept = requireValue(library[2], "sampleKept");

    const ep2Context: WorldBibleContext = {
      projectId: "proj_ep02",
      projectTitle: "第2話 夏の足音",
      seriesId: "series_aoi_story",
      seriesTitle: "蒼の記憶シリーズ",
      sharedScopeId: "scope_series_aoi",
      episodeId: "ep_02",
      episodeTitle: "第2話 夏の足音",
      episodeNumber: 2,
    };

    worldBibleActions.syncContext(ep2Context, { seedIfEmpty: false });
    shotCastingActions.syncContext(ep2Context);
    bibleVersionActions.syncContext(ep2Context);

    // 衣装設定を v1 として登録
    const costumeEntry = worldBibleActions.addEntry({
      kind: "costume",
      title: "主人公アオイ 標準衣装",
      disambiguationTag: "春編・基準版",
      scope: "series",
      summary: "紺色トレンチコート＋白シャツ＋黒スニーカーを基本とする。",
      rules: ["トレンチコートのボタンは必ず最上部以外を留める", "袖口は折り返さず手首まで伸ばす"],
      details: "第1話の現代パート全体で基準とする標準衣装。",
      linkedSamples: [
        {
          assetId: sampleOld.id,
          roleLabel: "春コート正面見本",
          capturedTitle: sampleOld.title,
          capturedKind: sampleOld.kind,
          note: "春編の紺色トーン基準",
          linkedAtIso: "2026-12-10T09:00:00.000Z",
        },
        {
          assetId: sampleKept.id,
          roleLabel: "背景配色バランス見本",
          capturedTitle: sampleKept.title,
          capturedKind: sampleKept.kind,
          note: "夜景での衣装コントラスト確認用",
          linkedAtIso: "2026-12-10T09:00:00.000Z",
        },
      ],
    });

    const v1 = bibleVersionActions.ensureBaselineForEntry(costumeEntry, {
      changeReason: "初版：第1話 公開・承認済みの標準衣装",
      nowIso: "2026-12-10T10:00:00.000Z",
    });

    // 第1話（承認済み固定・v1）と第2話（作業中・v1）を採用登録
    const ep1Rec = requireValue(
      bibleVersionActions.registerAdoption({
        entryId: costumeEntry.entryId,
        scopeKind: "episode",
        scopeId: "ep_01",
        projectId: "proj_ep01",
        projectTitle: "第1話 雨の記憶",
        seriesId: "series_aoi_story",
        episodeId: "ep_01",
        episodeNumber: 1,
        scopeTitle: "第1話 雨の記憶",
        statusLabel: "承認済み・公開済",
        adoptedVersionId: v1.versionId,
        pinned: true,
        approved: true,
        adoptedReason: "公開承認済みのため v1 で固定",
        nowIso: "2026-12-11T18:00:00.000Z",
      }),
      "ep1Rec",
    );

    const ep2Rec = requireValue(
      bibleVersionActions.registerAdoption({
        entryId: costumeEntry.entryId,
        scopeKind: "episode",
        scopeId: "ep_02",
        projectId: "proj_ep02",
        projectTitle: "第2話 夏の足音",
        seriesId: "series_aoi_story",
        episodeId: "ep_02",
        episodeNumber: 2,
        scopeTitle: "第2話 夏の足音",
        statusLabel: "作業中",
        adoptedVersionId: v1.versionId,
        pinned: false,
        approved: false,
        adoptedReason: "第1話と同じ v1 から作業開始",
        nowIso: "2026-12-15T10:00:00.000Z",
      }),
      "ep2Rec",
    );

    // #508: 第2話に場面と2カットを作り、回想カットだけカット固有の上着例外を付与
    const ep2Scene = shotCastingActions.createScene({
      sceneId: "scene_ep2_flashback",
      title: "第2話 回想パート",
      summary: "雨上がりの通学路カット",
      kindTag: "回想",
    });
    const ep2PresentCut = shotCastingActions.addManualCut({
      clipId: "cut_ep2_present_01",
      name: "C01_第2話・駅前導入",
      durationMs: 4000,
    });
    const ep2FlashbackCut = shotCastingActions.addManualCut({
      clipId: "cut_ep2_flashback_02",
      name: "C02_第2話・回想通学路",
      durationMs: 3500,
    });
    shotCastingActions.assignCutToScene(ep2FlashbackCut.clipId, ep2Scene.sceneId);
    shotCastingActions.setCastMemberField(
      "cut",
      ep2FlashbackCut.clipId,
      {
        entryId: costumeEntry.entryId,
        subjectKind: "character",
        fallbackTitle: "主人公 アオイ",
      },
      "costumeOrColor",
      overrideField("黄色いレインコート", "回想カットだけ雨用上着を固定"),
    );

    // 説明と見本を更新した新版 v2 を作成（まだどの話へも反映しない！）
    const v2 = bibleVersionActions.createRevision(costumeEntry, {
      changeReason: "第2話から夏期仕様（リネンジャケット）へ改訂・見本差し替え",
      nowIso: "2026-12-22T12:00:00.000Z",
      snapshotPatch: {
        disambiguationTag: "夏編・改訂版",
        summary: "薄手ベージュリネンジャケット＋白Tシャツへ変更（袖まくり基準あり）。",
        rules: [
          "トレンチコートのボタンは必ず最上部以外を留める",
          "第2話以降は薄手リネンジャケットを基本とし袖を7分丈にまくる",
        ],
        details: "夏期パート向けに生地の軽さと明度を上げた改訂版。第1話には適用しない。",
        linkedSamples: [
          {
            assetId: sampleKept.id,
            roleLabel: "背景配色バランス見本",
            capturedTitle: sampleKept.title,
            capturedKind: sampleKept.kind,
            note: "夏期ライティング用に彩度基準を追記",
            linkedAtIso: "2026-12-22T12:00:00.000Z",
          },
          {
            assetId: sampleAdded.id,
            roleLabel: "夏ジャケット新見本",
            capturedTitle: sampleAdded.title,
            capturedKind: sampleAdded.kind,
            note: "v2で追加した生地質感見本",
            linkedAtIso: "2026-12-22T12:00:00.000Z",
          },
        ],
      },
    });

    // 新版作成直後は、第1話も第2話も v1 のまま 1 ミリも変わっていないことを検証
    const versionDoc = getBibleVersionState().document;
    expect(
      resolveAdoptedEntrySnapshot(versionDoc, costumeEntry, "episode", "ep_01").revision?.label,
    ).toBe("v1");
    expect(
      resolveAdoptedEntrySnapshot(versionDoc, costumeEntry, "episode", "ep_02").revision?.label,
    ).toBe("v1");

    // 更新前に変更前後比較（説明・決まり・見本）と影響一覧を確認
    const preview = requireValue(
      buildRevisionImpactPreview(versionDoc, {
        entryId: costumeEntry.entryId,
        fromVersionId: v1.versionId,
        toVersionId: v2.versionId,
        castingDoc: getShotCastingState().document,
        activeProjectId: "proj_ep02",
      }),
      "impactPreview",
    );

    expect(preview.diff.hasAnyChange).toBe(true);
    expect(preview.diff.summaryDiff.changed).toBe(true);
    expect(preview.diff.summaryDiff.before).toContain("紺色トレンチコート");
    expect(preview.diff.summaryDiff.after).toContain("薄手ベージュリネンジャケット");
    expect(preview.diff.detailsDiff.changed).toBe(true);
    expect(preview.diff.rulesDiff.removed).toEqual(["袖口は折り返さず手首まで伸ばす"]);
    expect(preview.diff.rulesDiff.added).toEqual([
      "第2話以降は薄手リネンジャケットを基本とし袖を7分丈にまくる",
    ]);
    expect(preview.diff.samplesDiff.removed.map((s) => s.assetId)).toEqual([sampleOld.id]);
    expect(preview.diff.samplesDiff.added.map((s) => s.assetId)).toEqual([sampleAdded.id]);
    expect(preview.diff.samplesDiff.modified.map((m) => m.after.assetId)).toEqual([sampleKept.id]);

    // 影響する作品・話・場面・カット・採用版・承認固定・カット固有例外の一覧を検証
    expect(preview.totalScopes).toBe(2);
    expect(preview.pinnedScopeCount).toBe(1);
    expect(preview.updatableScopeCount).toBe(1);
    expect(preview.totalCutExceptionsPreserved).toBe(1);

    const ep1Impact = requireValue(
      preview.impactedScopes.find((s) => s.record.recordId === ep1Rec.recordId),
      "ep1Impact",
    );
    expect(ep1Impact.currentRevision?.label).toBe("v1");
    expect(ep1Impact.protectedByPin).toBe(true);
    expect(ep1Impact.defaultSelected).toBe(false);

    const ep2Impact = requireValue(
      preview.impactedScopes.find((s) => s.record.recordId === ep2Rec.recordId),
      "ep2Impact",
    );
    expect(ep2Impact.currentRevision?.label).toBe("v1");
    expect(ep2Impact.protectedByPin).toBe(false);
    expect(ep2Impact.defaultSelected).toBe(true);
    expect(ep2Impact.relatedScenes.map((s) => s.title)).toContain("第2話 回想パート");
    expect(ep2Impact.relatedCuts.map((c) => c.clipId)).toEqual(
      expect.arrayContaining([ep2PresentCut.clipId, ep2FlashbackCut.clipId]),
    );
    const flashbackCutSummary = requireValue(
      ep2Impact.relatedCuts.find((c) => c.clipId === ep2FlashbackCut.clipId),
      "flashbackCutSummary",
    );
    expect(flashbackCutSummary.hasCutOverride).toBe(true);
    expect(flashbackCutSummary.cutOverrideDetails.join(" ")).toContain("黄色いレインコート");

    // UI 統合確認: WorldBibleWorkspace の「版管理・選択改訂」タブに差分と影響一覧が表示される
    const html = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context: ep2Context,
        initialTab: "versions",
      }),
    );
    expect(html).toContain("変更前後の比較（説明・決まり・見本）");
    expect(html).toContain("影響する作品・話・カット一覧と選択的反映");
    expect(html).toContain("承認済み固定（変更保護）");
    expect(html).toContain("第1話 雨の記憶");
    expect(html).toContain("第2話 夏の足音");
    expect(html).toContain("黄色いレインコート");
  });

  it("シナリオ 2 (クローズ条件 2): 承認済みの第1話を v1 のまま保ち第2話だけ新版 v2 を採用でき、第2話のカット固有例外（衣装・広告限定カラー）も一切消えない", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const ep2Context: WorldBibleContext = {
      projectId: "proj_cm_02",
      projectTitle: "第2弾CM 制作版",
      seriesId: "series_speaker_cm",
      seriesTitle: "スピーカーCMシリーズ",
      sharedScopeId: "scope_speaker_cm",
      episodeId: "ep_02",
      episodeTitle: "第2弾CM",
      episodeNumber: 2,
    };

    worldBibleActions.syncContext(ep2Context, { seedIfEmpty: false });
    shotCastingActions.syncContext(ep2Context);
    bibleVersionActions.syncContext(ep2Context);

    const productEntry = worldBibleActions.addEntry({
      kind: "product",
      title: "精密Bluetoothスピーカー S1",
      scope: "series",
      summary: "第1弾CM基準：マットブラック筐体＋暖色アンバーLED。",
      rules: ["製品表記は「S1」に統一する"],
      details: "標準色マットブラックを基準とする。",
    });

    const v1 = bibleVersionActions.ensureBaselineForEntry(productEntry, {
      changeReason: "初版：第1弾CM 承認済みの正式名称・仕様",
      nowIso: "2026-12-01T10:00:00.000Z",
    });

    const ep1Rec = requireValue(
      bibleVersionActions.registerAdoption({
        entryId: productEntry.entryId,
        scopeKind: "episode",
        scopeId: "ep_01",
        projectId: "proj_cm_01",
        projectTitle: "第1弾CM 公開版",
        seriesId: "series_speaker_cm",
        episodeId: "ep_01",
        episodeNumber: 1,
        scopeTitle: "第1弾CM 公開版",
        adoptedVersionId: v1.versionId,
        pinned: true,
        approved: true,
        adoptedReason: "放映承認済みのため v1 で固定保護",
      }),
      "ep1Rec",
    );

    const ep2Rec = requireValue(
      bibleVersionActions.registerAdoption({
        entryId: productEntry.entryId,
        scopeKind: "episode",
        scopeId: "ep_02",
        projectId: "proj_cm_02",
        projectTitle: "第2弾CM 制作版",
        seriesId: "series_speaker_cm",
        episodeId: "ep_02",
        episodeNumber: 2,
        scopeTitle: "第2弾CM 制作版",
        adoptedVersionId: v1.versionId,
        pinned: false,
        approved: false,
        adoptedReason: "第2弾CM 初期制作開始",
      }),
      "ep2Rec",
    );

    // #508: 第2弾CM に標準カットと限定カラー例外カットを設定
    const subject = {
      entryId: productEntry.entryId,
      subjectKind: "product" as const,
      fallbackTitle: productEntry.title,
    };
    shotCastingActions.addCastSubject("series", "series_speaker_cm", {
      ...subject,
      initialAgeOrVariant: "標準エディション",
      initialCostumeOrColor: "マットブラック",
      reason: "シリーズ基本仕様",
    });
    const standardCut = shotCastingActions.addManualCut({
      clipId: "cut_cm2_std",
      name: "C01_標準カラーカット",
      durationMs: 3000,
    });
    const limitedColorCut = shotCastingActions.addManualCut({
      clipId: "cut_cm2_limited",
      name: "C02_限定カラーカット",
      durationMs: 3000,
    });
    shotCastingActions.setCastMemberField(
      "cut",
      limitedColorCut.clipId,
      subject,
      "costumeOrColor",
      overrideField("春限定サクラピンク", "このカットだけ限定カラーを固定"),
    );

    // 正式名称を改訂した新版 v2 を作成
    const v2 = bibleVersionActions.createRevision(productEntry, {
      changeReason: "第2弾CMより正式商品名を「S1 Pro Mk-II」へ改訂",
      nowIso: "2026-12-22T13:00:00.000Z",
      snapshotPatch: {
        title: "精密Bluetoothスピーカー S1 Pro Mk-II",
        summary: "第2弾CM基準：正式名称へ Pro Mk-II を追加し、面取りハイライトを強調。",
        rules: ["製品表記は「S1 Pro Mk-II」に統一する"],
      },
    });

    // 誤って承認済み固定の第1話(ep1Rec)も含めて適用を試みても、ガードにより第1話は保護され第2話だけ v2 になる
    const applyResult = bibleVersionActions.applyRevisionToSelected({
      entryId: productEntry.entryId,
      targetVersionId: v2.versionId,
      selectedRecordIds: [ep1Rec.recordId, ep2Rec.recordId],
      reason: "第2弾CMのみ新正式名称 v2 を採用",
      nowIso: "2026-12-22T13:05:00.000Z",
    });

    expect(applyResult.appliedRecordIds).toEqual([ep2Rec.recordId]);
    expect(applyResult.skippedPinnedRecordIds).toEqual([ep1Rec.recordId]);

    const afterDoc = getBibleVersionState().document;
    const ep1Resolved = resolveAdoptedEntrySnapshot(afterDoc, productEntry, "episode", "ep_01");
    const ep2Resolved = resolveAdoptedEntrySnapshot(afterDoc, productEntry, "episode", "ep_02");

    // 第1話は v1 のまま不変
    expect(ep1Resolved.revision?.label).toBe("v1");
    expect(ep1Resolved.entry.title).toBe("精密Bluetoothスピーカー S1");
    expect(ep1Resolved.entry.rules).toEqual(["製品表記は「S1」に統一する"]);

    // 第2話だけ v2 へ更新
    expect(ep2Resolved.revision?.label).toBe("v2");
    expect(ep2Resolved.entry.title).toBe("精密Bluetoothスピーカー S1 Pro Mk-II");
    expect(ep2Resolved.entry.rules).toEqual(["製品表記は「S1 Pro Mk-II」に統一する"]);

    // 第2話のカット固有例外（#508）が一切消えていないことを検証
    const castingDoc = getShotCastingState().document;
    const limitedResolved = resolveShotCastingContext(
      castingDoc,
      {
        targetLevel: "cut",
        seriesId: "series_speaker_cm",
        projectId: "proj_cm_02",
        episodeId: "ep_02",
        clipId: limitedColorCut.clipId,
      },
      [ep2Resolved.entry],
    );
    const limitedMember = requireValue(
      limitedResolved.castMembers.find((m) => m.entryId === productEntry.entryId),
      "limitedMember",
    );
    expect(limitedMember.displayTitle).toBe("精密Bluetoothスピーカー S1 Pro Mk-II");
    expect(limitedMember.costumeOrColor.effectiveValue).toBe("春限定サクラピンク");
    expect(limitedMember.costumeOrColor.sourceLevel).toBe("cut");
    expect(limitedMember.costumeOrColor.reason).toBe("このカットだけ限定カラーを固定");

    // 標準カットは上位の標準カラー継承をそのまま維持
    const stdResolved = resolveShotCastingContext(
      castingDoc,
      {
        targetLevel: "cut",
        seriesId: "series_speaker_cm",
        projectId: "proj_cm_02",
        episodeId: "ep_02",
        clipId: standardCut.clipId,
      },
      [ep2Resolved.entry],
    );
    const stdMember = requireValue(
      stdResolved.castMembers.find((m) => m.entryId === productEntry.entryId),
      "stdMember",
    );
    expect(stdMember.costumeOrColor.effectiveValue).toBe("マットブラック");
    expect(stdMember.costumeOrColor.sourceLevel).toBe("series");
  });

  it("シナリオ 3 (クローズ条件 3): 保存・再読込および編集履歴消去後も各話の採用版と変更理由が分かり、第2話だけ前版へ戻せ、参照中の版を削除しようとしても拒否され失われない", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const ctx: WorldBibleContext = {
      projectId: "proj_ep02",
      projectTitle: "第2話",
      seriesId: "series_persist_test",
      seriesTitle: "永続検証シリーズ",
      sharedScopeId: "scope_persist",
      episodeId: "ep_02",
      episodeTitle: "第2話",
      episodeNumber: 2,
    };

    worldBibleActions.syncContext(ctx, { seedIfEmpty: false });
    shotCastingActions.syncContext(ctx);
    bibleVersionActions.syncContext(ctx);

    const entry = worldBibleActions.addEntry({
      kind: "costume",
      title: "主人公 制服仕様",
      scope: "series",
      summary: "冬服ブレザー（濃紺）",
      rules: ["リボンは赤系チェック"],
      details: "第1話基準",
    });
    // 記事の編集履歴（Undoスタック）を積んでおく
    worldBibleActions.updateEntry(entry.entryId, { details: "第1話基準・補足追記" });

    const v1 = bibleVersionActions.ensureBaselineForEntry(entry, {
      changeReason: "初版：冬服ブレザー確定仕様",
      nowIso: "2026-12-01T09:00:00.000Z",
    });
    const v2 = bibleVersionActions.createRevision(entry, {
      changeReason: "第2話向け夏服ベスト改訂",
      nowIso: "2026-12-15T10:00:00.000Z",
      snapshotPatch: {
        summary: "夏服ニットベスト（アイボリー）",
        rules: ["リボンは紺系無地へ変更"],
      },
    });

    const ep1Rec = requireValue(
      bibleVersionActions.registerAdoption({
        entryId: entry.entryId,
        scopeKind: "episode",
        scopeId: "ep_01",
        projectId: "proj_ep01",
        scopeTitle: "第1話 公開済",
        adoptedVersionId: v1.versionId,
        pinned: true,
        approved: true,
        adoptedReason: "第1話 納品承認のため冬服 v1 で固定",
        nowIso: "2026-12-02T12:00:00.000Z",
      }),
      "ep1Rec",
    );
    const ep2Rec = requireValue(
      bibleVersionActions.registerAdoption({
        entryId: entry.entryId,
        scopeKind: "episode",
        scopeId: "ep_02",
        projectId: "proj_ep02",
        scopeTitle: "第2話 制作中",
        adoptedVersionId: v1.versionId,
        pinned: false,
        approved: false,
        adoptedReason: "第2話 初期開始版",
        nowIso: "2026-12-10T12:00:00.000Z",
      }),
      "ep2Rec",
    );

    // 第2話だけ v2 へ更新
    bibleVersionActions.applyRevisionToSelected({
      entryId: entry.entryId,
      targetVersionId: v2.versionId,
      selectedRecordIds: [ep2Rec.recordId],
      reason: "第2話から夏服 v2 を採用",
      nowIso: "2026-12-16T15:00:00.000Z",
    });

    // 編集履歴（Undo/Redo）を完全消去しても、版管理のストレージは独立永続化されている
    worldBibleActions.clearHistory();
    expect(storage.getItem(BIBLE_VERSIONS_STORAGE_KEY)).toBeTruthy();

    // メモリをリセットしてストレージから完全再読込（アプリ再起動・作業再開を再現）
    worldBibleActions.resetAllForTests({ clearStorage: false });
    shotCastingActions.resetAllForTests({ clearStorage: false });
    bibleVersionActions.resetAllForTests({ clearStorage: false });

    worldBibleActions.syncContext(ctx, { seedIfEmpty: false });
    shotCastingActions.syncContext(ctx);
    bibleVersionActions.syncContext(ctx);

    const reloadedDoc = getBibleVersionState().document;
    expect(getEntryRevisions(reloadedDoc, entry.entryId).map((r) => r.label)).toEqual(["v1", "v2"]);

    const ep1AfterReload = resolveAdoptedEntrySnapshot(reloadedDoc, entry, "episode", "ep_01");
    const ep2AfterReload = resolveAdoptedEntrySnapshot(reloadedDoc, entry, "episode", "ep_02");
    expect(ep1AfterReload.revision?.label).toBe("v1");
    expect(ep1AfterReload.record?.adoptedReason).toBe("第1話 納品承認のため冬服 v1 で固定");
    expect(ep1AfterReload.entry.summary).toBe("冬服ブレザー（濃紺）");
    expect(ep2AfterReload.revision?.label).toBe("v2");
    expect(ep2AfterReload.record?.adoptedReason).toBe("第2話から夏服 v2 を採用");
    expect(ep2AfterReload.entry.summary).toBe("夏服ニットベスト（アイボリー）");

    // 参照中版の誤削除防止ガード: 第1話が参照中の v1 も第2話が参照中の v2 も削除拒否される
    const checkV1 = canDeleteRevision(reloadedDoc, entry.entryId, v1.versionId);
    expect(checkV1.allowed).toBe(false);
    expect(checkV1.reasonCode).toBe("referenced_by_scopes");
    expect(checkV1.referencingRecords.map((r) => r.recordId)).toEqual([ep1Rec.recordId]);

    const deleteV1Attempt = bibleVersionActions.deleteRevision(entry.entryId, v1.versionId);
    expect(deleteV1Attempt.ok).toBe(false);
    expect(getEntryRevisions(getBibleVersionState().document, entry.entryId)).toHaveLength(2);

    const deleteV2Attempt = bibleVersionActions.deleteRevision(entry.entryId, v2.versionId);
    expect(deleteV2Attempt.ok).toBe(false);
    expect(deleteV2Attempt.check.referencingRecords.map((r) => r.recordId)).toEqual([
      ep2Rec.recordId,
    ]);

    // 選んだ第2話だけを前の版（v1）へワンクリックロールバック（第1話は影響なし）
    const rollbackRes = bibleVersionActions.rollbackScope({
      entryId: entry.entryId,
      recordId: ep2Rec.recordId,
      reason: "第2話も演出方針変更のため冬服 v1 へ差し戻し",
      nowIso: "2026-12-22T16:00:00.000Z",
    });
    expect(rollbackRes.ok).toBe(true);
    expect(rollbackRes.updatedRecord?.adoptedVersionId).toBe(v1.versionId);
    expect(rollbackRes.updatedRecord?.adoptedReason).toBe(
      "第2話も演出方針変更のため冬服 v1 へ差し戻し",
    );

    const postRollbackDoc = getBibleVersionState().document;
    expect(
      resolveAdoptedEntrySnapshot(postRollbackDoc, entry, "episode", "ep_02").entry.summary,
    ).toBe("冬服ブレザー（濃紺）");
    expect(
      resolveAdoptedEntrySnapshot(postRollbackDoc, entry, "episode", "ep_01").record?.pinned,
    ).toBe(true);

    // まだ v1 は第1話・第2話の両方から参照中のため絶対に削除できない
    const deleteV1StillBlocked = bibleVersionActions.deleteRevision(entry.entryId, v1.versionId);
    expect(deleteV1StillBlocked.ok).toBe(false);
    expect(deleteV1StillBlocked.check.referencingRecords).toHaveLength(2);

    // 一方、ロールバック後にどの話からも参照されなくなった v2 は安全に削除できる
    const deleteUnusedV2 = bibleVersionActions.deleteRevision(entry.entryId, v2.versionId);
    expect(deleteUnusedV2.ok).toBe(true);
    expect(
      getEntryRevisions(getBibleVersionState().document, entry.entryId).map((r) => r.label),
    ).toEqual(["v1"]);

    // 最後に残った唯一の基準版 v1 は参照を外しても削除できない（誤消失防止）
    bibleVersionActions.setScopePinned(ep1Rec.recordId, false);
    const deleteLastRev = bibleVersionActions.deleteRevision(entry.entryId, v1.versionId);
    expect(deleteLastRev.ok).toBe(false);
  });
});
