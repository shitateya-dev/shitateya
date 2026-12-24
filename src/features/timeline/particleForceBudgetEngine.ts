/**
 * Pure Physical Particle Force Field & 60fps Overdraw Budget Engine (Issue #1389).
 *
 * - Emitter shapes: point / line_top / circle_ring / box_area
 * - Blend modes: normal / add / screen
 * - Exact steady-state & preview-time active counts, linear-radius RMS area overdraw (1920x1080),
 *   terminal velocity estimate, strict monotonicity, deterministic Mulberry32 64-particle Euler snapshots.
 * - Zero DOM / IO / React dependencies.
 * - Hardened strict iterative JSON scanner, CSV/Markdown/SVG sanitizers, 2 HEX-resolved live SVGs, 4 exports.
 */

export type EmitterShape = "point" | "line_top" | "circle_ring" | "box_area";
export type ParticleBlendMode = "normal" | "add" | "screen";
export type BudgetVerdict = "pass" | "warn" | "fail";
export type ParticleSvgTheme = "dark" | "light";

export type ParticleVfxSampleId =
  | "snowfall_gentle_pass"
  | "sparks_welding_pass"
  | "sakura_petals_wind_pass"
  | "magic_aura_ring_pass"
  | "dense_smoke_overdraw_warn"
  | "particle_storm_budget_fail";

export interface ParticleForceBudgetConfig {
  readonly label: string;
  readonly emitterShape: EmitterShape;
  readonly blendMode: ParticleBlendMode;
  readonly emitRatePerSec: number;
  readonly lifetimeSec: number;
  readonly initialSpeedPxPerSec: number;
  readonly coneSpreadDeg: number;
  readonly particleSizePx: number;
  readonly endSizeScale: number;
  readonly gravityYPxPerSec2: number;
  readonly windXPxPerSec2: number;
  readonly airDrag: number;
  readonly turbulenceAmp: number;
  readonly previewTimeSec: number;
  readonly seed: number;
}

export interface ParticleTrailPoint {
  readonly x: number;
  readonly y: number;
}

export interface SimulatedParticleSnapshot {
  readonly index: number;
  readonly ageSec: number;
  readonly normalizedLife: number;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly speedPxPerSec: number;
  readonly radiusPx: number;
  readonly opacity: number;
  readonly offscreen: boolean;
  readonly trail: readonly ParticleTrailPoint[];
}

export interface BudgetCheckItem {
  readonly metric: "steadyActiveParticles" | "overdrawRatio" | "offscreenEscapePct";
  readonly label: string;
  readonly value: number;
  readonly warnThreshold: number;
  readonly failThreshold: number;
  readonly status: BudgetVerdict;
  readonly message: string;
}

export interface ParticleForceBudgetEvaluation {
  readonly steadyActiveParticles: number;
  readonly activeAtPreviewTime: number;
  readonly startRadiusPx: number;
  readonly endRadiusPx: number;
  readonly avgAreaPx: number;
  readonly overdrawRatio: number;
  readonly terminalVelocityPxPerSec: number | null;
  readonly offscreenCount: number;
  readonly offscreenEscapePct: number;
  readonly avgSpeedPxPerSec: number;
  readonly maxSpeedPxPerSec: number;
  readonly meanX: number;
  readonly meanY: number;
  readonly particles: readonly SimulatedParticleSnapshot[];
  readonly checks: readonly BudgetCheckItem[];
  readonly verdict: BudgetVerdict;
}

export interface ParticleVfxSamplePreset {
  readonly id: ParticleVfxSampleId;
  readonly name: string;
  readonly description: string;
  readonly config: ParticleForceBudgetConfig;
}

export interface StrictJsonLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly forbidQuarantinedKey?: boolean;
}

export type ScanResult<T = unknown> =
  | { readonly ok: true; readonly value: T; readonly nodeCount?: number }
  | { readonly ok: false; readonly error: string };

export const PARTICLE_FORCE_PACK_FORMAT = "shitateya.particle-force-budget" as const;
export const PARTICLE_FORCE_SCHEMA_VERSION = 1 as const;
export const PARTICLE_FORCE_MAX_PACK_BYTES = 1_048_576; // 1 MiB
export const PARTICLE_FORCE_MAX_PACK_NODES = 10_000;
export const PARTICLE_FORCE_MAX_STORAGE_BYTES = 4_194_304; // 4 MiB
export const PARTICLE_FORCE_MAX_STORAGE_NODES = 100_000;
export const PARTICLE_FORCE_MAX_JSON_DEPTH = 16;

export const CANVAS_WIDTH_PX = 1920;
export const CANVAS_HEIGHT_PX = 1080;
export const FRAME_AREA_PX = CANVAS_WIDTH_PX * CANVAS_HEIGHT_PX; // 2,073,600
export const PARTICLE_SNAPSHOT_COUNT = 64;
export const MAX_LABEL_LENGTH = 80;

export const BUDGET_WARN_STEADY_PARTICLES = 12_000;
export const BUDGET_FAIL_STEADY_PARTICLES = 30_000;
export const BUDGET_WARN_OVERDRAW_RATIO = 4.0;
export const BUDGET_FAIL_OVERDRAW_RATIO = 10.0;
export const BUDGET_WARN_OFFSCREEN_PCT = 65;
export const BUDGET_FAIL_OFFSCREEN_PCT = 85;

export const EMITTER_SHAPES: readonly EmitterShape[] = [
  "point",
  "line_top",
  "circle_ring",
  "box_area",
];
export const BLEND_MODES: readonly ParticleBlendMode[] = ["normal", "add", "screen"];

export const EMITTER_SHAPE_LABELS: Readonly<Record<EmitterShape, string>> = {
  point: "点放出（噴水・火花）",
  line_top: "上端ライン（降雪・花弁）",
  circle_ring: "円環（放射オーラ）",
  box_area: "矩形領域（濃煙・吹雪）",
};

export const BLEND_MODE_LABELS: Readonly<Record<ParticleBlendMode, string>> = {
  normal: "通常 (Normal)",
  add: "加算 (Add)",
  screen: "スクリーン (Screen)",
};

export const VERDICT_LABELS_JA: Readonly<Record<BudgetVerdict, string>> = {
  pass: "合格",
  warn: "警告",
  fail: "不合格",
};

export const POLLUTED_OBJECT_KEYS: readonly string[] = [
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "hasOwnProperty",
  "valueOf",
];
const POLLUTED_KEY_SET = new Set<string>(POLLUTED_OBJECT_KEYS);

const CONFIG_KEYS = [
  "label",
  "emitterShape",
  "blendMode",
  "emitRatePerSec",
  "lifetimeSec",
  "initialSpeedPxPerSec",
  "coneSpreadDeg",
  "particleSizePx",
  "endSizeScale",
  "gravityYPxPerSec2",
  "windXPxPerSec2",
  "airDrag",
  "turbulenceAmp",
  "previewTimeSec",
  "seed",
] as const;
const ALLOWED_CONFIG_KEY_SET = new Set<string>(CONFIG_KEYS);

const NUMERIC_RANGES: Readonly<
  Record<
    Exclude<keyof ParticleForceBudgetConfig, "label" | "emitterShape" | "blendMode">,
    {
      readonly min: number;
      readonly max: number;
      readonly integer?: boolean;
      readonly label: string;
    }
  >
> = {
  emitRatePerSec: { min: 1, max: 10000, label: "発生レート" },
  lifetimeSec: { min: 0.2, max: 15.0, label: "粒子寿命" },
  initialSpeedPxPerSec: { min: 0, max: 2000, label: "初速" },
  coneSpreadDeg: { min: 0, max: 360, label: "放出角スプレッド" },
  particleSizePx: { min: 1, max: 400, label: "開始粒子サイズ" },
  endSizeScale: { min: 0.0, max: 3.0, label: "寿命末期スケール" },
  gravityYPxPerSec2: { min: -2000, max: 2000, label: "重力加速度 Y" },
  windXPxPerSec2: { min: -2000, max: 2000, label: "横風加速度 X" },
  airDrag: { min: 0.0, max: 5.0, label: "空気抵抗" },
  turbulenceAmp: { min: 0, max: 500, label: "乱流振幅" },
  previewTimeSec: { min: 0.0, max: 15.0, label: "観測時刻" },
  seed: { min: 1, max: 999999, integer: true, label: "決定論シード" },
};

