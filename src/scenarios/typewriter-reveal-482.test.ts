import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  DEFAULT_SUBTITLE_STYLE,
  type ProjectAspectPresetId,
  SUBTITLE_ANIMATION_OPTIONS,
} from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { ProgramMonitor } from "../features/timeline/ProgramMonitor";
import {
  createSubtitleTitleTemplatesBridge,
  SubtitleInspectorTab,
} from "../features/timeline/SubtitleInspectorTab";
import {
  computeSubtitleOverlayLayout,
  resolveTypewriterRevealDurationMs,
  resolveTypewriterVisibleGraphemes,
  splitTypewriterGraphemes,
  validateSubtitleAnimationSpec,
} from "../features/timeline/subtitleLayoutParity";
import { TitleTemplatesPanel } from "../features/timeline/TitleTemplatesPanel";
import {
  BUILTIN_TITLE_TEMPLATES,
  buildTitleInsertionPayload,
  evaluateTitleAnimationCompatibility,
} from "../features/timeline/titleTemplatesEngine";
import type {
  ProjectSnapshotDto_Serialize,
  SubtitleCueDto,
  TimelineSnapshotDto_Serialize,
  TrackKindDto,
} from "../generated/bindings";

async function createLiveSubtitleStudio(playheadMs = 2000) {
  const client = createBrowserStudioClient();
  const project = await client.createProject({
    name: "春の新作・15秒商品紹介",
    canvas: {
      width: 1920,
      height: 1080,
      fps: 30,
      backgroundHex: "#000000",
    },
  });
  let timeline = await client.getTimeline(project.id);
  let selectedSubtitleCueId: string | null = null;

  const studio = {
    clientMode: "browser" as const,
    workspace: "timeline" as const,
    project,
    get timeline() {
      return timeline;
    },
    mediaAssets: [],
    loadedImages: new Map(),
    playheadMs,
    isPlaying: false,
    loopPlayback: false,
    monitorAspectId: "landscape_16_9" as ProjectAspectPresetId,
    showSafeGuides: false,
    selectedTrackId: "sub_1",
    selectedClipId: null,
    get selectedSubtitleCueId() {
      return selectedSubtitleCueId;
    },
    setPlayheadMs: () => {},
    setIsPlaying: () => {},
    setLoopPlayback: () => {},
    setMonitorAspectId: () => {},
    setShowSafeGuides: () => {},
    setPreviewScale: () => {},
    stepFrames: () => {},
    setSelectedSubtitleCueId: (id: string | null) => {
      selectedSubtitleCueId = id;
    },
    addTrack: async (kind: TrackKindDto) => {
      timeline = await client.addTimelineTrack({
        projectId: project.id,
        id: kind === "subtitle" ? "sub_1" : `${kind}_1`,
        name: kind === "subtitle" ? "字幕" : kind,
        kind,
      });
    },
    upsertSubtitleCue: async (cue: SubtitleCueDto) => {
      timeline = await client.upsertSubtitleCue({
        projectId: project.id,
        trackId: "sub_1",
        cue,
      });
      selectedSubtitleCueId = cue.id;
    },
    removeSubtitleCue: async () => {},
    importSubtitlesSrt: async () => {},
    exportSubtitlesSrt: async () => null,
    addMediaAssetsViaDialog: async () => {},
    appendMediaClipsToTimeline: async () => {},
  } as unknown as StudioStateController;

  return {
    studio,
    getProject: (): ProjectSnapshotDto_Serialize => project,
    getTimeline: (): TimelineSnapshotDto_Serialize => timeline,
    getSubtitleCues: () => timeline.tracks.find((t) => t.kind === "subtitle")?.subtitleCues ?? [],
  };
}

