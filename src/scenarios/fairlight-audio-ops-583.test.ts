import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultFairlightChain } from "../features/audio/audioDspTypes";
import { FairlightMixerConsole } from "../features/audio/FairlightMixerConsole";
import {
  FairlightRackPanel,
  type FairlightShortcutKeyboardEventLike,
  handleFairlightStudioKeyDown,
} from "../features/audio/FairlightRackPanel";
import {
  createDefaultFairlightMixerState,
  evaluateFairlightMixer,
  MASTER_DIM_ATTENUATION_DB,
  toggleMasterDim,
  updateBusStrip,
  updateTrackStrip,
} from "../features/audio/fairlightMixerModel";
import {
  fairlightStudioActions,
  getCustomDspPresets,
  getFairlightDspClipboardStatus,
  getFairlightHistoryStatus,
  getFairlightPeakClearRevision,
  getFairlightStudioSession,
} from "../features/audio/fairlightStudioStore";
import { recoveryStoreActions, resetRecoveryStore } from "../features/recovery/recoveryStore";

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

function makeKeyEvent(
  overrides: Partial<FairlightShortcutKeyboardEventLike> & { key: string },
): FairlightShortcutKeyboardEventLike & { readonly prevented: boolean; readonly stopped: boolean } {
  let prevented = false;
  let stopped = false;
  return {
    key: overrides.key,
    metaKey: overrides.metaKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
    altKey: overrides.altKey ?? false,
    defaultPrevented: overrides.defaultPrevented ?? false,
    target: overrides.target ?? null,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    get prevented() {
      return prevented;
    },
    get stopped() {
      return stopped;
    },
  };
}

