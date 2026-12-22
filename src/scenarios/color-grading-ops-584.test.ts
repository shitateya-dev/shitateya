import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import { VideoScopesPanel } from "../features/scopes/VideoScopesPanel";
import {
  colorCurvesActions,
  getClipColorCurvesHistoryCounts,
  getColorCurvesStoreSnapshot,
  resolveClipColorCurves,
} from "../features/timeline/colorCurvesStore";
import {
  evaluateEffectiveGradeWithNodeGraph,
  summarizeColorNodePipeline,
} from "../features/timeline/colorNodeGraphEngine";
import {
  colorNodeGraphActions,
  getClipColorNodeGraphHistoryCounts,
  getColorNodeGraphStoreSnapshot,
  resolveClipColorNodeGraph,
} from "../features/timeline/colorNodeGraphStore";
import {
  createColorGradeClipboard,
  ZERO_THREE_WAY_WHEELS,
} from "../features/timeline/colorWheelsModel";
import {
  hasAnyGradePasteMaskSelected,
  powerGradesStoreActions,
} from "../features/timeline/powerGradesEngine";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: createMemoryStorage(),
  });
  colorNodeGraphActions.resetAll({ clearStorage: true });
  colorCurvesActions.resetAll({ clearStorage: true });
});

afterEach(() => {
  colorNodeGraphActions.resetAll({ clearStorage: true });
  colorCurvesActions.resetAll({ clearStorage: true });
  powerGradesStoreActions.setPasteMask({
    wheels: true,
    tone: true,
    whiteBalance: true,
    lut: true,
    nodes: true,
    curves: true,
  });
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  } else {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});

