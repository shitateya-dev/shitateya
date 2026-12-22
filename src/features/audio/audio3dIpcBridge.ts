/**
 * Fairlight 音響 DSP（Issue #88）および Fusion 3D 空間スタジオ（Issue #89）の
 * フロントエンド ↔ Tauri Rust IPC 統一ブリッジ＆DTO 変換モジュール。
 *
 * - デスクトップ（Tauri）実行時は `src/generated/bindings.ts` の実 Rust コマンド 7 種を呼び出す。
 * - ブラウザ単体／テスト実行時は安全なフォールバックまたは注入モックで決定論的に動作する。
 * - UI モデル（`FairlightAudioChain` / `Scene3DState`）を Rust ドメインの厳密な JSON 契約へ変換する。
 */

import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  type AudioDspCurveDto_Serialize,
  type AudioDspPresetDto,
  type AudioSpectrumAnalysisDto_Serialize,
  commands,
  type EvaluateAudioDspCurveInput_Deserialize,
  type ExportScene3DAnimationVideoInput_Deserialize,
  type ExportScene3DAnimationVideoResultDto,
  type InspectScene3DMeshFileInput,
  type MeasureAudioDspSpectrumInput_Deserialize,
  type ProcessAudioDspFileInput_Deserialize,
  type ProcessAudioDspFileResultDto_Serialize,
  type RenderScene3DFramePngInput_Deserialize,
  type RenderScene3DFramePngResultDto,
  type Scene3DMeshInfoDto_Serialize,
  type Scene3DVideoFormatDto,
} from "../../generated/bindings";
import type { StudioEnvPresetId } from "../scene3d/scene3dEnvironment";
import { computeCameraEye, type EasingKind, type Mesh3D, type Vec3 } from "../scene3d/scene3dMath";
import type { Scene3DState } from "../scene3d/scene3dStore";
import {
  extractParentDirectory,
  hasDirectoryComponent,
  joinPathWithFilename,
} from "../topbar/projectHubModel";
import {
  type AutomationLane,
  clampFinite,
  FAIRLIGHT_PRESETS,
  type FairlightAudioChain,
  type FairlightPresetId,
  fromRustAudioDspChainDto,
  MIN_EQ_FREQ_HZ,
  type RustAudioDspChainDto,
  toRustAudioDspChainDto,
} from "./audioDspTypes";
import {
  dbToMeterRatio,
  evaluateCombinedEqResponse,
  frequencyToNormalizedX,
  generateLogFrequencyGrid,
} from "./audioEqMath";
import type { FairlightSpectrumBar } from "./fairlightWebAudioEngine";

export interface Audio3dIpcFileFilter {
  name: string;
  extensions: string[];
}

export interface Audio3dIpcBridge {
  readonly mode: "tauri" | "browser" | "mock";
  listAudioDspPresets: () => Promise<AudioDspPresetDto[]>;
  evaluateAudioDspCurve: (
    input: EvaluateAudioDspCurveInput_Deserialize,
  ) => Promise<AudioDspCurveDto_Serialize>;
  processAudioDspFile: (
    input: ProcessAudioDspFileInput_Deserialize,
  ) => Promise<ProcessAudioDspFileResultDto_Serialize>;
  measureAudioDspSpectrum: (
    input: MeasureAudioDspSpectrumInput_Deserialize,
  ) => Promise<AudioSpectrumAnalysisDto_Serialize>;
  inspectScene3dMeshFile: (
    input: InspectScene3DMeshFileInput,
  ) => Promise<Scene3DMeshInfoDto_Serialize>;
  renderScene3dFramePng: (
    input: RenderScene3DFramePngInput_Deserialize,
  ) => Promise<RenderScene3DFramePngResultDto>;
  exportScene3dAnimationVideo: (
    input: ExportScene3DAnimationVideoInput_Deserialize,
  ) => Promise<ExportScene3DAnimationVideoResultDto>;
  pickOpenFilePath?: (options: {
    title: string;
    filters?: Audio3dIpcFileFilter[];
  }) => Promise<string | null>;
  pickSaveFilePath?: (options: {
    title: string;
    defaultName?: string;
    filters?: Audio3dIpcFileFilter[];
  }) => Promise<string | null>;
}

/** Rust `scene3d::domain::Vec2` */
export interface RustVec2Dto {
  x: number;
  y: number;
}

/** Rust `scene3d::domain::Vec3` */
export interface RustVec3Dto {
  x: number;
  y: number;
  z: number;
}

/** Rust `scene3d::domain::ColorRgb` */
export interface RustColorRgbDto {
  r: number;
  g: number;
  b: number;
}

