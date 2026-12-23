import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, StrictMode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import {
  executeSinglePropertyKeyframeReplace,
  KeyframeInspectorTab,
} from "../features/timeline/KeyframeInspectorTab";
import {
  evaluateKeyframeSeries,
  getKeyframePropertyMeta,
  normalizeKeyframesForProperty,
} from "../features/timeline/keyframeCurveMath";
import { ProceduralExpressionsPanel } from "../features/timeline/ProceduralExpressionsPanel";
import {
  type AudioReactiveRule,
  type BeatPulseRule,
  bakeExpressionToKeyframes,
  buildDeterministicExpressionKeyframeId,
  DEMO_AUDIO_ENVELOPE_SAMPLES,
  evaluateAudioReactive,
  evaluateBeatPulse,
  evaluateExpressionSamples,
  evaluateLinearKeyframesCompat,
  evaluateLoopOut,
  evaluateWiggle,
  type LoopOutRule,
  MAX_BAKED_KEYFRAMES_PER_PROPERTY,
  MAX_ENVELOPE_SAMPLES,
  MAX_ENVELOPE_TEXT_BYTES,
  parseAudioEnvelopeText,
  resolveLocalBeatTimesMs,
  sanitizeExpressionRule,
  type WiggleRule,
} from "../features/timeline/proceduralExpressionsEngine";
import {
  getExpressionsStorageKey,
  getExpressionsStoreView,
  MAX_EXPRESSION_PACK_BYTES,
  MAX_EXPRESSION_PRESETS,
  makeClipPropKey,
  PROCEDURAL_EXPRESSIONS_PACK_SCHEMA,
  proceduralExpressionsStoreActions,
} from "../features/timeline/proceduralExpressionsStore";
import type { KeyframeSpecDto, TimelineClipDto_Serialize } from "../generated/bindings";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  public throwOnSet = false;
  public corruptReadBack = false;

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.corruptReadBack) return "__CORRUPTED__";
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.throwOnSet) {
      throw new Error("QuotaExceededError");
    }
    this.map.set(key, value);
  }
}

function makeClip(
  id: string,
  durationMs: number,
  keyframes: KeyframeSpecDto[] = [],
  startMs = 0,
  effects: TimelineClipDto_Serialize["effects"] = [],
): TimelineClipDto_Serialize {
  return {
    id,
    name: `クリップ-${id}`,
    sourceAssetId: null,
    sourcePath: null,
    startMs,
    durationMs,
    sourceInMs: 0,
    speed: 1,
    volume: 1,
    muted: false,
    opacity: 1,
    blendMode: "normal",
    transform: { ...DEFAULT_CLIP_TRANSFORM },
    adjustment: { ...ZERO_CLIP_ADJUSTMENT },
    effects,
    keyframes,
    labelColor: "blue",
  } as unknown as TimelineClipDto_Serialize;
}

function makeMockStudio(projectId = "proj-1224"): StudioStateController {
  const noop = () => undefined;
  const asyncNoop = async () => undefined;
  return {
    project: { id: projectId },
    playheadMs: 0,
    selectedTrackId: "track_v1",
    setPlayheadMs: noop,
    upsertClipKeyframe: asyncNoop,
    removeClipKeyframe: asyncNoop,
  } as unknown as StudioStateController;
}

