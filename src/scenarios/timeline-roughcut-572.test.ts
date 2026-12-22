import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import {
  handleMultiTrackTimelineKeyDown,
  MultiTrackTimeline,
  type MultiTrackTimelineShortcutHandlers,
} from "../features/timeline/MultiTrackTimeline";
import {
  applyInOutRangeEditPlanToTracks,
  computeCloseAllTrackGapsPlan,
  computeInOutRangeEditPlan,
  computeRippleDeletePlan,
  computeRippleTrimToPlayheadPlan,
  isTrackLocked,
  timelineEditingStoreActions,
} from "../features/timeline/timelineEditingMath";
import type {
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../generated/bindings";

function makeClip(
  id: string,
  startMs: number,
  durationMs: number,
  overrides: Partial<TimelineClipDto_Serialize> = {},
): TimelineClipDto_Serialize {
  return {
    id,
    name: `${id}.mp4`,
    sourcePath: `/media/${id}.mp4`,
    startMs,
    durationMs,
    sourceInMs: 0,
    blendMode: "normal",
    muted: false,
    volumeDb: 0,
    audioGainDb: 0,
    fadeInMs: 0,
    fadeOutMs: 0,
    effects: [],
    transitionIn: null,
    transform: { ...DEFAULT_CLIP_TRANSFORM },
    adjustment: { ...ZERO_CLIP_ADJUSTMENT },
    keyframes: [],
    ...overrides,
  };
}

function makeTimeline(tracks: TimelineTrackDto_Serialize[]): TimelineSnapshotDto_Serialize {
  const totalDurationMs = tracks.reduce(
    (max, track) =>
      track.clips.reduce((acc, clip) => Math.max(acc, clip.startMs + clip.durationMs), max),
    0,
  );
  return {
    projectId: "proj_572",
    width: 1920,
    height: 1080,
    fps: 30,
    totalDurationMs,
    activeMixPreset: "full_mix",
    audibleTrackIds: tracks.filter((t) => !t.muted).map((t) => t.id),
    revision: 1,
    tracks,
    duckingRules: [],
  };
}

function makeKeyEvent(overrides: Partial<KeyboardEvent> = {}) {
  let prevented = false;
  return {
    key: "",
    code: "",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {
      prevented = true;
    },
    get wasPrevented() {
      return prevented;
    },
    ...overrides,
  };
}

afterEach(() => {
  timelineEditingStoreActions.resetTimelineEditingSession();
});

describe("Issue #572: タイムライン高速ラフカット編集（Q/W リップルトリム・I/O Lift/Extract・トラック保護ロック）", () => {
  it("シナリオ1: Q/W で再生位置の前半・後半を一撃リップルカットし、後続クリップと再生位置を自動で揃える", async () => {
    const client = createBrowserStudioClient();
    const created = await client.createProject({
      name: "ラフカット確認",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#101216" },
    });
    const projectId = created.id;

    // V1 に 3 本の連続クリップ（0..5s, 5..10s, 10..15s）を配置
    let tl = await client.addTimelineClip({
      projectId,
      trackId: "v1",
      clip: makeClip("clipA", 0, 5000, { name: "clipA.png", sourcePath: "/tmp/clipA.png" }),
    });
    tl = await client.addTimelineClip({
      projectId,
      trackId: "v1",
      clip: makeClip("clipB", 5000, 5000, { name: "clipB.png", sourcePath: "/tmp/clipB.png" }),
    });
    tl = await client.addTimelineClip({
      projectId,
      trackId: "v1",
      clip: makeClip("clipC", 10000, 5000, { name: "clipC.png", sourcePath: "/tmp/clipC.png" }),
    });

    // 1. 再生位置 2000ms で前半カット (Q)
    const headPlan = computeRippleTrimToPlayheadPlan(tl, 2000, "head");
    expect(headPlan.trims).toHaveLength(1);
    expect(headPlan.trims[0]).toMatchObject({
      trackId: "v1",
      startMs: 0,
      durationMs: 3000,
      sourceInMs: 2000,
      trimmedMs: 2000,
    });
    expect(headPlan.shifts).toHaveLength(2);
    expect(headPlan.nextPlayheadMs).toBe(0);

    for (const step of headPlan.trims) {
      tl = await client.trimTimelineClip({
        projectId,
        trackId: step.trackId,
        clipId: step.clipId,
        startMs: step.startMs,
        durationMs: step.durationMs,
        sourceInMs: step.sourceInMs,
      });
    }
    for (const shift of headPlan.shifts) {
      tl = await client.moveTimelineClip({
        projectId,
        fromTrackId: shift.fromTrackId,
        clipId: shift.clipId,
        toTrackId: shift.toTrackId,
        targetStartMs: shift.targetStartMs,
      });
    }

    const v1AfterHead = tl.tracks.find((t) => t.id === "v1")?.clips ?? [];
    expect(v1AfterHead.map((c) => [c.name, c.startMs, c.durationMs, c.sourceInMs])).toEqual([
      ["clipA.png", 0, 3000, 2000],
      ["clipB.png", 3000, 5000, 0],
      ["clipC.png", 8000, 5000, 0],
    ]);

    // 2. 再生位置 5000ms（clipB の途中 2000ms 地点）で後半カット (W)
    const tailPlan = computeRippleTrimToPlayheadPlan(tl, 5000, "tail");
    expect(tailPlan.trims).toHaveLength(1);
    expect(tailPlan.trims[0]).toMatchObject({
      trackId: "v1",
      startMs: 3000,
      durationMs: 2000,
      trimmedMs: 3000,
    });
    expect(tailPlan.shifts).toHaveLength(1);
    expect(tailPlan.shifts[0].targetStartMs).toBe(5000);
    expect(tailPlan.nextPlayheadMs).toBe(5000);

    for (const step of tailPlan.trims) {
      tl = await client.trimTimelineClip({
        projectId,
        trackId: step.trackId,
        clipId: step.clipId,
        startMs: step.startMs,
        durationMs: step.durationMs,
        sourceInMs: step.sourceInMs,
      });
    }
    for (const shift of tailPlan.shifts) {
      tl = await client.moveTimelineClip({
        projectId,
        fromTrackId: shift.fromTrackId,
        clipId: shift.clipId,
        toTrackId: shift.toTrackId,
        targetStartMs: shift.targetStartMs,
      });
    }

    const v1AfterTail = tl.tracks.find((t) => t.id === "v1")?.clips ?? [];
    expect(v1AfterTail.map((c) => [c.name, c.startMs, c.durationMs])).toEqual([
      ["clipA.png", 0, 3000],
      ["clipB.png", 3000, 2000],
      ["clipC.png", 5000, 5000],
    ]);
  });

  it("シナリオ2: I〜O 範囲の抜き取り (Lift ;) と詰めて抜き取り (Extract ') が単一クリップ横断・複数クリップ横断の両方で正確に動作する", async () => {
    const client = createBrowserStudioClient();
    const created = await client.createProject({
      name: "範囲編集確認",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#101216" },
    });
    const projectId = created.id;

    // 2-A. 単一クリップ横断 (0..10000ms) + 後続クリップ (10000..14000ms) に対し [2000..6000] を Lift
    let tlLift = await client.addTimelineClip({
      projectId,
      trackId: "v1",
      clip: makeClip("longShot", 0, 10000, {
        name: "longShot.mp4",
        sourcePath: "/tmp/longShot.mp4",
      }),
    });
    tlLift = await client.addTimelineClip({
      projectId,
      trackId: "v1",
      clip: makeClip("ending", 10000, 4000, { name: "ending.mp4", sourcePath: "/tmp/ending.mp4" }),
    });

    const liftPlan = computeInOutRangeEditPlan(tlLift, { inMs: 2000, outMs: 6000 }, "lift");
    expect(liftPlan.splits).toHaveLength(1);
    expect(liftPlan.shifts).toHaveLength(0);
    expect(liftPlan.nextPlayheadMs).toBe(2000);

    for (const s of liftPlan.splits) {
      const splitRes = await client.splitTimelineClip({
        projectId,
        trackId: s.trackId,
        clipId: s.clipId,
        splitAtMs: s.splitAtMs,
      });
      tlLift = splitRes.timeline;
      tlLift = await client.trimTimelineClip({
        projectId,
        trackId: s.trackId,
        clipId: s.clipId,
        durationMs: s.leftDurationMs,
      });
    }

    const v1Lifted = tlLift.tracks.find((t) => t.id === "v1")?.clips ?? [];
    expect(v1Lifted.map((c) => [c.startMs, c.durationMs, c.sourceInMs])).toEqual([
      [0, 2000, 0],
      [6000, 4000, 6000],
      [10000, 4000, 0],
    ]);

    // 2-B. 同じ構成に対し [2000..6000] を Extract (') — 分割右片と後続 ending の両方が 4000ms 前へ詰まる
    const created2 = await client.createProject({
      name: "範囲Extract確認",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#101216" },
    });
    const pid2 = created2.id;
    let tlExtract = await client.addTimelineClip({
      projectId: pid2,
      trackId: "v1",
      clip: makeClip("longShot2", 0, 10000, {
        name: "longShot.mp4",
        sourcePath: "/tmp/longShot.mp4",
      }),
    });
    tlExtract = await client.addTimelineClip({
      projectId: pid2,
      trackId: "v1",
      clip: makeClip("ending2", 10000, 4000, { name: "ending.mp4", sourcePath: "/tmp/ending.mp4" }),
    });

    const extractPlan = computeInOutRangeEditPlan(
      tlExtract,
      { inMs: 2000, outMs: 6000 },
      "extract",
    );
    expect(extractPlan.splits).toHaveLength(1);
    expect(extractPlan.shifts).toHaveLength(1);

    for (const s of extractPlan.splits) {
      const splitRes = await client.splitTimelineClip({
        projectId: pid2,
        trackId: s.trackId,
        clipId: s.clipId,
        splitAtMs: s.splitAtMs,
      });
      tlExtract = splitRes.timeline;
      tlExtract = await client.trimTimelineClip({
        projectId: pid2,
        trackId: s.trackId,
        clipId: s.clipId,
        durationMs: s.leftDurationMs,
      });
      tlExtract = await client.moveTimelineClip({
        projectId: pid2,
        fromTrackId: s.trackId,
        clipId: splitRes.rightClipId,
        toTrackId: s.trackId,
        targetStartMs: s.rightTargetStartMs,
      });
    }
    for (const shift of extractPlan.shifts) {
      tlExtract = await client.moveTimelineClip({
        projectId: pid2,
        fromTrackId: shift.fromTrackId,
        clipId: shift.clipId,
        toTrackId: shift.toTrackId,
        targetStartMs: shift.targetStartMs,
      });
    }

    const v1Extracted = tlExtract.tracks.find((t) => t.id === "v1")?.clips ?? [];
    expect(v1Extracted.map((c) => [c.startMs, c.durationMs, c.sourceInMs])).toEqual([
      [0, 2000, 0],
      [2000, 4000, 6000],
      [6000, 4000, 0],
    ]);

    // 2-C. 複数クリップ横断（ClipA 0..5s, ClipB 5..8s, ClipC 8..13s, ClipD 13..16s）に対し [2000..10000] の Lift & Extract
    const multiTl = makeTimeline([
      {
        id: "v1",
        name: "V1 メイン映像",
        kind: "video",
        visible: true,
        muted: false,
        solo: false,
        volumeDb: 0,
        pan: 0,
        clips: [
          makeClip("c1", 0, 5000),
          makeClip("c2", 5000, 3000),
          makeClip("c3", 8000, 5000),
          makeClip("c4", 13000, 3000),
        ],
        subtitleCues: [],
      },
    ]);

    const multiLift = computeInOutRangeEditPlan(multiTl, { inMs: 2000, outMs: 10000 }, "lift");
    const liftedTracks = applyInOutRangeEditPlanToTracks(multiTl.tracks, multiLift);
    expect(liftedTracks[0].clips.map((c) => [c.id, c.startMs, c.durationMs, c.sourceInMs])).toEqual(
      [
        ["c1", 0, 2000, 0],
        ["c3", 10000, 3000, 2000],
        ["c4", 13000, 3000, 0],
      ],
    );

    const multiExtract = computeInOutRangeEditPlan(
      multiTl,
      { inMs: 2000, outMs: 10000 },
      "extract",
    );
    const extractedTracks = applyInOutRangeEditPlanToTracks(multiTl.tracks, multiExtract);
    expect(
      extractedTracks[0].clips.map((c) => [c.id, c.startMs, c.durationMs, c.sourceInMs]),
    ).toEqual([
      ["c1", 0, 2000, 0],
      ["c3", 2000, 3000, 2000],
      ["c4", 5000, 3000, 0],
    ]);
  });

  it("シナリオ3: 保護ロック中のトラック（BGM・字幕を含む）は Q/W・範囲抜き取り・リップル削除・ギャップ詰めから完全保護され、解除後に編集復帰する", () => {
    const timeline = makeTimeline([
      {
        id: "v1",
        name: "V1 メイン映像",
        kind: "video",
        visible: true,
        muted: false,
        solo: false,
        volumeDb: 0,
        pan: 0,
        clips: [makeClip("v_a", 0, 5000), makeClip("v_b", 6000, 5000)],
        subtitleCues: [],
      },
      {
        id: "sub_1",
        name: "S1 字幕",
        kind: "subtitle",
        visible: true,
        muted: false,
        solo: false,
        volumeDb: 0,
        pan: 0,
        clips: [],
        subtitleCues: [],
      },
      {
        id: "a_bgm",
        name: "A1 BGM",
        kind: "audio_bgm",
        visible: true,
        muted: false,
        solo: false,
        volumeDb: 0,
        pan: 0,
        clips: [makeClip("bgm_1", 0, 15000), makeClip("bgm_2", 16000, 4000)],
        subtitleCues: [],
      },
    ]);

    // A1 BGM と S1 字幕を保護ロック
    timelineEditingStoreActions.setSelectedClips([{ trackId: "a_bgm", clipId: "bgm_1" }]);
    const lockedAfterBgm = timelineEditingStoreActions.toggleTrackLock("a_bgm");
    const lockedAfterSub = timelineEditingStoreActions.toggleTrackLock("sub_1");
    expect(isTrackLocked(lockedAfterBgm, "a_bgm")).toBe(true);
    expect(isTrackLocked(lockedAfterSub, "sub_1")).toBe(true);
    expect(isTrackLocked(lockedAfterSub, "v1")).toBe(false);

    // Q/W は V1 だけに効き、ロック中の A1 BGM は一切変更されない
    const qPlan = computeRippleTrimToPlayheadPlan(timeline, 2000, "head", {
      lockedTrackIds: lockedAfterSub,
    });
    expect(qPlan.trims.map((t) => t.trackId)).toEqual(["v1"]);
    expect(qPlan.shifts.every((s) => s.fromTrackId === "v1")).toBe(true);

    // I/O Extract も V1 だけに効き、A1 BGM は保護される
    const extPlan = computeInOutRangeEditPlan(timeline, { inMs: 1000, outMs: 4000 }, "extract", {
      lockedTrackIds: lockedAfterSub,
    });
    expect(extPlan.splits.map((s) => s.trackId)).toEqual(["v1"]);
    expect(extPlan.shifts.every((s) => s.fromTrackId === "v1")).toBe(true);

    // リップル削除・ギャップ詰めもロック中トラックを無視する
    const ripPlan = computeRippleDeletePlan(
      timeline,
      [
        { trackId: "v1", clipId: "v_a" },
        { trackId: "a_bgm", clipId: "bgm_1" },
      ],
      lockedAfterSub,
    );
    expect(ripPlan.removals).toEqual([{ trackId: "v1", clipId: "v_a" }]);

    const gapSteps = computeCloseAllTrackGapsPlan(timeline, undefined, 50, lockedAfterSub);
    expect(gapSteps.every((s) => s.fromTrackId === "v1")).toBe(true);

    // SSR レンダリングで全トラック（V1・S1 字幕・A1 BGM）のロックボタンと保護表示、I/O 抜取り/詰抜取ボタンを確認
    timelineEditingStoreActions.setInOutRange({ inMs: 1000, outMs: 4000 });
    const mockStudio = {
      workspace: "timeline",
      activeStudioMode: "timeline",
      density: "desktop",
      viewportWidth: 1920,
      timeline,
      playheadMs: 2000,
      timelineZoom: 1,
      timelineTool: "select",
      snapEnabled: true,
      selectedTrackId: "v1",
      selectedClipId: "v_a",
      selectedSubtitleCueId: null,
      exportModalOpen: false,
      mediaAssets: [],
      project: { id: "proj_572", name: "Test", canvas: { width: 1920, height: 1080, fps: 30 } },
      setPlayheadMs: vi.fn(),
      setIsPlaying: vi.fn(),
      selectClip: vi.fn(),
      clearClipSelection: vi.fn(),
      setTimelineTool: vi.fn(),
      setSnapEnabled: vi.fn(),
      setTimelineZoom: vi.fn(),
      toggleTrackVisible: vi.fn(),
      toggleTrackMute: vi.fn(),
      toggleTrackSolo: vi.fn(),
      addTimelineTrack: vi.fn(),
      splitTimelineClip: vi.fn(),
      splitClipAtPlayhead: vi.fn(),
      trimTimelineClip: vi.fn(),
      moveTimelineClip: vi.fn(),
      removeTimelineClip: vi.fn(),
      removeSelectedTimelineClip: vi.fn(),
      upsertSubtitleCue: vi.fn(),
      setSelectedSubtitleCueId: vi.fn(),
    } as unknown as StudioStateController;

    const html = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio: mockStudio }));
    expect(html).toContain('data-testid="track-lock-toggle-v1"');
    expect(html).toContain('data-testid="track-lock-toggle-sub_1"');
    expect(html).toContain('data-testid="track-lock-toggle-a_bgm"');
    expect(html).toContain('data-testid="ripple-trim-head-btn"');
    expect(html).toContain('data-testid="ripple-trim-tail-btn"');
    expect(html).toContain('data-testid="range-lift-btn"');
    expect(html).toContain('data-testid="range-extract-btn"');
    expect(html).toContain('data-track-locked="true"');
    expect(html).toContain("保護");

    // ロック解除後は A1 BGM も再び編集対象になる
    const afterUnlock = timelineEditingStoreActions.toggleTrackLock("a_bgm");
    expect(isTrackLocked(afterUnlock, "a_bgm")).toBe(false);
    const qAfterUnlock = computeRippleTrimToPlayheadPlan(timeline, 2000, "head", {
      lockedTrackIds: afterUnlock,
    });
    expect(qAfterUnlock.trims.map((t) => t.trackId)).toContain("a_bgm");
  });

  it("シナリオ4: 境界条件・未完成 I/O・全ロック・入力欄/モーダル/他ワークスペース時の誤発火防止（負の検証）", () => {
    const timeline = makeTimeline([
      {
        id: "v1",
        name: "V1 メイン映像",
        kind: "video",
        visible: true,
        muted: false,
        solo: false,
        volumeDb: 0,
        pan: 0,
        clips: [makeClip("c1", 1000, 4000)],
        subtitleCues: [],
      },
    ]);

    // クリップ外・境界 100ms 未満では Q/W は無操作
    expect(computeRippleTrimToPlayheadPlan(timeline, 500, "head").trims).toHaveLength(0);
    expect(computeRippleTrimToPlayheadPlan(timeline, 1000, "head").trims).toHaveLength(0);
    expect(computeRippleTrimToPlayheadPlan(timeline, 4950, "head").trims).toHaveLength(0);
    expect(computeRippleTrimToPlayheadPlan(timeline, 1050, "tail").trims).toHaveLength(0);
    expect(computeRippleTrimToPlayheadPlan(timeline, 5000, "tail").trims).toHaveLength(0);

    // 全トラックロック時も無操作
    expect(
      computeRippleTrimToPlayheadPlan(timeline, 2500, "head", { lockedTrackIds: ["v1"] }).trims,
    ).toHaveLength(0);
    expect(
      computeInOutRangeEditPlan(timeline, { inMs: 1500, outMs: 3500 }, "extract", {
        lockedTrackIds: ["v1"],
      }).affectedCount,
    ).toBe(0);

    // 未完成 I/O（片側のみ・同位置・未設定）は Lift/Extract 無操作
    expect(
      computeInOutRangeEditPlan(timeline, { inMs: null, outMs: null }, "lift").affectedCount,
    ).toBe(0);
    expect(
      computeInOutRangeEditPlan(timeline, { inMs: 1500, outMs: null }, "lift").affectedCount,
    ).toBe(0);
    expect(
      computeInOutRangeEditPlan(timeline, { inMs: 2000, outMs: 2000 }, "extract").affectedCount,
    ).toBe(0);

    // キーボードショートカットの正常発火と誤発火ガード
    const handlers: MultiTrackTimelineShortcutHandlers = {
      playheadMs: 2500,
      rippleDelete: vi.fn(),
      quickAddMarker: vi.fn(),
      selectTrimMode: vi.fn(),
      setInPoint: vi.fn(),
      setOutPoint: vi.fn(),
      clearInOutRange: vi.fn(),
      rippleTrimHead: vi.fn(),
      rippleTrimTail: vi.fn(),
      liftInOutRange: vi.fn(),
      extractInOutRange: vi.fn(),
      jumpToInPoint: vi.fn(),
      jumpToOutPoint: vi.fn(),
    };
    const timelineStudio = {
      workspace: "timeline" as const,
      activeStudioMode: "timeline" as const,
      exportModalOpen: false,
    };

    expect(
      handleMultiTrackTimelineKeyDown(makeKeyEvent({ key: "q" }), timelineStudio, handlers),
    ).toBe(true);
    expect(handlers.rippleTrimHead).toHaveBeenCalledTimes(1);

    expect(
      handleMultiTrackTimelineKeyDown(makeKeyEvent({ key: "w" }), timelineStudio, handlers),
    ).toBe(true);
    expect(handlers.rippleTrimTail).toHaveBeenCalledTimes(1);

    expect(
      handleMultiTrackTimelineKeyDown(makeKeyEvent({ key: ";" }), timelineStudio, handlers),
    ).toBe(true);
    expect(handlers.liftInOutRange).toHaveBeenCalledTimes(1);

    // JIS キーボード (Shift+7 -> ') でも Extract が動作する
    expect(
      handleMultiTrackTimelineKeyDown(
        makeKeyEvent({ key: "'", shiftKey: true }),
        timelineStudio,
        handlers,
      ),
    ).toBe(true);
    expect(handlers.extractInOutRange).toHaveBeenCalledTimes(1);

    expect(
      handleMultiTrackTimelineKeyDown(
        makeKeyEvent({ key: "I", shiftKey: true, code: "KeyI" }),
        timelineStudio,
        handlers,
      ),
    ).toBe(true);
    expect(handlers.jumpToInPoint).toHaveBeenCalledTimes(1);

    expect(
      handleMultiTrackTimelineKeyDown(
        makeKeyEvent({ key: "O", shiftKey: true, code: "KeyO" }),
        timelineStudio,
        handlers,
      ),
    ).toBe(true);
    expect(handlers.jumpToOutPoint).toHaveBeenCalledTimes(1);

    // 誤発火ガード: INPUT フォーカス / モーダル表示中 / Photo ワークスペース / Ctrl 併用
    expect(
      handleMultiTrackTimelineKeyDown(
        makeKeyEvent({ key: "q", target: { tagName: "INPUT" } as unknown as EventTarget }),
        timelineStudio,
        handlers,
      ),
    ).toBe(false);
    expect(
      handleMultiTrackTimelineKeyDown(makeKeyEvent({ key: "w" }), timelineStudio, handlers, {
        modalOpen: true,
      }),
    ).toBe(false);
    expect(
      handleMultiTrackTimelineKeyDown(
        makeKeyEvent({ key: ";" }),
        { workspace: "photo", activeStudioMode: "photo", exportModalOpen: false },
        handlers,
      ),
    ).toBe(false);
    expect(
      handleMultiTrackTimelineKeyDown(
        makeKeyEvent({ key: "q", ctrlKey: true }),
        timelineStudio,
        handlers,
      ),
    ).toBe(false);
    expect(handlers.rippleTrimHead).toHaveBeenCalledTimes(1);
    expect(handlers.rippleTrimTail).toHaveBeenCalledTimes(1);
    expect(handlers.liftInOutRange).toHaveBeenCalledTimes(1);
  });
});
