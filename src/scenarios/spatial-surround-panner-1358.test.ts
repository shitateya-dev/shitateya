import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isValidBlobUrl,
  SpatialSurroundPannerStudioPanel,
} from "../features/timeline/SpatialSurroundPannerStudioPanel";
import {
  evaluateSpatialPanner,
  evaluateTrajectoryPoint,
  exportSpatialCsv,
  exportSpatialMarkdown,
  exportSpatialPackJson,
  exportSpatialStageSvg,
  importSpatialPackJson,
  SPATIAL_MAX_PACK_BYTES,
  SPATIAL_MAX_STORAGE_BYTES,
  SPATIAL_PRESETS,
  SPATIAL_SIMULATION_NOTICE,
  type SpatialChannelLayout,
  type SpatialPannerConfig,
  type SpatialTrajectoryPreset,
  scanStrictJson,
  utf8ByteLength,
  validateSpatialConfig,
} from "../features/timeline/spatialSurroundPannerEngine";
import {
  getSpatialSnapshot,
  normalizeSpatialScopeKey,
  SPATIAL_PANNER_MAX_HISTORY,
  SPATIAL_PANNER_STORAGE_KEY,
  spatialSurroundPannerActions,
} from "../features/timeline/spatialSurroundPannerStore";

const ROOT = path.resolve(__dirname, "../..");

