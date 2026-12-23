import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { MarkersBeatPanel } from "../features/timeline/MarkersBeatPanel";
import {
  createDefaultBeatGridConfig,
  exportMarkersToCsv,
  parseMarkersFromText,
  removeMarkersByIds,
  shiftMarkersTime,
  snapMarkersToBeatGrid,
  type TimelineMarker,
} from "../features/timeline/timelineMarkersBeat";
import {
  MAX_TIMELINE_MARKER_HISTORY,
  TIMELINE_MARKERS_STORAGE_KEY_PREFIX,
  timelineMarkersStoreActions,
} from "../features/timeline/timelineMarkersStore";

function ensureMockLocalStorage(): void {
  const backing = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(key: string) {
      return backing.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(backing.keys())[index] ?? null;
    },
    removeItem(key: string) {
      backing.delete(key);
    },
    setItem(key: string, value: string) {
      backing.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
}

describe("Issue #662: マーカー一括取込・RFC4180 CSV 出力・一括シフト・拍揃え・Undo/Redo・トークン統一", () => {
  beforeEach(() => {
    ensureMockLocalStorage();
    timelineMarkersStoreActions.reset({ projectId: "proj_662", clearStorage: true });
  });

  it("シナリオ 1: YouTube チャプター / CSV 一括取込（不正行・重複スキップ）と RFC4180 CSV（カンマ・引用符・改行含むメモ）の完全往復一致", () => {
    // 負の検証: 空入力 / 不正行のみ
    expect(parseMarkersFromText("   \n  ")).toMatchObject({
      ok: false,
      format: "empty",
      addedCount: 0,
    });
    expect(parseMarkersFromText("invalid line\n99:99 bad")).toMatchObject({
      ok: false,
      addedCount: 0,
      invalidCount: 2,
    });

    // YouTube チャプター書式（MM:SS / HH:MM:SS・重複・不正行混在）
    const ytText = [
      "00:00 オープニング",
      "00:25 課題整理",
      "00:25 課題整理", // 重複
      "ここだけ見出しで時刻なし", // 不正行
      "01:02:03 後半パート",
    ].join("\n");
    const ytRes = parseMarkersFromText(ytText, { totalDurationMs: 4_000_000 });
    expect(ytRes.ok).toBe(true);
    expect(ytRes.format).toBe("youtube");
    expect(ytRes.addedCount).toBe(3);
    expect(ytRes.duplicateCount).toBe(1);
    expect(ytRes.invalidCount).toBe(1);
    expect(ytRes.markers.map((m) => m.timeMs)).toEqual([0, 25_000, 3_723_000]);
    expect(ytRes.markers.every((m) => m.isChapter)).toBe(true);

    // RFC4180 CSV 往復一致（カンマ・ダブルクォート・改行を含むメモを 1 マーカーとして完全保持）
    const richMarkers: TimelineMarker[] = [
      {
        id: "m1",
        timeMs: 1250,
        durationMs: 3000,
        name: '導入, "重要"',
        note: '1行目, カンマ\n2行目 "引用" 付きメモ',
        color: "red",
        isChapter: true,
      },
      {
        id: "m2",
        timeMs: 15_000,
        name: "まとめ",
        note: "通常メモ",
        color: "green",
        isChapter: false,
      },
    ];
    const csv = exportMarkersToCsv(richMarkers);
    const reimported = parseMarkersFromText(csv, { existingMarkers: [], totalDurationMs: 60_000 });
    expect(reimported.ok).toBe(true);
    expect(reimported.format).toBe("csv");
    expect(reimported.addedCount).toBe(2);
    expect(reimported.invalidCount).toBe(0);
    expect(reimported.markers[0].timeMs).toBe(1250);
    expect(reimported.markers[0].durationMs).toBe(3000);
    expect(reimported.markers[0].name).toBe('導入, "重要"');
    expect(reimported.markers[0].note).toBe('1行目, カンマ\n2行目 "引用" 付きメモ');
    expect(reimported.markers[0].color).toBe("red");
    expect(reimported.markers[0].isChapter).toBe(true);
    expect(reimported.markers[1].name).toBe("まとめ");
    expect(reimported.markers[1].color).toBe("green");
    expect(reimported.markers[1].isChapter).toBe(false);
  });

  it("シナリオ 2: 一括時間シフト（クランプ/非有限値ガード）・BPM 拍一括スナップ（無効 BPM ガード）・フィルタ中のみ削除（非対象色保護）", () => {
    const markers: TimelineMarker[] = [
      { id: "m_blue_1", timeMs: 1000, name: "青1", note: "", color: "blue", isChapter: false },
      { id: "m_blue_2", timeMs: 2120, name: "青2", note: "", color: "blue", isChapter: false },
      { id: "m_red_1", timeMs: 5000, name: "赤1", note: "", color: "red", isChapter: false },
    ];
    const beatConfig = {
      ...createDefaultBeatGridConfig(),
      enabled: true,
      bpm: 120,
      offsetMs: 0,
      timeSignatureNumerator: 4 as const,
    };

    // 負の検証
    expect(shiftMarkersTime(markers, null, Number.NaN, 10_000)).toMatchObject({
      ok: false,
      reason: "invalid_delta",
    });
    expect(shiftMarkersTime(markers, new Set(), 500, 10_000)).toMatchObject({
      ok: false,
      reason: "empty_target",
    });
    expect(snapMarkersToBeatGrid(markers, null, { ...beatConfig, bpm: 0 }, 10_000)).toMatchObject({
      ok: false,
      reason: "invalid_bpm",
    });
    expect(snapMarkersToBeatGrid(markers, new Set(), beatConfig, 10_000)).toMatchObject({
      ok: false,
      reason: "empty_target",
    });

    // 一括シフト（0ms 下限 & 総尺上限クランプ）
    const shifted = shiftMarkersTime(markers, new Set(["m_blue_1", "m_red_1"]), -2000, 10_000);
    expect(shifted.ok).toBe(true);
    if (shifted.ok) {
      expect(shifted.markers.find((m) => m.id === "m_blue_1")?.timeMs).toBe(0);
      expect(shifted.markers.find((m) => m.id === "m_blue_2")?.timeMs).toBe(2120); // 非対象保持
      expect(shifted.markers.find((m) => m.id === "m_red_1")?.timeMs).toBe(3000);
    }

    // BPM=120 (500ms/拍) 拍一括スナップ: 2120ms -> 2000ms
    const snapped = snapMarkersToBeatGrid(markers, new Set(["m_blue_2"]), beatConfig, 10_000);
    expect(snapped.ok).toBe(true);
    if (snapped.ok) {
      expect(snapped.markers.find((m) => m.id === "m_blue_2")?.timeMs).toBe(2000);
    }

    // 色別フィルタ一括削除（赤のみ削除し青 2 件保護）
    const deleted = removeMarkersByIds(markers, new Set(["m_red_1"]));
    expect(deleted.removedCount).toBe(1);
    expect(deleted.markers.map((m) => m.id)).toEqual(["m_blue_1", "m_blue_2"]);
  });

  it("シナリオ 3: マーカー専用 Undo/Redo（独立・上限 50・Redo クリア・空スタック no-op）と再読込復元・破損 JSON 復旧", () => {
    // 負の検証: 空履歴 no-op
    expect(timelineMarkersStoreActions.undo()).toBe(false);
    expect(timelineMarkersStoreActions.redo()).toBe(false);

    timelineMarkersStoreActions.patchBeatConfig({ enabled: true, bpm: 120 });
    timelineMarkersStoreActions.addMarker({ timeMs: 1120, name: "M1", color: "blue" }, 10_000);
    timelineMarkersStoreActions.shiftMarkers(null, 500, 10_000);
    timelineMarkersStoreActions.snapMarkers(null, 10_000);
    const id = timelineMarkersStoreActions.getHistoryStatus().undoCount;
    expect(id).toBe(3);

    // 1手ずつ巻き戻し・再適用
    expect(timelineMarkersStoreActions.undo()).toBe(true);
    expect(timelineMarkersStoreActions.undo()).toBe(true);
    expect(timelineMarkersStoreActions.redo()).toBe(true);

    // 新規編集で Redo クリア
    timelineMarkersStoreActions.addMarker({ timeMs: 4000, name: "M2", color: "red" }, 10_000);
    expect(timelineMarkersStoreActions.getHistoryStatus().canRedo).toBe(false);

    // 別プロジェクト切替で履歴分離
    timelineMarkersStoreActions.activateProject("proj_other");
    expect(timelineMarkersStoreActions.getHistoryStatus().canUndo).toBe(false);

    // 元のプロジェクトへ戻して再読込復元
    timelineMarkersStoreActions.activateProject("proj_662");
    const hydrated = timelineMarkersStoreActions.hydrateFromStorage("proj_662");
    expect(hydrated.markers).toHaveLength(2);

    // 履歴上限 50 件ガード
    for (let i = 0; i < MAX_TIMELINE_MARKER_HISTORY + 10; i += 1) {
      timelineMarkersStoreActions.addMarker({ timeMs: i * 100, name: `B${i}` }, 60_000);
    }
    expect(timelineMarkersStoreActions.getHistoryStatus().undoCount).toBe(
      MAX_TIMELINE_MARKER_HISTORY,
    );

    // 破損 JSON 安全復旧
    localStorage.setItem(`${TIMELINE_MARKERS_STORAGE_KEY_PREFIX}:proj_corrupt`, "{broken");
    const safe = timelineMarkersStoreActions.hydrateFromStorage("proj_corrupt");
    expect(safe.markers).toEqual([]);
  });

  it("シナリオ 4: MarkersBeatPanel の固定色 Tailwind クラス 0 件（hex + パレット）と新 UI 描画確認", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/features/timeline/MarkersBeatPanel.tsx"),
      "utf8",
    );
    const hardcodedMatches =
      source.match(
        /(?:bg|text|border|fill)-(?:(?:slate|zinc|neutral|gray|stone|black|white|amber|red|green|blue|emerald|cyan|purple|rose|sky|yellow)-[0-9]+|\[#[0-9a-fA-F]{3,8}\])/g,
      ) ?? [];
    expect(hardcodedMatches).toEqual([]);

    const html = renderToStaticMarkup(
      createElement(MarkersBeatPanel, {
        markers: [
          {
            id: "m1",
            timeMs: 0,
            name: "オープニング",
            note: "",
            color: "blue",
            isChapter: true,
          },
        ],
        beatConfig: { ...createDefaultBeatGridConfig(), snapToDownbeatsOnly: true },
        playheadMs: 0,
        totalDurationMs: 60_000,
        onChangeMarkers: () => undefined,
        onChangeBeatConfig: () => undefined,
        onSeekMs: () => undefined,
      }),
    );
    expect(html).toContain('data-testid="marker-undo-btn"');
    expect(html).toContain('data-testid="marker-redo-btn"');
    expect(html).toContain('data-testid="markers-batch-ops-section"');
    expect(html).toContain('data-testid="marker-batch-io-toggle"');
    expect(html).toContain('data-testid="marker-shift-apply-btn"');
    expect(html).toContain('data-testid="marker-batch-snap-btn"');
    expect(html).toContain('data-testid="marker-batch-delete-btn"');
    expect(html).toContain("var(--tone-amber-border)");
  });
});
