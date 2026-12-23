import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { XdtsTimesheetStudioModal } from "../features/timesheet/XdtsTimesheetStudioModal";
import {
  applyXdtsEdit,
  findMissingDrawings,
  parseDrawingNumberSpec,
  parseXdts,
  resolveTrackCells,
} from "../features/timesheet/xdtsEngine";
import { buildSampleXdtsText } from "../features/timesheet/xdtsSample";
import {
  buildXdtsExportPack,
  CSV_UTF8_BOM,
  escapeCsvCell,
  exportXdtsCsv,
  exportXdtsJson,
  exportXdtsMarkdown,
  filterXdtsGrid,
  formatXdtsImportSummary,
  loadSavedXdtsPacks,
  planXdtsPackImport,
  pushXdtsHistory,
  saveXdtsPacks,
  XDTS_EXPORT_FORMAT,
  XDTS_EXPORT_VERSION,
  XDTS_MAX_HISTORY,
  XDTS_SAVED_PACKS_STORAGE_KEY,
  type XdtsResolvedTrackRow,
} from "../features/timesheet/xdtsTimesheetExport";

const MODAL_PATH = resolve(__dirname, "../features/timesheet/XdtsTimesheetStudioModal.tsx");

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
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("Issue #900: タイムシートスタジオの検索・双方向履歴・3形式共有・ホバー統一", () => {
  it("シナリオ 1: 裸 hover:brightness- が 0 件で、既存契約と SSR 描画が守られる", () => {
    const src = readFileSync(MODAL_PATH, "utf-8");
    const bareBrightness = src.match(/(?<![a-z]:)hover:brightness-\d+/g) ?? [];
    expect(bareBrightness).toEqual([]);
    expect(src).not.toContain("text-[9px]");
    expect(src).not.toContain("text-[9.5px]");
    expect(src).not.toContain("disabled:text-[var(--text-muted)]");

    const html = renderToStaticMarkup(
      createElement(XdtsTimesheetStudioModal, {
        open: true,
        onClose: () => {},
        initialText: buildSampleXdtsText(),
      }),
    );
    expect(html).toContain('data-testid="xdts-filter-bar"');
    expect(html).toContain('data-testid="xdts-undo-last-btn"');
    expect(html).toContain('data-testid="xdts-redo-btn"');
    expect(html).toContain('data-testid="xdts-export-format-markdown"');
    expect(html).toContain('data-testid="xdts-export-format-csv"');
    expect(html).toContain('data-testid="xdts-export-format-json"');
    expect((html.match(/重複時/g) ?? []).length).toBe(1);
    expect(html).toContain("disabled:text-[var(--text-secondary)]");
    expect(html).toContain("disabled:opacity-100");
  });

  it("シナリオ 2: 列名・絵番号・コマ番号検索および状態絞り込み（すべて／切替あり／変更あり／不足あり）", () => {
    const parsed = parseXdts(buildSampleXdtsText());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const orig = parsed.doc;
    const table = orig.tables[0];
    expect(table).toBeDefined();
    if (!table) return;
    const bodyTrack = table.cellTracks[0];
    const seg1 = bodyTrack?.segments[1];
    expect(bodyTrack && seg1).toBeTruthy();
    if (!bodyTrack || !seg1) return;

    const editedRes = applyXdtsEdit(orig, {
      tableIndex: 0,
      trackNo: bodyTrack.trackNo,
      segmentIndex: 1,
      newStartFrame: seg1.startFrame + 1,
    });
    expect(editedRes.ok && editedRes.changed).toBe(true);
    if (!editedRes.ok) return;

    const curr = editedRes.doc;
    const currTable = curr.tables[0];
    expect(currTable).toBeDefined();
    if (!currTable) return;

    const missing = findMissingDrawings(curr, 0, {
      [bodyTrack.label]: parseDrawingNumberSpec("1").numbers,
    });
    const missingKeys = new Set(missing.map((m) => `${m.trackLabel}:${m.startFrame}`));

    const resolved: XdtsResolvedTrackRow[] = currTable.cellTracks.map((track) => {
      const origTrack = table.cellTracks.find((t) => t.trackNo === track.trackNo);
      return {
        track,
        cells: resolveTrackCells(track, currTable.duration),
        originalCells:
          track.edited && origTrack ? resolveTrackCells(origTrack, currTable.duration) : null,
        starts: new Map(track.segments.map((seg, idx) => [seg.startFrame, idx])),
      };
    });

    const allGrid = filterXdtsGrid(resolved, currTable.duration, "", "all", missingKeys);
    expect(allGrid.visibleTracks.length).toBe(currTable.cellTracks.length);
    expect(allGrid.visibleFrames.length).toBe(currTable.duration);

    const switched = filterXdtsGrid(resolved, currTable.duration, "", "switched", missingKeys);
    expect(switched.visibleFrames.length).toBeGreaterThan(0);
    expect(switched.visibleFrames.length).toBeLessThan(currTable.duration);

    const changed = filterXdtsGrid(resolved, currTable.duration, "", "changed", missingKeys);
    expect(changed.visibleTracks.map((r) => r.track.label)).toEqual([bodyTrack.label]);
    expect(changed.visibleFrames.length).toBeGreaterThan(0);

    const missingGrid = filterXdtsGrid(resolved, currTable.duration, "", "missing", missingKeys);
    expect(missingGrid.visibleTracks.map((r) => r.track.label)).toEqual([bodyTrack.label]);
    expect(missingGrid.visibleFrames.length).toBeGreaterThan(0);

    const byTrackName = filterXdtsGrid(resolved, currTable.duration, "目", "all", missingKeys);
    expect(byTrackName.visibleTracks.every((r) => r.track.label.includes("目"))).toBe(true);

    const emptyRes = filterXdtsGrid(
      resolved,
      currTable.duration,
      "該当なしXYZ",
      "all",
      missingKeys,
    );
    expect(emptyRes.visibleTracks).toHaveLength(0);
    expect(emptyRes.visibleFrames).toHaveLength(0);
  });

  it("シナリオ 3: 双方向履歴スタック上限 50 段と保存スナップショット破損復旧", () => {
    let stack: number[] = [];
    for (let i = 1; i <= 65; i += 1) {
      stack = pushXdtsHistory(stack, i, XDTS_MAX_HISTORY);
    }
    expect(stack).toHaveLength(50);
    expect(stack[0]).toBe(16);
    expect(stack[49]).toBe(65);

    const mem = createMemoryStorage();
    mem.setItem(XDTS_SAVED_PACKS_STORAGE_KEY, "{broken-json");
    expect(loadSavedXdtsPacks(mem)).toEqual([]);
    saveXdtsPacks(
      [
        {
          titleJa: "第1案",
          totalFrames: 48,
          trackCount: 3,
          diffCount: 1,
          missingCount: 0,
          savedAtIso: "2026-12-23 16:35",
        },
      ],
      mem,
    );
    expect(loadSavedXdtsPacks(mem)).toHaveLength(1);
  });

  it("シナリオ 4: 3 形式書き出し（内部 ID 非露出・CSV BOM＋数式防御）と JSON 読込（重複 3 方針・範囲補正・破損防御）", () => {
    const parsed = parseXdts(buildSampleXdtsText());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const orig = parsed.doc;
    const table = orig.tables[0];
    expect(table).toBeDefined();
    if (!table) return;
    const track0 = table.cellTracks[0];
    const seg1 = track0?.segments[1];
    expect(track0 && seg1).toBeTruthy();
    if (!track0 || !seg1) return;

    const firstEdit = {
      tableIndex: 0,
      trackNo: track0.trackNo,
      segmentIndex: 1,
      newStartFrame: seg1.startFrame + 1,
    };
    const edited = applyXdtsEdit(orig, firstEdit);
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;

    const curr = edited.doc;
    const missing = findMissingDrawings(curr, 0, {
      [track0.label]: parseDrawingNumberSpec("1").numbers,
    });

    const md = exportXdtsMarkdown(orig, curr, missing, "共有テスト案");
    const csv = exportXdtsCsv(orig, curr, missing, "共有テスト案");
    const json = exportXdtsJson(orig, curr, missing, "共有テスト案");

    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell('=CMD|"a,b"@risk')).toBe(`"'=CMD|""a,b""@risk"`);

    for (const out of [md, csv, json]) {
      expect(out).not.toContain("trackNo");
      expect(out).not.toContain("tableIndex");
      expect(out).not.toContain("segmentIndex");
    }

    // 負の検証: 空入力 / 破損 JSON / 未対応形式
    expect(planXdtsPackImport("", curr, [firstEdit], [], "skip").ok).toBe(false);
    expect(planXdtsPackImport("{broken", curr, [firstEdit], [], "skip").ok).toBe(false);
    expect(
      planXdtsPackImport(
        JSON.stringify({ format: "wrong", version: 9, tracks: [] }),
        curr,
        [firstEdit],
        [],
        "skip",
      ).ok,
    ).toBe(false);

    // 範囲外コマ番号・制御文字を混ぜたパックを準備
    const pack = buildXdtsExportPack(orig, curr, missing, "共有テスト案");
    const firstPackTrack = pack.tracks[0];
    expect(firstPackTrack).toBeDefined();
    if (!firstPackTrack) return;

    const tampered = {
      format: XDTS_EXPORT_FORMAT,
      version: XDTS_EXPORT_VERSION,
      titleJa: "共有テスト案\u0007",
      totalFrames: pack.totalFrames,
      tracks: [
        {
          label: firstPackTrack.label,
          roleLabel: firstPackTrack.roleLabel,
          switches: firstPackTrack.switches.map((sw, idx) =>
            idx === 1
              ? {
                  startFrame: seg1.startFrame + 3,
                  lengthFrames: 9999, // 範囲外丸め対象
                  cellLabel: `${sw.cellLabel}\u0000`,
                }
              : sw,
          ),
        },
      ],
      diffs: [],
      missing: [],
    };

    const existingSaved = [
      {
        titleJa: "共有テスト案",
        totalFrames: pack.totalFrames,
        trackCount: 1,
        diffCount: 1,
        missingCount: 0,
        savedAtIso: "2026-12-23 16:30",
      },
    ];

    // 1. skip: 既に編集済みの切替はスキップ
    const skipRes = planXdtsPackImport(
      JSON.stringify(tampered),
      curr,
      [firstEdit],
      existingSaved,
      "skip",
    );
    expect(skipRes.ok).toBe(true);
    if (!skipRes.ok) return;
    expect(skipRes.stats.skipped).toBeGreaterThanOrEqual(1);
    expect(skipRes.stats.sanitizedCount).toBeGreaterThan(0);
    expect(skipRes.stats.savedPackAction).toBe("skipped");

    // 2. overwrite: 既存編集済みの切替を上書き
    const owRes = planXdtsPackImport(
      JSON.stringify(tampered),
      curr,
      [firstEdit],
      existingSaved,
      "overwrite",
    );
    expect(owRes.ok).toBe(true);
    if (!owRes.ok) return;
    expect(owRes.stats.overwritten).toBe(1);
    expect(owRes.stats.savedPackAction).toBe("overwritten");
    expect(owRes.editsToApply[0]?.newStartFrame).toBe(seg1.startFrame + 2);

    // 3. rename: 既存編集を保護し別名比較案として保存
    const rnRes = planXdtsPackImport(
      JSON.stringify(tampered),
      curr,
      [firstEdit],
      existingSaved,
      "rename",
    );
    expect(rnRes.ok).toBe(true);
    if (!rnRes.ok) return;
    expect(rnRes.stats.savedPackAction).toBe("renamed");
    expect(rnRes.stats.savedTitleJa).toBe("共有テスト案（別名 2）");
    expect(rnRes.editsToApply).toHaveLength(0);
    expect(formatXdtsImportSummary(rnRes.stats)).toContain("別名保存");
  });
});