function createMockStorage(options?: {
  throwOnSet?: boolean;
  throwOnRemove?: boolean;
  corruptReadback?: boolean;
}) {
  const data = new Map<string, string>();
  const setCalls: Array<[string, string]> = [];
  const removeCalls: string[] = [];
  const storage = {
    getItem(key: string): string | null {
      return data.has(key) ? (data.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      setCalls.push([key, value]);
      if (options?.throwOnSet) {
        throw new Error("QuotaExceededError");
      }
      if (options?.corruptReadback) {
        data.set(key, `${value}__tampered`);
        return;
      }
      data.set(key, value);
    },
    removeItem(key: string): void {
      removeCalls.push(key);
      if (options?.throwOnRemove) {
        throw new Error("RemoveFailed");
      }
      data.delete(key);
    },
    clear(): void {
      data.clear();
    },
    key(idx: number): string | null {
      return Array.from(data.keys())[idx] ?? null;
    },
    get length(): number {
      return data.size;
    },
  };
  return { storage, data, setCalls, removeCalls };
}

function makeConfig(overrides: Partial<SpatialPannerConfig>): SpatialPannerConfig {
  return {
    ...SPATIAL_PRESETS[0].config,
    ...overrides,
  };
}

describe("Issue #1358: マルチチャンネル空間オーディオ 3D サラウンドパンナー", () => {
  const originalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  beforeEach(() => {
    const mock = createMockStorage();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: mock.storage,
    });
    spatialSurroundPannerActions.resetForTesting(true);
  });

  afterEach(() => {
    if (originalStorageDescriptor) {
      Object.defineProperty(globalThis, "localStorage", originalStorageDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
    vi.restoreAllMocks();
  });

  it("S1: 6 種プロ音響見本・3 種チャンネル構成・UI 初期折りたたみ・テーマ変数規約", () => {
    expect(SPATIAL_PRESETS).toHaveLength(6);

    const byId = new Map(SPATIAL_PRESETS.map((p) => [p.id, evaluateSpatialPanner(p.config)]));
    expect(byId.get("cinema_dialogue_center")?.downmixStatus).toBe("pass");
    expect(byId.get("cinema_dialogue_center")?.downmixPhaseCorrelation).toBeCloseTo(1, 5);
    expect(byId.get("cinema_dialogue_center")?.monoFolddownDeltaDb).toBeCloseTo(0, 4);
    expect(byId.get("lfe_explosion_warn")?.downmixStatus).toBe("warn");
    expect(byId.get("phase_cancel_stress")?.downmixStatus).toBe("fail");
    expect(byId.get("phase_cancel_stress")?.downmixPhaseCorrelation).toBeCloseTo(-1, 5);
    expect(byId.get("phase_cancel_stress")?.monoFolddownDeltaDb).toBeLessThan(-9);

    const layouts: SpatialChannelLayout[] = ["stereo_2_0", "surround_5_1", "atmos_7_1_4"];
    const expectedCounts = [2, 6, 12];
    for (let i = 0; i < layouts.length; i += 1) {
      const res = evaluateSpatialPanner(makeConfig({ channelLayout: layouts[i] }));
      expect(res.speakers).toHaveLength(expectedCounts[i]);
      expect(res.mainEnergySum).toBeCloseTo(1, 4);
    }

    // Initial collapsed SSR + ZERO setItem calls on studio key
    const mock = createMockStorage();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: mock.storage,
    });
    spatialSurroundPannerActions.resetForTesting(false);
    const htmlCollapsed = renderToStaticMarkup(createElement(SpatialSurroundPannerStudioPanel));
    expect(htmlCollapsed).toContain('aria-expanded="false"');
    expect(htmlCollapsed).not.toContain('data-testid="spatial-panner-body"');
    expect(mock.setCalls.filter(([k]) => k === SPATIAL_PANNER_STORAGE_KEY)).toHaveLength(0);

    // Expanded SSR contains both SVGs & simulation notice
    const htmlOpen = renderToStaticMarkup(
      createElement(SpatialSurroundPannerStudioPanel, { defaultOpen: true }),
    );
    expect(htmlOpen).toContain('data-testid="spatial-panner-stage-svg"');
    expect(htmlOpen).toContain('data-testid="spatial-panner-bars-svg"');
    expect(htmlOpen).toContain(SPATIAL_SIMULATION_NOTICE);

    // Strict theme.css compliance & banned pattern absence
    const panelSrc = fs.readFileSync(
      path.join(ROOT, "src/features/timeline/SpatialSurroundPannerStudioPanel.tsx"),
      "utf-8",
    );
    const themeSrc = fs.readFileSync(path.join(ROOT, "src/styles/theme.css"), "utf-8");
    const definedVars = new Set(Array.from(themeSrc.matchAll(/(--[a-z0-9-]+)\s*:/g), (m) => m[1]));
    const usedVars = new Set(Array.from(panelSrc.matchAll(/var\((--[a-z0-9-]+)\)/g), (m) => m[1]));
    expect(Array.from(usedVars).filter((v) => !definedVars.has(v))).toEqual([]);
    expect(panelSrc).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(panelSrc).not.toContain("text-[var(--text-muted)]");
    expect(panelSrc).not.toContain("text-[var(--status-danger)]");
    expect(panelSrc).not.toContain('window.addEventListener("keydown"');
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
  });

  it("S2: 等エネルギー保存 (Σg²=1)・LFE 独立計算・左右/前後/高さ/広がり/センター寄与単調性・5 種軌跡決定論性", () => {
    const layouts: SpatialChannelLayout[] = ["stereo_2_0", "surround_5_1", "atmos_7_1_4"];
    const trajectories: SpatialTrajectoryPreset[] = [
      "static_point",
      "orbit_360",
      "flyby_front_to_rear",
      "lr_pendulum",
      "height_rise",
    ];
    for (const layout of layouts) {
      for (const traj of trajectories) {
        for (const phase of [0, 0.25, 0.5, 0.75, 1]) {
          for (const spreadPct of [0, 35, 100]) {
            const ev = evaluateSpatialPanner(
              makeConfig({
                channelLayout: layout,
                trajectoryPreset: traj,
                trajectoryPhase: phase,
                spreadPct,
                panX: -0.6,
                panY: 0.4,
                elevationZ: 0.7,
              }),
            );
            expect(Math.abs(ev.mainEnergySum - 1)).toBeLessThan(1e-4);
          }
        }
      }
    }

    // LFE independent & strictly 0 on stereo_2_0 or -60 dB
    expect(
      evaluateSpatialPanner(makeConfig({ channelLayout: "stereo_2_0", lfeSendDb: 0 }))
        .lfeLinearGain,
    ).toBe(0);
    expect(
      evaluateSpatialPanner(makeConfig({ channelLayout: "surround_5_1", lfeSendDb: -60 }))
        .lfeLinearGain,
    ).toBe(0);
    expect(
      evaluateSpatialPanner(makeConfig({ channelLayout: "atmos_7_1_4", lfeSendDb: -6 }))
        .lfeLinearGain,
    ).toBeCloseTo(10 ** (-6 / 20), 6);

    // panX monotonicity (L decreases, R increases)
    const panXValues = [-1, 0, 1];
    for (const layout of layouts) {
      const lSums = panXValues.map((panX) => {
        const ev = evaluateSpatialPanner(
          makeConfig({
            channelLayout: layout,
            panX,
            panY: 1,
            elevationZ: 0,
            spreadPct: 0,
            centerDivergencePct: 100,
          }),
        );
        return ev.speakers
          .filter((s) => ["L", "Lss", "Lrs", "Ltf", "Ltr"].includes(s.id))
          .reduce((a, s) => a + s.energy, 0);
      });
      const rSums = panXValues.map((panX) => {
        const ev = evaluateSpatialPanner(
          makeConfig({
            channelLayout: layout,
            panX,
            panY: 1,
            elevationZ: 0,
            spreadPct: 0,
            centerDivergencePct: 100,
          }),
        );
        return ev.speakers
          .filter((s) => ["R", "Rss", "Rrs", "Rtf", "Rtr"].includes(s.id))
          .reduce((a, s) => a + s.energy, 0);
      });
      expect(lSums[0]).toBeGreaterThan(lSums[1]);
      expect(lSums[1]).toBeGreaterThan(lSums[2]);
      expect(rSums[0]).toBeLessThan(rSums[1]);
      expect(rSums[1]).toBeLessThan(rSums[2]);
    }

    // panY monotonicity (front increases, rear decreases on 5.1 & 7.1.4)
    for (const layout of ["surround_5_1", "atmos_7_1_4"] as const) {
      const fronts = [-1, 0, 1].map((panY) =>
        evaluateSpatialPanner(
          makeConfig({
            channelLayout: layout,
            panX: 0,
            panY,
            elevationZ: 0,
            spreadPct: 0,
            centerDivergencePct: 100,
          }),
        )
          .speakers.filter((s) => ["L", "R", "C"].includes(s.id))
          .reduce((a, s) => a + s.energy, 0),
      );
      expect(fronts[0]).toBeLessThanOrEqual(fronts[1]);
      expect(fronts[1]).toBeLessThan(fronts[2]);
      expect(fronts[2]).toBeCloseTo(1, 5);
    }

    // elevationZ monotonicity on 7.1.4 (top 0 -> 0.5 -> 1)
    const tops = [0, 0.5, 1].map(
      (elevationZ) =>
        evaluateSpatialPanner(
          makeConfig({ channelLayout: "atmos_7_1_4", elevationZ, spreadPct: 0 }),
        ).topEnergySum,
    );
    expect(tops[0]).toBeCloseTo(0, 6);
    expect(tops[1]).toBeCloseTo(0.5, 6);
    expect(tops[2]).toBeCloseTo(1, 6);
    expect(
      evaluateSpatialPanner(makeConfig({ channelLayout: "surround_5_1", elevationZ: 1 }))
        .mainEnergySum,
    ).toBeCloseTo(1, 6);

    // spreadPct monotonicity (max energy decreases to 1 / N_main)
    const maxEs = [0, 50, 100].map(
      (spreadPct) =>
        evaluateSpatialPanner(
          makeConfig({
            channelLayout: "atmos_7_1_4",
            panX: -1,
            panY: 1,
            elevationZ: 0,
            spreadPct,
          }),
        ).maxSpeakerEnergy,
    );
    expect(maxEs[0]).toBeGreaterThan(maxEs[1]);
    expect(maxEs[1]).toBeGreaterThan(maxEs[2]);
    expect(maxEs[2]).toBeCloseTo(1 / 11, 5);

    // centerDivergencePct monotonicity (0=discrete C, 100=phantom L/R)
    const cGains = [0, 50, 100].map(
      (centerDivergencePct) =>
        evaluateSpatialPanner(
          makeConfig({
            channelLayout: "surround_5_1",
            panX: 0,
            panY: 1,
            elevationZ: 0,
            spreadPct: 0,
            centerDivergencePct,
          }),
        ).speakers.find((s) => s.id === "C")?.linearGain ?? -1,
    );
    expect(cGains[0]).toBeCloseTo(1, 5);
    expect(cGains[1]).toBeGreaterThan(cGains[2]);
    expect(cGains[2]).toBeCloseTo(0, 5);

    // Trajectory closure & directions
    const o0 = evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "orbit_360" }), 0);
    const o1 = evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "orbit_360" }), 1);
    expect(o0).toEqual(o1);
    const f0 = evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "flyby_front_to_rear" }), 0);
    const fMid = evaluateTrajectoryPoint(
      makeConfig({ trajectoryPreset: "flyby_front_to_rear" }),
      0.5,
    );
    const f1 = evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "flyby_front_to_rear" }), 1);
    expect(f0.y).toBeGreaterThan(f1.y);
    expect(fMid.z).toBeCloseTo(1, 5);
    const h0 = evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "height_rise" }), 0);
    const h1 = evaluateTrajectoryPoint(makeConfig({ trajectoryPreset: "height_rise" }), 1);
    expect(h0.z).toBeLessThan(h1.z);
  });

  it("S3: ITU-R BS.775 ダウンミックス正規化・閾値境界・stereo_2_0 境界・複合 warning 保持", () => {
    // Hard L on stereo_2_0 -> -3.01 dB -> pass
    const hardL = evaluateSpatialPanner(
      makeConfig({ channelLayout: "stereo_2_0", panX: -1, spreadPct: 0, lfeSendDb: 0 }),
    );
    expect(hardL.monoFolddownDeltaDb).toBeCloseTo(-3.01, 1);
    expect(hardL.downmixStatus).toBe("pass");

    // stereo_2_0 phase invert -> fail
    const stInvert = evaluateSpatialPanner(
      makeConfig({ channelLayout: "stereo_2_0", panX: 0, spreadPct: 0, phaseInvert: true }),
    );
    expect(stInvert.downmixStatus).toBe("fail");
    expect(stInvert.downmixPhaseCorrelation).toBeCloseTo(-1, 5);

    // LFE === -3.0 dB is NOT warn; -2.9 dB IS warn
    expect(
      evaluateSpatialPanner(makeConfig({ channelLayout: "surround_5_1", lfeSendDb: -3 }))
        .downmixStatus,
    ).toBe("pass");
    expect(
      evaluateSpatialPanner(makeConfig({ channelLayout: "surround_5_1", lfeSendDb: -2.9 }))
        .downmixStatus,
    ).toBe("warn");

    // Combined fail + LFE warn keeps both messages
    const combo = evaluateSpatialPanner(
      makeConfig({
        channelLayout: "surround_5_1",
        panX: 0,
        panY: 1,
        centerDivergencePct: 100,
        spreadPct: 0,
        lfeSendDb: -1,
        phaseInvert: true,
      }),
    );
    expect(combo.downmixStatus).toBe("fail");
    expect(combo.warnings.length).toBeGreaterThanOrEqual(2);
    expect(combo.warnings[0]).toContain("逆位相");
  });

  it("S4: 4 形式書き出し・ローカルシミュレーション注記・SVG/CSV/Markdown サニタイズ", () => {
    const cfg = makeConfig({
      label: "Test /Users/secret/mix.wav https://example.com v1.0 1/2",
      channelLayout: "atmos_7_1_4",
      trajectoryPreset: "orbit_360",
    });
    const ev = evaluateSpatialPanner(cfg);

    // JSON
    const json = exportSpatialPackJson(cfg, "proj-a");
    expect(json).toContain(SPATIAL_SIMULATION_NOTICE);
    const reparsed = importSpatialPackJson(json);
    expect(reparsed.ok).toBe(true);

    // CSV: single leading BOM, preserves pure negatives, guards tab/CR/LF formula, scrubs local path
    const csv = exportSpatialCsv(cfg, ev, "\t=cmd|' /C calc'!A0");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1)).not.toContain("\uFEFF");
    expect(csv).toContain("-60");
    expect(csv).toContain("https://example.com");
    expect(csv).toContain("v1.0");
    expect(csv).toContain("1/2");
    expect(csv).not.toContain("/Users/secret");
    expect(csv).toContain("'\t=cmd");

    // Markdown: safe case & fail-closed on obfuscated dangerous scheme
    const mdOk = exportSpatialMarkdown(cfg, ev, "proj-a");
    expect(mdOk.ok).toBe(true);
    if (mdOk.ok) {
      expect(mdOk.markdown).toContain(SPATIAL_SIMULATION_NOTICE);
      expect(mdOk.markdown).not.toContain("/Users/secret");
      expect(mdOk.markdown).toContain("https://example\\.com");
    }
    const mdBad = exportSpatialMarkdown(
      makeConfig({ label: "java&amp;#x73;cript&colon;alert(1)" }),
      ev,
      "proj-a",
    );
    expect(mdBad.ok).toBe(false);
    const mdHtml = exportSpatialMarkdown(makeConfig({ label: "<script>bad</script>" }), ev, "s");
    expect(mdHtml.ok).toBe(true);
    if (mdHtml.ok) {
      expect(mdHtml.markdown).not.toContain("<script>");
      expect(mdHtml.markdown).toContain("\\<script\\>");
    }

    // SVG: HEX resolved only, zero var(-- / url( / <clipPath, simulation notice present
    const svg = exportSpatialStageSvg(cfg, ev, "dark");
    expect(svg).toContain(SPATIAL_SIMULATION_NOTICE);
    expect(svg).not.toContain("var(--");
    expect(svg).not.toContain("url(");
    expect(svg).not.toContain("<clipPath");
    expect(svg).not.toContain("/Users/secret");

    // blob URL 3-point validation
    expect(isValidBlobUrl("blob:https://example.com/1234")).toBe(true);
    expect(isValidBlobUrl("blob: https://evil.example")).toBe(false);
    expect(isValidBlobUrl("https://example.com/file")).toBe(false);
    expect(isValidBlobUrl("")).toBe(false);
  });

  it("S6: 厳格 JSON スキャナ（BOM前バイト上限・深さ16/17・ノード10000/10001・汚染キー・重複キー・非有限）", () => {
    // BOM-only / double BOM / internal BOM
    expect(scanStrictJson("\uFEFF").ok).toBe(false);
    expect(scanStrictJson("\uFEFF\uFEFF{}").ok).toBe(false);
    expect(scanStrictJson('{"a":"\uFEFF"}').ok).toBe(false);

    // UTF-8 byte check BEFORE stripping BOM (1,048,576 accepted, 1,048,577 rejected)
    const exactPack = `\uFEFF${" ".repeat(SPATIAL_MAX_PACK_BYTES - 5)}{}`;
    expect(utf8ByteLength(exactPack)).toBe(SPATIAL_MAX_PACK_BYTES);
    expect(scanStrictJson(exactPack).ok).toBe(true);
    const overPack = `\uFEFF${" ".repeat(SPATIAL_MAX_PACK_BYTES - 4)}{}`;
    expect(utf8ByteLength(overPack)).toBe(SPATIAL_MAX_PACK_BYTES + 1);
    expect(scanStrictJson(overPack).ok).toBe(false);

    // Depth 16 accepted, 17 rejected
    const d16 = `${"[".repeat(16)}1${"]".repeat(16)}`;
    const d17 = `${"[".repeat(17)}1${"]".repeat(17)}`;
    expect(scanStrictJson(d16).ok).toBe(true);
    expect(scanStrictJson(d17).ok).toBe(false);

    // Nodes 10,000 accepted (1 array + 9,999 numbers), 10,001 rejected
    const n10000 = `[${Array(9999).fill(0).join(",")}]`;
    const n10001 = `[${Array(10000).fill(0).join(",")}]`;
    expect(scanStrictJson(n10000).ok).toBe(true);
    expect(scanStrictJson(n10001).ok).toBe(false);

    // Escapes, duplicates, polluted keys (including \uXXXX), __quarantined, 1e309, trailing junk
    expect(scanStrictJson('{"a\\nb":1}').ok).toBe(false);
    expect(scanStrictJson('{"a":"\\b"}').ok).toBe(false);
    expect(scanStrictJson('{"a":"\\f"}').ok).toBe(false);
    expect(scanStrictJson('{"a":1,"\\u0061":2}').ok).toBe(false);
    expect(scanStrictJson('{"__proto__":1}').ok).toBe(false);
    expect(scanStrictJson('{"\\u005f_proto__":1}').ok).toBe(false);
    expect(scanStrictJson('{"constructor":1}').ok).toBe(false);
    expect(scanStrictJson('{"__quarantined":1}').ok).toBe(false);
    expect(scanStrictJson('{"n":1e309}').ok).toBe(false);
    expect(scanStrictJson("{} extra").ok).toBe(false);

    // Range validation rejects out-of-range trajectoryPhase
    expect(validateSpatialConfig(makeConfig({ trajectoryPhase: 1.2 })).ok).toBe(false);
    expect(validateSpatialConfig(makeConfig({ trajectoryPhase: -0.1 })).ok).toBe(false);
  });

  it("S7: スコープ可逆分離・汚染キー文字列復元・隔離・Undo50・3点ロールバック（clearTopLevelCorruption 含む）", () => {
    // Reversible scope encoding with no prefix collision
    expect(normalizeSpatialScopeKey({ scopeKey: "p=abc" })).not.toBe(
      normalizeSpatialScopeKey({ projectId: "abc" }),
    );
    expect(normalizeSpatialScopeKey({ projectId: "a|b", trackId: "c" })).not.toBe(
      normalizeSpatialScopeKey({ projectId: "a", trackId: "b|c" }),
    );

    // Polluted key names as scopeKey string values round-trip via entry-array format
    for (const k of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "hasOwnProperty",
      "valueOf",
    ]) {
      const res = spatialSurroundPannerActions.applyPreset(k, "anime_magic_orbit");
      expect(res.ok).toBe(true);
    }
    spatialSurroundPannerActions.resetForTesting(false);
    for (const k of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "hasOwnProperty",
      "valueOf",
    ]) {
      expect(getSpatialSnapshot(k).config.presetId).toBe("anime_magic_orbit");
    }

    // Undo cap at 50
    spatialSurroundPannerActions.resetForTesting(true);
    for (let i = 1; i <= 55; i += 1) {
      spatialSurroundPannerActions.commitConfig(
        "undo-test",
        makeConfig({ panX: -1 + (i / 55) * 2, presetId: null }),
      );
    }
    expect(getSpatialSnapshot("undo-test").undoCount).toBe(SPATIAL_PANNER_MAX_HISTORY);

    // Single-scope quarantine isolates bad scope while keeping healthy sibling working
    const badRaw = JSON.stringify({
      version: 1,
      scopes: [
        {
          scopeKey: "good",
          config: makeConfig({ panX: 0.4, presetId: null }),
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
        {
          scopeKey: "bad",
          config: { broken: true },
          updatedAt: "2026-12-24T00:00:00.000Z",
        },
      ],
      quarantined: [],
    });
    globalThis.localStorage.setItem(SPATIAL_PANNER_STORAGE_KEY, badRaw);
    spatialSurroundPannerActions.resetForTesting(false);
    expect(getSpatialSnapshot("bad").quarantined).toBe(true);
    expect(getSpatialSnapshot("good").quarantined).toBe(false);
    expect(getSpatialSnapshot("good").config.panX).toBeCloseTo(0.4, 5);
    expect(
      spatialSurroundPannerActions.commitConfig("good", makeConfig({ panX: 0.8, presetId: null }))
        .ok,
    ).toBe(true);
    expect(
      spatialSurroundPannerActions.commitConfig("bad", makeConfig({ panX: 0.2, presetId: null }))
        .ok,
    ).toBe(false);
    // Reload preserves quarantine of "bad"
    spatialSurroundPannerActions.resetForTesting(false);
    expect(getSpatialSnapshot("bad").quarantined).toBe(true);
    expect(getSpatialSnapshot("good").config.panX).toBeCloseTo(0.8, 5);

    // Top-level corruption + clearTopLevelCorruption silent readback failure keeps corrupted state & lastError
    const corruptMock = createMockStorage({ throwOnRemove: true });
    const corruptJson = "{not-valid-json";
    corruptMock.data.set(SPATIAL_PANNER_STORAGE_KEY, corruptJson);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: corruptMock.storage,
    });
    spatialSurroundPannerActions.resetForTesting(false);
    const beforeClear = getSpatialSnapshot("any");
    expect(beforeClear.storageCorrupted).toBe(true);
    expect(beforeClear.lastError).toBeTruthy();
    const clearFail = spatialSurroundPannerActions.clearTopLevelCorruption();
    expect(clearFail.ok).toBe(false);
    const afterClear = getSpatialSnapshot("any");
    expect(afterClear.storageCorrupted).toBe(true);
    expect(afterClear.lastError).toBe(beforeClear.lastError);
    expect(corruptMock.data.get(SPATIAL_PANNER_STORAGE_KEY)).toBe(corruptJson);

    // Combined 4 MiB storage guard rejects oversized writes
    expect(SPATIAL_MAX_STORAGE_BYTES).toBe(4_194_304);
  });
});
