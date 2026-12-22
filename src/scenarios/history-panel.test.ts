import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HistoryPanel } from "../features/history/HistoryPanel";
import {
  createHistoryStore,
  DEFAULT_MAX_HISTORY_ENTRIES,
  formatHistoryTimestamp,
  type HistoryEntry,
} from "../features/history/historyStore";

interface UnifiedProjectState {
  photoExposure: number;
  photoLayers: string[];
  timelineClips: { id: string; startMs: number; durationMs: number }[];
  subtitleText: string;
  audioGainDb: number;
  cameraYawDeg: number;
}

function createBaseProjectState(): UnifiedProjectState {
  return {
    photoExposure: 0,
    photoLayers: ["背景画像"],
    timelineClips: [{ id: "clip_1", startMs: 0, durationMs: 4000 }],
    subtitleText: "",
    audioGainDb: 0,
    cameraYawDeg: 0,
  };
}

describe("統合 Undo/Redo・ヒストリーパネル 利用者シナリオ (Issue #90)", () => {
  it("シナリオ 1: Photo・Timeline・Audio・3D・AI 操作を統合履歴に記録し、ワークスペースを跨いで正確に Undo / Redo できる", () => {
    let clockMs = new Date(2026, 11, 21, 14, 10, 0).getTime();
    const tick = (deltaMs = 1000) => {
      clockMs += deltaMs;
      return clockMs;
    };

    const baseState = createBaseProjectState();
    const store = createHistoryStore<UnifiedProjectState>({
      now: () => clockMs,
      initialEntry: {
        label: "プロジェクトを開く",
        workspace: "photo",
        summary: "初期状態 (1920x1080)",
        snapshot: baseState,
        timestampMs: clockMs,
      },
    });

    // 1. Photo でレイヤー追加
    const afterPhoto: UnifiedProjectState = {
      ...baseState,
      photoLayers: ["背景画像", "タイトル文字"],
    };
    const ePhoto = store.pushEntry({
      label: "レイヤーを追加",
      workspace: "photo",
      summary: "テキスト: タイトル文字",
      snapshot: afterPhoto,
      timestampMs: tick(2000),
    });

    // 2. Timeline でクリップ分割
    const afterTimeline: UnifiedProjectState = {
      ...afterPhoto,
      timelineClips: [
        { id: "clip_1", startMs: 0, durationMs: 2000 },
        { id: "clip_2", startMs: 2000, durationMs: 2000 },
      ],
    };
    store.pushEntry({
      label: "クリップを分割",
      workspace: "timeline",
      summary: "V1 メイン映像 / 00:02.000",
      snapshot: afterTimeline,
      timestampMs: tick(2000),
    });

    // 3. Audio で BGM 音量を変更
    const afterAudio: UnifiedProjectState = {
      ...afterTimeline,
      audioGainDb: -6,
    };
    store.pushEntry({
      label: "BGM 音量を調整",
      workspace: "audio",
      summary: "A1 BGM: -6.0 dB",
      snapshot: afterAudio,
      timestampMs: tick(2000),
    });

    // 4. 3D でカメラ角度を変更
    const after3D: UnifiedProjectState = {
      ...afterAudio,
      cameraYawDeg: 35,
    };
    store.pushEntry({
      label: "3D カメラを回転",
      workspace: "scene3d",
      summary: "Yaw +35°",
      snapshot: after3D,
      timestampMs: tick(2000),
    });

    // 5. AI エージェントが字幕を追加
    const afterAgent: UnifiedProjectState = {
      ...after3D,
      subtitleText: "AIが自動生成した字幕",
    };
    store.pushEntry({
      label: "字幕を一括配置",
      workspace: "timeline",
      summary: "S1 字幕 (1件)",
      origin: "agent",
      snapshot: afterAgent,
      timestampMs: tick(2000),
    });

    // 元の入力オブジェクトを後から書き換えても履歴スナップショットが汚染されないこと
    afterAgent.photoLayers.push("汚染レイヤー");
    expect(store.getCurrentSnapshot()?.photoLayers).toEqual(["背景画像", "タイトル文字"]);

    const summaryBeforeUndo = store.getUndoStackSummary();
    expect(summaryBeforeUndo.totalCount).toBe(6);
    expect(summaryBeforeUndo.currentIndex).toBe(5);
    expect(summaryBeforeUndo.undoCount).toBe(5);
    expect(summaryBeforeUndo.redoCount).toBe(0);
    expect(summaryBeforeUndo.canUndo).toBe(true);
    expect(summaryBeforeUndo.canRedo).toBe(false);
    expect(summaryBeforeUndo.nextUndoLabel).toBe("字幕を一括配置");
    expect(summaryBeforeUndo.workspaceCounts).toEqual({
      photo: 2,
      timeline: 2,
      audio: 1,
      scene3d: 1,
    });

    // AI 操作を 1 手戻すと字幕だけが消え、3D・Audio・Timeline・Photo の変更は保持される
    const undo1 = store.undo();
    expect(undo1?.label).toBe("3D カメラを回転");
    expect(undo1?.snapshot.subtitleText).toBe("");
    expect(undo1?.snapshot.cameraYawDeg).toBe(35);
    expect(undo1?.snapshot.timelineClips).toHaveLength(2);

    // さらに 3D → Audio → Timeline と順番に戻る（無関係な Photo 編集が先に消えない）
    const undo2 = store.undo();
    expect(undo2?.snapshot.cameraYawDeg).toBe(0);
    expect(undo2?.snapshot.audioGainDb).toBe(-6);

    const undo3 = store.undo();
    expect(undo3?.snapshot.audioGainDb).toBe(0);
    expect(undo3?.snapshot.timelineClips).toHaveLength(2);

    const undo4 = store.undo();
    expect(undo4?.id).toBe(ePhoto.id);
    expect(undo4?.snapshot.timelineClips).toHaveLength(1);
    expect(undo4?.snapshot.photoLayers).toEqual(["背景画像", "タイトル文字"]);

    // 初期状態まで戻すと canUndo は false、canRedo は true
    const undo5 = store.undo();
    expect(undo5?.label).toBe("プロジェクトを開く");
    expect(undo5?.snapshot.photoLayers).toEqual(["背景画像"]);
    expect(store.canUndo()).toBe(false);
    expect(store.undo()).toBeNull();
    expect(store.canRedo()).toBe(true);

    // Redo で順に進み直せる
    const redo1 = store.redo();
    expect(redo1?.label).toBe("レイヤーを追加");
    const redo2 = store.redo();
    expect(redo2?.label).toBe("クリップを分割");
    expect(redo2?.snapshot.timelineClips).toHaveLength(2);
  });

  it("シナリオ 2: 任意の過去/未来時点への直接ジャンプと、中間時点からの新規編集による redo 分岐切り捨て（Photoshop 標準挙動）", () => {
    let clockMs = new Date(2026, 11, 21, 15, 0, 0).getTime();
    const store = createHistoryStore<UnifiedProjectState>({
      now: () => {
        clockMs += 1000;
        return clockMs;
      },
    });

    const base = createBaseProjectState();
    const e0 = store.pushEntry({ label: "初期状態", workspace: "photo", snapshot: base });
    const e1 = store.pushEntry({
      label: "露出を +0.5 に調整",
      workspace: "photo",
      snapshot: { ...base, photoExposure: 0.5 },
    });
    const e2 = store.pushEntry({
      label: "クリップを 1秒移動",
      workspace: "timeline",
      snapshot: {
        ...base,
        photoExposure: 0.5,
        timelineClips: [{ id: "clip_1", startMs: 1000, durationMs: 4000 }],
      },
    });
    const e3 = store.pushEntry({
      label: "字幕を追加",
      workspace: "timeline",
      snapshot: {
        ...base,
        photoExposure: 0.5,
        timelineClips: [{ id: "clip_1", startMs: 1000, durationMs: 4000 }],
        subtitleText: "旧案の字幕",
      },
    });
    const e4 = store.pushEntry({
      label: "BGM を -10dB に変更",
      workspace: "audio",
      snapshot: {
        ...base,
        photoExposure: 0.5,
        timelineClips: [{ id: "clip_1", startMs: 1000, durationMs: 4000 }],
        subtitleText: "旧案の字幕",
        audioGainDb: -10,
      },
    });

    // 最新 (e4) から一気に 3 手前の e1 へジャンプ（未来履歴 e2, e3, e4 は保持される）
    const jumpedPast = store.jumpToEntry(e1.id);
    expect(jumpedPast?.id).toBe(e1.id);
    expect(jumpedPast?.snapshot.photoExposure).toBe(0.5);
    expect(jumpedPast?.snapshot.timelineClips[0].startMs).toBe(0);
    expect(store.getUndoStackSummary().redoCount).toBe(3);

    // 未来の e3 へも直接ジャンプできる
    const jumpedFuture = store.jumpToEntry(e3.id);
    expect(jumpedFuture?.id).toBe(e3.id);
    expect(jumpedFuture?.snapshot.subtitleText).toBe("旧案の字幕");
    expect(store.getUndoStackSummary().redoCount).toBe(1);

    // 存在しない ID へのジャンプは null を返し状態を変えない
    expect(store.jumpToEntry("hist_missing")).toBeNull();
    expect(store.getCurrentEntry()?.id).toBe(e3.id);

    // e2 へ戻った状態で新規編集を行うと、旧未来分岐 (e3, e4) が切り捨てられる
    store.jumpToEntry(e2.id);
    const branchEntry = store.pushEntry({
      label: "新案の字幕を配置",
      workspace: "timeline",
      summary: "S1 字幕 (新案)",
      snapshot: {
        ...base,
        photoExposure: 0.5,
        timelineClips: [{ id: "clip_1", startMs: 1000, durationMs: 4000 }],
        subtitleText: "採用された新案の字幕",
      },
    });

    const summary = store.getUndoStackSummary();
    expect(summary.totalCount).toBe(4);
    expect(summary.redoCount).toBe(0);
    expect(summary.canRedo).toBe(false);
    expect(summary.currentEntryId).toBe(branchEntry.id);

    const remainingIds = store.getState().entries.map((entry) => entry.id);
    expect(remainingIds).toEqual([e0.id, e1.id, e2.id, branchEntry.id]);
    expect(remainingIds).not.toContain(e3.id);
    expect(remainingIds).not.toContain(e4.id);
  });

  it("シナリオ 3: 連続スライダードラッグの自動合体（coalesceKey）とリングバッファ上限 100 件の動作", () => {
    const store = createHistoryStore<UnifiedProjectState>({
      coalesceWindowMs: 800,
    });
    const base = createBaseProjectState();

    store.pushEntry({
      label: "初期状態",
      workspace: "photo",
      snapshot: base,
      timestampMs: 1000,
    });

    // 同一ラベル＋同一 coalesceKey の連続スライダードラッグ（800ms 以内）は 1 手に合体される
    const firstDrag = store.pushEntry({
      label: "露出を調整",
      workspace: "photo",
      summary: "露出 +0.2 EV",
      coalesceKey: "photo:master:exposure",
      snapshot: { ...base, photoExposure: 0.2 },
      timestampMs: 2000,
    });
    store.pushEntry({
      label: "露出を調整",
      workspace: "photo",
      summary: "露出 +0.6 EV",
      coalesceKey: "photo:master:exposure",
      snapshot: { ...base, photoExposure: 0.6 },
      timestampMs: 2250,
    });
    const mergedDrag = store.pushEntry({
      label: "露出を調整",
      workspace: "photo",
      summary: "露出 +1.2 EV",
      coalesceKey: "photo:master:exposure",
      snapshot: { ...base, photoExposure: 1.2 },
      timestampMs: 2550,
    });

    expect(mergedDrag.id).toBe(firstDrag.id);
    expect(mergedDrag.coalescedCount).toBe(3);
    expect(mergedDrag.snapshot.photoExposure).toBe(1.2);
    expect(mergedDrag.summary).toBe("露出 +1.2 EV");
    expect(store.getState().entries).toHaveLength(2);

    // 間隔（800ms）を超えた後の再ドラッグは別エントリとして記録される
    const secondDrag = store.pushEntry({
      label: "露出を調整",
      workspace: "photo",
      summary: "露出 +1.8 EV",
      coalesceKey: "photo:master:exposure",
      snapshot: { ...base, photoExposure: 1.8 },
      timestampMs: 4000,
    });
    expect(secondDrag.id).not.toBe(firstDrag.id);
    expect(secondDrag.coalescedCount).toBe(1);
    expect(store.getState().entries).toHaveLength(3);

    // 異なる coalesceKey の操作は間隔内でも合体しない
    store.pushEntry({
      label: "音量を調整",
      workspace: "audio",
      summary: "-3.0 dB",
      coalesceKey: "audio:bgm:gain",
      snapshot: { ...base, photoExposure: 1.8, audioGainDb: -3 },
      timestampMs: 4100,
    });
    expect(store.getState().entries).toHaveLength(4);

    // リングバッファ上限（既定 100 件）を超える操作を積んでも最新 100 件のみ保持される
    const ringStore = createHistoryStore<{ step: number }>();
    expect(ringStore.getState().maxEntries).toBe(DEFAULT_MAX_HISTORY_ENTRIES);

    for (let step = 1; step <= 125; step += 1) {
      ringStore.pushEntry({
        label: `操作 #${step}`,
        workspace: step % 2 === 0 ? "timeline" : "photo",
        snapshot: { step },
        timestampMs: 10_000 + step * 100,
      });
    }

    const ringSummary = ringStore.getUndoStackSummary();
    expect(ringSummary.totalCount).toBe(100);
    expect(ringSummary.currentIndex).toBe(99);
    expect(ringSummary.undoCount).toBe(99);
    expect(ringStore.getState().entries[0].label).toBe("操作 #26");
    expect(ringStore.getCurrentSnapshot()?.step).toBe(125);

    // 99 回 Undo すると最古の保持エントリ（操作 #26）に到達する
    let lastUndo: HistoryEntry<{ step: number }> | null = null;
    for (let i = 0; i < 99; i += 1) {
      lastUndo = ringStore.undo();
    }
    expect(lastUndo?.snapshot.step).toBe(26);
    expect(ringStore.canUndo()).toBe(false);
  });

  it("シナリオ 4: 名前付きスナップショットの作成・保護（履歴上限超過やクリア後も保持）・復元・削除", () => {
    let clockMs = new Date(2026, 11, 21, 16, 30, 0).getTime();
    const store = createHistoryStore<UnifiedProjectState>({
      maxEntries: 5,
      now: () => {
        clockMs += 1000;
        return clockMs;
      },
    });

    const base = createBaseProjectState();
    store.pushEntry({ label: "初期状態", workspace: "photo", snapshot: base });
    store.pushEntry({
      label: "カラーベース確定",
      workspace: "photo",
      summary: "露出 +0.4 EV",
      snapshot: { ...base, photoExposure: 0.4, photoLayers: ["背景画像", "色調補正"] },
    });

    const checkpoint = store.createNamedSnapshot("色調補正ベース案");
    expect(checkpoint).not.toBeNull();
    expect(checkpoint?.name).toBe("色調補正ベース案");
    expect(checkpoint?.snapshot.photoExposure).toBe(0.4);

    // リングバッファ上限を超える多数の実験編集を行う
    for (let i = 1; i <= 8; i += 1) {
      store.pushEntry({
        label: `実験編集 ${i}`,
        workspace: "timeline",
        snapshot: { ...base, photoExposure: i, subtitleText: `実験 ${i}` },
      });
    }
    expect(store.getState().entries).toHaveLength(5);
    expect(store.getState().snapshots).toHaveLength(1);

    // 履歴クリア後も名前付きスナップショットは保持され、ワンクリックで復元できる
    store.clearHistory({ keepSnapshots: true });
    expect(store.getState().entries).toHaveLength(0);
    expect(store.getState().snapshots).toHaveLength(1);

    const restored = store.restoreSnapshot(checkpoint?.id ?? "");
    expect(restored).not.toBeNull();
    expect(restored?.label).toBe("スナップショット復元: 色調補正ベース案");
    expect(restored?.snapshot.photoExposure).toBe(0.4);
    expect(restored?.snapshot.photoLayers).toEqual(["背景画像", "色調補正"]);
    expect(store.getState().activeSnapshotId).toBe(checkpoint?.id);

    // スナップショットの改名と削除
    const renamed = store.renameNamedSnapshot(checkpoint?.id ?? "", "採用カラー基準");
    expect(renamed?.name).toBe("採用カラー基準");
    expect(store.deleteNamedSnapshot(checkpoint?.id ?? "")).toBe(true);
    expect(store.getState().snapshots).toHaveLength(0);
    expect(store.getState().activeSnapshotId).toBeNull();
  });

  it("シナリオ 5: HistoryPanel の SSR 実描画でスナップショット・ワークスペースバッジ・現在位置ハイライト・未来履歴の半透明表示・Undo/Redo ヒントを確認できる", () => {
    const t0 = new Date(2026, 11, 21, 9, 5, 10).getTime();
    const store = createHistoryStore<UnifiedProjectState>({
      now: () => t0,
    });
    const base = createBaseProjectState();

    const e0 = store.pushEntry({
      label: "プロジェクトを開く",
      workspace: "photo",
      summary: "初期キャンバス",
      snapshot: base,
      timestampMs: t0,
    });
    const e1 = store.pushEntry({
      label: "露出を調整",
      workspace: "photo",
      summary: "露出 +0.8 EV",
      coalesceKey: "exposure",
      snapshot: { ...base, photoExposure: 0.8 },
      timestampMs: t0 + 1000,
    });
    store.pushEntry({
      label: "露出を調整",
      workspace: "photo",
      summary: "露出 +1.1 EV",
      coalesceKey: "exposure",
      snapshot: { ...base, photoExposure: 1.1 },
      timestampMs: t0 + 1300,
    });
    const snap = store.createNamedSnapshot("色味確定版", { timestampMs: t0 + 2000 });
    const e2 = store.pushEntry({
      label: "クリップを分割",
      workspace: "timeline",
      summary: "V1 メイン映像",
      snapshot: { ...base, photoExposure: 1.1 },
      timestampMs: t0 + 3000,
    });
    const e3 = store.pushEntry({
      label: "BGM 音量を調整",
      workspace: "audio",
      summary: "-6.0 dB",
      snapshot: { ...base, photoExposure: 1.1, audioGainDb: -6 },
      timestampMs: t0 + 4000,
    });
    const e4 = store.pushEntry({
      label: "3D カメラを回転",
      workspace: "scene3d",
      summary: "Yaw +25°",
      origin: "agent",
      snapshot: { ...base, photoExposure: 1.1, audioGainDb: -6, cameraYawDeg: 25 },
      timestampMs: t0 + 5000,
    });

    // e2（3手目）へ戻し、過去 (e0, e1) ・現在 (e2) ・未来 (e3, e4) が混在する状態を描画する
    store.jumpToEntry(e2.id);

    const html = renderToStaticMarkup(
      createElement(HistoryPanel<UnifiedProjectState>, {
        store,
        shortcutPlatform: "mac",
      }),
    );

    // パネル骨格・ヘッダー（Undo/Redo ショートカットヒント・ステップ数・クリア）
    expect(html).toContain('data-testid="history-panel"');
    expect(html).toContain('data-testid="history-undo-button"');
    expect(html).toContain('data-testid="history-redo-button"');
    expect(html).toContain('data-testid="history-clear-button"');
    expect(html).toContain('data-testid="history-step-counter"');
    expect(html).toContain("⌘Z");
    expect(html).toContain("⇧⌘Z");
    expect(html).toContain("3/5");

    // 名前付きスナップショット一覧
    expect(html).toContain('data-testid="history-snapshots-section"');
    expect(html).toContain(`data-snapshot-id="${snap?.id}"`);
    expect(html).toContain("色味確定版");

    // 4 ワークスペースバッジ・AI バッジ・合体回数・時刻表示
    expect(html).toContain('data-workspace-badge="photo"');
    expect(html).toContain('data-workspace-badge="timeline"');
    expect(html).toContain('data-workspace-badge="audio"');
    expect(html).toContain('data-workspace-badge="scene3d"');
    expect(html).toContain('data-history-origin="agent"');
    expect(html).toContain('data-coalesced-count="2"');
    expect(html).toContain(formatHistoryTimestamp(t0));

    // 過去・現在・未来の各状態属性と高コントラストな斜体区別表示（Issue #625 で opacity-45 低コントラスト減光を廃止）
    expect(html).toContain(`data-history-entry-id="${e0.id}" data-history-status="past"`);
    expect(html).toContain(`data-history-entry-id="${e1.id}" data-history-status="past"`);
    expect(html).toContain(
      `data-history-entry-id="${e2.id}" data-history-status="current" data-history-workspace="timeline" aria-current="step"`,
    );
    expect(html).toContain(`data-history-entry-id="${e3.id}" data-history-status="future"`);
    expect(html).toContain(`data-history-entry-id="${e4.id}" data-history-status="future"`);
    expect(html).not.toContain("opacity-45");
    expect(html).toContain("italic");

    // 空状態でも安全に描画され、案内文と無効ボタンが表示される
    const emptyStore = createHistoryStore<UnifiedProjectState>();
    const emptyHtml = renderToStaticMarkup(
      createElement(HistoryPanel<UnifiedProjectState>, {
        store: emptyStore,
        shortcutPlatform: "win",
      }),
    );
    expect(emptyHtml).toContain("操作履歴はまだありません");
    expect(emptyHtml).toContain("Ctrl+Z");
    expect(emptyHtml).toContain("Ctrl+Y");
    expect(emptyHtml).toContain("0/0");
  });
});