describe("Issue #482: 見出しを一文字ずつ見せるタイプライター演出（テンプレート連携・プレビュー一致・適用前判別）", () => {
  it("シナリオ 1: タイトルテンプレートの「タイプライター」が fade へ潰されず typewriter として挿入され、ProgramMonitor で「春」「春の」「春の新」「春の新作」が順に現れる", async () => {
    const { studio, getSubtitleCues } = await createLiveSubtitleStudio(2000);
    const bridge = createSubtitleTitleTemplatesBridge(studio, {
      initialSelectedTemplateId: "builtin_kl_karaoke_lyric",
      initialOverrides: {
        primaryText: "春の新作",
        secondaryText: "",
        durationMs: 8000,
        animationIn: "typewriter",
        animationOut: "none",
        typewriterRevealMs: 3000,
      },
    });

    const inserted = await bridge.insertSelectedTitleToTimeline();
    expect(inserted).not.toBeNull();
    expect(inserted?.cue.style.animation).toBe("typewriter");
    expect(inserted?.cue.style.typewriterRevealMs).toBe(3000);
    expect(inserted?.cue.startMs).toBe(2000);
    expect(inserted?.cue.endMs).toBe(10000);
    expect(getSubtitleCues()).toHaveLength(1);

    // 4 段階（各区間および境界直前）で未出現文字は visibility:hidden になり、既出文字の配置は固定される
    const stageChecks: readonly [number, number, string, string][] = [
      [2000, 1, "春", "の新作"],
      [2999, 1, "春", "の新作"],
      [3000, 2, "春の", "新作"],
      [3999, 2, "春の", "新作"],
      [4000, 3, "春の新", "作"],
      [4999, 3, "春の新", "作"],
      [5000, 4, "春の新作", ""],
      [8000, 4, "春の新作", ""],
    ];

    const cue = getSubtitleCues()[0];
    for (const [playheadMs, expectedCount, expectedVisible, expectedHidden] of stageChecks) {
      const layout = computeSubtitleOverlayLayout(cue, 1920, 1080, playheadMs);
      expect(layout.typewriter.active).toBe(true);
      expect(layout.typewriter.visibleGraphemes).toBe(expectedCount);
      expect(layout.typewriter.totalGraphemes).toBe(4);
      expect(layout.typewriter.visibleText).toBe(expectedVisible);
      expect(layout.typewriter.completionTimeMs).toBe(5000);
      expect(layout.opacity).toBe(1);

      const monitorHtml = renderToStaticMarkup(
        createElement(ProgramMonitor, {
          studio: { ...studio, playheadMs } as StudioStateController,
        }),
      );
      expect(monitorHtml).toContain('data-subtitle-animation="typewriter"');
      expect(monitorHtml).toContain(`data-typewriter-visible-count="${expectedCount}"`);
      expect(monitorHtml).toContain(`data-typewriter-visible-text="${expectedVisible}"`);
      expect(monitorHtml).toContain(
        `<span data-testid="typewriter-visible-segment">${expectedVisible}</span>`,
      );
      if (expectedHidden.length > 0) {
        expect(monitorHtml).toContain(
          `<span data-testid="typewriter-hidden-segment" aria-hidden="true" style="visibility:hidden">${expectedHidden}</span>`,
        );
      } else {
        expect(monitorHtml).not.toContain('data-testid="typewriter-hidden-segment"');
      }
    }
  });

  it("シナリオ 2: 見出し変更・完了時間設定が字幕インスペクタとプレビューに同期し、結合文字を含む書記素も 1 文字として扱う", async () => {
    expect(SUBTITLE_ANIMATION_OPTIONS.some((opt) => opt.id === "typewriter")).toBe(true);
    expect(splitTypewriterGraphemes("春の新作")).toEqual(["春", "の", "新", "作"]);
    expect(splitTypewriterGraphemes("か\u3099新作")).toEqual(["か\u3099", "新", "作"]);
    expect(resolveTypewriterRevealDurationMs(5000, null)).toBe(3000);
    expect(resolveTypewriterVisibleGraphemes("春の限定品", 2000, 8000, 4000)).toBe(3);
    expect(resolveTypewriterVisibleGraphemes("春の限定品", 3999, 8000, 4000)).toBe(4);
    expect(resolveTypewriterVisibleGraphemes("春の限定品", 4000, 8000, 4000)).toBe(5);

    const { studio } = await createLiveSubtitleStudio(4500);
    await studio.upsertSubtitleCue({
      id: "cue_spring_updated",
      startMs: 2000,
      endMs: 10000,
      text: "春の限定品",
      style: {
        ...DEFAULT_SUBTITLE_STYLE,
        animation: "typewriter",
        typewriterRevealMs: 4000,
      },
    });

    const inspectorHtml = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, {
        studio,
        initialView: "editor",
      }),
    );

    expect(inspectorHtml).toContain('data-testid="subtitle-animation-select"');
    expect(inspectorHtml).toContain("タイプライター（1文字ずつ）");
    expect(inspectorHtml).toContain('data-testid="subtitle-typewriter-controls"');
    expect(inspectorHtml).toContain('data-testid="subtitle-typewriter-reveal-ms-input"');
    expect(inspectorHtml).toContain('value="4000"');
    expect(inspectorHtml).toContain('data-testid="subtitle-typewriter-schedule-summary"');
    expect(inspectorHtml).toContain("全 5 文字");
    expect(inspectorHtml).toContain("現在表示 (3/5): 「春の限」");
    expect(inspectorHtml).not.toContain('data-testid="subtitle-animation-validation-warning"');
  });

  it("シナリオ 3: 従来の全体フェード演出が維持され、再現できない指定は適用前に明確に判別できる", async () => {
    // 3a. 従来の全体フェード（fade）は従来どおり全文字一括で不透明度のみ変化
    const fadeCue: SubtitleCueDto = {
      id: "cue_fade_legacy",
      startMs: 2000,
      endMs: 6000,
      text: "春の新作",
      style: {
        ...DEFAULT_SUBTITLE_STYLE,
        animation: "fade",
      },
    };
    const fadeStartLayout = computeSubtitleOverlayLayout(fadeCue, 1920, 1080, 2100);
    const fadeMidLayout = computeSubtitleOverlayLayout(fadeCue, 1920, 1080, 4000);
    expect(fadeStartLayout.typewriter.active).toBe(false);
    expect(fadeStartLayout.opacity).toBeLessThan(0.5);
    expect(fadeMidLayout.opacity).toBe(1);

    // 3b. ドメイン事前検証が再現できない指定を適用前に明確に弾く
    expect(
      validateSubtitleAnimationSpec({
        animation: "typewriter",
        cueDurationMs: 8000,
        typewriterRevealMs: 0,
      }),
    ).toMatchObject({ valid: false, code: "invalid_reveal_non_positive" });

    expect(
      validateSubtitleAnimationSpec({
        animation: "typewriter",
        cueDurationMs: 8000,
        typewriterRevealMs: 9500,
      }),
    ).toMatchObject({ valid: false, code: "reveal_exceeds_cue_duration" });

    expect(
      validateSubtitleAnimationSpec({
        animation: "wipe_bar",
        cueDurationMs: 8000,
      }),
    ).toMatchObject({ valid: false, code: "unsupported_animation" });

    expect(
      validateSubtitleAnimationSpec({
        animation: "typewriter",
        cueDurationMs: 8000,
        typewriterRevealMs: 3000,
        hasActiveKaraoke: true,
      }),
    ).toMatchObject({ valid: false, code: "karaoke_conflict" });

    // 3c. 字幕インスペクタは字幕尺超過の無効設定に対し適用前警告と 1 クリック補正ボタンを表示する
    const { studio } = await createLiveSubtitleStudio(3000);
    await studio.upsertSubtitleCue({
      id: "cue_invalid_reveal",
      startMs: 2000,
      endMs: 6000,
      text: "春の新作",
      style: {
        ...DEFAULT_SUBTITLE_STYLE,
        animation: "typewriter",
        typewriterRevealMs: 9000,
      },
    });
    const warningInspectorHtml = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, {
        studio,
        initialView: "editor",
      }),
    );
    expect(warningInspectorHtml).toContain('data-testid="subtitle-animation-validation-warning"');
    expect(warningInspectorHtml).toContain('role="alert"');
    expect(warningInspectorHtml).toContain(
      "字幕の表示時間（4000ms）を超えているため適用できません",
    );
    expect(warningInspectorHtml).toContain('data-testid="subtitle-typewriter-clamp-btn"');

    // 3d. タイトルテンプレート側でも、未対応演出（wipe_bar）や無効完了時間を挿入前に判別できる
    const wipeCompat = evaluateTitleAnimationCompatibility({
      animationIn: "wipe_bar",
      animationOut: "none",
      durationMs: 4000,
    });
    expect(wipeCompat.reproducible).toBe(false);
    expect(wipeCompat.level).toBe("warning");
    expect(wipeCompat.message).toContain("スライドアップ");

    const invalidTypewriterCompat = evaluateTitleAnimationCompatibility({
      animationIn: "typewriter",
      animationOut: "none",
      durationMs: 4000,
      typewriterRevealMs: 6500,
    });
    expect(invalidTypewriterCompat.canInsert).toBe(false);
    expect(invalidTypewriterCompat.level).toBe("error");

    const invalidPanelHtml = renderToStaticMarkup(
      createElement(TitleTemplatesPanel, {
        initialSelectedTemplateId: "builtin_kl_karaoke_lyric",
        initialOverrides: {
          primaryText: "春の新作",
          durationMs: 4000,
          animationIn: "typewriter",
          typewriterRevealMs: 6500,
        },
      }),
    );
    expect(invalidPanelHtml).toContain('data-testid="title-input-typewriter-reveal-ms"');
    expect(invalidPanelHtml).toContain('data-testid="title-animation-compatibility-notice"');
    expect(invalidPanelHtml).toContain('data-compatibility-level="error"');
    expect(invalidPanelHtml).toContain("disabled");

    // 3e. 従来の fade_scale テンプレートは引き続き fade へ変換される
    const fadeTemplate = BUILTIN_TITLE_TEMPLATES.find(
      (t) => t.defaults.animationIn === "fade_scale",
    );
    expect(fadeTemplate).toBeDefined();
    if (!fadeTemplate) throw new Error("fade_scale builtin template not found");
    const fadePayload = buildTitleInsertionPayload(fadeTemplate, {
      animationIn: "fade_scale",
    });
    expect(fadePayload.subtitleCue.style.animation).toBe("fade");
  });
});