function normZero(n: number): number {
  return n === 0 ? 0 : n;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isPollutedObjectKey(key: string): boolean {
  return POLLUTED_KEY_SET.has(key);
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function isEmitterShape(value: unknown): value is EmitterShape {
  return (
    value === "point" || value === "line_top" || value === "circle_ring" || value === "box_area"
  );
}

export function isParticleBlendMode(value: unknown): value is ParticleBlendMode {
  return value === "normal" || value === "add" || value === "screen";
}

export function cloneParticleForceConfig(
  cfg: ParticleForceBudgetConfig,
): ParticleForceBudgetConfig {
  return {
    label: cfg.label,
    emitterShape: cfg.emitterShape,
    blendMode: cfg.blendMode,
    emitRatePerSec: normZero(cfg.emitRatePerSec),
    lifetimeSec: normZero(cfg.lifetimeSec),
    initialSpeedPxPerSec: normZero(cfg.initialSpeedPxPerSec),
    coneSpreadDeg: normZero(cfg.coneSpreadDeg),
    particleSizePx: normZero(cfg.particleSizePx),
    endSizeScale: normZero(cfg.endSizeScale),
    gravityYPxPerSec2: normZero(cfg.gravityYPxPerSec2),
    windXPxPerSec2: normZero(cfg.windXPxPerSec2),
    airDrag: normZero(cfg.airDrag),
    turbulenceAmp: normZero(cfg.turbulenceAmp),
    previewTimeSec: normZero(cfg.previewTimeSec),
    seed: normZero(cfg.seed),
  };
}

export function areParticleForceConfigsEqual(
  a: ParticleForceBudgetConfig,
  b: ParticleForceBudgetConfig,
): boolean {
  return (
    a.label === b.label &&
    a.emitterShape === b.emitterShape &&
    a.blendMode === b.blendMode &&
    a.emitRatePerSec === b.emitRatePerSec &&
    a.lifetimeSec === b.lifetimeSec &&
    a.initialSpeedPxPerSec === b.initialSpeedPxPerSec &&
    a.coneSpreadDeg === b.coneSpreadDeg &&
    a.particleSizePx === b.particleSizePx &&
    a.endSizeScale === b.endSizeScale &&
    a.gravityYPxPerSec2 === b.gravityYPxPerSec2 &&
    a.windXPxPerSec2 === b.windXPxPerSec2 &&
    a.airDrag === b.airDrag &&
    a.turbulenceAmp === b.turbulenceAmp &&
    a.previewTimeSec === b.previewTimeSec &&
    a.seed === b.seed
  );
}

export function validateParticleForceBudgetConfig(
  raw: unknown,
): ScanResult<ParticleForceBudgetConfig> {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "設定オブジェクトの形式が不正です" };
  }
  for (const key of Object.keys(raw)) {
    if (isPollutedObjectKey(key) || !ALLOWED_CONFIG_KEY_SET.has(key)) {
      return { ok: false, error: `未知または禁止された設定項目「${key}」が含まれています` };
    }
  }
  for (const req of CONFIG_KEYS) {
    if (!Object.hasOwn(raw, req)) {
      return { ok: false, error: `必須項目「${req}」が不足しています` };
    }
  }
  if (typeof raw.label !== "string" || raw.label.length > MAX_LABEL_LENGTH) {
    return {
      ok: false,
      error: `演出ラベルは 0〜${MAX_LABEL_LENGTH} 文字の文字列で指定してください`,
    };
  }
  if (!isEmitterShape(raw.emitterShape)) {
    return { ok: false, error: "放出形状が不正です" };
  }
  if (!isParticleBlendMode(raw.blendMode)) {
    return { ok: false, error: "合成方式が不正です" };
  }

  for (const [k, spec] of Object.entries(NUMERIC_RANGES)) {
    const v = raw[k];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      return { ok: false, error: `${spec.label}は有限な数値で指定してください` };
    }
    if (spec.integer && !Number.isInteger(v)) {
      return { ok: false, error: `${spec.label}は整数で指定してください` };
    }
    if (v < spec.min || v > spec.max) {
      return {
        ok: false,
        error: `${spec.label}は ${spec.min}〜${spec.max} の範囲で指定してください`,
      };
    }
  }

  return {
    ok: true,
    value: cloneParticleForceConfig({
      label: raw.label,
      emitterShape: raw.emitterShape,
      blendMode: raw.blendMode,
      emitRatePerSec: raw.emitRatePerSec as number,
      lifetimeSec: raw.lifetimeSec as number,
      initialSpeedPxPerSec: raw.initialSpeedPxPerSec as number,
      coneSpreadDeg: raw.coneSpreadDeg as number,
      particleSizePx: raw.particleSizePx as number,
      endSizeScale: raw.endSizeScale as number,
      gravityYPxPerSec2: raw.gravityYPxPerSec2 as number,
      windXPxPerSec2: raw.windXPxPerSec2 as number,
      airDrag: raw.airDrag as number,
      turbulenceAmp: raw.turbulenceAmp as number,
      previewTimeSec: raw.previewTimeSec as number,
      seed: raw.seed as number,
    }),
  };
}

// ---------------------------------------------------------------------------
// 6 Pro VFX Sample Presets
// ---------------------------------------------------------------------------

export const PARTICLE_VFX_SAMPLES: readonly ParticleVfxSamplePreset[] = [
  {
    id: "snowfall_gentle_pass",
    name: "穏やかな降雪",
    description: "上端ラインから緩やかに舞う小雪（低オーバードロー・合格基準）",
    config: {
      label: "穏やかな降雪",
      emitterShape: "line_top",
      blendMode: "normal",
      emitRatePerSec: 180,
      lifetimeSec: 8.0,
      initialSpeedPxPerSec: 40,
      coneSpreadDeg: 35,
      particleSizePx: 10,
      endSizeScale: 0.9,
      gravityYPxPerSec2: 35,
      windXPxPerSec2: 12,
      airDrag: 1.6,
      turbulenceAmp: 25,
      previewTimeSec: 4.0,
      seed: 101,
    },
  },
  {
    id: "sparks_welding_pass",
    name: "金属火花＋重力落下",
    description: "点放出から噴き上がり重力で放物線を描く加算火花（合格基準）",
    config: {
      label: "金属火花＋重力落下",
      emitterShape: "point",
      blendMode: "add",
      emitRatePerSec: 600,
      lifetimeSec: 1.2,
      initialSpeedPxPerSec: 520,
      coneSpreadDeg: 75,
      particleSizePx: 6,
      endSizeScale: 0.1,
      gravityYPxPerSec2: 980,
      windXPxPerSec2: 60,
      airDrag: 1.4,
      turbulenceAmp: 90,
      previewTimeSec: 1.0,
      seed: 202,
    },
  },
  {
    id: "sakura_petals_wind_pass",
    name: "桜吹雪＋横風＆乱流",
    description: "横風と乱流で斜めへ舞う花びら群（合格基準）",
    config: {
      label: "桜吹雪＋横風＆乱流",
      emitterShape: "line_top",
      blendMode: "normal",
      emitRatePerSec: 120,
      lifetimeSec: 6.0,
      initialSpeedPxPerSec: 60,
      coneSpreadDeg: 50,
      particleSizePx: 16,
      endSizeScale: 1.0,
      gravityYPxPerSec2: 65,
      windXPxPerSec2: 140,
      airDrag: 2.2,
      turbulenceAmp: 85,
      previewTimeSec: 3.0,
      seed: 303,
    },
  },
  {
    id: "magic_aura_ring_pass",
    name: "発光リングオーラ",
    description: "円環法線方向へ広がるスクリーン合成オーラ（合格基準）",
    config: {
      label: "発光リングオーラ",
      emitterShape: "circle_ring",
      blendMode: "screen",
      emitRatePerSec: 400,
      lifetimeSec: 2.0,
      initialSpeedPxPerSec: 160,
      coneSpreadDeg: 120,
      particleSizePx: 22,
      endSizeScale: 0.4,
      gravityYPxPerSec2: -30,
      windXPxPerSec2: 0,
      airDrag: 1.8,
      turbulenceAmp: 40,
      previewTimeSec: 1.5,
      seed: 404,
    },
  },
  {
    id: "dense_smoke_overdraw_warn",
    name: "濃煙大粒子オーバードロー警告",
    description: "粒子数は抑えめだが巨大粒子で塗り重ね倍率が警告帯（4〜10x）に入る見本",
    config: {
      label: "濃煙大粒子オーバードロー警告",
      emitterShape: "box_area",
      blendMode: "normal",
      emitRatePerSec: 120,
      lifetimeSec: 5.0,
      initialSpeedPxPerSec: 55,
      coneSpreadDeg: 110,
      particleSizePx: 140,
      endSizeScale: 1.6,
      gravityYPxPerSec2: -45,
      windXPxPerSec2: 25,
      airDrag: 1.6,
      turbulenceAmp: 60,
      previewTimeSec: 3.5,
      seed: 505,
    },
  },
  {
    id: "particle_storm_budget_fail",
    name: "過密放出・フレーム落ち破綻",
    description: "定常同時粒子数 39,000・高オーバードローの 60fps 破綻テスト見本",
    config: {
      label: "過密放出・フレーム落ち破綻",
      emitterShape: "box_area",
      blendMode: "add",
      emitRatePerSec: 6500,
      lifetimeSec: 6.0,
      initialSpeedPxPerSec: 380,
      coneSpreadDeg: 180,
      particleSizePx: 80,
      endSizeScale: 1.5,
      gravityYPxPerSec2: 120,
      windXPxPerSec2: 260,
      airDrag: 0.8,
      turbulenceAmp: 180,
      previewTimeSec: 4.5,
      seed: 606,
    },
  },
];

