import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  clearFieldOverride,
  excludeField,
  extractTimelineCuts,
  getShotCastingState,
  inheritField,
  overrideField,
  resolveShotCastingContext,
  shotCastingActions,
  type WorldBibleContext,
  WorldBibleWorkspace,
  worldBibleActions,
} from "../features/bible";
import type { TimelineSnapshotDto_Serialize } from "../generated/bindings";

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

async function createTimelineWithClips(clipSpecs: readonly { name: string; durationMs: number }[]) {
  const client = createBrowserStudioClient();
  const project = await client.createProject({
    name: "短編アニメ 第1話 粗編集",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });
  const initialTimeline: TimelineSnapshotDto_Serialize = await client.getTimeline(project.id);
  const videoTrack = requireValue(
    initialTimeline.tracks.find((t) => t.kind === "video"),
    "videoTrack",
  );

  const timeline: TimelineSnapshotDto_Serialize = await client.appendMediaClips({
    projectId: project.id,
    trackId: videoTrack.id,
    items: clipSpecs.map((spec) => ({
      name: spec.name,
      sourcePath: `/media/${spec.name}.mp4`,
      durationMs: spec.durationMs,
    })),
  });
  const updatedTrack = requireValue(
    timeline.tracks.find((t) => t.id === videoTrack.id),
    "updatedTrack",
  );
  const clipIds = updatedTrack.clips.map((c) => c.id);

  return { client, project, timeline, videoTrackId: videoTrack.id, clipIds };
}

afterEach(() => {
  shotCastingActions.resetAllForTests();
  worldBibleActions.resetAllForTests();
  vi.restoreAllMocks();
});

