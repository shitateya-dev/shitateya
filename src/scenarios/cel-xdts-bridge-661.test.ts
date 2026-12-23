import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { CelTimesheetStudioModal } from "../features/cel_timesheet/CelTimesheetStudioModal";
import {
  celTimesheetActions,
  getCelTimesheetState,
  MAX_CEL_HISTORY,
  resolveSourceFrameAtOutput,
  resolveVisibleCellAtFrame,
} from "../features/cel_timesheet/celTimesheetStore";
import { celTimesheetToXdts, xdtsToCelTimesheet } from "../features/cel_timesheet/celXdtsBridge";
import { parseXdts, XDTS_BLANK_VALUE } from "../features/timesheet/xdtsEngine";
import { buildSampleXdtsText } from "../features/timesheet/xdtsSample";
import { loadXdtsSession, saveXdtsSession } from "../features/timesheet/xdtsSession";

describe("シナリオ: セル・タイムシート任意区間編集・再生・Undo/Redo・XDTS 双方向変換 (#661)", () => {
  beforeEach(() => {
    celTimesheetActions.resetForTest();
  });

  it("1. 任意区間の編集・1/2/3 コマ打ち・止め切替・新規絵追加と範囲外/尺0/重なりの安全拒否", () => {
    // Update mouth m_0 to 2-frame shooting with a newly registered cell key/label
    const okEdit = celTimesheetActions.updateExposure("mouth", "m_0", {
      startFrame: 0,
      durationFrames: 2,
      cellKey: "M_u",
      cellLabel: "口C（う）",
      hold: false,
    });
    expect(okEdit.ok).toBe(true);
    let mouth = getCelTimesheetState().layers.find((l) => l.id === "mouth");
    expect(mouth?.exposures.find((r) => r.id === "m_0")).toMatchObject({
      startFrame: 0,
      durationFrames: 2,
      cellKey: "M_u",
      hold: false,
    });
    expect(mouth?.cellLabels.M_u).toBe("口C（う）");

    // Quick preset 3-frame shooting and 1-frame shooting
    expect(celTimesheetActions.setExposureDurationPreset("mouth", "m_0", 3).ok).toBe(true);
    mouth = getCelTimesheetState().layers.find((l) => l.id === "mouth");
    expect(mouth?.exposures.find((r) => r.id === "m_0")?.durationFrames).toBe(3);

    expect(celTimesheetActions.setExposureDurationPreset("mouth", "m_0", 1, true).ok).toBe(true);
    mouth = getCelTimesheetState().layers.find((l) => l.id === "mouth");
    expect(mouth?.exposures.find((r) => r.id === "m_0")).toMatchObject({
      durationFrames: 1,
      hold: true,
    });

    // Negative guards: out-of-range, duration 0, overlap with m_1 (frames 3..6)
    const beforeHistory = getCelTimesheetState().undoCount;
    expect(celTimesheetActions.updateExposure("mouth", "m_0", { startFrame: -1 }).ok).toBe(false);
    expect(celTimesheetActions.updateExposure("mouth", "m_0", { durationFrames: 0 }).ok).toBe(
      false,
    );
    expect(
      celTimesheetActions.updateExposure("mouth", "m_0", { startFrame: 118, durationFrames: 5 }).ok,
    ).toBe(false);
    expect(celTimesheetActions.updateExposure("mouth", "m_0", { durationFrames: 5 }).ok).toBe(
      false,
    );
    expect(getCelTimesheetState().undoCount).toBe(beforeHistory);
  });

  it("2. 区間の追加・複製・削除・コピー＆他層貼付と空クリップボード/重なりガード", () => {
    // Empty clipboard paste must fail safely
    expect(celTimesheetActions.pasteExposure("mouth", 20).ok).toBe(false);

    // Add new exposure in mouth gap (frames 20..22)
    const added = celTimesheetActions.addExposure("mouth", {
      startFrame: 20,
      durationFrames: 2,
      cellKey: "M_b",
      hold: false,
    });
    expect(added.ok).toBe(true);
    expect(added.runId).toBeTruthy();

    // Duplicate places right after (22..24)
    const dup = celTimesheetActions.duplicateExposure("mouth", added.runId ?? "");
    expect(dup.ok).toBe(true);
    const mouthAfterDup = getCelTimesheetState().layers.find((l) => l.id === "mouth");
    expect(mouthAfterDup?.exposures.find((r) => r.id === dup.runId)).toMatchObject({
      startFrame: 22,
      durationFrames: 2,
      cellKey: "M_b",
    });

    // Copy and attempt overlapping paste (must fail)
    expect(celTimesheetActions.copyExposure("mouth", added.runId ?? "").ok).toBe(true);
    expect(celTimesheetActions.pasteExposure("mouth", 21).ok).toBe(false);

    // Valid paste to non-overlapping frame 30
    const pasted = celTimesheetActions.pasteExposure("mouth", 30);
    expect(pasted.ok).toBe(true);

    // Delete pasted exposure
    expect(celTimesheetActions.deleteExposure("mouth", pasted.runId ?? "").ok).toBe(true);
    expect(
      getCelTimesheetState()
        .layers.find((l) => l.id === "mouth")
        ?.exposures.some((r) => r.id === pasted.runId),
    ).toBe(false);
  });

  it("3. 現在コマのライブ評価（0.5x/1.0x/1.5x 非補間切り下げ）と空セル表示", () => {
    const mouth = getCelTimesheetState().layers.find((l) => l.id === "mouth");
    expect(mouth).toBeDefined();
    if (!mouth) return;

    // Frame 4 (0-indexed) in mouth is m_1 (frames 3..6, blank null cell)
    const srcSlow = resolveSourceFrameAtOutput(8, 0.5, 120);
    expect(srcSlow).toBe(4);
    expect(resolveVisibleCellAtFrame(mouth, srcSlow).cellKey).toBeNull();
    expect(resolveVisibleCellAtFrame(mouth, srcSlow).label).toBe("空セル（透過）");

    // Frame 12 at 1.5x output frame 8 -> floor(8 * 1.5) = 12 -> M_a
    const srcFast = resolveSourceFrameAtOutput(8, 1.5, 120);
    expect(srcFast).toBe(12);
    expect(resolveVisibleCellAtFrame(mouth, srcFast).cellKey).toBe("M_a");
  });

  it("4. 専用 Undo/Redo 履歴（上限管理・Redo クリア・空スタック保護）", () => {
    // Empty stack is a harmless no-op
    expect(celTimesheetActions.undo().ok).toBe(false);
    expect(celTimesheetActions.redo().ok).toBe(false);

    const beforeLabel = getCelTimesheetState().layers.find((l) => l.id === "mouth")?.cellLabels.M_a;
    expect(celTimesheetActions.updateCellLabel("mouth", "M_a", "口A（編集1）").ok).toBe(true);
    expect(celTimesheetActions.updateCellLabel("mouth", "M_a", "口A（編集2）").ok).toBe(true);

    expect(celTimesheetActions.undo().ok).toBe(true);
    expect(getCelTimesheetState().layers.find((l) => l.id === "mouth")?.cellLabels.M_a).toBe(
      "口A（編集1）",
    );
    expect(celTimesheetActions.redo().ok).toBe(true);
    expect(getCelTimesheetState().layers.find((l) => l.id === "mouth")?.cellLabels.M_a).toBe(
      "口A（編集2）",
    );

    // Undo once then perform new edit -> redo stack cleared
    expect(celTimesheetActions.undo().ok).toBe(true);
    expect(celTimesheetActions.updateCellLabel("mouth", "M_a", "口A（分岐）").ok).toBe(true);
    expect(getCelTimesheetState().redoCount).toBe(0);
    expect(celTimesheetActions.redo().ok).toBe(false);

    // Undo back to 編集1, then back to initial label
    expect(celTimesheetActions.undo().ok).toBe(true);
    expect(getCelTimesheetState().layers.find((l) => l.id === "mouth")?.cellLabels.M_a).toBe(
      "口A（編集1）",
    );
    expect(celTimesheetActions.undo().ok).toBe(true);
    expect(getCelTimesheetState().layers.find((l) => l.id === "mouth")?.cellLabels.M_a).toBe(
      beforeLabel,
    );

    // History cap guard
    for (let i = 0; i < MAX_CEL_HISTORY + 10; i += 1) {
      celTimesheetActions.updateCellLabel("mouth", "M_a", `口A（${i}）`);
    }
    expect(getCelTimesheetState().undoCount).toBe(MAX_CEL_HISTORY);
  });

  it("5. セル・タイムシート ⇄ XDTS 双方向変換で 4 層・総コマ数・空セル（SYMBOL_NULL_CELL）・切替位置が完全往復一致し、不正 XDTS は既存状態を保護する", () => {
    const initial = getCelTimesheetState();
    const xdtsText = celTimesheetToXdts(initial);

    // Valid standard XDTS containing SYMBOL_NULL_CELL for blank mouth interval
    expect(xdtsText).toContain("exchangeDigitalTimeSheet Save Data");
    expect(xdtsText).toContain(XDTS_BLANK_VALUE);
    const parsedXdts = parseXdts(xdtsText);
    expect(parsedXdts.ok).toBe(true);

    // Round-trip back into cel timesheet
    const back = xdtsToCelTimesheet(xdtsText);
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.totalFrames).toBe(initial.totalFrames);
    expect(back.fps).toBe(initial.fps);
    expect(back.layers.map((l) => l.name)).toEqual(initial.layers.map((l) => l.name));

    // Verify blank interval (mouth frames 3..6) survived without dropping/merging
    const origMouth = initial.layers.find((l) => l.id === "mouth");
    const backMouth = back.layers.find((l) => l.id === "mouth");
    expect(origMouth && backMouth).toBeTruthy();
    if (origMouth && backMouth) {
      for (let f = 0; f < initial.totalFrames; f += 1) {
        expect(resolveVisibleCellAtFrame(backMouth, f).cellKey).toBe(
          resolveVisibleCellAtFrame(origMouth, f).cellKey,
        );
      }
      // Blank interval specifically preserved as a null-key run
      expect(
        backMouth.exposures.some(
          (r) => r.startFrame === 3 && r.durationFrames === 3 && r.cellKey === null,
        ),
      ).toBe(true);
    }

    // Session hand-off to XDTS studio works seamlessly
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
      removeItem: (k: string) => {
        mem.delete(k);
      },
    };
    saveXdtsSession({ rawText: xdtsText, edits: [], availableByLabel: {} }, storage);
    const restored = loadXdtsSession(storage);
    expect(restored?.original.tables[0].duration).toBe(120);
    expect(restored?.original.tables[0].cellTracks.length).toBe(4);

    // Import external sample XDTS (without shitateyaCelMeta) succeeds
    const extRes = celTimesheetActions.importFromXdtsText(buildSampleXdtsText());
    expect(extRes.ok).toBe(true);
    expect(getCelTimesheetState().totalFrames).toBe(48);
    expect(getCelTimesheetState().layers.length).toBe(3);

    // Negative guard: malformed XDTS leaves existing sheet untouched
    const snapshotBefore = JSON.stringify(getCelTimesheetState().layers);
    const badRes = celTimesheetActions.importFromXdtsText("{not valid json");
    expect(badRes.ok).toBe(false);
    expect(JSON.stringify(getCelTimesheetState().layers)).toBe(snapshotBefore);
  });

  it("6. モーダル SSR 描画で全主要操作・ライブ確認・XDTS 連携が表示され、無効クラス・直書き色・内部記号が混入しない", () => {
    const html = renderToStaticMarkup(
      createElement(CelTimesheetStudioModal, { open: true, onClose: () => {} }),
    );
    expect(html).toContain("セル・タイムシート");
    expect(html).toContain("元に戻す");
    expect(html).toContain("やり直す");
    expect(html).toContain("1コマ打ち");
    expect(html).toContain("2コマ打ち");
    expect(html).toContain("3コマ打ち");
    expect(html).toContain("標準タイムシート（XDTS）双方向変換");
    expect(html).not.toContain("py-0.2");
    expect(html).not.toContain("SYMBOL_NULL_CELL");
    expect(html).not.toContain("text-white");
  });
});
