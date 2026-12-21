import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  createMulticamSwitcherActions,
  MulticamSwitcherPanel,
  resolveMulticamAngleSlotFromKey,
} from "../features/timeline/MulticamSwitcherPanel";
import {
  autoSyncMulticamAngles,
  buildMulticamSegments,
  type CompiledMulticamTimelineClip,
  compileMulticamToTimelineClips,
  DEFAULT_MULTICAM_ANGLE_COLORS,
  estimateAudioSyncOffsetMs,
  type MulticamAngle,
  type MulticamCut,
  type MulticamGroup,
  removeCutPoint,
  replaceSegmentAngle,
  switchAngleAtTime,
} from "../features/timeline/multicamEngine";

function buildSyntheticWaveformEnvelope(
  binCount: number,
  msPerBin: number,
  events: readonly { readonly centerMs: number; readonly widthMs: number; readonly amp: number }[],
  noiseSeed = 0,
): number[] {
  const peaks: number[] = new Array(binCount).fill(0);
  for (let i = 0; i < binCount; i += 1) {
    const tMs = i * msPerBin;
    let value = 0.02;
    for (const ev of events) {
      const dist = (tMs - ev.centerMs) / Math.max(1, ev.widthMs);
      value += ev.amp * Math.exp(-0.5 * dist * dist);
    }
    if (noiseSeed !== 0) {
      const pseudoNoise = Math.sin(i * 12.9898 + noiseSeed * 78.233) * 0.015;
      value += pseudoNoise;
    }
    peaks[i] = Math.max(0, Math.min(1, value));
  }
  return peaks;
}

/**
 * 基準波形に対して収録開始ズレ `offsetMs` を持つカメラ波形を生成する。
 * offsetMs = +400ms の場合、対象カメラは基準より 400ms 遅れて収録開始したため、
 * 対象カメラの時刻 t は基準カメラの時刻 t + 400ms と同じ音声事象を捉える。
 */
function buildOffsetCameraWaveform(
  binCount: number,
  msPerBin: number,
  referenceEvents: readonly {
    readonly centerMs: number;
    readonly widthMs: number;
    readonly amp: number;
  }[],
  offsetMs: number,
  noiseSeed: number,
): number[] {
  const shiftedEvents = referenceEvents.map((ev) => ({
    ...ev,
    centerMs: ev.centerMs - offsetMs,
  }));
  return buildSyntheticWaveformEnvelope(binCount, msPerBin, shiftedEvents, noiseSeed);
}

const STUDIO_CLAP_AND_SPEECH_EVENTS = [
  { centerMs: 800, widthMs: 30, amp: 0.92 }, // カチンコ音
  { centerMs: 1650, widthMs: 120, amp: 0.58 },
  { centerMs: 2400, widthMs: 90, amp: 0.72 },
  { centerMs: 3650, widthMs: 150, amp: 0.65 },
  { centerMs: 4900, widthMs: 70, amp: 0.84 },
] as const;

function createThreeCameraGroupFixture(msPerBin = 10): MulticamGroup {
  const binCount = 600; // 6000ms
  const refPeaks = buildSyntheticWaveformEnvelope(
    binCount,
    msPerBin,
    STUDIO_CLAP_AND_SPEECH_EVENTS,
    1,
  );
  const cam2Peaks = buildOffsetCameraWaveform(
    binCount,
    msPerBin,
    STUDIO_CLAP_AND_SPEECH_EVENTS,
    400,
    2,
  );
  const cam3Peaks = buildOffsetCameraWaveform(
    binCount,
    msPerBin,
    STUDIO_CLAP_AND_SPEECH_EVENTS,
    -250,
    3,
  );

  const angles: MulticamAngle[] = [
    {
      id: "cam1",
      index: 1,
      label: "正面メイン",
      assetId: "asset_cam1",
      assetName: "interview_front.mp4",
      durationMs: 10_000,
      syncOffsetMs: 0,
      audioFollowsVideo: true,
      colorHex: DEFAULT_MULTICAM_ANGLE_COLORS[0],
      waveformPeaks: refPeaks,
    },
    {
      id: "cam2",
      index: 2,
      label: "話し手クローズ",
      assetId: "asset_cam2",
      assetName: "interview_close.mp4",
      durationMs: 10_000,
      syncOffsetMs: 0,
      audioFollowsVideo: true,
      colorHex: DEFAULT_MULTICAM_ANGLE_COLORS[1],
      waveformPeaks: cam2Peaks,
    },
    {
      id: "cam3",
      index: 3,
      label: "手元俯瞰",
      assetId: "asset_cam3",
      assetName: "interview_overhead.mp4",
      durationMs: 10_000,
      syncOffsetMs: 0,
      audioFollowsVideo: true,
      colorHex: DEFAULT_MULTICAM_ANGLE_COLORS[2],
      waveformPeaks: cam3Peaks,
    },
  ];

  return {
    id: "mc_interview_01",
    name: "対談マルチカメラ A",
    angles,
    cuts: [{ id: "mcut_0_cam1", startMs: 0, angleId: "cam1" }],
    audioMode: "follow_video",
    referenceAngleId: "cam1",
  };
}

