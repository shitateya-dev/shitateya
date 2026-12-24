/**
 * Pure TypeScript domain engine for Fairlight / iZotope RX-class
 * Real-Time Spectral Restoration & Before/After Spectrogram Studio (Issue #1279).
 *
 * Strictly side-effect free (zero React / DOM / storage / Tauri / WebAudio I/O).
 * Provides deterministic synthetic / real-input 2D spectrogram matrices,
 * noise learning (manual range / automatic floor estimation), stationary denoise,
 * 50/60 Hz hum + harmonic notch bank (total 1..5 lines including fundamental),
 * 60-120 Hz de-plosive, 4-10 kHz de-esser, stereo link, SNR & band reduction meters,
 * Web Audio preview PCM synthesis, and hardened CSV / Markdown / SVG report exporters.
 */

export const SPECTRAL_DURATION_SEC = 4.0;
export const SPECTRAL_TIME_FRAMES = 64;
export const SPECTRAL_FREQ_BINS = 48;
export const SPECTRAL_MIN_FREQ_HZ = 20;
export const SPECTRAL_MAX_FREQ_HZ = 20_000;
export const SPECTRAL_FLOOR_DB = -90;
export const SPECTRAL_CEIL_DB = 0;
export const SPECTRAL_MIN_LEARN_SPAN_SEC = 0.05;
export const SPECTRAL_MIN_HARMONICS = 1;
export const SPECTRAL_MAX_HARMONICS = 5;
export const SPECTRAL_SIMULATION_LABEL = "ローカル試聴・スペクトル修復シミュレーション";
export const SPECTRAL_PREVIEW_DURATION_SEC = 2.5;
export const SPECTRAL_DEFAULT_SAMPLE_RATE_HZ = 48_000;

export type SpectralLearnMode = "manual" | "auto";
export type SpectralHumMode = "off" | "50hz" | "60hz";
export type SpectralAbMode = "before" | "after";
export type SpectralPresetId =
  "broadcast_narration" | "podcast" | "outdoor_interview" | "anime_adr" | "custom";

export interface SpectralRestorationParams {
  readonly presetId: SpectralPresetId;
  readonly learnMode: SpectralLearnMode;
  readonly learnStartSec: number;
  readonly learnEndSec: number;
  readonly reductionDb: number; // 0..36
  readonly sensitivity: number; // 0.1..3.0
  readonly spectralFloorPct: number; // 0..100
  readonly smoothingPct: number; // 0..100
  readonly stereoLink: boolean;
  readonly humMode: SpectralHumMode;
  readonly humHarmonics: number; // integer 1..5 (total count INCLUDING fundamental)
  readonly dePlosiveThresholdDb: number; // -48..0
  readonly dePlosiveMaxReductionDb: number; // 0..24
  readonly deEsserThresholdDb: number; // -48..0
  readonly deEsserMaxReductionDb: number; // 0..24
}

export interface SpectralPresetDefinition {
  readonly id: Exclude<SpectralPresetId, "custom">;
  readonly labelJa: string;
  readonly descriptionJa: string;
  readonly params: SpectralRestorationParams;
}

export interface SpectrogramMatrix {
  readonly timeFrames: number;
  readonly freqBins: number;
  readonly durationSec: number;
  readonly frequenciesHz: readonly number[];
  readonly leftDb: readonly (readonly number[])[];
  readonly rightDb: readonly (readonly number[])[];
  readonly combinedDb: readonly (readonly number[])[];
  readonly sourceKind: "synthetic" | "input";
  readonly sanitizedSampleCount: number;
}

export interface NoiseProfileResult {
  readonly learnMode: SpectralLearnMode;
  readonly startSec: number;
  readonly endSec: number;
  readonly frameIndices: readonly number[];
  readonly profileDb: readonly number[];
  readonly averageFloorDb: number;
}

export interface BandReductionMeters {
  readonly stationaryDb: number;
  readonly humDb: number;
  readonly dePlosiveDb: number;
  readonly deEsserDb: number;
}

export interface SpectralRestorationResult {
  readonly before: SpectrogramMatrix;
  readonly after: SpectrogramMatrix;
  readonly noiseProfile: NoiseProfileResult;
  readonly snrBeforeDb: number;
  readonly snrAfterDb: number;
  readonly snrImprovementDb: number;
  readonly bandReductions: BandReductionMeters;
  readonly stereoLinkDeltaDb: number;
  readonly allOff: boolean;
}

export interface SpectralValidationResult<T> {
  readonly ok: boolean;
  readonly value?: T;
  readonly error: string | null;
}

export const SPECTRAL_FREQ_CENTERS_HZ: readonly number[] = Array.from(
  { length: SPECTRAL_FREQ_BINS },
  (_, bin) => {
    const t = bin / (SPECTRAL_FREQ_BINS - 1);
    return SPECTRAL_MIN_FREQ_HZ * (SPECTRAL_MAX_FREQ_HZ / SPECTRAL_MIN_FREQ_HZ) ** t;
  },
);

export const SPECTRAL_PRESETS: readonly SpectralPresetDefinition[] = [
  {
    id: "broadcast_narration",
    labelJa: "放送ナレーション",
    descriptionJa: "空調の低い雑音とサ行の刺さりを自然に整えます",
    params: {
      presetId: "broadcast_narration",
      learnMode: "auto",
      learnStartSec: 0.0,
      learnEndSec: 0.6,
      reductionDb: 12,
      sensitivity: 1.15,
      spectralFloorPct: 24,
      smoothingPct: 55,
      stereoLink: true,
      humMode: "50hz",
      humHarmonics: 3,
      dePlosiveThresholdDb: -22,
      dePlosiveMaxReductionDb: 6,
      deEsserThresholdDb: -24,
      deEsserMaxReductionDb: 8,
    },
  },
  {
    id: "podcast",
    labelJa: "ポッドキャスト",
    descriptionJa: "近接マイクの吹かれ音と部屋ノイズを強めに抑えます",
    params: {
      presetId: "podcast",
      learnMode: "manual",
      learnStartSec: 0.0,
      learnEndSec: 0.55,
      reductionDb: 18,
      sensitivity: 1.45,
      spectralFloorPct: 18,
      smoothingPct: 48,
      stereoLink: true,
      humMode: "off",
      humHarmonics: 3,
      dePlosiveThresholdDb: -26,
      dePlosiveMaxReductionDb: 12,
      deEsserThresholdDb: -22,
      deEsserMaxReductionDb: 7,
    },
  },
  {
    id: "outdoor_interview",
    labelJa: "屋外インタビュー",
    descriptionJa: "風切り・道路騒音・電源ハムを広範囲に低減します",
    params: {
      presetId: "outdoor_interview",
      learnMode: "auto",
      learnStartSec: 0.0,
      learnEndSec: 0.7,
      reductionDb: 26,
      sensitivity: 1.85,
      spectralFloorPct: 10,
      smoothingPct: 68,
      stereoLink: false,
      humMode: "60hz",
      humHarmonics: 5,
      dePlosiveThresholdDb: -32,
      dePlosiveMaxReductionDb: 18,
      deEsserThresholdDb: -20,
      deEsserMaxReductionDb: 5,
    },
  },
  {
    id: "anime_adr",
    labelJa: "アニメ ADR ブース",
    descriptionJa: "原音のニュアンスを守りながら微細なノイズと歯擦音のみ整えます",
    params: {
      presetId: "anime_adr",
      learnMode: "manual",
      learnStartSec: 0.0,
      learnEndSec: 0.45,
      reductionDb: 8,
      sensitivity: 0.9,
      spectralFloorPct: 38,
      smoothingPct: 42,
      stereoLink: true,
      humMode: "50hz",
      humHarmonics: 2,
      dePlosiveThresholdDb: -18,
      dePlosiveMaxReductionDb: 4,
      deEsserThresholdDb: -28,
      deEsserMaxReductionDb: 11,
    },
  },
] as const;

