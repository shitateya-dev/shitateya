import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BEZIER_EASE_IN,
  BEZIER_EASE_IN_OUT,
  BEZIER_EASE_OUT,
  BEZIER_LINEAR,
  BEZIER_OVERSHOOT_POP,
  BEZIER_WHIP_SNAP,
  BezierCurveEditor,
  buildBezierCurveSvgPath,
  createBezierSvgLayout,
  curvePointToSvg,
  detectNamedBezierId,
  evaluateCubicBezier,
  filterPresets,
  getBuiltinPresets,
  getPresetLibraryState,
  NAMED_BEZIER_CURVES,
  PRESET_BROWSER_TABS,
  type PresetIpcBridge,
  PresetsBrowserPanel,
  PresetsStudioPanel,
  PresetTunerPanel,
  presetStoreActions,
  sampleCubicBezierPoints,
  svgPointToCurve,
  validateCreativePreset,
  validateCubicBezier,
} from "../features/presets";

afterEach(() => {
  presetStoreActions.resetPresetStore();
});

describe("統一プリセット 35 種ブラウザ・パラメータ分解チューナー・3 次ベジェ曲線エディタ 利用者シナリオ (Issue #29)", () => {
  it("シナリオ 1: 35 種ビルトイン標準カタログ網羅・全 8 カテゴリタブ分類・日英インクリメンタル検索", () => {
    const builtins = getBuiltinPresets();
    expect(builtins).toHaveLength(35);

    const seenIds = new Set<string>();
    for (const preset of builtins) {
      expect(preset.is_builtin).toBe(true);
      expect(seenIds.has(preset.id)).toBe(false);
      seenIds.add(preset.id);
      expect(validateCreativePreset(preset)).toBeNull();
    }

    // カテゴリ件数内訳: トランジション 11 / アニメーション 7 / エフェクト＆ルック 6 / 切り抜き・マスク 5 / 字幕 4 / 音響 2
    expect(filterPresets(builtins, { tab: "transition" })).toHaveLength(11);
    expect(filterPresets(builtins, { tab: "animation" })).toHaveLength(7);
    expect(filterPresets(builtins, { tab: "effect_look" })).toHaveLength(6);
    expect(filterPresets(builtins, { tab: "crop_mask" })).toHaveLength(5);
    expect(filterPresets(builtins, { tab: "subtitle_style" })).toHaveLength(4);
    expect(filterPresets(builtins, { tab: "audio_mix" })).toHaveLength(2);
    expect(filterPresets(builtins, { tab: "my_macros" })).toHaveLength(0);

    // 定番トランジション 11 種が欠けなく収録されている
    const transitionNames = filterPresets(builtins, { tab: "transition" }).map((p) => p.name);
    for (const expected of [
      "クロスディゾルブ",
      "黒ディップ",
      "白フラッシュ",
      "ホイップズームイン",
      "ホイップズームアウト",
      "スピン回転",
      "ブラーディゾルブ",
      "ライトリーク光漏れ",
      "RGB グリッチ",
      "フィルムバーン",
      "角度ワイプ",
    ]) {
      expect(transitionNames).toContain(expected);
    }

    // 日英インクリメンタル検索
    const whipEn = presetStoreActions.search({ text: "whip" });
    expect(whipEn.some((p) => p.id === "builtin_transition_whip_zoom_in")).toBe(true);
    expect(whipEn.some((p) => p.id === "builtin_transition_whip_zoom_out")).toBe(true);

    const rescueJp = presetStoreActions.search({ text: "暗所救済" });
    expect(rescueJp).toHaveLength(1);
    expect(rescueJp[0].id).toBe("builtin_look_bright_vivid_rescue");

    const duckingEn = presetStoreActions.search({ text: "ducking" });
    expect(duckingEn).toHaveLength(1);
    expect(duckingEn[0].id).toBe("builtin_audio_voice_ducking");
  });

  it("シナリオ 2: 3 次ベジェ曲線高精度評価・ドラッグ座標変換・6 種定番切替・SVG エディタ描画", () => {
    expect(NAMED_BEZIER_CURVES).toHaveLength(6);

    for (const option of NAMED_BEZIER_CURVES) {
      expect(validateCubicBezier(option.curve)).toBeNull();
      expect(evaluateCubicBezier(option.curve, 0)).toBe(0);
      expect(evaluateCubicBezier(option.curve, 1)).toBe(1);
      expect(detectNamedBezierId(option.curve)).toBe(option.id);
    }

    // 曲線特性（Rust bezier.rs と一致する評価精度）
    expect(Math.abs(evaluateCubicBezier(BEZIER_LINEAR, 0.37) - 0.37)).toBeLessThan(1e-10);
    expect(evaluateCubicBezier(BEZIER_EASE_IN, 0.25)).toBeLessThan(0.15);
    expect(evaluateCubicBezier(BEZIER_EASE_OUT, 0.25)).toBeGreaterThan(0.35);
    expect(Math.abs(evaluateCubicBezier(BEZIER_EASE_IN_OUT, 0.5) - 0.5)).toBeLessThan(1e-6);
    expect(evaluateCubicBezier(BEZIER_OVERSHOOT_POP, 0.65)).toBeGreaterThan(1.04);
    expect(evaluateCubicBezier(BEZIER_WHIP_SNAP, 0.2)).toBeLessThan(0.08);
    expect(Math.abs(evaluateCubicBezier(BEZIER_WHIP_SNAP, 0.5) - 0.5)).toBeLessThan(1e-6);
    expect(evaluateCubicBezier(BEZIER_WHIP_SNAP, 0.8)).toBeGreaterThan(0.92);

    // 範囲外 x 制御点はバリデーションで拒否
    expect(validateCubicBezier({ x1: 1.25, y1: 0, x2: 0.5, y2: 1 })).not.toBeNull();

    // SVG ドラッグ座標変換ラウンドトリップ（オーバーシュート領域 y=1.45 を含む）
    const layout = createBezierSvgLayout(BEZIER_OVERSHOOT_POP, 240, 176);
    const svgPt = curvePointToSvg(0.34, 1.45, layout);
    const backToCurve = svgPointToCurve(svgPt.svgX, svgPt.svgY, layout);
    expect(backToCurve.x).toBeCloseTo(0.34, 1);
    expect(backToCurve.y).toBeCloseTo(1.45, 1);

    // SVG 範囲外へドラッグしても x は [0, 1] にクランプされる
    const clampedLeft = svgPointToCurve(-999, svgPt.svgY, layout);
    const clampedRight = svgPointToCurve(999, svgPt.svgY, layout);
    expect(clampedLeft.x).toBe(0);
    expect(clampedRight.x).toBe(1);

    const sampled = sampleCubicBezierPoints(BEZIER_OVERSHOOT_POP, 32);
    expect(sampled).toHaveLength(33);
    const svgPath = buildBezierCurveSvgPath(BEZIER_OVERSHOOT_POP, layout, 32);
    expect(svgPath.startsWith("M ")).toBe(true);

    // BezierCurveEditor の描画に P1/P2 ハンドル・6 種定番ボタン・数値入力・動作ドットが含まれる
    const editorHtml = renderToStaticMarkup(
      createElement(BezierCurveEditor, {
        curve: BEZIER_OVERSHOOT_POP,
        durationMs: 420,
        onChange: () => {},
      }),
    );
    expect(editorHtml).toContain('data-testid="bezier-curve-editor"');
    expect(editorHtml).toContain('data-bezier-handle="p1"');
    expect(editorHtml).toContain('data-bezier-handle="p2"');
    expect(editorHtml).toContain('data-testid="bezier-preview-dot"');
    expect(editorHtml).toContain('data-testid="bezier-motion-track-dot"');
    for (const preset of NAMED_BEZIER_CURVES) {
      expect(editorHtml).toContain(`data-bezier-preset="${preset.id}"`);
    }
    expect(editorHtml).toContain('aria-label="ベジェ X1"');
    expect(editorHtml).toContain('aria-label="ベジェ Y2"');
  });

  it("シナリオ 3: ホイップズームイン分解チューニング→独自マクロ保存→複製→ビルトイン削除保護→JSON 入出力→削除", async () => {
    // 1. ビルトイン「ホイップズームイン」を選択し、異常な範囲外値は拒否されることを確認
    const selected = presetStoreActions.selectPreset("builtin_transition_whip_zoom_in");
    expect(selected.ok).toBe(true);

    const rejectedOutOfRange = presetStoreActions.tuneAndSaveMacro(
      "builtin_transition_whip_zoom_in",
      {
        new_id: "macro_invalid_zoom",
        parameter_overrides: {
          peak_zoom: { kind: "number", value: 12.5 },
        },
      },
    );
    expect(rejectedOutOfRange.ok).toBe(false);
    if (!rejectedOutOfRange.ok) {
      expect(rejectedOutOfRange.code).toBe("INVALID_SPEC");
    }

    // 2. ドラフト上で尺・3 次ベジェ曲線・数値パラメータ・構成エフェクト段を分解チューニング
    presetStoreActions.updateDraftDuration(260);
    presetStoreActions.updateDraftCurve({ x1: 0.9, y1: 0.0, x2: 0.12, y2: 1.08 });
    const baseWhip = getPresetLibraryState().draftPreset;
    const peakZoomParam = baseWhip.parameters.peak_zoom;
    expect(peakZoomParam?.kind).toBe("range");
    if (peakZoomParam?.kind === "range") {
      presetStoreActions.updateDraftParameter("peak_zoom", { ...peakZoomParam, value: 3.8 });
    }
    presetStoreActions.addDraftEffect({
      kind: "glow",
      enabled: true,
      intensity: 0.45,
      color_hex: "#ffe6b3",
      secondary: null,
      params: {},
    });
    expect(getPresetLibraryState().isDraftDirty).toBe(true);

    // 3. 独自マクロとして保存（任意 Tauri IPC ブリッジへの通知も検証）
    const saveBridgeSpy = vi.fn(async (p) => p);
    const deleteBridgeSpy = vi.fn(async () => {});
    const bridge: PresetIpcBridge = {
      saveCustomPreset: saveBridgeSpy,
      deletePreset: deleteBridgeSpy,
    };
    presetStoreActions.setIpcBridge(bridge);

    const saved = presetStoreActions.saveDraftAsCustomMacro({
      id: "macro_beat_whip_zoom",
      name: "ビート合わせ超速ホイップズーム",
      description: "サビ直前用に 260ms へ短縮し光彩を加えた独自ズームマクロ",
      tags: ["custom", "mv_hook"],
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.value.is_builtin).toBe(false);
    expect(saved.value.duration_ms).toBe(260);
    expect(saved.value.curve).toEqual({ x1: 0.9, y1: 0, x2: 0.12, y2: 1.08 });
    expect(saved.value.effects).toHaveLength(3);
    expect(saved.value.source_preset_ids).toContain("builtin_transition_whip_zoom_in");
    expect(saveBridgeSpy).toHaveBeenCalledTimes(1);

    // マイマクロタブに保存済みマクロが現れる
    const myMacros = presetStoreActions.search({ tab: "my_macros" });
    expect(myMacros).toHaveLength(1);
    expect(myMacros[0].id).toBe("macro_beat_whip_zoom");

    // 4. 複製して別バージョンの独自マクロを作成
    const duplicated = presetStoreActions.duplicatePreset("macro_beat_whip_zoom", {
      newId: "macro_beat_whip_zoom_v2",
      newName: "ビート合わせ超速ホイップズーム v2",
    });
    expect(duplicated.ok).toBe(true);
    if (!duplicated.ok) return;
    expect(duplicated.value.id).toBe("macro_beat_whip_zoom_v2");
    expect(duplicated.value.is_builtin).toBe(false);
    expect(duplicated.value.duration_ms).toBe(260);

    // 5. ビルトインプリセットの削除・上書きは厳格に保護される
    const deleteBuiltin = presetStoreActions.deletePreset("builtin_transition_whip_zoom_in");
    expect(deleteBuiltin.ok).toBe(false);
    if (!deleteBuiltin.ok) {
      expect(deleteBuiltin.code).toBe("BUILTIN_PROTECTED");
    }

    presetStoreActions.selectPreset("builtin_transition_whip_zoom_in");
    const updateBuiltin = presetStoreActions.updateSelectedCustomMacro();
    expect(updateBuiltin.ok).toBe(false);
    if (!updateBuiltin.ok) {
      expect(updateBuiltin.code).toBe("BUILTIN_PROTECTED");
    }

    // 6. JSON エクスポート → 新規環境へインポート → 重複拒否 → 上書き許可
    const exported = presetStoreActions.exportPresetJson("macro_beat_whip_zoom_v2");
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.value).toContain('"macro_beat_whip_zoom_v2"');
    expect(exported.value).toContain('"duration_ms": 260');

    // リセットした環境で JSON から復元
    presetStoreActions.resetPresetStore();
    expect(presetStoreActions.search({ tab: "my_macros" })).toHaveLength(0);

    const imported = presetStoreActions.importPresetJson(exported.value);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.value.id).toBe("macro_beat_whip_zoom_v2");
    expect(imported.value.effects).toHaveLength(3);

    const duplicateImport = presetStoreActions.importPresetJson(exported.value, {
      overwrite: false,
    });
    expect(duplicateImport.ok).toBe(false);
    if (!duplicateImport.ok) {
      expect(duplicateImport.code).toBe("ALREADY_EXISTS");
    }

    const overwriteImport = presetStoreActions.importPresetJson(exported.value, {
      overwrite: true,
    });
    expect(overwriteImport.ok).toBe(true);

    // 不正 JSON およびビルトイン ID へのインポートは拒否される
    const malformed = presetStoreActions.importPresetJson("{broken");
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.code).toBe("PARSE_ERROR");

    const forgedBuiltinImport = presetStoreActions.importPresetJson(exported.value, {
      overrideId: "builtin_transition_whip_zoom_in",
      overwrite: true,
    });
    expect(forgedBuiltinImport.ok).toBe(false);
    if (!forgedBuiltinImport.ok) expect(forgedBuiltinImport.code).toBe("BUILTIN_PROTECTED");

    // 7. 独自マクロの削除が成功する
    presetStoreActions.setIpcBridge(bridge);
    const deleted = presetStoreActions.deletePreset("macro_beat_whip_zoom_v2");
    expect(deleted.ok).toBe(true);
    expect(deleteBridgeSpy).toHaveBeenCalledWith("macro_beat_whip_zoom_v2");
    expect(presetStoreActions.getPreset("macro_beat_whip_zoom_v2")).toBeNull();
  });

  it("シナリオ 4: PresetsBrowserPanel / PresetTunerPanel / PresetsStudioPanel のプロ UI 描画と 1 クリック適用", () => {
    // 1. 独自マクロを 1 件追加した状態で統合スタジオパネルを描画
    presetStoreActions.selectPreset("builtin_transition_whip_zoom_in");
    presetStoreActions.updateDraftDuration(310);
    presetStoreActions.saveDraftAsCustomMacro({
      id: "macro_studio_demo",
      name: "スタジオ標準ホイップ",
    });

    const onApplySpy = vi.fn();
    const customPreset = presetStoreActions.getPreset("macro_studio_demo");
    expect(customPreset).not.toBeNull();
    if (customPreset) {
      presetStoreActions.applyPreset(customPreset, onApplySpy);
    }
    expect(onApplySpy).toHaveBeenCalledTimes(1);
    expect(getPresetLibraryState().lastAppliedPreset?.id).toBe("macro_studio_demo");

    // ブラウザパネルに全 8 タブ・検索欄・標準/独自バッジ・1 クリック適用ボタンが揃う
    const browserHtml = renderToStaticMarkup(createElement(PresetsBrowserPanel));
    expect(browserHtml).toContain('data-testid="presets-browser-panel"');
    expect(browserHtml).toContain('aria-label="プリセットを検索"');
    for (const tab of PRESET_BROWSER_TABS) {
      expect(browserHtml).toContain(`data-preset-tab="${tab.id}"`);
    }
    expect(browserHtml).toContain('data-preset-badge="builtin"');
    expect(browserHtml).toContain('data-preset-badge="custom"');
    expect(browserHtml).toContain('data-apply-preset="builtin_transition_whip_zoom_in"');
    expect(browserHtml).toContain('data-apply-preset="macro_studio_demo"');

    // チューナーパネル（独自マクロ選択時）に上書き保存・削除有効・JSON 書出/読込が表示される
    const customTunerHtml = renderToStaticMarkup(createElement(PresetTunerPanel));
    expect(customTunerHtml).toContain('data-testid="preset-tuner-panel"');
    expect(customTunerHtml).toContain('data-testid="bezier-curve-editor"');
    expect(customTunerHtml).toContain('data-testid="save-custom-macro-button"');
    expect(customTunerHtml).toContain('data-testid="update-custom-macro-button"');
    expect(customTunerHtml).toContain('data-testid="duplicate-preset-button"');
    expect(customTunerHtml).toContain('data-testid="export-json-button"');
    expect(customTunerHtml).toContain('data-testid="toggle-json-import-button"');
    expect(customTunerHtml).toContain("構成エフェクト段");
    expect(customTunerHtml).toContain("キーフレーム構成");

    // ビルトイン字幕スタイル選択時は削除保護＋字幕構成（配置・登場アニメ・色）が表示される
    presetStoreActions.selectPreset("builtin_subtitle_emphasis_box");
    const studioHtml = renderToStaticMarkup(createElement(PresetsStudioPanel));
    expect(studioHtml).toContain('data-testid="presets-studio-panel"');
    expect(studioHtml).toContain("標準プリセットは削除保護されています");
    expect(studioHtml).toContain("字幕スタイル構成");
    expect(studioHtml).toContain('aria-label="字幕配置"');
    expect(studioHtml).toContain('aria-label="字幕アニメーション"');

    // 切り抜き・マスク選択時はマスク形状選択肢が表示される
    presetStoreActions.selectPreset("builtin_mask_rounded_card");
    const maskTunerHtml = renderToStaticMarkup(createElement(PresetTunerPanel));
    expect(maskTunerHtml).toContain("切り抜き・マスク構成");
    expect(maskTunerHtml).toContain('aria-label="マスク形状"');
  });
});