export function getParticleVfxSample(id: ParticleVfxSampleId): ParticleVfxSamplePreset {
  return PARTICLE_VFX_SAMPLES.find((s) => s.id === id) ?? PARTICLE_VFX_SAMPLES[0];
}

export function createDefaultParticleForceConfig(): ParticleForceBudgetConfig {
  return cloneParticleForceConfig(PARTICLE_VFX_SAMPLES[0].config);
}

// ---------------------------------------------------------------------------
// Deterministic Mulberry32 PRNG & Threshold Audit
// ---------------------------------------------------------------------------

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function worstVerdict(a: BudgetVerdict, b: BudgetVerdict): BudgetVerdict {
  if (a === "fail" || b === "fail") return "fail";
  if (a === "warn" || b === "warn") return "warn";
  return "pass";
}

export function classifyParticleBudgetThresholds(
  steadyActiveParticles: number,
  overdrawRatio: number,
  offscreenEscapePct: number,
): { readonly checks: readonly BudgetCheckItem[]; readonly verdict: BudgetVerdict } {
  const s = normZero(steadyActiveParticles);
  const o = normZero(overdrawRatio);
  const e = normZero(offscreenEscapePct);

  const steadyStatus: BudgetVerdict =
    s > BUDGET_FAIL_STEADY_PARTICLES ? "fail" : s > BUDGET_WARN_STEADY_PARTICLES ? "warn" : "pass";
  const overdrawStatus: BudgetVerdict =
    o > BUDGET_FAIL_OVERDRAW_RATIO ? "fail" : o > BUDGET_WARN_OVERDRAW_RATIO ? "warn" : "pass";
  const escapeStatus: BudgetVerdict =
    e > BUDGET_FAIL_OFFSCREEN_PCT ? "fail" : e > BUDGET_WARN_OFFSCREEN_PCT ? "warn" : "pass";

  const checks: BudgetCheckItem[] = [
    {
      metric: "steadyActiveParticles",
      label: "定常同時粒子数",
      value: s,
      warnThreshold: BUDGET_WARN_STEADY_PARTICLES,
      failThreshold: BUDGET_FAIL_STEADY_PARTICLES,
      status: steadyStatus,
      message:
        steadyStatus === "fail"
          ? `定常同時粒子数が ${BUDGET_FAIL_STEADY_PARTICLES.toLocaleString()} を超過し 60fps 維持が困難です`
          : steadyStatus === "warn"
            ? `定常同時粒子数が ${BUDGET_WARN_STEADY_PARTICLES.toLocaleString()} を超過（高負荷域）`
            : "定常同時粒子数は安全圏です",
    },
    {
      metric: "overdrawRatio",
      label: "塗り重ね倍率",
      value: o,
      warnThreshold: BUDGET_WARN_OVERDRAW_RATIO,
      failThreshold: BUDGET_FAIL_OVERDRAW_RATIO,
      status: overdrawStatus,
      message:
        overdrawStatus === "fail"
          ? `画面塗り重ね倍率が ${BUDGET_FAIL_OVERDRAW_RATIO.toFixed(1)}x を超過しフィルレート破綻の恐れがあります`
          : overdrawStatus === "warn"
            ? `画面塗り重ね倍率が ${BUDGET_WARN_OVERDRAW_RATIO.toFixed(1)}x を超過（注意域）`
            : "画面塗り重ね倍率は安全圏です",
    },
    {
      metric: "offscreenEscapePct",
      label: "画面外離脱率",
      value: e,
      warnThreshold: BUDGET_WARN_OFFSCREEN_PCT,
      failThreshold: BUDGET_FAIL_OFFSCREEN_PCT,
      status: escapeStatus,
      message:
        escapeStatus === "fail"
          ? `代表粒子の ${BUDGET_FAIL_OFFSCREEN_PCT}% 超が画面外へ流出し描画効率が著しく低下しています`
          : escapeStatus === "warn"
            ? `代表粒子の ${BUDGET_WARN_OFFSCREEN_PCT}% 超が画面外へ流出しています`
            : "画面内滞在率は適正です",
    },
  ];

  const verdict = checks.reduce<BudgetVerdict>(
    (acc, item) => worstVerdict(acc, item.status),
    "pass",
  );
  return { checks, verdict };
}

function sampleEmitterSpawn(
  shape: EmitterShape,
  rng: () => number,
): { readonly x: number; readonly y: number; readonly baseAngleRad: number } {
  if (shape === "point") {
    return { x: 960, y: 760, baseAngleRad: -Math.PI / 2 };
  }
  if (shape === "line_top") {
    const x = 160 + rng() * 1600;
    return { x, y: 40, baseAngleRad: Math.PI / 2 };
  }
  if (shape === "circle_ring") {
    const theta = rng() * Math.PI * 2;
    const radius = 180;
    return {
      x: 960 + Math.cos(theta) * radius,
      y: 540 + Math.sin(theta) * radius,
      baseAngleRad: theta,
    };
  }
  // box_area
  return {
    x: 480 + rng() * 960,
    y: 300 + rng() * 480,
    baseAngleRad: Math.PI / 2,
  };
}

export function evaluateParticleForceBudget(
  config: ParticleForceBudgetConfig,
): ParticleForceBudgetEvaluation {
  const valid = validateParticleForceBudgetConfig(config);
  if (!valid.ok) {
    throw new Error(valid.error);
  }
  const c = valid.value;

  const steadyActiveParticles = normZero(c.emitRatePerSec * c.lifetimeSec);
  const effectivePreview = Math.min(c.previewTimeSec, c.lifetimeSec);
  const activeAtPreviewTime = normZero(c.emitRatePerSec * effectivePreview);

  const startRadiusPx = normZero(c.particleSizePx / 2);
  const endRadiusPx = normZero(startRadiusPx * c.endSizeScale);
  const avgAreaPx = normZero(
    (Math.PI *
      (startRadiusPx * startRadiusPx + startRadiusPx * endRadiusPx + endRadiusPx * endRadiusPx)) /
      3,
  );
  const overdrawRatio = normZero((steadyActiveParticles * avgAreaPx) / FRAME_AREA_PX);
  const terminalVelocityPxPerSec =
    c.airDrag > 0 ? normZero(Math.hypot(c.gravityYPxPerSec2, c.windXPxPerSec2) / c.airDrag) : null;

  const rng = createMulberry32(c.seed);
  const coneRad = (c.coneSpreadDeg * Math.PI) / 180;
  const subDt = Math.min(1 / 60, 0.25 / Math.max(1, c.airDrag));
  const maxTrailPoints = 9;

  const particles: SimulatedParticleSnapshot[] = [];
  let offscreenCount = 0;
  let speedSum = 0;
  let maxSpeed = 0;
  let sumX = 0;
  let sumY = 0;

  for (let i = 0; i < PARTICLE_SNAPSHOT_COUNT; i++) {
    const spawn = sampleEmitterSpawn(c.emitterShape, rng);
    const angleOffset = (rng() - 0.5) * coneRad;
    const speedFactor = 0.65 + rng() * 0.5;
    const lifePhase = rng(); // u in [0, 1)
    const phaseX = rng() * Math.PI * 2;
    const phaseY = rng() * Math.PI * 2;

    const ageSec = effectivePreview * lifePhase;
    const normalizedLife = c.lifetimeSec > 0 ? Math.min(1, Math.max(0, ageSec / c.lifetimeSec)) : 0;

    const launchAngle = spawn.baseAngleRad + angleOffset;
    let vx = Math.cos(launchAngle) * c.initialSpeedPxPerSec * speedFactor;
    let vy = Math.sin(launchAngle) * c.initialSpeedPxPerSec * speedFactor;
    let x = spawn.x;
    let y = spawn.y;

    const trail: ParticleTrailPoint[] = [{ x: normZero(x), y: normZero(y) }];
    if (ageSec > 0) {
      const steps = Math.max(1, Math.ceil(ageSec / subDt));
      const dt = ageSec / steps;
      const sampleEvery = Math.max(1, Math.floor(steps / (maxTrailPoints - 2)));
      let t = 0;
      for (let step = 1; step <= steps; step++) {
        const turbX = c.turbulenceAmp * Math.sin(t * 3.1 + phaseX);
        const turbY = c.turbulenceAmp * Math.cos(t * 2.7 + phaseY);
        vx += (c.windXPxPerSec2 + turbX - c.airDrag * vx) * dt;
        vy += (c.gravityYPxPerSec2 + turbY - c.airDrag * vy) * dt;
        x += vx * dt;
        y += vy * dt;
        t += dt;
        if (step % sampleEvery === 0 && trail.length < maxTrailPoints - 1) {
          trail.push({ x: normZero(x), y: normZero(y) });
        }
      }
      trail.push({ x: normZero(x), y: normZero(y) });
    }

    const speedPxPerSec = normZero(Math.hypot(vx, vy));
    const radiusPx = normZero(startRadiusPx + (endRadiusPx - startRadiusPx) * normalizedLife);
    // Smooth fade-in (0..0.15) and fade-out (0.75..1.0)
    let opacity = 1.0;
    if (normalizedLife < 0.15) opacity = 0.35 + (normalizedLife / 0.15) * 0.65;
    else if (normalizedLife > 0.75) opacity = Math.max(0.15, (1 - normalizedLife) / 0.25);

    const offscreen = x < 0 || x > CANVAS_WIDTH_PX || y < 0 || y > CANVAS_HEIGHT_PX;
    if (offscreen) offscreenCount += 1;

    speedSum += speedPxPerSec;
    if (speedPxPerSec > maxSpeed) maxSpeed = speedPxPerSec;
    sumX += x;
    sumY += y;

    particles.push({
      index: i,
      ageSec: normZero(ageSec),
      normalizedLife: normZero(normalizedLife),
      x: normZero(x),
      y: normZero(y),
      vx: normZero(vx),
      vy: normZero(vy),
      speedPxPerSec,
      radiusPx,
      opacity: normZero(opacity),
      offscreen,
      trail,
    });
  }

  const offscreenEscapePct = normZero((offscreenCount / PARTICLE_SNAPSHOT_COUNT) * 100);
  const { checks, verdict } = classifyParticleBudgetThresholds(
    steadyActiveParticles,
    overdrawRatio,
    offscreenEscapePct,
  );

  return {
    steadyActiveParticles,
    activeAtPreviewTime,
    startRadiusPx,
    endRadiusPx,
    avgAreaPx,
    overdrawRatio,
    terminalVelocityPxPerSec,
    offscreenCount,
    offscreenEscapePct,
    avgSpeedPxPerSec: normZero(speedSum / PARTICLE_SNAPSHOT_COUNT),
    maxSpeedPxPerSec: normZero(maxSpeed),
    meanX: normZero(sumX / PARTICLE_SNAPSHOT_COUNT),
    meanY: normZero(sumY / PARTICLE_SNAPSHOT_COUNT),
    particles,
    checks,
    verdict,
  };
}

