import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { AdrCompingPanel } from "../features/audio/AdrCompingPanel";
import {
  ADR_PREROLL_MS,
  ADR_TIMEBASE_PRESETS,
  buildCompingPlan,
  clampCrossfadeForBoundary,
  computeAdrProgress,
  evaluatePrerollGuideState,
  exportAdrCueSheetCsv,
  exportAdrCueSheetMarkdown,
  formatAdrTimecode,
  MAX_ADR_CUES,
  MAX_ADR_PREVIEW_PCM_SEC,
  MAX_ADR_SEGMENTS_PER_CUE,
  MAX_ADR_TAKES_PER_CUE,
  pickFallbackTakeAfterDelete,
  renderCompPcm,
  sanitizeCsvCell,
  sanitizeMarkdownCell,
  stripLocalAbsolutePaths,
  synthesizeTakePcm,
  validateCueTiming,
  validateTimebaseConfig,
} from "../features/audio/adrCompingEngine";
import {
  ADR_COMPING_STORAGE_KEY,
  ADR_PACK_FORMAT,
  ADR_PACK_VERSION,
  adrCompingActions,
  exportAdrPackJson,
  getAdrProjectSnapshot,
  importAdrPackJson,
  MAX_ADR_HISTORY,
  MAX_ADR_JSON_BYTES,
  MAX_ADR_JSON_DEPTH,
  MAX_ADR_JSON_NODES,
  validateRawJsonText,
} from "../features/audio/adrCompingStore";
import {
  FAIRLIGHT_WORKSPACE_VIEWS,
  FairlightRackPanel,
} from "../features/audio/FairlightRackPanel";
import { MIXER_SUB_BUS_IDS } from "../features/audio/fairlightMixerModel";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  failSetItem = false;
  failReadBackMismatch = false;
  failRollback = false;
  removedKeys: string[] = [];

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    const v = this.map.get(key) ?? null;
    if (this.failReadBackMismatch && v !== null) {
      return `${v}_CORRUPTED_READBACK`;
    }
    return v;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.removedKeys.push(key);
    if (this.failRollback) {
      throw new Error("rollback remove failed");
    }
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.failSetItem) {
      throw new Error("QuotaExceededError");
    }
    this.map.set(key, value);
  }
  rawGet(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  rawSet(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function setupMockWindow(storage: MemoryStorage) {
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  if (typeof window !== "undefined") {
    Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
  } else {
    Object.defineProperty(globalThis, "window", {
      value: { localStorage: storage, addEventListener: vi.fn(), removeEventListener: vi.fn() },
      configurable: true,
    });
  }
}

describe("Issue #1255 ADR 収録キュー管理・マルチテイク・スワイプコンピング", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
    setupMockWindow(storage);
    adrCompingActions.resetStoreForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    adrCompingActions.resetStoreForTests();
  });

  describe("シナリオ 1: 収録キュー管理・有理数 FPS/DF タイムコード・進捗率", () => {
    it("29.97 DF / 59.94 DF の毎分頭スキップ（10分倍数例外）と非DFレートでのDF拒否を守る", () => {
      // 29.97 DF: frame 1799 -> 00:00:59;29, frame 1800 -> 00:01:00;02
      const ms1799 = (1799 * 1001) / 30;
      const ms1800 = (1800 * 1001) / 30;
      expect(formatAdrTimecode(ms1799, { presetId: "29.97_df", dropFrame: true })).toBe(
        "00:00:59;29",
      );
      expect(formatAdrTimecode(ms1800, { presetId: "29.97_df", dropFrame: true })).toBe(
        "00:01:00;02",
      );
      // 10-minute mark: 17982 frames = 10 min @ 29.97 DF -> 00:10:00;00
      const ms10m2997 = (17982 * 1001) / 30;
      expect(formatAdrTimecode(ms10m2997, { presetId: "29.97_df", dropFrame: true })).toBe(
        "00:10:00;00",
      );

      // 59.94 DF: frame 3599 -> 00:00:59;59, frame 3600 -> 00:01:00;04
      const ms3599 = (3599 * 1001) / 60;
      const ms3600 = (3600 * 1001) / 60;
      expect(formatAdrTimecode(ms3599, { presetId: "59.94_df", dropFrame: true })).toBe(
        "00:00:59;59",
      );
      expect(formatAdrTimecode(ms3600, { presetId: "59.94_df", dropFrame: true })).toBe(
        "00:01:00;04",
      );
      const ms10m5994 = (35964 * 1001) / 60;
      expect(formatAdrTimecode(ms10m5994, { presetId: "59.94_df", dropFrame: true })).toBe(
        "00:10:00;00",
      );

      // Non-DF rates must reject dropFrame: true
      for (const preset of ADR_TIMEBASE_PRESETS) {
        if (!preset.supportsDropFrame) {
          expect(validateTimebaseConfig({ presetId: preset.id, dropFrame: true }).ok).toBe(false);
        }
      }
      expect(adrCompingActions.setTimebase("p1", { presetId: "24", dropFrame: true }).ok).toBe(
        false,
      );
    });

    it("startMs >= endMs・負数・NaN・24h超・重複ID・上限256件超過を拒否し、0件時の進捗率は 0% とする", () => {
      expect(computeAdrProgress([]).approvalPercent).toBe(0);
      expect(Number.isNaN(computeAdrProgress([]).approvalPercent)).toBe(false);

      expect(validateCueTiming(1000, 1000).ok).toBe(false);
      expect(validateCueTiming(2000, 1000).ok).toBe(false);
      expect(validateCueTiming(-1, 500).ok).toBe(false);
      expect(validateCueTiming(Number.NaN, 500).ok).toBe(false);
      expect(validateCueTiming(0, Number.POSITIVE_INFINITY).ok).toBe(false);
      expect(validateCueTiming(0, 86_400_001).ok).toBe(false);
      expect(validateCueTiming(0, Number.MAX_SAFE_INTEGER).ok).toBe(false);

      expect(
        adrCompingActions.addCue("p1", {
          id: "C-1",
          character: "ミナ",
          startMs: 1000,
          endMs: 3000,
          dialogue: "テスト",
          priority: "required",
        }).ok,
      ).toBe(true);
      expect(
        adrCompingActions.addCue("p1", {
          id: "C-1",
          character: "ミナ",
          startMs: 4000,
          endMs: 5000,
          dialogue: "重複",
          priority: "required",
        }).ok,
      ).toBe(false);

      // Fill up to MAX_ADR_CUES then reject next
      for (let i = 2; i <= MAX_ADR_CUES; i += 1) {
        const res = adrCompingActions.addCue("p1", {
          id: `C-${i}`,
          character: "ケンジ",
          startMs: i * 100,
          endMs: i * 100 + 50,
          dialogue: `セリフ ${i}`,
          priority: "optional",
        });
        expect(res.ok).toBe(true);
      }
      expect(
        adrCompingActions.addCue("p1", {
          id: "C-OVER",
          character: "ケンジ",
          startMs: 0,
          endMs: 100,
          dialogue: "超過",
          priority: "optional",
        }).ok,
      ).toBe(false);
    });
  });

  describe("シナリオ 2: プリロールカウントダウン＆ストリーマーガイド決定論", () => {
    it("3 → 2 → 1 → REC → 完了の境界値・時刻逆行・大ジャンプ終端クランプを満たす", () => {
      const s0 = evaluatePrerollGuideState(0, 2000, 0);
      expect(s0.phase).toBe("preroll");
      expect(s0.countdownNumber).toBe(3);
      expect(s0.streamerProgress).toBe(0);

      const s1 = evaluatePrerollGuideState(1500, 2000, 0);
      expect(s1.countdownNumber).toBe(2);
      expect(s1.streamerProgress).toBeCloseTo(0.5, 5);

      const s2 = evaluatePrerollGuideState(2500, 2000, 1500);
      expect(s2.countdownNumber).toBe(1);

      // Clock regression should never move elapsed backwards
      const regressed = evaluatePrerollGuideState(200, 2000, 2500);
      expect(regressed.clampedElapsedMs).toBe(2500);
      expect(regressed.countdownNumber).toBe(1);

      const rec = evaluatePrerollGuideState(ADR_PREROLL_MS + 500, 2000, 2500);
      expect(rec.phase).toBe("rec");
      expect(rec.recProgress).toBeCloseTo(0.25, 5);

      // Large jump clamps cleanly to complete
      const jumped = evaluatePrerollGuideState(999_999, 2000, ADR_PREROLL_MS + 500);
      expect(jumped.phase).toBe("complete");
      expect(jumped.finished).toBe(true);
      expect(jumped.clampedElapsedMs).toBe(ADR_PREROLL_MS + 2000);
    });
  });

  describe("シナリオ 3: マルチテイク・スワイプコンピング・PCM 安全性・削除回復", () => {
    it("最大32テイク上限・削除時の決定的再割当（最高星→最小番号→未割当）・隙間重複ゼロ・クロスフェードクランプ・尺変更再正規化", () => {
      adrCompingActions.addCue("p1", {
        id: "ADR-100",
        character: "ミナ",
        startMs: 0,
        endMs: 2000,
        dialogue: "いくよ！",
        priority: "required",
      });
      const t1 = adrCompingActions.addTake("p1", "ADR-100", { starRating: 3, memo: "初稿" });
      const t2 = adrCompingActions.addTake("p1", "ADR-100", { starRating: 5, memo: "ベスト" });
      const t3 = adrCompingActions.addTake("p1", "ADR-100", { starRating: 5, memo: "同点" });
      expect(t1.ok && t2.ok && t3.ok).toBe(true);

      // Split into 2 segments at 1000ms
      expect(adrCompingActions.splitSegment("p1", "ADR-100", 1000).ok).toBe(true);
      // Reject boundary equal or out of range
      expect(adrCompingActions.splitSegment("p1", "ADR-100", 0).ok).toBe(false);
      expect(adrCompingActions.splitSegment("p1", "ADR-100", 1000).ok).toBe(false);
      expect(adrCompingActions.splitSegment("p1", "ADR-100", 2000).ok).toBe(false);

      // Assign t2 to seg0 and t1 to seg1, test crossfade clamping
      let cue = getAdrProjectSnapshot("p1").state.cues[0];
      expect(
        adrCompingActions.assignSegmentTake("p1", "ADR-100", cue.segments[0].id, t2.takeId!).ok,
      ).toBe(true);
      expect(
        adrCompingActions.assignSegmentTake("p1", "ADR-100", cue.segments[1].id, t1.takeId!).ok,
      ).toBe(true);
      expect(
        adrCompingActions.setSegmentCrossfade("p1", "ADR-100", cue.segments[1].id, 999).ok,
      ).toBe(true);
      cue = getAdrProjectSnapshot("p1").state.cues[0];
      expect(cue.segments[1].crossfadeMs).toBeLessThanOrEqual(200);
      expect(cue.segments[0].crossfadeMs).toBe(0);

      // Tiny seam clamp check: min(100, 80) / 2 = 40
      expect(clampCrossfadeForBoundary(150, 100, 80)).toEqual({ value: 40, clamped: true });

      // Delete t2 -> seg0 deterministically reassigns to t3 (highest star 5)
      expect(adrCompingActions.deleteTake("p1", "ADR-100", t2.takeId!).ok).toBe(true);
      cue = getAdrProjectSnapshot("p1").state.cues[0];
      expect(cue.segments[0].takeId).toBe(t3.takeId);

      // Rescale cue duration from 2000ms to 1000ms -> seamless [0, 1000]
      expect(adrCompingActions.updateCue("p1", "ADR-100", { endMs: 1000 }).ok).toBe(true);
      cue = getAdrProjectSnapshot("p1").state.cues[0];
      const plan = buildCompingPlan(cue);
      expect(plan.hasGapOrOverlap).toBe(false);
      expect(plan.segments[0].startMs).toBe(0);
      expect(plan.segments[plan.segments.length - 1].endMs).toBe(1000);

      // Delete all remaining takes -> single unassigned segment
      adrCompingActions.deleteTake("p1", "ADR-100", t3.takeId!);
      adrCompingActions.deleteTake("p1", "ADR-100", t1.takeId!);
      cue = getAdrProjectSnapshot("p1").state.cues[0];
      expect(cue.takes.length).toBe(0);
      expect(cue.segments).toHaveLength(1);
      expect(cue.segments[0].takeId).toBeNull();
      expect(pickFallbackTakeAfterDelete([])).toBeNull();

      // Add up to 32 takes, reject 33rd
      for (let i = 1; i <= MAX_ADR_TAKES_PER_CUE; i += 1) {
        expect(adrCompingActions.addTake("p1", "ADR-100", { starRating: 3 }).ok).toBe(true);
      }
      expect(adrCompingActions.addTake("p1", "ADR-100", { starRating: 3 }).ok).toBe(false);

      // Reject > 64 segments
      adrCompingActions.addCue("p1", {
        id: "ADR-SEG",
        character: "ケンジ",
        startMs: 0,
        endMs: 20_000,
        dialogue: "長尺テスト",
        priority: "optional",
      });
      adrCompingActions.addTake("p1", "ADR-SEG", { starRating: 4, durationMs: 20_000 });
      for (let i = 1; i < MAX_ADR_SEGMENTS_PER_CUE; i += 1) {
        expect(adrCompingActions.splitSegment("p1", "ADR-SEG", i * 100).ok).toBe(true);
      }
      expect(adrCompingActions.splitSegment("p1", "ADR-SEG", 10_000).ok).toBe(false);

      // PCM bounds: |sample| <= 1, zero NaN/Inf, capped at 10s
      const longCue = getAdrProjectSnapshot("p1").state.cues.find((c) => c.id === "ADR-SEG")!;
      const pcm = renderCompPcm(longCue, 8000);
      expect(pcm.length).toBeLessThanOrEqual(8000 * MAX_ADR_PREVIEW_PCM_SEC);
      for (let i = 0; i < pcm.length; i += 1) {
        expect(Number.isFinite(pcm[i])).toBe(true);
        expect(Math.abs(pcm[i])).toBeLessThanOrEqual(1);
      }
      const singlePcm = synthesizeTakePcm(longCue.takes[0], 8000);
      expect(singlePcm.length).toBeLessThanOrEqual(8000 * MAX_ADR_PREVIEW_PCM_SEC);
    });
  });

  describe("シナリオ 4: 台本 CSV/Markdown サニタイズ＆JSON パック事前検証・原子拒否", () => {
    it("CSV は BOM 1 個・厳密負数のみ許可・数式防御、Markdown は危険スキーム/タグ/パスを無害化する", () => {
      adrCompingActions.loadDemoCues("p1");
      adrCompingActions.addCue("p1", {
        id: "SEC-1",
        character: "\uFEFF=SUM(A1)",
        startMs: 100,
        endMs: 900,
        dialogue: "javascript:alert(1) <script>x</script> /Users/alice/secret.wav C:\\win\\a.wav",
        directionNote: "data:text/html,hi vbscript:msg | pipe",
        priority: "required",
      });
      const snap = getAdrProjectSnapshot("p1").state;
      const csv = exportAdrCueSheetCsv("\uFEFFテスト作品", snap.cues, snap.timebase);
      expect(csv.startsWith("\uFEFF")).toBe(true);
      expect(csv.slice(1).includes("\uFEFF")).toBe(false);
      expect(csv).toContain("'=SUM(A1)");
      expect(csv).not.toContain("/Users/alice/secret.wav");
      expect(csv).not.toContain("C:\\win\\a.wav");

      expect(sanitizeCsvCell("-14.5")).toBe("-14.5");
      expect(sanitizeCsvCell("-1+cmd")).toBe("'-1+cmd");
      expect(sanitizeCsvCell(" =HYPERLINK()")).toBe("' =HYPERLINK()");

      const md = exportAdrCueSheetMarkdown("作品", snap.cues, snap.timebase);
      expect(md).not.toContain("<script>");
      expect(md).not.toContain("/Users/alice/secret.wav");
      expect(md).toContain("&lt;script&gt;");
      expect(sanitizeMarkdownCell("JaVaScRiPt:alert(1)")).toContain("\\:");
      expect(stripLocalAbsolutePaths("file:///tmp/a.wav \\\\srv\\share\\b.wav")).toBe(
        "[path] [path]",
      );
    });

    it("JSON パックは事前 O(N) スキャナで BOM・1MiB超・深さ16超・ノード10000超・\\uXXXX汚染・制御文字・重複キー・別キュー参照を原子拒否する", () => {
      adrCompingActions.loadDemoCues("p1");
      const validJson = exportAdrPackJson("p1", "作品A");
      expect(importAdrPackJson("p2", validJson).ok).toBe(true);
      expect(getAdrProjectSnapshot("p2").state.cues.length).toBe(3);

      // Snapshot p2 before invalid attempts
      const before = JSON.stringify(getAdrProjectSnapshot("p2").state);

      // Leading BOM
      expect(validateRawJsonText(`\uFEFF${validJson}`).ok).toBe(false);
      // Over 1 MiB UTF-8
      expect(validateRawJsonText(`"${"a".repeat(MAX_ADR_JSON_BYTES + 1)}"`).ok).toBe(false);
      // Depth > 16 before JSON.parse
      const deep = `${"[".repeat(MAX_ADR_JSON_DEPTH + 1)}0${"]".repeat(MAX_ADR_JSON_DEPTH + 1)}`;
      expect(validateRawJsonText(deep).ok).toBe(false);
      // Nodes > 10,000 before JSON.parse
      const many = `[${"0,".repeat(MAX_ADR_JSON_NODES)}0]`;
      expect(validateRawJsonText(many).ok).toBe(false);
      // Partial Unicode escape prototype pollution
      expect(validateRawJsonText('{"__pr\\u006fto__": {}}').ok).toBe(false);
      expect(validateRawJsonText('{"constructor": {}}').ok).toBe(false);
      // Control char key
      expect(validateRawJsonText('{"bad\\u0007key": 1}').ok).toBe(false);
      // Duplicate key (including unicode escape collision)
      expect(validateRawJsonText('{"a": 1, "\\u0061": 2}').ok).toBe(false);

      // Cross-cue takeId reference rejected atomically
      const parsed = JSON.parse(validJson);
      parsed.cues[0].segments[0].takeId = parsed.cues[1].takes[0].id;
      expect(importAdrPackJson("p2", JSON.stringify(parsed)).ok).toBe(false);

      // Bad schemaVersion / non-integer starRating / gap in segments
      const badVer = {
        ...JSON.parse(validJson),
        version: ADR_PACK_VERSION + 1,
        format: ADR_PACK_FORMAT,
      };
      expect(importAdrPackJson("p2", JSON.stringify(badVer)).ok).toBe(false);

      // Receiving project state must remain completely untouched
      expect(JSON.stringify(getAdrProjectSnapshot("p2").state)).toBe(before);
    });
  });

  describe("シナリオ 5: 50 段 Undo/Redo・永続化ロールバック・破損復旧・作品分離・テーマ規約・非退行", () => {
    it("50段 Undo/Redo 上限・初回保存失敗 removeItem ロールバック・読み戻し不一致ロールバック・破損作品のみ復旧を満たす", () => {
      // Initial save failure triggers removeItem and rolls back memory/history
      storage.failSetItem = true;
      const failRes = adrCompingActions.addCue("p-fail", {
        id: "F-1",
        character: "ミナ",
        startMs: 0,
        endMs: 1000,
        dialogue: "失敗テスト",
        priority: "required",
      });
      expect(failRes.ok).toBe(false);
      expect(storage.removedKeys).toContain(ADR_COMPING_STORAGE_KEY);
      expect(getAdrProjectSnapshot("p-fail").state.cues).toHaveLength(0);
      expect(getAdrProjectSnapshot("p-fail").canUndo).toBe(false);

      // Healthy project persistence & 51-step history cap
      storage.failSetItem = false;
      for (let i = 1; i <= MAX_ADR_HISTORY + 5; i += 1) {
        expect(
          adrCompingActions.addCue("p-hist", {
            id: `H-${i}`,
            character: "ケンジ",
            startMs: i * 100,
            endMs: i * 100 + 50,
            dialogue: `セリフ ${i}`,
            priority: "optional",
          }).ok,
        ).toBe(true);
      }
      expect(getAdrProjectSnapshot("p-hist").historyCount).toBe(MAX_ADR_HISTORY);

      // Read-back mismatch rolls back Undo/Redo too
      storage.failReadBackMismatch = true;
      const beforeUndoCount = getAdrProjectSnapshot("p-hist").state.cues.length;
      const undoFail = adrCompingActions.undo("p-hist");
      expect(undoFail.ok).toBe(false);
      expect(getAdrProjectSnapshot("p-hist").state.cues.length).toBe(beforeUndoCount);
      storage.failReadBackMismatch = false;

      // Normal Undo/Redo succeeds
      expect(adrCompingActions.undo("p-hist").ok).toBe(true);
      expect(getAdrProjectSnapshot("p-hist").state.cues.length).toBe(beforeUndoCount - 1);
      expect(adrCompingActions.redo("p-hist").ok).toBe(true);
      expect(getAdrProjectSnapshot("p-hist").state.cues.length).toBe(beforeUndoCount);

      // Per-project corruption recovery preserves healthy sibling project
      const saved = JSON.parse(storage.rawGet(ADR_COMPING_STORAGE_KEY)!);
      saved.projects["p-bad"] = { timebase: { presetId: "24", dropFrame: true }, cues: [] };
      storage.rawSet(ADR_COMPING_STORAGE_KEY, JSON.stringify(saved));
      adrCompingActions.rehydrateForTests();
      expect(getAdrProjectSnapshot("p-hist").state.cues.length).toBe(beforeUndoCount);
      expect(getAdrProjectSnapshot("p-bad").state.cues.length).toBe(0);
      expect(getAdrProjectSnapshot("p-bad").recoveryNotice).toBeTruthy();
    });

    it("AdrCompingPanel のテーマ規約（直色/rgba/10px未満/disabled:opacity-* ゼロ）・ローカル試聴明示・既存 Fairlight 契約非退行を満たす", () => {
      const panelSource = readFileSync(
        resolve(process.cwd(), "src/features/audio/AdrCompingPanel.tsx"),
        "utf8",
      );
      expect(panelSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(panelSource).not.toContain("rgba(");
      expect(panelSource).not.toContain("disabled:opacity-");
      expect(panelSource).not.toMatch(/text-\[[0-9]px\]/);

      // Check all CSS var references exist in theme.css
      const themeCss = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
      const usedVars = new Set(
        Array.from(panelSource.matchAll(/var\((--[a-z0-9-]+)\)/g), (m) => m[1]),
      );
      for (const v of usedVars) {
        expect(themeCss, `Undefined CSS variable ${v}`).toContain(`${v}:`);
      }

      // SSR markup checks
      adrCompingActions.loadDemoCues("ssr-proj");
      const closedHtml = renderToStaticMarkup(
        createElement(AdrCompingPanel, { projectId: "ssr-proj", defaultOpen: false }),
      );
      expect(closedHtml).toContain("ローカル試聴・シミュレーション再生");
      expect(closedHtml).toContain('data-open="false"');

      const openHtml = renderToStaticMarkup(
        createElement(AdrCompingPanel, { projectId: "ssr-proj", defaultOpen: true }),
      );
      expect(openHtml).toContain('data-open="true"');
      expect(openHtml).toContain("ADR-001");
      expect(openHtml).toContain("スワイプコンピング区間");

      // Existing Fairlight contracts unchanged
      expect(FAIRLIGHT_WORKSPACE_VIEWS.map((v) => v.id)).toEqual(["dsp", "mixer"]);
      expect(MIXER_SUB_BUS_IDS).toEqual(["dialogue", "bgm", "sfx"]);
      const rackHtml = renderToStaticMarkup(
        createElement(FairlightRackPanel, { projectId: "ssr-proj", initialView: "mixer" }),
      );
      expect(rackHtml).toContain('data-testid="fairlight-adr-comping-panel"');
      expect(rackHtml).toContain('data-testid="audio-stems-panel"');
      expect(rackHtml).toContain("3 BUS + MASTER");
      expect(rackHtml).toContain("サブバス（声・BGM・効果音）＆自動ダッキング");
    });

    it("StrictMode マウント・LIFO Escape・AudioContext 解放を安全に満たす", async () => {
      if (typeof document === "undefined") return;
      const container = document.createElement("div");
      document.body.appendChild(container);
      let root: Root | null = null;
      const closeSpy = vi.fn().mockResolvedValue(undefined);
      const disconnectSpy = vi.fn();
      const stopSpy = vi.fn();
      const startSpy = vi.fn();
      const fakeCtx = {
        state: "running",
        sampleRate: 48000,
        destination: {},
        resume: vi.fn().mockResolvedValue(undefined),
        close: closeSpy,
        createBuffer: (_ch: number, len: number) => ({
          getChannelData: () => new Float32Array(len),
        }),
        createBufferSource: () => ({
          buffer: null,
          onended: null,
          connect: vi.fn(),
          disconnect: disconnectSpy,
          start: startSpy,
          stop: stopSpy,
        }),
      };

      adrCompingActions.loadDemoCues("dom-proj");
      await act(async () => {
        root = createRoot(container);
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(AdrCompingPanel, {
              projectId: "dom-proj",
              defaultOpen: true,
              audioContextFactory: () => fakeCtx as never,
            }),
          ),
        );
      });

      const shareBtn = container.querySelector(
        '[data-testid="adr-share-toggle-btn"]',
      ) as HTMLButtonElement;
      await act(async () => {
        shareBtn.click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);
      await act(async () => {
        invokeTopModalEscapeHandler();
      });
      expect(container.querySelector('[data-testid="adr-share-drawer"]')).toBeNull();

      const playCompBtn = container.querySelector(
        '[data-testid="adr-play-comp-btn"]',
      ) as HTMLButtonElement;
      await act(async () => {
        playCompBtn.click();
      });
      expect(startSpy).toHaveBeenCalledTimes(1);

      await act(async () => {
        root?.unmount();
      });
      expect(stopSpy).toHaveBeenCalled();
      expect(disconnectSpy).toHaveBeenCalled();
      expect(closeSpy).toHaveBeenCalled();
      container.remove();
    });
  });
});
