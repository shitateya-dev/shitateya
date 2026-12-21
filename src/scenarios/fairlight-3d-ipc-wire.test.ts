import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createBrowserFallbackAudio3dIpcBridge,
  createMockAudio3dIpcBridge,
  formatAudio3dIpcError,
  getDefaultAudio3dIpcBridge,
  mapFairlightPresetIdToRustSlug,
  type RustScene3DDto,
  runFairlightDspExportWorkflow,
  runFairlightSpectrumMeasureWorkflow,
  runScene3DAnimationVideoExportWorkflow,
  runScene3DFramePngExportWorkflow,
  runScene3DMeshInspectWorkflow,
  serializeFairlightChainToRustJson,
  serializeScene3DStateToRustJson,
  setAudio3dIpcBridgeForTesting,
} from "../features/audio/audio3dIpcBridge";
import {
  applyFairlightPreset,
  type RustAudioDspChainDto,
  updateEqBandInChain,
} from "../features/audio/audioDspTypes";
import { FairlightRackPanel } from "../features/audio/FairlightRackPanel";
import { Scene3DStudioPanel } from "../features/scene3d/Scene3DStudioPanel";
import { getScene3DState, scene3dActions } from "../features/scene3d/scene3dStore";
import type {
  AudioSpectrumAnalysisDto_Serialize,
  ExportScene3DAnimationVideoInput_Deserialize,
  InspectScene3DMeshFileInput,
  MeasureAudioDspSpectrumInput_Deserialize,
  ProcessAudioDspFileInput_Deserialize,
  RenderScene3DFramePngInput_Deserialize,
} from "../generated/bindings";

function buildSampleSpectrumAnalysis(): AudioSpectrumAnalysisDto_Serialize {
  return {
    durationSec: 4.2,
    sampleRateHz: 48_000,
    channels: 2,
    rmsDb: -16.4,
    peakDb: -1.2,
    leftRmsDb: -16.3,
    rightRmsDb: -16.6,
    dominantFrequencyHz: 1_020,
    eqResponseCurve: [
      { frequencyHz: 100, magnitudeDb: -2.0 },
      { frequencyHz: 1_000, magnitudeDb: 3.5 },
    ],
    spectrumBands: [
      { label: "Sub", lowHz: 20, highHz: 60, centerHz: 40, energyDb: -48.0 },
      { label: "Bass", lowHz: 60, highHz: 250, centerHz: 120, energyDb: -32.5 },
      { label: "LowMid", lowHz: 250, highHz: 500, centerHz: 350, energyDb: -22.0 },
      { label: "Mid", lowHz: 500, highHz: 2_000, centerHz: 1_000, energyDb: -14.2 },
      { label: "UpperMid", lowHz: 2_000, highHz: 4_000, centerHz: 3_000, energyDb: -18.5 },
      { label: "Presence", lowHz: 4_000, highHz: 8_000, centerHz: 6_000, energyDb: -24.1 },
      { label: "Brilliance", lowHz: 8_000, highHz: 14_000, centerHz: 11_000, energyDb: -31.0 },
      { label: "Air", lowHz: 14_000, highHz: 20_000, centerHz: 17_000, energyDb: -42.0 },
    ],
  };
}

