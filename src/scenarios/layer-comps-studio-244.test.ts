import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { executeLayerCompSwitch, LayersPanel } from "../features/layers/LayersPanel";
import {
  captureLayerComp,
  computeLayerCompApplyPlan,
  countLayerCompDiffs,
  duplicateLayerComp,
  getLayerCompsStorageKey,
  type LayerComp,
  type LayerCompApplyPlan,
  loadLayerComps,
  renameLayerComp,
  saveLayerComps,
  stepLayerComp,
  suggestNextLayerCompName,
  updateLayerComp,
} from "../features/layers/layerCompsEngine";
import { executeSetLayerTransform } from "../features/photo/photoLayerCommands";
import {
  DEFAULT_LAYER_TRANSFORM,
  DEFAULT_TEXT_SPEC,
  getPhotoProState,
  photoProActions,
  resolveEffectiveLayerTransform,
  resolveEffectiveProject,
} from "../features/photo/photoProStore";
import type {
  LayerDto_Serialize,
  LayerTransformDto,
  ProjectSnapshotDto_Serialize,
} from "../generated/bindings";

function installMockLocalStorage(): Storage {
  const store = new Map<string, string>();
  const mock: Storage = {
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
  Object.defineProperty(globalThis, "localStorage", {
    value: mock,
    configurable: true,
    writable: true,
  });
  return mock;
}

function createStatefulStudioHarness(initialProject: ProjectSnapshotDto_Serialize) {
  let currentProject = initialProject;
  const updateCalls: Array<{
    layerId: string;
    patch: {
      name?: string;
      visible?: boolean;
      opacity?: number;
      blendMode?: LayerDto_Serialize["blendMode"];
      locked?: boolean;
    };
  }> = [];

  const noop = () => {};
  const asyncNoop = async () => {};

  const studio = {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.13",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    get project() {
      return currentProject;
    },
    timeline: null,
    workspace: "photo",
    density: "laptop",
    viewportWidth: 1280,
    statusMessage: "準備完了",
    lastError: null,
    isDirty: false,
    projectFilePath: initialProject.filePath ?? null,
    selectedLayerId: initialProject.layers[initialProject.layers.length - 1]?.id ?? null,
    setSelectedLayerId: noop,
    loadedImages: new Map(),
    mediaAssets: [],
    mediaThumbUrls: new Map(),
    addLayerOfKind: asyncNoop,
    moveLayerOrder: asyncNoop,
    importPsdFromFile: asyncNoop,
    importPsdViaDialog: asyncNoop,
    updateLayer: async (
      layerId: string,
      patch: {
        name?: string;
        visible?: boolean;
        opacity?: number;
        blendMode?: LayerDto_Serialize["blendMode"];
        locked?: boolean;
      },
    ) => {
      updateCalls.push({ layerId, patch });
      currentProject = {
        ...currentProject,
        revision: currentProject.revision + 1,
        layers: currentProject.layers.map((layer) => {
          if (layer.id !== layerId) return layer;
          return {
            ...layer,
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.visible !== undefined ? { visible: patch.visible } : {}),
            ...(patch.opacity !== undefined ? { opacity: patch.opacity } : {}),
            ...(patch.blendMode !== undefined ? { blendMode: patch.blendMode } : {}),
            ...(patch.locked !== undefined ? { locked: patch.locked } : {}),
          };
        }),
      };
    },
  } as unknown as StudioStateController;

  return {
    studio,
    updateCalls,
    getProject: () => currentProject,
    setProject: (next: ProjectSnapshotDto_Serialize) => {
      currentProject = next;
    },
    getEffectiveLayers: () =>
      resolveEffectiveProject(currentProject, getPhotoProState())?.layers ?? currentProject.layers,
  };
}