describe("Issue #214: マルチカメラ音声波形自動同期 & 2×2 ライブ切替カット割りシナリオ", () => {
  it("シナリオ 1: 音声波形の正規化相互相関 (estimateAudioSyncOffsetMs) で +400ms / -250ms のカメラ開始ズレを ±1 ビン以内かつ高信頼度で自動同期できる", () => {
    const msPerBin = 10;
    const binCount = 600;
    const refPeaks = buildSyntheticWaveformEnvelope(
      binCount,
      msPerBin,
      STUDIO_CLAP_AND_SPEECH_EVENTS,
      1,
    );
    const delayedCam2Peaks = buildOffsetCameraWaveform(
      binCount,
      msPerBin,
      STUDIO_CLAP_AND_SPEECH_EVENTS,
      400,
      2,
    );
    const earlyCam3Peaks = buildOffsetCameraWaveform(
      binCount,
      msPerBin,
      STUDIO_CLAP_AND_SPEECH_EVENTS,
      -250,
      3,
    );

    const cam2Sync = estimateAudioSyncOffsetMs(refPeaks, delayedCam2Peaks, msPerBin, 1500);
    expect(Math.abs(cam2Sync.offsetMs - 400)).toBeLessThanOrEqual(msPerBin);
    expect(cam2Sync.confidence).toBeGreaterThan(0.85);

    const cam3Sync = estimateAudioSyncOffsetMs(refPeaks, earlyCam3Peaks, msPerBin, 1500);
    expect(Math.abs(cam3Sync.offsetMs - -250)).toBeLessThanOrEqual(msPerBin);
    expect(cam3Sync.confidence).toBeGreaterThan(0.85);

    // 無音トラックは偽陽性でオフセット推定せず confidence 0 を返す
    const silencePeaks = new Array(binCount).fill(0);
    const silentSync = estimateAudioSyncOffsetMs(refPeaks, silencePeaks, msPerBin, 1500);
    expect(silentSync.offsetMs).toBe(0);
    expect(silentSync.confidence).toBe(0);

    // autoSyncMulticamAngles で全カメラの syncOffsetMs が一括反映される
    const fixture = createThreeCameraGroupFixture(msPerBin);
    const synced = autoSyncMulticamAngles(fixture.angles, msPerBin, {
      referenceAngleId: "cam1",
      maxShiftMs: 1500,
    });
    expect(synced.referenceAngleId).toBe("cam1");
    expect(synced.angles[0].syncOffsetMs).toBe(0);
    expect(Math.abs(synced.angles[1].syncOffsetMs - 400)).toBeLessThanOrEqual(msPerBin);
    expect(Math.abs(synced.angles[2].syncOffsetMs - -250)).toBeLessThanOrEqual(msPerBin);
  });

  it("シナリオ 2: 0ms→Cam1 / 2000ms→Cam2 / 4500ms→Cam3 のカット割りから重なり・隙間ゼロの連続区間と正確な元映像イン／アウトが算出され、区間差し替え・カット削除時に隣接同一アングルが自動統合される", () => {
    const angles: MulticamAngle[] = [
      {
        id: "cam1",
        index: 1,
        label: "正面メイン",
        assetId: "asset_cam1",
        assetName: "front.mp4",
        durationMs: 10_000,
        syncOffsetMs: 0,
        audioFollowsVideo: true,
        colorHex: DEFAULT_MULTICAM_ANGLE_COLORS[0],
      },
      {
        id: "cam2",
        index: 2,
        label: "話し手クローズ",
        assetId: "asset_cam2",
        assetName: "close.mp4",
        durationMs: 10_000,
        syncOffsetMs: 400,
        audioFollowsVideo: true,
        colorHex: DEFAULT_MULTICAM_ANGLE_COLORS[1],
      },
      {
        id: "cam3",
        index: 3,
        label: "手元俯瞰",
        assetId: "asset_cam3",
        assetName: "hand.mp4",
        durationMs: 6500, // 終端クランプも検証する
        syncOffsetMs: -200,
        audioFollowsVideo: true,
        colorHex: DEFAULT_MULTICAM_ANGLE_COLORS[2],
      },
    ];

    const totalDurationMs = 7000;
    let cuts: MulticamCut[] = [];
    cuts = switchAngleAtTime(cuts, 0, "cam1", { totalDurationMs, defaultAngleId: "cam1" });
    cuts = switchAngleAtTime(cuts, 2000, "cam2", { totalDurationMs, defaultAngleId: "cam1" });
    cuts = switchAngleAtTime(cuts, 4500, "cam3", { totalDurationMs, defaultAngleId: "cam1" });

    // 同じアングルへの冗長な切替は重複カットを生まない
    const redundantCheck = switchAngleAtTime(cuts, 3000, "cam2", {
      totalDurationMs,
      defaultAngleId: "cam1",
    });
    expect(redundantCheck).toHaveLength(3);

    const segments = buildMulticamSegments(angles, cuts, totalDurationMs);
    expect(segments).toHaveLength(3);

    // 連続・隙間ゼロ・重なりゼロ・元映像イン/アウト厳密一致（Cam3 終端は durationMs=6500 へ安全クランプ）
    expect(segments[0]).toMatchObject({
      startMs: 0,
      endMs: 2000,
      durationMs: 2000,
      angleId: "cam1",
      angleIndex: 1,
      sourceInMs: 0,
      sourceOutMs: 2000,
      assetId: "asset_cam1",
    });
    expect(segments[1]).toMatchObject({
      startMs: 2000,
      endMs: 4500,
      durationMs: 2500,
      angleId: "cam2",
      angleIndex: 2,
      sourceInMs: 1600,
      sourceOutMs: 4100,
      assetId: "asset_cam2",
    });
    expect(segments[2]).toMatchObject({
      startMs: 4500,
      endMs: 7000,
      durationMs: 2500,
      angleId: "cam3",
      angleIndex: 3,
      sourceInMs: 4700,
      sourceOutMs: 6500,
      assetId: "asset_cam3",
    });

    // 2000ms 区間を Cam3 へ差し替えると、後続 4500ms の Cam3 と自動統合されて 2 区間になる
    const swappedCuts = replaceSegmentAngle(cuts, 2000, "cam3", {
      totalDurationMs,
      defaultAngleId: "cam1",
    });
    expect(swappedCuts).toHaveLength(2);
    const swappedSegments = buildMulticamSegments(angles, swappedCuts, totalDurationMs);
    expect(swappedSegments).toHaveLength(2);
    expect(swappedSegments[0]).toMatchObject({ startMs: 0, endMs: 2000, angleId: "cam1" });
    expect(swappedSegments[1]).toMatchObject({
      startMs: 2000,
      endMs: 7000,
      durationMs: 5000,
      angleId: "cam3",
      sourceInMs: 2200,
      sourceOutMs: 6500,
    });

    // 2000ms のカット点を削除すると全体が隙間なく Cam1 の 1 区間へ戻る
    const afterRemove = removeCutPoint(swappedCuts, swappedCuts[1].id, {
      totalDurationMs,
      defaultAngleId: "cam1",
    });
    expect(afterRemove).toHaveLength(1);
    const singleSegment = buildMulticamSegments(angles, afterRemove, totalDurationMs);
    expect(singleSegment).toHaveLength(1);
    expect(singleSegment[0]).toMatchObject({
      startMs: 0,
      endMs: 7000,
      durationMs: 7000,
      angleId: "cam1",
    });

    // タイムライン配置データ変換（映像追従 vs カメラ1音声固定）
    const groupFollow: MulticamGroup = {
      id: "mc_test",
      name: "検証グループ",
      angles,
      cuts,
      audioMode: "follow_video",
    };
    const followClips = compileMulticamToTimelineClips(groupFollow, totalDurationMs, "v1");
    expect(followClips).toHaveLength(3);
    expect(followClips.every((clip) => clip.trackId === "v1" && !clip.audioMuted)).toBe(true);
    expect(followClips[1]).toMatchObject({
      assetId: "asset_cam2",
      startMs: 2000,
      endMs: 4500,
      sourceInMs: 1600,
      sourceOutMs: 4100,
      audioSourceAngleId: "cam2",
    });

    const groupLockCam1: MulticamGroup = {
      ...groupFollow,
      audioMode: "lock_cam1",
    };
    const lockedClips = compileMulticamToTimelineClips(groupLockCam1, totalDurationMs, "v1");
    expect(lockedClips[0].audioMuted).toBe(false);
    expect(lockedClips[1].audioMuted).toBe(true);
    expect(lockedClips[1].audioSourceAngleId).toBe("cam1");
    expect(lockedClips[1].audioSourceAssetId).toBe("asset_cam1");
    expect(lockedClips[1].audioSourceInMs).toBe(2000);
    expect(lockedClips[1].audioSourceOutMs).toBe(4500);
    expect(lockedClips[2].audioMuted).toBe(true);
    expect(lockedClips[2].audioSourceInMs).toBe(4500);
    expect(lockedClips[2].audioSourceOutMs).toBe(7000);
  });

  it("シナリオ 3: MulticamSwitcherPanel の 2×2 ビューアで波形自動同期・再生位置ごとのアングル切替・区間差し替え・音声モード変更を行い、正確なクリップ列をタイムラインへ確定配置できる", () => {
    const totalDurationMs = 7000;
    let currentGroup = createThreeCameraGroupFixture(10);
    let currentPlayheadMs = 0;

    const onChangeGroup = vi.fn((next: MulticamGroup) => {
      currentGroup = next;
    });
    const onSeekMs = vi.fn((timeMs: number) => {
      currentPlayheadMs = timeMs;
    });
    const onCommitClips = vi.fn(
      (_clips: CompiledMulticamTimelineClip[], _group: MulticamGroup) => {},
    );

    const getActions = () =>
      createMulticamSwitcherActions({
        group: currentGroup,
        playheadMs: currentPlayheadMs,
        totalDurationMs,
        targetTrackId: "v_main",
        waveformMsPerBin: 10,
        onChangeGroup,
        onCommitClips,
      });

    const renderPanelHtml = () =>
      renderToStaticMarkup(
        createElement(MulticamSwitcherPanel, {
          group: currentGroup,
          playheadMs: currentPlayheadMs,
          totalDurationMs,
          targetTrackId: "v_main",
          waveformMsPerBin: 10,
          onChangeGroup,
          onSeekMs,
          onCommitClips,
        }),
      );

    // 1. 初期描画: 2×2 グリッド・Cam1 LIVE タリー・波形自動同期ボタン・音声モード・確定配置ボタンが表示される
    const initialHtml = renderPanelHtml();
    expect(initialHtml).toContain('data-testid="multicam-switcher-panel"');
    expect(initialHtml).toContain('data-testid="multicam-angle-grid"');
    expect(initialHtml).toContain('data-testid="multicam-angle-card-1"');
    expect(initialHtml).toContain('data-active="true"');
    expect(initialHtml).toContain("LIVE CAM 1");
    expect(initialHtml).toContain('data-testid="multicam-angle-empty-4"');
    expect(initialHtml).toContain("波形自動同期");
    expect(initialHtml).toContain("映像に追従");
    expect(initialHtml).toContain("カメラ1の音声を固定");
    expect(initialHtml).toContain("タイムラインへ確定配置");

    // 2. 波形自動同期を実行 -> Cam2 (+400ms), Cam3 (-250ms) に同期され表示にも反映される
    const syncOutcome = getActions().runWaveformAutoSync();
    expect(syncOutcome.estimates.cam2.confidence).toBeGreaterThan(0.85);
    const cam2OffsetAfterSync = currentGroup.angles[1].syncOffsetMs;
    const cam3OffsetAfterSync = currentGroup.angles[2].syncOffsetMs;
    expect(Math.abs(cam2OffsetAfterSync - 400)).toBeLessThanOrEqual(10);
    expect(Math.abs(cam3OffsetAfterSync - -250)).toBeLessThanOrEqual(10);

    // 手動微調整ナッジ (+10ms -> -10ms) も往復正確に動作する
    getActions().nudgeAngleOffset("cam2", 10);
    expect(currentGroup.angles[1].syncOffsetMs).toBe(cam2OffsetAfterSync + 10);
    getActions().nudgeAngleOffset("cam2", -10);
    expect(currentGroup.angles[1].syncOffsetMs).toBe(cam2OffsetAfterSync);

    const afterSyncHtml = renderPanelHtml();
    expect(afterSyncHtml).toContain(`+${cam2OffsetAfterSync}ms`);
    expect(afterSyncHtml).toContain(`${cam3OffsetAfterSync}ms`);

    // 3. 再生位置 2000ms で Cam2 へ切替、4500ms で Cam3 へ切替
    currentPlayheadMs = 2000;
    getActions().switchAngleByIndex(2);
    const at2000Html = renderPanelHtml();
    expect(at2000Html).toContain("LIVE CAM 2");
    expect(at2000Html).toContain("2 区間");

    currentPlayheadMs = 4500;
    getActions().switchAngleByIndex(3);
    const at4500Html = renderPanelHtml();
    expect(at4500Html).toContain("LIVE CAM 3");
    expect(at4500Html).toContain("3 区間");
    expect(at4500Html).toContain('data-testid="multicam-segment-0"');
    expect(at4500Html).toContain('data-testid="multicam-segment-1"');
    expect(at4500Html).toContain('data-testid="multicam-segment-2"');

    // 4. 中央区間 (2000ms) のアングルを Cam1 へ差し替える -> 先頭 Cam1 区間と自動統合されて 2 区間になる
    getActions().swapSegmentAngle(2000, "cam1");
    expect(currentGroup.cuts).toHaveLength(2);
    const afterSwapHtml = renderPanelHtml();
    expect(afterSwapHtml).toContain("2 区間");

    // 5. 音声モードを「カメラ1の音声を固定」へ切替え、タイムラインへ確定配置を実行
    getActions().setAudioMode("lock_cam1");
    expect(currentGroup.audioMode).toBe("lock_cam1");

    const committedClips = getActions().commitToTimeline();
    expect(onCommitClips).toHaveBeenCalledTimes(1);
    expect(committedClips).toHaveLength(2);

    expect(committedClips[0]).toMatchObject({
      trackId: "v_main",
      assetId: "asset_cam1",
      angleId: "cam1",
      angleIndex: 1,
      startMs: 0,
      endMs: 4500,
      durationMs: 4500,
      sourceInMs: 0,
      sourceOutMs: 4500,
      audioMuted: false,
      audioSourceAngleId: "cam1",
    });

    expect(committedClips[1]).toMatchObject({
      trackId: "v_main",
      assetId: "asset_cam3",
      angleId: "cam3",
      angleIndex: 3,
      startMs: 4500,
      endMs: 7000,
      durationMs: 2500,
      sourceInMs: 4500 - cam3OffsetAfterSync,
      sourceOutMs: 7000 - cam3OffsetAfterSync,
      audioMuted: true,
      audioSourceAngleId: "cam1",
      audioSourceAssetId: "asset_cam1",
      audioSourceInMs: 4500,
      audioSourceOutMs: 7000,
    });

    // キーボード 1〜4 ショートカットのキー解決と音声固定状態の描画も検証
    expect(resolveMulticamAngleSlotFromKey("1")).toBe(1);
    expect(resolveMulticamAngleSlotFromKey("2")).toBe(2);
    expect(resolveMulticamAngleSlotFromKey("3")).toBe(3);
    expect(resolveMulticamAngleSlotFromKey("4")).toBe(4);
    expect(resolveMulticamAngleSlotFromKey("5")).toBeNull();

    const finalHtml = renderPanelHtml();
    expect(finalHtml).toContain('data-testid="multicam-audio-lock-cam1" aria-pressed="true"');
    expect(finalHtml).toContain('data-testid="multicam-commit-clips-btn"');
    expect(finalHtml).toContain('data-testid="multicam-delete-cut-btn"');
  });
});