describe("Issue #1224: プロシージャル式・オーディオリアクティブ演出", () => {
  let mockStorage: MemoryStorage;
  const originalWindow = globalThis.window;

  beforeEach(() => {
    mockStorage = new MemoryStorage();
    Object.defineProperty(globalThis, "window", {
      value: {
        localStorage: mockStorage,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
      configurable: true,
      writable: true,
    });
    proceduralExpressionsStoreActions.resetMemoryCache();
  });

  afterEach(() => {
    proceduralExpressionsStoreActions.resetMemoryCache();
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
  });

  it("シナリオ1: Wiggle がシード固定で完全一致し、極端値・NaN・-0.0 でも破綻しない", () => {
    const rule: WiggleRule = {
      kind: "wiggle",
      freqHz: 2.5,
      amplitude: 0.15,
      octaves: 3,
      seed: 1224,
    };

    const run1 = bakeExpressionToKeyframes({
      property: "pan_x",
      rule,
      clipDurationMs: 3000,
      baseValue: 0,
      fps: 30,
    });
    const run2 = bakeExpressionToKeyframes({
      property: "pan_x",
      rule,
      clipDurationMs: 3000,
      baseValue: 0,
      fps: 30,
    });
    const otherSeed = bakeExpressionToKeyframes({
      property: "pan_x",
      rule: { ...rule, seed: 9999 },
      clipDurationMs: 3000,
      baseValue: 0,
      fps: 30,
    });

    expect(run1.ok && run2.ok && otherSeed.ok).toBe(true);
    if (!run1.ok || !run2.ok || !otherSeed.ok) return;
    expect(run1.keyframes).toEqual(run2.keyframes);
    expect(run1.keyframes.map((k) => k.value)).not.toEqual(otherSeed.keyframes.map((k) => k.value));

    for (const kf of run1.keyframes) {
      expect(kf.id).toBe(buildDeterministicExpressionKeyframeId("pan_x", kf.timeMs));
      expect(kf.easing).toBe("linear");
      expect(Number.isFinite(kf.value ?? Number.NaN)).toBe(true);
      expect(Object.is(kf.value, -0)).toBe(false);
    }

    // Extreme inputs
    const extremeVal = evaluateWiggle(
      {
        kind: "wiggle",
        freqHz: Number.NaN,
        amplitude: Number.POSITIVE_INFINITY,
        octaves: -5,
        seed: Number.NaN,
      },
      "opacity",
      -100,
      -0,
    );
    expect(Number.isFinite(extremeVal)).toBe(true);
    expect(extremeVal).toBeGreaterThanOrEqual(0);
    expect(extremeVal).toBeLessThanOrEqual(1);
    expect(Object.is(extremeVal, -0)).toBe(false);
  });

  it("シナリオ2: LoopOut 4モード・numKeyframes補正・hold/cubic_bezier/dt=0・2点未満拒否を正しく扱う", () => {
    const baseKfs: KeyframeSpecDto[] = [
      { id: "k0", property: "zoom", timeMs: 200, value: 1.0, easing: "linear" },
      { id: "k1", property: "zoom", timeMs: 1200, value: 1.4, easing: "linear" },
    ];

    // Segment before first keyframe stays at initial value.
    const cycleRule: LoopOutRule = { kind: "loop_out", mode: "cycle", numKeyframes: 0 };
    expect(evaluateLoopOut(cycleRule, "zoom", 50, baseKfs, undefined, 1.0)).toBe(1.0);
    // Cycle after 1200ms wraps back toward 1.0
    expect(evaluateLoopOut(cycleRule, "zoom", 1700, baseKfs, undefined, 1.0)).toBeCloseTo(1.2, 2);

    // Pingpong goes back down immediately after endNode
    const ppRule: LoopOutRule = { kind: "loop_out", mode: "pingpong", numKeyframes: 0 };
    expect(evaluateLoopOut(ppRule, "zoom", 1700, baseKfs, undefined, 1.0)).toBeCloseTo(1.2, 2);
    expect(evaluateLoopOut(ppRule, "zoom", 2200, baseKfs, undefined, 1.0)).toBeCloseTo(1.0, 2);

    // Offset accumulates and clamps to zoom max (5)
    const offsetRule: LoopOutRule = { kind: "loop_out", mode: "offset", numKeyframes: 999 };
    const vAccum = evaluateLoopOut(offsetRule, "zoom", 2200, baseKfs, undefined, 1.0);
    expect(vAccum).toBeCloseTo(1.8, 2);
    expect(evaluateLoopOut(offsetRule, "zoom", 50_000, baseKfs, undefined, 1.0)).toBe(5);

    // Continue with hold stays flat
    const holdKfs: KeyframeSpecDto[] = [
      { id: "h0", property: "zoom", timeMs: 0, value: 1.0, easing: "hold" },
      { id: "h1", property: "zoom", timeMs: 1000, value: 2.0, easing: "linear" },
    ];
    expect(
      evaluateLoopOut(
        { kind: "loop_out", mode: "continue", numKeyframes: 0 },
        "zoom",
        2000,
        holdKfs,
        undefined,
        1,
      ),
    ).toBe(2.0);

    // Continue with cubic_bezier extrapolates smoothly
    const bezierKfs: KeyframeSpecDto[] = [
      {
        id: "b0",
        property: "zoom",
        timeMs: 0,
        value: 1.0,
        easing: { cubic_bezier: { x1: 0.25, y1: 0.1, x2: 0.25, y2: 1.0 } },
      },
      { id: "b1", property: "zoom", timeMs: 1000, value: 2.0, easing: "linear" },
    ];
    const contBezier = evaluateLoopOut(
      { kind: "loop_out", mode: "continue", numKeyframes: -3 },
      "zoom",
      1500,
      bezierKfs,
      undefined,
      1,
    );
    expect(Number.isFinite(contBezier)).toBe(true);
    expect(contBezier).toBeGreaterThanOrEqual(2.0);

    // < 2 keyframes safely rejected
    const reject = bakeExpressionToKeyframes({
      property: "zoom",
      rule: cycleRule,
      clipDurationMs: 3000,
      baseValue: 1,
      baseKeyframes: [baseKfs[0]],
    });
    expect(reject.ok).toBe(false);
  });

  it("シナリオ3: BeatPulse が startMs>0 座標変換・BPM 30..300・極端値・240点上限を守る", () => {
    const rule: BeatPulseRule = {
      kind: "beat_pulse",
      bpm: 120,
      phaseMs: 0,
      attackMs: 0,
      decayMs: 200,
      amplitude: 0.25,
      waveform: "punch",
      // Timeline-absolute timestamps; clip starts at 2000ms with duration 3000ms (2000..5000).
      customBeatTimesAbsMs: [500, 2500, 3500, 6000],
    };
    const localBeats = resolveLocalBeatTimesMs(rule, 2000, 3000);
    expect(localBeats).toEqual([500, 1500]);

    // At local 500ms (beat onset), pulse peaks at baseValue + amplitude.
    expect(evaluateBeatPulse(rule, "zoom", 500, 1.0, 2000, 3000)).toBeCloseTo(1.25, 2);
    // Before first local beat (100ms), remains at baseValue.
    expect(evaluateBeatPulse(rule, "zoom", 100, 1.0, 2000, 3000)).toBeCloseTo(1.0, 2);

    // Extreme BPM clamped into [30, 300]
    const clampedHigh = sanitizeExpressionRule({ ...rule, bpm: 99_999 }, "zoom") as BeatPulseRule;
    const clampedZero = sanitizeExpressionRule({ ...rule, bpm: 0 }, "zoom") as BeatPulseRule;
    expect(clampedHigh.bpm).toBe(300);
    expect(clampedZero.bpm).toBe(30);

    // Long clip obeys 240-keyframe hard cap
    const longBake = bakeExpressionToKeyframes({
      property: "zoom",
      rule: { ...rule, customBeatTimesAbsMs: undefined, bpm: 180 },
      clipDurationMs: 60_000,
      baseValue: 1,
      fps: 60,
    });
    expect(longBake.ok).toBe(true);
    if (!longBake.ok) return;
    expect(longBake.keyframes.length).toBeLessThanOrEqual(MAX_BAKED_KEYFRAMES_PER_PROPERTY);
    expect(longBake.downsampled).toBe(true);
  });

  it("シナリオ4: AudioReactive が無音・min>max・ゼロ時定数・異常CSV/JSON・サイズ上限を安全防御する", () => {
    // Silence sticks cleanly to minVal
    const silenceRule: AudioReactiveRule = {
      kind: "audio_reactive",
      envelopeSamples: [0, 0, 0, 0],
      thresholdDb: -32,
      smoothingMs: 0,
      attackMs: 0,
      releaseMs: 0,
      minVal: 1.0,
      maxVal: 1.5,
    };
    expect(evaluateAudioReactive(silenceRule, "zoom", 500, 2000)).toBe(1.0);
    expect(evaluateAudioReactive({ ...silenceRule, envelopeSamples: [] }, "zoom", 500, 2000)).toBe(
      1.0,
    );

    // Swapped min/max normalizes cleanly and emits warning
    const swappedBake = bakeExpressionToKeyframes({
      property: "zoom",
      rule: {
        ...silenceRule,
        envelopeSamples: [...DEMO_AUDIO_ENVELOPE_SAMPLES],
        minVal: 1.8,
        maxVal: 1.1,
      },
      clipDurationMs: 2000,
      baseValue: 1.0,
    });
    expect(swappedBake.ok).toBe(true);
    if (!swappedBake.ok) return;
    expect(swappedBake.swappedAudioBounds).toBe(true);
    expect(swappedBake.warning).toContain("入れ替えて正規化");

    // Envelope text parser edge cases
    expect(parseAudioEnvelopeText("   ").ok).toBe(false);
    expect(parseAudioEnvelopeText("abc, foo, bar").ok).toBe(false);
    expect(parseAudioEnvelopeText(`[${"0.5,".repeat(100)}bad`).ok).toBe(false);
    expect(parseAudioEnvelopeText("0.5,".repeat(MAX_ENVELOPE_TEXT_BYTES)).ok).toBe(false);

    const mixed = parseAudioEnvelopeText("[-0.5, 0.4, 1.9, null, 0.8]");
    expect(mixed.ok).toBe(true);
    if (mixed.ok) {
      expect(mixed.samples).toEqual([0, 0.4, 1, 0.8]);
      expect(mixed.clampedCount).toBe(2);
      expect(mixed.ignoredCount).toBe(1);
    }

    const hugeArray = Array.from({ length: MAX_ENVELOPE_SAMPLES + 50 }, () => 0.5).join(",");
    const capped = parseAudioEnvelopeText(hugeArray);
    expect(capped.ok).toBe(true);
    if (capped.ok) {
      expect(capped.samples.length).toBe(MAX_ENVELOPE_SAMPLES);
      expect(capped.truncated).toBe(true);
    }
  });

  it("プレビューと書き出しの互換一致: ベイク済み KeyframeSpecDto で TS/Rust互換線形補間が 1e-4 以内で一致", () => {
    const baked = bakeExpressionToKeyframes({
      property: "zoom",
      rule: { kind: "wiggle", freqHz: 3, amplitude: 0.25, octaves: 2, seed: 4242 },
      clipDurationMs: 4000,
      baseValue: 1.2,
      fps: 30,
    });
    expect(baked.ok).toBe(true);
    if (!baked.ok) return;

    const nodes = normalizeKeyframesForProperty(baked.keyframes, "zoom");
    const seenTimes = new Set<number>();
    for (const kf of baked.keyframes) {
      expect(kf.easing).toBe("linear");
      expect(seenTimes.has(kf.timeMs)).toBe(false);
      seenTimes.add(kf.timeMs);
    }

    for (let t = 0; t <= 4000; t += 75) {
      const tsVal = evaluateKeyframeSeries(nodes, t, 1.2).value;
      const rustCompatVal = evaluateLinearKeyframesCompat(baked.keyframes, "zoom", t, 1.2);
      expect(Math.abs(tsVal - rustCompatVal)).toBeLessThan(1e-4);
    }
  });

  it("シナリオ5: 初回バックアップ保護・分離・読み戻し失敗ロールバック・Undo/Redo整合・JSON防御", () => {
    const initialZoom: KeyframeSpecDto[] = [
      { id: "orig_z0", property: "zoom", timeMs: 0, value: 1.0, easing: "linear" },
    ];
    const otherOpacity: KeyframeSpecDto[] = [
      { id: "orig_o0", property: "opacity", timeMs: 0, value: 0.8, easing: "linear" },
    ];

    // First apply records initial backup ONLY for zoom
    const r1: WiggleRule = { kind: "wiggle", freqHz: 2, amplitude: 0.1, octaves: 2, seed: 10 };
    proceduralExpressionsStoreActions.recordAppliedRule(
      "proj-a",
      "clip-1",
      "zoom",
      r1,
      30,
      [...initialZoom, ...otherOpacity],
      {},
    );
    // Re-apply must NOT overwrite initial backup
    const r2: WiggleRule = { kind: "wiggle", freqHz: 4, amplitude: 0.2, octaves: 3, seed: 20 };
    proceduralExpressionsStoreActions.recordAppliedRule("proj-a", "clip-1", "zoom", r2, 60, [], {});

    const viewAfterReapply = getExpressionsStoreView("proj-a");
    const backup = viewAfterReapply.snapshot.backupsByClipProp[makeClipPropKey("clip-1", "zoom")];
    expect(backup.keyframes).toEqual(initialZoom);

    // Reload directly from localStorage after wiping memory cache
    proceduralExpressionsStoreActions.resetMemoryCache("proj-a");
    const reloaded = getExpressionsStoreView("proj-a");
    expect(
      reloaded.snapshot.backupsByClipProp[makeClipPropKey("clip-1", "zoom")].keyframes,
    ).toEqual(initialZoom);

    // Project isolation: corrupt proj-b must not affect proj-a
    mockStorage.setItem(getExpressionsStorageKey("proj-b"), "{corrupt json");
    expect(getExpressionsStoreView("proj-b").snapshot.customPresets).toEqual([]);
    expect(
      getExpressionsStoreView("proj-a").snapshot.backupsByClipProp[
        makeClipPropKey("clip-1", "zoom")
      ].keyframes,
    ).toEqual(initialZoom);

    // Draft edit Undo/Redo keeps applied flag & backup intact
    proceduralExpressionsStoreActions.setRuleDraft("proj-a", "clip-1", "zoom", r1, 30, {
      pushUndo: true,
    });
    expect(getExpressionsStoreView("proj-a").canUndo).toBe(true);
    proceduralExpressionsStoreActions.undoRuleEdits("proj-a");
    const afterUndo = getExpressionsStoreView("proj-a");
    expect(
      afterUndo.snapshot.backupsByClipProp[makeClipPropKey("clip-1", "zoom")].keyframes,
    ).toEqual(initialZoom);
    expect(afterUndo.snapshot.rulesByClipProp[makeClipPropKey("clip-1", "zoom")].applied).toBe(
      true,
    );

    // Write failure rolls back BOTH snapshot and Undo stack
    const countBeforeFail = getExpressionsStoreView("proj-a").snapshot.customPresets.length;
    mockStorage.throwOnSet = true;
    const failedSave = proceduralExpressionsStoreActions.saveCustomPreset(
      "proj-a",
      "失敗テスト",
      "",
      "zoom",
      r1,
      30,
    );
    mockStorage.throwOnSet = false;
    expect(failedSave.ok).toBe(false);
    expect(getExpressionsStoreView("proj-a").snapshot.customPresets.length).toBe(countBeforeFail);

    // Read-back mismatch rolls back atomically
    mockStorage.corruptReadBack = true;
    const mismatchSave = proceduralExpressionsStoreActions.saveCustomPreset(
      "proj-a",
      "読戻し失敗",
      "",
      "zoom",
      r1,
      30,
    );
    mockStorage.corruptReadBack = false;
    expect(mismatchSave.ok).toBe(false);
    expect(getExpressionsStoreView("proj-a").snapshot.customPresets.length).toBe(countBeforeFail);

    // JSON share pack security & conflict policies
    const saved = proceduralExpressionsStoreActions.saveCustomPreset(
      "proj-a",
      "鼓動\u0007ズーム",
      "テスト\nメモ",
      "zoom",
      r1,
      30,
    );
    expect(saved.ok).toBe(true);
    const exported = proceduralExpressionsStoreActions.exportPackJson("proj-a");
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.json).not.toContain('"id":');

    // Reject prototype pollution / oversized / 0 valid
    expect(
      proceduralExpressionsStoreActions.importPackJson(
        "proj-a",
        '{"__proto__":{"polluted":true}}',
        "skip",
      ).ok,
    ).toBe(false);
    expect(
      proceduralExpressionsStoreActions.importPackJson(
        "proj-a",
        "x".repeat(MAX_EXPRESSION_PACK_BYTES + 10),
        "skip",
      ).ok,
    ).toBe(false);
    expect(
      proceduralExpressionsStoreActions.importPackJson(
        "proj-a",
        JSON.stringify({
          schema: PROCEDURAL_EXPRESSIONS_PACK_SCHEMA,
          version: 1,
          presets: [{ name: "", property: "bad", rule: {} }],
        }),
        "skip",
      ).ok,
    ).toBe(false);

    // Duplicate skip returns ok:true with added:0, skipped:1 (distinct from invalid 0)
    const skipRes = proceduralExpressionsStoreActions.importPackJson(
      "proj-a",
      exported.json,
      "skip",
    );
    expect(skipRes.ok).toBe(true);
    expect(skipRes.added).toBe(0);
    expect(skipRes.skipped).toBe(1);

    const renameRes = proceduralExpressionsStoreActions.importPackJson(
      "proj-a",
      exported.json,
      "rename",
    );
    expect(renameRes.ok).toBe(true);
    expect(renameRes.added).toBe(1);
  });

  it("シナリオ6: StrictMode下SSR・blur_radius無効警告・直色hex/極小文字/Math.random禁止の静的契約", () => {
    const clipNoBlur = makeClip("clip-blur", 3000, [], 0, []);
    const panelHtml = renderToStaticMarkup(
      createElement(
        StrictMode,
        null,
        createElement(ProceduralExpressionsPanel, {
          projectId: "proj-ssr",
          clip: clipNoBlur,
          property: "blur_radius",
          baseValue: 0,
          playheadLocalMs: 0,
          customHandlesById: {},
          onSelectProperty: () => undefined,
          onReplacePropertyKeyframes: async () => ({ ok: true }),
        }),
      ),
    );
    expect(panelHtml).toContain('data-testid="procedural-expressions-panel"');
    expect(panelHtml).toContain('data-testid="expr-blur-warning"');
    expect(panelHtml).toContain('data-testid="expr-preview-svg"');

    const tabHtml = renderToStaticMarkup(
      createElement(KeyframeInspectorTab, {
        studio: makeMockStudio("proj-ssr"),
        selectedClip: clipNoBlur,
      }),
    );
    expect(tabHtml).toContain('data-testid="keyframe-inspector-tab"');
    expect(tabHtml).toContain('data-testid="procedural-expressions-panel"');
    expect(tabHtml).toContain('data-testid="keyframe-motion-ops-bar"');

    const root = resolve(process.cwd(), "src/features/timeline");
    const engineSrc = readFileSync(resolve(root, "proceduralExpressionsEngine.ts"), "utf-8");
    const panelSrc = readFileSync(resolve(root, "ProceduralExpressionsPanel.tsx"), "utf-8");
    expect(engineSrc).not.toContain("Math.random");
    expect(engineSrc).not.toContain("Date.now");
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toContain("disabled:opacity-");
    expect(panelSrc).not.toContain("hover:brightness-");
    expect(panelSrc).not.toMatch(/text-\[[0-9]px\]/);
  });

  it("監査回帰: Douglas-Peucker 間引き誤差が BeatPulse exp でも <= epsilon を厳密に満たす", () => {
    const rule: BeatPulseRule = {
      kind: "beat_pulse",
      bpm: 120,
      phaseMs: 0,
      attackMs: 15,
      decayMs: 900,
      amplitude: 2.0,
      waveform: "exp",
    };
    const meta = getKeyframePropertyMeta("zoom");
    const epsilon = Math.max(meta.step * 0.1, (meta.max - meta.min) * 0.005);
    const baked = bakeExpressionToKeyframes({
      property: "zoom",
      rule,
      clipDurationMs: 2500,
      baseValue: 1.0,
      fps: 60,
    });
    expect(baked.ok).toBe(true);
    if (!baked.ok) return;
    expect(baked.downsampled).toBe(false);

    const sampleTimes = Array.from({ length: 151 }, (_, i) => Math.round((i * 2500) / 150));
    const exactValues = evaluateExpressionSamples(
      { property: "zoom", rule, clipDurationMs: 2500, baseValue: 1.0, fps: 60 },
      sampleTimes,
    );
    let maxErr = 0;
    for (let i = 0; i < sampleTimes.length; i += 1) {
      const approx = evaluateLinearKeyframesCompat(baked.keyframes, "zoom", sampleTimes[i], 1.0);
      maxErr = Math.max(maxErr, Math.abs(exactValues[i] - approx));
    }
    expect(maxErr).toBeLessThanOrEqual(epsilon + 1e-6);
  });

  it("監査回帰: 差分差し替えの失敗検知・ロールバック・他プロパティ保護・クリップ切替中断", async () => {
    const zoomOld: KeyframeSpecDto = {
      id: "old_z",
      property: "zoom",
      timeMs: 0,
      value: 1.0,
      easing: "linear",
    };
    const opacityKeep: KeyframeSpecDto = {
      id: "keep_o",
      property: "opacity",
      timeMs: 0,
      value: 0.7,
      easing: "linear",
    };
    const clip = makeClip("clip-diff", 2000, [zoomOld, opacityKeep]);
    const nextZoom: KeyframeSpecDto[] = [
      { id: "new_z0", property: "zoom", timeMs: 0, value: 1.1, easing: "linear" },
      { id: "new_z1", property: "zoom", timeMs: 1000, value: 1.5, easing: "linear" },
    ];

    const atomicFail = await executeSinglePropertyKeyframeReplace({
      studio: {
        selectedTrackId: "v1",
        removeClipKeyframe: async () => undefined,
        upsertClipKeyframe: async () => undefined,
        replaceClipPropertyKeyframes: async () => ({ ok: false, error: "IPC failure" }),
      },
      clip,
      targetProperty: "zoom",
      nextKeyframesForProp: nextZoom,
    });
    expect(atomicFail).toEqual({ ok: false, error: "IPC failure" });

    const ops: string[] = [];
    let failOnSecond = false;
    const legacyFail = await executeSinglePropertyKeyframeReplace({
      studio: {
        selectedTrackId: "v1",
        removeClipKeyframe: async (id) => {
          ops.push(`rm:${id}`);
        },
        upsertClipKeyframe: async (kf) => {
          ops.push(`up:${kf.id}`);
          if (kf.id === "new_z1" && !failOnSecond) {
            failOnSecond = true;
            throw new Error("write failed");
          }
        },
      },
      clip,
      targetProperty: "zoom",
      nextKeyframesForProp: nextZoom,
    });
    expect(legacyFail.ok).toBe(false);
    expect(ops).not.toContain("rm:keep_o");
    expect(ops).toContain("rm:new_z0");
    expect(ops).toContain("up:old_z");

    let active = true;
    const switched = await executeSinglePropertyKeyframeReplace({
      studio: {
        selectedTrackId: "v1",
        removeClipKeyframe: async () => {
          active = false;
        },
        upsertClipKeyframe: async () => undefined,
      },
      clip,
      targetProperty: "zoom",
      nextKeyframesForProp: nextZoom,
      isClipStillActive: () => active,
    });
    expect(switched.ok).toBe(false);
  });

  it("監査回帰: duration<=0・LoopOut小数/dt=0・厳密CSV数値・ストア整合・JSON強化防御", () => {
    expect(
      bakeExpressionToKeyframes({
        property: "zoom",
        rule: { kind: "wiggle", freqHz: 2, amplitude: 0.1, octaves: 2, seed: 1 },
        clipDurationMs: 0,
        baseValue: 1,
      }).ok,
    ).toBe(false);

    const sameTimeKfs: KeyframeSpecDto[] = [
      { id: "s0", property: "zoom", timeMs: 500, value: 1.0, easing: "linear" },
      { id: "s1", property: "zoom", timeMs: 500, value: 1.5, easing: "linear" },
    ];
    expect(
      evaluateLoopOut(
        { kind: "loop_out", mode: "continue", numKeyframes: 2.9 },
        "zoom",
        1000,
        sameTimeKfs,
        undefined,
        1.0,
      ),
    ).toBe(1.5);

    expect(parseAudioEnvelopeText("12px, 34abc, 2026-12-24").ok).toBe(false);

    mockStorage.setItem(
      getExpressionsStorageKey("proj-corrupt-cb"),
      JSON.stringify({
        rulesByClipProp: {},
        backupsByClipProp: {
          "c1::zoom": {
            keyframes: [
              { id: "k0", property: "zoom", timeMs: 0, value: 1.0, easing: { cubic_bezier: null } },
            ],
            handlesById: {},
            appliedAt: 1,
          },
        },
        customPresets: [],
        favoritePresetIds: [],
      }),
    );
    const recovered = getExpressionsStoreView("proj-corrupt-cb");
    expect(
      recovered.snapshot.backupsByClipProp[makeClipPropKey("c1", "zoom")].keyframes[0].easing,
    ).toBe("linear");

    const wr: WiggleRule = { kind: "wiggle", freqHz: 2, amplitude: 0.1, octaves: 2, seed: 5 };
    proceduralExpressionsStoreActions.setRuleDraft("proj-u", "c1", "zoom", wr, 30, {
      pushUndo: true,
    });
    proceduralExpressionsStoreActions.recordAppliedRule(
      "proj-u",
      "c1",
      "zoom",
      wr,
      30,
      [{ id: "z0", property: "zoom", timeMs: 0, value: 1, easing: "linear" }],
      {},
    );
    proceduralExpressionsStoreActions.undoRuleEdits("proj-u");
    const afterUndo = getExpressionsStoreView("proj-u");
    expect(afterUndo.snapshot.rulesByClipProp[makeClipPropKey("c1", "zoom")].applied).toBe(true);
    expect(
      afterUndo.snapshot.backupsByClipProp[makeClipPropKey("c1", "zoom")].keyframes.length,
    ).toBe(1);

    const prevCanUndo = getExpressionsStoreView("proj-u").canUndo;
    const prevCanRedo = getExpressionsStoreView("proj-u").canRedo;
    mockStorage.throwOnSet = true;
    expect(
      proceduralExpressionsStoreActions.saveCustomPreset("proj-u", "失敗P", "", "zoom", wr, 30).ok,
    ).toBe(false);
    mockStorage.throwOnSet = false;
    expect(getExpressionsStoreView("proj-u").canUndo).toBe(prevCanUndo);
    expect(getExpressionsStoreView("proj-u").canRedo).toBe(prevCanRedo);

    const p1 = proceduralExpressionsStoreActions.saveCustomPreset(
      "proj-id",
      "A",
      "",
      "zoom",
      wr,
      30,
    );
    const p2 = proceduralExpressionsStoreActions.saveCustomPreset(
      "proj-id",
      "B",
      "",
      "zoom",
      wr,
      30,
    );
    expect(p1.ok && p2.ok && p1.preset.id !== p2.preset.id).toBe(true);
    if (p1.ok) {
      proceduralExpressionsStoreActions.toggleFavoritePreset("proj-id", p1.preset.id);
    }

    const unicodeProto = `{"schema":"${PROCEDURAL_EXPRESSIONS_PACK_SCHEMA}","version":1,"presets":[],"\\u005f\\u005fproto\\u005f\\u005f":{}}`;
    expect(
      proceduralExpressionsStoreActions.importPackJson("proj-id", unicodeProto, "skip").ok,
    ).toBe(false);
    expect(
      proceduralExpressionsStoreActions.importPackJson(
        "proj-id",
        JSON.stringify({
          schema: PROCEDURAL_EXPRESSIONS_PACK_SCHEMA,
          version: 1,
          presets: [],
          constructor: {},
        }),
        "skip",
      ).ok,
    ).toBe(false);
    expect(
      proceduralExpressionsStoreActions.importPackJson(
        "proj-id",
        JSON.stringify({
          schema: PROCEDURAL_EXPRESSIONS_PACK_SCHEMA,
          version: 99,
          presets: [],
        }),
        "skip",
      ).ok,
    ).toBe(false);
    let deep: unknown = { leaf: 1 };
    for (let i = 0; i < 15; i += 1) deep = { child: deep };
    expect(
      proceduralExpressionsStoreActions.importPackJson("proj-id", JSON.stringify(deep), "skip").ok,
    ).toBe(false);
    const tooMany = Array.from({ length: MAX_EXPRESSION_PRESETS + 1 }, (_, i) => ({
      name: `P${i}`,
      property: "zoom",
      rule: wr,
    }));
    expect(
      proceduralExpressionsStoreActions.importPackJson(
        "proj-id",
        JSON.stringify({
          schema: PROCEDURAL_EXPRESSIONS_PACK_SCHEMA,
          version: 1,
          presets: tooMany,
        }),
        "skip",
      ).ok,
    ).toBe(false);

    const overwriteJson = JSON.stringify({
      schema: PROCEDURAL_EXPRESSIONS_PACK_SCHEMA,
      version: 1,
      presets: [{ name: "A", note: "更新メモ", property: "zoom", bakeFps: 60, rule: wr }],
    });
    const ov = proceduralExpressionsStoreActions.importPackJson(
      "proj-id",
      overwriteJson,
      "overwrite",
    );
    expect(ov.ok).toBe(true);
    expect(ov.overwritten).toBe(1);
    if (p1.ok) {
      const updated = getExpressionsStoreView("proj-id").snapshot.customPresets.find(
        (p) => p.name === "A",
      );
      expect(updated?.id).toBe(p1.preset.id);
      expect(updated?.note).toBe("更新メモ");
      expect(getExpressionsStoreView("proj-id").snapshot.favoritePresetIds).toContain(p1.preset.id);
    }

    mockStorage.throwOnSet = true;
    const impFail = proceduralExpressionsStoreActions.importPackJson(
      "proj-id",
      JSON.stringify({
        schema: PROCEDURAL_EXPRESSIONS_PACK_SCHEMA,
        version: 1,
        presets: [{ name: "C", property: "zoom", rule: wr }],
      }),
      "skip",
    );
    mockStorage.throwOnSet = false;
    expect(impFail.ok).toBe(false);
    expect(
      getExpressionsStoreView("proj-id").snapshot.customPresets.some((p) => p.name === "C"),
    ).toBe(false);
  });
});
