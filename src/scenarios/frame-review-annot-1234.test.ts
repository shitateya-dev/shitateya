import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { FrameReviewAnnotationsPanel } from "../features/review/FrameReviewAnnotationsPanel";
import { FrameReviewOverlay } from "../features/review/FrameReviewOverlay";
import {
  CSV_UTF8_BOM,
  decimateFreehandDeterministically,
  escapeReviewCsvCell,
  exportFrameReviewCsv,
  exportFrameReviewJson,
  exportFrameReviewMarkdown,
  FRAME_REVIEW_MAX_BODY_LEN,
  FRAME_REVIEW_MAX_FREEHAND_POINTS,
  FRAME_REVIEW_MAX_IMPORT_BYTES,
  FRAME_REVIEW_MAX_TITLE_LEN,
  FRAME_REVIEW_PACK_SCHEMA,
  FRAME_REVIEW_UNDO_LIMIT,
  filterFrameReviewAnnotations,
  formatReviewFrameTimecode,
  frameDistanceToRange,
  frameIndexFromPlayheadMs,
  normalizeDrawnShape,
  parseAndValidateFrameReviewPack,
  playheadMsFromFrameIndex,
  redactLocalPaths,
  resolveVisibleAnnotationsAtFrame,
  scanRawJsonSafety,
  simplifyFreehandPoints,
  validateDraftInput,
  validateStrictShape,
} from "../features/review/frameReviewEngine";
import {
  FRAME_REVIEW_STORAGE_PREFIX,
  frameReviewStoreActions,
  getActiveFrameReviewBucket,
  getFrameReviewStoreSnapshot,
} from "../features/review/frameReviewStore";
import { multicamStoreActions } from "../features/timeline/multicamStore";
import { ProgramMonitor } from "../features/timeline/ProgramMonitor";
import { sourceMonitorStoreActions } from "../features/timeline/sourceMonitorStore";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

class MemoryStorage {
  data = new Map<string, string>();
  failNextSet = false;
  corruptNextReadBack = false;
  corruptReadBackSkipCalls = 0;

  getItem(key: string): string | null {
    if (this.corruptNextReadBack) {
      if (this.corruptReadBackSkipCalls > 0) {
        this.corruptReadBackSkipCalls -= 1;
      } else {
        this.corruptNextReadBack = false;
        return '{"corrupted":true}';
      }
    }
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failNextSet) {
      this.failNextSet = false;
      throw new Error("QuotaExceededError");
    }
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }
}

function makeProject(id: string, name = "テスト作品"): ProjectSnapshotDto_Serialize {
  return {
    id,
    name,
    version: "1",
    createdAt: "2026-12-24T00:00:00.000Z",
    updatedAt: "2026-12-24T00:00:00.000Z",
    canvas: { width: 1920, height: 1080, colorSpace: "srgb" },
    layers: [],
    timeline: null,
  } as unknown as ProjectSnapshotDto_Serialize;
}

function makeTimeline(
  overrides: Partial<TimelineSnapshotDto_Serialize> = {},
): TimelineSnapshotDto_Serialize {
  return {
    id: "tl_main",
    name: "メイン本編",
    fps: 30,
    fpsNum: 30,
    fpsDen: 1,
    dropFrameTimecode: false,
    width: 1920,
    height: 1080,
    totalDurationMs: 30_000,
    tracks: [
      {
        id: "v1",
        name: "V1 メイン映像",
        kind: "video",
        clips: [],
        subtitleCues: [],
        muted: false,
        locked: false,
        visible: true,
        volumeDb: 0,
        solo: false,
      },
    ],
    activeMixPreset: "full_mix",
    duckingRules: [],
    markers: [],
    ...overrides,
  } as unknown as TimelineSnapshotDto_Serialize;
}