describe("場面・カット割り当てと5階層例外管理 利用者シナリオ (Issue #508)", () => {
  it("シナリオ 1 (クローズ条件 1): 絵コンテ未作成でもタイムライン既存クリップから人物・年齢・衣装・場所・時間帯・天候を必要な分だけ登録・解決・確認できる", async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    // 絵コンテを一切作成していない状態で、タイムライン上に 2 つの実クリップを配置
    const { project, timeline, clipIds } = await createTimelineWithClips([
      { name: "C01_現代・駅前", durationMs: 4000 },
      { name: "C02_回想・通学路", durationMs: 3500 },
    ]);
    const [cut1Id, cut2Id] = clipIds;

    const context: WorldBibleContext = {
      projectId: project.id,
      projectTitle: project.name,
      seriesId: "series_aoi_story",
      seriesTitle: "蒼の記憶シリーズ",
      sharedScopeId: "scope_series_aoi",
      episodeId: "ep_01",
      episodeTitle: "第1話 雨の記憶",
      episodeNumber: 1,
    };

    worldBibleActions.syncContext(context, { seedIfEmpty: false });
    shotCastingActions.syncContext(context);

    // 設定資料に人物だけ登録（必須カテゴリ強制なし）
    const aoiEntry = worldBibleActions.addEntry({
      kind: "character",
      title: "主人公 アオイ",
      scope: "series",
      summary: "現代22歳／回想9歳。",
    });

    // 既存タイムラインから絵コンテなしでカット一覧を抽出できる
    const extractedCuts = extractTimelineCuts(timeline, [], project.id);
    expect(extractedCuts.map((c) => c.clipId)).toEqual([cut1Id, cut2Id]);
    expect(extractedCuts.every((c) => !c.isManualPreStoryboard)).toBe(true);

    // 必要な分だけ（人物・年齢・衣装・場所・時間帯・天候）を直接カットへ指定（ブランド特記や小物は未指定のまま）
    const aoiSubject = {
      entryId: aoiEntry.entryId,
      subjectKind: "character" as const,
      fallbackTitle: aoiEntry.title,
    };
    shotCastingActions.addCastSubject("cut", cut1Id, {
      ...aoiSubject,
      initialAgeOrVariant: "22歳",
      initialCostumeOrColor: "紺色トレンチコート",
      reason: "現代パート初出カット",
    });
    shotCastingActions.setConditionField(
      "cut",
      cut1Id,
      "locationEntryId",
      overrideField("駅前ロータリー", "導入カットの舞台"),
    );
    shotCastingActions.setConditionField(
      "cut",
      cut1Id,
      "timeOfDay",
      overrideField("夕方", "帰宅ラッシュの逆光"),
    );
    shotCastingActions.setConditionField(
      "cut",
      cut1Id,
      "weather",
      overrideField("曇り", "雨の予兆"),
    );

    const resolvedCut1 = resolveShotCastingContext(
      getShotCastingState().document,
      {
        targetLevel: "cut",
        seriesId: context.seriesId,
        projectId: context.projectId,
        episodeId: context.episodeId,
        clipId: cut1Id,
      },
      worldBibleActions.syncContext(context, { seedIfEmpty: false }).entries,
    );

    expect(resolvedCut1.castMembers).toHaveLength(1);
    expect(resolvedCut1.castMembers[0].displayTitle).toBe("主人公 アオイ");
    expect(resolvedCut1.castMembers[0].ageOrVariant.effectiveValue).toBe("22歳");
    expect(resolvedCut1.castMembers[0].costumeOrColor.effectiveValue).toBe("紺色トレンチコート");
    expect(resolvedCut1.castMembers[0].props.status).toBe("unset"); // 未入力項目は未指定のまま成立
    expect(resolvedCut1.conditions.locationDisplayLabel).toBe("駅前ロータリー");
    expect(resolvedCut1.conditions.timeOfDay.effectiveValue).toBe("夕方");
    expect(resolvedCut1.conditions.weather.effectiveValue).toBe("曇り");
    expect(resolvedCut1.conditions.brandNote.status).toBe("unset");

    // 「設定資料 → 場面・カット割り当て」タブ UI にタイムラインの既存クリップと採用内容が表示される
    shotCastingActions.setActiveTab("casting");
    shotCastingActions.selectScope("cut", { clipId: cut1Id });
    const html = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context,
        timeline,
      }),
    );
    expect(html).toContain('data-testid="world-bible-tab-casting"');
    expect(html).toContain('data-testid="shot-casting-board"');
    expect(html).toContain(`data-testid="casting-cut-${cut1Id}"`);
    expect(html).toContain(`data-testid="casting-cut-${cut2Id}"`);
    expect(html).toContain("主人公 アオイ");
    expect(html).toContain("紺色トレンチコート");
    expect(html).toContain("駅前ロータリー");
    expect(html).toContain("夕方");
    expect(html).toContain("曇り");
  });

  it("シナリオ 2 (クローズ条件 2): 5階層優先順位(cut > scene > episode > project > series)で採用値と出典が分かり、回想上着例外の解除復帰・未指定(継承)と意図的除外の明確区別・Undo/Redoが機能する", async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const { project, clipIds } = await createTimelineWithClips([
      { name: "C01_現代パート", durationMs: 4000 },
      { name: "C02_回想カット_雨の通学路", durationMs: 3000 },
    ]);
    const [presentCutId, flashbackCutId] = clipIds;

    const context: WorldBibleContext = {
      projectId: project.id,
      projectTitle: "蒼の記憶 第1話",
      seriesId: "series_aoi",
      seriesTitle: "蒼の記憶シリーズ",
      sharedScopeId: "scope_aoi",
      episodeId: "ep_01",
      episodeTitle: "第1話",
      episodeNumber: 1,
    };

    worldBibleActions.syncContext(context, { seedIfEmpty: false });
    shotCastingActions.syncContext(context);

    const aoiSubject = {
      entryId: "wb_char_aoi",
      subjectKind: "character" as const,
      fallbackTitle: "アオイ",
    };

    // 1. シリーズ共通（第1層）: 基本の年齢・衣装・小物・場所・時間帯・天候
    shotCastingActions.addCastSubject("series", "series_aoi", {
      ...aoiSubject,
      initialAgeOrVariant: "22歳",
      initialCostumeOrColor: "紺色トレンチコート",
      initialProps: "左耳の銀イヤリング",
      reason: "シリーズ基本設定",
    });
    shotCastingActions.setConditionField(
      "series",
      "series_aoi",
      "locationEntryId",
      overrideField("駅前ロータリー", "シリーズ基準舞台"),
    );
    shotCastingActions.setConditionField(
      "series",
      "series_aoi",
      "timeOfDay",
      overrideField("昼", "シリーズ基準時間帯"),
    );
    shotCastingActions.setConditionField(
      "series",
      "series_aoi",
      "weather",
      overrideField("晴れ", "シリーズ基準天候"),
    );

    // 2. 作品共通（第2層）: 天候を上書き
    shotCastingActions.setConditionField(
      "project",
      project.id,
      "weather",
      overrideField("曇り", "この作品全体の基調天候"),
    );

    // 3. 各話指定（第3層）: 時間帯を上書き
    shotCastingActions.setConditionField(
      "episode",
      "ep_01",
      "timeOfDay",
      overrideField("夕方", "第1話は夕方ベース"),
    );

    // 4. 場面指定（第4層）: 回想場面を作成し、年齢・場所・天候を上書き、小物を「意図的に除外」
    const flashbackScene = shotCastingActions.createScene({
      title: "回想パート（子供時代）",
      kindTag: "回想",
    });
    shotCastingActions.assignCutToScene(flashbackCutId, flashbackScene.sceneId);

    shotCastingActions.setCastMemberField(
      "scene",
      flashbackScene.sceneId,
      aoiSubject,
      "ageOrVariant",
      overrideField("9歳（子供時代）", "小学3年生の回想"),
    );
    shotCastingActions.setCastMemberField(
      "scene",
      flashbackScene.sceneId,
      aoiSubject,
      "costumeOrColor",
      overrideField("赤いカーディガン", "回想場面の標準服装"),
    );
    shotCastingActions.setCastMemberField(
      "scene",
      flashbackScene.sceneId,
      aoiSubject,
      "props",
      excludeField("子供時代はまだ銀イヤリングを持っていない"),
    );
    shotCastingActions.setConditionField(
      "scene",
      flashbackScene.sceneId,
      "locationEntryId",
      overrideField("雨上がりの通学路", "回想の舞台"),
    );

    // 5. カット例外（第5層）: 回想カットだけ上着（衣装）を「黄色いレインコート」へ例外変更！
    shotCastingActions.setCastMemberField(
      "cut",
      flashbackCutId,
      aoiSubject,
      "costumeOrColor",
      overrideField("黄色いレインコート", "この回想カットだけ雨用の上着へ差し替え"),
    );

    // --- 解決検証: 5 階層すべての出典が正確に区別されること ---
    const resolveFlashback = () =>
      resolveShotCastingContext(getShotCastingState().document, {
        targetLevel: "cut",
        seriesId: context.seriesId,
        projectId: context.projectId,
        episodeId: context.episodeId,
        sceneId: flashbackScene.sceneId,
        clipId: flashbackCutId,
      });

    const beforeClear = resolveFlashback();
    const aoiBefore = requireValue(beforeClear.castMembers[0], "aoiBefore");

    // 5階層それぞれが異なる層から解決されることを厳密確認
    expect(aoiBefore.presence.effectiveValue).toBe(true);
    expect(aoiBefore.presence.sourceLevel).toBe("series"); // シリーズ共通から継承
    expect(beforeClear.conditions.weather.effectiveValue).toBe("曇り");
    expect(beforeClear.conditions.weather.sourceLevel).toBe("project"); // 作品共通から継承
    expect(beforeClear.conditions.timeOfDay.effectiveValue).toBe("夕方");
    expect(beforeClear.conditions.timeOfDay.sourceLevel).toBe("episode"); // 各話指定から継承
    expect(aoiBefore.ageOrVariant.effectiveValue).toBe("9歳（子供時代）");
    expect(aoiBefore.ageOrVariant.sourceLevel).toBe("scene"); // 場面指定から継承
    expect(aoiBefore.costumeOrColor.effectiveValue).toBe("黄色いレインコート");
    expect(aoiBefore.costumeOrColor.sourceLevel).toBe("cut"); // カット例外！
    expect(aoiBefore.costumeOrColor.isOverridden).toBe(true);
    expect(aoiBefore.costumeOrColor.reason).toBe("この回想カットだけ雨用の上着へ差し替え");
    // 解除したら直近の上位（場面: 赤いカーディガン）へ戻ることも予告されている
    expect(aoiBefore.costumeOrColor.inheritedFallbackValue).toBe("赤いカーディガン");
    expect(aoiBefore.costumeOrColor.inheritedFallbackLevel).toBe("scene");

    // 未指定（brandNote は inherit のまま）と、意図的除外（props は scene で exclude）の明確区別
    expect(beforeClear.conditions.brandNote.status).toBe("unset");
    expect(beforeClear.conditions.brandNote.isExcluded).toBe(false);
    expect(aoiBefore.props.status).toBe("excluded");
    expect(aoiBefore.props.isExcluded).toBe(true);
    expect(aoiBefore.props.effectiveValue).toBeNull();
    expect(aoiBefore.props.sourceLevel).toBe("scene");
    expect(aoiBefore.props.reason).toBe("子供時代はまだ銀イヤリングを持っていない");

    // 一方で現代カット（場面未割当・例外なし）はシリーズ・作品・各話の指定をそのまま継承
    const presentResolved = resolveShotCastingContext(getShotCastingState().document, {
      targetLevel: "cut",
      seriesId: context.seriesId,
      projectId: context.projectId,
      episodeId: context.episodeId,
      clipId: presentCutId,
    });
    expect(presentResolved.castMembers[0].ageOrVariant.effectiveValue).toBe("22歳");
    expect(presentResolved.castMembers[0].costumeOrColor.effectiveValue).toBe("紺色トレンチコート");
    expect(presentResolved.castMembers[0].costumeOrColor.sourceLevel).toBe("series");
    expect(presentResolved.castMembers[0].props.status).toBe("value");
    expect(presentResolved.castMembers[0].props.effectiveValue).toBe("左耳の銀イヤリング");

    // --- 回想カットの上着例外を外すと直ちに上位（場面 → さらに場面も外せばシリーズ共通）へ戻る ---
    shotCastingActions.clearCastMemberField("cut", flashbackCutId, "wb_char_aoi", "costumeOrColor");
    const afterCutClear = resolveFlashback();
    expect(afterCutClear.castMembers[0].costumeOrColor.effectiveValue).toBe("赤いカーディガン");
    expect(afterCutClear.castMembers[0].costumeOrColor.sourceLevel).toBe("scene");
    expect(afterCutClear.castMembers[0].costumeOrColor.isOverridden).toBe(false);

    // 純粋エンジン clearFieldOverride でも場面の衣装例外を外すとシリーズ共通「紺色トレンチコート」へ復帰
    const docAfterSceneClear = clearFieldOverride(getShotCastingState().document, {
      target: "cast",
      level: "scene",
      targetId: flashbackScene.sceneId,
      entryId: "wb_char_aoi",
      fieldKey: "costumeOrColor",
    });
    const afterSceneClear = resolveShotCastingContext(docAfterSceneClear, {
      targetLevel: "cut",
      seriesId: context.seriesId,
      projectId: context.projectId,
      episodeId: context.episodeId,
      sceneId: flashbackScene.sceneId,
      clipId: flashbackCutId,
    });
    expect(afterSceneClear.castMembers[0].costumeOrColor.effectiveValue).toBe("紺色トレンチコート");
    expect(afterSceneClear.castMembers[0].costumeOrColor.sourceLevel).toBe("series");

    // Undo / Redo でカット上着例外の解除を取り消し・再適用できる
    expect(shotCastingActions.undo()).toBe(true);
    expect(resolveFlashback().castMembers[0].costumeOrColor.effectiveValue).toBe(
      "黄色いレインコート",
    );
    expect(shotCastingActions.redo()).toBe(true);
    expect(resolveFlashback().castMembers[0].costumeOrColor.effectiveValue).toBe(
      "赤いカーディガン",
    );

    // シリーズ共有が明示的にオフのコンテキストではシリーズ層が混入しない
    const sharingOffResolved = resolveShotCastingContext(getShotCastingState().document, {
      targetLevel: "cut",
      seriesId: context.seriesId,
      projectId: context.projectId,
      episodeId: context.episodeId,
      clipId: presentCutId,
      seriesSharingDisabled: true,
    });
    expect(sharingOffResolved.castMembers).toHaveLength(0);
    expect(sharingOffResolved.conditions.weather.effectiveValue).toBe("曇り");
    expect(sharingOffResolved.conditions.weather.sourceLevel).toBe("project");

    // inheritField の明示チェック（未指定と除外の型・挙動の違い）
    shotCastingActions.setCastMemberField(
      "scene",
      flashbackScene.sceneId,
      aoiSubject,
      "props",
      inheritField(),
    );
    const afterPropsUnexclude = resolveFlashback();
    expect(afterPropsUnexclude.castMembers[0].props.status).toBe("value");
    expect(afterPropsUnexclude.castMembers[0].props.effectiveValue).toBe("左耳の銀イヤリング");
    expect(afterPropsUnexclude.castMembers[0].props.sourceLevel).toBe("series");
  });

  it("シナリオ 3 (クローズ条件 3): タイムライン上でクリップ順序を並べ替え・尺変更し保存→再読込しても例外は不変カットIDに残り、広告では特定場面だけ商品・カラーを例外変更でき他場面へ影響しない", async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const { client, project, videoTrackId, clipIds } = await createTimelineWithClips([
      { name: "C01_オープニング通常色", durationMs: 3000 },
      { name: "C02_春限定カラー訴求カット", durationMs: 2500 },
      { name: "C03_エンディング通常色", durationMs: 3000 },
    ]);
    const [clipAId, clipBId, clipCId] = clipIds;

    const context: WorldBibleContext = {
      projectId: project.id,
      projectTitle: "2026春 CM本編",
      seriesId: "series_speaker_cm",
      seriesTitle: "スマートスピーカー S1 キャンペーン",
      sharedScopeId: "scope_speaker_cm",
      episodeId: "ep_cm_30s",
      episodeTitle: "30秒版",
    };

    worldBibleActions.syncContext(context, { seedIfEmpty: false });
    shotCastingActions.syncContext(context);

    const speakerSubject = {
      entryId: "wb_prod_speaker_s1",
      subjectKind: "product" as const,
      fallbackTitle: "スマートスピーカー S1",
    };
    const modelSubject = {
      entryId: "wb_char_model",
      subjectKind: "character" as const,
      fallbackTitle: "出演モデル ミナ",
    };

    // シリーズ共通: 標準モデル・マットブラック + 出演モデル
    shotCastingActions.addCastSubject("series", "series_speaker_cm", {
      ...speakerSubject,
      initialAgeOrVariant: "S1 標準エディション",
      initialCostumeOrColor: "マットブラック",
      initialProps: "充電ドック付属",
      reason: "ブランド基本商品仕様",
    });
    shotCastingActions.addCastSubject("series", "series_speaker_cm", {
      ...modelSubject,
      initialCostumeOrColor: "白ジャケット",
      reason: "基本出演者",
    });
    shotCastingActions.setConditionField(
      "series",
      "series_speaker_cm",
      "brandNote",
      overrideField("標準マットブラック基準・ロゴ余白0.5倍以上", "ブランド基本規定"),
    );

    // 広告の特定場面・カット（clipBId）だけ限定カラーへ例外切替し、人物は意図的に除外（商品単体カット）
    const limitedScene = shotCastingActions.createScene({
      title: "限定カラー訴求場面",
      kindTag: "広告カラー例外",
    });
    shotCastingActions.assignCutToScene(clipBId, limitedScene.sceneId);
    shotCastingActions.setCastMemberField(
      "scene",
      limitedScene.sceneId,
      speakerSubject,
      "costumeOrColor",
      overrideField("限定サクラピンク", "春限定カラー訴求パート"),
    );
    shotCastingActions.setCastMemberField(
      "cut",
      clipBId,
      speakerSubject,
      "ageOrVariant",
      overrideField("S1 2026春リミテッド", "特定カットだけ限定モデル表記"),
    );
    shotCastingActions.setCastMemberField(
      "cut",
      clipBId,
      modelSubject,
      "presence",
      excludeField("商品クローズアップ単体カットのため人物を意図的に除外"),
    );
    shotCastingActions.setConditionField(
      "scene",
      limitedScene.sceneId,
      "brandNote",
      overrideField("『数量限定カラー』注釈を右下へ併記", "限定色専用表記ルール"),
    );

    // --- タイムライン上でクリップ順序を大胆に並べ替え（C02 を先頭 0ms へ、C01 を末尾 8000ms へ）＋尺を変更 ---
    await client.moveTimelineClip({
      projectId: project.id,
      clipId: clipAId,
      fromTrackId: videoTrackId,
      toTrackId: videoTrackId,
      targetStartMs: 8000,
    });
    await client.moveTimelineClip({
      projectId: project.id,
      clipId: clipBId,
      fromTrackId: videoTrackId,
      toTrackId: videoTrackId,
      targetStartMs: 0,
    });
    const reorderedAndTrimmedTimeline = await client.trimTimelineClip({
      projectId: project.id,
      trackId: videoTrackId,
      clipId: clipBId,
      startMs: 0,
      durationMs: 5200, // 2500ms -> 5200ms に大幅変更
      sourceInMs: 0,
    });

    // タイムライン上の並び順が変わったこと（clipBId が先頭・尺 5200ms）を確認
    const reorderedCuts = extractTimelineCuts(reorderedAndTrimmedTimeline, [], project.id);
    expect(reorderedCuts[0].clipId).toBe(clipBId);
    expect(reorderedCuts[0].startMs).toBe(0);
    expect(reorderedCuts[0].durationMs).toBe(5200);
    expect(reorderedCuts[reorderedCuts.length - 1].clipId).toBe(clipAId);
    expect(reorderedCuts[reorderedCuts.length - 1].startMs).toBeGreaterThanOrEqual(8000);

    // --- 保存済みストレージから完全再読込（ブラウザリロード相当） ---
    shotCastingActions.reloadFromStorage();

    // 1. 並べ替え・尺変更・再読込後も、例外は 100% 元の clipBId に残っている
    const resolvedB = resolveShotCastingContext(getShotCastingState().document, {
      targetLevel: "cut",
      seriesId: context.seriesId,
      projectId: context.projectId,
      episodeId: context.episodeId,
      clipId: clipBId,
    });
    const speakerB = requireValue(
      resolvedB.castMembers.find((m) => m.entryId === "wb_prod_speaker_s1"),
      "speakerB",
    );
    const modelB = requireValue(
      resolvedB.castMembers.find((m) => m.entryId === "wb_char_model"),
      "modelB",
    );
    expect(speakerB.costumeOrColor.effectiveValue).toBe("限定サクラピンク");
    expect(speakerB.costumeOrColor.sourceLevel).toBe("scene");
    expect(speakerB.ageOrVariant.effectiveValue).toBe("S1 2026春リミテッド");
    expect(speakerB.ageOrVariant.sourceLevel).toBe("cut");
    expect(modelB.presence.status).toBe("excluded");
    expect(modelB.presence.sourceLevel).toBe("cut");
    expect(resolvedB.conditions.brandNote.effectiveValue).toBe(
      "『数量限定カラー』注釈を右下へ併記",
    );

    // 2. 他の場面・カット（clipAId / clipCId）には一切影響していない（標準マットブラック＆モデル登場のまま）
    for (const otherClipId of [clipAId, clipCId]) {
      const resolvedOther = resolveShotCastingContext(getShotCastingState().document, {
        targetLevel: "cut",
        seriesId: context.seriesId,
        projectId: context.projectId,
        episodeId: context.episodeId,
        clipId: otherClipId,
      });
      const speakerOther = requireValue(
        resolvedOther.castMembers.find((m) => m.entryId === "wb_prod_speaker_s1"),
        "speakerOther",
      );
      const modelOther = requireValue(
        resolvedOther.castMembers.find((m) => m.entryId === "wb_char_model"),
        "modelOther",
      );
      expect(speakerOther.costumeOrColor.effectiveValue).toBe("マットブラック");
      expect(speakerOther.costumeOrColor.sourceLevel).toBe("series");
      expect(speakerOther.ageOrVariant.effectiveValue).toBe("S1 標準エディション");
      expect(modelOther.presence.status).toBe("value");
      expect(modelOther.presence.effectiveValue).toBe(true);
      expect(resolvedOther.conditions.brandNote.effectiveValue).toBe(
        "標準マットブラック基準・ロゴ余白0.5倍以上",
      );
    }
  });
});