describe("Issue #584: カラーノード全一括バイパス・色調Undo/Redo・ノード/カーブコピー・映像計器トークン統一", () => {
  it("シナリオ1: 全一括バイパス（Shift+D 相当）で個別バイパスを破壊せずに無補正評価・復帰し、再読込後も復元される", () => {
    const pid = "proj_584";
    const clipId = "clip_a";
    const baseAdj = {
      ...ZERO_CLIP_ADJUSTMENT,
      exposure: 0.8,
      contrast: 0.4,
      saturation: 0.3,
    };

    // 一部ノード（HSL）を個別バイパスし、シリアル補正ノードも追加
    colorNodeGraphActions.setNodeBypassByKind(pid, clipId, "hsl_qualifier", true);
    colorNodeGraphActions.addSerialNode(pid, clipId, "シネマ補正", {
      exposure: 0.25,
      contrast: 0.15,
    });
    const beforeBypass = resolveClipColorNodeGraph(getColorNodeGraphStoreSnapshot(), pid, clipId);
    const activeBefore = evaluateEffectiveGradeWithNodeGraph(baseAdj, beforeBypass);
    expect(activeBefore.exposure).toBeCloseTo(1.05, 2);
    expect(summarizeColorNodePipeline(beforeBypass).hslBypassed).toBe(true);
    expect(summarizeColorNodePipeline(beforeBypass).allBypassed).toBe(false);

    // 一括バイパス ON -> 有効ノード0・評価値ゼロ
    const bypassed = colorNodeGraphActions.toggleAllBypassed(pid, clipId);
    expect(bypassed.allBypassed).toBe(true);
    expect(summarizeColorNodePipeline(bypassed)).toMatchObject({
      allBypassed: true,
      activeCount: 0,
      bypassedCount: bypassed.nodes.length,
    });
    expect(evaluateEffectiveGradeWithNodeGraph(baseAdj, bypassed)).toEqual({
      exposure: 0,
      contrast: 0,
      highlights: 0,
      shadows: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
    });

    // 再読込後も allBypassed が復元される（メモリ初期化→再水和）
    colorNodeGraphActions.resetAll({ clearStorage: false });
    colorNodeGraphActions.hydrateFromStorage();
    const hydrated = resolveClipColorNodeGraph(getColorNodeGraphStoreSnapshot(), pid, clipId);
    expect(hydrated.allBypassed).toBe(true);

    // 一括バイパス解除 -> 個別バイパス状態（HSL）と補正値が非破壊で復帰
    const restored = colorNodeGraphActions.toggleAllBypassed(pid, clipId);
    expect(restored.allBypassed).toBe(false);
    expect(summarizeColorNodePipeline(restored).hslBypassed).toBe(true);
    expect(evaluateEffectiveGradeWithNodeGraph(baseAdj, restored).exposure).toBeCloseTo(1.05, 2);
  });

  it("シナリオ2: カラーノード＆トーンカーブの Undo/Redo 履歴が正確に復元・再適用でき、Redoクリアと上限管理が効く", () => {
    const pid = "proj_584";
    const clipId = "clip_hist";

    // カラーノード履歴
    colorNodeGraphActions.setTopology(pid, clipId, "parallel");
    colorNodeGraphActions.addSerialNode(pid, clipId, "微調整", { contrast: 0.2 });
    expect(
      getClipColorNodeGraphHistoryCounts(getColorNodeGraphStoreSnapshot(), pid, clipId),
    ).toMatchObject({ undoCount: 2, redoCount: 0 });

    const undone1 = colorNodeGraphActions.undo(pid, clipId);
    expect(undone1?.topology).toBe("parallel");
    expect(undone1?.nodes.some((n) => n.kind === "serial_custom")).toBe(false);
    expect(
      getClipColorNodeGraphHistoryCounts(getColorNodeGraphStoreSnapshot(), pid, clipId).redoCount,
    ).toBe(1);

    const redone1 = colorNodeGraphActions.redo(pid, clipId);
    expect(redone1?.nodes.some((n) => n.kind === "serial_custom")).toBe(true);

    // 新規操作で Redo クリア
    colorNodeGraphActions.undo(pid, clipId);
    colorNodeGraphActions.toggleAllBypassed(pid, clipId);
    expect(
      getClipColorNodeGraphHistoryCounts(getColorNodeGraphStoreSnapshot(), pid, clipId).redoCount,
    ).toBe(0);

    // 上限 50 件の切り詰め
    for (let i = 0; i < 65; i += 1) {
      colorNodeGraphActions.toggleAllBypassed(pid, clipId);
    }
    expect(
      getClipColorNodeGraphHistoryCounts(getColorNodeGraphStoreSnapshot(), pid, clipId).undoCount,
    ).toBe(50);

    // トーンカーブ履歴
    colorCurvesActions.applyPreset(pid, clipId, "warm_skin_glow");
    colorCurvesActions.resetClipColorCurves(pid, clipId);
    expect(
      getClipColorCurvesHistoryCounts(getColorCurvesStoreSnapshot(), pid, clipId).undoCount,
    ).toBe(2);
    const curvesRestored = colorCurvesActions.undo(pid, clipId);
    expect(curvesRestored?.presetId).toBe("warm_skin_glow");
    const curvesResetAgain = colorCurvesActions.redo(pid, clipId);
    expect(curvesResetAgain?.presetId).toBeNull();
  });

  it("シナリオ3: ノード＆カーブのコピー時に allBypassed が false へ正規化され、ディープコピー独立性が保たれる", () => {
    const pid = "proj_584";
    colorNodeGraphActions.setTopology(pid, "clip_a", "parallel");
    colorNodeGraphActions.addSerialNode(pid, "clip_a", "肌調整", { temperature: 0.2 });
    colorNodeGraphActions.setAllBypassed(pid, "clip_a", true);
    colorCurvesActions.applyPreset(pid, "clip_a", "warm_skin_glow");

    const sourceGraph = resolveClipColorNodeGraph(getColorNodeGraphStoreSnapshot(), pid, "clip_a");
    const sourceCurves = resolveClipColorCurves(getColorCurvesStoreSnapshot(), pid, "clip_a");

    const clipboard = createColorGradeClipboard(
      "clip_a",
      "CutA",
      { ...ZERO_CLIP_ADJUSTMENT, exposure: 0.5 },
      ZERO_THREE_WAY_WHEELS,
      undefined,
      undefined,
      sourceGraph,
      sourceCurves,
    );

    // 一括バイパス中でも貼付先は意図せず無補正にならないよう false へ正規化される
    expect(clipboard.nodeGraph?.allBypassed).toBe(false);
    expect(clipboard.nodeGraph?.topology).toBe("parallel");
    expect(clipboard.colorCurves?.presetId).toBe("warm_skin_glow");

    // 貼付後に clip_b を編集しても clip_a は不変
    if (clipboard.nodeGraph) {
      colorNodeGraphActions.setClipGraph(pid, "clip_b", clipboard.nodeGraph);
    }
    if (clipboard.colorCurves) {
      colorCurvesActions.setClipColorCurves(pid, "clip_b", clipboard.colorCurves);
    }
    colorNodeGraphActions.setTopology(pid, "clip_b", "serial");
    colorCurvesActions.resetClipColorCurves(pid, "clip_b");

    expect(
      resolveClipColorNodeGraph(getColorNodeGraphStoreSnapshot(), pid, "clip_a").topology,
    ).toBe("parallel");
    expect(resolveClipColorCurves(getColorCurvesStoreSnapshot(), pid, "clip_a").presetId).toBe(
      "warm_skin_glow",
    );

    // Paste mask には nodes / curves も含まれる
    expect(
      hasAnyGradePasteMaskSelected({
        wheels: false,
        tone: false,
        whiteBalance: false,
        lut: false,
        nodes: true,
        curves: false,
      }),
    ).toBe(true);
    expect(
      hasAnyGradePasteMaskSelected({
        wheels: false,
        tone: false,
        whiteBalance: false,
        lut: false,
        nodes: false,
        curves: false,
      }),
    ).toBe(false);
  });

  it("シナリオ4: 空スタックガードおよび VideoScopesPanel の暗色固定クラス撤廃（負の検証）", () => {
    expect(colorNodeGraphActions.undo("proj_empty", "clip_empty")).toBeNull();
    expect(colorNodeGraphActions.redo("proj_empty", "clip_empty")).toBeNull();
    expect(colorCurvesActions.undo("proj_empty", "clip_empty")).toBeNull();
    expect(colorCurvesActions.redo("proj_empty", "clip_empty")).toBeNull();

    const html = renderToStaticMarkup(createElement(VideoScopesPanel, { initialMode: "quad" }));
    expect(html).toContain("var(--bg-panel)");
    expect(html).toContain("var(--bg-surface)");
    expect(html).not.toContain("bg-[#16181d]");
    expect(html).not.toContain("bg-[#111317]");
    expect(html).not.toContain("bg-[#101216]");
    expect(html).not.toContain("bg-[#2a3140]");
  });
});