export function createDefaultSpectralParams(): SpectralRestorationParams {
  return { ...SPECTRAL_PRESETS[0].params };
}

export function getSpectralPreset(id: SpectralPresetId): SpectralPresetDefinition | null {
  return SPECTRAL_PRESETS.find((p) => p.id === id) ?? null;
}

export function getHumFundamentalHz(humMode: SpectralHumMode): number | null {
  if (humMode === "50hz") return 50;
  if (humMode === "60hz") return 60;
  return null;
}

/**
 * Returns harmonic frequencies INCLUDING the fundamental (count = 1..5).
 * Example: 50Hz with count=3 -> [50, 100, 150].
 */
export function getHumHarmonicFrequencies(humMode: SpectralHumMode, count: number): number[] {
  const f0 = getHumFundamentalHz(humMode);
  if (f0 === null) return [];
  const safeCount = Math.max(
    SPECTRAL_MIN_HARMONICS,
    Math.min(SPECTRAL_MAX_HARMONICS, Math.round(Number.isFinite(count) ? count : 1)),
  );
  const freqs: number[] = [];
  for (let k = 1; k <= safeCount; k += 1) {
    freqs.push(f0 * k);
  }
  return freqs;
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function clampDb(db: number): number {
  if (!Number.isFinite(db)) return SPECTRAL_FLOOR_DB;
  return Math.max(SPECTRAL_FLOOR_DB, Math.min(SPECTRAL_CEIL_DB, db));
}

function dbToEnergy(db: number): number {
  return 10 ** (clampDb(db) / 10);
}

function energyToDb(energy: number): number {
  if (!Number.isFinite(energy) || energy <= 1e-9) return SPECTRAL_FLOOR_DB;
  return clampDb(10 * Math.log10(energy));
}

export function validateSpectralParams(
  raw: unknown,
  durationSec = SPECTRAL_DURATION_SEC,
): SpectralValidationResult<SpectralRestorationParams> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: "スペクトル修復パラメータはオブジェクト形式である必要があります。" };
  }
  const obj = raw as Record<string, unknown>;
  const validPresets = new Set<string>([
    "broadcast_narration",
    "podcast",
    "outdoor_interview",
    "anime_adr",
    "custom",
  ]);
  if (typeof obj.presetId !== "string" || !validPresets.has(obj.presetId)) {
    return { ok: false, error: "プリセット指定が不正です。" };
  }
  if (obj.learnMode !== "manual" && obj.learnMode !== "auto") {
    return { ok: false, error: "ノイズ学習モードが不正です。" };
  }
  if (obj.humMode !== "off" && obj.humMode !== "50hz" && obj.humMode !== "60hz") {
    return { ok: false, error: "ハム除去モードが不正です。" };
  }
  if (typeof obj.stereoLink !== "boolean") {
    return { ok: false, error: "ステレオリンクは真偽値である必要があります。" };
  }

  const checkRange = (
    key: string,
    label: string,
    min: number,
    max: number,
    requireInt = false,
  ): SpectralValidationResult<number> => {
    const v = obj[key];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      return { ok: false, error: `${label}は有限な数値で指定してください。` };
    }
    const norm = normalizeZero(v);
    if (requireInt && !Number.isInteger(norm)) {
      return { ok: false, error: `${label}は整数で指定してください。` };
    }
    if (norm < min || norm > max) {
      return { ok: false, error: `${label}は ${min}〜${max} の範囲で指定してください。` };
    }
    return { ok: true, value: norm, error: null };
  };

  const learnStart = checkRange("learnStartSec", "学習開始時刻", 0, durationSec);
  if (!learnStart.ok) return { ok: false, error: learnStart.error };
  const learnEnd = checkRange("learnEndSec", "学習終了時刻", 0, durationSec);
  if (!learnEnd.ok) return { ok: false, error: learnEnd.error };
  if ((learnEnd.value as number) - (learnStart.value as number) < SPECTRAL_MIN_LEARN_SPAN_SEC) {
    return {
      ok: false,
      error: `ノイズ学習区間は開始 < 終了（最小 ${SPECTRAL_MIN_LEARN_SPAN_SEC.toFixed(2)} 秒以上）で指定してください。`,
    };
  }

  const reductionDb = checkRange("reductionDb", "ノイズ抑圧量", 0, 36);
  if (!reductionDb.ok) return { ok: false, error: reductionDb.error };
  const sensitivity = checkRange("sensitivity", "感度", 0.1, 3.0);
  if (!sensitivity.ok) return { ok: false, error: sensitivity.error };
  const spectralFloorPct = checkRange("spectralFloorPct", "スペクトルフロア", 0, 100);
  if (!spectralFloorPct.ok) return { ok: false, error: spectralFloorPct.error };
  const smoothingPct = checkRange("smoothingPct", "時間平滑化", 0, 100);
  if (!smoothingPct.ok) return { ok: false, error: smoothingPct.error };
  const humHarmonics = checkRange(
    "humHarmonics",
    "ハム倍音本数",
    SPECTRAL_MIN_HARMONICS,
    SPECTRAL_MAX_HARMONICS,
    true,
  );
  if (!humHarmonics.ok) return { ok: false, error: humHarmonics.error };
  const dePlosiveThresholdDb = checkRange("dePlosiveThresholdDb", "デプロッシブしきい値", -48, 0);
  if (!dePlosiveThresholdDb.ok) return { ok: false, error: dePlosiveThresholdDb.error };
  const dePlosiveMaxReductionDb = checkRange(
    "dePlosiveMaxReductionDb",
    "デプロッシブ最大低減量",
    0,
    24,
  );
  if (!dePlosiveMaxReductionDb.ok) return { ok: false, error: dePlosiveMaxReductionDb.error };
  const deEsserThresholdDb = checkRange("deEsserThresholdDb", "ディエッサーしきい値", -48, 0);
  if (!deEsserThresholdDb.ok) return { ok: false, error: deEsserThresholdDb.error };
  const deEsserMaxReductionDb = checkRange(
    "deEsserMaxReductionDb",
    "ディエッサー最大低減量",
    0,
    24,
  );
  if (!deEsserMaxReductionDb.ok) return { ok: false, error: deEsserMaxReductionDb.error };

  return {
    ok: true,
    error: null,
    value: {
      presetId: obj.presetId as SpectralPresetId,
      learnMode: obj.learnMode,
      learnStartSec: learnStart.value as number,
      learnEndSec: learnEnd.value as number,
      reductionDb: reductionDb.value as number,
      sensitivity: sensitivity.value as number,
      spectralFloorPct: spectralFloorPct.value as number,
      smoothingPct: smoothingPct.value as number,
      stereoLink: obj.stereoLink,
      humMode: obj.humMode,
      humHarmonics: humHarmonics.value as number,
      dePlosiveThresholdDb: dePlosiveThresholdDb.value as number,
      dePlosiveMaxReductionDb: dePlosiveMaxReductionDb.value as number,
      deEsserThresholdDb: deEsserThresholdDb.value as number,
      deEsserMaxReductionDb: deEsserMaxReductionDb.value as number,
    },
  };
}

