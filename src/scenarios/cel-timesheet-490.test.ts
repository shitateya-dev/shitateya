import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { CelTimesheetStudioModal } from "../features/cel_timesheet/CelTimesheetStudioModal";
import {
  celTimesheetActions,
  getCelTimesheetState,
  resolveSourceFrameAtOutput,
} from "../features/cel_timesheet/celTimesheetStore";

describe("Issue #490: 24fps・120コマのセル・タイムシート", () => {
  beforeEach(() => {
    celTimesheetActions.resetForTest();
  });

  it("4層（背景・体・目・口）・止め・2/3コマ打ち・空セルを描画し、口セル一括反映が全箇所へ波及する", () => {
    const res = celTimesheetActions.updateCellLabel("mouth", "M_a", "口A（修正済み笑顔）");
    expect(res.ok).toBe(true);
    const html = renderToStaticMarkup(
      createElement(CelTimesheetStudioModal, { open: true, onClose: () => {} }),
    );
    expect(html).toContain("背景");
    expect(html).toContain("体");
    expect(html).toContain("目");
    expect(html).toContain("口");
    expect(html).toContain("空セル（透過）");
    expect(html).toContain("止め");
    expect(html).toContain("口A（修正済み笑顔）");
    expect(html).not.toContain("M_a");
    expect(html).not.toContain("E_blink");
  });

  it("まばたきの独立移動で他層が変わらず、重なり・範囲外は安全に拒否される", () => {
    const beforeBody = getCelTimesheetState().layers.find((l) => l.id === "body")?.exposures;
    const beforeMouth = getCelTimesheetState().layers.find((l) => l.id === "mouth")?.exposures;

    // 隣接露出と重なる移動は拒否される
    expect(celTimesheetActions.shiftExposure("eye", "e_1", 1).ok).toBe(false);
    // 範囲外は拒否される
    expect(celTimesheetActions.shiftExposure("eye", "e_1", 120).ok).toBe(false);
    // 体と口は完全に不変
    expect(getCelTimesheetState().layers.find((l) => l.id === "body")?.exposures).toEqual(
      beforeBody,
    );
    expect(getCelTimesheetState().layers.find((l) => l.id === "mouth")?.exposures).toEqual(
      beforeMouth,
    );
  });

  it("速度変更時も整数コマへ切り下げられ、空のセル名更新は拒否される", () => {
    expect(resolveSourceFrameAtOutput(1, 0.5, 120)).toBe(0);
    expect(resolveSourceFrameAtOutput(3, 1.5, 120)).toBe(4);
    expect(celTimesheetActions.updateCellLabel("mouth", "M_a", "   ").ok).toBe(false);
  });
});
