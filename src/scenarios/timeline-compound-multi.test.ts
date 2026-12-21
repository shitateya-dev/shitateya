import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import { CompoundSequenceBar } from "../features/timeline/CompoundSequenceBar";
import {
  composeCompoundAdjustment,
  composeCompoundTransform,
  compoundSequenceStoreActions,
  createProjectSequencesState,
  createSequence,
  decomposeCompoundClip,
  deleteSequence,
  deserializeProjectSequences,
  duplicateSequence,
  exitCompoundClip,
  exitToBreadcrumbDepth,
  getActiveEditableContext,
  getActiveSequence,
  isCompoundProxyClip,
  moveCompoundClipOnParent,
  nestClipsIntoCompound,
  openCompoundClip,
  reframeSequenceToVerticalShort,
  renameSequence,
  resetCompoundSequenceState,
  SEQUENCE_PRESETS,
  serializeProjectSequences,
  switchActiveSequence,
  updateCompoundClipStyle,
  updateNestedClipInCompound,
  updateSequenceTracks,
} from "../features/timeline/compoundSequenceStore";
import type { TimelineClipDto_Serialize } from "../generated/bindings";

function buildClip(
  id: string,
  name: string,
  startMs: number,
  durationMs: number,
  sourcePath = `/media/${id}.mp4`,
): TimelineClipDto_Serialize {
  return {
    id,
    name,
    sourcePath,
    startMs,
    durationMs,
    sourceInMs: 0,
    transform: { ...DEFAULT_CLIP_TRANSFORM },
    adjustment: { ...ZERO_CLIP_ADJUSTMENT },
    transitionIn: null,
    keyframes: [],
    effects: [],
    volumeDb: 0,
    audioGainDb: 0,
    fadeInMs: 0,
    fadeOutMs: 0,
    muted: false,
  };
}

function createPopulatedMainProjectState() {
  let state = createProjectSequencesState({
    projectId: "proj_issue_128",
    initialSequenceId: "seq_main_16_9",
    initialSequenceName: "メイン本編",
    initialPresetId: "landscape_16_9",
  });

  state = updateSequenceTracks(state, "seq_main_16_9", (tracks) =>
    tracks.map((track) => {
      if (track.id === "v1") {
        return {
          ...track,
          clips: [
            buildClip("clip_op_bg", "OP背景映像", 1000, 4000, "/media/op_bg.mp4"),
            buildClip("clip_main_talk", "本編トーク", 5000, 12000, "/media/talk.mp4"),
          ],
        };
      }
      if (track.id === "v2") {
        return {
          ...track,
          clips: [buildClip("clip_op_logo", "OPロゴアニメ", 1500, 3000, "/media/op_logo.png")],
        };
      }
      if (track.id === "a_sfx") {
        return {
          ...track,
          clips: [buildClip("clip_op_se", "OPジングル", 1000, 4500, "/media/op_se.wav")],
        };
      }
      if (track.id === "sub_1") {
        return {
          ...track,
          subtitleCues: [
            {
              id: "cue_1",
              startMs: 5200,
              endMs: 9000,
              text: "Shitateya マルチタイムライン解説",
              style: {
                fontFamily: "Sans",
                fontSize: 48,
                fontWeight: 700,
                colorHex: "#ffffff",
                outlineColorHex: "#000000",
                outlineWidth: 2,
                backgroundHex: "#000000",
                backgroundOpacity: 0.45,
                position: "bottom",
                offsetX: 0,
                offsetY: 0,
                letterSpacing: 0,
                animation: "none",
              },
            },
          ],
        };
      }
      return track;
    }),
  );

  return state;
}