// ---------------------------------------------------------------------------
// Strict Iterative JSON Scanner (Non-recursive, DoS / Prototype-Pollution Safe)
// ---------------------------------------------------------------------------

const SHORT_KEY_ESCAPE_SET = new Set(['"', "\\", "/", "b", "f", "n", "r", "t"]);

interface ScannerFrame {
  readonly kind: "object" | "array";
  readonly obj: Record<string, unknown> | null;
  readonly arr: unknown[] | null;
  readonly keys: Set<string> | null;
  expect: "key_or_end" | "colon" | "value" | "comma_or_end";
  currentKey: string;
}

export function scanStrictParticleJson(
  rawInput: string,
  limits: StrictJsonLimits = {
    maxBytes: PARTICLE_FORCE_MAX_PACK_BYTES,
    maxNodes: PARTICLE_FORCE_MAX_PACK_NODES,
    maxDepth: PARTICLE_FORCE_MAX_JSON_DEPTH,
    forbidQuarantinedKey: true,
  },
): ScanResult<unknown> {
  if (typeof rawInput !== "string") {
    return { ok: false, error: "JSON 入力が文字列ではありません" };
  }
  // Check UTF-8 byte length BEFORE stripping BOM
  if (utf8ByteLength(rawInput) > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${limits.maxBytes.toLocaleString()} bytes）を超えています`,
    };
  }
  if (rawInput.length === 0) {
    return { ok: false, error: "JSON 入力が空です" };
  }

  let s = rawInput;
  if (s.charCodeAt(0) === 0xfeff) {
    s = s.slice(1);
    if (s.length === 0) return { ok: false, error: "BOM のみの JSON は無効です" };
    if (s.charCodeAt(0) === 0xfeff) return { ok: false, error: "二重 BOM は無効です" };
  }
  if (s.indexOf("\uFEFF") !== -1) {
    return { ok: false, error: "先頭以外の BOM 文字は許可されていません" };
  }

  let pos = 0;
  const len = s.length;
  let nodes = 0;

  const bumpNode = (): string | null => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      return `JSON ノード数が上限（${limits.maxNodes.toLocaleString()}）を超えています`;
    }
    return null;
  };

  const skipWs = () => {
    while (pos < len) {
      const c = s.charCodeAt(pos);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos += 1;
      else break;
    }
  };

  const isForbiddenControlCode = (code: number): boolean =>
    code < 0x20 || (code >= 0x7f && code <= 0x9f);

  const readString = (isKey: boolean): ScanResult<string> => {
    if (s.charCodeAt(pos) !== 0x22) {
      return { ok: false, error: "文字列開始引用符がありません" };
    }
    pos += 1;
    let out = "";
    while (pos < len) {
      const c = s.charCodeAt(pos);
      if (c === 0x22) {
        pos += 1;
        return { ok: true, value: out };
      }
      if (isForbiddenControlCode(c)) {
        return { ok: false, error: "文字列内に制御文字が含まれています" };
      }
      if (c >= 0xd800 && c <= 0xdbff) {
        const next = pos + 1 < len ? s.charCodeAt(pos + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) {
          return { ok: false, error: "孤立サロゲート（上位）が含まれています" };
        }
        out += s[pos] + s[pos + 1];
        pos += 2;
        continue;
      }
      if (c >= 0xdc00 && c <= 0xdfff) {
        return { ok: false, error: "孤立サロゲート（下位）が含まれています" };
      }
      if (c === 0x5c) {
        pos += 1;
        if (pos >= len) return { ok: false, error: "エスケープが途中で終了しています" };
        const esc = s[pos];
        if (isKey && SHORT_KEY_ESCAPE_SET.has(esc)) {
          return { ok: false, error: "オブジェクトキー内の短縮エスケープは禁止されています" };
        }
        if (esc === "b" || esc === "f") {
          return { ok: false, error: "制御エスケープ \\b / \\f は禁止されています" };
        }
        if (esc === '"' || esc === "\\" || esc === "/") {
          out += esc;
          pos += 1;
        } else if (esc === "n") {
          out += "\n";
          pos += 1;
        } else if (esc === "r") {
          out += "\r";
          pos += 1;
        } else if (esc === "t") {
          out += "\t";
          pos += 1;
        } else if (esc === "u") {
          const hex = s.slice(pos + 1, pos + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            return { ok: false, error: "不正な Unicode エスケープです" };
          }
          const code = Number.parseInt(hex, 16);
          pos += 5;
          if (code === 0xfeff) {
            return { ok: false, error: "\\uFEFF エスケープは禁止されています" };
          }
          if (isForbiddenControlCode(code)) {
            return { ok: false, error: "制御文字 Unicode エスケープは禁止されています" };
          }
          if (code >= 0xd800 && code <= 0xdbff) {
            if (s[pos] !== "\\" || s[pos + 1] !== "u") {
              return { ok: false, error: "エスケープ孤立サロゲート（上位）が含まれています" };
            }
            const lowHex = s.slice(pos + 2, pos + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(lowHex)) {
              return { ok: false, error: "不正な下位サロゲートエスケープです" };
            }
            const lowCode = Number.parseInt(lowHex, 16);
            if (lowCode < 0xdc00 || lowCode > 0xdfff) {
              return { ok: false, error: "不正なサロゲートペアです" };
            }
            out += String.fromCharCode(code, lowCode);
            pos += 6;
          } else if (code >= 0xdc00 && code <= 0xdfff) {
            return { ok: false, error: "エスケープ孤立サロゲート（下位）が含まれています" };
          } else {
            out += String.fromCharCode(code);
          }
        } else {
          return { ok: false, error: `未知のエスケープシーケンス \\${esc} です` };
        }
        continue;
      }
      out += s[pos];
      pos += 1;
    }
    return { ok: false, error: "文字列が閉じられていません" };
  };

  const readNumber = (): ScanResult<number> => {
    const start = pos;
    if (s[pos] === "-") pos += 1;
    if (pos >= len) return { ok: false, error: "不正な数値です" };
    if (s[pos] === "0") {
      pos += 1;
    } else if (s[pos] >= "1" && s[pos] <= "9") {
      while (pos < len && s[pos] >= "0" && s[pos] <= "9") pos += 1;
    } else {
      return { ok: false, error: "不正な数値です" };
    }
    if (s[pos] === ".") {
      pos += 1;
      if (pos >= len || s[pos] < "0" || s[pos] > "9") {
        return { ok: false, error: "小数部のない不正な数値です" };
      }
      while (pos < len && s[pos] >= "0" && s[pos] <= "9") pos += 1;
    }
    if (s[pos] === "e" || s[pos] === "E") {
      pos += 1;
      if (s[pos] === "+" || s[pos] === "-") pos += 1;
      if (pos >= len || s[pos] < "0" || s[pos] > "9") {
        return { ok: false, error: "指数部のない不正な数値です" };
      }
      while (pos < len && s[pos] >= "0" && s[pos] <= "9") pos += 1;
    }
    const token = s.slice(start, pos);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return { ok: false, error: `非有限数値（${token}）は許可されていません` };
    }
    return { ok: true, value: normZero(num) };
  };

  const stack: ScannerFrame[] = [];
  let rootAssigned = false;
  let rootValue: unknown;

  const attachValue = (val: unknown): string | null => {
    if (stack.length === 0) {
      if (rootAssigned) return "ルート値が複数存在します";
      rootAssigned = true;
      rootValue = val;
      return null;
    }
    const top = stack[stack.length - 1];
    if (top.kind === "object" && top.obj) {
      Object.defineProperty(top.obj, top.currentKey, {
        value: val,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      top.expect = "comma_or_end";
      return null;
    }
    if (top.kind === "array" && top.arr) {
      top.arr.push(val);
      top.expect = "comma_or_end";
      return null;
    }
    return "内部パース状態が不正です";
  };

  while (true) {
    skipWs();
    if (stack.length === 0 && rootAssigned) {
      if (pos !== len) return { ok: false, error: "JSON 末尾に不要なゴミ文字があります" };
      return { ok: true, value: rootValue, nodeCount: nodes };
    }
    if (pos >= len) return { ok: false, error: "JSON が途中で終了しています" };

    if (stack.length > 0) {
      const top = stack[stack.length - 1];
      const ch = s[pos];
      if (top.kind === "object") {
        if (top.expect === "key_or_end") {
          if (ch === "}") {
            pos += 1;
            const finished = stack.pop();
            const err = attachValue(finished?.obj);
            if (err) return { ok: false, error: err };
            continue;
          }
          if (ch !== '"') return { ok: false, error: "オブジェクトキーが期待されています" };
          const keyRes = readString(true);
          if (!keyRes.ok) return keyRes;
          const key = keyRes.value;
          if (isPollutedObjectKey(key)) {
            return { ok: false, error: `禁止キー「${key}」は許可されていません` };
          }
          if (limits.forbidQuarantinedKey && key === "__quarantined") {
            return { ok: false, error: "隔離マーカーキー「__quarantined」は禁止されています" };
          }
          if (top.keys?.has(key)) {
            return { ok: false, error: `重複キー「${key}」が検出されました` };
          }
          top.keys?.add(key);
          top.currentKey = key;
          top.expect = "colon";
          continue;
        }
        if (top.expect === "colon") {
          if (ch !== ":") return { ok: false, error: "コロン ':' が期待されています" };
          pos += 1;
          top.expect = "value";
          continue;
        }
        if (top.expect === "comma_or_end") {
          if (ch === "}") {
            pos += 1;
            const finished = stack.pop();
            const err = attachValue(finished?.obj);
            if (err) return { ok: false, error: err };
            continue;
          }
          if (ch === ",") {
            pos += 1;
            skipWs();
            if (pos >= len || s[pos] === "}") {
              return { ok: false, error: "末尾カンマは許可されていません" };
            }
            top.expect = "key_or_end";
            continue;
          }
          return { ok: false, error: "オブジェクト区切り ',' または '}' が期待されています" };
        }
      } else if (top.kind === "array") {
        if (top.expect === "value" && ch === "]") {
          if ((top.arr?.length ?? 0) > 0) {
            return { ok: false, error: "末尾カンマは許可されていません" };
          }
          pos += 1;
          const finished = stack.pop();
          const err = attachValue(finished?.arr);
          if (err) return { ok: false, error: err };
          continue;
        }
        if (top.expect === "comma_or_end") {
          if (ch === "]") {
            pos += 1;
            const finished = stack.pop();
            const err = attachValue(finished?.arr);
            if (err) return { ok: false, error: err };
            continue;
          }
          if (ch === ",") {
            pos += 1;
            skipWs();
            if (pos >= len || s[pos] === "]") {
              return { ok: false, error: "末尾カンマは許可されていません" };
            }
            top.expect = "value";
            continue;
          }
          return { ok: false, error: "配列区切り ',' または ']' が期待されています" };
        }
      }
    }

    const nodeErr = bumpNode();
    if (nodeErr) return { ok: false, error: nodeErr };

    const ch = s[pos];
    if (ch === "{") {
      if (stack.length + 1 > limits.maxDepth) {
        return { ok: false, error: `JSON 入れ子深さが上限（${limits.maxDepth}）を超えています` };
      }
      pos += 1;
      stack.push({
        kind: "object",
        obj: Object.create(null) as Record<string, unknown>,
        arr: null,
        keys: new Set<string>(),
        expect: "key_or_end",
        currentKey: "",
      });
      continue;
    }
    if (ch === "[") {
      if (stack.length + 1 > limits.maxDepth) {
        return { ok: false, error: `JSON 入れ子深さが上限（${limits.maxDepth}）を超えています` };
      }
      pos += 1;
      stack.push({
        kind: "array",
        obj: null,
        arr: [],
        keys: null,
        expect: "value",
        currentKey: "",
      });
      continue;
    }
    if (ch === '"') {
      const strRes = readString(false);
      if (!strRes.ok) return strRes;
      const err = attachValue(strRes.value);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "t" && s.startsWith("true", pos)) {
      pos += 4;
      const err = attachValue(true);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "f" && s.startsWith("false", pos)) {
      pos += 5;
      const err = attachValue(false);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "n" && s.startsWith("null", pos)) {
      pos += 4;
      const err = attachValue(null);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const numRes = readNumber();
      if (!numRes.ok) return numRes;
      const err = attachValue(numRes.value);
      if (err) return { ok: false, error: err };
      continue;
    }
    return { ok: false, error: `予期しないトークン '${ch}' が検出されました` };
  }
}

// ---------------------------------------------------------------------------
// Sanitization Helpers (Local Paths, CSV, Markdown, XML/SVG)
// ---------------------------------------------------------------------------

const LOCAL_PATH_REDACT_RE =
  /https?:\/\/[^\s"'<>]*|file:\/\/[^\s"'<>]*|\\\\[a-zA-Z0-9._-]+\\[a-zA-Z0-9._$-]+(?:\\[^\s"'<>]*)*|[a-zA-Z]:[\\/][^\s"'<>]*|(?:\/(?:Users|home|tmp|var|etc|opt|root|mnt|media|private)\/[^\s"'<>]*)|(?:~\/[^\s"'<>]*)/gi;

export function redactLocalPaths(input: string): string {
  return input.replace(LOCAL_PATH_REDACT_RE, (match) =>
    /^https?:\/\//i.test(match) ? match : "[local-path]",
  );
}

function isCsvInvisibleSkipCode(c: number): boolean {
  return (
    c === 0x0020 ||
    c === 0x00a0 ||
    c === 0x000b ||
    c === 0x000c ||
    c === 0x00ad ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200f) ||
    (c >= 0x2028 && c <= 0x202f) ||
    c === 0x205f ||
    (c >= 0x2060 && c <= 0x206f) ||
    c === 0x3000 ||
    c === 0xfeff
  );
}

const PURE_NEGATIVE_NUMBER_RE = /^-\d+(?:\.\d+)?$/;

export function sanitizeCsvCell(raw: unknown): string {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? String(normZero(raw)) : "";
  }
  // Redact local paths FIRST, then check formula risk (including newly exposed leading chars)
  const str = redactLocalPaths(String(raw ?? ""));
  if (str.length > 0 && str[0] === "-" && PURE_NEGATIVE_NUMBER_RE.test(str)) {
    return str;
  }
  // Skip invisible/space chars (NOT \t, \r, \n!)
  let idx = 0;
  while (idx < str.length && isCsvInvisibleSkipCode(str.charCodeAt(idx))) {
    idx += 1;
  }
  const head = idx < str.length ? str[idx] : "";
  const isFormulaRisk =
    head === "=" ||
    head === "+" ||
    head === "-" ||
    head === "@" ||
    head === "\t" ||
    head === "\r" ||
    head === "\n";
  const guarded = isFormulaRisk ? `'${str}` : str;
  if (/[",\r\n]/.test(guarded)) {
    return `"${guarded.replaceAll('"', '""')}"`;
  }
  return guarded;
}

function stripInvisibleChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    if (
      (c >= 0x0000 && c <= 0x0008) ||
      c === 0x000b ||
      c === 0x000c ||
      (c >= 0x000e && c <= 0x001f) ||
      (c >= 0x007f && c <= 0x009f) ||
      c === 0x00ad ||
      (c >= 0x200b && c <= 0x200f) ||
      (c >= 0x202a && c <= 0x202e) ||
      (c >= 0x2060 && c <= 0x2069) ||
      c === 0xfeff
    ) {
      continue;
    }
    out += input[i];
  }
  return out;
}

