import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { VoiceCleanupPanel } from "../features/audio/VoiceCleanupPanel";
import {
  countVoiceCleanupSpecDiffFields,
  createVoiceCleanupSpecFromPreset,
  VOICE_CLEANUP_PRESETS,
} from "../features/audio/voiceCleanupEngine";
import {
  EMPTY_VOICE_CLEANUP_AB_STATE,
  exportVoiceCleanupPresetPackJson,
  filterCustomVoiceCleanupPresets,
  getVoiceCleanupPresetStoreState,
  VOICE_CLEANUP_PACK_SCHEMA,
  VOICE_CLEANUP_PRESETS_STORAGE_KEY,
  VOICE_CLEANUP_UNDO_LIMIT,
  voiceCleanupPresetActions,
} from "../features/audio/voiceCleanupPresetStore";
import {
  makeVoiceCleanupStorageKey,
  voiceCleanupActions,
} from "../features/audio/voiceCleanupStore";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe("音声クリア化・ノイズ除去の自作設定管理・横断コピー貼付・2案比較・取り消し・共有 (Issue #728)", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    voiceCleanupActions.resetStoreForTests(true);
    voiceCleanupPresetActions.resetStoreForTests(true);
  });

  it("シナリオ 1: 自作整音プリセットの保存・メモ・お気に入り固定・検索・適用・削除・既定保護・破損復旧", () => {
    const project = "proj-728";
    const trackA = "track-a";

    // 空名・既定5種名衝突の拒否
    const emptyRes = voiceCleanupPresetActions.saveCustomPreset(
      "   ",
      "メモ",
      createVoiceCleanupSpecFromPreset("interview_indoor"),
    );
    expect(emptyRes.ok).toBe(false);

    for (const builtIn of VOICE_CLEANUP_PRESETS) {
      const collision = voiceCleanupPresetActions.saveCustomPreset(
        ` ${builtIn.label} `,
        "衝突",
        createVoiceCleanupSpecFromPreset(builtIn.id),
      );
      expect(collision.ok).toBe(false);
    }

    // 2件保存＋重複名拒否（前後空白・大小文字正規化）
    const specA = {
      ...createVoiceCleanupSpecFromPreset("narration_deess"),
      deEsserReductionDb: 9.5,
      humRemovalMode: "60hz_west_jp" as const,
    };
    const saveA = voiceCleanupPresetActions.saveCustomPreset(
      "ナレーターA・自宅収録",
      "近接マイク・歯擦音強め",
      specA,
    );
    expect(saveA.ok).toBe(true);
    expect(saveA.preset).toBeDefined();

    const dupRes = voiceCleanupPresetActions.saveCustomPreset(
      "  ナレーターA・自宅収録  ",
      "重複",
      specA,
    );
    expect(dupRes.ok).toBe(false);

    const specB = createVoiceCleanupSpecFromPreset("outdoor_wind");
    const saveB = voiceCleanupPresetActions.saveCustomPreset(
      "外ロケ・風切り対策B",
      "強風・ピンマイク",
      specB,
    );
    expect(saveB.ok).toBe(true);

    // 片方をお気に入り固定 → 先頭固定＆絞込
    const idB = saveB.preset?.id ?? "";
    expect(voiceCleanupPresetActions.toggleFavorite(idB)).toBe(true);
    const ordered = filterCustomVoiceCleanupPresets(
      getVoiceCleanupPresetStoreState().presets,
      "",
      false,
    );
    expect(ordered.map((p) => p.name)).toEqual(["外ロケ・風切り対策B", "ナレーターA・自宅収録"]);
    expect(
      filterCustomVoiceCleanupPresets(getVoiceCleanupPresetStoreState().presets, "", true).map(
        (p) => p.name,
      ),
    ).toEqual(["外ロケ・風切り対策B"]);

    // メモ検索・名前検索
    expect(
      filterCustomVoiceCleanupPresets(
        getVoiceCleanupPresetStoreState().presets,
        "歯擦音強め",
        false,
      ).map((p) => p.name),
    ).toEqual(["ナレーターA・自宅収録"]);

    // 永続化と再読込（孤立お気に入りID自動除外）
    const rawStored = JSON.parse(
      globalThis.localStorage.getItem(VOICE_CLEANUP_PRESETS_STORAGE_KEY) ?? "{}",
    ) as { favoriteIds?: string[] };
    rawStored.favoriteIds = [...(rawStored.favoriteIds ?? []), "orphan_missing_id"];
    globalThis.localStorage.setItem(VOICE_CLEANUP_PRESETS_STORAGE_KEY, JSON.stringify(rawStored));

    voiceCleanupPresetActions.resetStoreForTests(false);
    voiceCleanupPresetActions.hydrateFromStorage();
    const hydrated = getVoiceCleanupPresetStoreState().presets;
    expect(hydrated).toHaveLength(2);
    expect(hydrated[0].name).toBe("外ロケ・風切り対策B");
    expect(hydrated[0].favorite).toBe(true);
    expect(hydrated[1].params.humRemovalMode).toBe("60hz_west_jp");

    // 適用 & 削除（既定5種IDは削除不能）
    expect(voiceCleanupPresetActions.deleteCustomPreset(VOICE_CLEANUP_PRESETS[0].id)).toBe(false);
    expect(voiceCleanupPresetActions.deleteCustomPreset(hydrated[0].id)).toBe(true);
    expect(getVoiceCleanupPresetStoreState().presets).toHaveLength(1);

    // 破損 JSON 安全復旧
    globalThis.localStorage.setItem(VOICE_CLEANUP_PRESETS_STORAGE_KEY, "{broken-json");
    voiceCleanupPresetActions.hydrateFromStorage();
    expect(getVoiceCleanupPresetStoreState().presets).toEqual([]);

    // トラック側も初期のまま破損せず使える
    expect(voiceCleanupActions.getTrackState(project, trackA).spec.enabled).toBe(false);
  });

  it("シナリオ 2: トラック横断コピー＆貼り付け（未コピー無効・複製独立・無変化Undo抑止）", () => {
    const project = "proj-copy";
    const track1 = "v_host";
    const track2 = "v_guest";

    // 未コピー時のUI描画: 貼り付けボタンが disabled + 不透明無効トークン
    const beforeHtml = renderToStaticMarkup(
      createElement(VoiceCleanupPanel, {
        projectId: project,
        trackId: track2,
        defaultOpen: true,
      }),
    );
    expect(beforeHtml).toContain('data-testid="voice-cleanup-paste-btn"');
    expect(beforeHtml).toMatch(/data-testid="voice-cleanup-paste-btn"[^>]*disabled=""/);
    expect(beforeHtml).toContain("disabled:text-[var(--select-fg-disabled)]");

    // トラック1を設定してコピー
    const hostState = voiceCleanupActions.applyPreset(project, track1, "podcast_clarity");
    voiceCleanupPresetActions.copySpec(hostState.spec);

    // コピー後にトラック1を変更してもクリップボードは変わらない
    voiceCleanupActions.updateSpec(project, track1, { clarityBoostDb: 0.5 });
    expect(getVoiceCleanupPresetStoreState().clipboard?.spec.clarityBoostDb).toBe(4.0);

    // トラック2へ貼り付け
    const beforeTrack2 = voiceCleanupActions.getTrackState(project, track2);
    const clipSpec = getVoiceCleanupPresetStoreState().clipboard?.spec;
    expect(clipSpec).toBeDefined();
    if (!clipSpec) return;
    const afterTrack2 = voiceCleanupActions.updateSpec(
      project,
      track2,
      { ...clipSpec, presetId: "custom" },
      { autoEnable: false },
    );
    voiceCleanupPresetActions.recordHistory(project, track2, beforeTrack2, afterTrack2);

    expect(afterTrack2.spec.enabled).toBe(true);
    expect(afterTrack2.spec.voiceIsolationPct).toBe(45);
    expect(afterTrack2.spec.rumbleCutHz).toBe(100);
    expect(afterTrack2.spec.clarityBoostDb).toBe(4.0);

    // 同一設定への再記録は Undo 履歴を増やさない
    const key2 = makeVoiceCleanupStorageKey(project, track2);
    const pastLenBefore = getVoiceCleanupPresetStoreState().historyByTrack[key2]?.past.length ?? 0;
    voiceCleanupPresetActions.recordHistory(project, track2, afterTrack2, afterTrack2);
    const pastLenAfter = getVoiceCleanupPresetStoreState().historyByTrack[key2]?.past.length ?? 0;
    expect(pastLenAfter).toBe(pastLenBefore);
  });

  it("シナリオ 3: 2案 A/B 比較（「原音と比較」と完全非干渉）＆トラック別専用 Undo/Redo 分離・上限", () => {
    const project = "proj-ab";
    const track1 = "track-1";
    const track2 = "track-2";

    // トラック1: 案Aに控える
    const stateA = voiceCleanupActions.applyPreset(project, track1, "interview_indoor");
    voiceCleanupPresetActions.captureSlotA(project, track1, stateA.spec);

    // 案Bへ調整（2項目差: voiceIsolationPct, clarityBoostDb）
    const stateB = voiceCleanupActions.updateSpec(project, track1, {
      voiceIsolationPct: 80,
      clarityBoostDb: 5.0,
    });
    expect(countVoiceCleanupSpecDiffFields(stateA.spec, stateB.spec)).toBe(2);

    // 既存の「原音と比較」ON 中でも A/B 控えは破損せず切替で bypassCompare を維持する
    const bypassed = voiceCleanupActions.toggleBypassCompare(project, track1);
    expect(bypassed.bypassCompare).toBe(true);

    const switchedToA = voiceCleanupPresetActions.toggleAbSlot(project, track1, bypassed.spec);
    expect(switchedToA?.targetSlot).toBe("a");
    const restoredA = voiceCleanupActions.replaceSpecPreservingBypass(
      project,
      track1,
      switchedToA?.targetSpec ?? stateA.spec,
    );
    expect(restoredA.spec.voiceIsolationPct).toBe(60);
    expect(restoredA.spec.clarityBoostDb).toBe(2.0);
    expect(restoredA.bypassCompare).toBe(true);

    const switchedToB = voiceCleanupPresetActions.toggleAbSlot(project, track1, restoredA.spec);
    expect(switchedToB?.targetSlot).toBe("b");
    const restoredB = voiceCleanupActions.replaceSpecPreservingBypass(
      project,
      track1,
      switchedToB?.targetSpec ?? stateB.spec,
    );
    expect(restoredB.spec.voiceIsolationPct).toBe(80);
    expect(restoredB.spec.clarityBoostDb).toBe(5.0);
    expect(restoredB.bypassCompare).toBe(true);

    // トラック2へは A/B 状態が漏れない
    const key2 = makeVoiceCleanupStorageKey(project, track2);
    expect(getVoiceCleanupPresetStoreState().abByTrack[key2] ?? EMPTY_VOICE_CLEANUP_AB_STATE).toBe(
      EMPTY_VOICE_CLEANUP_AB_STATE,
    );

    // トラック別 Undo / Redo と履歴上限
    voiceCleanupActions.resetStoreForTests(true);
    voiceCleanupPresetActions.resetStoreForTests(true);
    for (let i = 1; i <= VOICE_CLEANUP_UNDO_LIMIT + 10; i += 1) {
      const before = voiceCleanupActions.getTrackState(project, track1);
      const after = voiceCleanupActions.updateSpec(project, track1, {
        voiceIsolationPct: i % 101,
      });
      voiceCleanupPresetActions.recordHistory(project, track1, before, after);
    }
    const key1 = makeVoiceCleanupStorageKey(project, track1);
    expect(getVoiceCleanupPresetStoreState().historyByTrack[key1]?.past).toHaveLength(
      VOICE_CLEANUP_UNDO_LIMIT,
    );
    expect(getVoiceCleanupPresetStoreState().historyByTrack[key2]).toBeUndefined();

    // Undo / Redo 往復
    const latest = voiceCleanupActions.getTrackState(project, track1);
    const undone = voiceCleanupPresetActions.undo(project, track1, latest);
    expect(undone?.spec.voiceIsolationPct).toBe(59);
    if (!undone) return;
    voiceCleanupActions.restoreTrackState(project, track1, undone);

    const redone = voiceCleanupPresetActions.redo(project, track1, undone);
    expect(redone?.spec.voiceIsolationPct).toBe(60);
  });

  it("シナリオ 4: JSON 共有パック書き出し（0件ガード・内部ID非露出）と重複3方針・既定保護・範囲補正・破損防御", () => {
    // 0件書き出しガード
    const emptyExport = exportVoiceCleanupPresetPackJson();
    expect(emptyExport.ok).toBe(false);

    // 2件保存・片方をお気に入り化
    const p1 = voiceCleanupPresetActions.saveCustomPreset(
      "スタジオ収録A",
      "マイクU87",
      createVoiceCleanupSpecFromPreset("narration_deess"),
    );
    expect(p1.ok).toBe(true);
    const p1Id = p1.preset?.id ?? "";
    voiceCleanupPresetActions.toggleFavorite(p1Id);

    const exported = exportVoiceCleanupPresetPackJson();
    expect(exported.ok).toBe(true);
    expect(exported.json).toBeDefined();
    expect(exported.json).toContain(VOICE_CLEANUP_PACK_SCHEMA);
    // 内部 ID が一切含まれないこと
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain("vcp_");

    // 破損 JSON / スキーマ違い / 空配列を拒否し既存設定を壊さない
    expect(voiceCleanupPresetActions.importPresetPackJson("{bad", "skip").ok).toBe(false);
    expect(
      voiceCleanupPresetActions.importPresetPackJson(
        JSON.stringify({ schema: "wrong.v1", presets: [] }),
        "skip",
      ).ok,
    ).toBe(false);
    expect(
      voiceCleanupPresetActions.importPresetPackJson(
        JSON.stringify({ schema: VOICE_CLEANUP_PACK_SCHEMA, presets: [] }),
        "skip",
      ).ok,
    ).toBe(false);
    expect(getVoiceCleanupPresetStoreState().presets).toHaveLength(1);

    // 取り込み用パック（重複既存・既定名衝突・範囲外＆制御文字入り・新規）
    const incomingPack = JSON.stringify({
      schema: VOICE_CLEANUP_PACK_SCHEMA,
      presets: [
        {
          name: "スタジオ収録A\u0007",
          note: "上書きメモ\n2行目",
          favorite: false,
          params: {
            voiceIsolationPct: 145, // 範囲外 → 100 補正
            rumbleCutHz: 99, // 不正 → 100 補正
            humRemovalMode: "invalid_mode", // 不正 → off 補正
            deEsserReductionDb: 99, // 範囲外 → 12 補正
            deEsserFreqHz: 1000, // 範囲外 → 5000 補正
            clarityBoostDb: 20, // 範囲外 → 6 補正
          },
        },
        {
          name: VOICE_CLEANUP_PRESETS[0].label, // 既定名衝突 → 上書きモードでも別名追加で保護
          note: "既定衝突テスト",
          favorite: false,
          params: {
            voiceIsolationPct: 40,
            rumbleCutHz: 80,
            humRemovalMode: "off",
            deEsserReductionDb: 3,
            deEsserFreqHz: 6800,
            clarityBoostDb: 1.5,
          },
        },
        {
          name: "新規ロケ用パック",
          note: "屋外ピンマイク",
          favorite: true,
          params: {
            voiceIsolationPct: 50,
            rumbleCutHz: 120,
            humRemovalMode: "50hz_east_jp",
            deEsserReductionDb: 4,
            deEsserFreqHz: 7000,
            clarityBoostDb: 2.0,
          },
        },
      ],
    });

    // 1) スキップ方針（既定名もスキップ、既存保持、新規＋範囲補正）
    const skipRes = voiceCleanupPresetActions.importPresetPackJson(incomingPack, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.added).toBe(1);
    expect(skipRes.skipped).toBe(2);
    expect(skipRes.adjusted).toBe(1);

    // 2) 上書き方針（既存IDとお気に入り維持・範囲補正・既定名衝突は別名追加で保護）
    const overwriteRes = voiceCleanupPresetActions.importPresetPackJson(incomingPack, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwritten).toBe(2); // スタジオ収録A + 新規ロケ用パック
    expect(overwriteRes.renamed).toBe(1); // 既定名衝突 → 別名追加
    expect(overwriteRes.adjusted).toBe(1);
    expect(overwriteRes.message).toContain("取り込み完了:");

    const afterOverwrite = getVoiceCleanupPresetStoreState().presets;
    const studioA = afterOverwrite.find((p) => p.name === "スタジオ収録A");
    expect(studioA?.id).toBe(p1Id);
    expect(studioA?.favorite).toBe(true); // お気に入り維持
    expect(studioA?.note).toBe("上書きメモ 2行目");
    expect(studioA?.params.voiceIsolationPct).toBe(100);
    expect(studioA?.params.rumbleCutHz).toBe(100);
    expect(studioA?.params.humRemovalMode).toBe("off");
    expect(studioA?.params.deEsserReductionDb).toBe(12);
    expect(studioA?.params.deEsserFreqHz).toBe(5000);
    expect(studioA?.params.clarityBoostDb).toBe(6);

    const protectedCopy = afterOverwrite.find((p) =>
      p.name.startsWith(`${VOICE_CLEANUP_PRESETS[0].label} (`),
    );
    expect(protectedCopy).toBeDefined();

    // 3) 別名追加方針
    const renameRes = voiceCleanupPresetActions.importPresetPackJson(incomingPack, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamed).toBe(3);
  });

  it("シナリオ 5: UI 描画で全日本語コントロールが揃い、内部 ID 非露出・10px 未満・半透明無効なし", () => {
    voiceCleanupPresetActions.saveCustomPreset(
      "収録用メイン声",
      "防音室マイク",
      createVoiceCleanupSpecFromPreset("interview_indoor"),
    );
    const html = renderToStaticMarkup(
      createElement(VoiceCleanupPanel, {
        projectId: "proj-ui",
        trackId: "track-ui",
        defaultOpen: true,
        disabled: true,
      }),
    );

    expect(html).toContain("元に戻す");
    expect(html).toContain("やり直す");
    expect(html).toContain("コピー");
    expect(html).toContain("貼り付け");
    expect(html).toContain("案Aに控える");
    expect(html).toContain("共有パック");
    expect(html).toContain("自作整音設定（話者・収録環境別）");
    expect(html).toContain("収録用メイン声");
    expect(html).toContain("防音室マイク");
    expect(html).not.toContain("vcp_");
    expect(html).not.toMatch(/text-\[(?:[6-9](?:\.\d+)?px)\]/);
    expect(html).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(html).toContain("disabled:text-[var(--select-fg-disabled)]");
  });
});
