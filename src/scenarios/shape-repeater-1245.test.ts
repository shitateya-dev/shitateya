import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { EffectsInspectorTab } from "../features/timeline/EffectsInspectorTab";
import { ShapeRepeaterPanel, ShapeRepeaterSection } from "../features/timeline/ShapeRepeaterPanel";
import {
  BUILTIN_SHAPE_REPEATER_PRESETS,
  buildShapeRepeaterCsv,
  buildShapeRepeaterMarkdown,
  buildShapeRepeaterSvg,
  computeBpmPulseMultiplier,
  DEFAULT_SHAPE_REPEATER_CONFIG,
  evaluateInstanceProgress,
  evaluateShapeRepeaterAtTime,
  exportShapeRepeaterPngBlob,
  getOnceTotalDurationSec,
  normalizeHexColorInput,
  normalizeShapeRepeaterConfig,
  renderShapeRepeaterToCanvas,
  sanitizeCsvTextCell,
  sanitizeExportFilename,
  sanitizeMarkdownCell,
  stripLocalPaths,
  validateGeneratedSvg,
  validateStrictShapeRepeaterConfig,
} from "../features/timeline/shapeRepeaterEngine";
import {
  getShapeRepeaterStorageKey,
  getShapeRepeaterStoreView,
  MAX_CUSTOM_SHAPE_PRESETS,
  MAX_SHAPE_REPEATER_HISTORY,
  MAX_SHAPE_REPEATER_JSON_DEPTH,
  MAX_SHAPE_REPEATER_JSON_NODES,
  MAX_SHAPE_REPEATER_PACK_BYTES,
  SHAPE_REPEATER_PACK_SCHEMA,
  SHAPE_REPEATER_PACK_VERSION,
  shapeRepeaterStoreActions,
  validateStrictJsonText,
} from "../features/timeline/shapeRepeaterStore";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  public failNextSet = false;
  public corruptNextReadbackAfterSet = false;
  public failRollback = false;
  private justWrote = false;

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.corruptNextReadbackAfterSet && this.justWrote) {
      this.corruptNextReadbackAfterSet = false;
      this.justWrote = false;
      return '{"corrupted":true}';
    }
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    if (this.failRollback) {
      throw new Error("rollback remove failed");
    }
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.failNextSet) {
      this.failNextSet = false;
      this.justWrote = false;
      throw new Error("quota exceeded");
    }
    this.justWrote = true;
    this.map.set(key, value);
  }
  resetJustWrote(): void {
    this.justWrote = false;
  }
  rawGet(key: string): string | null {
    return this.map.get(key) ?? null;
  }
}

function createMinimalStudioStub(projectId = "proj-1245"): StudioStateController {
  return {
    project: {
      id: projectId,
      name: "Test Project",
      canvas: { width: 1920, height: 1080 },
    },
    timeline: {
      projectId,
      width: 1920,
      height: 1080,
      fps: 30,
      totalDurationMs: 5000,
      tracks: [],
    },
    playheadMs: 0,
    selectedTrackId: null,
    selectedClipId: null,
    setPlayheadMs: vi.fn(),
    addClipEffect: vi.fn(),
    removeClipEffect: vi.fn(),
    upsertClipKeyframe: vi.fn(),
    removeClipKeyframe: vi.fn(),
  } as unknown as StudioStateController;
}

let mockStorage: MemoryStorage;

beforeEach(() => {
  mockStorage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  shapeRepeaterStoreActions.resetAllForTest();
});

afterEach(() => {
  shapeRepeaterStoreActions.resetAllForTest();
});