const NAMED_ENTITY_MAP: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: " ",
};

function decodeHtmlEntitiesOnce(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);?/g, (match, body: string) => {
    const lower = body.toLowerCase();
    if (Object.hasOwn(NAMED_ENTITY_MAP, lower)) return NAMED_ENTITY_MAP[lower];
    if (lower.startsWith("#x")) {
      const cp = Number.parseInt(lower.slice(2), 16);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return "";
      if (cp >= 0xd800 && cp <= 0xdfff) return "";
      if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return "";
      return String.fromCodePoint(cp);
    }
    if (lower.startsWith("#")) {
      const cp = Number.parseInt(lower.slice(1), 10);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return "";
      if (cp >= 0xd800 && cp <= 0xdfff) return "";
      if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return "";
      return String.fromCodePoint(cp);
    }
    return match;
  });
}

const DANGEROUS_SCHEME_RE =
  /(?:j[\s\t\r\n]*a[\s\t\r\n]*v[\s\t\r\n]*a[\s\t\r\n]*s[\s\t\r\n]*c[\s\t\r\n]*r[\s\t\r\n]*i[\s\t\r\n]*p[\s\t\r\n]*t|v[\s\t\r\n]*b[\s\t\r\n]*s[\s\t\r\n]*c[\s\t\r\n]*r[\s\t\r\n]*i[\s\t\r\n]*p[\s\t\r\n]*t|d[\s\t\r\n]*a[\s\t\r\n]*t[\s\t\r\n]*a|f[\s\t\r\n]*i[\s\t\r\n]*l[\s\t\r\n]*e)[\s\t\r\n]*:/gi;