describe("Issue #128: 複合クリップ（ネスト）＆同一プロジェクト内マルチタイムライン利用者シナリオ", () => {
  afterEach(() => {
    resetCompoundSequenceState();
  });

  it("シナリオ 1: 16:9 本編と 9:16 縦型ショートを同一プロジェクト内で並存作成・自動リフレーム複製し、切替・編集・保存復元しても解像度とクリップ構成が独立保持される", () => {
    // 1. 4 種類の主要プリセット（16:9 / 9:16 / 1:1 / 4K UHD）が定義されている
    expect(SEQUENCE_PRESETS.map((p) => `${p.id}:${p.width}x${p.height}`)).toEqual([
      "landscape_16_9:1920x1080",
      "vertical_9_16:1080x1920",
      "square_1_1:1080x1080",
      "uhd_4k_16_9:3840x2160",
    ]);

    let state = createPopulatedMainProjectState();
    const mainBefore = getActiveSequence(state);
    expect(mainBefore.width).toBe(1920);
    expect(mainBefore.height).toBe(1080);
    expect(mainBefore.aspectLabel).toBe("16:9");

    // 2. 16:9 本編から 9:16 縦型ショートへ自動リフレーム複製
    const reframed = reframeSequenceToVerticalShort(state, mainBefore.id, {
      name: "ショート切り抜き 9:16",
      focusPanX: 0.1,
    });
    state = reframed.state;
    const shortSeq = reframed.sequence;
    if (!shortSeq) {
      throw new Error("Expected reframed 9:16 vertical short sequence");
    }
    expect(shortSeq.width).toBe(1080);
    expect(shortSeq.height).toBe(1920);
    expect(shortSeq.aspectLabel).toBe("9:16");
    expect(shortSeq.reframeMeta?.sourceSequenceId).toBe(mainBefore.id);
    expect(shortSeq.reframeMeta?.reframedClipCount).toBe(3);

    // 縦型ショート側の映像クリップは 9:16 中央クロップが自動適用され、字幕サイズも縦型向けに最適化される
    const shortV1Clip = shortSeq.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(shortV1Clip?.transform.cropWidth).toBeCloseTo(0.3164, 3);
    expect(shortV1Clip?.transform.cropX ?? 0).toBeGreaterThan(0.3);
    const shortCue = shortSeq.tracks.find((t) => t.id === "sub_1")?.subtitleCues[0];
    expect(shortCue?.style.fontSize).toBeLessThan(48);

    // 3. さらに 1:1 正方形と 4K UHD シーケンスを作成・複製・リネーム・削除
    const squareCreated = createSequence(state, {
      presetId: "square_1_1",
      name: "SNS正方形版",
      activate: false,
    });
    state = squareCreated.state;

    const dup4k = duplicateSequence(state, mainBefore.id, {
      name: "4Kマスター書き出し用",
      presetId: "uhd_4k_16_9",
      activate: false,
    });
    state = dup4k.state;
    expect(dup4k.sequence?.width).toBe(3840);
    expect(dup4k.sequence?.height).toBe(2160);

    state = renameSequence(state, squareCreated.sequence.id, "Instagram 1:1 告知");
    expect(state.sequences.find((s) => s.id === squareCreated.sequence.id)?.name).toBe(
      "Instagram 1:1 告知",
    );

    // 4. ショート側でクリップを削除・編集しても、16:9 本編へ切り替えたときに本編のクリップ構成と解像度が一切壊れない
    state = updateSequenceTracks(state, shortSeq.id, (tracks) =>
      tracks.map((track) =>
        track.id === "v1" ? { ...track, clips: track.clips.slice(0, 1) } : track,
      ),
    );

    state = switchActiveSequence(state, mainBefore.id);
    const mainAfter = getActiveSequence(state);
    expect(mainAfter.id).toBe(mainBefore.id);
    expect(mainAfter.width).toBe(1920);
    expect(mainAfter.height).toBe(1080);
    expect(mainAfter.tracks.find((t) => t.id === "v1")?.clips).toHaveLength(2);
    expect(mainAfter.tracks.find((t) => t.id === "v1")?.clips[0].transform.cropWidth).toBe(1);

    state = switchActiveSequence(state, shortSeq.id);
    const shortAfter = getActiveSequence(state);
    expect(shortAfter.width).toBe(1080);
    expect(shortAfter.height).toBe(1920);
    expect(shortAfter.tracks.find((t) => t.id === "v1")?.clips).toHaveLength(1);

    // 5. プロジェクト保存・開き直しを想定したシリアライズ往復で全シーケンスが復元される
    const savedJson = serializeProjectSequences(state);
    const restored = deserializeProjectSequences(savedJson);
    expect(restored).not.toBeNull();
    expect(restored?.sequences).toHaveLength(4);
    expect(restored?.activeSequenceId).toBe(shortSeq.id);

    // 6. 不要シーケンス削除と「最後の 1 本は削除不可」の保護
    let trimmed = deleteSequence(state, squareCreated.sequence.id);
    if (dup4k.sequence) {
      trimmed = deleteSequence(trimmed, dup4k.sequence.id);
    }
    trimmed = deleteSequence(trimmed, shortSeq.id);
    expect(trimmed.sequences).toHaveLength(1);
    const protectedState = deleteSequence(trimmed, trimmed.sequences[0].id);
    expect(protectedState.sequences).toHaveLength(1);
  });

  it("シナリオ 2: 複数トラックのクリップを複合クリップへネスト化 → 一括不透明度/拡大/色調/トランジション設定 → 内部へ潜って編集 → 展開して元クリップ群へ戻せる", () => {
    let state = createPopulatedMainProjectState();

    // 1. V1 + V2 + A3 の 3 クリップを選択して複合クリップ「OP演出」へネスト化
    const nestedRes = nestClipsIntoCompound(
      state,
      [
        { trackId: "v1", clipId: "clip_op_bg" },
        { trackId: "v2", clipId: "clip_op_logo" },
        { trackId: "a_sfx", clipId: "clip_op_se" },
      ],
      { name: "OP演出" },
    );
    state = nestedRes.state;
    const compound = nestedRes.compound;
    if (!compound) {
      throw new Error("Expected nested compound clip");
    }

    // 開始時刻は最小開始位置 (1000ms)、総尺は 1000..5500 = 4500ms、配置先は V1
    expect(compound.startMs).toBe(1000);
    expect(compound.durationMs).toBe(4500);
    expect(compound.hostTrackId).toBe("v1");
    expect(compound.containedClips).toHaveLength(3);
    expect(compound.nestedTracks).toHaveLength(3);

    // 親タイムラインから元の 3 クリップが消え、V1 に複合クリップのブロックが 1 本置かれる
    const seqAfterNest = getActiveSequence(state);
    const v1Clips = seqAfterNest.tracks.find((t) => t.id === "v1")?.clips ?? [];
    expect(v1Clips).toHaveLength(2); // OP演出 + 本編トーク
    expect(isCompoundProxyClip(v1Clips[0])).toBe(true);
    expect(v1Clips[0].name).toBe("OP演出");
    expect(seqAfterNest.tracks.find((t) => t.id === "v2")?.clips).toHaveLength(0);
    expect(seqAfterNest.tracks.find((t) => t.id === "a_sfx")?.clips).toHaveLength(0);

    // 2. 複合クリップ全体へ一括で不透明度・拡大率・色調補正・トランジションを設定
    state = updateCompoundClipStyle(state, compound.id, {
      transform: { opacity: 0.85, zoom: 1.25, panX: 0.05 },
      adjustment: { exposure: 0.3, saturation: 0.2 },
      transitionIn: { kind: "cross_dissolve", durationMs: 600 },
    });

    const styledCompound = getActiveSequence(state).compoundClips[compound.id];
    expect(styledCompound.transform.opacity).toBe(0.85);
    expect(styledCompound.transform.zoom).toBe(1.25);
    expect(styledCompound.adjustment.exposure).toBe(0.3);
    expect(styledCompound.transitionIn?.kind).toBe("cross_dissolve");

    // 親タイムラインのブロックにも即時反映され、合成 Transform/Color 計算が正しく効く
    const parentProxy = getActiveSequence(state)
      .tracks.find((t) => t.id === "v1")
      ?.clips.find((c) => c.id === compound.id);
    expect(parentProxy?.transform.opacity).toBe(0.85);
    expect(parentProxy?.transform.zoom).toBe(1.25);

    const composedTf = composeCompoundTransform(
      { ...DEFAULT_CLIP_TRANSFORM, opacity: 0.8, zoom: 1.2 },
      styledCompound.transform,
    );
    expect(composedTf.opacity).toBeCloseTo(0.68, 3);
    expect(composedTf.zoom).toBeCloseTo(1.5, 3);
    const composedAdj = composeCompoundAdjustment(
      { ...ZERO_CLIP_ADJUSTMENT, exposure: 0.1 },
      styledCompound.adjustment,
    );
    expect(composedAdj.exposure).toBeCloseTo(0.4, 3);

    // 3. 複合クリップの中へ潜って内部クリップを編集（パンくずスタック管理）
    state = openCompoundClip(state, compound.id);
    const nestedContext = getActiveEditableContext(state);
    expect(nestedContext.depth).toBe(1);
    expect(nestedContext.currentCompound?.id).toBe(compound.id);
    expect(nestedContext.breadcrumbLabels).toEqual(["メイン本編 16:9", "複合クリップ: OP演出"]);

    // 内部の OP背景映像（相対 0ms）を 6000ms へ伸ばすと、複合クリップ総尺と親タイムラインが 6000ms へ即時更新される
    state = updateNestedClipInCompound(state, compound.id, "v1", "clip_op_bg", (clip) => ({
      ...clip,
      name: "OP背景映像_改訂",
      durationMs: 6000,
    }));

    expect(getActiveSequence(state).compoundClips[compound.id].durationMs).toBe(6000);
    const syncedParentProxy = getActiveSequence(state)
      .tracks.find((t) => t.id === "v1")
      ?.clips.find((c) => c.id === compound.id);
    expect(syncedParentProxy?.durationMs).toBe(6000);

    // さらに内部から親タイムラインへ戻り、複合クリップを 2000ms 位置へ移動してから展開（分解）する
    state = exitCompoundClip(state);
    expect(getActiveEditableContext(state).depth).toBe(0);

    state = moveCompoundClipOnParent(state, compound.id, 2000);
    expect(getActiveSequence(state).compoundClips[compound.id].startMs).toBe(2000);

    // 保存・復元しても複合クリップ階層と編集内容が保たれる
    const persisted = deserializeProjectSequences(serializeProjectSequences(state));
    if (!persisted) {
      throw new Error("Expected deserialized project sequences state");
    }
    expect(getActiveSequence(persisted).compoundClips[compound.id].durationMs).toBe(6000);

    // 4. 展開（分解）して元の個別トラック＆クリップ群へ戻す（移動後の 2000ms と内部編集を保持）
    const decomposed = decomposeCompoundClip(state, compound.id);
    state = decomposed.state;
    expect(decomposed.restoredClips).toHaveLength(3);

    const finalSeq = getActiveSequence(state);
    expect(finalSeq.compoundClips[compound.id]).toBeUndefined();

    const restoredBg = finalSeq.tracks
      .find((t) => t.id === "v1")
      ?.clips.find((c) => c.id === "clip_op_bg");
    const restoredLogo = finalSeq.tracks
      .find((t) => t.id === "v2")
      ?.clips.find((c) => c.id === "clip_op_logo");
    const restoredSe = finalSeq.tracks
      .find((t) => t.id === "a_sfx")
      ?.clips.find((c) => c.id === "clip_op_se");

    expect(restoredBg?.name).toBe("OP背景映像_改訂");
    expect(restoredBg?.startMs).toBe(2000);
    expect(restoredBg?.durationMs).toBe(6000);
    expect(restoredLogo?.startMs).toBe(2500); // 元相対 +500ms -> 2000 + 500
    expect(restoredSe?.startMs).toBe(2000);
  });

  it("シナリオ 3: CompoundSequenceBar がシーケンスタブ・解像度バッジ・プリセットメニュー・複合クリップパンくずを正確に SSR 描画する", () => {
    // 1. 16:9 本編 + 9:16 ショート並存状態（プリセットドロップダウン展開 & 複数クリップ選択中）
    let state = createPopulatedMainProjectState();
    const shortRes = reframeSequenceToVerticalShort(state, "seq_main_16_9", {
      name: "ショート本編",
      activate: false,
    });
    state = shortRes.state;

    const rootMarkup = renderToStaticMarkup(
      createElement(CompoundSequenceBar, {
        state,
        selectedClips: [
          { trackId: "v1", clipId: "clip_op_bg" },
          { trackId: "v2", clipId: "clip_op_logo" },
        ],
        initialPresetMenuOpen: true,
      }),
    );

    expect(rootMarkup).toContain("メイン本編");
    expect(rootMarkup).toContain("1920×1080");
    expect(rootMarkup).toContain("ショート本編");
    expect(rootMarkup).toContain("1080×1920");
    expect(rootMarkup).toContain("＋シーケンス追加");
    expect(rootMarkup).toContain("9:16 ショート複製");
    expect(rootMarkup).toContain("複合クリップ化 (2)");
    expect(rootMarkup).toContain("展開（分解）");

    // 4 プリセットすべてがドロップダウンに描画される
    expect(rootMarkup).toContain("16:9 横型本編 1920×1080");
    expect(rootMarkup).toContain("9:16 縦型ショート 1080×1920");
    expect(rootMarkup).toContain("1:1 正方形 1080×1080");
    expect(rootMarkup).toContain("4K UHD 3840×2160");
    expect(rootMarkup).not.toContain("親タイムラインへ戻る");

    // 2. 複合クリップを作成して内部へ潜った状態のパンくずバー描画確認
    const nested = nestClipsIntoCompound(
      state,
      [
        { trackId: "v1", clipId: "clip_op_bg" },
        { trackId: "v2", clipId: "clip_op_logo" },
      ],
      { name: "OP演出" },
    );
    const uiCompound = nested.compound;
    if (!uiCompound) {
      throw new Error("Expected compound clip for SSR test");
    }
    state = openCompoundClip(nested.state, uiCompound.id);

    // ストア連動（externalState 省略）でも正しく描画されることを確認
    compoundSequenceStoreActions.hydrate(state);

    const breadcrumbMarkup = renderToStaticMarkup(
      createElement(CompoundSequenceBar, {
        selectedCompoundClipId: uiCompound.id,
      }),
    );

    expect(breadcrumbMarkup).toContain("ネスト編集中");
    expect(breadcrumbMarkup).toContain("メイン本編 16:9");
    expect(breadcrumbMarkup).toContain("複合クリップ: OP演出");
    expect(breadcrumbMarkup).toContain("親タイムラインへ戻る");
    expect(breadcrumbMarkup).toContain("中身を開く");
    expect(breadcrumbMarkup).toContain("展開（分解）");

    // exitToBreadcrumbDepth(0) でルートへ一発復帰できることも確認
    const returned = exitToBreadcrumbDepth(state, 0);
    expect(getActiveEditableContext(returned).depth).toBe(0);
  });
});