function makeStudioStub(
  projectId: string,
  viewportWidth = 1280,
  timeline: TimelineSnapshotDto_Serialize = makeTimeline(),
): StudioStateController {
  return {
    appInfo: {
      name: "Shitateya",
      version: "0.0.47",
      platform: "macos",
      supportedFormats: ["png", "jpg", "mp4"],
    },
    clientMode: "browser",
    project: makeProject(projectId),
    timeline,
    workspace: "timeline",
    viewportWidth,
    statusMessage: "準備完了",
    lastError: null,
    isDirty: false,
    exportModalOpen: false,
    syncStatus: { mcpReady: true, cliReady: true, liveSyncEnabled: true, projectRevision: 1 },
    mediaAssets: [],
    mediaPool: [],
    loadedImages: new Map(),
    selectedLayerId: null,
    selectedTrackId: "v1",
    selectedClipId: null,
    selectedSubtitleCueId: null,
    playheadMs: 1000,
    isPlaying: false,
    loopPlayback: false,
    previewScale: "full",
    monitorAspectId: "landscape_16_9",
    showSafeGuides: false,
    showBeforeSplit: false,
    timelineZoomPxPerSec: 80,
    snapEnabled: true,
    activeTool: "select",
    brushSizePx: 24,
    brushColorHex: "#38bdf8",
    brushHardness: 0.7,
    setWorkspace: () => {},
    setPlayheadMs: () => {},
    stepFrames: () => {},
    setIsPlaying: () => {},
    setLoopPlayback: () => {},
    setPreviewScale: () => {},
    setMonitorAspectId: () => {},
    setShowSafeGuides: () => {},
    setShowBeforeSplit: () => {},
    setTimelineZoomPxPerSec: () => {},
    setSnapEnabled: () => {},
    setActiveTool: () => {},
    setBrushSizePx: () => {},
    setBrushColorHex: () => {},
    setBrushHardness: () => {},
    setSelectedLayerId: () => {},
    selectTimelineClip: () => {},
    setSelectedTrackId: () => {},
    setSelectedSubtitleCueId: () => {},
  } as unknown as StudioStateController;
}