/** Rust `scene3d::domain::ColorRgba` */
export interface RustColorRgbaDto {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Rust `scene3d::domain::Vertex3D` */
export interface RustVertex3DDto {
  position: RustVec3Dto;
  normal: RustVec3Dto;
  uv: RustVec2Dto;
}

/** Rust `scene3d::domain::Mesh3D` */
export interface RustMesh3DDto {
  name: string;
  vertices: RustVertex3DDto[];
  indices: number[];
}

/** Rust `scene3d::domain::Transform3D` */
export interface RustTransform3DDto {
  position: RustVec3Dto;
  rotation_deg: RustVec3Dto;
  scale: RustVec3Dto;
}

/** Rust `scene3d::domain::EasingKind` (`#[serde(tag = "kind", rename_all = "snake_case")]`) */
export type RustEasingKindDto =
  | { kind: "linear" }
  | { kind: "ease_in_out" }
  | { kind: "cubic_bezier"; x1: number; y1: number; x2: number; y2: number };

/** Rust `scene3d::domain::TransformKeyframe` */
export interface RustTransformKeyframeDto {
  time_sec: number;
  transform: RustTransform3DDto;
  easing: RustEasingKindDto;
}

/** Rust `scene3d::domain::Material3D` */
export interface RustMaterial3DDto {
  base_color: RustColorRgbaDto;
  metallic: number;
  roughness: number;
  emissive: RustColorRgbDto;
  double_sided: boolean;
}

/** Rust `scene3d::domain::SceneObject3D` */
export interface RustSceneObject3DDto {
  id: string;
  name: string;
  visible: boolean;
  mesh: RustMesh3DDto;
  transform: RustTransform3DDto;
  material: RustMaterial3DDto;
  keyframes: RustTransformKeyframeDto[];
}

/** Rust `scene3d::domain::Camera3D` */
export interface RustCamera3DDto {
  position: RustVec3Dto;
  target: RustVec3Dto;
  up: RustVec3Dto;
  fov_y_deg: number;
  roll_deg: number;
  near: number;
  far: number;
}

/** Rust `scene3d::domain::CameraKeyframe` */
export interface RustCameraKeyframeDto {
  time_sec: number;
  position: RustVec3Dto;
  target: RustVec3Dto;
  fov_y_deg: number;
  roll_deg: number;
  easing: RustEasingKindDto;
  hold: boolean;
}

/** Rust `scene3d::domain::DepthOfFieldConfig` */
export interface RustDepthOfFieldConfigDto {
  enabled: boolean;
  focus_distance: number;
  focus_range: number;
  blur_radius: number;
  auto_focus_subject: boolean;
}

/** Rust `scene3d::domain::LightingRig` */
export interface RustLightingRigDto {
  ambient: {
    color: RustColorRgbDto;
    intensity: number;
  };
  directional_lights: Array<{
    direction: RustVec3Dto;
    color: RustColorRgbDto;
    intensity: number;
    enabled: boolean;
  }>;
  point_lights: Array<{
    position: RustVec3Dto;
    color: RustColorRgbDto;
    intensity: number;
    range: number;
    enabled: boolean;
  }>;
  environment_preset: StudioEnvPresetId;
  environment_intensity: number;
  rim_light_intensity: number;
  ground_shadow_enabled: boolean;
  ground_shadow_opacity: number;
  ground_shadow_softness: number;
}

/** Rust `scene3d::domain::Scene3D` */
export interface RustScene3DDto {
  objects: RustSceneObject3DDto[];
  camera: RustCamera3DDto;
  camera_keyframes: RustCameraKeyframeDto[];
  lighting: RustLightingRigDto;
  dof: RustDepthOfFieldConfigDto;
  duration_sec: number;
}

const FAIRLIGHT_PRESET_RUST_SLUGS: Record<FairlightPresetId, string | null> = {
  voice_clear: "voice-clarity",
  podcast_warm: "podcast",
  cinema_dialogue: "cinema-warmth",
  bgm_ducking: null,
  concert_hall: "concert-hall",
  lo_fi_radio: "lo-fi-radio",
};

let testingBridgeOverride: Audio3dIpcBridge | null = null;

export function isTauriIpcAvailable(): boolean {
  return (
    typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

/**
 * テストまたは開発ハーネス向けに既定の IPC ブリッジを一時的に差し替える。
 * `null` を渡すと自動判定（Tauri / Browser フォールバック）へ戻る。
 */
export function setAudio3dIpcBridgeForTesting(bridge: Audio3dIpcBridge | null): void {
  testingBridgeOverride = bridge;
}

/**
 * Tauri IPC の `AppError` (`{ code, message }`) や JS `Error` を利用者向けメッセージへ整形する。
 */
export function formatAudio3dIpcError(error: unknown): string {
  if (typeof error === "string" && error.trim().length > 0) {
    return error.trim();
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim();
  }
  if (typeof error === "object" && error !== null) {
    const record = error as { code?: unknown; message?: unknown };
    if (typeof record.message === "string" && record.message.trim().length > 0) {
      if (typeof record.code === "string" && record.code.trim().length > 0) {
        return `[${record.code}] ${record.message.trim()}`;
      }
      return record.message.trim();
    }
  }
  return "Rust バックエンド処理中に予期しないエラーが発生しました。";
}

/**
 * Fairlight UI プリセット ID を Rust `audio_dsp` の組み込みプリセットスラッグへ対応付ける。
 */
export function mapFairlightPresetIdToRustSlug(presetId: FairlightPresetId | null): string | null {
  if (!presetId) return null;
  return FAIRLIGHT_PRESET_RUST_SLUGS[presetId] ?? null;
}

function sanitizeAutomationForRust(
  lane: AutomationLane,
  minValue: number,
  maxValue: number,
): { enabled: boolean; points: Array<{ time_ms: number; value: number }> } {
  const sorted = [...lane.points]
    .map((pt) => ({
      time_ms: Math.max(0, Math.round(clampFinite(pt.timeMs, 0, 86_400_000, 0))),
      value: clampFinite(pt.value, minValue, maxValue, 0),
    }))
    .sort((a, b) => a.time_ms - b.time_ms);

  // Rust AutomationCurve::validate requires strictly increasing time_ms
  const strictlyIncreasing: Array<{ time_ms: number; value: number }> = [];
  for (const pt of sorted) {
    const prev = strictlyIncreasing[strictlyIncreasing.length - 1];
    if (prev && pt.time_ms <= prev.time_ms) {
      strictlyIncreasing[strictlyIncreasing.length - 1] = pt;
    } else {
      strictlyIncreasing.push(pt);
    }
  }

  return {
    enabled: lane.enabled && strictlyIncreasing.length > 0,
    points: strictlyIncreasing,
  };
}

/**
 * UI の `FairlightAudioChain` を Rust `audio_dsp::domain::AudioDspChain` の厳密な
 * 検証条件（Nyquist 上限・オートメーション単調増加等）を満たす DTO へ変換する。
 */
export function buildValidatedRustAudioDspChainDto(
  chain: FairlightAudioChain,
): RustAudioDspChainDto {
  const dto = toRustAudioDspChainDto(chain);
  const maxFreqHz = Math.min(20_000, dto.sample_rate_hz * 0.5 * 0.95);
  const clampedBands = dto.eq.bands.map((band) => ({
    ...band,
    frequency_hz: clampFinite(band.frequency_hz, MIN_EQ_FREQ_HZ, maxFreqHz, 1_000),
  })) as RustAudioDspChainDto["eq"]["bands"];

  return {
    ...dto,
    eq: {
      ...dto.eq,
      bands: clampedBands,
    },
    volume_automation: sanitizeAutomationForRust(chain.volumeAutomation, -96, 24),
    pan_automation: sanitizeAutomationForRust(chain.panAutomation, -1, 1),
  };
}

/**
 * UI の `FairlightAudioChain` を Tauri コマンド引数用の `chainJson` 文字列へ直列化する。
 */
export function serializeFairlightChainToRustJson(chain: FairlightAudioChain): string {
  return JSON.stringify(buildValidatedRustAudioDspChainDto(chain));
}

/**
 * Rust から返却された `chainJson` 文字列を UI 用 `FairlightAudioChain` へ復元する。
 */
export function parseRustAudioDspChainJson(rawJson: string): FairlightAudioChain {
  const parsed = JSON.parse(rawJson) as RustAudioDspChainDto;
  return fromRustAudioDspChainDto(parsed);
}

/**
 * Rust `AudioSpectrumAnalysisDto` の 8 帯域計測結果を EQ グラフ重畳用の
 * `FairlightSpectrumBar[]` へ変換する。
 */
export function spectrumAnalysisToFairlightBars(
  analysis: AudioSpectrumAnalysisDto_Serialize,
): FairlightSpectrumBar[] {
  return analysis.spectrumBands
    .map((band) => {
      const freq = clampFinite(band.centerHz ?? 1_000, MIN_EQ_FREQ_HZ, 20_000, 1_000);
      const db = clampFinite(band.energyDb ?? -96, -96, 0, -96);
      return {
        frequencyHz: freq,
        normalizedX: frequencyToNormalizedX(freq),
        level: dbToMeterRatio(db, -72, 0),
        db,
      };
    })
    .sort((a, b) => a.frequencyHz - b.frequencyHz);
}

function parseHexToNormalizedRgb(hex: string, fallback: RustColorRgbDto): RustColorRgbDto {
  const cleaned = hex.trim().replace(/^#/, "");
  if (cleaned.length === 3) {
    const r = Number.parseInt(cleaned[0] + cleaned[0], 16);
    const g = Number.parseInt(cleaned[1] + cleaned[1], 16);
    const b = Number.parseInt(cleaned[2] + cleaned[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return { r: r / 255, g: g / 255, b: b / 255 };
    }
  }
  if (cleaned.length >= 6) {
    const r = Number.parseInt(cleaned.slice(0, 2), 16);
    const g = Number.parseInt(cleaned.slice(2, 4), 16);
    const b = Number.parseInt(cleaned.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return { r: r / 255, g: g / 255, b: b / 255 };
    }
  }
  return fallback;
}

function sanitizeVec3(v: Vec3, fallback: RustVec3Dto = { x: 0, y: 0, z: 0 }): RustVec3Dto {
  return {
    x: Number.isFinite(v.x) ? v.x : fallback.x,
    y: Number.isFinite(v.y) ? v.y : fallback.y,
    z: Number.isFinite(v.z) ? v.z : fallback.z,
  };
}

function toRustEasingKind(easing: EasingKind): RustEasingKindDto {
  switch (easing) {
    case "linear":
      return { kind: "linear" };
    case "ease_in_out":
      return { kind: "ease_in_out" };
    case "ease_in":
      return { kind: "cubic_bezier", x1: 0.42, y1: 0.0, x2: 1.0, y2: 1.0 };
    case "ease_out":
      return { kind: "cubic_bezier", x1: 0.0, y1: 0.0, x2: 0.58, y2: 1.0 };
  }
}

function convertMeshToRustDto(mesh: Mesh3D): RustMesh3DDto | null {
  const vertexCount = mesh.vertices.length;
  if (vertexCount === 0 || mesh.triangles.length === 0) {
    return null;
  }

  const indices: number[] = [];
  const normalAccum: Array<{ x: number; y: number; z: number }> = mesh.vertices.map(() => ({
    x: 0,
    y: 0,
    z: 0,
  }));

  for (const tri of mesh.triangles) {
    const [i0, i1, i2] = tri;
    if (
      !Number.isInteger(i0) ||
      !Number.isInteger(i1) ||
      !Number.isInteger(i2) ||
      i0 < 0 ||
      i1 < 0 ||
      i2 < 0 ||
      i0 >= vertexCount ||
      i1 >= vertexCount ||
      i2 >= vertexCount
    ) {
      continue;
    }
    indices.push(i0, i1, i2);

    const p0 = mesh.vertices[i0];
    const p1 = mesh.vertices[i1];
    const p2 = mesh.vertices[i2];
    const e1x = p1.x - p0.x;
    const e1y = p1.y - p0.y;
    const e1z = p1.z - p0.z;
    const e2x = p2.x - p0.x;
    const e2y = p2.y - p0.y;
    const e2z = p2.z - p0.z;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;

    for (const idx of [i0, i1, i2]) {
      normalAccum[idx].x += nx;
      normalAccum[idx].y += ny;
      normalAccum[idx].z += nz;
    }
  }

  if (indices.length < 3) {
    return null;
  }

  const vertices: RustVertex3DDto[] = mesh.vertices.map((pos, idx) => {
    const safePos = sanitizeVec3(pos);
    const acc = normalAccum[idx];
    const len = Math.hypot(acc.x, acc.y, acc.z);
    const normal: RustVec3Dto =
      len > 1e-6 && Number.isFinite(len)
        ? { x: acc.x / len, y: acc.y / len, z: acc.z / len }
        : { x: 0, y: 0, z: 1 };
    return {
      position: safePos,
      normal,
      uv: {
        x: Number.isFinite(safePos.x) ? safePos.x * 0.5 + 0.5 : 0,
        y: Number.isFinite(safePos.y) ? safePos.y * 0.5 + 0.5 : 0,
      },
    };
  });

  return {
    name: mesh.name.trim() || "Mesh",
    vertices,
    indices,
  };
}

/**
 * UI の `Scene3DState` を Rust `scene3d::domain::Scene3D` 互換 JSON DTO へ変換する。
 *
 * - カメラは球面座標（yaw/pitch/distance/target）から Cartesian `position` へ展開する。
 * - メッシュは三角形配列からスムーズ法線付き `Vertex3D`＋フラット `indices` へ変換する。
 * - 平行光ベクトルは UI（光源向き）から Rust（光線進行方向）へ符号反転する。
 */
export function toRustScene3DDto(scene: Scene3DState): RustScene3DDto {
  const objects: RustSceneObject3DDto[] = [];

  for (const obj of scene.objects) {
    const rustMesh = convertMeshToRustDto(obj.mesh);
    if (!rustMesh) continue;

    const baseRgb = parseHexToNormalizedRgb(obj.material.baseColorHex, {
      r: 0.85,
      g: 0.88,
      b: 0.94,
    });
    const emissiveRgb = parseHexToNormalizedRgb(obj.material.emissiveHex, {
      r: 0,
      g: 0,
      b: 0,
    });
    const emissiveScale = clampFinite(obj.material.emissiveIntensity, 0, 5, 0);

    objects.push({
      id: obj.id.trim() || `obj-${objects.length + 1}`,
      name: obj.name.trim() || "Object",
      visible: obj.visible,
      mesh: rustMesh,
      transform: {
        position: sanitizeVec3(obj.transform.position),
        rotation_deg: sanitizeVec3(obj.transform.rotationDeg),
        scale: sanitizeVec3(obj.transform.scale, { x: 1, y: 1, z: 1 }),
      },
      material: {
        base_color: {
          r: baseRgb.r,
          g: baseRgb.g,
          b: baseRgb.b,
          a: clampFinite(obj.material.opacity, 0, 1, 1),
        },
        metallic: clampFinite(obj.material.metallic, 0, 1, 0.25),
        roughness: clampFinite(obj.material.roughness, 0.04, 1, 0.35),
        emissive: {
          r: emissiveRgb.r * emissiveScale,
          g: emissiveRgb.g * emissiveScale,
          b: emissiveRgb.b * emissiveScale,
        },
        double_sided: obj.material.doubleSided,
      },
      keyframes: obj.keyframes
        .map((kf) => ({
          time_sec: Math.max(0, clampFinite(kf.timeMs / 1000, 0, 3600, 0)),
          transform: {
            position: sanitizeVec3(kf.transform.position),
            rotation_deg: sanitizeVec3(kf.transform.rotationDeg),
            scale: sanitizeVec3(kf.transform.scale, { x: 1, y: 1, z: 1 }),
          },
          easing: toRustEasingKind(kf.easing),
        }))
        .sort((a, b) => a.time_sec - b.time_sec),
    });
  }

  const target = sanitizeVec3(scene.camera.target);
  let cameraPosition = sanitizeVec3(computeCameraEye(scene.camera), { x: 0, y: 0.6, z: 5.0 });
  const camDx = target.x - cameraPosition.x;
  const camDy = target.y - cameraPosition.y;
  const camDz = target.z - cameraPosition.z;
  if (camDx * camDx + camDy * camDy + camDz * camDz <= 1e-8) {
    cameraPosition = { x: target.x, y: target.y + 0.5, z: target.z + 5.0 };
  }

  const near = clampFinite(scene.camera.near, 0.01, 50, 0.1);
  const far = Math.max(near + 1.0, clampFinite(scene.camera.far, 1, 10_000, 200));

  const cameraKeyframes: RustCameraKeyframeDto[] = scene.cameraKeyframes
    .map((kf) => {
      const kfTarget = sanitizeVec3(kf.target);
      const kfPos = sanitizeVec3(
        computeCameraEye({
          target: kfTarget,
          distance: kf.distance,
          yawDeg: kf.yawDeg,
          pitchDeg: kf.pitchDeg,
          fovDeg: kf.fovDeg,
          near,
          far,
        }),
        cameraPosition,
      );
      return {
        time_sec: Math.max(0, clampFinite(kf.timeMs / 1000, 0, 3600, 0)),
        position: kfPos,
        target: kfTarget,
        fov_y_deg: clampFinite(kf.fovDeg, 1, 175, 45),
        roll_deg: 0,
        easing: toRustEasingKind(kf.easing),
        hold: Boolean(kf.hold),
      };
    })
    .sort((a, b) => a.time_sec - b.time_sec);

  const dirLightVec = sanitizeVec3(scene.lighting.directional.direction, {
    x: 0.35,
    y: 0.55,
    z: 0.75,
  });

  return {
    objects,
    camera: {
      position: cameraPosition,
      target,
      up: { x: 0, y: 1, z: 0 },
      fov_y_deg: clampFinite(scene.camera.fovDeg, 1, 175, 45),
      roll_deg: 0,
      near,
      far,
    },
    camera_keyframes: cameraKeyframes,
    lighting: {
      ambient: {
        color: parseHexToNormalizedRgb(scene.lighting.ambient.colorHex, {
          r: 0.88,
          g: 0.92,
          b: 1.0,
        }),
        intensity: clampFinite(scene.lighting.ambient.intensity, 0, 4, 0.34),
      },
      directional_lights: [
        {
          // Rust `DirectionalLight.direction` is the ray travel vector (opposite of UI "to-light")
          direction: {
            x: -dirLightVec.x,
            y: -dirLightVec.y,
            z: -dirLightVec.z,
          },
          color: parseHexToNormalizedRgb(scene.lighting.directional.colorHex, {
            r: 1.0,
            g: 0.97,
            b: 0.92,
          }),
          intensity: clampFinite(scene.lighting.directional.intensity, 0, 8, 1.15),
          enabled: scene.lighting.directional.enabled,
        },
      ],
      point_lights: [
        {
          position: sanitizeVec3(scene.lighting.point.position, { x: -3.2, y: 2.6, z: 2.8 }),
          color: parseHexToNormalizedRgb(scene.lighting.point.colorHex, {
            r: 0.48,
            g: 0.7,
            b: 1.0,
          }),
          intensity: clampFinite(scene.lighting.point.intensity, 0, 8, 0.75),
          range: clampFinite(scene.lighting.point.range, 0.5, 100, 14),
          enabled: scene.lighting.point.enabled,
        },
      ],
      environment_preset: scene.environment.environmentPreset,
      environment_intensity: clampFinite(scene.environment.environmentIntensity, 0, 2, 0.85),
      rim_light_intensity: clampFinite(scene.environment.rimLightIntensity, 0, 2, 0),
      ground_shadow_enabled: Boolean(scene.environment.contactShadowEnabled),
      ground_shadow_opacity: clampFinite(scene.environment.shadowOpacity, 0, 1, 0.52),
      ground_shadow_softness: clampFinite(scene.environment.shadowBlur, 0, 1, 0.45),
    },
    dof: {
      enabled: Boolean(scene.dof?.enabled),
      focus_distance: clampFinite(scene.dof?.focusDistance ?? 5.0, 0.1, 500, 5.0),
      focus_range: clampFinite(scene.dof?.focusRange ?? 1.2, 0.05, 200, 1.2),
      blur_radius: clampFinite(scene.dof?.blurRadius ?? 4.0, 0, 24, 4.0),
      auto_focus_subject: scene.dof?.autoFocusSubject ?? true,
    },
    duration_sec: Math.max(0.1, clampFinite(scene.timelineDurationMs / 1000, 0.1, 3600, 6.0)),
  };
}

/**
 * UI の `Scene3DState` を Tauri コマンド引数用の `sceneJson` 文字列へ直列化する。
 */
export function serializeScene3DStateToRustJson(scene: Scene3DState): string {
  return JSON.stringify(toRustScene3DDto(scene));
}

/**
 * デスクトップ（Tauri）実行用の実 Rust IPC ブリッジを生成する。
 */
export function createTauriAudio3dIpcBridge(): Audio3dIpcBridge {
  return {
    mode: "tauri",
    listAudioDspPresets: () => commands.listAudioDspPresets(),
    evaluateAudioDspCurve: (input) => commands.evaluateAudioDspCurve(input),
    processAudioDspFile: (input) => commands.processAudioDspFile(input),
    measureAudioDspSpectrum: (input) => commands.measureAudioDspSpectrum(input),
    inspectScene3dMeshFile: (input) => commands.inspectScene3dMeshFile(input),
    renderScene3dFramePng: (input) => commands.renderScene3dFramePng(input),
    exportScene3dAnimationVideo: (input) => commands.exportScene3dAnimationVideo(input),
    async pickOpenFilePath(options) {
      const rememberedDir = await commands.getDialogDir({ kind: "media_import" }).catch(() => null);
      const picked = await openDialog({
        title: options.title,
        multiple: false,
        defaultPath: rememberedDir ?? undefined,
        filters: options.filters,
      });
      if (typeof picked === "string") {
        const parent = extractParentDirectory(picked);
        if (parent) {
          await commands.setDialogDir({ kind: "media_import", dir: parent }).catch(() => {});
        }
        return picked;
      }
      return null;
    },
    async pickSaveFilePath(options) {
      const rememberedDir = await commands
        .getDialogDir({ kind: "export_output" })
        .catch(() => null);
      let defaultPath = options.defaultName;
      if (defaultPath && !hasDirectoryComponent(defaultPath) && rememberedDir) {
        defaultPath = joinPathWithFilename(rememberedDir, defaultPath);
      } else if (!defaultPath && rememberedDir) {
        defaultPath = rememberedDir;
      }
      const picked = await saveDialog({
        title: options.title,
        defaultPath,
        filters: options.filters,
      });
      if (typeof picked === "string") {
        const parent = extractParentDirectory(picked);
        if (parent) {
          await commands.setDialogDir({ kind: "export_output", dir: parent }).catch(() => {});
        }
        return picked;
      }
      return null;
    },
  };
}

/**
 * ブラウザ／SSR 環境用の安全なフォールバックブリッジ。
 * プリセット一覧と EQ 応答曲線計算はローカル計算で応答し、
 * 実ファイル I/O や FFmpeg 書き出しを伴う処理は分かりやすい案内エラーを返す。
 */
export function createBrowserFallbackAudio3dIpcBridge(): Audio3dIpcBridge {
  return {
    mode: "browser",
    async listAudioDspPresets() {
      return FAIRLIGHT_PRESETS.map((preset) => ({
        id: preset.id,
        slug: mapFairlightPresetIdToRustSlug(preset.id) ?? preset.id.replaceAll("_", "-"),
        name: preset.name,
        description: preset.description,
        chainJson: serializeFairlightChainToRustJson(preset.buildChain()),
      }));
    },
    async evaluateAudioDspCurve(input) {
      const chain = parseRustAudioDspChainJson(input.chainJson);
      const count = Math.max(2, Math.min(1024, Math.round(input.numPoints ?? 64)));
      const freqs = generateLogFrequencyGrid(count, MIN_EQ_FREQ_HZ, 20_000);
      const samples = evaluateCombinedEqResponse(chain.eq.bands, freqs, {
        eqEnabled: chain.eq.enabled,
        chainEnabled: chain.enabled,
        sampleRateHz: chain.sampleRateHz,
      });
      const activeStageCount = [
        chain.eq.enabled && chain.eq.bands.some((b) => b.enabled),
        chain.denoise.enabled,
        chain.dynamics.noiseGate.enabled,
        chain.dynamics.compressor.enabled,
        chain.dynamics.limiter.enabled,
        chain.spatial.reverb.enabled,
        chain.spatial.delay.enabled,
        chain.pitchTime.enabled,
      ].filter(Boolean).length;

      return {
        sampleRateHz: chain.sampleRateHz,
        points: samples.map((pt) => ({
          frequencyHz: pt.frequencyHz,
          magnitudeDb: pt.magnitudeDb,
        })),
        activeStageCount: chain.enabled ? activeStageCount : 0,
        filterChain: null,
      };
    },
    async processAudioDspFile() {
      throw new Error(
        "実音声ファイルへの FFmpeg DSP 書き出しはデスクトップ版（Tauri）で利用できます。ブラウザ版では上部のリアルタイム DSP 試聴をご利用ください。",
      );
    },
    async measureAudioDspSpectrum() {
      throw new Error(
        "実音声ファイルの FFT スペクトラム計測はデスクトップ版（Tauri）で利用できます。",
      );
    },
    async inspectScene3dMeshFile() {
      throw new Error(
        "Rust エンジンによる .obj / .glb / .gltf / .stl メッシュ検査はデスクトップ版（Tauri）で利用できます。ブラウザ版では「.obj/.glb/.gltf/.stl 読込」をご利用ください。",
      );
    },
    async renderScene3dFramePng() {
      throw new Error(
        "Rust エンジンによる透過 PNG 書き出しはデスクトップ版（Tauri）で利用できます。",
      );
    },
    async exportScene3dAnimationVideo() {
      throw new Error(
        "Rust / FFmpeg による 3D アニメーション MP4 書き出しはデスクトップ版（Tauri）で利用できます。",
      );
    },
  };
}

/**
 * テスト用のモック IPC ブリッジを生成する。未指定メソッドはフォールバック実装を継承する。
 */
export function createMockAudio3dIpcBridge(
  overrides: Partial<Audio3dIpcBridge> = {},
): Audio3dIpcBridge {
  const fallback = createBrowserFallbackAudio3dIpcBridge();
  return {
    ...fallback,
    ...overrides,
    mode: overrides.mode ?? "mock",
  };
}

/**
 * 実行環境に応じた既定の `Audio3dIpcBridge` を返す。
 */
export function getDefaultAudio3dIpcBridge(): Audio3dIpcBridge {
  if (testingBridgeOverride) {
    return testingBridgeOverride;
  }
  return isTauriIpcAvailable()
    ? createTauriAudio3dIpcBridge()
    : createBrowserFallbackAudio3dIpcBridge();
}

export interface FairlightDspExportParams {
  bridge?: Audio3dIpcBridge;
  chain: FairlightAudioChain;
  inputPath: string;
  outputPath: string;
  usePresetSlugOnly?: boolean;
}

/**
 * Fairlight DSP チェーンを実音声ファイルへ非破壊適用する高レベルワークフロー。
 */
export async function runFairlightDspExportWorkflow(
  params: FairlightDspExportParams,
): Promise<ProcessAudioDspFileResultDto_Serialize> {
  const inputPath = params.inputPath.trim();
  const outputPath = params.outputPath.trim();
  if (!inputPath) {
    throw new Error("入力音声ファイルのパスを指定してください。");
  }
  if (!outputPath) {
    throw new Error("書き出し先ファイルのパスを指定してください。");
  }
  if (inputPath === outputPath) {
    throw new Error("非破壊保護のため、入力ファイルと異なる書き出し先パスを指定してください。");
  }

  const bridge = params.bridge ?? getDefaultAudio3dIpcBridge();
  const presetSlug = params.usePresetSlugOnly
    ? mapFairlightPresetIdToRustSlug(params.chain.activePresetId)
    : null;
  const chainJson = presetSlug ? null : serializeFairlightChainToRustJson(params.chain);

  return bridge.processAudioDspFile({
    inputPath,
    outputPath,
    chainJson,
    presetSlug,
  });
}

export interface FairlightSpectrumMeasureParams {
  bridge?: Audio3dIpcBridge;
  chain?: FairlightAudioChain;
  inputPath: string;
  startSec?: number | null;
  endSec?: number | null;
}

export interface FairlightSpectrumMeasureResult {
  analysis: AudioSpectrumAnalysisDto_Serialize;
  spectrumBars: FairlightSpectrumBar[];
}

/**
 * 実音声ファイルの FFT スペクトラムおよび RMS/Peak レベルを Rust 側で計測する。
 */
export async function runFairlightSpectrumMeasureWorkflow(
  params: FairlightSpectrumMeasureParams,
): Promise<FairlightSpectrumMeasureResult> {
  const inputPath = params.inputPath.trim();
  if (!inputPath) {
    throw new Error("計測対象の音声ファイルパスを指定してください。");
  }
  const bridge = params.bridge ?? getDefaultAudio3dIpcBridge();
  const previewChainJson = params.chain ? serializeFairlightChainToRustJson(params.chain) : null;

  const analysis = await bridge.measureAudioDspSpectrum({
    inputPath,
    startSec: params.startSec ?? null,
    endSec: params.endSec ?? null,
    previewChainJson,
  });

  return {
    analysis,
    spectrumBars: spectrumAnalysisToFairlightBars(analysis),
  };
}

export interface Scene3DMeshInspectParams {
  bridge?: Audio3dIpcBridge;
  path: string;
}

/**
 * `.obj` / `.glb` ファイルを Rust 3D エンジンで検査し、頂点数・三角形数・境界箱を取得する。
 */
export async function runScene3DMeshInspectWorkflow(
  params: Scene3DMeshInspectParams,
): Promise<Scene3DMeshInfoDto_Serialize> {
  const path = params.path.trim();
  if (!path) {
    throw new Error("検査する .obj または .glb ファイルのパスを指定してください。");
  }
  const bridge = params.bridge ?? getDefaultAudio3dIpcBridge();
  return bridge.inspectScene3dMeshFile({ path });
}

export interface Scene3DFramePngExportParams {
  bridge?: Audio3dIpcBridge;
  scene: Scene3DState;
  outputPath: string;
  timeSecs?: number;
  width?: number;
  height?: number;
  supersample?: 1 | 2;
  backgroundImagePath?: string | null;
}

/**
 * 現在の 3D シーンを Rust ソフトウェアラスタライザで RGBA8 透過 PNG へ書き出す。
 */
export async function runScene3DFramePngExportWorkflow(
  params: Scene3DFramePngExportParams,
): Promise<RenderScene3DFramePngResultDto> {
  const outputPath = params.outputPath.trim();
  if (!outputPath) {
    throw new Error("透過 PNG の書き出し先パスを指定してください。");
  }
  const timeSecs = clampFinite(params.timeSecs ?? params.scene.currentTimeMs / 1000, 0, 3600, 0);
  const bridge = params.bridge ?? getDefaultAudio3dIpcBridge();
  const sceneJson = serializeScene3DStateToRustJson(params.scene);

  return bridge.renderScene3dFramePng({
    sceneJson,
    timeSecs,
    outputPath,
    width: params.width ?? 1280,
    height: params.height ?? 720,
    supersample: params.supersample ?? 1,
    backgroundImagePath: params.backgroundImagePath ?? null,
  });
}

export interface Scene3DAnimationVideoExportParams {
  bridge?: Audio3dIpcBridge;
  scene: Scene3DState;
  outputPath: string;
  startSecs?: number;
  durationSecs?: number;
  fps?: number;
  format?: Scene3DVideoFormatDto;
  width?: number;
  height?: number;
  supersample?: 1 | 2;
  backgroundImagePath?: string | null;
}

/**
 * 現在の 3D アニメーションシーンを Rust + FFmpeg で MP4 / WebM 動画へ書き出す。
 */
export async function runScene3DAnimationVideoExportWorkflow(
  params: Scene3DAnimationVideoExportParams,
): Promise<ExportScene3DAnimationVideoResultDto> {
  const outputPath = params.outputPath.trim();
  if (!outputPath) {
    throw new Error("3D 動画の書き出し先パスを指定してください。");
  }
  const durationSecs = clampFinite(
    params.durationSecs ?? params.scene.timelineDurationMs / 1000,
    0.1,
    3600,
    6.0,
  );
  const fps = Math.max(1, Math.min(120, Math.round(params.fps ?? 30)));
  const startSecs = clampFinite(params.startSecs ?? 0, 0, 3600, 0);
  const bridge = params.bridge ?? getDefaultAudio3dIpcBridge();
  const sceneJson = serializeScene3DStateToRustJson(params.scene);

  return bridge.exportScene3dAnimationVideo({
    sceneJson,
    startSecs,
    durationSecs,
    fps,
    outputPath,
    format: params.format ?? "mp4_h264",
    width: params.width ?? 1280,
    height: params.height ?? 720,
    supersample: params.supersample ?? 1,
    backgroundImagePath: params.backgroundImagePath ?? null,
  });
}
