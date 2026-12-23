import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { AudioMixerPanel } from "../features/timeline/AudioMixerPanel";
import {
  AUDIO_MIXER_PACK_SCHEMA,
  AUDIO_MIXER_PACK_VERSION,
  AUDIO_MIXER_PRESETS_STORAGE_KEY,
  type AudioMixerSnapshot,
  type AudioMixerStorageLike,
  cloneBuiltInAudioMixerPresets,
  computeMixerSnapshotDiff,
  createCustomAudioMixerPreset,
  createMixerHistory,
  deleteAudioMixerPreset,
  exportAudioMixerCsv,
  exportAudioMixerJson,
  exportAudioMixerMarkdown,
  filterAudioMixerPresets,
  importAudioMixerJson,
  loadAudioMixerPresets,
  MAX_AUDIO_MIXER_HISTORY,
  pushMixerHistory,
  redoMixerHistory,
  saveAudioMixerPresets,
  togglePresetFavorite,
  undoMixerHistory,
} from "../features/timeline/audioMixerPresetStore";
import { resetAudioMixerState } from "../features/timeline/playbackEngine";

const ROOT = path.resolve(__dirname, "../..");

function createMemoryStorage(): AudioMixerStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function makeSnapshot(overrides?: Partial<AudioMixerSnapshot>): AudioMixerSnapshot {
  return {
    masterVolumeDb: 0,
    masterMuted: false,
    fadeInMs: 0,
    fadeOutMs: 0,
    tracks: [
      {
        trackSlot: "A1",
        trackId: "a_bgm",
        displayName: "A1 BGM",
        kind: "audio_bgm",
        volumeDb: 0,
        pan: 0,
        muted: false,
        solo: false,
      },
      {
        trackSlot: "A2",
        trackId: "a_ambient",
        displayName: "A2 現場音",
        kind: "audio_ambient",
        volumeDb: -3,
        pan: 0.1,
        muted: false,
        solo: false,
      },
      {
        trackSlot: "A3",
        trackId: "a_sfx",
        displayName: "A3 効果音",
        kind: "audio_sfx",
        volumeDb: -6,
        pan: -0.2,
        muted: false,
        solo: false,
      },
    ],
    ...overrides,
  };
}

