import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  handleStudioShortcutKeyDown,
  type ShortcutKeyboardEventLike,
} from "../app/useStudioShortcuts";
import type { StudioStateController, StudioWorkspaceMode } from "../app/useStudioState";
import {
  computeStoryboardTimelineLayout,
  createRoughBoardPlaceholderDataUrl,
  evaluateAnimaticAtTime,
  executeStoryboardTimelineSync,
  formatDurationSecondsAndFrames,
  StoryboardWorkspace,
  storyboardActions,
} from "../features/storyboard";
import { TopBar } from "../features/topbar/TopBar";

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

function createKeyEvent(overrides: Partial<ShortcutKeyboardEventLike>): ShortcutKeyboardEventLike {
  return {
    key: "",
    code: "",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target: null,
    preventDefault: vi.fn(),
    stopImmediatePropagation: vi.fn(),
    ...overrides,
  };
}

afterEach(() => {
  storyboardActions.resetAllForTests();
  vi.restoreAllMocks();
});

describe("絵コンテ尺調整・アニマティック仮再生・完成素材差し替え・本編同期 利用者シナリオ (Issue #492)", () => {
  it("シナリオ 1: 3カット (C-001/C-002/C-003) の絵・識別番号・秒数・セリフ・演出指示・音声をまとめて確認し、仮再生モニターで時刻ごとの場面と合計尺を確かめられる", async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const projectId = "proj_storyboard_s1";
    const session = storyboardActions.setActiveProject(projectId);
    expect(session.cuts).toHaveLength(3);

    const [cut1, cut2, cut3] = session.cuts;
    expect(cut1.cutCode).toBe("C-001");
    expect(cut2.cutCode).toBe("C-002");
    expect(cut3.cutCode).toBe("C-003");
    expect(cut1.roughBoardUrl.startsWith("data:image/svg+xml")).toBe(true);
    expect(cut1.dialogue).toContain("新しい朝");
    expect(cut1.directionNotes).toContain("ズームイン");
    expect(cut1.audioAttachment?.label).toContain("環境音");

    const layout = computeStoryboardTimelineLayout(session.cuts);
    expect(layout.totalDurationMs).toBe(12_000);
    expect(formatDurationSecondsAndFrames(layout.totalDurationMs, 30)).toBe("12.0秒 (360f)");
    expect(layout.entries.map((e) => [e.cut.cutCode, e.startMs, e.endMs])).toEqual([
      ["C-001", 0, 4_000],
      ["C-002", 4_000, 9_000],
      ["C-003", 9_000, 12_000],
    ]);

    // 仮再生 (アニマティック) の時刻評価: 1.5s -> C-001 / 6.0s -> C-002 / 10.5s -> C-003
    const frameAt1500 = evaluateAnimaticAtTime(session.cuts, 1_500);
    expect(frameAt1500.activeEntry?.cut.cutCode).toBe("C-001");
    expect(frameAt1500.activeEntry?.cut.dialogue).toBe(cut1.dialogue);
    expect(frameAt1500.isFinalMedia).toBe(false);

    const frameAt6000 = evaluateAnimaticAtTime(session.cuts, 6_000);
    expect(frameAt6000.activeEntry?.cut.cutCode).toBe("C-002");
    expect(frameAt6000.activeEntry?.cut.dialogue).toBe(cut2.dialogue);

    const frameAt10500 = evaluateAnimaticAtTime(session.cuts, 10_500);
    expect(frameAt10500.activeEntry?.cut.cutCode).toBe("C-003");
    expect(frameAt10500.activeEntry?.cut.dialogue).toBe(cut3.dialogue);

    // 専用「絵コンテ」ワークスペースおよびトップバー「絵コンテ」タブの SSR 描画確認
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "CM_Storyboard_30s",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const appHtml = renderToStaticMarkup(
      createElement(App, {
        client,
        initialStudioMode: "storyboard",
      }),
    );
    expect(appHtml).toContain('data-testid="workspace-tab-storyboard"');
    expect(appHtml).toContain('data-testid="storyboard-studio-workspace"');
    expect(appHtml).toContain('data-testid="storyboard-animatic-monitor"');
    expect(appHtml).toContain('data-testid="storyboard-cut-editor"');
    expect(appHtml).toContain('data-testid="storyboard-cut-strip"');
    expect(appHtml).toContain('data-testid="storyboard-cut-card-C-001"');
    expect(appHtml).toContain('data-testid="storyboard-cut-card-C-002"');
    expect(appHtml).toContain('data-testid="storyboard-cut-card-C-003"');
    expect(appHtml).toContain("本編タイムラインへ反映");

    // TopBar 単体でも絵コンテタブが描画される
    const topBarHtml = renderToStaticMarkup(
      createElement(TopBar, {
        studio: {
          project,
          timeline: await client.getTimeline(project.id),
          workspace: "photo",
          density: "desktop",
          syncStatus: {
            mcpReady: true,
            cliReady: true,
            liveSyncEnabled: true,
            connectedProjectId: project.id,
            lastRevision: 0,
            recentEventCount: 0,
          },
          syncEvents: [],
        } as unknown as StudioStateController,
        activeStudioMode: "storyboard",
      }),
    );
    expect(topBarHtml).toContain('data-testid="workspace-tab-storyboard"');
    expect(topBarHtml).toContain("絵コンテ");
  });

  it("シナリオ 2: 回想カット C-003 を冒頭へ並べ替え・尺を変更してもセリフ/演出指示/音声/物語上の時点と例外が元カットへ追従し、脚本なしでも絵から新規カットを追加できる", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    storyboardActions.setActiveProject("proj_storyboard_s2");
    const initial = storyboardActions.setActiveProject("proj_storyboard_s2");
    const originalC001 = initial.cuts[0];
    const originalC002 = initial.cuts[1];
    const originalC003 = initial.cuts[2];

    // 1. 回想カット C-003 (index 2) を冒頭 (index 0) へ移動
    storyboardActions.reorderCut(2, 0);
    // 2. C-001 の尺を 4.0秒 -> 6.5秒 へ延長
    storyboardActions.setCutDuration(originalC001.cutId, 6_500);

    const afterEdit = storyboardActions.setActiveProject("proj_storyboard_s2");
    expect(afterEdit.cuts.map((c) => c.cutCode)).toEqual(["C-003", "C-001", "C-002"]);

    // 不変 cutId ごとにセリフ・演出指示・仮音声・物語上の時点と例外が一切取り残されず追従していること
    const movedC003 = afterEdit.cuts[0];
    expect(movedC003.cutId).toBe(originalC003.cutId);
    expect(movedC003.dialogue).toBe(originalC003.dialogue);
    expect(movedC003.directionNotes).toBe(originalC003.directionNotes);
    expect(movedC003.audioAttachment).toEqual(originalC003.audioAttachment);
    expect(movedC003.storyContext?.isFlashback).toBe(true);
    expect(movedC003.storyContext?.storyTimeLabel).toBe("3年前の夏（回想）");
    expect(movedC003.storyContext?.location).toBe("海辺の防波堤・夕方");
    expect(movedC003.storyContext?.characters).toHaveLength(2);
    expect(movedC003.storyContext?.continuityException).toContain("ショルダーバッグ");

    const shiftedC001 = afterEdit.cuts[1];
    expect(shiftedC001.cutId).toBe(originalC001.cutId);
    expect(shiftedC001.durationMs).toBe(6_500);
    expect(shiftedC001.dialogue).toBe(originalC001.dialogue);
    expect(shiftedC001.directionNotes).toBe(originalC001.directionNotes);
    expect(shiftedC001.audioAttachment).toEqual(originalC001.audioAttachment);

    const shiftedC002 = afterEdit.cuts[2];
    expect(shiftedC002.cutId).toBe(originalC002.cutId);
    expect(shiftedC002.dialogue).toBe(originalC002.dialogue);
    expect(shiftedC002.audioAttachment).toEqual(originalC002.audioAttachment);

    // 合計尺 (3.0 + 6.5 + 5.0 = 14.5秒) と各カットの開始・終了時刻が自動更新されること
    const updatedLayout = computeStoryboardTimelineLayout(afterEdit.cuts);
    expect(updatedLayout.totalDurationMs).toBe(14_500);
    expect(updatedLayout.entries.map((e) => [e.cut.cutCode, e.startMs, e.endMs])).toEqual([
      ["C-003", 0, 3_000],
      ["C-001", 3_000, 9_500],
      ["C-002", 9_500, 14_500],
    ]);

    // 冒頭 1.0 秒の仮再生では回想カット C-003 が再生されること
    const openingFrame = evaluateAnimaticAtTime(afterEdit.cuts, 1_000);
    expect(openingFrame.activeEntry?.cut.cutCode).toBe("C-003");
    expect(openingFrame.activeEntry?.cut.storyContext?.storyTimeLabel).toBe("3年前の夏（回想）");

    // 3. 脚本なしでも絵から新規カットを追加して始められること (`storyContext: null`)
    const roughSketchUrl = createRoughBoardPlaceholderDataUrl({
      cutCode: "C-004",
      title: "インサート・コーヒーカップ",
      motif: "product",
    });
    const pictureFirstCut = storyboardActions.addPictureFirstCut({
      title: "インサート・コーヒーカップ",
      roughBoardUrl: roughSketchUrl,
      roughBoardName: "coffee_sketch.svg",
      durationMs: 2_500,
    });
    expect(pictureFirstCut.cutCode).toBe("C-004");
    expect(pictureFirstCut.storyContext).toBeNull();
    expect(pictureFirstCut.roughBoardName).toBe("coffee_sketch.svg");

    const afterAddLayout = computeStoryboardTimelineLayout(
      storyboardActions.setActiveProject("proj_storyboard_s2").cuts,
    );
    expect(afterAddLayout.cutCount).toBe(4);
    expect(afterAddLayout.totalDurationMs).toBe(17_000);
  });

  it("シナリオ 3: 仮絵を完成素材へ差し替えて保存→再読込しても順序・採用尺・セリフ・演出指示・音声・完成素材が保たれ、Undo で元に戻せる", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const projectId = "proj_storyboard_s3";
    const initial = storyboardActions.setActiveProject(projectId);
    const targetCut = initial.cuts[0];
    const originalRoughUrl = targetCut.roughBoardUrl;
    const originalRoughName = targetCut.roughBoardName;

    // 順序変更 + 尺変更 + 完成素材へ差し替え
    storyboardActions.reorderCut(2, 0);
    storyboardActions.setCutDuration(targetCut.cutId, 5_500);
    storyboardActions.replaceWithFinalMedia(targetCut.cutId, {
      path: "/media/final/C-001_morning_window_master.png",
      name: "C-001_morning_window_master.png",
      assetId: "asset_final_001",
    });

    // 仮絵控えを保ったまま仮絵 ↔ 本番を比較切替できること
    storyboardActions.toggleCutFinalMedia(targetCut.cutId, false);
    let current = storyboardActions.setActiveProject(projectId);
    let swapped = current.cuts.find((c) => c.cutId === targetCut.cutId);
    expect(swapped?.useFinalMedia).toBe(false);
    expect(swapped?.roughBoardUrl).toBe(originalRoughUrl);
    expect(swapped?.finalMediaPath).toBe("/media/final/C-001_morning_window_master.png");

    storyboardActions.toggleCutFinalMedia(targetCut.cutId, true);
    current = storyboardActions.setActiveProject(projectId);
    swapped = current.cuts.find((c) => c.cutId === targetCut.cutId);
    expect(swapped?.useFinalMedia).toBe(true);

    // ページ再読込 / プロジェクト再開をシミュレート (メモリ破棄 -> localStorage から復元)
    const reloaded = storyboardActions.reloadFromStorage(projectId);
    expect(reloaded.cuts.map((c) => c.cutCode)).toEqual(["C-003", "C-001", "C-002"]);

    const restoredC001 = reloaded.cuts.find((c) => c.cutId === targetCut.cutId);
    expect(restoredC001?.durationMs).toBe(5_500);
    expect(restoredC001?.useFinalMedia).toBe(true);
    expect(restoredC001?.finalMediaPath).toBe("/media/final/C-001_morning_window_master.png");
    expect(restoredC001?.finalMediaName).toBe("C-001_morning_window_master.png");
    expect(restoredC001?.roughBoardUrl).toBe(originalRoughUrl);
    expect(restoredC001?.roughBoardName).toBe(originalRoughName);
    expect(restoredC001?.dialogue).toBe(targetCut.dialogue);
    expect(restoredC001?.directionNotes).toBe(targetCut.directionNotes);
    expect(restoredC001?.audioAttachment).toEqual(targetCut.audioAttachment);

    // 再開後の仮再生で C-001 時間帯 (3.0s〜8.5s) に完成素材が再生されること
    const reloadedFrame = evaluateAnimaticAtTime(reloaded.cuts, 4_500);
    expect(reloadedFrame.activeEntry?.cut.cutCode).toBe("C-001");
    expect(reloadedFrame.isFinalMedia).toBe(true);
    expect(reloadedFrame.activeVisualUrl).toBe("/media/final/C-001_morning_window_master.png");

    // 差し替え後の Undo / Redo 動作検証
    storyboardActions.replaceWithFinalMedia(reloaded.cuts[0].cutId, {
      path: "/media/final/C-003_flashback_v2.png",
      name: "C-003_flashback_v2.png",
      assetId: "asset_final_003",
    });
    expect(storyboardActions.setActiveProject(projectId).cuts[0].useFinalMedia).toBe(true);

    expect(storyboardActions.undo()).toBe(true);
    expect(storyboardActions.setActiveProject(projectId).cuts[0].useFinalMedia).toBe(false);
    expect(storyboardActions.setActiveProject(projectId).cuts[0].finalMediaPath).toBeNull();

    expect(storyboardActions.redo()).toBe(true);
    expect(storyboardActions.setActiveProject(projectId).cuts[0].useFinalMedia).toBe(true);
    expect(storyboardActions.setActiveProject(projectId).cuts[0].finalMediaName).toBe(
      "C-003_flashback_v2.png",
    );
  });

  it("シナリオ 4: 本編タイムライン同期で映像クリップ・字幕キュー・音声が反映され、並べ替え・尺変更・完成素材差し替え後に再同期しても二重追加されず更新される（Alt+5切替含む）", async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Animatic_Timeline_Sync_Test",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);
    const registeredImages = new Map<string, string>();

    storyboardActions.setActiveProject(project.id);
    const initialSession = storyboardActions.setActiveProject(project.id);

    // C-002 に実音声パスを紐づけ
    storyboardActions.updateCut(initialSession.cuts[1].cutId, {
      audioAttachment: {
        label: "ピアノ仮BGM",
        sourcePath: "/media/audio/piano_intro.wav",
        offsetMs: 500,
      },
    });

    // 1 回目の本編タイムライン同期
    const firstSync = await executeStoryboardTimelineSync({
      client,
      project,
      timeline,
      cuts: storyboardActions.setActiveProject(project.id).cuts,
      registerBrowserImage: (path, url) => registeredImages.set(path, url),
    });

    expect(firstSync.syncedCutCount).toBe(3);
    expect(firstSync.syncedSubtitleCount).toBe(3);
    expect(firstSync.syncedAudioCount).toBe(1);
    expect(firstSync.totalDurationMs).toBe(12_000);
    expect(registeredImages.size).toBe(3);

    const v1AfterFirst = firstSync.timeline.tracks.find((t) => t.id === "v1");
    expect(v1AfterFirst?.clips).toHaveLength(3);
    expect(v1AfterFirst?.clips.map((c) => [c.startMs, c.durationMs])).toEqual([
      [0, 4_000],
      [4_000, 5_000],
      [9_000, 3_000],
    ]);

    const subAfterFirst = firstSync.timeline.tracks.find((t) => t.kind === "subtitle");
    expect(subAfterFirst?.subtitleCues).toHaveLength(3);
    expect(subAfterFirst?.subtitleCues[0].text).toContain("新しい朝");

    storyboardActions.markTimelineSynced(firstSync.linksByCutId, firstSync.syncedAtIso);

    // 並べ替え (C-003 を先頭へ) + 尺変更 (C-001 を 6.0秒へ) + C-001 を完成素材へ差し替え -> 再同期
    const cutsBeforeResync = storyboardActions.setActiveProject(project.id).cuts;
    const c001Id = cutsBeforeResync[0].cutId;
    storyboardActions.reorderCut(2, 0);
    storyboardActions.setCutDuration(c001Id, 6_000);
    storyboardActions.replaceWithFinalMedia(c001Id, {
      path: "/media/final/C-001_master_render.mp4",
      name: "C-001_master_render.mp4",
    });

    const secondSync = await executeStoryboardTimelineSync({
      client,
      project: firstSync.project,
      timeline: firstSync.timeline,
      cuts: storyboardActions.setActiveProject(project.id).cuts,
      registerBrowserImage: (path, url) => registeredImages.set(path, url),
    });

    // 二重追加されずちょうど 3 クリップ・3 字幕に更新されていること
    const allVideoClips = secondSync.timeline.tracks
      .filter((t) => t.kind === "video")
      .flatMap((t) => t.clips);
    expect(allVideoClips).toHaveLength(3);
    expect(allVideoClips.map((c) => [c.startMs, c.durationMs])).toEqual([
      [0, 3_000],
      [3_000, 6_000],
      [9_000, 5_000],
    ]);
    // C-001 は完成素材パスに差し替わり、名前に [本番] が付いていること
    const syncedC001Clip = allVideoClips[1];
    expect(syncedC001Clip.sourcePath).toBe("/media/final/C-001_master_render.mp4");
    expect(syncedC001Clip.name).toContain("C-001");
    expect(syncedC001Clip.name).toContain("本番");

    const subAfterSecond = secondSync.timeline.tracks.find((t) => t.kind === "subtitle");
    expect(subAfterSecond?.subtitleCues).toHaveLength(3);
    expect(subAfterSecond?.subtitleCues.map((q) => [q.startMs, q.endMs])).toEqual([
      [0, 3_000],
      [3_000, 9_000],
      [9_000, 14_000],
    ]);
    expect(subAfterSecond?.subtitleCues[0].text).toContain("またここで会おう");

    // 同期済みのワークスペース SSR に「タイムラインで確認」ボタンが表示される
    storyboardActions.markTimelineSynced(secondSync.linksByCutId, secondSync.syncedAtIso);
    const workspaceHtml = renderToStaticMarkup(
      createElement(StoryboardWorkspace, {
        projectId: project.id,
        fps: 30,
        mediaPool: [],
        mediaThumbUrls: new Map<string, string>(),
        onSyncToTimeline: vi.fn().mockResolvedValue(null),
        onOpenTimelineWorkspace: vi.fn(),
      }),
    );
    expect(workspaceHtml).toContain('data-testid="storyboard-open-timeline-btn"');
    expect(workspaceHtml).toContain("タイムラインで確認");

    // Alt+5 で storyboard ワークスペースへ切替でき、storyboard モード中は Photo/Timeline 単キーが誤発火しない
    const selectedModes: StudioWorkspaceMode[] = [];
    const setActiveTool = vi.fn();
    const togglePlayback = vi.fn();
    const mockStudio = {
      workspace: "photo",
      exportModalOpen: false,
      isDirty: false,
      setActiveTool,
      togglePlayback,
    } as unknown as StudioStateController;

    expect(
      handleStudioShortcutKeyDown(
        createKeyEvent({ key: "5", code: "Digit5", altKey: true }),
        mockStudio,
        {
          activeStudioMode: "timeline",
          onSelectStudioMode: (mode) => selectedModes.push(mode),
        },
      ),
    ).toBe(true);
    expect(selectedModes).toEqual(["storyboard"]);

    // storyboard 画面では Space や V で裏の Timeline 再生や Photo ツールが誤作動しない
    expect(
      handleStudioShortcutKeyDown(createKeyEvent({ key: " ", code: "Space" }), mockStudio, {
        activeStudioMode: "storyboard",
      }),
    ).toBe(false);
    expect(
      handleStudioShortcutKeyDown(createKeyEvent({ key: "v", code: "KeyV" }), mockStudio, {
        activeStudioMode: "storyboard",
      }),
    ).toBe(false);
    expect(setActiveTool).not.toHaveBeenCalled();
    expect(togglePlayback).not.toHaveBeenCalled();
  });
});