function neutralizeDangerousSchemes(text: string): string {
  return text.replace(DANGEROUS_SCHEME_RE, (m) => `${m.replace(/[\s\t\r\n:]/g, "")}_blocked:`);
}

export function sanitizeMarkdownText(raw: string): string {
  // 1. Redact local paths FIRST
  let cur = redactLocalPaths(raw);
  // 2. Iterative entity decode + invisible stripping (max 8 iterations, fail-closed)
  let converged = false;
  for (let i = 0; i < 8; i++) {
    const next = stripInvisibleChars(decodeHtmlEntitiesOnce(cur));
    if (next === cur) {
      converged = true;
      break;
    }
    cur = next;
  }
  if (!converged) return "[sanitized]";
  // 3. Re-redact revealed local paths & neutralize dangerous schemes
  cur = neutralizeDangerousSchemes(redactLocalPaths(cur));
  // 4. Neutralize fences (```, ~~~), inline backticks, escape '<', flatten CR/LF
  return cur
    .replaceAll("```", "'''")
    .replaceAll("~~~", "---")
    .replaceAll("`", "'")
    .replaceAll("<", "&lt;")
    .replaceAll("\r", " ")
    .replaceAll("\n", " ");
}

const SVG_FORBIDDEN_TOKEN_RE =
  /var\s*\(|url\s*\(|<\s*\/?\s*(?:clippath|script|foreignobject|animate|set|use|image)\b|&lt;\s*\/?\s*(?:clippath|script|foreignobject|animate|set|use|image)\b|\bon[a-z]+\s*=|\b(?:src|href|xlink:href|style)\s*=|(?:javascript|vbscript|data)\s*:/gi;

function stripIllegalXmlChars(raw: string): string {
  let cleaned = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < raw.length ? raw.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        cleaned += raw[i] + raw[i + 1];
        i += 1;
      }
      continue;
    }
    if (c >= 0xdc00 && c <= 0xdfff) continue;
    if (
      (c >= 0x00 && c <= 0x08) ||
      c === 0x0b ||
      c === 0x0c ||
      (c >= 0x0e && c <= 0x1f) ||
      c === 0xfffe ||
      c === 0xffff
    ) {
      continue;
    }
    cleaned += raw[i];
  }
  return cleaned;
}

export function sanitizeSvgLabel(raw: string): string {
  let cur = stripIllegalXmlChars(redactLocalPaths(raw));
  // Neutralize forbidden tokens case-insensitively BEFORE escaping XML
  cur = cur.replace(SVG_FORBIDDEN_TOKEN_RE, "[blocked]");
  // Escape 5 XML chars
  const escaped = cur
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
  // Final pass to guarantee even entity-escaped forms like &lt;script never survive
  return escaped.replace(SVG_FORBIDDEN_TOKEN_RE, "[blocked]");
}

function escapeXmlText(raw: string): string {
  return stripIllegalXmlChars(raw)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatNumMd(value: number | null, digits = 2): string {
  return typeof value === "number" && Number.isFinite(value)
    ? normZero(value).toFixed(digits)
    : "—";
}

// ---------------------------------------------------------------------------
// 2 Live HEX-Resolved SVGs (ZERO var(, url(, <clipPath, <script, on*=, href=)
// ---------------------------------------------------------------------------

interface SvgHexPalette {
  readonly bg: string;
  readonly surface: string;
  readonly border: string;
  readonly textPrimary: string;
  readonly textMuted: string;
  readonly ok: string;
  readonly warn: string;
  readonly fail: string;
  readonly accent: string;
  readonly particle: string;
  readonly gravity: string;
  readonly wind: string;
}

const SVG_PALETTES: Readonly<Record<ParticleSvgTheme, SvgHexPalette>> = {
  dark: {
    bg: "#141518",
    surface: "#1e2024",
    border: "#343841",
    textPrimary: "#e6e8ec",
    textMuted: "#939aa9",
    ok: "#3fb97a",
    warn: "#d9a441",
    fail: "#e05a5a",
    accent: "#4b8df8",
    particle: "#7dd3fc",
    gravity: "#f07171",
    wind: "#6ba5ff",
  },
  light: {
    bg: "#eef1f6",
    surface: "#ffffff",
    border: "#cbd5e1",
    textPrimary: "#0f172a",
    textMuted: "#475569",
    ok: "#065f46",
    warn: "#92400e",
    fail: "#991b1b",
    accent: "#1d4ed8",
    particle: "#0284c7",
    gravity: "#b91c1c",
    wind: "#1d4ed8",
  },
};

function verdictColor(pal: SvgHexPalette, v: BudgetVerdict): string {
  return v === "fail" ? pal.fail : v === "warn" ? pal.warn : pal.ok;
}

export function renderParticleFieldSvg(
  config: ParticleForceBudgetConfig,
  evaluation: ParticleForceBudgetEvaluation,
  theme: ParticleSvgTheme = "dark",
): string {
  const pal = SVG_PALETTES[theme];
  const width = 480;
  const height = 270;
  const padX = 24;
  const padT = 30;
  const padB = 18;
  const plotW = width - padX * 2;
  const plotH = height - padT - padB;

  const mapX = (px: number) => padX + (px / CANVAS_WIDTH_PX) * plotW;
  const mapY = (py: number) => padT + (py / CANVAS_HEIGHT_PX) * plotH;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="パーティクル力場と軌跡スナップショット図">`,
    `<rect x="0" y="0" width="${width}" height="${height}" rx="4" fill="${pal.bg}" stroke="${pal.border}" stroke-width="1"/>`,
    `<text x="12" y="19" font-size="11" font-family="sans-serif" font-weight="600" fill="${pal.textPrimary}">${sanitizeSvgLabel(config.label || "パーティクル力場")}</text>`,
    `<text x="${width - 12}" y="19" font-size="10" font-family="monospace" text-anchor="end" fill="${verdictColor(pal, evaluation.verdict)}">${escapeXmlText(`t=${config.previewTimeSec.toFixed(1)}s / ${VERDICT_LABELS_JA[evaluation.verdict]}`)}</text>`,
    `<rect x="${padX}" y="${padT}" width="${plotW}" height="${plotH}" fill="${pal.surface}" stroke="${pal.border}" stroke-width="1"/>`,
  ];

  // Emitter shape outline
  if (config.emitterShape === "point") {
    parts.push(
      `<circle cx="${mapX(960).toFixed(1)}" cy="${mapY(760).toFixed(1)}" r="5" fill="none" stroke="${pal.accent}" stroke-width="1.5"/>`,
    );
  } else if (config.emitterShape === "line_top") {
    parts.push(
      `<line x1="${mapX(160).toFixed(1)}" y1="${mapY(40).toFixed(1)}" x2="${mapX(1760).toFixed(1)}" y2="${mapY(40).toFixed(1)}" stroke="${pal.accent}" stroke-width="2" stroke-dasharray="5 3"/>`,
    );
  } else if (config.emitterShape === "circle_ring") {
    const rx = (180 / CANVAS_WIDTH_PX) * plotW;
    const ry = (180 / CANVAS_HEIGHT_PX) * plotH;
    parts.push(
      `<ellipse cx="${mapX(960).toFixed(1)}" cy="${mapY(540).toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="none" stroke="${pal.accent}" stroke-width="1.5" stroke-dasharray="4 3"/>`,
    );
  } else {
    parts.push(
      `<rect x="${mapX(480).toFixed(1)}" y="${mapY(300).toFixed(1)}" width="${((960 / CANVAS_WIDTH_PX) * plotW).toFixed(1)}" height="${((480 / CANVAS_HEIGHT_PX) * plotH).toFixed(1)}" fill="none" stroke="${pal.accent}" stroke-width="1.5" stroke-dasharray="4 3"/>`,
    );
  }

  // Particle trails & snapshots (clamped visually to canvas frame border margin)
  for (const p of evaluation.particles) {
    if (p.trail.length >= 2) {
      const pts = p.trail
        .map((pt) => `${mapX(pt.x).toFixed(1)},${mapY(pt.y).toFixed(1)}`)
        .join(" ");
      parts.push(
        `<polyline points="${pts}" fill="none" stroke="${p.offscreen ? pal.warn : pal.particle}" stroke-opacity="${(p.opacity * 0.42).toFixed(2)}" stroke-width="1"/>`,
      );
    }
    if (
      p.x >= -120 &&
      p.x <= CANVAS_WIDTH_PX + 120 &&
      p.y >= -120 &&
      p.y <= CANVAS_HEIGHT_PX + 120
    ) {
      const drawR = Math.max(1.5, Math.min(20, (p.radiusPx / CANVAS_WIDTH_PX) * plotW));
      parts.push(
        `<circle cx="${mapX(p.x).toFixed(1)}" cy="${mapY(p.y).toFixed(1)}" r="${drawR.toFixed(1)}" fill="${p.offscreen ? pal.warn : pal.particle}" fill-opacity="${(p.opacity * 0.72).toFixed(2)}"/>`,
      );
    }
  }

  // Gravity & Wind force vector arrows anchored in top-right inset of frame
  const originX = padX + plotW - 44;
  const originY = padT + 38;
  const gxLen = 0;
  const gyLen = Math.max(-28, Math.min(28, (config.gravityYPxPerSec2 / 1200) * 28));
  const wxLen = Math.max(-28, Math.min(28, (config.windXPxPerSec2 / 1200) * 28));
  parts.push(
    `<circle cx="${originX}" cy="${originY}" r="2.5" fill="${pal.textPrimary}"/>`,
    `<line x1="${originX}" y1="${originY}" x2="${(originX + gxLen).toFixed(1)}" y2="${(originY + gyLen).toFixed(1)}" stroke="${pal.gravity}" stroke-width="2"/>`,
    `<line x1="${originX}" y1="${originY}" x2="${(originX + wxLen).toFixed(1)}" y2="${originY}" stroke="${pal.wind}" stroke-width="2"/>`,
    `<text x="${padX + 6}" y="${height - 5}" font-size="10" font-family="monospace" fill="${pal.textMuted}">${escapeXmlText(`g=${config.gravityYPxPerSec2} w=${config.windXPxPerSec2} drag=${config.airDrag.toFixed(1)} off=${evaluation.offscreenEscapePct.toFixed(1)}%`)}</text>`,
  );

  parts.push("</svg>");
  return parts.join("");
}