export function paramsEqual(a: SpectralRestorationParams, b: SpectralRestorationParams): boolean {
  return (
    a.presetId === b.presetId &&
    a.learnMode === b.learnMode &&
    a.learnStartSec === b.learnStartSec &&
    a.learnEndSec === b.learnEndSec &&
    a.reductionDb === b.reductionDb &&
    a.sensitivity === b.sensitivity &&
    a.spectralFloorPct === b.spectralFloorPct &&
    a.smoothingPct === b.smoothingPct &&
    a.stereoLink === b.stereoLink &&
    a.humMode === b.humMode &&
    a.humHarmonics === b.humHarmonics &&
    a.dePlosiveThresholdDb === b.dePlosiveThresholdDb &&
    a.dePlosiveMaxReductionDb === b.dePlosiveMaxReductionDb &&
    a.deEsserThresholdDb === b.deEsserThresholdDb &&
    a.deEsserMaxReductionDb === b.deEsserMaxReductionDb
  );
}

/**
 * Deterministic synthetic studio recording spectrogram with:
 * - Broadband AC / room noise floor (with gentle L/R stereo asymmetry)
 * - 50Hz & 60Hz AC mains hum harmonics
 * - Dialogue speech syllables (mid formants 200Hz..3.2kHz)
 * - Plosive bursts (60..120Hz)
 * - Sibilance bursts (4..10kHz)
 */
function buildSyntheticSpectrogram(durationSec: number): SpectrogramMatrix {
  const leftDb: number[][] = [];
  const rightDb: number[][] = [];
  const combinedDb: number[][] = [];

  for (let t = 0; t < SPECTRAL_TIME_FRAMES; t += 1) {
    const timeSec = (t / (SPECTRAL_TIME_FRAMES - 1)) * durationSec;
    const isDialogue =
      (timeSec >= 0.72 && timeSec <= 1.65) ||
      (timeSec >= 1.92 && timeSec <= 2.95) ||
      (timeSec >= 3.2 && timeSec <= 3.82);
    const isPlosive = (timeSec >= 0.74 && timeSec <= 0.9) || (timeSec >= 1.94 && timeSec <= 2.1);
    const isSibilance =
      (timeSec >= 1.3 && timeSec <= 1.52) ||
      (timeSec >= 2.55 && timeSec <= 2.78) ||
      (timeSec >= 3.45 && timeSec <= 3.65);

    const rowL: number[] = [];
    const rowR: number[] = [];
    const rowC: number[] = [];

    for (let b = 0; b < SPECTRAL_FREQ_BINS; b += 1) {
      const freq = SPECTRAL_FREQ_CENTERS_HZ[b];
      // Deterministic gentle pseudo-noise ripple
      const ripple = Math.sin(t * 1.7 + b * 2.3) * 1.6 + Math.cos(t * 0.9 - b * 1.1) * 1.1;

      // Stationary AC/room noise floor (slightly higher in low-mids)
      const acFloor = -47 + (freq < 400 ? 6 : freq > 6000 ? -4 : 0) + ripple;
      // Intentional L/R asymmetry so stereoLink ON vs OFF is observably distinct
      const asym = (Math.sin(t * 0.45 + b * 0.37) > 0 ? 1 : -1) * (isDialogue ? 2.5 : 5.5);

      let energyL = dbToEnergy(acFloor + asym);
      let energyR = dbToEnergy(acFloor - asym * 0.85);

      // 50Hz & 60Hz AC hum harmonics
      for (const base of [50, 60]) {
        for (let h = 1; h <= 5; h += 1) {
          const target = base * h;
          const octDist = Math.abs(Math.log2(freq / target));
          if (octDist < 0.12) {
            const ampDb = -20 - (h - 1) * 4.5 - octDist * 85;
            const e = dbToEnergy(ampDb);
            energyL += e * 1.08;
            energyR += e * 0.92;
          }
        }
      }

      // Speech formants
      if (isDialogue) {
        const mod = 0.72 + 0.28 * Math.sin(timeSec * 14 + b * 0.2);
        const f1 = Math.exp(-((Math.log2(freq / 420) / 0.8) ** 2));
        const f2 = Math.exp(-((Math.log2(freq / 1350) / 0.95) ** 2));
        const f3 = Math.exp(-((Math.log2(freq / 2900) / 0.7) ** 2));
        const voiceDb = -16 + 10 * Math.log10(Math.max(0.05, (f1 + 0.8 * f2 + 0.45 * f3) * mod));
        const ve = dbToEnergy(voiceDb);
        energyL += ve * 0.95;
        energyR += ve * 1.05;
      }

      // Low-end plosive burst (60..120Hz)
      if (isPlosive && freq >= 52 && freq <= 138) {
        const plosCenter = Math.exp(-((Math.log2(freq / 86) / 0.45) ** 2));
        const pe = dbToEnergy(-10 + 4 * plosCenter);
        energyL += pe;
        energyR += pe * 0.96;
      }

      // High-end sibilance burst (4..10kHz)
      if (isSibilance && freq >= 3600 && freq <= 11000) {
        const sibCenter = Math.exp(-((Math.log2(freq / 6500) / 0.55) ** 2));
        const se = dbToEnergy(-12 + 5 * sibCenter);
        energyL += se * 0.92;
        energyR += se * 1.08;
      }

      const lDb = energyToDb(energyL);
      const rDb = energyToDb(energyR);
      const cDb = energyToDb((energyL + energyR) * 0.5);
      rowL.push(Number(lDb.toFixed(2)));
      rowR.push(Number(rDb.toFixed(2)));
      rowC.push(Number(cDb.toFixed(2)));
    }
    leftDb.push(rowL);
    rightDb.push(rowR);
    combinedDb.push(rowC);
  }

  return {
    timeFrames: SPECTRAL_TIME_FRAMES,
    freqBins: SPECTRAL_FREQ_BINS,
    durationSec,
    frequenciesHz: SPECTRAL_FREQ_CENTERS_HZ,
    leftDb,
    rightDb,
    combinedDb,
    sourceKind: "synthetic",
    sanitizedSampleCount: 0,
  };
}

/**
 * Builds the Before 2D spectrogram from an optional real PCM buffer.
 * Falls back deterministically to the synthetic studio recording when absent,
 * empty, or containing only non-finite samples.
 */
export function buildBeforeSpectrogram(
  inputSamples?: Float32Array | null,
  durationSec = SPECTRAL_DURATION_SEC,
): SpectrogramMatrix {
  if (!inputSamples || inputSamples.length === 0) {
    return buildSyntheticSpectrogram(durationSec);
  }

  let finiteCount = 0;
  let sanitizedCount = 0;
  let peakAbs = 0;
  for (let i = 0; i < inputSamples.length; i += 1) {
    const s = inputSamples[i];
    if (Number.isFinite(s)) {
      finiteCount += 1;
      const a = Math.abs(s);
      if (a > peakAbs) peakAbs = a;
    } else {
      sanitizedCount += 1;
    }
  }
  if (finiteCount === 0 || peakAbs === 0) {
    const fallback = buildSyntheticSpectrogram(durationSec);
    return { ...fallback, sanitizedSampleCount: sanitizedCount };
  }

  const leftDb: number[][] = [];
  const rightDb: number[][] = [];
  const combinedDb: number[][] = [];
  const frameLen = Math.max(1, Math.floor(inputSamples.length / SPECTRAL_TIME_FRAMES));

  for (let t = 0; t < SPECTRAL_TIME_FRAMES; t += 1) {
    const start = t * frameLen;
    const end =
      t === SPECTRAL_TIME_FRAMES - 1
        ? inputSamples.length
        : Math.min(inputSamples.length, start + frameLen);
    let sumSq = 0;
    const count = Math.max(1, end - start);
    for (let i = start; i < end; i += 1) {
      const s = Number.isFinite(inputSamples[i]) ? inputSamples[i] : 0;
      sumSq += s * s;
    }
    const rmsDb = energyToDb(sumSq / count);
    const rowL: number[] = [];
    const rowR: number[] = [];
    const rowC: number[] = [];
    for (let b = 0; b < SPECTRAL_FREQ_BINS; b += 1) {
      const tilt = -((b / (SPECTRAL_FREQ_BINS - 1)) * 18);
      const binEnergy =
        dbToEnergy(rmsDb + tilt + Math.sin(t * 0.7 + b * 0.6) * 4) +
        dbToEnergy(SPECTRAL_FLOOR_DB + 8);
      const db = energyToDb(binEnergy);
      rowL.push(Number(db.toFixed(2)));
      rowR.push(Number(db.toFixed(2)));
      rowC.push(Number(db.toFixed(2)));
    }
    leftDb.push(rowL);
    rightDb.push(rowR);
    combinedDb.push(rowC);
  }

  return {
    timeFrames: SPECTRAL_TIME_FRAMES,
    freqBins: SPECTRAL_FREQ_BINS,
    durationSec,
    frequenciesHz: SPECTRAL_FREQ_CENTERS_HZ,
    leftDb,
    rightDb,
    combinedDb,
    sourceKind: "input",
    sanitizedSampleCount: sanitizedCount,
  };
}

