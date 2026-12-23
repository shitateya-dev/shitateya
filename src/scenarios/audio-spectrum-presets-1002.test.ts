import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AudioSpectrumPhasePanel } from "../features/audio/AudioSpectrumPhasePanel";
import { createDefaultFairlightChain } from "../features/audio/audioDspTypes";
import { synthesizePreviewSpectrumFromRack } from "../features/audio/audioSpectrumPhaseEngine";
import {
  addSpectrumPreset,
  BUILT_IN_SPECTRUM_PRESETS,
  buildSpectrumCsvReport,
  buildSpectrumJsonPack,
  buildSpectrumMarkdownReport,
  captureSpectrumSnapshot,
  computeSpectrumAbDiff,
  createSpectrumHistory,
  DEFAULT_SPECTRUM_SETTINGS,
  deleteSpectrumPreset,
  filterAndSortSpectrumPresets,
  hasInternalLeak,
  importSpectrumJsonPack,
  loadSpectrumPresets,
  MAX_SPECTRUM_HISTORY,
  pushSpectrumHistory,
  redoSpectrumHistory,
  SPECTRUM_PACK_SCHEMA,
  SPECTRUM_PACK_VERSION,
  SPECTRUM_PRESETS_STORAGE_KEY,
  type SpectrumStorageLike,
  saveSpectrumPresets,
  toggleFavoriteSpectrumPreset,
  undoSpectrumHistory,
} from "../features/audio/audioSpectrumPresetsStore";

