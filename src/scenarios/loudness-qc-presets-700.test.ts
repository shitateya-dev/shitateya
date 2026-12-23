import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createDefaultFairlightChain } from "../features/audio/audioDspTypes";
import { LoudnessMasteringPanel } from "../features/audio/LoudnessMasteringPanel";
import {
  LOUDNESS_STANDARDS,
  type LoudnessAnalysisResult,
} from "../features/audio/loudnessMasteringEngine";
import {
  appendLoudnessHistory,
  compareLatestHistoryPair,
  countActiveFavoriteLoudnessSpecs,
  createLoudnessHistoryEntry,
  deleteCustomLoudnessSpec,
  evaluateLoudnessQc,
  exportCustomLoudnessSpecsJson,
  formatLoudnessQcCsv,
  formatLoudnessQcMarkdown,
  importCustomLoudnessSpecsJson,
  loadCustomLoudnessSpecs,
  loadFavoriteLoudnessSpecIds,
  loadLoudnessHistory,
  MAX_LOUDNESS_HISTORY,
  saveCustomLoudnessSpec,
  toggleFavoriteLoudnessSpecId,
} from "../features/audio/loudnessPresetStore";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function makeAnalysis(overrides?: Partial<LoudnessAnalysisResult>): LoudnessAnalysisResult {
  return {
    integratedLufs: -14.2,
    shortTermLufs: -13.8,
    momentaryLufs: -12.5,
    lraLu: 7.4,
    truePeakDbtp: -1.4,
    isClipping: false,
    isSilent: false,
    ...overrides,
  } as LoudnessAnalysisResult;
}