describe("Issue #1234: プレビュー画面への直接フレーム注釈・空間差し戻しレビューシナリオ", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
    frameReviewStoreActions.resetAllForTesting();
    frameReviewStoreActions.setStorageForTesting(storage);
    sourceMonitorStoreActions.setDisplayMode("program");
    multicamStoreActions.setViewMode("program", "proj_a", [], "テスト");
  });

  it("シナリオ 1: 5種描画の正規化・逆向き矩形/楕円・フリーハンド間引き/512点保護・番号ピン単調増加・排他制御", () => {
    // 1. 逆向きドラッグ（右下 -> 左上）の矩形・楕円が w>0, h>0 かつ境界内に正規化される
    const rect = normalizeDrawnShape("rect", { x: 0.8, y: 0.7 }, { x: 0.2, y: 0.1 });
    expect(rect).toEqual({ kind: "rect", x: 0.2, y: 0.1, w: 0.6, h: 0.6 });

    const ellipse = normalizeDrawnShape("ellipse", { x: 0.9, y: 0.8 }, { x: 0.4, y: 0.3 });
    expect(ellipse).toEqual({ kind: "ellipse", x: 0.4, y: 0.3, w: 0.5, h: 0.5 });

    // 極小ドラッグ・NaN 入力は破棄される
    expect(normalizeDrawnShape("arrow", { x: 0.5, y: 0.5 }, { x: 0.502, y: 0.502 })).toBeNull();
    expect(normalizeDrawnShape("rect", { x: Number.NaN, y: 0.2 }, { x: 0.5, y: 0.5 })).toBeNull();

    // 2. フリーハンドが 1200 点の高密度波形でも Douglas-Peucker + 決定論的間引きで 512 点以内に収まり始終点を保持する
    const denseWave = Array.from({ length: 1200 }, (_, i) => ({
      x: i / 1199,
      y: 0.5 + Math.sin(i * 0.4) * 0.25,
    }));
    const simplified = simplifyFreehandPoints(denseWave, 0.0001, FRAME_REVIEW_MAX_FREEHAND_POINTS);
    expect(simplified.length).toBeGreaterThanOrEqual(2);
    expect(simplified.length).toBeLessThanOrEqual(FRAME_REVIEW_MAX_FREEHAND_POINTS);
    expect(simplified[0]).toEqual({ x: 0, y: 0.5 });
    expect(simplified[simplified.length - 1].x).toBe(1);

    const decimated = decimateFreehandDeterministically(denseWave, 512);
    expect(decimated.length).toBe(512);
    expect(decimated[0]).toEqual(denseWave[0]);
    expect(decimated[511]).toEqual(denseWave[1199]);

    // 3. 5種すべてを追加し、削除後に再追加しても pinNumber が衝突せず単調増加する
    frameReviewStoreActions.setActiveProject("proj_a");
    const rate = { fps: 30, fpsNum: 30, fpsDen: 1, dropFrameTimecode: false };
    const shapes = [
      normalizeDrawnShape("arrow", { x: 0.1, y: 0.2 }, { x: 0.5, y: 0.4 }),
      rect,
      ellipse,
      normalizeDrawnShape("freehand", { x: 0.1, y: 0.1 }, { x: 0.8, y: 0.8 }, [
        { x: 0.1, y: 0.1 },
        { x: 0.3, y: 0.5 },
        { x: 0.8, y: 0.8 },
      ]),
      normalizeDrawnShape("pin", { x: 0.45, y: 0.55 }, { x: 0.45, y: 0.55 }),
    ];
    const addedIds: string[] = [];
    for (const [idx, s] of shapes.entries()) {
      expect(s).not.toBeNull();
      const res = frameReviewStoreActions.addAnnotation(
        {
          startFrame: 10 + idx,
          endFrame: 10 + idx,
          shape: s!,
          colorToken: "danger",
          title: `指摘 ${idx + 1}`,
          body: `確認内容 ${idx + 1}`,
          author: "監督",
          assignee: "編集担当",
          priority: "high",
          versionTag: "v1",
        },
        rate,
        "proj_a",
      );
      expect(res.ok).toBe(true);
      addedIds.push(res.value!.id);
    }

    // 5番を削除して次を追加すると #6 が採番され、#5 は再利用・ズレない
    expect(frameReviewStoreActions.removeAnnotation(addedIds[4], rate, "proj_a").ok).toBe(true);
    const sixth = frameReviewStoreActions.addAnnotation(
      {
        startFrame: 30,
        endFrame: 35,
        shape: { kind: "pin", x: 0.6, y: 0.2 },
        colorToken: "info",
        title: "追加指摘",
        body: "番号単調増加の確認",
        author: "監督",
        assignee: "編集担当",
        priority: "medium",
        versionTag: "v2",
      },
      rate,
      "proj_a",
    );
    expect(sixth.ok).toBe(true);
    expect(sixth.value?.pinNumber).toBe(6);

    // 4. ProgramMonitor に統合され、描画ツール有効時はオーバーレイの描画フラグが点灯し、source 切替で非表示になる
    const studio = makeStudioStub("proj_a", 1920);
    frameReviewStoreActions.setPanelOpen(true);
    frameReviewStoreActions.setActiveTool("arrow");
    const openHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));
    expect(openHtml).toContain('data-testid="monitor-frame-review-toggle"');
    expect(openHtml).toContain('data-testid="frame-review-overlay"');
    expect(openHtml).toContain('data-review-drawing="true"');
    expect(openHtml).toContain('data-frame-review-layout="side"');
    // 描画ツール中は直接変形オーバーレイの描画が無効化される
    expect(openHtml).not.toContain('data-testid="monitor-transform-overlay"');

    // source モードではオーバーレイ・パネルを出さない
    sourceMonitorStoreActions.setDisplayMode("source");
    const sourceHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));
    expect(sourceHtml).not.toContain('data-testid="frame-review-overlay"');
    expect(sourceHtml).not.toContain('data-testid="frame-review-panel"');
  });

  it("シナリオ 2: 有理数 FPS/DF 変換・閉区間有効幅・Onion-Skin 最短距離・絞り込み・一括解決・50段 Undo/Redo", () => {
    const dfRate = { fps: 30, fpsNum: 30_000, fpsDen: 1_001, dropFrameTimecode: true };
    const tcDf = formatReviewFrameTimecode(1800, dfRate);
    expect(tcDf).toContain(";");
    const msAt1800 = playheadMsFromFrameIndex(1800, dfRate);
    expect(frameIndexFromPlayheadMs(msAt1800, dfRate)).toBe(1800);

    // P1 #2: ProgramMonitor の program-monitor-frame-badge が分数 FPS（29.97）でも開始フレーム 1800 と完全一致する
    const dfTimeline = makeTimeline({
      fps: 30,
      fpsNum: 30_000,
      fpsDen: 1_001,
      dropFrameTimecode: true,
    });
    const dfStudio = {
      ...makeStudioStub("proj_df", 1280, dfTimeline),
      playheadMs: msAt1800,
    } as unknown as StudioStateController;
    const dfMonitorHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio: dfStudio }));
    expect(dfMonitorHtml).toContain("1800 コマ");

    // 閉区間距離: [10, 15] に対し 9 -> 1, 10 -> 0, 15 -> 0, 16 -> 1, 18 -> 3
    expect(frameDistanceToRange(9, 10, 15)).toBe(1);
    expect(frameDistanceToRange(10, 10, 15)).toBe(0);
    expect(frameDistanceToRange(15, 10, 15)).toBe(0);
    expect(frameDistanceToRange(16, 10, 15)).toBe(1);
    expect(frameDistanceToRange(18, 10, 15)).toBe(3);

    // フォーム境界: 負フレーム / start > end / 空白のみ拒否
    const invalidDraft = validateDraftInput({
      startFrame: 20,
      endFrame: 10,
      shape: { kind: "pin", x: 0.5, y: 0.5 },
      colorToken: "danger",
      title: "逆転範囲",
      body: "テスト",
      author: "監督",
      assignee: "担当",
      priority: "high",
      versionTag: "v1",
    });
    expect(invalidDraft.ok).toBe(false);

    const rate = { fps: 30, fpsNum: 30, fpsDen: 1, dropFrameTimecode: false };
    frameReviewStoreActions.setActiveProject("proj_wf");
    const r1 = frameReviewStoreActions.addAnnotation(
      {
        startFrame: 10,
        endFrame: 15,
        shape: { kind: "rect", x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
        colorToken: "danger",
        title: "看板除去",
        body: "右上の看板",
        author: "監督",
        assignee: "佐藤",
        priority: "high",
        versionTag: "v1",
      },
      rate,
      "proj_wf",
    );
    const r2 = frameReviewStoreActions.addAnnotation(
      {
        startFrame: 18,
        endFrame: 18,
        shape: { kind: "pin", x: 0.6, y: 0.4 },
        colorToken: "warn",
        title: "表情キープ",
        body: "0.5秒長く",
        author: "監督",
        assignee: "鈴木",
        priority: "medium",
        versionTag: "v2",
      },
      rate,
      "proj_wf",
    );
    expect(r1.ok && r2.ok).toBe(true);

    const bucket = getActiveFrameReviewBucket(getFrameReviewStoreSnapshot(), "proj_wf");
    // Onion-Skin OFF ならフレーム 16 は 0 件
    expect(
      resolveVisibleAnnotationsAtFrame(bucket.annotations, 16, { enabled: false, radiusFrames: 3 }),
    ).toHaveLength(0);
    // Onion-Skin ON (±3F) なら r1(距離1) と r2(距離2) が減衰して出る
    const onionItems = resolveVisibleAnnotationsAtFrame(bucket.annotations, 16, {
      enabled: true,
      radiusFrames: 3,
    });
    expect(onionItems).toHaveLength(2);
    expect(onionItems.every((it) => it.mode === "onion")).toBe(true);
    const r1Onion = onionItems.find((it) => it.annotation.id === r1.value!.id)!;
    const r2Onion = onionItems.find((it) => it.annotation.id === r2.value!.id)!;
    expect(r1Onion.opacity).toBeGreaterThan(r2Onion.opacity);

    // オーバーレイの残像要素は pointer-events-none を持つ
    const overlayHtml = renderToStaticMarkup(
      createElement(FrameReviewOverlay, {
        enabled: true,
        canvasRect: { left: 0, top: 0, width: 640, height: 360 },
        currentFrame: 16,
        annotations: bucket.annotations,
        onionSkin: { enabled: true, radiusFrames: 3 },
        activeTool: "select",
        activeColorToken: "danger",
        selectedAnnotationId: null,
        pendingShape: null,
        onCompleteShape: () => {},
        onSelectAnnotation: () => {},
      }),
    );
    expect(overlayHtml).toContain('data-onion="true"');
    expect(overlayHtml).toContain("pointer-events-none");

    // フィルタ（版・検索）＆一括解決＆返信スレッド
    expect(
      filterFrameReviewAnnotations(bucket.annotations, {
        status: "all",
        versionTag: "v2",
        query: "表情",
      }),
    ).toHaveLength(1);
    expect(
      frameReviewStoreActions.addReply(r1.value!.id, "佐藤", "承知しました", rate, "proj_wf").ok,
    ).toBe(true);
    expect(
      frameReviewStoreActions.bulkResolve([r1.value!.id, r2.value!.id], rate, "proj_wf").value,
    ).toBe(2);

    // 50段 Undo/Redo 上限（51回目で最古破棄、新規操作で Redo 消去）
    frameReviewStoreActions.setActiveProject("proj_undo");
    for (let i = 0; i < FRAME_REVIEW_UNDO_LIMIT + 5; i += 1) {
      frameReviewStoreActions.addAnnotation(
        {
          startFrame: i,
          endFrame: i,
          shape: { kind: "pin", x: 0.5, y: 0.5 },
          colorToken: "info",
          title: `履歴 ${i + 1}`,
          body: "検証",
          author: "監督",
          assignee: "担当",
          priority: "low",
          versionTag: "v1",
        },
        rate,
        "proj_undo",
      );
    }
    const afterAdds = getActiveFrameReviewBucket(getFrameReviewStoreSnapshot(), "proj_undo");
    expect(afterAdds.past.length).toBe(FRAME_REVIEW_UNDO_LIMIT);
    expect(frameReviewStoreActions.undo(rate, "proj_undo").ok).toBe(true);
    expect(
      getActiveFrameReviewBucket(getFrameReviewStoreSnapshot(), "proj_undo").future.length,
    ).toBe(1);
    // Undo 後に新規操作すると Redo スタックが消去される
    frameReviewStoreActions.addAnnotation(
      {
        startFrame: 99,
        endFrame: 99,
        shape: { kind: "pin", x: 0.2, y: 0.2 },
        colorToken: "ok",
        title: "分岐",
        body: "Redo 消去確認",
        author: "監督",
        assignee: "担当",
        priority: "low",
        versionTag: "v1",
      },
      rate,
      "proj_undo",
    );
    expect(
      getActiveFrameReviewBucket(getFrameReviewStoreSnapshot(), "proj_undo").future.length,
    ).toBe(0);
  });

  it("シナリオ 3: 作品完全分離・破損データ安全起動・保存失敗/読み戻し不一致時の完全ロールバック", () => {
    const rate = { fps: 30, fpsNum: 30, fpsDen: 1, dropFrameTimecode: false };
    frameReviewStoreActions.setActiveProject("proj_one");
    frameReviewStoreActions.addAnnotation(
      {
        startFrame: 5,
        endFrame: 5,
        shape: { kind: "pin", x: 0.3, y: 0.3 },
        colorToken: "danger",
        title: "作品1の注釈",
        body: "分離確認",
        author: "監督",
        assignee: "担当",
        priority: "high",
        versionTag: "v1",
      },
      rate,
      "proj_one",
    );
    frameReviewStoreActions.setPendingShape({ kind: "pin", x: 0.1, y: 0.1 }, 5);

    // 作品2へ切り替えると注釈も未確定下書きも持ち越されない
    frameReviewStoreActions.setActiveProject("proj_two");
    const snapTwo = getFrameReviewStoreSnapshot();
    expect(getActiveFrameReviewBucket(snapTwo, "proj_two").annotations).toHaveLength(0);
    expect(snapTwo.pendingShape).toBeNull();
    expect(snapTwo.selectedAnnotationId).toBeNull();

    // 書き込み例外時はメモリ・履歴・ストレージがロールバックされ単一 errorMessage が立つ
    const beforeStorageRaw = storage.data.get(`${FRAME_REVIEW_STORAGE_PREFIX}proj_one`);
    frameReviewStoreActions.setActiveProject("proj_one");
    storage.failNextSet = true;
    const failedWrite = frameReviewStoreActions.addAnnotation(
      {
        startFrame: 6,
        endFrame: 6,
        shape: { kind: "pin", x: 0.4, y: 0.4 },
        colorToken: "warn",
        title: "失敗する保存",
        body: "QuotaExceeded",
        author: "監督",
        assignee: "担当",
        priority: "high",
        versionTag: "v1",
      },
      rate,
      "proj_one",
    );
    expect(failedWrite.ok).toBe(false);
    expect(
      getActiveFrameReviewBucket(getFrameReviewStoreSnapshot(), "proj_one").annotations,
    ).toHaveLength(1);
    expect(getFrameReviewStoreSnapshot().errorMessage).not.toBeNull();
    expect(storage.data.get(`${FRAME_REVIEW_STORAGE_PREFIX}proj_one`)).toBe(beforeStorageRaw);

    // 読み戻し不一致でもロールバック（1回目の prevRaw 読取を通し、setItem 後の読み戻しを破損させる）
    storage.corruptNextReadBack = true;
    storage.corruptReadBackSkipCalls = 1;
    const mismatchWrite = frameReviewStoreActions.addAnnotation(
      {
        startFrame: 7,
        endFrame: 7,
        shape: { kind: "pin", x: 0.5, y: 0.5 },
        colorToken: "ok",
        title: "不一致する保存",
        body: "read-back mismatch",
        author: "監督",
        assignee: "担当",
        priority: "low",
        versionTag: "v1",
      },
      rate,
      "proj_one",
    );
    expect(mismatchWrite.ok).toBe(false);
    expect(
      getActiveFrameReviewBucket(getFrameReviewStoreSnapshot(), "proj_one").annotations,
    ).toHaveLength(1);
    expect(storage.data.get(`${FRAME_REVIEW_STORAGE_PREFIX}proj_one`)).toBe(beforeStorageRaw);

    // 既存破損データがあってもクラッシュせず安全に初期起動＆エラー通知
    storage.data.set(`${FRAME_REVIEW_STORAGE_PREFIX}proj_corrupt`, "{broken-json");
    frameReviewStoreActions.setActiveProject("proj_corrupt");
    expect(
      getActiveFrameReviewBucket(getFrameReviewStoreSnapshot(), "proj_corrupt").annotations,
    ).toHaveLength(0);
    expect(getFrameReviewStoreSnapshot().errorMessage).toContain("破損");

    // P1 #1: 文字数上限付近で C:\a を含んでも内部永続化で膨張破損せず再読込でき、外部出力でも上限内に収まる
    frameReviewStoreActions.setActiveProject("proj_path_limit");
    const longTitle = `${"あ".repeat(FRAME_REVIEW_MAX_TITLE_LEN - 4)}C:\\a`;
    const longBody = `${"い".repeat(FRAME_REVIEW_MAX_BODY_LEN - 4)}C:\\b`;
    const pathSave = frameReviewStoreActions.addAnnotation(
      {
        startFrame: 1,
        endFrame: 1,
        shape: { kind: "pin", x: 0.2, y: 0.2 },
        colorToken: "info",
        title: longTitle,
        body: longBody,
        author: "監督",
        assignee: "担当",
        priority: "medium",
        versionTag: "v1",
      },
      rate,
      "proj_path_limit",
    );
    expect(pathSave.ok).toBe(true);
    const savedRaw = storage.data.get(`${FRAME_REVIEW_STORAGE_PREFIX}proj_path_limit`);
    expect(savedRaw).toBeDefined();
    expect(parseAndValidateFrameReviewPack(savedRaw ?? "").ok).toBe(true);
    const exportedLong = exportFrameReviewJson(
      getActiveFrameReviewBucket(getFrameReviewStoreSnapshot(), "proj_path_limit").annotations,
      2,
      rate,
    );
    expect(exportedLong).not.toContain("C:\\\\a");
    expect(parseAndValidateFrameReviewPack(exportedLong).ok).toBe(true);

    // P1 #1: ノード上限（10,000）超過の保存は書き込み前に拒否・完全ロールバック（データロス防止）
    frameReviewStoreActions.setActiveProject("proj_node_cap");
    const bigFreehand = {
      kind: "freehand" as const,
      points: Array.from({ length: 512 }, (_, i) => ({
        x: i / 511,
        y: 0.2 + (i % 2) * 0.1,
      })),
    };
    let rejectedByCap = false;
    for (let k = 0; k < 5; k += 1) {
      const res = frameReviewStoreActions.addAnnotation(
        {
          startFrame: k,
          endFrame: k,
          shape: bigFreehand,
          colorToken: "danger",
          title: `長線 ${k}`,
          body: "ノード上限検証",
          author: "監督",
          assignee: "担当",
          priority: "low",
          versionTag: "v1",
        },
        rate,
        "proj_node_cap",
      );
      if (!res.ok) {
        rejectedByCap = true;
        break;
      }
    }
    expect(rejectedByCap).toBe(true);
    const capRaw = storage.data.get(`${FRAME_REVIEW_STORAGE_PREFIX}proj_node_cap`);
    expect(parseAndValidateFrameReviewPack(capRaw ?? "").ok).toBe(true);

    // P2 #5: updateAnnotationContent の編集と Undo/Redo、busy ガード統一確認
    const firstId = getActiveFrameReviewBucket(getFrameReviewStoreSnapshot(), "proj_one")
      .annotations[0]?.id;
    expect(firstId).toBeDefined();
    if (firstId) {
      expect(
        frameReviewStoreActions.updateAnnotationContent(
          firstId,
          { title: "編集後タイトル" },
          rate,
          "proj_one",
        ).ok,
      ).toBe(true);
      expect(
        getActiveFrameReviewBucket(getFrameReviewStoreSnapshot(), "proj_one").annotations[0]?.title,
      ).toBe("編集後タイトル");
      expect(frameReviewStoreActions.undo(rate, "proj_one").ok).toBe(true);
      expect(
        getActiveFrameReviewBucket(getFrameReviewStoreSnapshot(), "proj_one").annotations[0]?.title,
      ).toBe("作品1の注釈");

      frameReviewStoreActions.setBusy(true);
      expect(
        frameReviewStoreActions.updateAnnotationStatus(firstId, "resolved", rate, "proj_one").ok,
      ).toBe(false);
      expect(frameReviewStoreActions.removeAnnotation(firstId, rate, "proj_one").ok).toBe(false);
      expect(frameReviewStoreActions.undo(rate, "proj_one").ok).toBe(false);
      frameReviewStoreActions.setBusy(false);
    }
  });

  it("シナリオ 4: 確認シート 3 形式（BOM/数式防御/パス除去）と JSON 原子再取り込み厳格防御", () => {
    const rate = { fps: 30, fpsNum: 30, fpsDen: 1, dropFrameTimecode: false };
    const sample = {
      id: "ann_1",
      pinNumber: 1,
      startFrame: 12,
      endFrame: 16,
      shape: { kind: "rect" as const, x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
      colorToken: "danger" as const,
      title: "=CMD|'/C calc'!A0 看板 | 修正",
      body: "元ファイル /Users/alice/secret/take1.mp4 と C:\\work\\a.png と file:///home/bob/x.mp4 を確認\n2行目",
      author: "監督 /home/director/memo.txt",
      assignee: " \n+SUM(1,2)",
      priority: "high" as const,
      status: "open" as const,
      versionTag: "v1",
      replies: [
        {
          id: "rep_1",
          author: "編集",
          body: "\\\\server\\share\\file.mov を差し替えます",
          createdAt: "2026-12-24T00:00:00.000Z",
        },
      ],
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    };

    // パス除去確認（日本語／全角記号直後、Windows スラッシュ区切り含む）
    const redacted = redactLocalPaths(
      `${sample.body} 場所：/Users/alice/a.mp4 「/home/bob/b.mov」 C:/Users/alice/c.mp4`,
    );
    expect(redacted).not.toContain("/Users/alice");
    expect(redacted).not.toContain("/home/bob");
    expect(redacted).not.toContain("C:\\work\\a.png");
    expect(redacted).not.toContain("C:/Users/alice");
    expect(redacted).not.toContain("file:///home/bob");

    // CSV: BOM・数式防御（先頭空白/改行/\t/\r+数値バイパス防御・純数値維持）
    expect(escapeReviewCsvCell("-12.5")).toBe("-12.5");
    expect(escapeReviewCsvCell("\t123").startsWith("'")).toBe(true);
    expect(escapeReviewCsvCell("\r-5").startsWith("\"'")).toBe(true);
    expect(escapeReviewCsvCell(" \n=1+1").startsWith("\"'")).toBe(true);
    const csv = exportFrameReviewCsv([sample], rate);
    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(csv).not.toContain("/Users/alice");
    expect(csv).not.toContain("/home/director");
    expect(csv).not.toContain("\\\\server\\share");
    expect(csv).toContain("'=CMD");

    // Markdown: パイプ文字エスケープ・改行無害化・パス除去
    const md = exportFrameReviewMarkdown([sample], rate);
    expect(md).toContain("\\|");
    expect(md).not.toContain("/Users/alice");
    expect(md).not.toContain("C:\\work");

    // JSON 往復
    const exportedJson = exportFrameReviewJson([sample], 2, rate);
    expect(exportedJson).not.toContain("/Users/alice");
    const parsedOk = parseAndValidateFrameReviewPack(exportedJson);
    expect(parsedOk.ok).toBe(true);
    expect(parsedOk.value?.annotations).toHaveLength(1);

    // 1 MiB UTF-8 超過（マルチバイト文字）
    const oversized = "あ".repeat(Math.ceil(FRAME_REVIEW_MAX_IMPORT_BYTES / 3) + 10);
    expect(parseAndValidateFrameReviewPack(oversized).ok).toBe(false);

    // 深さ 16 超過
    const deepJson = `${'{"a":'.repeat(18)}1${"}".repeat(18)}`;
    expect(parseAndValidateFrameReviewPack(deepJson).ok).toBe(false);

    // \uXXXX エスケープされた __proto__ 汚染キーを parse 前に拒否
    const escapedProto = `{"schema":"${FRAME_REVIEW_PACK_SCHEMA}","\\u005f\\u005fproto\\u005f\\u005f":{}}`;
    expect(parseAndValidateFrameReviewPack(escapedProto).ok).toBe(false);

    // 制御文字キーを拒否
    const ctrlKey = `{"schema":"${FRAME_REVIEW_PACK_SCHEMA}","bad\\u0001key":1}`;
    expect(parseAndValidateFrameReviewPack(ctrlKey).ok).toBe(false);

    // 範囲外座標・重複 ID・フレーム逆転を厳格拒否（暗黙クランプしない）
    const outOfRange = JSON.stringify({
      ...JSON.parse(exportedJson),
      annotations: [{ ...parsedOk.value!.annotations[0], shape: { kind: "pin", x: 1.5, y: 0.2 } }],
    });
    expect(parseAndValidateFrameReviewPack(outOfRange).ok).toBe(false);

    const dupId = JSON.stringify({
      ...JSON.parse(exportedJson),
      annotations: [parsedOk.value!.annotations[0], parsedOk.value!.annotations[0]],
    });
    expect(parseAndValidateFrameReviewPack(dupId).ok).toBe(false);

    // P1 #6: 異なる ID でも同一 pinNumber は原子拒否
    const dupPin = JSON.stringify({
      ...JSON.parse(exportedJson),
      annotations: [
        parsedOk.value!.annotations[0],
        { ...parsedOk.value!.annotations[0], id: "ann_other_id" },
      ],
    });
    expect(parseAndValidateFrameReviewPack(dupPin).ok).toBe(false);

    // P2 #1: scanRawJsonSafety 単体の異常系（括弧不一致・未閉鎖文字列・未閉鎖オブジェクト）＋退化線＋rect 境界厳格
    expect(scanRawJsonSafety('{"a":1]').ok).toBe(false);
    expect(scanRawJsonSafety("]").ok).toBe(false);
    expect(scanRawJsonSafety('{"a":1').ok).toBe(false);
    expect(scanRawJsonSafety('{"a":"unterminated').ok).toBe(false);
    expect(
      validateStrictShape({
        kind: "freehand",
        points: [
          { x: 0.5, y: 0.5 },
          { x: 0.5, y: 0.5 },
        ],
      }).ok,
    ).toBe(false);
    expect(validateStrictShape({ kind: "rect", x: 0.5, y: 0.2, w: 0.5000005, h: 0.2 }).ok).toBe(
      false,
    );

    // 原子性: 既存注釈がある状態で不正パックを取り込んでも 1 ビットも変わらない
    frameReviewStoreActions.setActiveProject("proj_import");
    frameReviewStoreActions.importPackJson(exportedJson, "replace", rate, "proj_import");
    const badRes = frameReviewStoreActions.importPackJson(
      outOfRange,
      "replace",
      rate,
      "proj_import",
    );
    expect(badRes.ok).toBe(false);
    expect(
      getActiveFrameReviewBucket(getFrameReviewStoreSnapshot(), "proj_import").annotations,
    ).toHaveLength(1);

    // P2 #5: merge モード（重複 ID 拒否・別 ID の同一 pinNumber は再採番）＆空配列 replace
    expect(
      frameReviewStoreActions.importPackJson(exportedJson, "merge", rate, "proj_import").ok,
    ).toBe(false);
    const mergeOther = JSON.stringify({
      ...JSON.parse(exportedJson),
      annotations: [{ ...parsedOk.value!.annotations[0], id: "ann_merge_2", pinNumber: 1 }],
    });
    expect(
      frameReviewStoreActions.importPackJson(mergeOther, "merge", rate, "proj_import").ok,
    ).toBe(true);
    const mergedAnns = getActiveFrameReviewBucket(
      getFrameReviewStoreSnapshot(),
      "proj_import",
    ).annotations;
    expect(mergedAnns).toHaveLength(2);
    expect(new Set(mergedAnns.map((a) => a.pinNumber)).size).toBe(2);

    const emptyPack = JSON.stringify({ ...JSON.parse(exportedJson), annotations: [] });
    expect(
      frameReviewStoreActions.importPackJson(emptyPack, "replace", rate, "proj_import").ok,
    ).toBe(true);
    expect(
      getActiveFrameReviewBucket(getFrameReviewStoreSnapshot(), "proj_import").annotations,
    ).toHaveLength(0);
  });

  it("シナリオ 5: レスポンシブ 3 サイズ配置とテーマトークン準拠（直色/rgba/10px未満/disabled:opacity/未定義CSS変数ゼロ）", () => {
    const rate = { fps: 30, fpsNum: 30, fpsDen: 1, dropFrameTimecode: false };
    const panelProps = {
      open: true,
      projectId: "proj_ui",
      currentFrame: 0,
      rate,
      exportWidth: 1920,
      exportHeight: 1080,
      getMediaSource: () => null,
      onSeekToFrame: () => {},
      onClose: () => {},
    };
    expect(
      renderToStaticMarkup(
        createElement(FrameReviewAnnotationsPanel, { ...panelProps, layout: "side" }),
      ),
    ).toContain('data-frame-review-layout="side"');
    expect(
      renderToStaticMarkup(
        createElement(FrameReviewAnnotationsPanel, { ...panelProps, layout: "bottom" }),
      ),
    ).toContain('data-frame-review-layout="bottom"');
    expect(
      renderToStaticMarkup(
        createElement(FrameReviewAnnotationsPanel, { ...panelProps, layout: "overlay" }),
      ),
    ).toContain('data-frame-review-layout="overlay"');

    // 単一 role="alert"（エラー時でもレビューパネル内はちょうど 1 個）
    frameReviewStoreActions.setError("テストエラー");
    const errHtml = renderToStaticMarkup(
      createElement(FrameReviewAnnotationsPanel, { ...panelProps, layout: "side" }),
    );
    expect((errHtml.match(/role="alert"/g) ?? []).length).toBe(1);

    // テーマトークン静的検査
    const themeCss = fs.readFileSync(path.resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    const definedVars = new Set(themeCss.match(/--[a-z0-9-]+/g) ?? []);
    const uiFiles = [
      "src/features/review/FrameReviewAnnotationsPanel.tsx",
      "src/features/review/FrameReviewOverlay.tsx",
    ];
    for (const rel of uiFiles) {
      const code = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(code, `${rel} must not contain rgba(`).not.toContain("rgba(");
      expect(code, `${rel} must not contain raw hex color`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(code, `${rel} must not contain <10px font size`).not.toMatch(
        /text-\[(?:[0-9](?:\.\d+)?)px\]/,
      );
      expect(code, `${rel} must not contain disabled:opacity-*`).not.toContain("disabled:opacity-");
      const usedVars = code.match(/var\((--[a-z0-9-]+)\)/g) ?? [];
      for (const expr of usedVars) {
        const name = expr.slice(4, -1);
        expect(definedVars.has(name), `${rel} uses undefined CSS var ${name}`).toBe(true);
      }
    }
  });
});