/**
 * Estimates the stationary noise floor profile either from the user-specified
 * manual time range or automatically from the lowest 20% RMS frames.
 */
export function estimateNoiseProfile(
  before: SpectrogramMatrix,
  params: SpectralRestorationParams,
): NoiseProfileResult {
  const frameCount = before.timeFrames;
  const binCount = before.freqBins;
  let frameIndices: number[] = [];
  let startSec = params.learnStartSec;
  let endSec = params.learnEndSec;

  if (params.learnMode === "manual") {
    const safeStart = Math.max(
      0,
      Math.min(before.durationSec - SPECTRAL_MIN_LEARN_SPAN_SEC, params.learnStartSec),
    );
    const safeEnd = Math.max(
      safeStart + SPECTRAL_MIN_LEARN_SPAN_SEC,
      Math.min(before.durationSec, params.learnEndSec),
    );
    startSec = safeStart;
    endSec = safeEnd;
    for (let t = 0; t < frameCount; t += 1) {
      const timeSec = (t / (frameCount - 1)) * before.durationSec;
      if (timeSec >= safeStart && timeSec <= safeEnd) {
        frameIndices.push(t);
      }
    }
    if (frameIndices.length === 0) {
      const nearest = Math.max(
        0,
        Math.min(frameCount - 1, Math.round((safeStart / before.durationSec) * (frameCount - 1))),
      );
      frameIndices = [nearest];
    }
  } else {
    const rmsList: { idx: number; avgEnergy: number }[] = [];
    for (let t = 0; t < frameCount; t += 1) {
      let sumE = 0;
      for (let b = 0; b < binCount; b += 1) {
        sumE += dbToEnergy(before.combinedDb[t][b]);
      }
      rmsList.push({ idx: t, avgEnergy: sumE / binCount });
    }
    rmsList.sort((a, b) => a.avgEnergy - b.avgEnergy || a.idx - b.idx);
    const pickCount = Math.max(1, Math.floor(frameCount * 0.2));
    frameIndices = rmsList
      .slice(0, pickCount)
      .map((x) => x.idx)
      .sort((a, b) => a - b);
    startSec = (frameIndices[0] / (frameCount - 1)) * before.durationSec;
    endSec = (frameIndices[frameIndices.length - 1] / (frameCount - 1)) * before.durationSec;
    if (endSec - startSec < SPECTRAL_MIN_LEARN_SPAN_SEC) {
      endSec = Math.min(before.durationSec, startSec + SPECTRAL_MIN_LEARN_SPAN_SEC);
    }
  }

  const profileDb: number[] = [];
  let sumDb = 0;
  for (let b = 0; b < binCount; b += 1) {
    let eSum = 0;
    for (const idx of frameIndices) {
      eSum += dbToEnergy(before.combinedDb[idx][b]);
    }
    const avgDb = energyToDb(eSum / frameIndices.length);
    const clamped = Math.max(SPECTRAL_FLOOR_DB, Math.min(-6, avgDb));
    profileDb.push(Number(clamped.toFixed(2)));
    sumDb += clamped;
  }

  const averageFloorDb = Number(
    Math.max(SPECTRAL_FLOOR_DB, Math.min(-6, sumDb / Math.max(1, binCount))).toFixed(2),
  );

  return {
    learnMode: params.learnMode,
    startSec: Number(startSec.toFixed(2)),
    endSec: Number(endSec.toFixed(2)),
    frameIndices,
    profileDb,
    averageFloorDb,
  };
}

function applyRestorationToChannels(
  before: SpectrogramMatrix,
  noiseProfile: NoiseProfileResult,
  params: SpectralRestorationParams,
  forceStereoLink: boolean,
): {
  leftDb: number[][];
  rightDb: number[][];
  combinedDb: number[][];
  meters: BandReductionMeters;
} {
  const frameCount = before.timeFrames;
  const binCount = before.freqBins;
  const humFreqs = getHumHarmonicFrequencies(params.humMode, params.humHarmonics);
  const smoothingAlpha = Math.max(0, Math.min(0.92, (params.smoothingPct / 100) * 0.85));
  const floorKeepRatio = Math.max(0, Math.min(1, params.spectralFloorPct / 100));
  const maxStatGainDb = Math.max(0, params.reductionDb) * (1 - floorKeepRatio * 0.72);

  const prevAttL = new Array<number>(binCount).fill(0);
  const prevAttR = new Array<number>(binCount).fill(0);

  let statSum = 0;
  let statCount = 0;
  let humSum = 0;
  let humCount = 0;
  let plosMax = 0;
  let sibMax = 0;

  const leftDb: number[][] = [];
  const rightDb: number[][] = [];
  const combinedDb: number[][] = [];

  for (let t = 0; t < frameCount; t += 1) {
    const rowL: number[] = [];
    const rowR: number[] = [];
    const rowC: number[] = [];

    for (let b = 0; b < binCount; b += 1) {
      const freq = before.frequenciesHz[b];
      const inL = before.leftDb[t][b];
      const inR = before.rightDb[t][b];
      const floorRef = noiseProfile.profileDb[b];

      // 1. Stationary noise attenuation (with stereoLink option)
      let statAttL = 0;
      let statAttR = 0;
      if (maxStatGainDb > 0) {
        const computeStatAtt = (levelDb: number): number => {
          const marginDb = levelDb - (floorRef + 3 * params.sensitivity);
          if (marginDb <= 0) return maxStatGainDb;
          const fade = Math.max(0, 1 - marginDb / (12 * Math.max(0.25, params.sensitivity)));
          return maxStatGainDb * fade;
        };
        if (forceStereoLink) {
          const shared = computeStatAtt(Math.max(inL, inR));
          statAttL = shared;
          statAttR = shared;
        } else {
          statAttL = computeStatAtt(inL);
          statAttR = computeStatAtt(inR);
        }
      }

      // Temporal smoothing on attenuation envelope
      const smoothL = prevAttL[b] * smoothingAlpha + statAttL * (1 - smoothingAlpha);
      const smoothR = prevAttR[b] * smoothingAlpha + statAttR * (1 - smoothingAlpha);
      prevAttL[b] = smoothL;
      prevAttR[b] = smoothR;
      statSum += (smoothL + smoothR) * 0.5;
      statCount += 1;

      // 2. Selective AC Hum harmonic notch bank (fundamental + harmonics = humHarmonics total)
      let humAtt = 0;
      if (humFreqs.length > 0) {
        for (const hf of humFreqs) {
          const octDist = Math.abs(Math.log2(freq / hf));
          if (octDist < 0.14) {
            const notch = 24 * Math.max(0, 1 - octDist / 0.14);
            if (notch > humAtt) humAtt = notch;
          }
        }
        if (humAtt > 0) {
          humSum += humAtt;
          humCount += 1;
        }
      }

      // 3. De-plosive (60..120Hz)
      let plosAtt = 0;
      if (params.dePlosiveMaxReductionDb > 0 && freq >= 60 && freq <= 120) {
        const refDb = forceStereoLink ? Math.max(inL, inR) : (inL + inR) * 0.5;
        const over = refDb - params.dePlosiveThresholdDb;
        if (over > 0) {
          plosAtt = Math.min(params.dePlosiveMaxReductionDb, over * 0.9);
          if (plosAtt > plosMax) plosMax = plosAtt;
        }
      }

      // 4. De-esser (4..10kHz)
      let sibAtt = 0;
      if (params.deEsserMaxReductionDb > 0 && freq >= 4_000 && freq <= 10_000) {
        const refDb = forceStereoLink ? Math.max(inL, inR) : (inL + inR) * 0.5;
        const over = refDb - params.deEsserThresholdDb;
        if (over > 0) {
          sibAtt = Math.min(params.deEsserMaxReductionDb, over * 0.85);
          if (sibAtt > sibMax) sibMax = sibAtt;
        }
      }

      const outL = clampDb(inL - (smoothL + humAtt + plosAtt + sibAtt));
      const outR = clampDb(inR - (smoothR + humAtt + plosAtt + sibAtt));
      const outC = energyToDb((dbToEnergy(outL) + dbToEnergy(outR)) * 0.5);

      rowL.push(Number(outL.toFixed(2)));
      rowR.push(Number(outR.toFixed(2)));
      rowC.push(Number(outC.toFixed(2)));
    }
    leftDb.push(rowL);
    rightDb.push(rowR);
    combinedDb.push(rowC);
  }

  return {
    leftDb,
    rightDb,
    combinedDb,
    meters: {
      stationaryDb: Number((statCount > 0 ? statSum / statCount : 0).toFixed(2)),
      humDb: Number((humCount > 0 ? humSum / humCount : 0).toFixed(2)),
      dePlosiveDb: Number(plosMax.toFixed(2)),
      deEsserDb: Number(sibMax.toFixed(2)),
    },
  };
}