describe("シナリオ: Audio ラウドネス独自納品規格・測定履歴比較・QC 報告書・JSON 共有 (#700)", () => {
  it("1. 独自納品規格の保存・お気に入り・削除・既定 4 規格保護・孤立 ID 除外・破損データ復旧", () => {
    const storage = createMemoryStorage();
    storage.setItem("shitateya.audio.customLoudnessSpecs.v1", "{corrupt");
    storage.setItem("shitateya.audio.favoriteLoudnessSpecs.v1", "{corrupt");
    storage.setItem("shitateya.audio.loudnessHistory.v1", "{corrupt");
    expect(loadCustomLoudnessSpecs(storage)).toEqual([]);
    expect(loadFavoriteLoudnessSpecIds(storage)).toEqual([]);
    expect(loadLoudnessHistory(storage)).toEqual([]);

    // Empty name & built-in duplicate name rejected
    expect(
      saveCustomLoudnessSpec(
        { name: "  ", targetLufs: -18, maxTruePeakDbtp: -1.5, toleranceLu: 0.5, maxLraLu: 8 },
        [],
        storage,
      ).ok,
    ).toBe(false);
    expect(
      saveCustomLoudnessSpec(
        {
          name: ` ${LOUDNESS_STANDARDS[0].label} `,
          targetLufs: -18,
          maxTruePeakDbtp: -1.5,
          toleranceLu: 0.5,
          maxLraLu: 8,
        },
        [],
        storage,
      ).ok,
    ).toBe(false);

    // Extreme values clamped safely
    const saved = saveCustomLoudnessSpec(
      {
        name: "テレビCM納品",
        targetLufs: -99,
        maxTruePeakDbtp: 5,
        toleranceLu: 0,
        maxLraLu: 99,
        note: "広告局提出用",
      },
      [],
      storage,
    );
    expect(saved.ok).toBe(true);
    expect(saved.spec?.targetLufs).toBe(-48);
    expect(saved.spec?.maxTruePeakDbtp).toBe(0);
    expect(saved.spec?.toleranceLu).toBe(0.1);
    expect(saved.spec?.maxLraLu).toBe(30);

    // Built-in delete protected
    expect(deleteCustomLoudnessSpec("youtube", saved.specs ?? [], storage).ok).toBe(false);

    // Favorite & orphan exclusion
    const specId = saved.spec?.id ?? "";
    let favs = toggleFavoriteLoudnessSpecId(specId, [], storage);
    favs = toggleFavoriteLoudnessSpecId("youtube", favs, storage);
    expect(countActiveFavoriteLoudnessSpecs(saved.specs ?? [], favs)).toBe(2);

    const del = deleteCustomLoudnessSpec(specId, saved.specs ?? [], storage);
    expect(del.ok).toBe(true);
    expect(countActiveFavoriteLoudnessSpecs(del.specs, favs)).toBe(1);
  });

  it("2. 独自納品規格が実際の合否判定（合格/注意/不合格/無音）を駆動する", () => {
    const strictSpec = {
      name: "厳格放送規格",
      targetLufs: -23.0,
      maxTruePeakDbtp: -2.0,
      toleranceLu: 0.5,
      maxLraLu: 8.0,
    };

    expect(
      evaluateLoudnessQc(
        makeAnalysis({ integratedLufs: -23.1, truePeakDbtp: -2.5, lraLu: 6 }),
        strictSpec,
      ).status,
    ).toBe("pass");
    expect(
      evaluateLoudnessQc(
        makeAnalysis({ integratedLufs: -23.1, truePeakDbtp: -2.5, lraLu: 10 }),
        strictSpec,
      ).status,
    ).toBe("warn");
    expect(
      evaluateLoudnessQc(
        makeAnalysis({ integratedLufs: -18.0, truePeakDbtp: -2.5, lraLu: 6 }),
        strictSpec,
      ).status,
    ).toBe("fail");
    expect(
      evaluateLoudnessQc(
        makeAnalysis({ integratedLufs: -23.0, truePeakDbtp: -1.0, lraLu: 6 }),
        strictSpec,
      ).status,
    ).toBe("fail");

    const silentEval = evaluateLoudnessQc(
      makeAnalysis({
        isSilent: true,
        integratedLufs: Number.NEGATIVE_INFINITY,
        truePeakDbtp: Number.NEGATIVE_INFINITY,
      }),
      strictSpec,
    );
    expect(silentEval.status).toBe("silent");
    expect(silentEval.statusJa).toBe("未計測（無音）");
  });

  it("3. 測定履歴スナップショットの記録・上限管理・前後差分比較", () => {
    const storage = createMemoryStorage();
    const spec = {
      name: "配信番組",
      targetLufs: -14,
      maxTruePeakDbtp: -1,
      toleranceLu: 1,
      maxLraLu: 12,
    };

    const e1 = createLoudnessHistoryEntry(
      "measure",
      makeAnalysis({ integratedLufs: -18.5, truePeakDbtp: -4.0, lraLu: 9.0 }),
      spec,
      null,
      new Set(),
    );
    const e2 = createLoudnessHistoryEntry(
      "normalize",
      makeAnalysis({ integratedLufs: -14.1, truePeakDbtp: -1.2, lraLu: 8.5 }),
      spec,
      4.4,
      new Set([e1.id]),
    );
    let list = appendLoudnessHistory(e1, [], storage);
    list = appendLoudnessHistory(e2, list, storage);

    const diff = compareLatestHistoryPair(list);
    expect(diff).not.toBeNull();
    expect(diff?.lufsDelta).toBe(4.4);
    expect(diff?.tpDelta).toBe(2.8);
    expect(diff?.lraDelta).toBe(-0.5);

    // Cap enforcement
    for (let i = 0; i < MAX_LOUDNESS_HISTORY + 10; i += 1) {
      const en = createLoudnessHistoryEntry("measure", makeAnalysis(), spec, null, new Set());
      list = appendLoudnessHistory(en, list, storage);
    }
    expect(list).toHaveLength(MAX_LOUDNESS_HISTORY);
  });

  it("4. 納品前音圧チェック報告書（Markdown / BOM付き CSV）の特殊文字保護・無音安全・内部 ID 非露出", () => {
    const specWithSpecials = {
      name: 'CM|案"A",改行\nあり',
      targetLufs: -14,
      maxTruePeakDbtp: -1,
      toleranceLu: 1,
      maxLraLu: 12,
      note: "備考|A\nB",
    };
    const silent = makeAnalysis({
      isSilent: true,
      integratedLufs: Number.NEGATIVE_INFINITY,
      shortTermLufs: Number.NEGATIVE_INFINITY,
      momentaryLufs: Number.NEGATIVE_INFINITY,
      truePeakDbtp: Number.NEGATIVE_INFINITY,
      lraLu: 0,
    });

    const md = formatLoudnessQcMarkdown({
      spec: specWithSpecials,
      analysis: silent,
      history: [],
      targetLabel: "マスター",
    });
    expect(md).toContain("未計測（無音）");
    expect(md).toContain("\\|");
    expect(md).toContain("まだ測定履歴はありません。");
    expect(md).not.toContain("NaN");
    expect(md).not.toContain("lspec_");
    expect(md).not.toContain("lhist_");

    const csv = formatLoudnessQcCsv({
      spec: specWithSpecials,
      analysis: silent,
      history: [],
    });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('""A""');
    expect(csv).not.toContain("NaN");
    expect(csv).not.toContain("lspec_");
  });

  it("5. JSON 規格パック往復一致・重複3モード・既定4規格上書き保護・上書き時のお気に入り維持", () => {
    expect(exportCustomLoudnessSpecsJson([]).ok).toBe(false);

    const saved = saveCustomLoudnessSpec(
      { name: "番組A", targetLufs: -16, maxTruePeakDbtp: -1.5, toleranceLu: 0.8, maxLraLu: 10 },
      [],
      null,
    );
    const list = saved.specs ?? [];
    const origId = saved.spec?.id ?? "";
    const exp = exportCustomLoudnessSpecsJson(list);
    expect(exp.ok).toBe(true);

    // Round-trip
    const rt = importCustomLoudnessSpecsJson(exp.json ?? "", [], "rename");
    expect(rt.ok).toBe(true);
    expect(rt.addedCount).toBe(1);
    expect(rt.nextSpecs[0].name).toBe("番組A");

    // Overwrite preserves original ID (so favorites persist!)
    const modJson = JSON.stringify({
      specs: [
        { name: "番組A", targetLufs: -18, maxTruePeakDbtp: -2.0, toleranceLu: 0.5, maxLraLu: 8 },
      ],
    });
    const ov = importCustomLoudnessSpecsJson(modJson, list, "overwrite");
    expect(ov.ok).toBe(true);
    expect(ov.overwrittenCount).toBe(1);
    expect(ov.nextSpecs[0].id).toBe(origId);
    expect(ov.nextSpecs[0].targetLufs).toBe(-18);

    // Skip duplicate
    const sk = importCustomLoudnessSpecsJson(modJson, list, "skip");
    expect(sk.ok).toBe(false);
    expect(sk.skippedDuplicate).toBe(1);

    // Built-in 4 standards can NEVER be overwritten!
    const builtinAttack = JSON.stringify({
      specs: [{ name: LOUDNESS_STANDARDS[0].label, targetLufs: -5, maxTruePeakDbtp: 0 }],
    });
    const attackRes = importCustomLoudnessSpecsJson(builtinAttack, list, "overwrite");
    expect(attackRes.ok).toBe(false);
    expect(attackRes.overwrittenCount).toBe(0);
    expect(attackRes.skippedDuplicate).toBe(1);

    // Corrupt JSON safe fail
    expect(importCustomLoudnessSpecsJson("{bad", list).ok).toBe(false);
  });

  it("6. LoudnessMasteringPanel SSR 描画で全 QC 領域が表示され、内部 ID 露出なし", () => {
    const html = renderToStaticMarkup(
      createElement(LoudnessMasteringPanel, {
        chain: createDefaultFairlightChain(),
        standardId: "youtube",
        onSelectStandard: () => {},
        activeMasteringPresetId: null,
        onApplyMasteringPreset: () => {},
        abCompareMode: "mastered",
        onToggleAbCompare: () => {},
        onAutoNormalize: () => {},
        storage: createMemoryStorage(),
      }),
    );
    expect(html).toContain("独自納品規格");
    expect(html).toContain("測定履歴・前後比較");
    expect(html).toContain("納品前音圧チェック報告書");
    expect(html).toContain("独自規格パック JSON 共有");
    expect(html).not.toContain("lspec_");
    expect(html).not.toContain("lhist_");
  });

  it("7. 独自納品規格の適用時にメーター上部目標・基準線・クリップ判定・既定ボタン状態がすべて独自規格へ同期する", () => {
    const storage = createMemoryStorage();
    const saved = saveCustomLoudnessSpec(
      {
        name: "テレビCM納品",
        targetLufs: -18.0,
        maxTruePeakDbtp: -1.5,
        toleranceLu: 0.5,
        maxLraLu: 10.0,
      },
      [],
      storage,
    );
    const customId = saved.spec?.id ?? "";
    const html = renderToStaticMarkup(
      createElement(LoudnessMasteringPanel, {
        chain: createDefaultFairlightChain(),
        standardId: "youtube",
        onSelectStandard: () => {},
        activeMasteringPresetId: null,
        onApplyMasteringPreset: () => {},
        abCompareMode: "mastered",
        onToggleAbCompare: () => {},
        onAutoNormalize: () => {},
        liveAnalysis: makeAnalysis({
          integratedLufs: -18.0,
          truePeakDbtp: -1.2,
          isClipping: false,
        }),
        storage,
        initialActiveCustomSpecId: customId,
      }),
    );

    // Top meter displays custom target (-18.0 LUFS / -1.5 dBTP) and target marker tooltip matches
    expect(html).toContain("-18.0 LUFS");
    expect(html).toContain("天井 -1.5 dBTP");
    expect(html).toContain('title="目標基準線 -18.0 LUFS"');
    // Built-in YouTube -14 button is NOT highlighted while custom spec is active
    expect(html).toMatch(/data-testid="loudness-standard-youtube"[^>]*aria-pressed="false"/);
    // -1.2 dBTP exceeds custom ceiling -1.5 dBTP -> FAIL status (not pass against YouTube -1.0!)
    expect(html).toContain("判定: 不合格");
  });
});
