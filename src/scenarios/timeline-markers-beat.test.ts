import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  createMarkersBeatPanelActions,
  MarkersBeatPanel,
} from "../features/timeline/MarkersBeatPanel";
import {
  addMarker,
  type BeatGridConfig,
  computeBeatGridTicks,
  computeTapTempoBpm,
  createDefaultBeatGridConfig,
  filterMarkers,
  findNextMarker,
  findPrevMarker,
  generateYoutubeChapters,
  MARKER_COLORS,
  moveMarker,
  removeMarker,
  snapTimeToMarkersAndBeats,
  type TimelineMarker,
  updateMarker,
} from "../features/timeline/timelineMarkersBeat";

describe("タイムラインマーカー・BPM ビートグリッド・YouTube チャプター生成 利用者シナリオ (Issue #171)", () => {
  it("シナリオ 1: 色分けマーカーの追加・編集・移動・削除・色/テキスト絞り込みと前後ジャンプが一貫して動作する", () => {
    const totalDurationMs = 180_000;

    // DaVinci Resolve 互換の 8 色パレットがすべて揃っていること
    expect(MARKER_COLORS.map((c) => c.id)).toEqual([
      "blue",
      "cyan",
      "green",
      "yellow",
      "red",
      "pink",
      "purple",
      "orange",
    ]);

    // 1) 時系列順でない位置にマーカーを追加しても常に昇順で保持される
    let markers: TimelineMarker[] = [];
    const r1 = addMarker(
      markers,
      {
        timeMs: 42_000,
        name: "サビ突入",
        note: "カットテンポを上げる",
        color: "red",
        isChapter: true,
      },
      totalDurationMs,
    );
    markers = r1.markers;

    const r2 = addMarker(
      markers,
      { timeMs: 0, name: "イントロ", note: "タイトル表示", color: "blue", isChapter: true },
      totalDurationMs,
    );
    markers = r2.markers;

    const r3 = addMarker(
      markers,
      {
        timeMs: 18_500,
        name: "テロップ確認",
        note: "誤字チェック必須",
        color: "yellow",
        isChapter: false,
      },
      totalDurationMs,
    );
    markers = r3.markers;

    const r4 = addMarker(
      markers,
      {
        timeMs: 95_000,
        name: "アウトロ",
        note: "チャンネル登録導線",
        color: "green",
        isChapter: true,
      },
      totalDurationMs,
    );
    markers = r4.markers;

    expect(markers.map((m) => m.name)).toEqual([
      "イントロ",
      "テロップ確認",
      "サビ突入",
      "アウトロ",
    ]);

    // 2) 編集・移動で位置とメタデータが更新され、時系列順が維持される
    markers = updateMarker(
      markers,
      r3.added.id,
      { color: "orange", note: "フォントサイズも調整", durationMs: 2500 },
      totalDurationMs,
    );
    markers = moveMarker(markers, r3.added.id, 60_000, totalDurationMs);
    expect(markers.map((m) => m.name)).toEqual([
      "イントロ",
      "サビ突入",
      "テロップ確認",
      "アウトロ",
    ]);
    const movedReview = markers.find((m) => m.id === r3.added.id);
    expect(movedReview?.color).toBe("orange");
    expect(movedReview?.durationMs).toBe(2500);

    // 3) 色・検索語・チャプター限定フィルタが正確に絞り込む
    expect(filterMarkers(markers, { colors: ["red", "green"] }).map((m) => m.name)).toEqual([
      "サビ突入",
      "アウトロ",
    ]);
    expect(filterMarkers(markers, { query: "フォント" }).map((m) => m.name)).toEqual([
      "テロップ確認",
    ]);
    expect(filterMarkers(markers, { chaptersOnly: true }).map((m) => m.name)).toEqual([
      "イントロ",
      "サビ突入",
      "アウトロ",
    ]);

    // 4) 前後マーカーへのジャンプ（再生位置がマーカー上にある場合も厳密に前後へ移動）
    expect(findPrevMarker(markers, 0)).toBeNull();
    expect(findNextMarker(markers, 0)?.name).toBe("サビ突入");
    expect(findPrevMarker(markers, 42_000)?.name).toBe("イントロ");
    expect(findNextMarker(markers, 42_000)?.name).toBe("テロップ確認");
    expect(findPrevMarker(markers, 70_000)?.name).toBe("テロップ確認");
    expect(findNextMarker(markers, 95_000)).toBeNull();

    // 5) 削除すると一覧とジャンプ対象から除外される
    markers = removeMarker(markers, r3.added.id);
    expect(markers).toHaveLength(3);
    expect(findNextMarker(markers, 42_000)?.name).toBe("アウトロ");
  });

  it("シナリオ 2: BPM ビートグリッドの強拍/弱拍計算・タップテンポ BPM 算出・マーカー＆拍へのスナップ吸着が正確に機能する", () => {
    const totalDurationMs = 8000;

    // 1) 120 BPM (500ms/拍)・4/4 拍子・オフセット 200ms のビートグリッド
    const beatConfig: BeatGridConfig = {
      enabled: true,
      bpm: 120,
      offsetMs: 200,
      timeSignatureNumerator: 4,
      snapToBeat: true,
      snapThresholdMs: 100,
    };

    const ticks = computeBeatGridTicks(beatConfig, totalDurationMs);
    // 200, 700, 1200, 1700 (bar 0) | 2200, 2700, 3200, 3700 (bar 1) ... 7700 -> 16 ticks
    expect(ticks).toHaveLength(16);
    expect(ticks[0]).toEqual({ timeMs: 200, beatIndex: 0, barIndex: 0, isDownbeat: true });
    expect(ticks[1]).toEqual({ timeMs: 700, beatIndex: 1, barIndex: 0, isDownbeat: false });
    expect(ticks[4]).toEqual({ timeMs: 2200, beatIndex: 0, barIndex: 1, isDownbeat: true });
    expect(ticks[ticks.length - 1]).toEqual({
      timeMs: 7700,
      beatIndex: 3,
      barIndex: 3,
      isDownbeat: false,
    });

    // 3/4 拍子では 3 拍ごとに強拍（isDownbeat）が来る
    const waltzTicks = computeBeatGridTicks(
      { ...beatConfig, offsetMs: 0, timeSignatureNumerator: 3 },
      3000,
    );
    expect(waltzTicks.filter((t) => t.isDownbeat).map((t) => t.timeMs)).toEqual([0, 1500, 3000]);

    // ビートグリッド無効時はティックを返さない
    expect(computeBeatGridTicks({ ...beatConfig, enabled: false }, totalDurationMs)).toEqual([]);

    // 2) タップテンポ BPM 算出: 1タップのみは null、連続タップから BPM を算出、長い休止後は新テンポへ切替
    expect(computeTapTempoBpm([1000])).toBeNull();
    expect(computeTapTempoBpm([0, 500, 1000, 1500])).toBe(120);
    // 468.75ms 間隔 ≈ 128 BPM
    expect(computeTapTempoBpm([0, 469, 938, 1406, 1875])).toBeCloseTo(128, 0);
    // 5 秒空けて 400ms 間隔（150 BPM）で叩き直した場合、古いタップを引きずらない
    expect(computeTapTempoBpm([0, 500, 1000, 6000, 6400, 6800])).toBe(150);
    // 境界クランプ (30..300 BPM)
    expect(computeTapTempoBpm([0, 100, 200])).toBe(300);

    // 3) スナップ吸着: マーカー・強拍・弱拍・圏外・同距離時のマーカー優先
    const markers: TimelineMarker[] = [
      {
        id: "m_drop",
        timeMs: 2200,
        name: "ドロップ開始",
        note: "",
        color: "pink",
        isChapter: true,
      },
      {
        id: "m_cut",
        timeMs: 3000,
        name: "カット点",
        note: "",
        color: "cyan",
        isChapter: false,
      },
    ];

    // 2230ms は 2200ms の強拍とマーカー m_drop が重なる -> マーカー優先
    const snapMarkerTie = snapTimeToMarkersAndBeats(2230, markers, beatConfig, totalDurationMs);
    expect(snapMarkerTie.kind).toBe("marker");
    expect(snapMarkerTie.snappedMs).toBe(2200);
    expect(snapMarkerTie.markerId).toBe("m_drop");
    expect(snapMarkerTie.label).toBe("ドロップ開始");

    // 4160ms は 4200ms の強拍 (bar 2, beat 0) へ吸着
    const snapDownbeat = snapTimeToMarkersAndBeats(4160, markers, beatConfig, totalDurationMs);
    expect(snapDownbeat.kind).toBe("downbeat");
    expect(snapDownbeat.snappedMs).toBe(4200);

    // 1240ms は 1200ms の弱拍 (bar 0, beat 2) へ吸着
    const snapBeat = snapTimeToMarkersAndBeats(1240, markers, beatConfig, totalDurationMs);
    expect(snapBeat.kind).toBe("beat");
    expect(snapBeat.snappedMs).toBe(1200);

    // 1450ms は前後どの拍 (1200/1700) からも 250ms 離れておりしきい値 100ms 外 -> none
    const snapNone = snapTimeToMarkersAndBeats(1450, markers, beatConfig, totalDurationMs);
    expect(snapNone.kind).toBe("none");
    expect(snapNone.snappedMs).toBe(1450);

    // snapToBeat が false のときはビートへ吸着せずマーカーのみ吸着する
    const beatSnapOff = { ...beatConfig, snapToBeat: false };
    expect(snapTimeToMarkersAndBeats(4160, markers, beatSnapOff, totalDurationMs).kind).toBe(
      "none",
    );
    expect(snapTimeToMarkersAndBeats(3050, markers, beatSnapOff, totalDurationMs).kind).toBe(
      "marker",
    );
  });

  it("シナリオ 3: YouTube チャプターの MM:SS / HH:MM:SS 生成と日本語バリデーション警告、および MarkersBeatPanel の対話操作が連動する", () => {
    // 1) 不備のあるマーカー群: 00:00 不足・3件未満・10秒未満間隔をすべて日本語で警告する
    const invalidMarkers: TimelineMarker[] = [
      {
        id: "c1",
        timeMs: 12_000,
        name: "本編開始",
        note: "",
        color: "blue",
        isChapter: true,
      },
      {
        id: "c2",
        timeMs: 18_000,
        name: "要点まとめ",
        note: "",
        color: "green",
        isChapter: true,
      },
    ];
    const invalidResult = generateYoutubeChapters(invalidMarkers, 120_000);
    expect(invalidResult.isValid).toBe(false);
    expect(invalidResult.warnings.some((w) => w.includes("00:00"))).toBe(true);
    expect(invalidResult.warnings.some((w) => w.includes("3 件以上"))).toBe(true);
    expect(invalidResult.warnings.some((w) => w.includes("10 秒以上"))).toBe(true);
    expect(invalidResult.text).toBe("00:12 本編開始\n00:18 要点まとめ");

    // 2) 1 時間未満の準拠チャプター -> MM:SS 形式で警告 0 件
    const shortValidMarkers: TimelineMarker[] = [
      { id: "s1", timeMs: 0, name: "はじめに", note: "", color: "blue", isChapter: true },
      { id: "s2", timeMs: 65_000, name: "機能紹介", note: "", color: "cyan", isChapter: true },
      { id: "s3", timeMs: 185_000, name: "まとめ", note: "", color: "green", isChapter: true },
      {
        id: "s4",
        timeMs: 90_000,
        name: "編集メモ",
        note: "出力除外",
        color: "red",
        isChapter: false,
      },
    ];
    const shortResult = generateYoutubeChapters(shortValidMarkers, 300_000);
    expect(shortResult.isValid).toBe(true);
    expect(shortResult.warnings).toEqual([]);
    expect(shortResult.text).toBe("00:00 はじめに\n01:05 機能紹介\n03:05 まとめ");

    // 3) 1 時間以上の長尺動画 -> 自動で HH:MM:SS 形式へ切り替わる
    const longMarkers: TimelineMarker[] = [
      { id: "l1", timeMs: 0, name: "オープニング", note: "", color: "blue", isChapter: true },
      {
        id: "l2",
        timeMs: 1_800_000,
        name: "前半パート",
        note: "",
        color: "yellow",
        isChapter: true,
      },
      { id: "l3", timeMs: 3_725_000, name: "後半 Q&A", note: "", color: "purple", isChapter: true },
    ];
    const longResult = generateYoutubeChapters(longMarkers, 4_200_000);
    expect(longResult.isValid).toBe(true);
    expect(longResult.text).toBe("00:00:00 オープニング\n00:30:00 前半パート\n01:02:05 後半 Q&A");

    // 4) MarkersBeatPanel の対話ワークフロー検証
    const totalDurationMs = 120_000;
    let currentMarkers: TimelineMarker[] = [];
    let currentBeatConfig = createDefaultBeatGridConfig();
    let currentPlayheadMs = 0;

    const onChangeMarkers = vi.fn((next: TimelineMarker[]) => {
      currentMarkers = next;
    });
    const onChangeBeatConfig = vi.fn((next: BeatGridConfig) => {
      currentBeatConfig = next;
    });
    const onSeekMs = vi.fn((timeMs: number) => {
      currentPlayheadMs = timeMs;
    });

    const getActions = () =>
      createMarkersBeatPanelActions({
        markers: currentMarkers,
        beatConfig: currentBeatConfig,
        playheadMs: currentPlayheadMs,
        totalDurationMs,
        onChangeMarkers,
        onChangeBeatConfig,
        onSeekMs,
      });

    const renderPanel = () =>
      renderToStaticMarkup(
        createElement(MarkersBeatPanel, {
          markers: currentMarkers,
          beatConfig: currentBeatConfig,
          playheadMs: currentPlayheadMs,
          totalDurationMs,
          onChangeMarkers,
          onChangeBeatConfig,
          onSeekMs,
        }),
      );

    // 初期描画: パネル本体・8色ピッカー・BPM設定・YouTubeチャプター警告が表示される
    const initialHtml = renderPanel();
    expect(initialHtml).toContain('data-testid="markers-beat-panel"');
    expect(initialHtml).toContain('data-testid="markers-empty-state"');
    expect(initialHtml).toContain('data-marker-add-color="purple"');
    expect(initialHtml).toContain('data-testid="youtube-chapters-warnings"');

    // 再生位置 0ms / 25s / 60s にチャプターマーカーを順次追加
    const m1 = getActions().addMarkerAtPlayhead({
      name: "オープニング",
      color: "blue",
      isChapter: true,
    });
    currentPlayheadMs = 25_000;
    const m2 = getActions().addMarkerAtPlayhead({
      name: "リズム合わせ実演",
      color: "pink",
      note: "ドラムの立ち上がりに合わせる",
      isChapter: true,
    });
    currentPlayheadMs = 60_000;
    getActions().addMarkerAtPlayhead({
      name: "書き出しとまとめ",
      color: "green",
      isChapter: true,
    });

    expect(currentMarkers).toHaveLength(3);

    // 前マーカーへジャンプすると 25,000ms (m2) へシークされる
    const jumpedPrev = getActions().jumpToPrevMarker();
    expect(jumpedPrev?.id).toBe(m2.id);
    expect(currentPlayheadMs).toBe(25_000);
    expect(onSeekMs).toHaveBeenCalledWith(25_000);

    // ビートグリッドを有効化し、タップテンポで 128 BPM・6/8 拍子へ設定
    getActions().toggleBeatGrid();
    getActions().setTimeSignature(6);
    const tappedBpm = getActions().applyTapTempo([0, 469, 938, 1406, 1875]);
    expect(tappedBpm).toBeCloseTo(128, 0);
    expect(currentBeatConfig.enabled).toBe(true);
    expect(currentBeatConfig.timeSignatureNumerator).toBe(6);

    // 再生位置を 25,040ms にずらしてスナップ実行 -> 25,000ms のマーカー m2 へ吸着
    currentPlayheadMs = 25_040;
    const snapped = getActions().snapPlayhead();
    expect(snapped.kind).toBe("marker");
    expect(snapped.snappedMs).toBe(25_000);
    expect(currentPlayheadMs).toBe(25_000);

    // 更新後 HTML に準拠チャプター一覧と全 3 件のマーカー、ON 状態のビートグリッドが反映される
    const updatedHtml = renderPanel();
    expect(updatedHtml).toContain(`data-marker-id="${m1.id}"`);
    expect(updatedHtml).toContain(`data-marker-id="${m2.id}"`);
    expect(updatedHtml).toContain("準拠 (3件)");
    expect(updatedHtml).toContain("00:00 オープニング");
    expect(updatedHtml).toContain("00:25 リズム合わせ実演");
    expect(updatedHtml).toContain("01:00 書き出しとまとめ");
    expect(updatedHtml).toContain('data-testid="beat-grid-enable-toggle" aria-pressed="true"');
    expect(updatedHtml).toContain('data-time-signature="6/8" aria-pressed="true"');
    expect(updatedHtml).not.toContain('data-testid="youtube-chapters-warnings"');
  });
});