describe("利用者シナリオ: Fairlight 音響 DSP & Fusion 3D 空間スタジオの Tauri IPC 実接続 (Issue #88 / #89)", () => {
  beforeEach(() => {
    scene3dActions.reset();
    setAudio3dIpcBridgeForTesting(null);
  });

  afterEach(() => {
    setAudio3dIpcBridgeForTesting(null);
  });

  it("シナリオ 1: Fairlight 画面から実音声ファイルへ FFmpeg DSP 適用書き出し＆実測 FFT スペクトラム取得を実行できる", async () => {
    const sampleMetrics = buildSampleSpectrumAnalysis();
    const processCalls: ProcessAudioDspFileInput_Deserialize[] = [];
    const measureCalls: MeasureAudioDspSpectrumInput_Deserialize[] = [];

    const mockBridge = createMockAudio3dIpcBridge({
      processAudioDspFile: vi.fn(async (input) => {
        processCalls.push(input);
        return {
          inputPath: input.inputPath,
          outputPath: input.outputPath,
          activeStageCount: 4,
          filterChain: "highpass=f=90,equalizer=f=3400:g=3.5,acompressor",
          metrics: sampleMetrics,
        };
      }),
      measureAudioDspSpectrum: vi.fn(async (input) => {
        measureCalls.push(input);
        return sampleMetrics;
      }),
    });

    // 声の明瞭化プリセットをベースに EQ 調整・オートメーション（重複/逆順時刻あり）を作成
    let chain = applyFairlightPreset("voice_clear");
    chain = updateEqBandInChain(chain, 3, {
      enabled: true,
      frequencyHz: 1_800,
      gainDb: 4.5,
      q: 1.3,
    });
    chain = {
      ...chain,
      volumeAutomation: {
        enabled: true,
        points: [
          { timeMs: 3_000, value: -6 },
          { timeMs: 0, value: 0 },
          { timeMs: 3_000, value: -4 },
        ],
      },
    };

    // 非破壊保護：入力と出力が同一パスの場合は IPC 実行前に拒否する
    await expect(
      runFairlightDspExportWorkflow({
        bridge: mockBridge,
        chain,
        inputPath: "/tmp/voice_raw.wav",
        outputPath: "/tmp/voice_raw.wav",
      }),
    ).rejects.toThrow("非破壊保護");
    expect(processCalls).toHaveLength(0);

    // 1. カスタム DSP チェーンを Rust AudioDspChain JSON として実音声へ適用書き出し
    const exportResult = await runFairlightDspExportWorkflow({
      bridge: mockBridge,
      chain,
      inputPath: "/tmp/voice_raw.wav",
      outputPath: "/tmp/voice_mastered.wav",
    });

    expect(exportResult.outputPath).toBe("/tmp/voice_mastered.wav");
    expect(exportResult.activeStageCount).toBe(4);
    expect(exportResult.metrics.rmsDb).toBeCloseTo(-16.4, 2);
    expect(processCalls).toHaveLength(1);
    expect(processCalls[0].presetSlug).toBeNull();
    expect(processCalls[0].chainJson).toBeTruthy();

    // Rust `audio_dsp::domain::AudioDspChain` の厳密な契約を検証
    const parsedChain = JSON.parse(processCalls[0].chainJson ?? "{}") as RustAudioDspChainDto;
    expect(parsedChain.enabled).toBe(true);
    expect(parsedChain.sample_rate_hz).toBe(48_000);
    expect(parsedChain.eq.bands).toHaveLength(6);
    expect(parsedChain.eq.bands.map((b) => b.band_type)).toEqual([
      "high_pass",
      "low_shelf",
      "peak",
      "peak",
      "peak",
      "high_shelf",
    ]);
    expect(parsedChain.eq.bands[3].frequency_hz).toBe(1_800);
    expect(parsedChain.eq.bands[3].gain_db).toBeCloseTo(4.5, 2);
    // オートメーション点が時刻昇順・厳密単調増加へ正規化されていること
    expect(parsedChain.volume_automation.enabled).toBe(true);
    expect(parsedChain.volume_automation.points).toEqual([
      { time_ms: 0, value: 0 },
      { time_ms: 3_000, value: -4 },
    ]);

    // 2. プリセットスラッグのみでの適用モード
    const presetOnlyChain = applyFairlightPreset("voice_clear");
    expect(mapFairlightPresetIdToRustSlug("voice_clear")).toBe("voice-clarity");
    expect(mapFairlightPresetIdToRustSlug("podcast_warm")).toBe("podcast");
    await runFairlightDspExportWorkflow({
      bridge: mockBridge,
      chain: presetOnlyChain,
      inputPath: "/tmp/voice_raw.wav",
      outputPath: "/tmp/voice_preset.wav",
      usePresetSlugOnly: true,
    });
    expect(processCalls[1].presetSlug).toBe("voice-clarity");
    expect(processCalls[1].chainJson).toBeNull();

    // 3. 実音声スペクトラム計測を実行し、8 帯域の EQ オーバーレイ用バーが生成されること
    const measured = await runFairlightSpectrumMeasureWorkflow({
      bridge: mockBridge,
      chain,
      inputPath: "/tmp/voice_mastered.wav",
      startSec: 0.2,
      endSec: 3.8,
    });

    expect(measureCalls).toHaveLength(1);
    expect(measureCalls[0].inputPath).toBe("/tmp/voice_mastered.wav");
    expect(measureCalls[0].startSec).toBe(0.2);
    expect(measureCalls[0].endSec).toBe(3.8);
    expect(measureCalls[0].previewChainJson).toBe(serializeFairlightChainToRustJson(chain));
    expect(measured.analysis.dominantFrequencyHz).toBe(1_020);
    expect(measured.spectrumBars).toHaveLength(8);
    for (let idx = 1; idx < measured.spectrumBars.length; idx += 1) {
      expect(measured.spectrumBars[idx].frequencyHz).toBeGreaterThan(
        measured.spectrumBars[idx - 1].frequencyHz,
      );
      expect(measured.spectrumBars[idx].level).toBeGreaterThanOrEqual(0);
      expect(measured.spectrumBars[idx].level).toBeLessThanOrEqual(1);
    }
  });

  it("シナリオ 2: 3D 空間スタジオから .obj/.glb 検査・透過 PNG 書き出し・3D 動画 MP4 書き出しを正しい Rust Scene3D DTO 契約で実行できる", async () => {
    const inspectCalls: InspectScene3DMeshFileInput[] = [];
    const pngCalls: RenderScene3DFramePngInput_Deserialize[] = [];
    const mp4Calls: ExportScene3DAnimationVideoInput_Deserialize[] = [];

    const mockBridge = createMockAudio3dIpcBridge({
      inspectScene3dMeshFile: vi.fn(async (input) => {
        inspectCalls.push(input);
        return {
          name: "studio_logo",
          path: input.path,
          vertexCount: 1_248,
          triangleCount: 416,
          boundingBox: {
            min: { x: -1.2, y: 0.0, z: -0.4 },
            max: { x: 1.2, y: 1.6, z: 0.4 },
            size: { x: 2.4, y: 1.6, z: 0.8 },
            center: { x: 0.0, y: 0.8, z: 0.0 },
          },
        };
      }),
      renderScene3dFramePng: vi.fn(async (input) => {
        pngCalls.push(input);
        return {
          outputPath: input.outputPath,
          width: input.width ?? 1280,
          height: input.height ?? 720,
          opaquePixels: 84_320,
          timeSecs: input.timeSecs,
        };
      }),
      exportScene3dAnimationVideo: vi.fn(async (input) => {
        mp4Calls.push(input);
        const dur = input.durationSecs ?? 6.0;
        return {
          outputPath: input.outputPath,
          frameCount: Math.round(dur * input.fps),
          fps: input.fps,
          durationSecs: dur,
          width: input.width ?? 1280,
          height: input.height ?? 720,
          format: input.format ?? "mp4_h264",
        };
      }),
    });

    // 日本語 3D 文字・キーフレーム（ease_in / linear）・カメラ KF・照明を設定
    const jpText = scene3dActions.addText3D("仕立て屋", { depth: 0.45, height: 1.1 });
    scene3dActions.setCurrentTimeMs(0);
    scene3dActions.recordObjectKeyframe(jpText.id, "linear", 0);
    scene3dActions.recordCameraKeyframe("ease_in_out", 0);

    scene3dActions.setCurrentTimeMs(1500);
    scene3dActions.updateObjectTransform(jpText.id, {
      position: { x: 0.8, y: 1.4, z: 0.2 },
      rotationDeg: { x: 10, y: 45, z: 0 },
    });
    scene3dActions.recordObjectKeyframe(jpText.id, "ease_in", 1500);
    scene3dActions.updateCamera({ yawDeg: 40, pitchDeg: 18, distance: 6.0 });
    scene3dActions.recordCameraKeyframe("ease_out", 1500);

    const currentScene = getScene3DState();

    // 1. .obj/.glb メッシュ検査
    const meshInfo = await runScene3DMeshInspectWorkflow({
      bridge: mockBridge,
      path: "/assets/studio_logo.glb",
    });
    expect(inspectCalls).toEqual([{ path: "/assets/studio_logo.glb" }]);
    expect(meshInfo.name).toBe("studio_logo");
    expect(meshInfo.vertexCount).toBe(1_248);
    expect(meshInfo.triangleCount).toBe(416);

    // 2. 透過 PNG 書き出し
    const pngRes = await runScene3DFramePngExportWorkflow({
      bridge: mockBridge,
      scene: currentScene,
      outputPath: "/tmp/shitateya_3d_t15.png",
      timeSecs: 1.5,
      width: 1280,
      height: 720,
      supersample: 2,
    });
    expect(pngRes.outputPath).toBe("/tmp/shitateya_3d_t15.png");
    expect(pngRes.width).toBe(1280);
    expect(pngRes.height).toBe(720);
    expect(pngRes.opaquePixels).toBe(84_320);
    expect(pngCalls).toHaveLength(1);
    expect(pngCalls[0].timeSecs).toBe(1.5);
    expect(pngCalls[0].supersample).toBe(2);

    // Rust `scene3d::domain::Scene3D` の厳密な契約を検証
    const parsedScene = JSON.parse(pngCalls[0].sceneJson) as RustScene3DDto;
    expect(parsedScene.duration_sec).toBeCloseTo(6.0, 2);
    expect(parsedScene.objects.length).toBeGreaterThanOrEqual(3);
    for (const obj of parsedScene.objects) {
      expect(obj.mesh.vertices.length).toBeGreaterThan(0);
      expect(obj.mesh.indices.length).toBeGreaterThanOrEqual(3);
      expect(obj.mesh.indices.length % 3).toBe(0);
      for (const idx of obj.mesh.indices) {
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(idx).toBeLessThan(obj.mesh.vertices.length);
      }
      expect(obj.material.base_color.a).toBeGreaterThanOrEqual(0);
      expect(obj.material.base_color.a).toBeLessThanOrEqual(1);
    }

    const serializedJpObj = parsedScene.objects.find((o) => o.id === jpText.id);
    expect(serializedJpObj).toBeDefined();
    expect(serializedJpObj?.keyframes).toHaveLength(2);
    expect(serializedJpObj?.keyframes[0].easing).toEqual({ kind: "linear" });
    expect(serializedJpObj?.keyframes[1].easing).toEqual({
      kind: "cubic_bezier",
      x1: 0.42,
      y1: 0.0,
      x2: 1.0,
      y2: 1.0,
    });

    // カメラ位置と注視点が一致していないこと & カメラ KF が変換されていること
    const dx = parsedScene.camera.target.x - parsedScene.camera.position.x;
    const dy = parsedScene.camera.target.y - parsedScene.camera.position.y;
    const dz = parsedScene.camera.target.z - parsedScene.camera.position.z;
    expect(dx * dx + dy * dy + dz * dz).toBeGreaterThan(0.1);
    expect(parsedScene.camera_keyframes).toHaveLength(2);
    expect(parsedScene.camera_keyframes[0].easing).toEqual({ kind: "ease_in_out" });
    expect(parsedScene.camera_keyframes[1].easing).toEqual({
      kind: "cubic_bezier",
      x1: 0.0,
      y1: 0.0,
      x2: 0.58,
      y2: 1.0,
    });

    // 平行光の向きが UI（光源向き）から Rust（光線進行方向）へ符号反転されていること
    expect(parsedScene.lighting.directional_lights[0].direction.x).toBeCloseTo(
      -currentScene.lighting.directional.direction.x,
      4,
    );
    expect(parsedScene.lighting.directional_lights[0].direction.y).toBeCloseTo(
      -currentScene.lighting.directional.direction.y,
      4,
    );
    expect(parsedScene.lighting.point_lights[0].range).toBeGreaterThan(0);

    // 3. 3D アニメーション MP4 書き出し
    const mp4Res = await runScene3DAnimationVideoExportWorkflow({
      bridge: mockBridge,
      scene: currentScene,
      outputPath: "/tmp/shitateya_3d_anim.mp4",
      startSecs: 0,
      durationSecs: 2.0,
      fps: 30,
      format: "mp4_h264",
      width: 1920,
      height: 1080,
    });
    expect(mp4Res.outputPath).toBe("/tmp/shitateya_3d_anim.mp4");
    expect(mp4Res.frameCount).toBe(60);
    expect(mp4Res.fps).toBe(30);
    expect(mp4Res.format).toBe("mp4_h264");
    expect(mp4Calls).toHaveLength(1);
    expect(mp4Calls[0].sceneJson).toBe(serializeScene3DStateToRustJson(currentScene));
  });

  it("シナリオ 3: ブラウザフォールバックではプリセット/EQ 曲線を安全に応答し、実ファイル処理は案内エラーを返す", async () => {
    const browserBridge = createBrowserFallbackAudio3dIpcBridge();
    expect(browserBridge.mode).toBe("browser");
    expect(getDefaultAudio3dIpcBridge().mode).toBe("browser");

    // プリセット一覧＆対数 EQ 応答曲線はブラウザ環境でも動作する
    const presets = await browserBridge.listAudioDspPresets();
    expect(presets).toHaveLength(6);
    const curve = await browserBridge.evaluateAudioDspCurve({
      chainJson: presets[0].chainJson,
      numPoints: 64,
    });
    expect(curve.points).toHaveLength(64);
    expect(curve.activeStageCount).toBeGreaterThanOrEqual(2);

    // 実ファイル処理・Rust 書き出し系は分かりやすい日本語メッセージで案内する
    await expect(
      browserBridge.processAudioDspFile({
        inputPath: "/a.wav",
        outputPath: "/b.wav",
        chainJson: presets[0].chainJson,
      }),
    ).rejects.toThrow("デスクトップ版（Tauri）");
    await expect(browserBridge.measureAudioDspSpectrum({ inputPath: "/a.wav" })).rejects.toThrow(
      "デスクトップ版（Tauri）",
    );
    await expect(browserBridge.inspectScene3dMeshFile({ path: "/a.obj" })).rejects.toThrow(
      "デスクトップ版（Tauri）",
    );
    await expect(
      browserBridge.renderScene3dFramePng({
        sceneJson: "{}",
        timeSecs: 0,
        outputPath: "/a.png",
      }),
    ).rejects.toThrow("デスクトップ版（Tauri）");
    await expect(
      browserBridge.exportScene3dAnimationVideo({
        sceneJson: "{}",
        durationSecs: 2,
        fps: 30,
        outputPath: "/a.mp4",
      }),
    ).rejects.toThrow("デスクトップ版（Tauri）");

    // AppError フォーマット検証
    expect(formatAudio3dIpcError({ code: "invalid_input", message: "bad path" })).toBe(
      "[invalid_input] bad path",
    );
    expect(formatAudio3dIpcError(new Error("ffmpeg missing"))).toBe("ffmpeg missing");
  });

  it("シナリオ 4: FairlightRackPanel と Scene3DStudioPanel の拡張 IPC 操作バーが SSR で正常描画され既存 UI と後方互換を維持する", () => {
    const mockBridge = createMockAudio3dIpcBridge({
      pickOpenFilePath: async () => "/tmp/selected.wav",
      pickSaveFilePath: async () => "/tmp/out.wav",
    });

    const fairlightHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        targetLabel: "A1 ナレーション",
        ipcBridge: mockBridge,
        defaultAudioInputPath: "/tmp/voice.wav",
        defaultAudioOutputPath: "/tmp/voice_dsp.wav",
      }),
    );
    expect(fairlightHtml).toContain('data-testid="fairlight-rack-panel"');
    expect(fairlightHtml).toContain('data-testid="fairlight-rust-ipc-bar"');
    expect(fairlightHtml).toContain('data-ipc-mode="mock"');
    expect(fairlightHtml).toContain('data-testid="fairlight-ipc-input-path"');
    expect(fairlightHtml).toContain('data-testid="fairlight-ipc-output-path"');
    expect(fairlightHtml).toContain('data-testid="fairlight-ipc-export-btn"');
    expect(fairlightHtml).toContain("実音声ファイルへ DSP 適用書き出し");
    expect(fairlightHtml).toContain('data-testid="fairlight-ipc-measure-btn"');
    expect(fairlightHtml).toContain("実音声スペクトラム計測");
    expect(fairlightHtml).toContain('data-testid="fairlight-ipc-pick-input"');
    expect(fairlightHtml).toContain('data-testid="fairlight-ipc-pick-output"');

    const scene3dCollapsedHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, {
        ipcBridge: mockBridge,
        defaultMeshInspectPath: "/assets/hero.glb",
      }),
    );
    expect(scene3dCollapsedHtml).toContain('data-scene3d-studio-panel="true"');
    expect(scene3dCollapsedHtml).toContain('data-testid="scene3d-export-drawer-toggle"');
    expect(scene3dCollapsedHtml).toContain("詳細書き出し・連携");
    expect(scene3dCollapsedHtml).not.toContain('data-testid="scene3d-export-drawer"');

    const scene3dHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, {
        ipcBridge: mockBridge,
        initialExportDrawerOpen: true,
        defaultMeshInspectPath: "/assets/hero.glb",
      }),
    );
    expect(scene3dHtml).toContain('data-scene3d-studio-panel="true"');
    expect(scene3dHtml).toContain('data-testid="scene3d-export-drawer"');
    expect(scene3dHtml).toContain('data-ipc-mode="mock"');
    expect(scene3dHtml).toContain('data-testid="scene3d-ipc-inspect-btn"');
    expect(scene3dHtml).toContain("モデル形状チェック");
    expect(scene3dHtml).toContain('data-testid="scene3d-ipc-png-btn"');
    expect(scene3dHtml).toContain("静止画PNG保存");
    expect(scene3dHtml).toContain('data-testid="scene3d-ipc-mp4-btn"');
    expect(scene3dHtml).toContain("回転動画書き出し");
    expect(scene3dHtml).toContain('data-testid="scene3d-ipc-resolution"');
    expect(scene3dHtml).toContain('data-testid="scene3d-ipc-fps"');
    expect(scene3dHtml).toContain('data-testid="scene3d-ipc-pick-mesh"');
  });
});
