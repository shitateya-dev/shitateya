import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { HistoryPanel } from "../features/history/HistoryPanel";
import {
  computeSnapshotDiffSummary,
  type ProjectSnapshotPayload,
  type ProjectSnapshotRecord,
  type StorageLike,
} from "../features/history/snapshotCompareEngine";
import {
  type CompareSlotId,
  createSnapshotCompareStore,
} from "../features/history/snapshotCompareStore";

function createMemoryStorage(maxChars?: number): StorageLike & { dump(): Map<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (maxChars !== undefined && value.length > maxChars) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
    dump() {
      return new Map(map);
    },
  };
}

function buildDemoPayload(params: {
  layers: string[];
  clips: { id: string; startMs: number; durationMs: number }[];
  subtitles: { id: string; startMs: number; endMs: number; text: string }[];
  width: number;
  height: number;
  totalDurationMs: number;
  exposure: number;
  temperature: number;
  mediaCount?: number;
  previewDataUrl?: string;
}): ProjectSnapshotPayload {
  return {
    studioMode: "photo",
    canvasWidth: params.width,
    canvasHeight: params.height,
    fps: 30,
    masterAdjustment: {
      exposure: params.exposure,
      temperature: params.temperature,
      contrast: 0.1,
    },
    projectSnapshot: {
      id: "proj_402",
      name: "シネマ作品",
      revision: 1,
      canvas: { width: params.width, height: params.height, fps: 30 },
      masterAdjustment: {
        exposure: params.exposure,
        temperature: params.temperature,
        contrast: 0.1,
      },
      layers: params.layers.map((name, idx) => ({
        id: `layer_${idx + 1}`,
        name,
        visible: true,
        opacity: 1,
      })),
      mediaPool: Array.from({ length: params.mediaCount ?? 2 }, (_, idx) => ({
        id: `media_${idx + 1}`,
        name: `素材 ${idx + 1}`,
        previewDataUrl: params.previewDataUrl ?? "",
      })),
    },
    timeline: {
      projectId: "proj_402",
      width: params.width,
      height: params.height,
      fps: 30,
      totalDurationMs: params.totalDurationMs,
      tracks: [
        {
          id: "track_v1",
          name: "V1 メイン映像",
          kind: "video",
          clips: params.clips,
          subtitleCues: [],
        },
        {
          id: "track_s1",
          name: "S1 字幕",
          kind: "subtitle",
          clips: [],
          subtitleCues: params.subtitles,
        },
      ],
    },
  };
}