async function createThumbnailFixtureProject(): Promise<ProjectSnapshotDto_Serialize> {
  const client = createBrowserStudioClient();
  const base = await client.createProject({
    name: "YouTube_Thumbnail_AB_Test",
    canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
  });

  const bgLayer: LayerDto_Serialize = {
    id: "layer_bg",
    name: "背景スタジオ写真",
    kind: "image",
    visible: true,
    opacity: 1,
    blendMode: "normal",
    sourcePath: "/samples/studio_bg.jpg",
    adjustment: base.masterAdjustment,
    locked: false,
    transform: { ...DEFAULT_LAYER_TRANSFORM },
  };
  const redHeadline: LayerDto_Serialize = {
    id: "layer_headline_red",
    name: "赤見出しテキスト",
    kind: "text",
    visible: true,
    opacity: 1,
    blendMode: "normal",
    sourcePath: null,
    adjustment: base.masterAdjustment,
    locked: false,
    transform: { ...DEFAULT_LAYER_TRANSFORM },
    textSpec: { ...DEFAULT_TEXT_SPEC, text: "衝撃の速報！", colorHex: "#ef4444" },
  };
  const blueHeadline: LayerDto_Serialize = {
    id: "layer_headline_blue",
    name: "青見出しテキスト",
    kind: "text",
    visible: false,
    opacity: 0.85,
    blendMode: "normal",
    sourcePath: null,
    adjustment: base.masterAdjustment,
    locked: false,
    transform: { ...DEFAULT_LAYER_TRANSFORM },
    textSpec: { ...DEFAULT_TEXT_SPEC, text: "徹底解説ガイド", colorHex: "#3b82f6" },
  };

  return {
    ...base,
    layers: [bgLayer, redHeadline, blueHeadline],
  };
}