function makeMemoryStorage(): SpectrumStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe("Issue #1002: スペクトラム解析・位相計の配色統一・監視基準管理・2案比較・診断表共有", () => {
  it("シナリオ 1: 31バンドグラフと位相計が固定暗色を廃してテーマ連動トークンで描画され、禁則スタイルを含まない", () => {
    const chain = createDefaultFairlightChain();
    const html = renderToStaticMarkup(
      createElement(AudioSpectrumPhasePanel, {
        chain,
        defaultOpen: true,
        livePhaseResult: {
          correlation: 0.1,
          balanceLR: 0,
          midEnergyDb: -18,
          sideEnergyDb: -14,
          monoStatus: "広がり広め",
          isSilent: false,
        },
      }),
    );

    expect(html).toContain('fill="var(--bg-panel)"');
    expect(html).toContain('fill="var(--bg-canvas)"');
    expect(html).toContain('data-testid="spectrum-ops-bar"');
    expect(html).toContain('data-phase-warn="true"');
    expect(html).toContain("設定しきい値未満");
    expect(html).not.toContain("#13161b");
    expect(html).not.toContain("var(--meter-well-bg)");
    expect(html).not.toContain("text-[var(--text-muted)]");
    expect(html).not.toMatch(/font-size="[789](\.\d+)?"/);
    expect(hasInternalLeak(html)).toBe(false);

    const src = readFileSync(
      resolve(process.cwd(), "src/features/audio/AudioSpectrumPhasePanel.tsx"),
      "utf8",
    );
    expect(src).not.toContain("#13161b");
    expect(src).not.toContain("meter-well-bg");
    expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])\b/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-\d+/);
    // 共有ドロワー閉じ時は「重複時の扱い」ラベル 0 件（開時は単一 1 件）
    expect(html).not.toContain("重複時の扱い");
    expect((src.match(/重複時の扱い/g) ?? []).length).toBe(1);
  });

  it("シナリオ 2: 既定4種の誤削除・上書きを保護し、独自監視基準の永続化・破損復旧・★先頭固定・検索が機能する", () => {
    const storage = makeMemoryStorage();
    const initial = loadSpectrumPresets(storage);
    expect(initial).toHaveLength(BUILT_IN_SPECTRUM_PRESETS.length);

    // 既定名での上書き拒否 & 削除拒否
    const collision = addSpectrumPreset(initial, {
      name: "放送納品検品",
      memo: "上書き試行",
      settings: DEFAULT_SPECTRUM_SETTINGS,
    });
    expect(collision.ok).toBe(false);
    const delBuiltIn = deleteSpectrumPreset(initial, initial[0].id);
    expect(delBuiltIn.ok).toBe(false);

    // 独自基準を2件保存し、1件を★固定
    const added1 = addSpectrumPreset(initial, {
      name: "対談BGM控えめ検品",
      memo: "収録後チェック wb_secret_1 /home/user/a.wav",
      settings: {
        displayMode: "curve",
        focusBand: "voice",
        phaseWarnThreshold: 0.55,
        peakPolicy: "slow",
      },
    });
    expect(added1.ok).toBe(true);
    const added2 = addSpectrumPreset(added1.presets, {
      name: "効果音ピーク監視",
      memo: "瞬時ピーク固定",
      settings: {
        displayMode: "bars",
        focusBand: "high",
        phaseWarnThreshold: 0.25,
        peakPolicy: "hold",
      },
    });
    expect(added2.ok).toBe(true);

    // 内部記号・絶対パスが保存メモから除去される
    const saved1 = added2.presets.find((p) => p.name === "対談BGM控えめ検品");
    expect(saved1?.memo).not.toContain("wb_secret_1");
    expect(saved1?.memo).not.toContain("/home/user/");

    const pinned = toggleFavoriteSpectrumPreset(added2.presets, added1.affectedId ?? "");
    expect(pinned.ok).toBe(true);
    expect(saveSpectrumPresets(pinned.presets, storage)).toBe(true);

    // 再読込して永続化復元 + ★先頭固定 + 検索確認
    const reloaded = loadSpectrumPresets(storage);
    const sorted = filterAndSortSpectrumPresets(reloaded, "");
    expect(sorted[0].name).toBe("対談BGM控えめ検品");
    expect(sorted[0].favorite).toBe(true);

    const searched = filterAndSortSpectrumPresets(reloaded, "瞬時ピーク");
    expect(searched).toHaveLength(1);
    expect(searched[0].name).toBe("効果音ピーク監視");

    // 独自基準の削除は許可
    const deleted = deleteSpectrumPreset(reloaded, added2.affectedId ?? "");
    expect(deleted.ok).toBe(true);

    // 破損 JSON からの安全復旧
    storage.setItem(SPECTRUM_PRESETS_STORAGE_KEY, "{broken-json");
    const recovered = loadSpectrumPresets(storage);
    expect(recovered).toHaveLength(BUILT_IN_SPECTRUM_PRESETS.length);
  });

  it("シナリオ 3: A/B計測スナップショットの差分算出と最大50段階の専用履歴が正しく動作する", () => {
    const chain = createDefaultFairlightChain();
    const preview = synthesizePreviewSpectrumFromRack(chain, {
      sourceId: "vocal_formant",
      isPlaying: false,
    });
    const modifiedBands = preview.bands.map((b, i) =>
      i < 5 ? { ...b, levelDb: Math.max(-72, b.levelDb - 4) } : b,
    );
    const snapA = captureSpectrumSnapshot("案A", preview.bands, preview.phase, {
      displayMode: "bars",
      focusBand: "all",
      phaseWarnThreshold: 0.35,
      peakPolicy: "standard",
    });
    const snapB = captureSpectrumSnapshot(
      "案B",
      modifiedBands,
      { ...preview.phase, correlation: 0.5 },
      {
        displayMode: "curve",
        focusBand: "voice",
        phaseWarnThreshold: 0.5,
        peakPolicy: "hold",
      },
    );

    const diff = computeSpectrumAbDiff(snapA, snapB);
    expect(diff).not.toBeNull();
    expect(diff?.changedBandCount).toBe(5);
    expect(diff?.maxBandAbsDeltaDb).toBeCloseTo(4, 1);
    expect(diff?.settingsDiffCount).toBe(4);
    expect(computeSpectrumAbDiff(snapA, null)).toBeNull();

    // 非有限値の安全化
    const safeSnap = captureSpectrumSnapshot(
      "安全",
      modifiedBands.map((b) => ({ ...b, levelDb: Number.NaN })),
      {
        ...preview.phase,
        correlation: Number.POSITIVE_INFINITY,
        balanceLR: Number.NEGATIVE_INFINITY,
        midEnergyDb: Number.NaN,
        sideEnergyDb: Number.NaN,
      },
      DEFAULT_SPECTRUM_SETTINGS,
    );
    expect(Number.isFinite(safeSnap.correlation)).toBe(true);
    expect(Number.isFinite(safeSnap.balanceLR)).toBe(true);
    expect(safeSnap.bands.every((b) => Number.isFinite(b.levelDb))).toBe(true);

    // 50 段階上限 & 同値重複抑止 & 戻す/やり直し
    let hist = createSpectrumHistory(DEFAULT_SPECTRUM_SETTINGS);
    hist = pushSpectrumHistory(hist, DEFAULT_SPECTRUM_SETTINGS);
    expect(hist.past).toHaveLength(0);
    for (let i = 1; i <= 55; i++) {
      hist = pushSpectrumHistory(
        hist,
        {
          ...DEFAULT_SPECTRUM_SETTINGS,
          phaseWarnThreshold: Number(((i % 9) * 0.1).toFixed(2)),
        },
        MAX_SPECTRUM_HISTORY,
      );
    }
    expect(hist.past).toHaveLength(MAX_SPECTRUM_HISTORY);
    const beforeUndo = hist.present;
    const undone = undoSpectrumHistory(hist);
    expect(undone.future).toHaveLength(1);
    expect(undoSpectrumHistory(createSpectrumHistory(DEFAULT_SPECTRUM_SETTINGS)).past).toHaveLength(
      0,
    );
    const redone = redoSpectrumHistory(undone);
    expect(redone.present).toEqual(beforeUndo);
  });

  it("シナリオ 4: 3形式診断表（MD/BOM付CSV数式防御/JSON 0件案内）と重複3方針・異常値補正付きJSON読込が安全に動作する", () => {
    const chain = createDefaultFairlightChain();
    const preview = synthesizePreviewSpectrumFromRack(chain, {
      sourceId: "vocal_formant",
      isPlaying: false,
    });
    const basePresets = loadSpectrumPresets(null);

    // 独自 0 件時の JSON 案内
    const emptyPack = buildSpectrumJsonPack({
      bands: preview.bands,
      phase: preview.phase,
      settings: DEFAULT_SPECTRUM_SETTINGS,
      presets: basePresets,
    });
    expect(emptyPack.customCount).toBe(0);
    expect(emptyPack.warning).toContain("0 件");
    expect(hasInternalLeak(emptyPack.json)).toBe(false);

    // 数式インジェクション文字 & 内部 ID を含む基準名・メモ
    const withCustom = addSpectrumPreset(basePresets, {
      name: "=SUM(1,2)テスト",
      memo: "@cmd clip_abc999 C:\\secret\\file.wav",
      settings: {
        displayMode: "curve",
        focusBand: "voice",
        phaseWarnThreshold: 0.45,
        peakPolicy: "slow",
      },
    });
    expect(withCustom.ok).toBe(true);

    const md = buildSpectrumMarkdownReport({
      bands: preview.bands,
      phase: preview.phase,
      settings: DEFAULT_SPECTRUM_SETTINGS,
      presets: withCustom.presets,
    });
    expect(md).toContain("# スペクトラム解析・位相診断レポート");
    expect(hasInternalLeak(md)).toBe(false);

    const csv = buildSpectrumCsvReport({
      bands: preview.bands,
      phase: preview.phase,
      settings: DEFAULT_SPECTRUM_SETTINGS,
      presets: withCustom.presets,
    });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=SUM(1,2)テスト");
    expect(hasInternalLeak(csv)).toBe(false);

    // JSON 取り込み: 破損入力・スキーマ不一致拒否
    expect(importSpectrumJsonPack("{bad", withCustom.presets, "skip").ok).toBe(false);
    expect(
      importSpectrumJsonPack(
        JSON.stringify({ schema: "wrong", version: 99, presets: [] }),
        withCustom.presets,
        "skip",
      ).ok,
    ).toBe(false);

    // 重複 3 方針 + 範囲外/非有限/不正列挙/制御文字の正規化
    const incomingJson = JSON.stringify({
      schema: SPECTRUM_PACK_SCHEMA,
      version: SPECTRUM_PACK_VERSION,
      presets: [
        {
          name: "=SUM(1,2)テスト\u0007",
          memo: "更新メモ",
          favorite: true,
          settings: {
            displayMode: "invalid",
            focusBand: "bogus",
            phaseWarnThreshold: 999,
            peakPolicy: "nope",
          },
        },
        {
          name: "放送納品検品",
          memo: "既定衝突",
          settings: {
            displayMode: "curve",
            focusBand: "voice",
            phaseWarnThreshold: -5,
            peakPolicy: "hold",
          },
        },
      ],
    });

    const skipped = importSpectrumJsonPack(incomingJson, withCustom.presets, "skip");
    expect(skipped.ok).toBe(true);
    expect(skipped.skipped).toBe(2);

    const overwritten = importSpectrumJsonPack(incomingJson, withCustom.presets, "overwrite");
    expect(overwritten.ok).toBe(true);
    expect(overwritten.overwritten).toBe(1);
    expect(overwritten.skipped).toBe(1);
    const updated = overwritten.presets.find((p) => p.name === "=SUM(1,2)テスト");
    expect(updated?.memo).toBe("更新メモ");
    expect(updated?.settings.displayMode).toBe("bars");
    expect(updated?.settings.focusBand).toBe("all");
    expect(updated?.settings.phaseWarnThreshold).toBe(0.9);

    const renamed = importSpectrumJsonPack(incomingJson, withCustom.presets, "rename");
    expect(renamed.ok).toBe(true);
    expect(renamed.renamed).toBe(2);
    expect(renamed.presets.some((p) => p.name.includes("放送納品検品 (2)"))).toBe(true);
  });
});