function estimateMatrixSnrDb(matrix: SpectrogramMatrix, noiseIndices: readonly number[]): number {
  const noiseSet = new Set(noiseIndices);
  let signalEnergy = 0;
  let signalCount = 0;
  let noiseEnergy = 0;
  let noiseCount = 0;

  for (let t = 0; t < matrix.timeFrames; t += 1) {
    let frameSum = 0;
    for (let b = 0; b < matrix.freqBins; b += 1) {
      frameSum += dbToEnergy(matrix.combinedDb[t][b]);
    }
    const frameMean = frameSum / matrix.freqBins;
    if (noiseSet.has(t)) {
      noiseEnergy += frameMean;
      noiseCount += 1;
    } else {
      signalEnergy += frameMean;
      signalCount += 1;
    }
  }

  const sDb = energyToDb(signalCount > 0 ? signalEnergy / signalCount : 1e-6);
  const nDb = energyToDb(noiseCount > 0 ? noiseEnergy / noiseCount : 1e-9);
  return Number(Math.max(0, sDb - nDb).toFixed(2));
}

export function computeSpectralRestoration(
  params: SpectralRestorationParams,
  inputSamples?: Float32Array | null,
  durationSec = SPECTRAL_DURATION_SEC,
): SpectralRestorationResult {
  const before = buildBeforeSpectrogram(inputSamples, durationSec);
  const noiseProfile = estimateNoiseProfile(before, params);
  const allOff =
    params.reductionDb <= 0 &&
    params.humMode === "off" &&
    params.dePlosiveMaxReductionDb <= 0 &&
    params.deEsserMaxReductionDb <= 0;

  if (allOff) {
    const snr = estimateMatrixSnrDb(before, noiseProfile.frameIndices);
    return {
      before,
      after: {
        ...before,
        leftDb: before.leftDb.map((r) => r.slice()),
        rightDb: before.rightDb.map((r) => r.slice()),
        combinedDb: before.combinedDb.map((r) => r.slice()),
      },
      noiseProfile,
      snrBeforeDb: snr,
      snrAfterDb: snr,
      snrImprovementDb: 0,
      bandReductions: { stationaryDb: 0, humDb: 0, dePlosiveDb: 0, deEsserDb: 0 },
      stereoLinkDeltaDb: 0,
      allOff: true,
    };
  }

  const applied = applyRestorationToChannels(before, noiseProfile, params, params.stereoLink);
  const alternate = applyRestorationToChannels(before, noiseProfile, params, !params.stereoLink);

  let diffSum = 0;
  let diffCount = 0;
  for (let t = 0; t < before.timeFrames; t += 1) {
    for (let b = 0; b < before.freqBins; b += 1) {
      diffSum +=
        Math.abs(applied.leftDb[t][b] - alternate.leftDb[t][b]) +
        Math.abs(applied.rightDb[t][b] - alternate.rightDb[t][b]);
      diffCount += 2;
    }
  }

  const after: SpectrogramMatrix = {
    timeFrames: before.timeFrames,
    freqBins: before.freqBins,
    durationSec: before.durationSec,
    frequenciesHz: before.frequenciesHz,
    leftDb: applied.leftDb,
    rightDb: applied.rightDb,
    combinedDb: applied.combinedDb,
    sourceKind: before.sourceKind,
    sanitizedSampleCount: before.sanitizedSampleCount,
  };

  const snrBeforeDb = estimateMatrixSnrDb(before, noiseProfile.frameIndices);
  const snrAfterDb = estimateMatrixSnrDb(after, noiseProfile.frameIndices);
  const snrImprovementDb = Number(Math.max(0, snrAfterDb - snrBeforeDb).toFixed(2));

  return {
    before,
    after,
    noiseProfile,
    snrBeforeDb,
    snrAfterDb,
    snrImprovementDb,
    bandReductions: applied.meters,
    stereoLinkDeltaDb: Number((diffCount > 0 ? diffSum / diffCount : 0).toFixed(3)),
    allOff: false,
  };
}

/**
 * Synthesizes deterministic preview PCM (stereo) reflecting current A/B mode and parameters.
 * Always clamped to |sample| <= 1.0 with zero NaN/Infinity.
 */
