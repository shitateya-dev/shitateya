import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BezierCurveEditor } from "../features/presets/BezierCurveEditor";
import {
  BEZIER_CURVE_HISTORY_MAX,
  BEZIER_CURVE_PACK_SCHEMA,
  BEZIER_CURVE_PRESETS_STORAGE_KEY,
  computeBezierCurveDiff,
  createBezierCurveHistory,
  createBezierCurvePreset,
  escapeCsvFormulaCell,
  filterBezierCurvePresets,
  formatBezierCurvePackJson,
  formatBezierCurvePlanCsv,
  formatBezierCurvePlanMarkdown,
  importBezierCurvePackJson,
  loadBezierCurvePresets,
  pushBezierCurveHistory,
  redoBezierCurveHistory,
  removeBezierCurvePreset,
  saveBezierCurvePresets,
  toggleBezierCurveFavorite,
  undoBezierCurveHistory,
} from "../features/presets/bezierCurvePresetStore";
import {
  BEZIER_EASE_IN_OUT,
  BEZIER_OVERSHOOT_POP,
  BEZIER_WHIP_SNAP,
  NAMED_BEZIER_CURVES,
} from "../features/presets/bezierMath";

function createMemoryStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function collectDefinedCssVars(themeCss: string): Set<string> {
  const vars = new Set<string>();
  const re = /(--[a-z0-9-]+)\s*:/gi;
  let m = re.exec(themeCss);
  while (m) {
    vars.add(m[1]);
    m = re.exec(themeCss);
  }
  return vars;
}