describe("Issue #1093: タイムライン音声ミキサーの目盛視認性・定番バランス・2案比較・履歴・3形式共有", () => {
  it("シナリオ 1: 10px 以上目盛・text-muted 撤去・未定義 CSS 変数 0・危険色トークン統一・SSR 描画確認", async () => {
    resetAudioMixerState();
    const panelSrc = fs.readFileSync(
      path.join(ROOT, "src/features/timeline/AudioMixerPanel.tsx"),
      "utf-8",
    );
    const themeSrc = fs.readFileSync(path.join(ROOT, "src/styles/theme.css"), "utf-8");

    expect(panelSrc).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(panelSrc).not.toContain("text-[var(--text-muted)]");
    expect(panelSrc).not.toContain("bg-[var(--text-muted)]");
    expect(panelSrc).not.toContain("--tone-red-");
    expect(panelSrc).not.toContain("text-[var(--status-danger)]");
    expect(panelSrc).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).toContain("--btn-danger-fg");
    expect(panelSrc).toContain("enabled:hover:brightness-110");

    const definedVars = new Set(Array.from(themeSrc.matchAll(/(--[a-z0-9-]+)\s*:/g), (m) => m[1]));
    const usedVars = new Set(Array.from(panelSrc.matchAll(/var\((--[a-z0-9-]+)\)/g), (m) => m[1]));
    const undefinedVars = Array.from(usedVars).filter((v) => !definedVars.has(v));
    expect(undefinedVars).toEqual([]);

    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "AudioMixer_1093_QA",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);
    const studio = {
      clientMode: "browser",
      project,
      timeline,
      mediaAssets: [],
      playheadMs: 0,
      isPlaying: false,
      selectedTrackId: null,
      selectedClipId: null,
      toggleTrackMute: () => {},
      toggleTrackSolo: () => {},
    } as unknown as StudioStateController;

    const html = renderToStaticMarkup(createElement(AudioMixerPanel, { studio }));
    expect(html).toContain('data-testid="audio-mixer-panel"');
    expect(html).toContain('data-testid="audio-mixer-vu-scale"');
    expect(html).toContain('data-testid="audio-mixer-ops-bar"');
    expect(html).toContain('data-testid="audio-mixer-diff-badge"');
    expect(html).not.toContain("text-[7px]");
    expect(html).not.toContain("text-[var(--text-muted)]");
    // 共有ドロワーが閉じている初期状態では重複方針ラベルが 0 件であること
    expect(html).not.toContain("audio-mixer-duplicate-policy-row");
  });

  it("シナリオ 2: 独自バランス保存・空名防御・既定保護・★先頭固定・検索・永続化と破損復旧", () => {
    const builtIns = cloneBuiltInAudioMixerPresets();
    expect(builtIns).toHaveLength(4);
    expect(builtIns.every((p) => p.builtIn)).toBe(true);

    // 既定バランスは削除不可
    const delBuiltIn = deleteAudioMixerPreset(builtIns, builtIns[0].id);
    expect(delBuiltIn.ok).toBe(false);
    expect(delBuiltIn.presets).toHaveLength(4);

    // 空名保存は拒否
    const emptyRes = createCustomAudioMixerPreset({
      name: "   ",
      snapshot: makeSnapshot(),
      existingPresets: builtIns,
    });
    expect(emptyRes.ok).toBe(false);

    // 独自保存（内部ID・ローカル経路を無害化）
    const created = createCustomAudioMixerPreset({
      name: "対談バランス /home/user/secret.mp4",
      note: "clip_abc123 を基準に整音",
      snapshot: makeSnapshot({ masterVolumeDb: -2, fadeInMs: 150, fadeOutMs: 300 }),
      existingPresets: builtIns,
      nowIso: "2026-12-23T12:00:00.000Z",
    });
    expect(created.ok).toBe(true);
    const createdPreset = created.preset;
    if (!createdPreset) throw new Error("expected created preset");
    expect(createdPreset.name).not.toContain("/home/user");
    expect(createdPreset.note).not.toContain("clip_abc123");

    let list = [...builtIns, createdPreset];
    // お気に入り登録で先頭へ固定
    list = togglePresetFavorite(list, createdPreset.id);
    const filteredAll = filterAudioMixerPresets(list, "");
    expect(filteredAll[0].id).toBe(createdPreset.id);

    // キーワード検索
    const filteredTalk = filterAudioMixerPresets(list, "トーク");
    expect(filteredTalk).toHaveLength(1);
    expect(filteredTalk[0].name).toBe("トーク重視");

    // 永続化・復元
    const storage = createMemoryStorage();
    expect(saveAudioMixerPresets(list, storage)).toBe(true);
    const restored = loadAudioMixerPresets(storage);
    expect(restored.recoveredFromCorruption).toBe(false);
    expect(restored.presets.some((p) => p.id === createdPreset.id && p.favorite)).toBe(true);

    // 破損データから既定見本へ安全復旧
    storage.setItem(AUDIO_MIXER_PRESETS_STORAGE_KEY, "{broken-json");
    const recovered = loadAudioMixerPresets(storage);
    expect(recovered.recoveredFromCorruption).toBe(true);
    expect(recovered.presets).toHaveLength(4);

    // 独自設定は削除可能
    const delCustom = deleteAudioMixerPreset(list, createdPreset.id);
    expect(delCustom.ok).toBe(true);
    expect(delCustom.presets).toHaveLength(4);
  });

  it("シナリオ 3: 専用履歴（最大 50 段階上限・Undo/Redo）と 2 案（A/B）差分比較", () => {
    let history = createMixerHistory(makeSnapshot({ masterVolumeDb: 0 }));
    for (let i = 1; i <= 55; i += 1) {
      history = pushMixerHistory(
        history,
        makeSnapshot({ masterVolumeDb: -12 + (i % 24) * 0.5, fadeInMs: i * 10 }),
      );
    }
    expect(history.entries).toHaveLength(MAX_AUDIO_MIXER_HISTORY);
    expect(history.index).toBe(MAX_AUDIO_MIXER_HISTORY - 1);

    const undone = undoMixerHistory(history);
    expect(undone.snapshot).not.toBeNull();
    expect(undone.snapshot?.fadeInMs).toBe(540);

    const redone = redoMixerHistory(undone.history);
    expect(redone.snapshot?.fadeInMs).toBe(550);

    // 先頭より前は戻せない
    const atStart = undoMixerHistory(createMixerHistory(makeSnapshot()));
    expect(atStart.snapshot).toBeNull();

    // A/B 比較差分カウント
    const slotA = makeSnapshot({ masterVolumeDb: 0, fadeInMs: 0 });
    const slotB = makeSnapshot({
      masterVolumeDb: -3,
      fadeInMs: 120,
      tracks: makeSnapshot().tracks.map((t) =>
        t.trackSlot === "A1" ? { ...t, volumeDb: -12, muted: true } : t,
      ),
    });
    const diff = computeMixerSnapshotDiff(slotA, slotB);
    expect(diff.count).toBe(3); // マスター音量 / フェードIN / A1
    expect(diff.details.some((d) => d.startsWith("A1:"))).toBe(true);
  });

  it("シナリオ 4: 3 形式共有（MD/BOM+数式防御CSV/0件ガードJSON・非露出）と重複3方針・不正値サニタイズ取込", () => {
    const builtIns = cloneBuiltInAudioMixerPresets();
    const snapshot = makeSnapshot({
      tracks: makeSnapshot().tracks.map((t) =>
        t.trackSlot === "A1" ? { ...t, displayName: "=HYPERLINK(a_bgm) /home/dev/file.wav" } : t,
      ),
    });

    // 0 件時は JSON 書出をガード
    const emptyJson = exportAudioMixerJson(builtIns);
    expect(emptyJson.ok).toBe(false);
    expect(emptyJson.content).toBe("");

    // 数式攻撃＋内部ID＋ローカルパスを含む独自プリセット
    const customRes = createCustomAudioMixerPreset({
      name: "=SUM(1,2) 対談",
      note: "C:\\secret\\proj_999999.shitateya",
      snapshot,
      existingPresets: builtIns,
      nowIso: "2026-12-23T12:30:00.000Z",
    });
    expect(customRes.ok).toBe(true);
    const customPreset = customRes.preset;
    if (!customPreset) throw new Error("expected custom preset");
    const list = [...builtIns, customPreset];

    const md = exportAudioMixerMarkdown(snapshot, list);
    expect(md.ok).toBe(true);
    expect(md.content).toContain("# タイムライン音声ミキサー バランス指示表");
    expect(md.content).not.toContain("a_bgm");
    expect(md.content).not.toContain("/home/dev");
    expect(md.content).not.toContain("proj_999999");

    const csv = exportAudioMixerCsv(snapshot, list);
    expect(csv.ok).toBe(true);
    expect(csv.content.charCodeAt(0)).toBe(0xfeff);
    expect(csv.content).toContain("\"'=SUM(1,2)");
    expect(csv.content).not.toContain("a_bgm");
    expect(csv.content).not.toContain("/home/dev");
    expect(csv.content).not.toContain("proj_999999");

    const json = exportAudioMixerJson(list, "2026-12-23T12:30:00.000Z");
    expect(json.ok).toBe(true);
    expect(json.content).not.toContain("a_bgm");
    expect(json.content).not.toContain("proj_999999");
    expect(json.content).not.toContain("/home/dev");

    // 破損 JSON / スキーマ違い
    expect(importAudioMixerJson("{bad", list, "skip").ok).toBe(false);
    expect(
      importAudioMixerJson(
        JSON.stringify({ schema: "other", version: 1, presets: [] }),
        list,
        "skip",
      ).ok,
    ).toBe(false);

    // 範囲外数値・非有限値・不正スロットキーのサニタイズ＋重複 3 方針
    const dirtyPack = JSON.stringify({
      schema: AUDIO_MIXER_PACK_SCHEMA,
      version: AUDIO_MIXER_PACK_VERSION,
      exportedAt: "2026-12-23T12:35:00.000Z",
      presets: [
        {
          name: customPreset.name,
          note: "上書き確認",
          category: "カスタム",
          favorite: true,
          masterVolumeDb: 99,
          masterMuted: false,
          fadeInMs: -50,
          fadeOutMs: 999999,
          channels: {
            A1: { volumeDb: -200, pan: 5, muted: false, solo: false },
            clip_bad_key: { volumeDb: 0, pan: 0, muted: false, solo: false },
          },
        },
        {
          name: "標準フラット",
          note: "既定上書き保護テスト",
          category: "標準",
          favorite: false,
          masterVolumeDb: Number.NaN,
          masterMuted: false,
          fadeInMs: 0,
          fadeOutMs: 0,
          channels: {},
        },
      ],
    });

    const skipRes = importAudioMixerJson(dirtyPack, list, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.skippedCount).toBe(2);

    const overwriteRes = importAudioMixerJson(dirtyPack, list, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwrittenCount).toBe(1);
    // 既定プリセット「標準フラット」は上書きされず別名追加で保護
    expect(overwriteRes.addedCount).toBe(1);
    const updatedCustom = overwriteRes.presets.find((p) => p.id === customPreset.id);
    if (!updatedCustom) throw new Error("expected updated custom preset");
    expect(updatedCustom.masterVolumeDb).toBe(12);
    expect(updatedCustom.fadeInMs).toBe(0);
    expect(updatedCustom.fadeOutMs).toBe(10000);
    expect(updatedCustom.channels.A1.volumeDb).toBe(-48);
    expect(updatedCustom.channels.A1.pan).toBe(1);
    expect(updatedCustom.channels.CLIP_BAD_KEY).toBeUndefined();

    const renameRes = importAudioMixerJson(dirtyPack, list, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.addedCount).toBe(2);
    expect(renameRes.sanitizedCount).toBeGreaterThan(0);
  });
});