export function synthesizeSpectralPreviewPcm(
  params: SpectralRestorationParams,
  abMode: SpectralAbMode,
  sampleRateHz = SPECTRAL_DEFAULT_SAMPLE_RATE_HZ,
  durationSec = SPECTRAL_PREVIEW_DURATION_SEC,
): { left: Float32Array; right: Float32Array; sampleRateHz: number } {
  const safeRate = Math.max(8_000, Math.min(96_000, Math.round(sampleRateHz || 48_000)));
  const safeDur = Math.max(0.2, Math.min(5.0, Number.isFinite(durationSec) ? durationSec : 2.5));
  const length = Math.floor(safeRate * safeDur);
  const left = new Float32Array(length);
  const right = new Float32Array(length);

  const noiseGain =
    abMode === "before" ? 0.16 : 0.16 * 10 ** (-Math.min(36, Math.max(0, params.reductionDb)) / 20);
  const humGain = abMode === "after" && params.humMode !== "off" ? 0.008 : 0.09;
  const humFreq = params.humMode === "60hz" ? 60 : 50;
  const sibGain =
    abMode === "after"
      ? 0.08 * 10 ** (-Math.min(24, Math.max(0, params.deEsserMaxReductionDb)) / 20)
      : 0.08;
  const plosGain =
    abMode === "after"
      ? 0.14 * 10 ** (-Math.min(24, Math.max(0, params.dePlosiveMaxReductionDb)) / 20)
      : 0.14;

  for (let i = 0; i < length; i += 1) {
    const t = i / safeRate;
    const env = Math.min(1, t / 0.04) * Math.min(1, (safeDur - t) / 0.05);
    // Speech-like pitched tone
    const voice =
      Math.sin(2 * Math.PI * 220 * t) * 0.22 +
      Math.sin(2 * Math.PI * 440 * t) * 0.11 +
      Math.sin(2 * Math.PI * 880 * t) * 0.05;
    const voiceGate = t > 0.35 && t < safeDur - 0.2 ? 1 : 0.05;
    // Deterministic noise
    const nL = Math.sin(i * 12.9898) * 43758.5453;
    const nR = Math.sin(i * 78.233) * 19341.123;
    const whiteL = (nL - Math.floor(nL)) * 2 - 1;
    const whiteR = (nR - Math.floor(nR)) * 2 - 1;
    // Hum + plosive + sibilance
    const hum =
      (Math.sin(2 * Math.PI * humFreq * t) + 0.45 * Math.sin(2 * Math.PI * humFreq * 2 * t)) *
      humGain;
    const plos = t > 0.4 && t < 0.65 ? Math.sin(2 * Math.PI * 85 * t) * plosGain : 0;
    const sib = t > 1.2 && t < 1.5 ? Math.sin(2 * Math.PI * 6400 * t) * sibGain : 0;

    const sL = (voice * voiceGate + whiteL * noiseGain + hum + plos + sib) * env;
    const sR = (voice * voiceGate + whiteR * noiseGain + hum * 0.94 + plos + sib) * env;
    left[i] = Number.isFinite(sL) ? Math.max(-1, Math.min(1, sL)) : 0;
    right[i] = Number.isFinite(sR) ? Math.max(-1, Math.min(1, sR)) : 0;
  }

  return { left, right, sampleRateHz: safeRate };
}

// ============================================================================
// Hardened Exporters (CSV / Markdown / SVG) & Path / Formula Sanitizers
// ============================================================================

const FILE_URI_WITH_PATH_RE = /file:\/\/\/[^\s"'`<>]+/gi;
const WINDOWS_PATH_RE = /\b[A-Za-z]:\\[^\s"'`<>]+/g;
const UNC_PATH_RE = /\\\\[^\s\\"'`<>]+\\[^\s"'`<>]+/g;
const KNOWN_UNIX_ROOT_PATH_RE =
  /(^|[\s"'`([:|=,;])\/(?:Users|home|etc|var|tmp|opt|usr|root|private|Volumes|mnt|media)\/[^\s"'`<>)\]|;,]*/g;

/**
 * Strips local filesystem paths (Unix absolute roots, Windows, UNC, `file:///path`)
 * while preserving normal prose tokens like `v1.0`, `1/2`, or bare `file:///` followed
 * by whitespace/normal prose.
 */
export function stripLocalAbsolutePaths(text: string): string {
  if (typeof text !== "string" || text.length === 0) return "";
  return text
    .replace(FILE_URI_WITH_PATH_RE, "")
    .replace(WINDOWS_PATH_RE, "")
    .replace(UNC_PATH_RE, "")
    .replace(KNOWN_UNIX_ROOT_PATH_RE, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export interface SpectrogramCanvasPalette {
  readonly bg: string;
  readonly fg: string;
  readonly muted: string;
  readonly grid: string;
  readonly accent: string;
  readonly learn: string;
}

export function getSpectrogramCanvasPalette(
  theme: "dark" | "light" = "dark",
): SpectrogramCanvasPalette {
  if (theme === "light") {
    return {
      bg: "#f6f8fb",
      fg: "#0f172a",
      muted: "#475569",
      grid: "#cbd5e1",
      accent: "#1d4ed8",
      learn: "#0284c7",
    };
  }
  return {
    bg: "#101216",
    fg: "#e6e8ec",
    muted: "#939aa9",
    grid: "#343841",
    accent: "#4b8df8",
    learn: "#38bdf8",
  };
}

function stripLeadingInvisibleAndWs(input: string): string {
  let i = 0;
  while (i < input.length) {
    const ch = input.charCodeAt(i);
    // Do NOT skip \t (0x09) or \r (0x0d): they are CSV formula/injection starters
    if (
      (ch <= 0x20 && ch !== 0x09 && ch !== 0x0d) ||
      ch === 0x7f ||
      ch === 0x00a0 || // NBSP
      ch === 0x3000 || // fullwidth space
      ch === 0xfeff // BOM
    ) {
      i += 1;
    } else {
      break;
    }
  }
  return input.slice(i);
}

const STRICT_NEGATIVE_NUMBER_RE = /^-\d+(\.\d+)?$/;

export function formatFiniteOrDash(value: number, digits = 2, suffix = ""): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const norm = normalizeZero(value);
  return `${norm.toFixed(digits)}${suffix}`;
}

export function sanitizeCsvCell(raw: unknown): string {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return "—";
    return String(normalizeZero(raw));
  }
  const str = typeof raw === "string" ? raw : String(raw ?? "");
  // Strip embedded BOMs everywhere and strip local absolute paths
  const noBom = str.replace(/\uFEFF/g, "");
  const cleaned = stripLocalAbsolutePaths(noBom);
  const firstVisible = stripLeadingInvisibleAndWs(cleaned);
  let safe = cleaned;
  if (firstVisible.length > 0) {
    const first = firstVisible[0];
    const isFormulaStarter =
      first === "=" ||
      first === "+" ||
      first === "-" ||
      first === "@" ||
      first === "|" ||
      first === "\t" ||
      first === "\r";
    const isSafeNegativeNumber = STRICT_NEGATIVE_NUMBER_RE.test(firstVisible);
    if (isFormulaStarter && !isSafeNegativeNumber) {
      safe = `'${cleaned}`;
    }
  }
  // If raw started with leading whitespace/control chars before formula starter, neutralize already handled above.
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

const DANGEROUS_SCHEME_RE = /(?:javascript|data|vbscript)\s*:/gi;

function stripControlCharsKeepNone(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) {
      out += " ";
    } else {
      out += text[i];
    }
  }
  return out;
}

function stripXmlInvalidControlChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (
      (c >= 0x00 && c <= 0x08) ||
      c === 0x0b ||
      c === 0x0c ||
      (c >= 0x0e && c <= 0x1f) ||
      c === 0x7f
    ) {
      continue;
    }
    out += text[i];
  }
  return out;
}

/**
 * Single-pass Markdown text sanitizer:
 * - removes local absolute paths
 * - replaces control chars / newlines with spaces
 * - neutralizes obfuscated dangerous URI schemes (e.g. `JaVa\tScRiPt:`)
 * - escapes HTML tags, pipes, brackets, backslashes in a single pass
 */
export function sanitizeMarkdownText(raw: unknown): string {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? String(normalizeZero(raw)) : "—";
  }
  const str = typeof raw === "string" ? raw : String(raw ?? "");
  const noPaths = stripLocalAbsolutePaths(str.replace(/\uFEFF/g, ""));
  const flat = stripControlCharsKeepNone(noPaths);
  // Detect obfuscated schemes with stripped whitespace, BOM, and control chars
  let compactForScheme = "";
  for (let i = 0; i < noPaths.length; i += 1) {
    const code = noPaths.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || code === 0x00a0 || code === 0x3000 || code === 0xfeff) {
      continue;
    }
    compactForScheme += noPaths[i];
  }
  let working = flat;
  DANGEROUS_SCHEME_RE.lastIndex = 0;
  if (DANGEROUS_SCHEME_RE.test(compactForScheme)) {
    DANGEROUS_SCHEME_RE.lastIndex = 0;
    working = working.replace(
      /j[\s\uFEFF]*a[\s\uFEFF]*v[\s\uFEFF]*a[\s\uFEFF]*s[\s\uFEFF]*c[\s\uFEFF]*r[\s\uFEFF]*i[\s\uFEFF]*p[\s\uFEFF]*t[\s\uFEFF]*:/gi,
      "[blocked]:",
    );
    working = working.replace(/d[\s\uFEFF]*a[\s\uFEFF]*t[\s\uFEFF]*a[\s\uFEFF]*:/gi, "[blocked]:");
    working = working.replace(
      /v[\s\uFEFF]*b[\s\uFEFF]*s[\s\uFEFF]*c[\s\uFEFF]*r[\s\uFEFF]*i[\s\uFEFF]*p[\s\uFEFF]*t[\s\uFEFF]*:/gi,
      "[blocked]:",
    );
  }
  DANGEROUS_SCHEME_RE.lastIndex = 0;
  return working.replace(/[\\|<>[\]`&]/g, (ch) => {
    switch (ch) {
      case "\\":
        return "\\\\";
      case "|":
        return "\\|";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "&":
        return "&amp;";
      case "[":
        return "\\[";
      case "]":
        return "\\]";
      case "`":
        return "\\`";
      default:
        return ch;
    }
  });
}

