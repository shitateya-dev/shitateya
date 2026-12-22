import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  compareCutVersionReferences,
  computeStoryboardTimelineLayout,
  countOutOfRangeAnnotations,
  createRevisedBoardVariantDataUrl,
  executeStoryboardTimelineSync,
  filterReviewAnnotations,
  getCutFrameCount,
  resolveActiveCutVersion,
  resolveAnnotationVisibility,
  StoryboardWorkspace,
  storyboardActions,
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

afterEach(() => {
  storyboardActions.resetAllForTests();
  vi.restoreAllMocks();
});

describe("Frame.io 級カット版比較・カット/コマ/版紐づけ修正指示＆個別差し戻し 利用者シナリオ (Issue #493)", () => {
  it("シナリオ 1（クローズ条件1）: 修正箇所ピン・担当者・指示・対象版・確認状況を登録し、別カット先頭挿入や並べ替え後も同じ場面とカット内コマへ正確に戻れる", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const projectId = "proj_review_493_s1";
    const initial = storyboardActions.setActiveProject(projectId);
    expect(initial.cuts.map((c) => c.cutCode)).toEqual(["C-001", "C-002", "C-003"]);

    const cut2 = initial.cuts[1];
    const cut2V1 = cut2.versions[0];
    expect(cut2V1.versionLabel).toBe("v1");

    // C-002 のカット内 60f (2.0秒地点)・v1・ピン座標へ修正指示を登録
    const added = storyboardActions.addReviewAnnotation({
      cutId: cut2.cutId,
      localFrameIndex: 60,
      targetVersionId: cut2V1.versionId,
      locationPin: { x: 0.56, y: 0.38 },
      assignee: "作画監督・田中",
      instruction: "目尻の影を少し弱めて、前を見据える強い目線に整えてください。",
      status: "open",
    });
    expect(added).not.toBeNull();
    if (!added) return;

    // 確認状況を open -> in_progress へ更新
    storyboardActions.setReviewAnnotationStatus(added.annotationId, "in_progress");

    // 編集者が新規カット (C-004, 2.5秒) を先頭へ挿入し、さらに C-003 を 2 番目へ移動して並びを大きく変える
    const inserted = storyboardActions.addCut(
      {
        cutCode: "C-004",
        title: "冒頭タイトルロゴ追加",
        durationMs: 2_500,
        storyContext: null,
      },
      0,
    );
    expect(inserted.cutCode).toBe("C-004");

    // 現在順: [C-004 (2.5s), C-001 (4.0s), C-002 (5.0s), C-003 (3.0s)]
    // さらに C-003 (index 3) を index 1 へ移動 -> [C-004 (2.5s), C-003 (3.0s), C-001 (4.0s), C-002 (5.0s)]
    storyboardActions.reorderCut(3, 1);

    const afterReorder = storyboardActions.setActiveProject(projectId);
    expect(afterReorder.cuts.map((c) => c.cutCode)).toEqual(["C-004", "C-003", "C-001", "C-002"]);

    // C-002 の新しい開始時刻は 2500 + 3000 + 4000 = 9500ms、カット内 60f (30fps) = +2000ms -> 全体 11500ms
    const jumpTarget = storyboardActions.jumpToReviewAnnotation(added.annotationId, 30);
    expect(jumpTarget).not.toBeNull();
    expect(jumpTarget?.cutId).toBe(cut2.cutId);
    expect(jumpTarget?.cutCode).toBe("C-002");
    expect(jumpTarget?.screeningOrder).toBe(4);
    expect(jumpTarget?.localFrameIndex).toBe(60);
    expect(jumpTarget?.localTimeMs).toBe(2_000);
    expect(jumpTarget?.globalTimeMs).toBe(11_500);
    expect(jumpTarget?.targetVersionId).toBe(cut2V1.versionId);
    expect(jumpTarget?.visibility.state).toBe("visible");
    expect(jumpTarget?.visibility.targetVersionLabel).toBe("v1");

    // ストア側の選択カット・再生位置・指示メタ情報も一致していること
    const jumpedSession = storyboardActions.setActiveProject(projectId);
    expect(jumpedSession.selectedCutId).toBe(cut2.cutId);
    expect(jumpedSession.playheadMs).toBe(11_500);
    const storedAnn = jumpedSession.annotations.find((a) => a.annotationId === added.annotationId);
    expect(storedAnn?.assignee).toBe("作画監督・田中");
    expect(storedAnn?.status).toBe("in_progress");
    expect(storedAnn?.locationPin).toEqual({ x: 0.56, y: 0.38 });
    expect(storedAnn?.instruction).toContain("目尻の影");
  });

  it("シナリオ 2（クローズ条件2 & 4）: 修正前後の絵と設定・脚本の版を比較し、3カット中 C-002 だけを v1 へ差し戻しても当時の指定と絵だけが戻り、C-001/C-003 と共通最新版は一切変わらない", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const projectId = "proj_review_493_s2";
    const initial = storyboardActions.setActiveProject(projectId);
    const [cut1, cut2, cut3] = initial.cuts;

    // 3カットそれぞれの現在の採用状態を記録
    const cut1ActiveBefore = cut1.activeVersionId;
    const cut1ApprovedBefore = cut1.approvedVersionId;
    const cut1ContextBefore = structuredClone(cut1.storyContext);
    const cut3ActiveBefore = cut3.activeVersionId;
    const cut3ApprovedBefore = cut3.approvedVersionId;
    const cut3ContextBefore = structuredClone(cut3.storyContext);

    // 作品共通の最新設定・脚本マスターを v3 へ更新しておく
    storyboardActions.updateSharedReferenceMaster({
      latestSettingVersionLabel: "設定 v3.0（共通最新・コート追加）",
      latestScriptVersionLabel: "脚本 rev.3（共通最新）",
      latestSettingSummary: "共通最新: 夕方用コートを着用",
      latestScriptSummary: "共通最新: 決定稿 rev.3",
    });

    // C-002 に新版 v3（改訂版）を登録し、v1 と v3 の絵・設定・脚本版を比較する
    const v3Url = createRevisedBoardVariantDataUrl({
      cutCode: "C-002",
      versionLabel: "v3",
      subtitle: "表情・夕方コート修正版",
      motif: "closeup",
    });
    const addedV3 = storyboardActions.registerCutVersion(cut2.cutId, {
      versionLabel: "v3",
      title: "v3 表情・夕方コート修正版",
      mediaUrl: v3Url,
      mediaName: "C-002_v3_coat.svg",
      summary: "共通最新 v3 に合わせてコート描写と表情を更新",
      activate: true,
      markApproved: true,
      referenceSnapshot: {
        settingVersionLabel: "設定 v3.0（夕方コート）",
        scriptVersionLabel: "脚本 rev.3",
        storyContextSnapshot: {
          scriptSceneId: "S-02",
          scriptSceneLabel: "第2場 玄関前",
          scriptExcerpt: "コートを羽織り、迷いなく扉を押し開ける。",
          scriptRevisionNote: "脚本 rev.3（最終稿）",
          storyTimeLabel: "現在・Day1 朝 07:25",
          isFlashback: false,
          location: "アパート玄関前",
          characters: [
            {
              id: "char_aoi_door",
              name: "アオイ",
              costume: "ロングコート・ショルダーバッグ",
              stateNote: "力強い視線",
            },
          ],
        },
      },
    });
    expect(addedV3).not.toBeNull();

    const afterV3 = storyboardActions.setActiveProject(projectId);
    const cut2WithV3 = afterV3.cuts.find((c) => c.cutId === cut2.cutId);
    expect(cut2WithV3).toBeDefined();
    if (!cut2WithV3) return;
    const v1Take = cut2WithV3.versions[0];
    const v3Take = cut2WithV3.versions.find((v) => v.versionLabel === "v3");
    expect(v3Take).toBeDefined();
    if (!v3Take) return;

    // 修正前後 (v1 vs v3) で設定版・脚本版・人物衣装・脚本抜粋の差分を比較できること
    const diff = compareCutVersionReferences(v1Take, v3Take);
    expect(diff.hasAnyDiff).toBe(true);
    expect(diff.settingVersionChanged).toBe(true);
    expect(diff.scriptVersionChanged).toBe(true);
    expect(diff.charactersChanged).toBe(true);
    expect(diff.scriptExcerptChanged).toBe(true);
    expect(diff.changedFields).toEqual(
      expect.arrayContaining(["設定版", "脚本版", "脚本抜粋", "人物・衣装"]),
    );

    // 3カット中 C-002 だけを v1 へ差し戻す！
    storyboardActions.rollbackCutVersion(
      cut2.cutId,
      v1Take.versionId,
      "朝の空気感には初稿 v1 のカーディガン指定と表情が合うため差し戻し",
    );

    const afterRollback = storyboardActions.setActiveProject(projectId);
    const rolledC001 = afterRollback.cuts.find((c) => c.cutId === cut1.cutId);
    const rolledC002 = afterRollback.cuts.find((c) => c.cutId === cut2.cutId);
    const rolledC003 = afterRollback.cuts.find((c) => c.cutId === cut3.cutId);
    expect(rolledC001).toBeDefined();
    expect(rolledC002).toBeDefined();
    expect(rolledC003).toBeDefined();
    if (!rolledC001 || !rolledC002 || !rolledC003) return;

    // 1. C-002 は絵も当時の設定・脚本参照も v1 へ一緒に戻っていること
    expect(rolledC002.activeVersionId).toBe(v1Take.versionId);
    expect(rolledC002.approvedVersionId).toBe(v1Take.versionId);
    expect(resolveActiveCutVersion(rolledC002)?.mediaUrl).toBe(v1Take.mediaUrl);
    expect(rolledC002.versions.find((v) => v.versionId === v1Take.versionId)?.status).toBe(
      "approved",
    );
    expect(rolledC002.versions.find((v) => v.versionId === v3Take.versionId)?.status).toBe(
      "changes_requested",
    );
    expect(rolledC002.storyContext?.scriptExcerpt).toBe("鍵を手に取り、扉を開けて外を見る。");
    expect(rolledC002.storyContext?.characters[0]?.costume).toBe("白シャツ・紺カーディガン");

    // 2. 他の 2 カット (C-001, C-003) の採用版・承認状態・確認状況・設定参照は 1 ミリも変わらないこと
    expect(rolledC001.activeVersionId).toBe(cut1ActiveBefore);
    expect(rolledC001.approvedVersionId).toBe(cut1ApprovedBefore);
    expect(rolledC001.versions.map((v) => v.status)).toEqual(cut1.versions.map((v) => v.status));
    expect(rolledC001.storyContext).toEqual(cut1ContextBefore);

    expect(rolledC003.activeVersionId).toBe(cut3ActiveBefore);
    expect(rolledC003.approvedVersionId).toBe(cut3ApprovedBefore);
    expect(rolledC003.versions.map((v) => v.status)).toEqual(cut3.versions.map((v) => v.status));
    expect(rolledC003.storyContext).toEqual(cut3ContextBefore);

    // 3. 作品共通の最新設定・脚本マスターも一切変更されていないこと
    expect(afterRollback.sharedReferenceMaster.latestSettingVersionLabel).toBe(
      "設定 v3.0（共通最新・コート追加）",
    );
    expect(afterRollback.sharedReferenceMaster.latestScriptVersionLabel).toBe(
      "脚本 rev.3（共通最新）",
    );

    // 4. Undo / Redo でも個別差し戻しが安全に往復できること
    expect(storyboardActions.undo()).toBe(true);
    const afterUndo = storyboardActions.setActiveProject(projectId);
    expect(afterUndo.cuts.find((c) => c.cutId === cut2.cutId)?.activeVersionId).toBe(
      v3Take.versionId,
    );
    expect(
      afterUndo.cuts.find((c) => c.cutId === cut2.cutId)?.storyContext?.characters[0]?.costume,
    ).toBe("ロングコート・ショルダーバッグ");

    expect(storyboardActions.redo()).toBe(true);
    const afterRedo = storyboardActions.setActiveProject(projectId);
    expect(afterRedo.cuts.find((c) => c.cutId === cut2.cutId)?.activeVersionId).toBe(
      v1Take.versionId,
    );
  });

  it("シナリオ 3（クローズ条件3）: カット尺短縮で対象コマが外れた指示は別コマへ移らず要確認として検知され、再延長で復帰し、保存→再読込後に採用版へ戻して本編タイムライン同期・出力へ反映できる", async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "CutReview_Persistence_Sync_493",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);

    const session = storyboardActions.setActiveProject(project.id);
    const cut2 = session.cuts[1]; // C-002: 5.0秒 (150f @ 30fps)
    expect(getCutFrameCount(cut2.durationMs, 30)).toBe(150);

    // C-002 に本番パス付きの 2 つの版 (v3_takeA, v4_takeB) を登録
    const takeA = storyboardActions.registerCutVersion(cut2.cutId, {
      versionLabel: "v3",
      title: "v3 採用候補A（柔らかめ表情）",
      mediaUrl: "/media/cuts/C-002_v3_soft.mp4",
      mediaName: "C-002_v3_soft.mp4",
      sourcePath: "/media/cuts/C-002_v3_soft.mp4",
      isFinalMedia: true,
      activate: true,
      markApproved: true,
    });
    const takeB = storyboardActions.registerCutVersion(cut2.cutId, {
      versionLabel: "v4",
      title: "v4 修正版B（強め表情）",
      mediaUrl: "/media/cuts/C-002_v4_strong.mp4",
      mediaName: "C-002_v4_strong.mp4",
      sourcePath: "/media/cuts/C-002_v4_strong.mp4",
      isFinalMedia: true,
      activate: true,
    });
    expect(takeA).not.toBeNull();
    expect(takeB).not.toBeNull();
    if (!takeA || !takeB) return;

    // カット内後半 125f (4.17秒地点) へ修正指示を登録
    const tailAnn = storyboardActions.addReviewAnnotation({
      cutId: cut2.cutId,
      localFrameIndex: 125,
      targetVersionId: takeB.versionId,
      locationPin: { x: 0.62, y: 0.48 },
      assignee: "監督・堀川",
      instruction: "終盤 125f の瞬きタイミングを 2 コマ後ろへ遅らせる。",
      status: "open",
    });
    expect(tailAnn).not.toBeNull();
    if (!tailAnn) return;

    // 短縮前: visible
    const beforeShorten = storyboardActions.setActiveProject(project.id);
    const cut2Before = beforeShorten.cuts.find((c) => c.cutId === cut2.cutId);
    expect(cut2Before).toBeDefined();
    if (!cut2Before) return;
    const visBefore = resolveAnnotationVisibility(tailAnn, cut2Before, 30);
    expect(visBefore.state).toBe("visible");
    expect(countOutOfRangeAnnotations(beforeShorten.annotations, beforeShorten.cuts, 30)).toBe(0);

    // C-002 の尺を 5.0秒 (150f) -> 2.0秒 (60f) へ短縮！
    storyboardActions.setCutDuration(cut2.cutId, 2_000);

    const afterShorten = storyboardActions.setActiveProject(project.id);
    const cut2Shortened = afterShorten.cuts.find((c) => c.cutId === cut2.cutId);
    const storedTailAnn = afterShorten.annotations.find(
      (a) => a.annotationId === tailAnn.annotationId,
    );
    expect(cut2Shortened).toBeDefined();
    expect(storedTailAnn).toBeDefined();
    if (!cut2Shortened || !storedTailAnn) return;

    // 指示は別コマへ勝手に移動・削除されず localFrameIndex=125 のまま保持され、out_of_range として検知されること
    expect(storedTailAnn.localFrameIndex).toBe(125);
    expect(storedTailAnn.cutId).toBe(cut2.cutId);
    const layoutShort = computeStoryboardTimelineLayout(afterShorten.cuts);
    const shortEntry = layoutShort.entries.find((e) => e.cut.cutId === cut2.cutId);
    const visShort = resolveAnnotationVisibility(storedTailAnn, cut2Shortened, 30, shortEntry);
    expect(visShort.state).toBe("out_of_range");
    expect(visShort.cutFrameCount).toBe(60);
    expect(visShort.globalTimeMs).toBeNull();
    expect(visShort.reason).toContain("125f");
    expect(visShort.reason).toContain("範囲外");

    // 要確認件数とフィルタ一覧へ確実に現れること（既存の 90f 指示も含め 2 件が範囲外）
    expect(
      countOutOfRangeAnnotations(afterShorten.annotations, afterShorten.cuts, 30),
    ).toBeGreaterThanOrEqual(1);
    const outList = filterReviewAnnotations(afterShorten.annotations, afterShorten.cuts, 30, {
      filter: "out_of_range",
    });
    expect(outList.some((a) => a.annotationId === tailAnn.annotationId)).toBe(true);

    // 尺を再延長 (5.0秒 = 150f) すれば自動で visible に復帰すること
    storyboardActions.setCutDuration(cut2.cutId, 5_000);
    const afterRestoreLen = storyboardActions.setActiveProject(project.id);
    const recoveredAnn = afterRestoreLen.annotations.find(
      (a) => a.annotationId === tailAnn.annotationId,
    );
    const recoveredCut2 = afterRestoreLen.cuts.find((c) => c.cutId === cut2.cutId);
    expect(recoveredAnn).toBeDefined();
    expect(recoveredCut2).toBeDefined();
    if (!recoveredAnn || !recoveredCut2) return;
    const visRecovered = resolveAnnotationVisibility(recoveredAnn, recoveredCut2, 30);
    expect(visRecovered.state).toBe("visible");

    // 保存 → 再読込 (メモリ破棄して localStorage から復元)
    const reloaded = storyboardActions.reloadFromStorage(project.id);
    const reloadedCut2 = reloaded.cuts.find((c) => c.cutId === cut2.cutId);
    expect(reloadedCut2).toBeDefined();
    if (!reloadedCut2) return;
    expect(reloadedCut2.versions.some((v) => v.versionId === takeA.versionId)).toBe(true);
    expect(reloadedCut2.versions.some((v) => v.versionId === takeB.versionId)).toBe(true);
    expect(reloaded.annotations.some((a) => a.annotationId === tailAnn.annotationId)).toBe(true);

    // 再開後に採用版 v3 (takeA) へ戻し、本編タイムラインへ反映 -> 出力対象クリップが v3 素材と一致すること
    storyboardActions.rollbackCutVersion(cut2.cutId, takeA.versionId);
    const afterReopenRollback = storyboardActions.setActiveProject(project.id);
    const syncV3 = await executeStoryboardTimelineSync({
      client,
      project,
      timeline,
      cuts: afterReopenRollback.cuts,
    });
    const v1ClipsAfterV3 = syncV3.timeline.tracks
      .filter((t) => t.kind === "video")
      .flatMap((t) => t.clips);
    expect(v1ClipsAfterV3).toHaveLength(3);
    const syncedCut2V3 = v1ClipsAfterV3.find((c) => c.id.includes(cut2.cutId));
    expect(syncedCut2V3?.sourcePath).toBe("/media/cuts/C-002_v3_soft.mp4");
    expect(syncedCut2V3?.name).toContain("v3");

    // 続けて v4 (takeB) を採用し直して再同期 -> 重複せず v4 素材へ切り替わること
    storyboardActions.adoptCutVersion(cut2.cutId, takeB.versionId, { markApproved: true });
    const syncV4 = await executeStoryboardTimelineSync({
      client,
      project: syncV3.project,
      timeline: syncV3.timeline,
      cuts: storyboardActions.setActiveProject(project.id).cuts,
    });
    const v1ClipsAfterV4 = syncV4.timeline.tracks
      .filter((t) => t.kind === "video")
      .flatMap((t) => t.clips);
    expect(v1ClipsAfterV4).toHaveLength(3);
    const syncedCut2V4 = v1ClipsAfterV4.find((c) => c.id.includes(cut2.cutId));
    expect(syncedCut2V4?.sourcePath).toBe("/media/cuts/C-002_v4_strong.mp4");
    expect(syncedCut2V4?.name).toContain("v4");
  });

  it("シナリオ 4: 絵コンテワークスペースの「版比較・修正指示」ビューに並べて比較・ピン・設定脚本比較・短縮範囲外アラートが描画される", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const projectId = "proj_review_493_ui";
    const session = storyboardActions.setActiveProject(projectId);
    const cut2 = session.cuts[1];
    storyboardActions.selectCut(cut2.cutId);
    // 短縮してデフォルトの 90f 指示を範囲外にし、要確認アラート帯が出る状態を作る
    storyboardActions.setCutDuration(cut2.cutId, 2_000);

    const html = renderToStaticMarkup(
      createElement(StoryboardWorkspace, {
        projectId,
        fps: 30,
        initialViewMode: "review",
        mediaPool: [],
        mediaThumbUrls: new Map<string, string>(),
        onSyncToTimeline: vi.fn().mockResolvedValue(null),
      }),
    );

    expect(html).toContain('data-testid="storyboard-mode-review-btn"');
    expect(html).toContain('data-testid="cut-review-compare-panel"');
    expect(html).toContain('data-testid="cut-review-compare-left"');
    expect(html).toContain('data-testid="cut-review-compare-right"');
    expect(html).toContain('data-testid="cut-review-reference-diff"');
    expect(html).toContain('data-testid="cut-review-out-of-range-banner"');
    expect(html).toContain('data-testid="storyboard-review-out-of-range-pill"');
    expect(html).toContain('data-testid="cut-review-sidebar"');
    expect(html).toContain('data-testid="cut-review-new-annotation-form"');
    expect(html).toContain("短縮により対象コマが範囲外");
    expect(html).toContain("採用した設定・脚本の版比較");
    expect(html).toContain("この場面・コマへ戻る");
  });
});