describe("Issue #244: Photo レイヤーカンプ（サムネイル・バナー複数案比較切替）シナリオ", () => {
  afterEach(() => {
    photoProActions.resetPhotoProState();
    try {
      globalThis.localStorage?.clear();
    } catch {
      // Ignore cleanup errors when storage is absent
    }
  });

  it("シナリオ 1: 案 A（赤見出し表示）と案 B（青見出し表示・位置移動）を保存し、直接切替および前後送り（◀ / ▶）で表示・不透明度・配置差分が正確に復元される", async () => {
    installMockLocalStorage();
    const project = await createThumbnailFixtureProject();
    const harness = createStatefulStudioHarness(project);

    // 1. 初期状態（赤見出し ON / 青見出し OFF）を「案 A」として保存
    expect(suggestNextLayerCompName([])).toBe("案 A");
    const compA = captureLayerComp(suggestNextLayerCompName([]), harness.getEffectiveLayers(), {
      id: "comp_a",
      now: "2026-12-21T10:00:00.000Z",
    });
    expect(compA.name).toBe("案 A");
    expect(compA.layers).toHaveLength(3);
    expect(countLayerCompDiffs(compA, harness.getEffectiveLayers())).toBe(0);

    // 2. B案向けにレイヤーを編集：赤見出し OFF、青見出し ON・不透明度 95%・位置移動＆拡大＆回転
    await harness.studio.updateLayer("layer_headline_red", { visible: false });
    await harness.studio.updateLayer("layer_headline_blue", { visible: true, opacity: 0.95 });
    const blueLayer = harness.getEffectiveLayers().find((l) => l.id === "layer_headline_blue");
    expect(blueLayer).toBeDefined();
    if (!blueLayer) return;
    await executeSetLayerTransform(harness.studio, blueLayer, {
      offsetX: 120,
      offsetY: -40,
      scaleX: 1.15,
      scaleY: 1.15,
      rotationDeg: -5,
      flipX: false,
      flipY: false,
    });

    expect(suggestNextLayerCompName([compA])).toBe("案 B");
    const compB = captureLayerComp(
      suggestNextLayerCompName([compA]),
      harness.getEffectiveLayers(),
      {
        id: "comp_b",
        now: "2026-12-21T10:05:00.000Z",
      },
    );
    const comps = [compA, compB];
    expect(suggestNextLayerCompName(comps)).toBe("案 C");

    // 3. 「案 A」へ切り替え -> 赤見出し ON、青見出し OFF・不透明度 85%・配置リセットが実適用される
    const planToA = await executeLayerCompSwitch(
      harness.studio,
      compA,
      harness.getEffectiveLayers(),
    );
    expect(planToA.deltas).toHaveLength(2);
    const layersAtA = harness.getEffectiveLayers();
    expect(layersAtA.find((l) => l.id === "layer_headline_red")?.visible).toBe(true);
    expect(layersAtA.find((l) => l.id === "layer_headline_blue")?.visible).toBe(false);
    expect(layersAtA.find((l) => l.id === "layer_headline_blue")?.opacity).toBeCloseTo(0.85, 3);
    const blueTransformAtA = resolveEffectiveLayerTransform(
      layersAtA.find((l) => l.id === "layer_headline_blue"),
      getPhotoProState(),
    );
    expect(blueTransformAtA.offsetX).toBe(0);
    expect(blueTransformAtA.offsetY).toBe(0);
    expect(blueTransformAtA.scaleX).toBe(1);
    expect(blueTransformAtA.rotationDeg).toBe(0);
    expect(countLayerCompDiffs(compA, layersAtA)).toBe(0);

    // 4. 「案 B」へ切り替え -> 青見出し ON・不透明度 95%・移動位置 (120, -40) へ復元される
    const planToB = await executeLayerCompSwitch(
      harness.studio,
      compB,
      harness.getEffectiveLayers(),
    );
    expect(planToB.deltas).toHaveLength(2);
    const layersAtB = harness.getEffectiveLayers();
    expect(layersAtB.find((l) => l.id === "layer_headline_red")?.visible).toBe(false);
    expect(layersAtB.find((l) => l.id === "layer_headline_blue")?.visible).toBe(true);
    expect(layersAtB.find((l) => l.id === "layer_headline_blue")?.opacity).toBeCloseTo(0.95, 3);
    const blueTransformAtB = resolveEffectiveLayerTransform(
      layersAtB.find((l) => l.id === "layer_headline_blue"),
      getPhotoProState(),
    );
    expect(blueTransformAtB.offsetX).toBe(120);
    expect(blueTransformAtB.offsetY).toBe(-40);
    expect(blueTransformAtB.scaleX).toBeCloseTo(1.15, 3);
    expect(blueTransformAtB.rotationDeg).toBe(-5);

    // 5. 前へ（◀）-> 案 A、次へ（▶）-> 案 B、さらに次へ（▶）-> 先頭の案 A へ循環する
    let activeId: string | null = compB.id;
    const prevTarget = stepLayerComp(comps, activeId, -1);
    expect(prevTarget?.id).toBe(compA.id);
    if (prevTarget) {
      await executeLayerCompSwitch(harness.studio, prevTarget, harness.getEffectiveLayers());
      activeId = prevTarget.id;
    }
    expect(harness.getEffectiveLayers().find((l) => l.id === "layer_headline_red")?.visible).toBe(
      true,
    );

    const nextTarget = stepLayerComp(comps, activeId, 1);
    expect(nextTarget?.id).toBe(compB.id);
    if (nextTarget) {
      await executeLayerCompSwitch(harness.studio, nextTarget, harness.getEffectiveLayers());
      activeId = nextTarget.id;
    }
    expect(harness.getEffectiveLayers().find((l) => l.id === "layer_headline_blue")?.visible).toBe(
      true,
    );

    const wrappedTarget = stepLayerComp(comps, activeId, 1);
    expect(wrappedTarget?.id).toBe(compA.id);

    // 6. 削除済みレイヤーは安全にスキップし、新規追加レイヤーはデフォルトで保持（オプション時は非表示化）
    const extraLayer: LayerDto_Serialize = {
      id: "layer_badge_new",
      name: "新着バッジ",
      kind: "solid_fill",
      visible: true,
      opacity: 1,
      blendMode: "normal",
      sourcePath: null,
      adjustment: project.masterAdjustment,
      locked: false,
    };
    const mutatedLayers = [
      ...harness.getEffectiveLayers().filter((l) => l.id !== "layer_bg"),
      extraLayer,
    ];
    const planKeepNew = computeLayerCompApplyPlan(compA, mutatedLayers);
    expect(planKeepNew.skippedDeletedLayerIds).toEqual(["layer_bg"]);
    expect(planKeepNew.untrackedNewLayerIds).toEqual(["layer_badge_new"]);
    expect(planKeepNew.deltas.some((d) => d.layerId === "layer_badge_new")).toBe(false);

    const planHideNew = computeLayerCompApplyPlan(compA, mutatedLayers, { hideNewLayers: true });
    expect(planHideNew.deltas.find((d) => d.layerId === "layer_badge_new")?.visible).toBe(false);
  });

  it("シナリオ 2: 案 A の編集中にレイヤーを変更すると差分 1 件を検知し、「現在の状態で更新」で上書き保存後に別案往復・プロジェクト再読込を跨いでも正確に復元される", async () => {
    const storage = installMockLocalStorage();
    const project = await createThumbnailFixtureProject();
    const harness = createStatefulStudioHarness(project);

    const compA = captureLayerComp("案 A", harness.getEffectiveLayers(), {
      id: "comp_a",
      now: "2026-12-21T11:00:00.000Z",
    });

    // 案 B を作成
    await harness.studio.updateLayer("layer_headline_red", { visible: false });
    await harness.studio.updateLayer("layer_headline_blue", { visible: true, opacity: 0.9 });
    const compB = captureLayerComp("案 B", harness.getEffectiveLayers(), {
      id: "comp_b",
      now: "2026-12-21T11:02:00.000Z",
    });

    // 案 A へ戻し、赤見出しの不透明度を 72% へ調整
    await executeLayerCompSwitch(harness.studio, compA, harness.getEffectiveLayers());
    expect(countLayerCompDiffs(compA, harness.getEffectiveLayers())).toBe(0);

    await harness.studio.updateLayer("layer_headline_red", { opacity: 0.72 });
    expect(countLayerCompDiffs(compA, harness.getEffectiveLayers())).toBe(1);

    // 差分検知が LayersPanel のバリエーション画面に「未保存の変更 (1)」「変更 1件」として表示される
    saveLayerComps(project.id, [compA, compB]);
    const dirtyPanelHtml = renderToStaticMarkup(
      createElement(LayersPanel, {
        studio: harness.studio,
        initialPanelTab: "comps",
        initialActiveCompId: compA.id,
      }),
    );
    expect(dirtyPanelHtml).toContain("未保存の変更 (1)");
    expect(dirtyPanelHtml).toContain("変更 1件");
    expect(dirtyPanelHtml).toContain("現在の状態で更新");

    // 「現在の状態で更新」で案 A を上書きし、ID・名前・作成日時を保持したまま永続化
    const updatedCompA = updateLayerComp(compA, harness.getEffectiveLayers(), {
      now: "2026-12-21T11:10:00.000Z",
    });
    expect(updatedCompA.id).toBe(compA.id);
    expect(updatedCompA.name).toBe("案 A");
    expect(updatedCompA.createdAt).toBe(compA.createdAt);
    expect(updatedCompA.updatedAt).toBe("2026-12-21T11:10:00.000Z");
    expect(countLayerCompDiffs(updatedCompA, harness.getEffectiveLayers())).toBe(0);

    // 名前変更・複製を含めて永続化キー shitateya:layerComps:v1:<projectId> へ保存
    const renamedCompB = renameLayerComp(compB, "案 B（青強調）", "2026-12-21T11:11:00.000Z");
    const duplicatedCompA = duplicateLayerComp(updatedCompA, [updatedCompA, renamedCompB], {
      id: "comp_a_copy",
      now: "2026-12-21T11:12:00.000Z",
    });
    expect(duplicatedCompA.name).toBe("案 A のコピー");

    saveLayerComps(project.id, [updatedCompA, renamedCompB, duplicatedCompA]);
    expect(storage.getItem(getLayerCompsStorageKey(project.id))).not.toBeNull();

    // 案 B へ切り替えた後、プロジェクト再読み込み相当で loadLayerComps(project.id) から復元して案 A へ戻す
    await executeLayerCompSwitch(harness.studio, renamedCompB, harness.getEffectiveLayers());
    expect(harness.getEffectiveLayers().find((l) => l.id === "layer_headline_red")?.visible).toBe(
      false,
    );

    const reloadedComps = loadLayerComps(project.id);
    expect(reloadedComps).toHaveLength(3);
    expect(reloadedComps.map((item) => item.name)).toEqual([
      "案 A",
      "案 B（青強調）",
      "案 A のコピー",
    ]);

    const reloadedCompA = reloadedComps[0];
    await executeLayerCompSwitch(harness.studio, reloadedCompA, harness.getEffectiveLayers());
    const restoredRed = harness.getEffectiveLayers().find((l) => l.id === "layer_headline_red");
    expect(restoredRed?.visible).toBe(true);
    expect(restoredRed?.opacity).toBeCloseTo(0.72, 3);
    expect(countLayerCompDiffs(reloadedCompA, harness.getEffectiveLayers())).toBe(0);
  });

  it("シナリオ 3: LayersPanel のコンパクト切替タブとバリエーション一覧が純日本語で描画され、英語専門用語・内部 ID の露出がなく実レイヤー更新コールバックへ配線される", async () => {
    installMockLocalStorage();
    const project = await createThumbnailFixtureProject();
    const harness = createStatefulStudioHarness(project);

    const compA = captureLayerComp("案 A", harness.getEffectiveLayers(), {
      id: "comp_internal_alpha",
      now: "2026-12-21T12:00:00.000Z",
    });
    await harness.studio.updateLayer("layer_headline_red", { visible: false });
    await harness.studio.updateLayer("layer_headline_blue", { visible: true, opacity: 0.65 });
    const blueLayer = harness.getEffectiveLayers().find((l) => l.id === "layer_headline_blue");
    if (blueLayer) {
      await executeSetLayerTransform(harness.studio, blueLayer, {
        offsetX: -64,
        offsetY: 32,
        scaleX: 1.1,
        scaleY: 1.1,
        rotationDeg: 4,
        flipX: false,
        flipY: false,
      });
    }
    const compB = captureLayerComp("案 B", harness.getEffectiveLayers(), {
      id: "comp_internal_beta",
      now: "2026-12-21T12:05:00.000Z",
    });
    saveLayerComps(project.id, [compA, compB]);

    // 1. 通常レイヤータブにコンパクト切替タブ「レイヤー | バリエーション (2)」が表示される
    const layersTabHtml = renderToStaticMarkup(
      createElement(LayersPanel, { studio: harness.studio }),
    );
    expect(layersTabHtml).toContain('data-testid="layers-panel-mode-tabs"');
    expect(layersTabHtml).toContain('data-testid="layers-panel-tab-layers"');
    expect(layersTabHtml).toContain('data-testid="layers-panel-tab-comps"');
    expect(layersTabHtml).toContain("バリエーション (2)");
    expect(layersTabHtml).toContain("背景スタジオ写真");

    // 2. バリエーションタブ描画：純日本語 UI・shrink-0 崩れ防止・内部 ID / 英語専門用語の非露出
    const compsTabHtml = renderToStaticMarkup(
      createElement(LayersPanel, {
        studio: harness.studio,
        initialPanelTab: "comps",
        initialActiveCompId: compB.id,
      }),
    );
    expect(compsTabHtml).toContain('data-testid="layer-comps-panel"');
    expect(compsTabHtml).toContain('data-testid="layer-comp-save-btn"');
    expect(compsTabHtml).toContain('data-testid="layer-comp-prev-btn"');
    expect(compsTabHtml).toContain('data-testid="layer-comp-next-btn"');
    expect(compsTabHtml).toContain("保存");
    expect(compsTabHtml).toContain("表示");
    expect(compsTabHtml).toContain("不透明度");
    expect(compsTabHtml).toContain("配置");
    expect(compsTabHtml).toContain("適用");
    expect(compsTabHtml).toContain("現在の状態で更新");
    expect(compsTabHtml).toContain("案 A");
    expect(compsTabHtml).toContain("案 B");
    expect(compsTabHtml).toContain("shrink-0");

    // テキストノードに英語専門用語や生 ID が露出していないことを検証
    const visibleText = compsTabHtml.replace(/<[^>]+>/g, " ");
    expect(visibleText).not.toMatch(
      /\b(Layer Comp|Snapshot|Visibility|Opacity|Position|Duplicate)\b/i,
    );
    expect(visibleText).not.toContain("comp_internal_alpha");
    expect(visibleText).not.toContain("comp_internal_beta");
    expect(visibleText).not.toContain("layer_headline_red");

    // 3. 実レイヤー更新コールバック（visibility / opacity / transform / onApplyLayerComp）が全件発火する
    const visibilityEvents: Array<{ layerId: string; visible: boolean }> = [];
    const opacityEvents: Array<{ layerId: string; opacity: number }> = [];
    const transformEvents: Array<{ layerId: string; transform: LayerTransformDto }> = [];
    const appliedComps: Array<{ comp: LayerComp; plan: LayerCompApplyPlan }> = [];

    const appliedPlan = await executeLayerCompSwitch(
      harness.studio,
      compA,
      harness.getEffectiveLayers(),
      {
        onToggleVisibility: (layerId, visible) => {
          visibilityEvents.push({ layerId, visible });
        },
        onSetOpacity: (layerId, opacity) => {
          opacityEvents.push({ layerId, opacity });
        },
        onUpdateTransform: (layerId, transform) => {
          transformEvents.push({ layerId, transform });
        },
        onApplyLayerComp: (comp, plan) => {
          appliedComps.push({ comp, plan });
        },
      },
    );

    expect(appliedPlan.compId).toBe(compA.id);
    expect(visibilityEvents).toEqual([
      { layerId: "layer_headline_red", visible: true },
      { layerId: "layer_headline_blue", visible: false },
    ]);
    expect(opacityEvents).toEqual([{ layerId: "layer_headline_blue", opacity: 0.85 }]);
    expect(transformEvents).toHaveLength(1);
    expect(transformEvents[0]?.layerId).toBe("layer_headline_blue");
    expect(transformEvents[0]?.transform.offsetX).toBe(0);
    expect(transformEvents[0]?.transform.offsetY).toBe(0);
    expect(appliedComps).toHaveLength(1);
    expect(appliedComps[0]?.comp.name).toBe("案 A");
  });
});