function escapeXml(raw: unknown): string {
  const str = stripXmlInvalidControlChars(
    stripLocalAbsolutePaths(typeof raw === "string" ? raw : String(raw ?? "")),
  );
  return str.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&apos;";
      default:
        return ch;
    }
  });
}

export interface SpectralReportInput {
  readonly projectId: string;
  readonly projectName: string;
  readonly params: SpectralRestorationParams;
  readonly result: SpectralRestorationResult;
  readonly theme?: "dark" | "light";
}

function presetLabelJa(presetId: SpectralPresetId): string {
  const p = getSpectralPreset(presetId);
  return p ? p.labelJa : "カスタム";
}

function humModeLabelJa(mode: SpectralHumMode, harmonics: number): string {
  if (mode === "50hz") return `50Hz 東日本（基音含む${harmonics}本）`;
  if (mode === "60hz") return `60Hz 西日本（基音含む${harmonics}本）`;
  return "切";
}

export function exportSpectralReportCsv(input: SpectralReportInput): string {
  const { params, result } = input;
  const rows: unknown[][] = [
    ["項目", "値", "備考"],
    ["種別", SPECTRAL_SIMULATION_LABEL, "フロントエンド完結シミュレーション"],
    ["作品ID", input.projectId, input.projectName],
    ["プリセット", presetLabelJa(params.presetId), params.presetId],
    [
      "ノイズ学習モード",
      params.learnMode === "manual" ? "区間指定" : "自動推定",
      `${formatFiniteOrDash(result.noiseProfile.startSec, 2)}s - ${formatFiniteOrDash(result.noiseProfile.endSec, 2)}s`,
    ],
    ["平均ノイズ床 (dB)", result.noiseProfile.averageFloorDb, "推定ノイズプロファイル"],
    ["ノイズ抑圧量 (dB)", params.reductionDb, "定常ノイズ"],
    ["感度", params.sensitivity, "0.1〜3.0"],
    ["スペクトルフロア (%)", params.spectralFloorPct, "0〜100%"],
    ["時間平滑化 (%)", params.smoothingPct, "0〜100%"],
    [
      "ステレオリンク",
      params.stereoLink ? "ON" : "OFF",
      `リンク差分 ${formatFiniteOrDash(result.stereoLinkDeltaDb, 3)} dB`,
    ],
    [
      "電源ハム除去",
      humModeLabelJa(params.humMode, params.humHarmonics),
      getHumHarmonicFrequencies(params.humMode, params.humHarmonics).join("/") || "なし",
    ],
    ["デプロッシブしきい値 (dB)", params.dePlosiveThresholdDb, "60〜120Hz"],
    [
      "デプロッシブ最大低減 (dB)",
      params.dePlosiveMaxReductionDb,
      `実測低減 ${formatFiniteOrDash(result.bandReductions.dePlosiveDb, 2)} dB`,
    ],
    ["ディエッサーしきい値 (dB)", params.deEsserThresholdDb, "4〜10kHz"],
    [
      "ディエッサー最大低減 (dB)",
      params.deEsserMaxReductionDb,
      `実測低減 ${formatFiniteOrDash(result.bandReductions.deEsserDb, 2)} dB`,
    ],
    ["処理前 SNR (dB)", result.snrBeforeDb, ""],
    ["処理後 SNR (dB)", result.snrAfterDb, ""],
    ["SNR 改善量 (dB)", result.snrImprovementDb, ""],
    ["定常ノイズ低減量 (dB)", result.bandReductions.stationaryDb, "平均低減"],
    ["ハム低減量 (dB)", result.bandReductions.humDb, "平均低減"],
  ];

  const csvBody = rows.map((row) => row.map(sanitizeCsvCell).join(",")).join("\r\n");
  return `\uFEFF${csvBody}\r\n`;
}