describe("音声スタジオ Undo/Redo・DSP コピー・カスタムプリセット・独立 DIM とピーククリア 利用者シナリオ (Issue #583)", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { localStorage: createMemoryStorage() });
    fairlightStudioActions.resetForTesting();
    resetRecoveryStore(null);
  });

  afterEach(() => {
    fairlightStudioActions.resetForTesting();
    resetRecoveryStore(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("シナリオ 1（クローズ条件1）: ミキサー・DSP 操作と連続ドラッグ統合が Undo/Redo で正確に復元・再適用でき、入力欄/モーダル保護と二重 Undo 防止（stopPropagation）が機能する", () => {
    const projectId = "proj_audio_583_s1";

    // 負の検証: 空スタックでの Undo/Redo は無操作で false
    expect(getFairlightHistoryStatus(projectId).canUndo).toBe(false);
    expect(fairlightStudioActions.undo(projectId)).toBe(false);
    expect(fairlightStudioActions.redo(projectId)).toBe(false);

    // 初期トラック付きミキサーをセット
    const initialMixer = createDefaultFairlightMixerState();
    fairlightStudioActions.setMixerState(projectId, initialMixer, "初期ミキサー");
    const trackId = initialMixer.tracks[0].id;

    // 連続フェーダードラッグをトランザクションで 1 操作に統合
    fairlightStudioActions.beginHistoryTransaction(projectId, "音量フェーダー調整");
    fairlightStudioActions.setMixerState(
      projectId,
      updateTrackStrip(getFairlightStudioSession(projectId).mixerState, trackId, { gainDb: -3 }),
    );
    fairlightStudioActions.setMixerState(
      projectId,
      updateTrackStrip(getFairlightStudioSession(projectId).mixerState, trackId, { gainDb: -6 }),
    );
    fairlightStudioActions.setMixerState(
      projectId,
      updateTrackStrip(getFairlightStudioSession(projectId).mixerState, trackId, { gainDb: -9 }),
    );
    fairlightStudioActions.endHistoryTransaction(projectId);
    expect(
      getFairlightStudioSession(projectId).mixerState.tracks.find((t) => t.id === trackId)?.gainDb,
    ).toBe(-9);

    // 1 回の Undo でドラッグ開始前 (0dB) へ戻る
    expect(fairlightStudioActions.undo(projectId)).toBe(true);
    expect(
      getFairlightStudioSession(projectId).mixerState.tracks.find((t) => t.id === trackId)?.gainDb,
    ).toBe(0);
    // Redo で -9dB へ再適用
    expect(fairlightStudioActions.redo(projectId)).toBe(true);
    expect(
      getFairlightStudioSession(projectId).mixerState.tracks.find((t) => t.id === trackId)?.gainDb,
    ).toBe(-9);

    // Undo 後の新規操作で Redo スタックが破棄される
    expect(fairlightStudioActions.undo(projectId)).toBe(true);
    expect(getFairlightHistoryStatus(projectId).canRedo).toBe(true);
    fairlightStudioActions.setMixerState(
      projectId,
      updateTrackStrip(getFairlightStudioSession(projectId).mixerState, trackId, { muted: true }),
      "ミュート切替",
    );
    expect(getFairlightHistoryStatus(projectId).canRedo).toBe(false);

    // 履歴上限 (60件) 超過しても安全に動作する
    for (let i = 0; i < 65; i += 1) {
      fairlightStudioActions.setMixerState(
        projectId,
        updateBusStrip(getFairlightStudioSession(projectId).mixerState, "master", {
          gainDb: i % 2 === 0 ? -1 : -2,
        }),
      );
    }
    expect(getFairlightHistoryStatus(projectId).undoCount).toBeLessThanOrEqual(60);

    // キーボード経由の Undo/Redo は preventDefault + stopPropagation で全体 Undo 二重発火を防ぐ
    const undoEv = makeKeyEvent({ key: "z", ctrlKey: true });
    expect(handleFairlightStudioKeyDown(undoEv, projectId)).toBe(true);
    expect(undoEv.prevented).toBe(true);
    expect(undoEv.stopped).toBe(true);

    const redoEv = makeKeyEvent({ key: "Z", ctrlKey: true, shiftKey: true });
    expect(handleFairlightStudioKeyDown(redoEv, projectId)).toBe(true);
    expect(redoEv.prevented).toBe(true);
    expect(redoEv.stopped).toBe(true);

    // 負の検証: ショートカット一覧モーダル表示中は誤発火しない
    recoveryStoreActions.setShortcutsModalOpen(true);
    const modalUndoEv = makeKeyEvent({ key: "z", ctrlKey: true });
    expect(handleFairlightStudioKeyDown(modalUndoEv, projectId)).toBe(false);
    expect(modalUndoEv.prevented).toBe(false);
    recoveryStoreActions.setShortcutsModalOpen(false);
  });

  it("シナリオ 2（クローズ条件2）: トラック/バス間 DSP 設定の独立ディープコピー＆貼り付けとカスタムプリセット保存/上書き/適用/削除・再読込復元が Undo 対応で動作する", () => {
    const projectId = "proj_audio_583_s2";

    // 負の検証: 未コピー時の貼り付けは安全に無操作
    expect(getFairlightDspClipboardStatus().hasClipboard).toBe(false);
    expect(fairlightStudioActions.pasteDspChain(projectId, "bgm")).toEqual({
      applied: false,
      reason: "empty_clipboard",
    });

    // セリフバスの EQ/出力ゲインを調整
    const dialogueChain = createDefaultFairlightChain();
    dialogueChain.outputGainDb = 3.5;
    dialogueChain.eq.bands[2].gainDb = 4.2;
    fairlightStudioActions.setAudioChain(projectId, "dialogue", dialogueChain, "セリフ EQ 調整");

    // コピーして同一チャンネルへ貼ろうとすると安全に拒否される（履歴汚染なし）
    fairlightStudioActions.copyDspChain(projectId, "dialogue");
    expect(getFairlightDspClipboardStatus().hasClipboard).toBe(true);
    expect(fairlightStudioActions.pasteDspChain(projectId, "dialogue")).toEqual({
      applied: false,
      reason: "same_target",
    });

    // 別バス (bgm) へ貼り付け → ディープコピーで独立し、Undo 1 回で元に戻る
    expect(fairlightStudioActions.pasteDspChain(projectId, "bgm")).toEqual({ applied: true });
    expect(getFairlightStudioSession(projectId).audioChainsByTarget.bgm.outputGainDb).toBe(3.5);
    expect(getFairlightStudioSession(projectId).audioChainsByTarget.bgm.eq.bands[2].gainDb).toBe(
      4.2,
    );

    // 貼り付け先を編集してもコピー元 (dialogue) は一切変わらない
    const modifiedBgm = structuredClone(
      getFairlightStudioSession(projectId).audioChainsByTarget.bgm,
    );
    modifiedBgm.outputGainDb = -4;
    fairlightStudioActions.setAudioChain(projectId, "bgm", modifiedBgm, "BGM 調整");
    expect(getFairlightStudioSession(projectId).audioChainsByTarget.dialogue.outputGainDb).toBe(
      3.5,
    );

    // Undo で -4 → 3.5 → 貼付前(0) へ戻る
    expect(fairlightStudioActions.undo(projectId)).toBe(true);
    expect(getFairlightStudioSession(projectId).audioChainsByTarget.bgm.outputGainDb).toBe(3.5);
    expect(fairlightStudioActions.undo(projectId)).toBe(true);
    expect(getFairlightStudioSession(projectId).audioChainsByTarget.bgm).toBeUndefined();

    // 負の検証: 空プリセット名は拒否
    const emptySave = fairlightStudioActions.saveCustomDspPreset(projectId, "   ", "dialogue");
    expect(emptySave.saved).toBe(false);
    expect(getCustomDspPresets()).toHaveLength(0);

    // カスタムプリセット保存 → 同名上書き更新（重複増殖しない）
    const firstSave = fairlightStudioActions.saveCustomDspPreset(
      projectId,
      "ナレーションA用",
      "dialogue",
    );
    expect(firstSave.saved).toBe(true);
    expect(firstSave.overwritten).toBe(false);
    expect(getCustomDspPresets()).toHaveLength(1);

    dialogueChain.outputGainDb = 5.0;
    fairlightStudioActions.setAudioChain(projectId, "dialogue", dialogueChain);
    const overwriteSave = fairlightStudioActions.saveCustomDspPreset(
      projectId,
      "ナレーションA用",
      "dialogue",
    );
    expect(overwriteSave.saved).toBe(true);
    expect(overwriteSave.overwritten).toBe(true);
    expect(getCustomDspPresets()).toHaveLength(1);
    expect(getCustomDspPresets()[0].chain.outputGainDb).toBe(5.0);

    // localStorage 再読込後もカスタムプリセットが欠損なく復元される
    fairlightStudioActions.reloadFromStorageForTesting();
    const restoredPresets = getCustomDspPresets();
    expect(restoredPresets).toHaveLength(1);
    expect(restoredPresets[0].name).toBe("ナレーションA用");
    expect(restoredPresets[0].chain.outputGainDb).toBe(5.0);

    // 適用 & Undo 復元 & 削除（標準プリセットIDなど不存在削除は false）
    expect(
      fairlightStudioActions.applyCustomDspPreset(projectId, restoredPresets[0].id, "sfx"),
    ).toBe(true);
    expect(getFairlightStudioSession(projectId).audioChainsByTarget.sfx.outputGainDb).toBe(5.0);
    expect(fairlightStudioActions.undo(projectId)).toBe(true);
    expect(getFairlightStudioSession(projectId).audioChainsByTarget.sfx).toBeUndefined();

    expect(fairlightStudioActions.deleteCustomDspPreset("non_existent_builtin")).toBe(false);
    expect(fairlightStudioActions.deleteCustomDspPreset(restoredPresets[0].id)).toBe(true);
    expect(getCustomDspPresets()).toHaveLength(0);
  });

  it("シナリオ 3 & 4（クローズ条件3 & 4）: マスター独立 -20dB DIM（muted/フェーダー不変・無音維持）、ピーククリア、固定色トークン統一と UI 描画検証", () => {
    const mixer = createDefaultFairlightMixerState();
    const trackId = mixer.tracks[0].id;
    const levels = { [trackId]: -6 };

    const normalEval = evaluateFairlightMixer(mixer, {
      isPlaying: true,
      trackInputLevelsDb: levels,
    });
    const dimmedMixer = toggleMasterDim(mixer);
    expect(dimmedMixer.buses.master.dimmed).toBe(true);
    // muted・フェーダー基準値 (0dB) は一切変化しない
    expect(dimmedMixer.buses.master.muted).toBe(false);
    expect(dimmedMixer.buses.master.gainDb).toBe(0);

    const dimmedEval = evaluateFairlightMixer(dimmedMixer, {
      isPlaying: true,
      trackInputLevelsDb: levels,
    });
    expect(dimmedEval.buses.master.dimmed).toBe(true);
    expect(
      normalEval.buses.master.telemetry.combinedLevelDb -
        dimmedEval.buses.master.telemetry.combinedLevelDb,
    ).toBeCloseTo(MASTER_DIM_ATTENUATION_DB, 1);

    // 負の検証: muted: true の状態で DIM を切り替えても完全消音（無音）が維持される
    const mutedAndDimmed = toggleMasterDim(updateBusStrip(mixer, "master", { muted: true }));
    const mutedEval = evaluateFairlightMixer(mutedAndDimmed, {
      isPlaying: true,
      trackInputLevelsDb: levels,
    });
    expect(mutedEval.buses.master.telemetry.silent).toBe(true);
    expect(mutedEval.buses.master.effectiveMuted).toBe(true);

    // DIM 解除で元レベルへ完全復帰
    const restoredEval = evaluateFairlightMixer(toggleMasterDim(dimmedMixer), {
      isPlaying: true,
      trackInputLevelsDb: levels,
    });
    expect(restoredEval.buses.master.telemetry.combinedLevelDb).toBeCloseTo(
      normalEval.buses.master.telemetry.combinedLevelDb,
      2,
    );

    // ピーククリアカウンタが増加
    const beforeClear = getFairlightPeakClearRevision();
    expect(fairlightStudioActions.clearAllPeaks()).toBe(beforeClear + 1);

    // ミキサーコンソール描画で DIM / ピーククリア / Undo・Redo / 固定色 0 件を確認
    const mixerHtml = renderToStaticMarkup(
      createElement(FairlightMixerConsole, {
        state: dimmedMixer,
        isPlaying: true,
        trackInputLevelsDb: levels,
        canUndo: true,
        canRedo: false,
        onUndo: vi.fn(),
        onRedo: vi.fn(),
        onClearPeaks: vi.fn(),
      }),
    );
    expect(mixerHtml).toContain('data-testid="mixer-dim-master"');
    expect(mixerHtml).toContain('data-testid="mixer-master-dim-badge"');
    expect(mixerHtml).toContain("-20dB");
    expect(mixerHtml).toContain('data-testid="fairlight-mixer-clear-peaks-btn"');
    expect(mixerHtml).toContain('data-testid="fairlight-mixer-undo-btn"');
    expect(mixerHtml).toContain('data-testid="fairlight-mixer-redo-btn"');
    expect(mixerHtml).not.toContain("DIM/MUTE");
    // 撤廃した固定色クラス 7 箇所が残っていないことを確認
    expect(mixerHtml).not.toMatch(/(?:bg|text|border)-\[#[0-9a-fA-F]{6}\]/);

    // DSP ラック描画で操作バー・コピー/貼付・カスタムプリセット管理 UI が存在することを確認
    const rackHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        projectId: "proj_audio_583_ui",
        initialView: "dsp",
      }),
    );
    expect(rackHtml).toContain('data-testid="fairlight-audio-ops-bar"');
    expect(rackHtml).toContain('data-testid="fairlight-rack-undo-btn"');
    expect(rackHtml).toContain('data-testid="fairlight-rack-redo-btn"');
    expect(rackHtml).toContain('data-testid="fairlight-dsp-copy-btn"');
    expect(rackHtml).toContain('data-testid="fairlight-dsp-paste-btn"');
    expect(rackHtml).toContain('data-testid="fairlight-custom-preset-name-input"');
    expect(rackHtml).toContain('data-testid="fairlight-custom-preset-save-btn"');
    expect(rackHtml).toContain('data-testid="fairlight-custom-preset-select"');
    expect(rackHtml).toContain('data-testid="fairlight-custom-preset-apply-btn"');
    expect(rackHtml).toContain('data-testid="fairlight-custom-preset-delete-btn"');
  });
});