export function renderParticleBudgetCurveSvg(
  config: ParticleForceBudgetConfig,
  evaluation: ParticleForceBudgetEvaluation,
  theme: ParticleSvgTheme = "dark",
): string {
  const pal = SVG_PALETTES[theme];
  const width = 480;
  const height = 210;
  const padL = 48;
  const padR = 16;
  const padT = 26;
  const chart1H = 88;
  const plotW = width - padL - padR;

  const maxParticlesY = Math.max(
    BUDGET_FAIL_STEADY_PARTICLES * 1.15,
    evaluation.steadyActiveParticles * 1.1,
    1000,
  );
  const scaleX = (t: number) => padL + (t / 15.0) * plotW;
  const scaleY = (n: number) =>
    padT + chart1H - (Math.min(maxParticlesY, Math.max(0, n)) / maxParticlesY) * chart1H;

  const curvePts: string[] = [];
  for (let s = 0; s <= 30; s++) {
    const t = s * 0.5;
    const active = config.emitRatePerSec * Math.min(t, config.lifetimeSec);
    curvePts.push(`${scaleX(t).toFixed(1)},${scaleY(active).toFixed(1)}`);
  }

  const warnY = scaleY(BUDGET_WARN_STEADY_PARTICLES);
  const failY = scaleY(BUDGET_FAIL_STEADY_PARTICLES);
  const curX = scaleX(config.previewTimeSec);
  const curY = scaleY(evaluation.activeAtPreviewTime);

  // Overdraw comparison bars (bottom strip)
  const barTop = 148;
  const maxOdScale = Math.max(
    BUDGET_FAIL_OVERDRAW_RATIO * 1.25,
    evaluation.overdrawRatio * 1.15,
    12,
  );
  const odW = (val: number) =>
    Math.max(2, (Math.min(maxOdScale, Math.max(0, val)) / maxOdScale) * plotW);
  const odStatusColor = verdictColor(
    pal,
    evaluation.overdrawRatio > BUDGET_FAIL_OVERDRAW_RATIO
      ? "fail"
      : evaluation.overdrawRatio > BUDGET_WARN_OVERDRAW_RATIO
        ? "warn"
        : "pass",
  );

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="同時粒子数立ち上がり曲線とオーバードロー負荷上限比較図">`,
    `<rect x="0" y="0" width="${width}" height="${height}" rx="4" fill="${pal.bg}" stroke="${pal.border}" stroke-width="1"/>`,
    `<text x="12" y="17" font-size="11" font-family="sans-serif" font-weight="600" fill="${pal.textPrimary}">${escapeXmlText("0→15s 同時粒子数＆オーバードロー上限比較")}</text>`,
    `<rect x="${padL}" y="${padT}" width="${plotW}" height="${chart1H}" fill="${pal.surface}" stroke="${pal.border}" stroke-width="1"/>`,
    `<line x1="${padL}" y1="${warnY.toFixed(1)}" x2="${padL + plotW}" y2="${warnY.toFixed(1)}" stroke="${pal.warn}" stroke-width="1" stroke-dasharray="4 3"/>`,
    `<line x1="${padL}" y1="${failY.toFixed(1)}" x2="${padL + plotW}" y2="${failY.toFixed(1)}" stroke="${pal.fail}" stroke-width="1" stroke-dasharray="4 3"/>`,
    `<text x="${padL - 4}" y="${(warnY + 3).toFixed(1)}" font-size="10" font-family="monospace" text-anchor="end" fill="${pal.warn}">12k</text>`,
    `<text x="${padL - 4}" y="${(failY + 3).toFixed(1)}" font-size="10" font-family="monospace" text-anchor="end" fill="${pal.fail}">30k</text>`,
    `<polyline points="${curvePts.join(" ")}" fill="none" stroke="${pal.accent}" stroke-width="2"/>`,
    `<line x1="${curX.toFixed(1)}" y1="${padT}" x2="${curX.toFixed(1)}" y2="${padT + chart1H}" stroke="${pal.textMuted}" stroke-width="1" stroke-dasharray="2 2"/>`,
    `<circle cx="${curX.toFixed(1)}" cy="${curY.toFixed(1)}" r="3.5" fill="${verdictColor(pal, evaluation.verdict)}"/>`,
    `<text x="${padL}" y="${padT + chart1H + 12}" font-size="10" font-family="monospace" fill="${pal.textMuted}">0s</text>`,
    `<text x="${padL + plotW / 2}" y="${padT + chart1H + 12}" font-size="10" font-family="monospace" text-anchor="middle" fill="${pal.textMuted}">7.5s</text>`,
    `<text x="${padL + plotW}" y="${padT + chart1H + 12}" font-size="10" font-family="monospace" text-anchor="end" fill="${pal.textMuted}">15s</text>`,
    `<text x="12" y="${barTop - 6}" font-size="10" font-family="sans-serif" font-weight="600" fill="${pal.textMuted}">${escapeXmlText(`オーバードロー倍率: ${evaluation.overdrawRatio.toFixed(2)}x`)}</text>`,
    `<rect x="${padL}" y="${barTop}" width="${plotW}" height="14" rx="2" fill="${pal.surface}" stroke="${pal.border}" stroke-width="1"/>`,
    `<rect x="${padL}" y="${barTop}" width="${odW(evaluation.overdrawRatio).toFixed(1)}" height="14" rx="2" fill="${odStatusColor}"/>`,
    `<line x1="${(padL + odW(BUDGET_WARN_OVERDRAW_RATIO)).toFixed(1)}" y1="${barTop - 2}" x2="${(padL + odW(BUDGET_WARN_OVERDRAW_RATIO)).toFixed(1)}" y2="${barTop + 16}" stroke="${pal.warn}" stroke-width="1.5"/>`,
    `<line x1="${(padL + odW(BUDGET_FAIL_OVERDRAW_RATIO)).toFixed(1)}" y1="${barTop - 2}" x2="${(padL + odW(BUDGET_FAIL_OVERDRAW_RATIO)).toFixed(1)}" y2="${barTop + 16}" stroke="${pal.fail}" stroke-width="1.5"/>`,
    `<text x="${padL + odW(BUDGET_WARN_OVERDRAW_RATIO)}" y="${barTop + 28}" font-size="10" font-family="monospace" text-anchor="middle" fill="${pal.warn}">4x</text>`,
    `<text x="${padL + odW(BUDGET_FAIL_OVERDRAW_RATIO)}" y="${barTop + 28}" font-size="10" font-family="monospace" text-anchor="middle" fill="${pal.fail}">10x</text>`,
    `<text x="${padL + plotW}" y="${height - 8}" font-size="10" font-family="monospace" text-anchor="end" fill="${pal.textMuted}">${escapeXmlText(`定常 ${Math.round(evaluation.steadyActiveParticles).toLocaleString()} 粒`)}</text>`,
    "</svg>",
  ];
  return parts.join("");
}

// ---------------------------------------------------------------------------
// 4 Export Formats (JSON Pack / CSV / Markdown / SVG)
// ---------------------------------------------------------------------------

export function exportParticleForcePackJson(config: ParticleForceBudgetConfig): ScanResult<string> {
  const valid = validateParticleForceBudgetConfig(config);
  if (!valid.ok) return valid;
  const ev = evaluateParticleForceBudget(valid.value);
  const pack = {
    format: PARTICLE_FORCE_PACK_FORMAT,
    schemaVersion: PARTICLE_FORCE_SCHEMA_VERSION,
    config: valid.value,
    summary: {
      steadyActiveParticles: ev.steadyActiveParticles,
      activeAtPreviewTime: ev.activeAtPreviewTime,
      avgAreaPx: ev.avgAreaPx,
      overdrawRatio: ev.overdrawRatio,
      terminalVelocityPxPerSec: ev.terminalVelocityPxPerSec,
      offscreenEscapePct: ev.offscreenEscapePct,
      verdict: ev.verdict,
    },
  };
  const json = JSON.stringify(pack, null, 2);
  const scan = scanStrictParticleJson(json, {
    maxBytes: PARTICLE_FORCE_MAX_PACK_BYTES,
    maxNodes: PARTICLE_FORCE_MAX_PACK_NODES,
    maxDepth: PARTICLE_FORCE_MAX_JSON_DEPTH,
    forbidQuarantinedKey: true,
  });
  if (!scan.ok) return scan;
  return { ok: true, value: json };
}

export function parseParticleForcePackJson(rawJson: string): ScanResult<ParticleForceBudgetConfig> {
  const scan = scanStrictParticleJson(rawJson, {
    maxBytes: PARTICLE_FORCE_MAX_PACK_BYTES,
    maxNodes: PARTICLE_FORCE_MAX_PACK_NODES,
    maxDepth: PARTICLE_FORCE_MAX_JSON_DEPTH,
    forbidQuarantinedKey: true,
  });
  if (!scan.ok) return scan;
  const root = scan.value;
  if (!isPlainRecord(root)) {
    return { ok: false, error: "パック JSON のルートはオブジェクトである必要があります" };
  }
  const allowed = new Set(["format", "schemaVersion", "config", "summary"]);
  for (const k of Object.keys(root)) {
    if (!allowed.has(k)) {
      return { ok: false, error: `未知のパック項目「${k}」が含まれています` };
    }
  }
  if (!Object.hasOwn(root, "format") || root.format !== PARTICLE_FORCE_PACK_FORMAT) {
    return { ok: false, error: "未対応のパックフォーマットです" };
  }
  if (
    !Object.hasOwn(root, "schemaVersion") ||
    root.schemaVersion !== PARTICLE_FORCE_SCHEMA_VERSION
  ) {
    return { ok: false, error: "未対応のスキーマバージョンです" };
  }
  if (!Object.hasOwn(root, "config")) {
    return { ok: false, error: "必須項目「config」が不足しています" };
  }
  return validateParticleForceBudgetConfig(root.config);
}

export function exportParticleForceCsv(
  config: ParticleForceBudgetConfig,
  evaluation: ParticleForceBudgetEvaluation,
): string {
  const header = ["category", "name", "value", "unit_or_status", "note"];
  const rows: string[] = [header.map(sanitizeCsvCell).join(",")];
  const pushRow = (category: string, name: string, value: unknown, unit: string, note = "") => {
    rows.push([category, name, value, unit, note].map(sanitizeCsvCell).join(","));
  };
  pushRow("meta", "label", config.label, "text");
  pushRow("meta", "emitterShape", config.emitterShape, "enum");
  pushRow("meta", "blendMode", config.blendMode, "enum");
  pushRow("param", "emitRatePerSec", config.emitRatePerSec, "particles/s");
  pushRow("param", "lifetimeSec", config.lifetimeSec, "s");
  pushRow("param", "initialSpeedPxPerSec", config.initialSpeedPxPerSec, "px/s");
  pushRow("param", "coneSpreadDeg", config.coneSpreadDeg, "deg");
  pushRow("param", "particleSizePx", config.particleSizePx, "px");
  pushRow("param", "endSizeScale", config.endSizeScale, "x");
  pushRow("param", "gravityYPxPerSec2", config.gravityYPxPerSec2, "px/s2");
  pushRow("param", "windXPxPerSec2", config.windXPxPerSec2, "px/s2");
  pushRow("param", "airDrag", config.airDrag, "1/s");
  pushRow("param", "turbulenceAmp", config.turbulenceAmp, "px/s2");
  pushRow("param", "previewTimeSec", config.previewTimeSec, "s");
  pushRow("param", "seed", config.seed, "int");
  pushRow("metric", "steadyActiveParticles", evaluation.steadyActiveParticles, "particles");
  pushRow("metric", "activeAtPreviewTime", evaluation.activeAtPreviewTime, "particles");
  pushRow("metric", "avgAreaPx", Number(evaluation.avgAreaPx.toFixed(2)), "px2");
  pushRow("metric", "overdrawRatio", Number(evaluation.overdrawRatio.toFixed(4)), "x");
  pushRow(
    "metric",
    "terminalVelocityPxPerSec",
    evaluation.terminalVelocityPxPerSec !== null
      ? Number(evaluation.terminalVelocityPxPerSec.toFixed(2))
      : "",
    "px/s",
  );
  pushRow("metric", "offscreenEscapePct", Number(evaluation.offscreenEscapePct.toFixed(2)), "%");
  pushRow("audit", "verdict", evaluation.verdict, VERDICT_LABELS_JA[evaluation.verdict]);
  for (const ch of evaluation.checks) {
    pushRow("check", ch.metric, Number(ch.value.toFixed(4)), ch.status, ch.message);
  }
  return `\uFEFF${rows.join("\r\n")}\r\n`;
}

export function exportParticleForceMarkdown(
  config: ParticleForceBudgetConfig,
  evaluation: ParticleForceBudgetEvaluation,
): string {
  const safeLabel = sanitizeMarkdownText(config.label || "物理パーティクル演出");
  const lines: string[] = [
    `# 物理パーティクル演出仕様書: ${safeLabel}`,
    "",
    `- **総合判定**: ${evaluation.verdict.toUpperCase()}（${VERDICT_LABELS_JA[evaluation.verdict]}）`,
    `- **放出形状 / 合成方式**: ${EMITTER_SHAPE_LABELS[config.emitterShape]} / ${BLEND_MODE_LABELS[config.blendMode]}`,
    `- **シード / 観測時刻**: ${config.seed} / ${formatNumMd(config.previewTimeSec, 2)} s`,
    `- **定常同時粒子数**: ${formatNumMd(evaluation.steadyActiveParticles, 0)} 粒（観測時刻: ${formatNumMd(evaluation.activeAtPreviewTime, 0)} 粒）`,
    `- **寿命平均粒子面積**: ${formatNumMd(evaluation.avgAreaPx, 2)} px²`,
    `- **1920×1080 塗り重ね倍率**: ${formatNumMd(evaluation.overdrawRatio, 3)}x`,
    `- **終端速度目安**: ${formatNumMd(evaluation.terminalVelocityPxPerSec, 1)} px/s`,
    `- **画面外離脱率**: ${formatNumMd(evaluation.offscreenEscapePct, 2)}%（${evaluation.offscreenCount}/${PARTICLE_SNAPSHOT_COUNT}）`,
    "",
    "## 力場・放出パラメータ",
    "",
    "| 項目 | 値 | 単位 |",
    "| :--- | ---: | :--- |",
    `| 発生レート | ${formatNumMd(config.emitRatePerSec, 0)} | 個/秒 |`,
    `| 粒子寿命 | ${formatNumMd(config.lifetimeSec, 2)} | 秒 |`,
    `| 初速 | ${formatNumMd(config.initialSpeedPxPerSec, 1)} | px/秒 |`,
    `| 放出角スプレッド | ${formatNumMd(config.coneSpreadDeg, 1)} | 度 |`,
    `| 開始粒子サイズ | ${formatNumMd(config.particleSizePx, 1)} | px |`,
    `| 寿命末期スケール | ${formatNumMd(config.endSizeScale, 2)} | 倍 |`,
    `| 重力加速度 Y | ${formatNumMd(config.gravityYPxPerSec2, 1)} | px/秒² |`,
    `| 横風加速度 X | ${formatNumMd(config.windXPxPerSec2, 1)} | px/秒² |`,
    `| 空気抵抗 | ${formatNumMd(config.airDrag, 2)} | 1/秒 |`,
    `| 乱流振幅 | ${formatNumMd(config.turbulenceAmp, 1)} | px/秒² |`,
    "",
    "## 60fps 描画負荷監査",
    "",
    "| 監査項目 | 実測値 | 警告閾値 | 不合格閾値 | 判定 | 所見 |",
    "| :--- | ---: | ---: | ---: | :--- | :--- |",
  ];
  for (const ch of evaluation.checks) {
    lines.push(
      `| ${sanitizeMarkdownText(ch.label)} | ${formatNumMd(ch.value, 2)} | ${formatNumMd(ch.warnThreshold, 1)} | ${formatNumMd(ch.failThreshold, 1)} | ${ch.status} | ${sanitizeMarkdownText(ch.message)} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