describe("Issue #1245: モーショングラフィックス図形リピーター＆配列クローナー生成スタジオ", () => {
  it("S1: 基本図形 6 種・配列 4 種・複利乗算スケール・極端値正規化・不可視警告・#RGB 展開が一貫して動作する", () => {
    const shapes = ["circle", "rounded_rect", "polygon", "star", "capsule", "radial_line"] as const;
    const layouts = ["linear", "radial", "grid", "spiral"] as const;

    for (const shape of shapes) {
      for (const layout of layouts) {
        const res = evaluateShapeRepeaterAtTime(
          { ...DEFAULT_SHAPE_REPEATER_CONFIG, shape, layout, copies: 16 },
          1.25,
        );
        expect(res.instances).toHaveLength(16);
        for (const inst of res.instances) {
          expect(Number.isFinite(inst.x)).toBe(true);
          expect(Number.isFinite(inst.y)).toBe(true);
          expect(Number.isFinite(inst.scale)).toBe(true);
          expect(Number.isFinite(inst.rotationDeg)).toBe(true);
          expect(Number.isFinite(inst.opacity)).toBe(true);
          expect(inst.opacity).toBeGreaterThanOrEqual(0);
          expect(inst.opacity).toBeLessThanOrEqual(1);
          expect(Object.is(inst.x, -0)).toBe(false);
          expect(Object.is(inst.y, -0)).toBe(false);
        }
        const svg = buildShapeRepeaterSvg(
          { ...DEFAULT_SHAPE_REPEATER_CONFIG, shape, layout, copies: 8 },
          1.25,
        );
        expect(validateGeneratedSvg(svg).ok).toBe(true);
      }
    }

    // 作品切替時の破損 localStorage 復旧エラー通知
    mockStorage.setItem(getShapeRepeaterStorageKey("proj-corrupt"), "{broken-json");
    expect(getShapeRepeaterStoreView("proj-corrupt").storageError).toBeTruthy();

    // 周期境界 t=0 と t=durationSec のスケール連続性（delayMs=0, loop, bpmSync=false）
    const loopCfg = {
      ...DEFAULT_SHAPE_REPEATER_CONFIG,
      layout: "linear" as const,
      copies: 2,
      delayMs: 0,
      durationSec: 2,
      loopMode: "loop" as const,
      bpmSyncEnabled: false,
    };
    const atStart = evaluateShapeRepeaterAtTime(loopCfg, 0);
    const atEnd = evaluateShapeRepeaterAtTime(loopCfg, 2);
    const atNear = evaluateShapeRepeaterAtTime(loopCfg, 0.01);
    expect(atStart.instances[0].scale).toBeCloseTo(1, 3);
    expect(atEnd.instances[0].scale).toBeCloseTo(1, 3);
    expect(Math.abs(atNear.instances[0].scale - atStart.instances[0].scale)).toBeLessThan(0.05);

    // 複利乗算スケール検証（time=0, delay=0, loop, bpmSync=false で animScaleFactor=1）
    const scaleRes = evaluateShapeRepeaterAtTime(
      {
        ...DEFAULT_SHAPE_REPEATER_CONFIG,
        layout: "linear",
        copies: 4,
        scaleStepPct: 80,
        delayMs: 0,
        bpmSyncEnabled: false,
      },
      0,
    );
    expect(scaleRes.instances[0].scale).toBeCloseTo(1, 3);
    expect(scaleRes.instances[1].scale).toBeCloseTo(0.8, 3);
    expect(scaleRes.instances[2].scale).toBeCloseTo(0.64, 3);
    expect(scaleRes.instances[3].scale).toBeCloseTo(0.512, 3);

    // 放射リングは 360° 重複しない（i=0 と最終要素が異なる角度）
    const radialRes = evaluateShapeRepeaterAtTime(
      { ...DEFAULT_SHAPE_REPEATER_CONFIG, layout: "radial", copies: 6, radialRadiusPx: 100 },
      0,
    );
    const first = radialRes.instances[0];
    const last = radialRes.instances[5];
    expect(Math.hypot(first.x - last.x, first.y - last.y)).toBeGreaterThan(50);

    // #RGB 展開と極端値クランプ通知
    expect(normalizeHexColorInput("#0af")).toBe("#00AAFF");
    const clamped = normalizeShapeRepeaterConfig({
      copies: 9999,
      strokeWidth: -5,
      bpm: 0,
      scaleStepPct: Number.NaN,
    });
    expect(clamped.clamped).toBe(true);
    expect(clamped.config.copies).toBe(128);
    expect(clamped.config.strokeWidth).toBe(0);
    expect(clamped.config.bpm).toBe(40);
    expect(clamped.warnings.length).toBeGreaterThan(0);

    // 塗りなし＋線幅 0 は例外にせず不可視警告を出す
    const invisible = evaluateShapeRepeaterAtTime(
      { ...DEFAULT_SHAPE_REPEATER_CONFIG, fillEnabled: false, strokeWidth: 0 },
      0,
    );
    expect(invisible.invisibleWarning).toBe(true);
  });

  it("S2: 時間差アニメーションは決定論的で、負の localT・once 完了・BPM 周期一致・イージングクランプを満たす", () => {
    const cfg = {
      ...DEFAULT_SHAPE_REPEATER_CONFIG,
      copies: 10,
      delayMs: 120,
      durationSec: 1.5,
      easing: "elastic" as const,
      loopMode: "loop" as const,
      bpmSyncEnabled: true,
      bpm: 120,
      bpmPulseStrength: 0.4,
    };
    const evalA = evaluateShapeRepeaterAtTime(cfg, 1.37);
    const evalB = evaluateShapeRepeaterAtTime(cfg, 1.37);
    expect(evalA).toEqual(evalB);
    expect(buildShapeRepeaterSvg(cfg, 1.37)).toBe(buildShapeRepeaterSvg(cfg, 1.37));

    // localT < 0 は進行度 0
    expect(evaluateInstanceProgress(0.1, 2, 1.5, 120, "loop")).toBe(0);
    expect(evaluateInstanceProgress(0.1, 2, 1.5, 120, "pingpong")).toBe(0);
    expect(evaluateInstanceProgress(0.1, 2, 1.5, 120, "once")).toBe(0);

    // once 完了フラグ
    const onceCfg = { ...cfg, loopMode: "once" as const, copies: 3, durationSec: 1, delayMs: 200 };
    expect(getOnceTotalDurationSec(onceCfg)).toBeCloseTo(1.4, 3);
    expect(evaluateShapeRepeaterAtTime(onceCfg, 1.3).allOnceComplete).toBe(false);
    expect(evaluateShapeRepeaterAtTime(onceCfg, 1.4).allOnceComplete).toBe(true);

    // BPM 同期パルスは t=0 と t=60/bpm で完全一致
    const p0 = computeBpmPulseMultiplier(true, 120, 0.5, 0);
    const p1 = computeBpmPulseMultiplier(true, 120, 0.5, 60 / 120);
    expect(p0).toBeCloseTo(p1, 10);
    expect(p0).toBeCloseTo(1, 10);

    // 弾性オーバーシュートでも opacity/scale は許容範囲内
    for (let t = 0; t <= 5; t += 0.1) {
      const r = evaluateShapeRepeaterAtTime(cfg, t);
      for (const inst of r.instances) {
        expect(inst.opacity).toBeGreaterThanOrEqual(0);
        expect(inst.opacity).toBeLessThanOrEqual(1);
        expect(inst.scale).toBeGreaterThanOrEqual(0.05);
        expect(inst.scale).toBeLessThanOrEqual(8);
      }
    }
  });

  it("S3: 定番6種・カスタム64件境界（上書き成功＆65件目拒否）・50段Undo/Redo・projectId分離・3者ロールバックが成立する", () => {
    expect(BUILTIN_SHAPE_REPEATER_PRESETS).toHaveLength(6);

    // projectId 区切り文字衝突回避
    expect(getShapeRepeaterStorageKey("a:b")).not.toBe(getShapeRepeaterStorageKey("a::b"));
    expect(getShapeRepeaterStorageKey(null)).toBe(getShapeRepeaterStorageKey("   "));

    // 64 件満杯境界
    for (let i = 1; i <= MAX_CUSTOM_SHAPE_PRESETS; i += 1) {
      const saved = shapeRepeaterStoreActions.saveCustomPreset(
        "proj-a",
        `preset-${i}`,
        `note-${i}`,
      );
      expect(saved.ok).toBe(true);
    }
    expect(getShapeRepeaterStoreView("proj-a").snapshot.customPresets).toHaveLength(64);
    // 65 件目の新規は拒否
    const overflow = shapeRepeaterStoreActions.saveCustomPreset("proj-a", "preset-65", "");
    expect(overflow.ok).toBe(false);
    expect(getShapeRepeaterStoreView("proj-a").snapshot.customPresets).toHaveLength(64);
    // 既存名の上書き保存は成功
    const overwrite = shapeRepeaterStoreActions.saveCustomPreset("proj-a", "preset-1", "updated");
    expect(overwrite.ok).toBe(true);
    expect(getShapeRepeaterStoreView("proj-a").snapshot.customPresets).toHaveLength(64);
    expect(
      getShapeRepeaterStoreView("proj-a").snapshot.customPresets.find((p) => p.name === "preset-1")
        ?.note,
    ).toBe("updated");

    // 別プロジェクトは完全分離
    expect(getShapeRepeaterStoreView("proj-b").snapshot.customPresets).toHaveLength(0);

    // 50 段 Undo/Redo FIFO
    for (let i = 1; i <= 55; i += 1) {
      shapeRepeaterStoreActions.updateConfig("proj-u", { copies: i });
    }
    let undoCount = 0;
    while (getShapeRepeaterStoreView("proj-u").canUndo) {
      expect(shapeRepeaterStoreActions.undo("proj-u").ok).toBe(true);
      undoCount += 1;
    }
    expect(undoCount).toBe(MAX_SHAPE_REPEATER_HISTORY);
    expect(getShapeRepeaterStoreView("proj-u").snapshot.config.copies).toBe(5);
    expect(shapeRepeaterStoreActions.redo("proj-u").ok).toBe(true);
    expect(getShapeRepeaterStoreView("proj-u").snapshot.config.copies).toBe(6);

    // localStorage 書き込み失敗 + 読み戻し不一致での 3 者ロールバック（二次例外耐性含む）
    shapeRepeaterStoreActions.updateConfig("proj-rb", { copies: 10 });
    const key = getShapeRepeaterStorageKey("proj-rb");
    const beforeRaw = mockStorage.rawGet(key);
    mockStorage.failNextSet = true;
    const failWrite = shapeRepeaterStoreActions.updateConfig("proj-rb", { copies: 42 });
    expect(failWrite.ok).toBe(false);
    expect(getShapeRepeaterStoreView("proj-rb").snapshot.config.copies).toBe(10);
    expect(mockStorage.rawGet(key)).toBe(beforeRaw);
    expect(getShapeRepeaterStoreView("proj-rb").storageError).toBeTruthy();

    mockStorage.resetJustWrote();
    mockStorage.corruptNextReadbackAfterSet = true;
    mockStorage.failRollback = true;
    const failReadback = shapeRepeaterStoreActions.updateConfig("proj-rb", { copies: 77 });
    expect(failReadback.ok).toBe(false);
    expect(getShapeRepeaterStoreView("proj-rb").snapshot.config.copies).toBe(10);
  });

  it("S4: SVG 1.1 安全性・XML エスケープ・ファイル名サニタイズ・PNG 失敗通知・CSV/MD 防御が成立する", async () => {
    const svg = buildShapeRepeaterSvg(DEFAULT_SHAPE_REPEATER_CONFIG, 0.5, {
      presetName: '<script>alert("x")</script> /Users/alice/secret.png',
      note: "javascript:void(0) & \u0000\u0007\u001F",
    });
    const check = validateGeneratedSvg(svg);
    expect(check.ok).toBe(true);
    expect(svg).not.toContain("<script>");
    expect(svg).not.toContain("/Users/alice");
    expect(svg).not.toContain("\u0000");
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain("&lt;script&gt;");

    // 危険 SVG は検証で確実に弾かれる（単一引用符・数値実体参照・xml-stylesheet・CDATA・未閉じ・負ゼロ・viewBox・width=0）
    expect(validateGeneratedSvg('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>').ok).toBe(
      false,
    );
    expect(
      validateGeneratedSvg('<svg xmlns="http://www.w3.org/2000/svg"><g onclick="x"/></svg>').ok,
    ).toBe(false);
    expect(
      validateGeneratedSvg(
        "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10'><g onclick='alert(1)'/></svg>",
      ).ok,
    ).toBe(false);
    expect(
      validateGeneratedSvg(
        "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10'><g href='https://evil.example'/></svg>",
      ).ok,
    ).toBe(false);
    expect(
      validateGeneratedSvg(
        '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><title>j&#97;vascript:alert(1)</title></svg>',
      ).ok,
    ).toBe(false);
    expect(
      validateGeneratedSvg(
        '<?xml-stylesheet type="text/xsl" href="evil.xsl"?><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"/>',
      ).ok,
    ).toBe(false);
    expect(
      validateGeneratedSvg(
        '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><g transform="translate(-0.0 0)"/></svg>',
      ).ok,
    ).toBe(false);
    expect(
      validateGeneratedSvg(
        '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="10" viewBox="0 0 10 10"/>',
      ).ok,
    ).toBe(false);
    expect(
      validateGeneratedSvg(
        '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><g>',
      ).ok,
    ).toBe(false);
    expect(
      validateGeneratedSvg('<svg xmlns="http://www.w3.org/2000/svg"><foreignObject/></svg>').ok,
    ).toBe(false);
    expect(
      validateGeneratedSvg(
        '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.example/a.svg"/></svg>',
      ).ok,
    ).toBe(false);
    expect(validateGeneratedSvg('<!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg"/>').ok).toBe(
      false,
    );
    expect(validateGeneratedSvg('<svg xmlns="http://www.w3.org/2000/svg" width="-0.0"/>').ok).toBe(
      false,
    );

    // プリセット名に外部 URI / -0.0 / BOM が含まれても自身が出力する SVG は常に安全検証を通過
    const metaSvg = buildShapeRepeaterSvg(DEFAULT_SHAPE_REPEATER_CONFIG, 0, {
      presetName: "テスト https://example.com -0.0 \uFEFF",
      note: "参照 //cdn.example.com/a.js -0.00",
    });
    expect(validateGeneratedSvg(metaSvg).ok).toBe(true);
    expect(metaSvg).not.toContain("https://");
    expect(metaSvg).not.toContain("//cdn.example.com");
    expect(metaSvg).not.toContain("-0.0");

    // radial_line 不可視状態（塗り OFF・線幅 0）は SVG・Canvas PNG の両方で stroke されない
    const lineStrokeSpy = vi.fn();
    const fakeLineCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        clearRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        scale: vi.fn(),
        translate: vi.fn(),
        rotate: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        fill: vi.fn(),
        stroke: lineStrokeSpy,
        globalAlpha: 1,
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        lineCap: "butt",
      }),
    } as unknown as HTMLCanvasElement;
    renderShapeRepeaterToCanvas(
      fakeLineCanvas,
      {
        ...DEFAULT_SHAPE_REPEATER_CONFIG,
        shape: "radial_line",
        fillEnabled: false,
        strokeWidth: 0,
      },
      0,
      128,
    );
    expect(lineStrokeSpy).not.toHaveBeenCalled();

    // ファイル名サニタイズ
    expect(sanitizeExportFilename("../CON", "svg")).toBe("shape-repeater.svg");
    expect(sanitizeExportFilename("test:name*<>?.png", "svg")).toBe("test-name-.png.svg");

    // PNG 失敗経路（getContext null / toBlob null）と透過クリア確認
    const clearRect = vi.fn();
    const fakeCanvasOk = {
      width: 0,
      height: 0,
      getContext: () => ({
        clearRect,
        save: vi.fn(),
        restore: vi.fn(),
        scale: vi.fn(),
        translate: vi.fn(),
        rotate: vi.fn(),
        beginPath: vi.fn(),
        arc: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        quadraticCurveTo: vi.fn(),
        closePath: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        globalAlpha: 1,
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        lineCap: "butt",
      }),
      toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(["png"], { type: "image/png" })),
    } as unknown as HTMLCanvasElement;
    expect(
      renderShapeRepeaterToCanvas(fakeCanvasOk, DEFAULT_SHAPE_REPEATER_CONFIG, 0, 256).ok,
    ).toBe(true);
    expect(clearRect).toHaveBeenCalledWith(0, 0, 256, 256);

    const noCtx = await exportShapeRepeaterPngBlob(
      DEFAULT_SHAPE_REPEATER_CONFIG,
      0,
      256,
      () => ({ width: 0, height: 0, getContext: () => null }) as unknown as HTMLCanvasElement,
    );
    expect(noCtx.ok).toBe(false);

    const nullBlob = await exportShapeRepeaterPngBlob(
      DEFAULT_SHAPE_REPEATER_CONFIG,
      0,
      256,
      () =>
        ({
          ...fakeCanvasOk,
          toBlob: (cb: (b: Blob | null) => void) => cb(null),
        }) as unknown as HTMLCanvasElement,
    );
    expect(nullBlob.ok).toBe(false);

    // CSV: BOM は先頭 1 個のみ・文字列数式防御・負数保持・ローカルパス除去
    const csv = buildShapeRepeaterCsv({ ...DEFAULT_SHAPE_REPEATER_CONFIG, offsetX: -50 }, 0.5, {
      presetName: "  =SUM(A1:A2)",
      note: "file:///tmp/a \\\\srv\\share\\b ~/c.txt /Users/bob/d",
    });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1).includes("\uFEFF")).toBe(false);
    expect(csv).toContain(`"'  =SUM(A1:A2)"`);
    expect(csv).toContain(",-50\r\n");
    expect(csv).not.toContain("/Users/bob");
    expect(csv).not.toContain("file://");
    expect(csv).not.toContain("\\\\srv\\share");
    expect(sanitizeCsvTextCell("  @cmd")).toBe(`"'  @cmd"`);
    expect(sanitizeCsvTextCell("\t")).toBe(`"'\t"`);
    expect(sanitizeCsvTextCell("\n=1+1")).toBe(`"'\n=1+1"`);
    expect(sanitizeCsvTextCell("\u3000=SUM(1,2)")).toBe(`"'\u3000=SUM(1,2)"`);
    expect(sanitizeCsvTextCell("\uFEFFabc")).toBe(`"abc"`);
    expect(stripLocalPaths("C:\\Users\\bob\\x.png")).toBe("[path-removed]");

    // Markdown 無害化
    const md = buildShapeRepeaterMarkdown(DEFAULT_SHAPE_REPEATER_CONFIG, 1, {
      presetName: "a|b\n<script>[x](y)",
      note: "/home/alice/work",
    });
    expect(md).toContain("a\\|b &lt;script&gt;\\[x\\](y)");
    expect(md).not.toContain("/home/alice");
    expect(sanitizeMarkdownCell("<img src=x>")).toBe("&lt;img src=x&gt;");
  });

  it("S5: JSON パックの 1 MiB・深さ16・ノード10000・汚染キー・制御文字・重複キー・暗黙丸め・合算64件超過をすべて原子拒否する", () => {
    // 正常往復 + 文字列値内の "__proto__": は誤拒否しない
    shapeRepeaterStoreActions.saveCustomPreset(
      "proj-p1",
      "安全テスト",
      'メモに "__proto__": がある',
    );
    const pack = shapeRepeaterStoreActions.exportPackJson("proj-p1");
    expect(validateStrictJsonText(pack).ok).toBe(true);
    const imported = shapeRepeaterStoreActions.importPackJson("proj-p2", pack);
    expect(imported.ok).toBe(true);
    expect(imported.added).toBe(1);

    // 境界: 空文字 / BOM / 末尾ゴミ
    expect(validateStrictJsonText("").ok).toBe(false);
    expect(validateStrictJsonText("\uFEFF{}").ok).toBe(false);
    expect(validateStrictJsonText("{} extra").ok).toBe(false);

    // 境界: UTF-8 1 MiB（マルチバイト含む）
    const exactOk = `{"a":"${"x".repeat(MAX_SHAPE_REPEATER_PACK_BYTES - 8)}"}`;
    expect(new TextEncoder().encode(exactOk).byteLength).toBe(MAX_SHAPE_REPEATER_PACK_BYTES);
    expect(validateStrictJsonText(exactOk).ok).toBe(true);
    const over1 = `{"a":"${"x".repeat(MAX_SHAPE_REPEATER_PACK_BYTES - 7)}"}`;
    expect(validateStrictJsonText(over1).ok).toBe(false);

    // 境界: 深さ 16 許可 / 17 拒否
    const depth16 = `${"[".repeat(MAX_SHAPE_REPEATER_JSON_DEPTH)}${"]".repeat(MAX_SHAPE_REPEATER_JSON_DEPTH)}`;
    const depth17 = `${"[".repeat(MAX_SHAPE_REPEATER_JSON_DEPTH + 1)}${"]".repeat(MAX_SHAPE_REPEATER_JSON_DEPTH + 1)}`;
    expect(validateStrictJsonText(depth16).ok).toBe(true);
    expect(validateStrictJsonText(depth17).ok).toBe(false);

    // 境界: ノード 10,000 許可 / 10,001 拒否（配列ルート1 + 要素9999 = 10000）
    const nodes10k = `[${Array(MAX_SHAPE_REPEATER_JSON_NODES - 1)
      .fill("0")
      .join(",")}]`;
    const nodesOver = `[${Array(MAX_SHAPE_REPEATER_JSON_NODES).fill("0").join(",")}]`;
    expect(validateStrictJsonText(nodes10k).ok).toBe(true);
    expect(validateStrictJsonText(nodesOver).ok).toBe(false);

    // \uXXXX 汚染キー・制御文字キー・重複キー（エスケープ同一視）
    expect(validateStrictJsonText('{"\\u005f\\u005fproto\\u005f\\u005f":1}').ok).toBe(false);
    expect(validateStrictJsonText('{"constructor":1}').ok).toBe(false);
    expect(validateStrictJsonText('{"a\\u0000b":1}').ok).toBe(false);
    expect(validateStrictJsonText('{"\\u0061":1,"a":2}').ok).toBe(false);

    // 削除後の同一 ms 新規作成で ID 重複しない
    const pA = shapeRepeaterStoreActions.saveCustomPreset("proj-id", "one", "");
    const pB = shapeRepeaterStoreActions.saveCustomPreset("proj-id", "two", "");
    expect(pA.ok && pB.ok).toBe(true);
    if (pA.ok) shapeRepeaterStoreActions.deleteCustomPreset("proj-id", pA.preset?.id ?? "");
    const pC = shapeRepeaterStoreActions.saveCustomPreset("proj-id", "three", "");
    expect(pC.ok).toBe(true);
    expect(pC.preset?.id).not.toBe(pB.preset?.id);

    // 1 MiB・10,000 ノード近傍の巨大数値配列でも O(N) で即座に検証完了（DoS 回帰）
    const manyNums = `{"a":[${Array(9980).fill("0").join(",")}],"b":"${"x".repeat(950_000)}"}`;
    const startMs = Date.now();
    expect(validateStrictJsonText(manyNums).ok).toBe(true);
    expect(Date.now() - startMs).toBeLessThan(1000);

    // 暗黙丸め拒否（copies 範囲外）
    expect(
      validateStrictShapeRepeaterConfig({ ...DEFAULT_SHAPE_REPEATER_CONFIG, copies: 999 }).ok,
    ).toBe(false);
    expect(
      validateStrictShapeRepeaterConfig({ ...DEFAULT_SHAPE_REPEATER_CONFIG, fillColorHex: "#FFF" })
        .ok,
    ).toBe(false);

    // 合算 64 件超過時は原子拒否し既存を壊さない
    for (let i = 1; i <= 64; i += 1) {
      shapeRepeaterStoreActions.saveCustomPreset("proj-cap", `existing-${i}`, "");
    }
    const extraPack = JSON.stringify({
      schema: SHAPE_REPEATER_PACK_SCHEMA,
      version: SHAPE_REPEATER_PACK_VERSION,
      config: DEFAULT_SHAPE_REPEATER_CONFIG,
      customPresets: [
        {
          id: "incoming_extra",
          name: "新規追加",
          note: "",
          builtIn: false,
          config: DEFAULT_SHAPE_REPEATER_CONFIG,
          updatedAtMs: 1,
        },
      ],
    });
    const capRes = shapeRepeaterStoreActions.importPackJson("proj-cap", extraPack);
    expect(capRes.ok).toBe(false);
    expect(getShapeRepeaterStoreView("proj-cap").snapshot.customPresets).toHaveLength(64);
  });

  it("UI・非退行・テーマトークン: クリップ未選択契約を維持し直色/rgba/10px未満/disabled:opacity-* を含まない", () => {
    const studio = createMinimalStudioStub();

    // クリップ未選択時: 既存案内文 + 折りたたみセクションあり、クロマキー/トラッキングなし
    const emptyHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, { studio, selectedClip: null }),
    );
    expect(emptyHtml).toContain("エフェクトを追加するクリップをタイムラインから選択してください。");
    expect(emptyHtml).not.toContain('data-testid="effects-chroma-key-section"');
    expect(emptyHtml).not.toContain('data-testid="chroma-key-panel"');
    expect(emptyHtml).not.toContain('data-testid="effects-motion-tracking-section"');
    expect(emptyHtml).not.toContain('data-testid="motion-tracking-panel"');
    expect(emptyHtml).toContain('data-testid="effects-shape-repeater-section"');
    expect(emptyHtml).toMatch(
      /data-testid="effects-shape-repeater-toggle"[^>]*aria-expanded="false"/,
    );
    expect(emptyHtml).not.toContain('data-testid="shape-repeater-panel"');

    // 展開時: プレビュー SVG と主要操作が描画され、role="alert" は 0 個（エラー無し）
    const openHtml = renderToStaticMarkup(
      createElement(ShapeRepeaterSection, { projectId: "proj-1245", initialOpen: true }),
    );
    expect(openHtml).toContain('data-testid="shape-repeater-panel"');
    expect(openHtml).toContain('data-testid="shape-repeater-preview-svg"');
    expect(openHtml).toContain('data-testid="shape-repeater-export-svg"');
    expect(openHtml).toContain('data-testid="shape-repeater-export-png"');
    expect(openHtml).not.toContain('role="alert"');

    // 単独マウント時も問題なく描画
    const standaloneHtml = renderToStaticMarkup(
      createElement(ShapeRepeaterPanel, { projectId: "proj-1245" }),
    );
    expect(standaloneHtml).toContain('data-testid="shape-repeater-play-toggle"');

    // 静的テーマトークン検査（UI クロームに直色 / rgba / 10px 未満 / opacity-* / 未定義 CSS 変数ゼロ）
    const panelSrc = fs.readFileSync(
      path.resolve("src/features/timeline/ShapeRepeaterPanel.tsx"),
      "utf-8",
    );
    const themeCss = fs.readFileSync(path.resolve("src/styles/theme.css"), "utf-8");
    expect(panelSrc).not.toMatch(/rgba\(/);
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toMatch(/text-\[[0-9]px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-/);
    expect(panelSrc).not.toMatch(/hover:text-\[var\(--status-danger\)\]/);
    expect(panelSrc).toContain("isImeComposingKeyEvent");
    expect(panelSrc).toContain("registerModalEscapeHandler");
    expect(panelSrc).toContain("event.repeat");
    expect(panelSrc).toContain("clearTimeout");

    const varRefs = new Set<string>();
    const varRe = /var\((--[a-z0-9-]+)\)/g;
    for (const m of panelSrc.matchAll(varRe)) {
      varRefs.add(m[1]);
    }
    for (const v of varRefs) {
      expect(themeCss, `Undefined CSS variable ${v}`).toContain(`${v}:`);
    }
  });
});
