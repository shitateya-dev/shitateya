import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { CanvasSizeModal } from "../features/photo/CanvasSizeModal";
import {
  CUSTOM_CANVAS_PRESETS_STORAGE_KEY,
  computeCanvasResizePlan,
  PHOTO_CANVAS_SIZE_PRESETS,
} from "../features/photo/canvasSizeEngine";
import {
  CANVAS_SIZE_HISTORY_MAX,
  CANVAS_SIZE_PACK_SCHEMA,
  type CanvasSizeDraftState,
  computeCanvasSizeDiff,
  createCanvasSizeHistory,
  createCanvasSizeSpec,
  escapeCsvFormulaCell,
  filterCanvasSizeSpecs,
  formatCanvasSizePackJson,
  formatCanvasSizePlanCsv,
  formatCanvasSizePlanMarkdown,
  importCanvasSizePackJson,
  loadCanvasSizeSpecs,
  pushCanvasSizeHistory,
  redoCanvasSizeHistory,
  removeCanvasSizeSpec,
  saveCanvasSizeSpecs,
  toggleCanvasSizeSpecFavorite,
  undoCanvasSizeHistory,
} from "../features/photo/canvasSizePresetStore";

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

function makeDraft(overrides: Partial<CanvasSizeDraftState> = {}): CanvasSizeDraftState {
  return {
    relativeMode: false,
    targetWidth: 1920,
    targetHeight: 1080,
    deltaW: 0,
    deltaH: 0,
    aspectLocked: false,
    anchor: "center",
    fillMode: "solid",
    fillHex: "#141518",
    ...overrides,
  };
}