describe("Issue #1053: 3次ベジェ曲線エディタのライト配色・目盛改善と独自カーブ管理・履歴・2案比較・仕様共有", () => {
  it("シナリオ 1: ライト／ダーク高コントラスト配色統一・10px目盛・未定義CSS変数ゼロ・非露出契約維持", () => {
    const root = resolve(process.cwd());
    const editorSrc = readFileSync(
      resolve(root, "src/features/presets/BezierCurveEditor.tsx"),
      "utf8",
    );
    const themeCss = readFileSync(resolve(root, "src/styles/theme.css"), "utf8");

    // 暗色固定 SVG 色・8px 極小目盛・text-muted・tone-red・hover:brightness 撤廃確認
    for (const forbidden of [
      "#e6e8ec",
      "#343841",
      "#63a8eb",
      "#e0a84f",
      "#9aa0ad",
      "#3fb97a",
      "#141518",
      "#4b8df8",
      "#16181c",
      'fontSize="8"',
      "text-[var(--text-muted)]",
      "--tone-red-",
      "hover:brightness-",
    ]) {
      expect(editorSrc).not.toContain(forbidden);
    }

    // テーマ変数描画と 10px 目盛・余白拡張（padLeft: 24）
    expect(editorSrc).toContain('stroke: "var(--text-primary)"');
    expect(editorSrc).toContain('stroke: "var(--bezier-p1-fg)"');
    expect(editorSrc).toContain('stroke: "var(--bezier-p2-fg)"');
    expect(editorSrc).toContain('fontSize="10"');
    expect(editorSrc).toContain("const EDITOR_PAD_LEFT = 24;");

    // 全 CSS 変数が theme.css に定義済み
    const definedVars = collectDefinedCssVars(themeCss);
    const usedVars = new Set<string>();
    const varRe = /var\((--[a-z0-9-]+)\)/gi;
    let m = varRe.exec(editorSrc);
    while (m) {
      usedVars.add(m[1]);
      m = varRe.exec(editorSrc);
    }
    const undefinedVars = [...usedVars].filter((name) => !definedVars.has(name));
    expect(undefinedVars).toEqual([]);

    // 10px 未満フォント・disabled:opacity-<100 が無い
    expect(editorSrc).not.toMatch(/text-\[(?:[0-9]|9(?:\.\d+)?)px\]/);
    expect(editorSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);

    // SSR 出力で自然な日本語・閉時重複セレクト0件・内部表記非露出
    const html = renderToStaticMarkup(
      createElement(BezierCurveEditor, {
        curve: BEZIER_EASE_IN_OUT,
        durationMs: 500,
        onChange: () => {},
      }),
    );
    expect(html).toContain('data-testid="bezier-ops-toolbar"');
    expect(html).toContain('data-testid="bezier-axis-label-top"');
    expect(html).toContain('data-testid="bezier-axis-label-bottom"');
    expect(html).toContain("履歴 1/50");
    expect(html).not.toContain("重複時の扱い:");
    expect(html).not.toContain("cubic-bezier(");
    expect(html).not.toContain("builtin_");
    expect(html).not.toContain("t=0.50");
  });

  it("シナリオ 2: 独自カーブの保存・メモ・検索・★先頭固定・6種定番保護・破損復旧", () => {
    // 破損要素・範囲外座標・重複を含むストレージから安全復旧
    const storage = createMemoryStorage({
      [BEZIER_CURVE_PRESETS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        presets: [
          {
            id: "saved_1",
            label: "柔らか停止",
            memo: "テロップ着地用",
            curve: { x1: 0.2, y1: 0.0, x2: 0.3, y2: 1.0 },
            favorite: false,
            updatedAt: 10,
          },
          { id: "bad_x", label: "範囲外X", curve: { x1: 1.5, y1: 0, x2: 0.5, y2: 1 } },
          { id: "bad_y", label: "範囲外Y", curve: { x1: 0.2, y1: 5.0, x2: 0.5, y2: 1 } },
          null,
        ],
      }),
    });

    const loaded = loadBezierCurvePresets(storage);
    expect(loaded.storageCorrupt).toBe(false);
    expect(loaded.recoveredCorruptCount).toBe(3);
    expect(loaded.presets).toHaveLength(1);
    expect(loaded.presets[0].label).toBe("柔らか停止");

    // 制御文字・絶対ローカルパスを無害化して保存
    const created = createBezierCurvePreset(
      {
        label: "弾み\u0000ポップ",
        memo: "強調表示用 /Users/alice/private/ref.aep",
        curve: BEZIER_OVERSHOOT_POP,
      },
      loaded.presets,
      2000,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.preset.label).toBe("弾みポップ");
    expect(created.preset.memo).not.toContain("/Users/alice");

    // 既定 6 種と同名は拒否
    const builtInDup = createBezierCurvePreset(
      {
        label: NAMED_BEZIER_CURVES[0].label,
        curve: BEZIER_EASE_IN_OUT,
      },
      created.nextPresets,
    );
    expect(builtInDup.ok).toBe(false);

    // ★先頭固定と永続化復元
    const starred = toggleBezierCurveFavorite(created.nextPresets, created.preset.id);
    expect(starred[0].id).toBe(created.preset.id);
    expect(starred[0].favorite).toBe(true);
    saveBezierCurvePresets(starred, storage);
    const reloaded = loadBezierCurvePresets(storage);
    expect(reloaded.presets[0].id).toBe(created.preset.id);

    // キーワード検索（名前・メモ・特徴要約）
    expect(filterBezierCurvePresets(reloaded.presets, "テロップ")).toHaveLength(1);
    expect(filterBezierCurvePresets(reloaded.presets, "オーバーシュート")).toHaveLength(1);
    expect(filterBezierCurvePresets(reloaded.presets, "一致なし")).toHaveLength(0);

    // 既定 6 種 ID の誤削除防止
    expect(removeBezierCurvePreset(reloaded.presets, NAMED_BEZIER_CURVES[0].id)).toHaveLength(2);
    expect(removeBezierCurvePreset(reloaded.presets, created.preset.id)).toHaveLength(1);

    // 完全破損 JSON 復旧
    const broken = loadBezierCurvePresets(
      createMemoryStorage({ [BEZIER_CURVE_PRESETS_STORAGE_KEY]: "{broken" }),
    );
    expect(broken.storageCorrupt).toBe(true);
    expect(broken.presets).toEqual([]);
  });

  it("シナリオ 3: 専用 Undo/Redo（最大 50 ステップ・重複抑止）と 2 案 A/B 比較", () => {
    let history = createBezierCurveHistory(BEZIER_EASE_IN_OUT);
    history = pushBezierCurveHistory(history, { ...BEZIER_EASE_IN_OUT });
    expect(history.entries).toHaveLength(1);

    for (let i = 1; i <= 55; i += 1) {
      history = pushBezierCurveHistory(history, {
        x1: Number((0.1 + i * 0.01).toFixed(3)),
        y1: 0,
        x2: 0.58,
        y2: 1,
      });
    }
    expect(history.entries).toHaveLength(BEZIER_CURVE_HISTORY_MAX);
    expect(history.index).toBe(BEZIER_CURVE_HISTORY_MAX - 1);
    expect(history.entries[history.index].x1).toBe(0.65);

    history = undoBezierCurveHistory(history);
    expect(history.entries[history.index].x1).toBe(0.64);
    history = redoBezierCurveHistory(history);
    expect(history.entries[history.index].x1).toBe(0.65);

    // 2 案 A/B 差分（最大 4 座標）
    const diff = computeBezierCurveDiff(BEZIER_WHIP_SNAP, BEZIER_OVERSHOOT_POP);
    expect(diff.count).toBe(3);
    expect(diff.fields).toEqual(["x1", "y1", "x2"]);
  });

  it("シナリオ 4: 3 形式緩急仕様表（BOM・数式防御・0 件ガード・ID/パス非露出）と安全 JSON 取込", () => {
    // 0 件時の JSON 書き出しガード
    const emptyJson = formatBezierCurvePackJson([]);
    expect(emptyJson.ok).toBe(false);
    expect(emptyJson.error).toContain("0件");

    const res = createBezierCurvePreset(
      {
        label: "=SUM(A1:A2)",
        memo: "参照 /home/user/motion/demo.mp4",
        curve: BEZIER_WHIP_SNAP,
        favorite: true,
      },
      [],
      3000,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Markdown: 自然な日本語・cubic-bezier/パス非露出
    const md = formatBezierCurvePlanMarkdown(BEZIER_EASE_IN_OUT, res.nextPresets);
    expect(md).toContain("# 緩急カーブ仕様表");
    expect(md).not.toContain("cubic-bezier(");
    expect(md).not.toContain("/home/user");

    // CSV: UTF-8 BOM + 数式インジェクション防御
    const csv = formatBezierCurvePlanCsv(BEZIER_EASE_IN_OUT, res.nextPresets);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain(`"'=SUM(A1:A2)"`);
    expect(csv).not.toContain("/home/user");
    expect(escapeCsvFormulaCell("@cmd")).toBe(`"'@cmd"`);
    expect(escapeCsvFormulaCell("+1")).toBe(`"'+1"`);

    // JSON: 内部 id / 絶対パス非露出
    const packed = formatBezierCurvePackJson(res.nextPresets, "2026-12-23T00:00:00.000Z");
    expect(packed.ok).toBe(true);
    expect(packed.json).toContain(BEZIER_CURVE_PACK_SCHEMA);
    expect(packed.json).not.toContain(`"id"`);
    expect(packed.json).not.toContain("/home/user");

    // 破損 JSON / 誤スキーマ防御
    expect(importBezierCurvePackJson("{bad", res.nextPresets, "skip").ok).toBe(false);
    expect(
      importBezierCurvePackJson(
        JSON.stringify({ schema: "unknown.v1", version: 1, curves: [] }),
        res.nextPresets,
        "skip",
      ).ok,
    ).toBe(false);

    // 混合パック（新規・既存重複・既定6種同名・範囲外X・範囲外Y・不正オブジェクト）
    const mixed = JSON.stringify({
      schema: BEZIER_CURVE_PACK_SCHEMA,
      version: 1,
      curves: [
        {
          id: "injected_id",
          label: "新規急停止",
          memo: "メモ C:\\Users\\bob\\shot.mp4",
          curve: { x1: 0.1, y1: 0.9, x2: 0.2, y2: 1.0 },
          favorite: false,
        },
        {
          label: "=SUM(A1:A2)",
          memo: "更新後",
          curve: { x1: 0.25, y1: 0.1, x2: 0.25, y2: 1.0 },
          favorite: false,
        },
        {
          label: NAMED_BEZIER_CURVES[0].label,
          memo: "定番衝突",
          curve: BEZIER_EASE_IN_OUT,
        },
        {
          label: "範囲外X",
          curve: { x1: -0.2, y1: 0, x2: 1, y2: 1 },
        },
        {
          label: "範囲外Y",
          curve: { x1: 0.2, y1: 4.5, x2: 0.8, y2: 1 },
        },
        null,
      ],
    });

    const skipRes = importBezierCurvePackJson(mixed, res.nextPresets, "skip");
    expect(skipRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 0,
      skipped: 2,
      rejected: 3,
    });
    const added = skipRes.nextPresets.find((item) => item.label === "新規急停止");
    expect(added?.id).not.toBe("injected_id");
    expect(added?.memo).not.toContain("C:\\Users\\bob");

    const overwriteRes = importBezierCurvePackJson(mixed, res.nextPresets, "overwrite");
    expect(overwriteRes.summary).toEqual({
      added: 1,
      overwritten: 1,
      renamed: 0,
      skipped: 1,
      rejected: 3,
    });
    expect(overwriteRes.nextPresets.find((item) => item.label === "=SUM(A1:A2)")?.curve.x1).toBe(
      0.25,
    );

    const renameRes = importBezierCurvePackJson(mixed, res.nextPresets, "rename");
    expect(renameRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 2,
      skipped: 0,
      rejected: 3,
    });
  });
});