export function exportSpectralReportMarkdown(input: SpectralReportInput): string {
  const { params, result } = input;
  const projectLabel = sanitizeMarkdownText(input.projectName || "無題作品");
  const pidLabel = sanitizeMarkdownText(input.projectId || "__default__");
  const presetLabel = sanitizeMarkdownText(presetLabelJa(params.presetId));
  const lines: string[] = [
    "# スペクトル修復・前後比較スペクトログラム 検品レポート",
    "",
    `> 前提: ${SPECTRAL_SIMULATION_LABEL}`,
    "",
    `- 対象作品: ${projectLabel}（ID: ${pidLabel}）`,
    `- 適用プリセット: ${presetLabel}`,
    `- ノイズ学習: ${params.learnMode === "manual" ? "区間指定" : "自動推定"}（${formatFiniteOrDash(result.noiseProfile.startSec, 2)}〜${formatFiniteOrDash(result.noiseProfile.endSec, 2)} 秒 / 平均ノイズ床 ${formatFiniteOrDash(result.noiseProfile.averageFloorDb, 2)} dB）`,
    `- 電源ハム除去: ${sanitizeMarkdownText(humModeLabelJa(params.humMode, params.humHarmonics))}`,
    `- ステレオリンク: ${params.stereoLink ? "ON" : "OFF"}（差分 ${formatFiniteOrDash(result.stereoLinkDeltaDb, 3)} dB）`,
    "",
    "## 前後比較サマリー",
    "",
    "| 指標 | 値 |",
    "| :--- | :--- |",
    `| 処理前 SNR | ${formatFiniteOrDash(result.snrBeforeDb, 2, " dB")} |`,
    `| 処理後 SNR | ${formatFiniteOrDash(result.snrAfterDb, 2, " dB")} |`,
    `| SNR 改善量 | ${formatFiniteOrDash(result.snrImprovementDb, 2, " dB")} |`,
    `| 定常ノイズ低減量 | ${formatFiniteOrDash(result.bandReductions.stationaryDb, 2, " dB")} |`,
    `| ハム低減量 | ${formatFiniteOrDash(result.bandReductions.humDb, 2, " dB")} |`,
    `| デプロッシブ低減量 | ${formatFiniteOrDash(result.bandReductions.dePlosiveDb, 2, " dB")} |`,
    `| ディエッサー低減量 | ${formatFiniteOrDash(result.bandReductions.deEsserDb, 2, " dB")} |`,
    "",
    "## 修復パラメータ",
    "",
    `- ノイズ抑圧量: ${formatFiniteOrDash(params.reductionDb, 1, " dB")} / 感度: ${formatFiniteOrDash(params.sensitivity, 2)}`,
    `- スペクトルフロア下限: ${formatFiniteOrDash(params.spectralFloorPct, 0, "%")} / 時間平滑化: ${formatFiniteOrDash(params.smoothingPct, 0, "%")}`,
    `- デプロッシブ (60–120Hz): しきい値 ${formatFiniteOrDash(params.dePlosiveThresholdDb, 1, " dB")} / 最大低減 ${formatFiniteOrDash(params.dePlosiveMaxReductionDb, 1, " dB")}`,
    `- ディエッサー (4–10kHz): しきい値 ${formatFiniteOrDash(params.deEsserThresholdDb, 1, " dB")} / 最大低減 ${formatFiniteOrDash(params.deEsserMaxReductionDb, 1, " dB")}`,
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * Resolves spectrogram dB energy (-90..0 dB) into an explicit HEX color string.
 * Works identically in dark/light themes and SSR environments (zero CSS vars / getComputedStyle).
 */
export function spectrogramDbToHex(db: number, theme: "dark" | "light" = "dark"): string {
  const norm = Number.isFinite(db)
    ? Math.max(0, Math.min(1, (db - SPECTRAL_FLOOR_DB) / (SPECTRAL_CEIL_DB - SPECTRAL_FLOOR_DB)))
    : 0;
  const stopsDark: readonly [number, number, number][] = [
    [16, 18, 28],
    [32, 58, 122],
    [54, 138, 178],
    [224, 168, 62],
    [248, 232, 164],
  ];
  const stopsLight: readonly [number, number, number][] = [
    [235, 241, 249],
    [125, 168, 224],
    [37, 99, 235],
    [194, 65, 12],
    [127, 29, 29],
  ];
  const stops = theme === "light" ? stopsLight : stopsDark;
  const pos = norm * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(pos));
  const frac = pos - idx;
  const c0 = stops[idx];
  const c1 = stops[idx + 1];
  const r = Math.round(c0[0] + (c1[0] - c0[0]) * frac);
  const g = Math.round(c0[1] + (c1[1] - c0[1]) * frac);
  const b = Math.round(c0[2] + (c1[2] - c0[2]) * frac);
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

export function exportSpectralReportSvg(input: SpectralReportInput): string {
  const theme = input.theme === "light" ? "light" : "dark";
  const bg = theme === "light" ? "#f6f8fb" : "#141518";
  const fg = theme === "light" ? "#0f172a" : "#e6e8ec";
  const muted = theme === "light" ? "#475569" : "#939aa9";
  const grid = theme === "light" ? "#cbd5e1" : "#343841";
  const accent = theme === "light" ? "#1d4ed8" : "#4b8df8";

  const width = 760;
  const height = 280;
  const padL = 48;
  const padT = 40;
  const padR = 72;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const frames = input.result.before.timeFrames;
  const bins = input.result.before.freqBins;
  const cellW = plotW / frames;
  const cellH = plotH / bins;
  const splitFrame = Math.floor(frames / 2);

  const rects: string[] = [];
  for (let t = 0; t < frames; t += 1) {
    const mat = t < splitFrame ? input.result.before.combinedDb : input.result.after.combinedDb;
    const x = (padL + t * cellW).toFixed(1);
    const w = (cellW + 0.4).toFixed(1);
    for (let b = 0; b < bins; b += 2) {
      const y = (padT + plotH - (b + 2) * cellH).toFixed(1);
      const h = (cellH * 2 + 0.4).toFixed(1);
      const fill = spectrogramDbToHex((mat[t][b] + mat[t][Math.min(bins - 1, b + 1)]) * 0.5, theme);
      rects.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" />`);
    }
  }

  const splitX = (padL + splitFrame * cellW).toFixed(1);
  const title = escapeXml(`スペクトログラム前後比較 (${presetLabelJa(input.params.presetId)})`);
  const subtitle = escapeXml(
    `${SPECTRAL_SIMULATION_LABEL} / 作品: ${input.projectName} / SNR改善: +${formatFiniteOrDash(input.result.snrImprovementDb, 2, " dB")}`,
  );
  const legendStops = [-90, -68, -45, -22, 0]
    .map((db, i) => {
      const ly = (padT + plotH - ((i + 1) / 5) * plotH).toFixed(1);
      const lh = (plotH / 5 + 0.5).toFixed(1);
      return `<rect x="${width - padR + 12}" y="${ly}" width="12" height="${lh}" fill="${spectrogramDbToHex(db, theme)}" />`;
    })
    .join("");

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${title}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${bg}" />`,
    `<text x="${padL}" y="18" fill="${fg}" font-size="13" font-weight="600" font-family="sans-serif">${title}</text>`,
    `<text x="${padL}" y="33" fill="${muted}" font-size="10" font-family="sans-serif">${subtitle}</text>`,
    rects.join(""),
    `<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="none" stroke="${grid}" stroke-width="1" />`,
    `<line x1="${splitX}" y1="${padT}" x2="${splitX}" y2="${padT + plotH}" stroke="${accent}" stroke-width="2" />`,
    `<text x="${padL + 8}" y="${padT + 14}" fill="${fg}" font-size="10" font-family="sans-serif">処理前 (Before)</text>`,
    `<text x="${Number(splitX) + 8}" y="${padT + 14}" fill="${fg}" font-size="10" font-family="sans-serif">処理後 (After)</text>`,
    `<text x="${padL - 6}" y="${padT + 8}" text-anchor="end" fill="${muted}" font-size="10" font-family="sans-serif">20kHz</text>`,
    `<text x="${padL - 6}" y="${padT + plotH / 2}" text-anchor="end" fill="${muted}" font-size="10" font-family="sans-serif">1kHz</text>`,
    `<text x="${padL - 6}" y="${padT + plotH}" text-anchor="end" fill="${muted}" font-size="10" font-family="sans-serif">20Hz</text>`,
    `<text x="${padL}" y="${height - 12}" fill="${muted}" font-size="10" font-family="sans-serif">0.0s</text>`,
    `<text x="${padL + plotW / 2}" y="${height - 12}" text-anchor="middle" fill="${muted}" font-size="10" font-family="sans-serif">${formatFiniteOrDash(input.result.before.durationSec / 2, 1, "s")}</text>`,
    `<text x="${padL + plotW}" y="${height - 12}" text-anchor="end" fill="${muted}" font-size="10" font-family="sans-serif">${formatFiniteOrDash(input.result.before.durationSec, 1, "s")}</text>`,
    legendStops,
    `<text x="${width - padR + 28}" y="${padT + 8}" fill="${muted}" font-size="10" font-family="sans-serif">0 dB</text>`,
    `<text x="${width - padR + 28}" y="${padT + plotH}" fill="${muted}" font-size="10" font-family="sans-serif">-90 dB</text>`,
    `</svg>`,
  ].join("\n");
}