describe("Issue #1040: キャンバスサイズ・余白変更の独自規格管理・履歴・2案比較・仕様共有とテーマ配色統一", () => {
  it("シナリオ 1: 透過市松 SVG のテーマ配色統一・二重破線保護・未定義 CSS 変数ゼロ", async () => {
    const root = resolve(process.cwd());
    const modalSrc = readFileSync(resolve(root, "src/features/photo/CanvasSizeModal.tsx"), "utf8");
    const themeCss = readFileSync(resolve(root, "src/styles/theme.css"), "utf8");

    // 暗色固定市松・旧グラデーション固定色・旧 rgba シャドウ・素の brightness が撤廃されている
    expect(modalSrc).not.toContain("#1c1f26");
    expect(modalSrc).not.toContain("#2a2f3a");
    expect(modalSrc).not.toContain("#3b82f6");
    expect(modalSrc).not.toContain("#6366f1");
    expect(modalSrc).not.toContain("#1e293b");
    expect(modalSrc).not.toContain("rgba(15, 23, 42, 0.08)");
    expect(modalSrc).not.toContain("rgba(75,141,248,0.28)");
    expect(modalSrc).not.toContain("hover:brightness-");
    expect(modalSrc).not.toContain("text-[var(--text-muted)]");
    expect(modalSrc).not.toContain("--tone-red-");

    // テーマ変数による市松模様（Dark/Light 両対応トークン）
    expect(modalSrc).toContain('fill: "var(--bg-surface)"');
    expect(modalSrc).toContain('fill: "var(--bg-active)"');
    expect(modalSrc).toContain('stopColor: "var(--accent-focus)"');
    expect(modalSrc).toContain('stopColor: "var(--tone-purple-icon)"');

    // ux-v17-polish-604 が保護する二重破線枠を維持
    expect(modalSrc).toContain('stroke="#0f172a"');
    expect(modalSrc).toContain('stroke="#f8fafc"');

    // 全 CSS 変数が theme.css に定義済み
    const definedVars = collectDefinedCssVars(themeCss);
    const usedVars = new Set<string>();
    const varRe = /var\((--[a-z0-9-]+)\)/gi;
    let m = varRe.exec(modalSrc);
    while (m) {
      usedVars.add(m[1]);
      m = varRe.exec(modalSrc);
    }
    const undefinedVars = [...usedVars].filter((name) => !definedVars.has(name));
    expect(undefinedVars).toEqual([]);

    // 10px 未満フォント・disabled:opacity-<100 が無い
    expect(modalSrc).not.toMatch(/text-\[(?:[0-9]|9(?:\.\d+)?)px\]/);
    expect(modalSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);

    // SSR 初期状態（ドロワー閉）で操作バーが存在し、「重複時の扱い:」は 0 件
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "配色確認",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const studio = {
      project,
      updateProjectSettings: async () => project,
    } as unknown as StudioStateController;

    const html = renderToStaticMarkup(
      createElement(CanvasSizeModal, {
        open: true,
        studio,
        project,
        onClose: () => {},
        initialFillMode: "transparent",
      }),
    );
    expect(html).toContain('data-testid="canvas-size-ops-toolbar"');
    expect(html).toContain('data-testid="canvas-checker-base"');
    expect(html).toContain('data-testid="canvas-checker-alt"');
    expect(html).toContain("履歴 1/50");
    expect(html).not.toContain("重複時の扱い:");
  });

  it("シナリオ 2: 旧形式カスタム互換・メモ付き保存・検索・★先頭固定・6種定番保護・破損復旧", () => {
    // 旧形式データ + 破損要素 + 範囲外寸法 + 不正色コードを混在投入
    const storage = createMemoryStorage({
      [CUSTOM_CANVAS_PRESETS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        presets: [
          { id: "legacy_ogp", label: "旧OGP画像", width: 1200, height: 630 },
          { id: "bad_range", label: "範囲外", width: 32, height: 10000 },
          { id: "bad_hex", label: "不正色", width: 800, height: 600, fillHex: "red" },
          null,
        ],
      }),
    });

    const loaded = loadCanvasSizeSpecs(storage);
    expect(loaded.storageCorrupt).toBe(false);
    expect(loaded.recoveredCorruptCount).toBe(3);
    expect(loaded.specs).toHaveLength(1);
    expect(loaded.specs[0].label).toBe("旧OGP画像");
    expect(loaded.specs[0].hasExtendedSpec).toBe(false);

    // 絶対パスや制御文字を含むメモ付き新規規格保存 → 無害化される
    const created = createCanvasSizeSpec(
      {
        label: "LP\u0000メインバナー",
        memo: "上部余白広め /Users/alice/secret/banner.png",
        width: 1440,
        height: 600,
        anchor: "top_center",
        fillMode: "blur_fit",
        fillHex: "#1E293B",
      },
      loaded.specs,
      1000,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.spec.label).toBe("LPメインバナー");
    expect(created.spec.memo).not.toContain("/Users/alice");
    expect(created.spec.hasExtendedSpec).toBe(true);

    // 既存 6 種定番と同名での保存を拒否
    const builtInDup = createCanvasSizeSpec(
      {
        label: PHOTO_CANVAS_SIZE_PRESETS[0].label,
        width: 1280,
        height: 720,
        anchor: "center",
        fillMode: "solid",
        fillHex: "#141518",
      },
      created.nextSpecs,
    );
    expect(builtInDup.ok).toBe(false);

    // ★お気に入り登録で先頭固定＋永続化復元
    const starred = toggleCanvasSizeSpecFavorite(created.nextSpecs, created.spec.id);
    expect(starred[0].id).toBe(created.spec.id);
    expect(starred[0].favorite).toBe(true);
    saveCanvasSizeSpecs(starred, storage);

    const reloaded = loadCanvasSizeSpecs(storage);
    expect(reloaded.specs[0].id).toBe(created.spec.id);
    expect(reloaded.specs[0].favorite).toBe(true);

    // キーワード検索（名前・メモ・寸法・余白方式）
    expect(filterCanvasSizeSpecs(reloaded.specs, "上部余白")).toHaveLength(1);
    expect(filterCanvasSizeSpecs(reloaded.specs, "1200×630")).toHaveLength(1);
    expect(filterCanvasSizeSpecs(reloaded.specs, "ぼかし背景埋め")).toHaveLength(1);
    expect(filterCanvasSizeSpecs(reloaded.specs, "該当なしキーワード")).toHaveLength(0);

    // 既定 6 種 ID の削除は保護され、独自規格のみ削除できる
    const afterBuiltInDel = removeCanvasSizeSpec(reloaded.specs, PHOTO_CANVAS_SIZE_PRESETS[0].id);
    expect(afterBuiltInDel).toHaveLength(2);
    const afterCustomDel = removeCanvasSizeSpec(reloaded.specs, created.spec.id);
    expect(afterCustomDel).toHaveLength(1);

    // 完全破損 JSON の読み込みでも落ちずに復旧通知フラグが立つ
    const corruptStorage = createMemoryStorage({
      [CUSTOM_CANVAS_PRESETS_STORAGE_KEY]: "{broken-json",
    });
    const corruptResult = loadCanvasSizeSpecs(corruptStorage);
    expect(corruptResult.storageCorrupt).toBe(true);
    expect(corruptResult.specs).toEqual([]);
  });

  it("シナリオ 3: 専用 Undo/Redo（最大 50 ステップ・重複抑止）と 2 案 A/B 比較", () => {
    const init = makeDraft();
    let history = createCanvasSizeHistory(init);

    // 同一状態の連続投入は履歴を増やさない
    history = pushCanvasSizeHistory(history, makeDraft());
    expect(history.entries).toHaveLength(1);

    // 55 回異なる変更を押しても上限 50 ステップに収まる
    for (let i = 1; i <= 55; i += 1) {
      history = pushCanvasSizeHistory(history, makeDraft({ targetWidth: 1000 + i }));
    }
    expect(history.entries).toHaveLength(CANVAS_SIZE_HISTORY_MAX);
    expect(history.index).toBe(CANVAS_SIZE_HISTORY_MAX - 1);
    expect(history.entries[history.index].targetWidth).toBe(1055);

    // 戻す・やり直し
    history = undoCanvasSizeHistory(history);
    expect(history.entries[history.index].targetWidth).toBe(1054);
    history = redoCanvasSizeHistory(history);
    expect(history.entries[history.index].targetWidth).toBe(1055);

    // 2 案 A/B 比較（5 項目差分 + 寸法差）
    const diff = computeCanvasSizeDiff(
      {
        width: 1920,
        height: 1080,
        relativeMode: false,
        deltaW: 0,
        deltaH: 0,
        aspectLocked: false,
        anchor: "center",
        fillMode: "solid",
        fillHex: "#141518",
      },
      {
        width: 1080,
        height: 1350,
        relativeMode: false,
        deltaW: -840,
        deltaH: 270,
        aspectLocked: false,
        anchor: "top_center",
        fillMode: "transparent",
        fillHex: "#141518",
      },
    );
    expect(diff.count).toBe(4);
    expect(diff.fields).toEqual(["width", "height", "anchor", "fillMode"]);
    expect(diff.dimensionLabel).toBe("-840×+270 px");
  });

  it("シナリオ 4: 3 形式仕様書書出（BOM・数式防御・0 件ガード・内部 ID/パス非露出）と安全 JSON 取込", () => {
    const plan = computeCanvasResizePlan({
      currentWidth: 1920,
      currentHeight: 1080,
      targetWidth: 1200,
      targetHeight: 630,
      anchor: "top_center",
      fillMode: "solid",
      fillHex: "#FFFFFF",
    });

    // 0 件時の JSON 書き出しガード
    const emptyJson = formatCanvasSizePackJson([]);
    expect(emptyJson.ok).toBe(false);
    expect(emptyJson.error).toContain("0件");

    // 危険文字列・絶対パスを含む規格を作成
    const res1 = createCanvasSizeSpec(
      {
        label: "=SUM(A1:A2)",
        memo: "保存先 /home/dev/project/out.png",
        width: 1200,
        height: 630,
        anchor: "top_center",
        fillMode: "solid",
        fillHex: "#FFFFFF",
        favorite: true,
      },
      [],
      2000,
    );
    expect(res1.ok).toBe(true);
    if (!res1.ok) return;

    // Markdown: 変更計画・独自規格・絶対パス非露出
    const md = formatCanvasSizePlanMarkdown(plan, res1.nextSpecs);
    expect(md).toContain("# キャンバスサイズ・余白変更 仕様書");
    expect(md).toContain("1200×630");
    expect(md).not.toContain("/home/dev");

    // CSV: UTF-8 BOM 先頭 + 数式インジェクション防御
    const csv = formatCanvasSizePlanCsv(plan, res1.nextSpecs);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain(`"'=SUM(A1:A2)"`);
    expect(csv).not.toContain("/home/dev");
    expect(escapeCsvFormulaCell("+123")).toBe(`"'+123"`);
    expect(escapeCsvFormulaCell("@cmd")).toBe(`"'@cmd"`);
    expect(escapeCsvFormulaCell("-5")).toBe(`"'-5"`);

    // JSON: schema 一致・内部 id 非混入・絶対パス非混入
    const packed = formatCanvasSizePackJson(res1.nextSpecs, "2026-12-23T00:00:00.000Z");
    expect(packed.ok).toBe(true);
    expect(packed.json).toContain(CANVAS_SIZE_PACK_SCHEMA);
    expect(packed.json).not.toContain(`"id"`);
    expect(packed.json).not.toContain("/home/dev");

    // 破損 JSON / 誤スキーマ防御
    expect(importCanvasSizePackJson("{bad", res1.nextSpecs, "skip").ok).toBe(false);
    expect(
      importCanvasSizePackJson(
        JSON.stringify({ schema: "other.v1", version: 1, specs: [] }),
        res1.nextSpecs,
        "skip",
      ).ok,
    ).toBe(false);

    // 混合パック（新規・既存重複・6種定番同名・範囲外・非有限・不正アンカー・不正色・内部 ID 混入）
    const mixedPack = JSON.stringify({
      schema: CANVAS_SIZE_PACK_SCHEMA,
      version: 1,
      specs: [
        {
          id: "injected_internal_id",
          label: "新規バナー",
          memo: "テストメモ C:\\Users\\bob\\a.png",
          width: 1080,
          height: 1080,
          anchor: "center",
          fillMode: "transparent",
          fillHex: "#141518",
          favorite: false,
        },
        {
          label: "=SUM(A1:A2)",
          memo: "更新後メモ",
          width: 1600,
          height: 900,
          anchor: "bottom_right",
          fillMode: "blur_fit",
          fillHex: "#000000",
          favorite: false,
        },
        {
          label: PHOTO_CANVAS_SIZE_PRESETS[0].label,
          memo: "定番衝突",
          width: 1280,
          height: 720,
          anchor: "center",
          fillMode: "solid",
          fillHex: "#141518",
        },
        {
          label: "範囲外",
          width: 10,
          height: 1000,
          anchor: "center",
          fillMode: "solid",
          fillHex: "#141518",
        },
        {
          label: "不正アンカー",
          width: 1000,
          height: 1000,
          anchor: "invalid_pos",
          fillMode: "solid",
          fillHex: "#141518",
        },
        {
          label: "不正色",
          width: 1000,
          height: 1000,
          anchor: "center",
          fillMode: "solid",
          fillHex: "#ZZZ",
        },
      ],
    });

    // skip 方針
    const skipRes = importCanvasSizePackJson(mixedPack, res1.nextSpecs, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 0,
      skipped: 2,
      rejected: 3,
    });
    const addedSpec = skipRes.nextSpecs.find((item) => item.label === "新規バナー");
    expect(addedSpec).toBeDefined();
    expect(addedSpec?.id).not.toBe("injected_internal_id");
    expect(addedSpec?.memo).not.toContain("C:\\Users\\bob");

    // overwrite 方針（定番 6 種は上書きされずスキップ保護）
    const overwriteRes = importCanvasSizePackJson(mixedPack, res1.nextSpecs, "overwrite");
    expect(overwriteRes.summary).toEqual({
      added: 1,
      overwritten: 1,
      renamed: 0,
      skipped: 1,
      rejected: 3,
    });
    expect(overwriteRes.nextSpecs.find((item) => item.label === "=SUM(A1:A2)")?.width).toBe(1600);

    // rename 方針（重複＆定番衝突も別名保存で取り込み）
    const renameRes = importCanvasSizePackJson(mixedPack, res1.nextSpecs, "rename");
    expect(renameRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 2,
      skipped: 0,
      rejected: 3,
    });
  });
});
