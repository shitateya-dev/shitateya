import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { applyCreativePresetToStudio } from "../app/useStudioState";
import {
  getPhotoProState,
  photoProActions,
  resolveLayerStyle,
  resolveProjectSmartFilters,
} from "../features/photo/photoProStore";
import {
  ACTION_MACROS_STORAGE_KEY,
  ActionRecorderSession,
  ActionsMacroPanel,
  BUILT_IN_ACTION_MACROS,
  clearActionMacrosStorage,
  duplicateActionMacro,
  findBuiltinPreset,
  loadActionMacros,
  type MacroActionStep,
  moveMacroStep,
  PresetsStudioPanel,
  parseActionMacrosJson,
  removeMacroStep,
  runActionMacroSequential,
  saveActionMacros,
  serializeActionMacrosJson,
  toggleMacroStep,
} from "../features/presets";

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
    writable: true,
    value: createMemoryStorage(),
  });
  clearActionMacrosStorage();
  photoProActions.resetPhotoProState();
});

afterEach(() => {
  clearActionMacrosStorage();
  photoProActions.resetPhotoProState();
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  } else {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});

describe("操作記録・アクション一括再生スタジオ シナリオ (Issue #278)", () => {
  it("シナリオ 1: 定番アクション『YouTube サムネ一発仕上げ』で手順 2 を無効化・手順 3 を先頭へ並べ替えて一括実行すると、有効手順のみが新しい順番で実行される", async () => {
    // 1. 定番 5 アクションが揃っており、『YouTube サムネ一発仕上げ』を選べる
    const allMacros = loadActionMacros();
    expect(BUILT_IN_ACTION_MACROS).toHaveLength(5);
    expect(allMacros.map((m) => m.name)).toEqual([
      "YouTube サムネ一発仕上げ",
      "商品写真クリーン仕上げ",
      "シネマ風フィルム仕上げ",
      "ポートレート透明感レタッチ",
      "ショート動画テンポ仕上げ",
    ]);

    const ytMacro = allMacros.find((m) => m.name === "YouTube サムネ一発仕上げ");
    expect(ytMacro).toBeDefined();
    if (!ytMacro) return;
    expect(ytMacro.steps).toHaveLength(3);
    expect(ytMacro.steps.map((s) => s.labelJa)).toEqual([
      "明るさ＆コントラスト強調",
      "輪郭シャープ",
      "強調ドロップシャドウ＆白縁",
    ]);

    // 2. 手順 2（輪郭シャープ）を無効化し、手順 3（強調ドロップシャドウ＆白縁）を 2 段上げて手順 1 の前へ移動
    const step2Id = ytMacro.steps[1].id;
    const step3Id = ytMacro.steps[2].id;

    const toggled = toggleMacroStep(ytMacro, step2Id);
    expect(toggled.steps[1].enabled).toBe(false);

    const movedOnce = moveMacroStep(toggled, step3Id, -1);
    const reordered = moveMacroStep(movedOnce, step3Id, -1);
    expect(reordered.steps.map((s) => s.labelJa)).toEqual([
      "強調ドロップシャドウ＆白縁",
      "明るさ＆コントラスト強調",
      "輪郭シャープ",
    ]);
    expect(reordered.steps.map((s) => s.enabled)).toEqual([true, true, false]);

    // 元の定番オブジェクトは不変のまま保たれる
    expect(ytMacro.steps[0].labelJa).toBe("明るさ＆コントラスト強調");
    expect(ytMacro.steps[1].enabled).toBe(true);

    // 3. ワンクリック一括実行 → 有効手順 2 件のみが新しい順番通りに実行され、無効手順 1 件はスキップされる
    const executedOrder: string[] = [];
    const summary = await runActionMacroSequential(reordered, (step) => {
      executedOrder.push(`${step.kind}:${step.labelJa}`);
    });

    expect(executedOrder).toEqual([
      "photo_layer_style:強調ドロップシャドウ＆白縁",
      "photo_color_grade:明るさ＆コントラスト強調",
    ]);
    expect(summary.appliedCount).toBe(2);
    expect(summary.skippedCount).toBe(1);
    expect(summary.failedCount).toBe(0);
    expect(summary.stepResults.map((r) => r.status)).toEqual(["applied", "applied", "skipped"]);
    expect(summary.summaryJa).toBe(
      "「YouTube サムネ一発仕上げ」を実行しました（適用 2件 / スキップ 1件）",
    );
  });

  it("シナリオ 2: 『マイ定番仕上げ』を操作記録して保存→再読み込み後も保持され、複製・手順削除・JSON 書き出し／読み込みで別環境へ受け渡せる", () => {
    // 1. 記録開始 → 2 手順を記録 → 記録停止で localStorage (shitateya:actionsMacro:v1) へ自動保存
    const session = new ActionRecorderSession();
    const started = session.startRecording("マイ定番仕上げ", "both");
    expect(started.active).toBe(true);
    expect(started.name).toBe("マイ定番仕上げ");

    const rec1 = session.recordStep({
      kind: "photo_color_grade",
      labelJa: "明るさ＆コントラスト強調",
      params: { exposure: 0.22, contrast: 0.24, saturation: 0.16, temperature: 0.05 },
    });
    const rec2 = session.recordStep({
      kind: "photo_smart_filter",
      labelJa: "周辺減光",
      params: { filter: "vignette", amount: -34, midpoint: 55, feather: 60 },
    });
    expect(rec1).not.toBeNull();
    expect(rec2).not.toBeNull();
    expect(session.getState().steps).toHaveLength(2);

    const saved = session.stopRecording();
    expect(saved).not.toBeNull();
    if (!saved) return;
    expect(saved.name).toBe("マイ定番仕上げ");
    expect(saved.category).toBe("both");
    expect(saved.builtIn).toBe(false);
    expect(saved.steps).toHaveLength(2);
    expect(session.getState().active).toBe(false);

    // 2. 再読み込み（loadActionMacros）で永続化された独自アクションが復元される
    const rawStored = globalThis.localStorage.getItem(ACTION_MACROS_STORAGE_KEY);
    expect(rawStored).toBeTruthy();
    const reloaded = loadActionMacros();
    const foundReloaded = reloaded.find((m) => m.name === "マイ定番仕上げ");
    expect(foundReloaded).toBeDefined();
    expect(foundReloaded?.steps.map((s) => s.labelJa)).toEqual([
      "明るさ＆コントラスト強調",
      "周辺減光",
    ]);

    // 3. 複製・手順削除ヘルパーが安全に動作する
    const duplicated = duplicateActionMacro(saved);
    expect(duplicated.id).not.toBe(saved.id);
    expect(duplicated.name).toBe("マイ定番仕上げ（複製）");
    expect(duplicated.steps).toHaveLength(2);

    const trimmed = removeMacroStep(duplicated, duplicated.steps[1].id);
    expect(trimmed.steps).toHaveLength(1);
    expect(trimmed.steps[0].labelJa).toBe("明るさ＆コントラスト強調");

    // 4. JSON 書き出し → ストレージ初期化（別環境想定） → JSON 読み込みで完全復元される
    const exportedJson = serializeActionMacrosJson([saved]);
    clearActionMacrosStorage();
    expect(loadActionMacros().some((m) => m.name === "マイ定番仕上げ")).toBe(false);

    const parsed = parseActionMacrosJson(exportedJson);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.macros).toHaveLength(1);
    expect(parsed.macros[0].name).toBe("マイ定番仕上げ");
    expect(parsed.macros[0].steps.map((s) => s.labelJa)).toEqual([
      "明るさ＆コントラスト強調",
      "周辺減光",
    ]);

    saveActionMacros(parsed.macros);
    const afterImportReload = loadActionMacros();
    expect(afterImportReload.some((m) => m.name === "マイ定番仕上げ")).toBe(true);

    // 5. 壊れた JSON や不正構造は日本語エラーで安全に拒否される
    const brokenSyntax = parseActionMacrosJson("{broken json");
    expect(brokenSyntax.ok).toBe(false);
    if (!brokenSyntax.ok) {
      expect(brokenSyntax.errorJa).toContain("形式が正しくありません");
    }

    const emptyPayload = parseActionMacrosJson('{"macros":[]}');
    expect(emptyPayload.ok).toBe(false);
    if (!emptyPayload.ok) {
      expect(emptyPayload.errorJa).toContain("読み込めるアクションが含まれていません");
    }

    const invalidStepKind = parseActionMacrosJson(
      JSON.stringify({
        macros: [
          {
            id: "bad_1",
            name: "不正アクション",
            category: "photo",
            steps: [{ id: "s1", kind: "unknown_kind", labelJa: "不正", enabled: true, params: {} }],
          },
        ],
      }),
    );
    expect(invalidStepKind.ok).toBe(false);
    if (!invalidStepKind.ok) {
      expect(invalidStepKind.errorJa).toContain("不正な項目");
    }
  });

  it("シナリオ 3: PresetsStudioPanel が『カタログ』と『アクション記録』を純日本語 UI で切り替え描画し、内部 ID を一切露出せず実 Photo/Timeline へ一括適用できる", async () => {
    // 1. デフォルト（カタログ）では既存プリセットブラウザ＋チューナー＋両タブピルが描画される
    const catalogHtml = renderToStaticMarkup(createElement(PresetsStudioPanel));
    expect(catalogHtml).toContain('data-testid="presets-studio-panel"');
    expect(catalogHtml).toContain('data-testid="presets-studio-tab-catalog"');
    expect(catalogHtml).toContain('data-testid="presets-studio-tab-actions"');
    expect(catalogHtml).toContain("カタログ");
    expect(catalogHtml).toContain("アクション記録");
    expect(catalogHtml).toContain('data-testid="presets-browser-panel"');
    expect(catalogHtml).toContain('data-testid="preset-tuner-panel"');

    // 2. 『アクション記録』タブ描画: 全 5 定番アクション・操作記録バー・一括実行・書き出し／読み込みが純日本語で描画され、生 ID が露出しない
    const actionsStudioHtml = renderToStaticMarkup(
      createElement(PresetsStudioPanel, {
        activeStudioMode: "photo",
        initialViewTab: "actions",
      }),
    );
    expect(actionsStudioHtml).toContain('data-testid="actions-macro-panel"');
    expect(actionsStudioHtml).toContain("操作記録・アクション一括再生");
    expect(actionsStudioHtml).toContain("記録開始");
    expect(actionsStudioHtml).toContain("一括実行");
    expect(actionsStudioHtml).toContain("書き出し");
    expect(actionsStudioHtml).toContain("読み込み");
    expect(actionsStudioHtml).toContain("YouTube サムネ一発仕上げ");
    expect(actionsStudioHtml).toContain("商品写真クリーン仕上げ");
    expect(actionsStudioHtml).toContain("シネマ風フィルム仕上げ");
    expect(actionsStudioHtml).toContain("ポートレート透明感レタッチ");
    expect(actionsStudioHtml).toContain("ショート動画テンポ仕上げ");
    expect(actionsStudioHtml).toContain("3/3 手順");
    expect(actionsStudioHtml).toContain("shrink-0");

    // 内部 ID（builtin_* や内部ステップ種別キー）が UI に露出していないこと
    expect(actionsStudioHtml).not.toContain("builtin_");
    expect(actionsStudioHtml).not.toContain("photo_color_grade");
    expect(actionsStudioHtml).not.toContain("photo_smart_filter");
    expect(actionsStudioHtml).not.toContain("photo_layer_style");
    expect(actionsStudioHtml).not.toContain("timeline_preset");
    expect(actionsStudioHtml).not.toContain("timeline_color_look");
    expect(actionsStudioHtml).not.toContain("subtitle_style");

    // ActionsMacroPanel 単体描画も同様にクリーン
    const directPanelHtml = renderToStaticMarkup(
      createElement(ActionsMacroPanel, { activeStudioMode: "timeline" }),
    );
    expect(directPanelHtml).toContain('data-testid="actions-macro-panel"');
    expect(directPanelHtml).not.toContain("builtin_");

    // 3. 実スタジオ環境（Photo ＆ Timeline）に対してアクションを一括実行し、色調・スマートフィルター・レイヤー効果・字幕が実際に反映される
    const client = createBrowserStudioClient();
    let project = await client.createProject({
      name: "Actions_Macro_E2E",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    project = await client.addLayer({
      projectId: project.id,
      name: "サムネ背景",
      kind: "image",
      sourcePath: "/samples/thumb.png",
    });
    const mediaAdded = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/samples/short_clip.mp4"],
    });
    project = mediaAdded.project;
    let timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: mediaAdded.addedAssets[0].id, durationMs: 5000 }],
      placementMode: "append",
    });
    const targetLayerId = project.layers[project.layers.length - 1].id;
    const v1Clip = timeline.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(v1Clip).toBeDefined();
    if (!v1Clip) return;

    const studioExecutor = vi.fn(async (step: MacroActionStep) => {
      if (step.kind === "photo_color_grade") {
        project = await client.applyMasterAdjustment({
          projectId: project.id,
          adjustment: {
            ...project.masterAdjustment,
            exposure: Number(step.params.exposure ?? 0),
            contrast: Number(step.params.contrast ?? 0),
            saturation: Number(step.params.saturation ?? 0),
            temperature: Number(step.params.temperature ?? 0),
          },
        });
      } else if (step.kind === "photo_smart_filter") {
        photoProActions.addSmartFilter("unsharp_mask", project.id);
      } else if (step.kind === "photo_layer_style") {
        photoProActions.applyLayerStylePresetToLayer(targetLayerId, "youtube-punch-title");
      } else if (step.kind === "timeline_preset" || step.kind === "subtitle_style") {
        const presetId = String(step.params.presetId ?? "");
        const preset = findBuiltinPreset(presetId);
        expect(preset).not.toBeNull();
        if (preset) {
          const applied = await applyCreativePresetToStudio(preset, {
            client,
            project,
            timeline,
            workspace: "timeline",
            selectedTrackId: "v1",
            selectedClipId: v1Clip.id,
            selectedSubtitleCueId: null,
            playheadMs: 0,
          });
          project = applied.project;
          if (applied.timeline) {
            timeline = applied.timeline;
          }
        }
      } else if (step.kind === "timeline_color_look") {
        timeline = await client.updateClipAdjustment({
          projectId: project.id,
          trackId: "v1",
          clipId: v1Clip.id,
          adjustment: {
            exposure: Number(step.params.exposure ?? 0),
            contrast: Number(step.params.contrast ?? 0),
            highlights: 0,
            shadows: 0,
            saturation: Number(step.params.saturation ?? 0),
            temperature: Number(step.params.temperature ?? 0),
            tint: 0,
          },
        });
      }
    });

    // Photo アクション『YouTube サムネ一発仕上げ』を全 3 手順一括実行
    const ytMacro = BUILT_IN_ACTION_MACROS[0];
    const ytResult = await runActionMacroSequential(ytMacro, studioExecutor);
    expect(ytResult.appliedCount).toBe(3);
    expect(ytResult.skippedCount).toBe(0);
    expect(ytResult.summaryJa).toBe(
      "「YouTube サムネ一発仕上げ」を実行しました（適用 3件 / スキップ 0件）",
    );
    expect(project.masterAdjustment.exposure).toBeCloseTo(0.25, 2);
    expect(project.masterAdjustment.contrast).toBeCloseTo(0.28, 2);
    expect(resolveProjectSmartFilters(getPhotoProState(), project.id).filters).toHaveLength(1);
    expect(resolveLayerStyle(getPhotoProState(), targetLayerId).dropShadow.enabled).toBe(true);

    // Timeline アクション『ショート動画テンポ仕上げ』を全 3 手順一括実行
    const shortMacro = BUILT_IN_ACTION_MACROS[4];
    const shortResult = await runActionMacroSequential(shortMacro, studioExecutor);
    expect(shortResult.appliedCount).toBe(3);
    expect(shortResult.skippedCount).toBe(0);
    const updatedClip = timeline.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(updatedClip?.keyframes.length).toBeGreaterThan(0);
    expect(updatedClip?.adjustment?.saturation).toBeCloseTo(0.2, 2);
    const subTrack = timeline.tracks.find((t) => t.kind === "subtitle");
    expect(subTrack?.subtitleCues.length).toBeGreaterThan(0);
  });
});