describe("スナップショット保存・A/B バージョン比較 利用者シナリオ (Issue #402)", () => {
  it("シナリオ 1: 初期案と暖色シネマ案を保存し、ストア再読み込み（リロード）後も両方が完全に保持される", () => {
    const storage = createMemoryStorage();
    let tickMs = new Date(2026, 11, 22, 14, 30, 0).getTime();
    const nextDate = () => {
      tickMs += 60_000;
      return new Date(tickMs);
    };

    const store = createSnapshotCompareStore({
      projectId: "proj_402",
      storage,
      now: nextDate,
    });

    const initialPayload = buildDemoPayload({
      layers: ["背景画像", "ベース補正"],
      clips: [
        { id: "c1", startMs: 0, durationMs: 4000 },
        { id: "c2", startMs: 4000, durationMs: 4000 },
      ],
      subtitles: [{ id: "s1", startMs: 500, endMs: 2500, text: "導入テロップ" }],
      width: 1920,
      height: 1080,
      totalDurationMs: 8000,
      exposure: 0,
      temperature: 0,
    });

    const snapA = store.captureSnapshot("初期案", "色調変更前の基準状態", "photo", initialPayload);
    expect(snapA.name).toBe("初期案");
    expect(snapA.note).toBe("色調変更前の基準状態");
    expect(snapA.summary).toEqual({
      layerCount: 2,
      clipCount: 2,
      trackCount: 2,
      subtitleCueCount: 1,
      mediaAssetCount: 2,
      durationMs: 8000,
      resolutionLabel: "1920×1080",
    });

    // 制作者がレイヤー・クリップ・字幕を追加し暖色シネマ調に編集して案Bを保存
    const warmCinemaPayload = buildDemoPayload({
      layers: ["背景画像", "ベース補正", "暖色グレーディング", "シネマ黒帯"],
      clips: [
        { id: "c1", startMs: 0, durationMs: 4000 },
        { id: "c2", startMs: 4000, durationMs: 4000 },
        { id: "c3", startMs: 8000, durationMs: 4500 },
      ],
      subtitles: [
        { id: "s1", startMs: 500, endMs: 2500, text: "導入テロップ" },
        { id: "s2", startMs: 3000, endMs: 6500, text: "本編ナレーション" },
        { id: "s3", startMs: 8500, endMs: 11500, text: "エンディング案内" },
      ],
      width: 1920,
      height: 1080,
      totalDurationMs: 12500,
      exposure: 0.45,
      temperature: 22,
      mediaCount: 3,
    });

    const snapB = store.captureSnapshot(
      "暖色シネマ案",
      "温度+22・字幕3件追加",
      "timeline",
      warmCinemaPayload,
    );
    store.setCompareSlotA(snapA.id);
    store.setCompareSlotB(snapB.id);

    // リロード相当：同じ storage と projectId で新規ストアを作成し復元確認
    const reloadedStore = createSnapshotCompareStore({
      projectId: "proj_402",
      storage,
      now: nextDate,
    });
    const reloadedState = reloadedStore.getState();

    expect(reloadedState.snapshots).toHaveLength(2);
    expect(reloadedState.snapshots.map((item) => item.name)).toEqual(["暖色シネマ案", "初期案"]);
    expect(reloadedState.slotAId).toBe(snapA.id);
    expect(reloadedState.slotBId).toBe(snapB.id);

    const reloadedA = reloadedStore.getSnapshotById(snapA.id);
    const reloadedB = reloadedStore.getSnapshotById(snapB.id);
    expect(reloadedA?.note).toBe("色調変更前の基準状態");
    expect(reloadedA?.summary.layerCount).toBe(2);
    expect(reloadedB?.summary.layerCount).toBe(4);
    expect(reloadedB?.summary.clipCount).toBe(3);
    expect(reloadedB?.summary.subtitleCueCount).toBe(3);
    expect(reloadedB?.payload.masterAdjustment?.temperature).toBe(22);

    // 別プロジェクト ID のストアとは分離されている
    const otherProjectStore = createSnapshotCompareStore({
      projectId: "proj_other",
      storage,
    });
    expect(otherProjectStore.getState().snapshots).toHaveLength(0);
  });

  it("シナリオ 2: computeSnapshotDiffSummary がレイヤー・クリップ・字幕・総尺・解像度の日本語差分を正確に返す", () => {
    const storage = createMemoryStorage();
    const store = createSnapshotCompareStore({ projectId: "proj_diff", storage });

    const snapA = store.captureSnapshot(
      "横型初期案",
      "",
      "photo",
      buildDemoPayload({
        layers: ["背景", "ロゴ"],
        clips: [
          { id: "c1", startMs: 0, durationMs: 3000 },
          { id: "c2", startMs: 3000, durationMs: 2500 },
          { id: "c3", startMs: 5500, durationMs: 2500 },
        ],
        subtitles: [{ id: "s1", startMs: 0, endMs: 2000, text: "A" }],
        width: 1920,
        height: 1080,
        totalDurationMs: 8000,
        exposure: 0,
        temperature: 0,
      }),
    );

    const snapB = store.captureSnapshot(
      "縦型SNS版",
      "",
      "timeline",
      buildDemoPayload({
        layers: ["背景", "ロゴ", "カラーLUT", "タイトル"],
        clips: [
          { id: "c1", startMs: 0, durationMs: 2500 },
          { id: "c2", startMs: 2500, durationMs: 2500 },
          { id: "c3", startMs: 5000, durationMs: 2500 },
          { id: "c4", startMs: 7500, durationMs: 2500 },
          { id: "c5", startMs: 10000, durationMs: 2500 },
        ],
        subtitles: [
          { id: "s1", startMs: 0, endMs: 2000, text: "A" },
          { id: "s2", startMs: 2500, endMs: 5000, text: "B" },
          { id: "s3", startMs: 5500, endMs: 8000, text: "C" },
          { id: "s4", startMs: 8500, endMs: 12000, text: "D" },
        ],
        width: 1080,
        height: 1920,
        totalDurationMs: 12500,
        exposure: 0.3,
        temperature: 15,
      }),
    );

    const bullets = computeSnapshotDiffSummary(snapA, snapB);
    expect(bullets).toEqual([
      "レイヤー数: 2 → 4 (+2)",
      "クリップ数: 3 → 5 (+2)",
      "字幕数: 1 → 4 (+3)",
      "総尺: 8.0秒 → 12.5秒",
      "解像度: 1920×1080 → 1080×1920",
    ]);

    // 構成数値が同一のスナップショット比較時は細部調整のみの文言を返す
    const snapFineTuned = store.captureSnapshot(
      "露出微調整版",
      "",
      "photo",
      buildDemoPayload({
        layers: ["背景", "ロゴ"],
        clips: [
          { id: "c1", startMs: 0, durationMs: 3000 },
          { id: "c2", startMs: 3000, durationMs: 2500 },
          { id: "c3", startMs: 5500, durationMs: 2500 },
        ],
        subtitles: [{ id: "s1", startMs: 0, endMs: 2000, text: "A" }],
        width: 1920,
        height: 1080,
        totalDurationMs: 8000,
        exposure: 0.15,
        temperature: -4,
      }),
    );
    expect(computeSnapshotDiffSummary(snapA, snapFineTuned)).toEqual([
      "構成数値に差分なし（細部調整のみ）",
    ]);
  });

  it("シナリオ 3: 案A/案Bのピン留めと A↔B 切替が確定的に往復し、復元後のライブ状態改変が保存済みスナップショットを汚染しない", () => {
    const storage = createMemoryStorage();
    const store = createSnapshotCompareStore({ projectId: "proj_ab", storage });

    const payloadA = buildDemoPayload({
      layers: ["背景"],
      clips: [{ id: "c1", startMs: 0, durationMs: 5000 }],
      subtitles: [],
      width: 1920,
      height: 1080,
      totalDurationMs: 5000,
      exposure: -0.2,
      temperature: -10,
    });
    const payloadB = buildDemoPayload({
      layers: ["背景", "暖色フィルタ", "タイトル"],
      clips: [
        { id: "c1", startMs: 0, durationMs: 5000 },
        { id: "c2", startMs: 5000, durationMs: 5000 },
      ],
      subtitles: [{ id: "s1", startMs: 1000, endMs: 4000, text: "暖色案" }],
      width: 1920,
      height: 1080,
      totalDurationMs: 10000,
      exposure: 0.8,
      temperature: 28,
    });

    const snapA = store.captureSnapshot("クール案A", "寒色系", "photo", payloadA);
    const snapB = store.captureSnapshot("暖色案B", "暖色系", "photo", payloadB);

    // 入力オブジェクトを後から書き換えても保存済みスナップショットは不変
    (payloadA.masterAdjustment as Record<string, unknown>).exposure = 99;
    expect(store.getSnapshotById(snapA.id)?.payload.masterAdjustment?.exposure).toBe(-0.2);

    store.setCompareSlotA(snapA.id);
    store.setCompareSlotB(snapB.id);

    const onRestore = vi.fn((_record: ProjectSnapshotRecord, _slot: CompareSlotId) => {});

    // 1回目の切替 → 案A
    const toggle1 = store.toggleActiveCompareSlot();
    expect(toggle1?.slot).toBe("A");
    expect(toggle1?.snapshot.id).toBe(snapA.id);
    expect(toggle1?.snapshot.payload.masterAdjustment?.exposure).toBe(-0.2);
    if (toggle1) {
      onRestore(toggle1.snapshot, toggle1.slot);
      // 復元後のライブ状態オブジェクトを破壊的に改変しても保存済みスナップショットAは汚染されない
      (toggle1.snapshot.payload.masterAdjustment as Record<string, unknown>).exposure = 42;
      const projLayers = (toggle1.snapshot.payload.projectSnapshot as { layers: unknown[] }).layers;
      projLayers.push({ id: "corrupt", name: "汚染レイヤー" });
    }

    // 2回目の切替 → 案B
    const toggle2 = store.toggleActiveCompareSlot();
    expect(toggle2?.slot).toBe("B");
    expect(toggle2?.snapshot.id).toBe(snapB.id);
    expect(toggle2?.snapshot.payload.masterAdjustment?.exposure).toBe(0.8);
    if (toggle2) {
      onRestore(toggle2.snapshot, toggle2.slot);
    }

    // 3回目の切替 → 再び案A（一切汚染されていない元の値）
    const toggle3 = store.toggleActiveCompareSlot();
    expect(toggle3?.slot).toBe("A");
    expect(toggle3?.snapshot.payload.masterAdjustment?.exposure).toBe(-0.2);
    expect(
      (toggle3?.snapshot.payload.projectSnapshot as { layers?: unknown[] } | undefined)?.layers,
    ).toHaveLength(1);
    expect(onRestore).toHaveBeenCalledTimes(2);

    // localStorage 容量制限（QuotaExceededError）でもクラッシュせず自動で圧縮・保護保存する
    const tinyStorage = createMemoryStorage(4000);
    const quotaStore = createSnapshotCompareStore({
      projectId: "proj_quota",
      storage: tinyStorage,
    });
    const hugeInlineUrl = `data:image/png;base64,${"A".repeat(20_000)}`;
    const saved = quotaStore.captureSnapshot(
      "大容量プレビュー付き案",
      "容量ガード確認",
      "photo",
      buildDemoPayload({
        layers: ["背景"],
        clips: [],
        subtitles: [],
        width: 1920,
        height: 1080,
        totalDurationMs: 0,
        exposure: 0.5,
        temperature: 5,
        previewDataUrl: hugeInlineUrl,
      }),
    );
    expect(saved.name).toBe("大容量プレビュー付き案");
    expect(quotaStore.getState().snapshots).toHaveLength(1);
    expect(quotaStore.getState().storageWarning).not.toBeNull();
  });

  it("シナリオ 4: 名前変更・メモ更新・削除で状態と A/B ピンが孤立 ID なく整合的に更新される", () => {
    const storage = createMemoryStorage();
    const store = createSnapshotCompareStore({ projectId: "proj_crud", storage });

    const snap1 = store.captureSnapshot(
      "下書き1",
      "初期メモ",
      "photo",
      buildDemoPayload({
        layers: ["背景"],
        clips: [],
        subtitles: [],
        width: 1920,
        height: 1080,
        totalDurationMs: 0,
        exposure: 0,
        temperature: 0,
      }),
    );
    const snap2 = store.captureSnapshot(
      "下書き2",
      "比較メモ",
      "timeline",
      buildDemoPayload({
        layers: ["背景", "文字"],
        clips: [{ id: "c1", startMs: 0, durationMs: 3000 }],
        subtitles: [],
        width: 1920,
        height: 1080,
        totalDurationMs: 3000,
        exposure: 0.4,
        temperature: 10,
      }),
    );

    store.setCompareSlotA(snap1.id);
    store.setCompareSlotB(snap2.id);
    store.toggleActiveCompareSlot(); // activeSlot = "A", lastRestored = snap1.id

    // 名前とメモを更新（空文字は拒否して破壊しない）
    expect(store.renameSnapshot(snap1.id, "   ")).toBeNull();
    const renamed = store.renameSnapshot(snap1.id, "クライアント提出案A", "承認待ち・最終調整");
    expect(renamed?.name).toBe("クライアント提出案A");
    expect(renamed?.note).toBe("承認待ち・最終調整");

    // 案A を削除 → slotAId / activeSlot / lastRestoredSnapshotId がクリーンに null になり孤立 ID が残らない
    expect(store.deleteSnapshot(snap1.id)).toBe(true);
    expect(store.deleteSnapshot("psnap_missing")).toBe(false);

    const afterDelete = store.getState();
    expect(afterDelete.snapshots).toHaveLength(1);
    expect(afterDelete.slotAId).toBeNull();
    expect(afterDelete.slotBId).toBe(snap2.id);
    expect(afterDelete.activeSlot).toBeNull();
    expect(afterDelete.lastRestoredSnapshotId).toBeNull();

    // 案B だけ残っている状態で切替すると安全に案Bを復元し、削除後は null を返す
    const onlyB = store.toggleActiveCompareSlot();
    expect(onlyB?.slot).toBe("B");
    expect(onlyB?.snapshot.id).toBe(snap2.id);

    expect(store.deleteSnapshot(snap2.id)).toBe(true);
    expect(store.getState().snapshots).toHaveLength(0);
    expect(store.getState().slotBId).toBeNull();
    expect(store.getState().activeSlot).toBeNull();
    expect(store.toggleActiveCompareSlot()).toBeNull();
  });

  it("シナリオ 5: HistoryPanel のスナップショット・A/B比較タブ描画で保存フォーム・A/B比較バー・差分サマリー・一覧カードが揃う", () => {
    const storage = createMemoryStorage();
    const compareStore = createSnapshotCompareStore({ projectId: "proj_ssr", storage });

    const a = compareStore.captureSnapshot(
      "初期案",
      "色調変更前",
      "photo",
      buildDemoPayload({
        layers: ["背景", "ロゴ"],
        clips: [{ id: "c1", startMs: 0, durationMs: 4000 }],
        subtitles: [{ id: "s1", startMs: 0, endMs: 2000, text: "前" }],
        width: 1920,
        height: 1080,
        totalDurationMs: 4000,
        exposure: 0,
        temperature: 0,
      }),
    );
    const b = compareStore.captureSnapshot(
      "暖色シネマ案",
      "暖色LUT適用",
      "timeline",
      buildDemoPayload({
        layers: ["背景", "ロゴ", "暖色LUT"],
        clips: [
          { id: "c1", startMs: 0, durationMs: 4000 },
          { id: "c2", startMs: 4000, durationMs: 4500 },
        ],
        subtitles: [
          { id: "s1", startMs: 0, endMs: 2000, text: "前" },
          { id: "s2", startMs: 3000, endMs: 6000, text: "後" },
        ],
        width: 1920,
        height: 1080,
        totalDurationMs: 8500,
        exposure: 0.6,
        temperature: 24,
      }),
    );
    compareStore.setCompareSlotA(a.id);
    compareStore.setCompareSlotB(b.id);

    const html = renderToStaticMarkup(
      createElement(HistoryPanel, {
        initialTab: "snapshots",
        projectId: "proj_ssr",
        activeWorkspace: "photo",
        snapshotCompareStore: compareStore,
      }),
    );

    expect(html).toContain('data-testid="history-tab-operations"');
    expect(html).toContain('data-testid="history-tab-snapshots"');
    expect(html).toContain("操作履歴");
    expect(html).toContain("スナップショット・A/B比較");
    expect(html).toContain('data-testid="snapshot-capture-form"');
    expect(html).toContain("現在の状態を保存");
    expect(html).toContain('data-testid="snapshot-ab-compare-bar"');
    expect(html).toContain("A ↔ B 切替");
    expect(html).toContain('data-testid="snapshot-diff-summary"');
    expect(html).toContain("レイヤー数: 2 → 3 (+1)");
    expect(html).toContain("クリップ数: 1 → 2 (+1)");
    expect(html).toContain("字幕数: 1 → 2 (+1)");
    expect(html).toContain("総尺: 4.0秒 → 8.5秒");
    expect(html).toContain("初期案");
    expect(html).toContain("暖色シネマ案");
    expect(html).toContain("復元");
    expect(html).toContain("名前変更");
    expect(html).toContain("削除");
  });
});
