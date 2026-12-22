import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { ShotCastingBoard } from "../features/bible/ShotCastingBoard";
import { shotCastingActions } from "../features/bible/shotCastingStore";
import { WorldBibleEditor } from "../features/bible/WorldBibleEditor";
import { WorldBibleSidebar } from "../features/bible/WorldBibleSidebar";
import {
  createWorldBibleEntry,
  type WorldBibleContext,
  type WorldBibleEntry,
} from "../features/bible/worldBibleEngine";
import { ScriptStoryboardPanel } from "../features/storyboard/ScriptStoryboardPanel";
import {
  createSampleCafeScriptText,
  linkScriptBeatsToCut,
  parseJapaneseScriptText,
} from "../features/storyboard/scriptStoryboardEngine";
import { createDefaultStoryboardCuts } from "../features/storyboard/storyboardEngine";
import { KeyframeGraphEditor } from "../features/timeline/KeyframeGraphEditor";
import type {
  AssetLibraryEntryDto_Serialize,
  KeyframeSpecDto,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

/** HTML タグと属性を取り除き、利用者の目に見える本文テキストだけを抽出する */
function extractVisibleText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/** 内部識別子・末尾切り出し断片の露出違反を検出する監査関数 */
function findLeakedInternalIdTokens(visibleText: string): string[] {
  const patterns: readonly RegExp[] = [
    /\bwb_[a-z0-9_]+\b/gi,
    /\blib_[a-z0-9_]+\b/gi,
    /\bsb_clip_[a-z0-9_]+\b/gi,
    /\bcut_[a-z0-9_]{6,}\b/gi,
    /(?:^|\s)(?:ID|不変ID|元の不変ID):\s*[a-z0-9_-]+/gi,
    /#(?:peaker|_alley|p_lamp|d_rule|ar_001|ng_001|up_002|[a-z0-9]*_[a-z0-9]{2,})\b/gi,
  ];
  const hits = new Set<string>();
  for (const re of patterns) {
    for (const match of visibleText.matchAll(re)) {
      hits.add(match[0].trim());
    }
  }
  return Array.from(hits);
}

/** 英語の cubic-bezier 数式表記露出を検出する監査関数 */
function hasRawCubicBezierFormula(visibleText: string): boolean {
  return /cubic-bezier\s*\(/i.test(visibleText);
}

function createSampleLibraryAsset(id: string, title: string): AssetLibraryEntryDto_Serialize {
  return {
    id,
    title,
    kind: "image",
    scope: "global",
    originalFilename: `${title}.png`,
    relativeAssetPath: `assets/${id}.png`,
    thumbnailRelativePath: null,
    width: 1280,
    height: 720,
    durationMs: null,
    createdAt: "2026-12-23T00:00:00Z",
    updatedAt: "2026-12-23T00:00:00Z",
    recipe: {
      styleSummary: "マット黒塗装の基準見本",
      tags: ["小道具", "音響"],
      params: {},
    },
  } as unknown as AssetLibraryEntryDto_Serialize;
}

describe("Issue #534 利用者シナリオ: 内部管理記号の排除・脚本割当ボタン区別・ノートPC緩急表示改善", () => {
  afterEach(() => {
    shotCastingActions.resetAllForTests({ clearStorage: true });
  });

  it("シナリオ 1（クローズ条件 1）: 設定資料と場面・カット割り当ての通常表示から内部識別子と末尾断片が除かれ、検出器の負の検証も成立する", () => {
    // 0. 空振り防止の負の検証: 露出文字列を渡したときに検出器が確実に違反を拾うこと
    const negativeSample =
      "設定記事 #peaker ID: wb_seed_product_speaker lib_bt_speaker_01 #ar_001 不変ID: sb_clip_cut_opening_001";
    const negativeHits = findLeakedInternalIdTokens(negativeSample);
    expect(negativeHits.length).toBeGreaterThanOrEqual(5);

    const context: WorldBibleContext = {
      projectId: "proj_ux_534",
      projectTitle: "放課後の屋上",
      seriesId: "series_ux_534",
      seriesTitle: "放課後シリーズ",
      episodeId: "ep_01",
      episodeNumber: 1,
      episodeTitle: "第1話",
      sharedScopeId: "series_ux_534",
    };

    const assetLinked = createSampleLibraryAsset(
      "lib_bt_speaker_01",
      "Bluetoothスピーカー正面見本",
    );
    const entry1: WorldBibleEntry = {
      ...createWorldBibleEntry({
        kind: "prop",
        title: "小型スピーカー",
        scope: "project",
        projectId: context.projectId,
        summary: "屋上で音楽を流すための黒い小型スピーカー",
        disambiguationTag: "第1話 屋上用",
      }),
      entryId: "wb_seed_product_speaker",
      linkedSamples: [
        {
          assetId: assetLinked.id,
          roleLabel: "外観見本",
          note: "マットな黒塗装",
          capturedTitle: "旧名スピーカー見本",
          capturedKind: "image",
          linkedAtIso: "2026-12-23T00:00:00Z",
        },
        {
          assetId: "lib_missing_cable_99",
          roleLabel: "ケーブル見本",
          note: "差し替え確認待ち",
          capturedTitle: "充電ケーブル見本",
          capturedKind: "image",
          linkedAtIso: "2026-12-23T00:00:00Z",
        },
      ],
    };
    const entry2: WorldBibleEntry = {
      ...createWorldBibleEntry({
        kind: "prop",
        title: "小型スピーカー",
        scope: "project",
        projectId: context.projectId,
        summary: "部室に置かれた予備スピーカー",
        disambiguationTag: "部室控え",
      }),
      entryId: "wb_seed_back_alley",
    };

    // 1. 設定資料サイドバー一覧カードの通常表示に末尾断片（#peaker / #_alley）や生 ID が露出しない
    const sidebarHtml = renderToStaticMarkup(
      createElement(WorldBibleSidebar, {
        context,
        allVisibleEntries: [entry1, entry2],
        filteredEntries: [entry1, entry2],
        selectedEntryId: entry1.entryId,
        duplicateTitleKeys: new Set(["小型スピーカー"]),
        kindCounts: {
          all: 2,
          character: 0,
          organization: 0,
          nation: 0,
          culture: 0,
          world_rule: 0,
          location: 0,
          costume: 0,
          prop: 2,
          product: 0,
          art_style: 0,
          brand_rule: 0,
          custom: 0,
        },
        missingEntryCount: 1,
        scopeFilter: "all",
        kindFilter: "all",
        searchText: "",
        onlyWithMissingSamples: false,
        libraryEntries: [assetLinked],
        onSelectEntry: () => {},
        onChangeScopeFilter: () => {},
        onChangeKindFilter: () => {},
        onChangeSearchText: () => {},
        onToggleOnlyMissing: () => {},
        onClearFilters: () => {},
        onCreateEntry: () => {},
      }),
    );
    const sidebarVisible = extractVisibleText(sidebarHtml);
    expect(sidebarVisible).toContain("小型スピーカー");
    expect(sidebarVisible).toContain("第1話 屋上用");
    expect(findLeakedInternalIdTokens(sidebarVisible)).toEqual([]);

    // 2. 設定資料エディタ（通常表示・同名警告・紐づけ済み見本・未検出見本）に内部 ID が露出せず管理情報ボタンへ退避されている
    const editorHtml = renderToStaticMarkup(
      createElement(WorldBibleEditor, {
        entry: entry1,
        context,
        isDuplicateTitle: true,
        sameTitleEntries: [entry1, entry2],
        libraryEntries: [assetLinked],
        resolveAssetThumbUrl: () => "",
        onUpdateEntry: () => {},
        onRemoveEntry: () => {},
        onSelectEntry: () => {},
        onLinkSample: () => {},
        onUpdateSampleMeta: () => {},
        onUnlinkSample: () => {},
        onRebindSample: () => {},
        onOpenLibraryAsset: () => {},
        onCreateEntry: () => {},
      }),
    );
    const editorVisible = extractVisibleText(editorHtml);
    expect(editorVisible).toContain("管理情報");
    expect(editorVisible).toContain("Bluetoothスピーカー正面見本");
    expect(editorVisible).toContain("改名追従（旧名: 旧名スピーカー見本）");
    expect(editorVisible).toContain("充電ケーブル見本");
    expect(findLeakedInternalIdTokens(editorVisible)).toEqual([]);

    // 3. 場面・カット割り当て画面の一覧カード・右ペイン見出しから末尾断片（#ar_001 / #ng_001）や不変ID表記が除かれている
    const timeline: TimelineSnapshotDto_Serialize = {
      tracks: [
        {
          id: "v1",
          name: "映像 1",
          kind: "video",
          muted: false,
          locked: false,
          volume: 1,
          clips: [
            {
              id: "cut_mxyw1qar_002",
              name: "C-001 屋上の導入",
              assetPath: null,
              startMs: 0,
              durationMs: 3000,
              inMs: 0,
              outMs: 3000,
            },
            {
              id: "sb_clip_cut_opening_001",
              name: "C-002 スピーカー寄り",
              assetPath: null,
              startMs: 3000,
              durationMs: 2500,
              inMs: 0,
              outMs: 2500,
            },
          ],
        },
      ],
      playheadMs: 0,
      durationMs: 5500,
      fps: 24,
    } as unknown as TimelineSnapshotDto_Serialize;

    shotCastingActions.selectScope("cut", { clipId: "cut_mxyw1qar_002", sceneId: null });
    const castingHtml = renderToStaticMarkup(
      createElement(ShotCastingBoard, {
        context,
        timeline,
        bibleEntries: [entry1, entry2],
      }),
    );
    const castingVisible = extractVisibleText(castingHtml);
    expect(castingVisible).toContain("C-001 屋上の導入");
    expect(castingVisible).toContain("C-002 スピーカー寄り");
    expect(castingVisible).toContain("管理情報");
    expect(findLeakedInternalIdTokens(castingVisible)).toEqual([]);
  });

  it("シナリオ 2（クローズ条件 2）: 脚本連携で割当済みカットへの移動と選択中カットへの追加割当が明確に区別され、二重割当も防げる", () => {
    const scriptDoc = parseJapaneseScriptText(createSampleCafeScriptText(), {
      title: "喫茶店の会話",
    });
    const scene = scriptDoc.scenes[0];
    expect(scene).toBeDefined();
    expect(scene.beats.length).toBeGreaterThanOrEqual(3);

    const beat1 = scene.beats[0];
    const beat2 = scene.beats[1];
    const beat3 = scene.beats[2];

    const baseCuts = createDefaultStoryboardCuts();
    const cut1 = { ...baseCuts[0], cutId: "cut_01", cutCode: "C-001" };
    const cut2 = { ...baseCuts[1], cutId: "cut_02", cutCode: "C-002" };

    // beat1 -> C-001 へ割当済み、beat2 -> C-002 へ割当済み、beat3 -> 未割当
    let cuts = linkScriptBeatsToCut(scriptDoc, [cut1, cut2], "cut_01", scene.sceneId, [
      beat1.beatId,
    ]);
    cuts = linkScriptBeatsToCut(scriptDoc, cuts, "cut_02", scene.sceneId, [beat2.beatId]);

    const html = renderToStaticMarkup(
      createElement(ScriptStoryboardPanel, {
        scriptDocument: scriptDoc,
        cuts,
        selectedCutId: "cut_01",
        bibleEntries: [],
        highlightedTarget: null,
        onImportScriptText: () => {},
        onReviseScriptText: () => {},
        onEditBeatText: () => {},
        onEditSceneMeta: () => {},
        onBindLocation: () => {},
        onBindCharacter: () => {},
        onAutoBindBible: () => {},
        onAssignBeatsToNewCut: () => {},
        onAssignBeatsToExistingCut: () => {},
        onUnassignBeatFromCut: () => {},
        onSetCutDialogueApproved: () => {},
        onApplyRevisionDecisions: () => {},
        onSelectCut: () => {},
        onJumpToCutSource: () => {},
        onClearHighlight: () => {},
      }),
    );

    // 1. すでに C-002 へ割当済みの beat2: 移動チップは「C-002へ移動」、右端ボタンは「C-001へ追加割当」
    expect(html).toContain(`data-testid="script-beat-jump-cut-${beat2.beatId}-cut_02"`);
    expect(html).toContain("C-002へ移動");
    expect(html).toContain("C-001へ追加割当");
    // 紛らわしい旧表記「>C-001へ</button>」は存在しない
    expect(html).not.toContain(">C-001へ</button>");

    // 2. すでに選択中カット C-001 へ割当済みの beat1: ボタンが disabled で「C-001 割当済」表示
    const beat1BtnMatch = html.match(
      new RegExp(
        `<button[^>]*data-testid="script-beat-assign-selected-${beat1.beatId}"[^>]*>.*?</button>`,
      ),
    );
    expect(beat1BtnMatch?.[0]).toBeTruthy();
    expect(beat1BtnMatch?.[0]).toContain("disabled");
    expect(beat1BtnMatch?.[0]).toContain("C-001 割当済");

    // 3. 未割当の beat3: 「C-001へ割当」と動詞付きで表示される
    const beat3BtnMatch = html.match(
      new RegExp(
        `<button[^>]*data-testid="script-beat-assign-selected-${beat3.beatId}"[^>]*>.*?</button>`,
      ),
    );
    expect(beat3BtnMatch?.[0]).toContain("C-001へ割当");
    expect(beat3BtnMatch?.[0]).not.toContain("disabled");

    // 4. 負の検証（二重割当防止）: すでに C-001 割当済みの beat1 を再度 C-001 へ append しても重複増加しない
    const afterDupAttempt = linkScriptBeatsToCut(
      scriptDoc,
      cuts,
      "cut_01",
      scene.sceneId,
      [beat1.beatId],
      { mode: "append" },
    );
    const updatedCut1 = afterDupAttempt.find((c) => c.cutId === "cut_01");
    expect(updatedCut1?.scriptLink?.beatIds).toEqual([beat1.beatId]);
  });

  it("シナリオ 3（クローズ条件 3）: 緩急見出しから途切れやすい英語数式が排除され、2列×2行入力欄で小数第2位まで確認・編集できる", () => {
    // 0. 空振り防止の負の検証: 旧表記の英語数式を検出器が確実に検知すること
    expect(hasRawCubicBezierFormula("緩急プリセット cubic-bezier(0.42, 0.00, 0.58, 1.00)")).toBe(
      true,
    );

    const makeClip = (easing: KeyframeSpecDto["easing"]): TimelineClipDto_Serialize =>
      ({
        id: "clip_motion_534",
        name: "動き検証クリップ",
        startMs: 0,
        durationMs: 4000,
        inMs: 0,
        outMs: 4000,
        keyframes: [
          { id: "kf_0", timeMs: 0, property: "zoom", value: 1.0, easing },
          { id: "kf_1", timeMs: 2000, property: "zoom", value: 1.4, easing: "linear" },
        ],
      }) as unknown as TimelineClipDto_Serialize;

    // 1. 滑らかS字 (0.42, 0.00, 0.58, 1.00)
    const smoothHtml = renderToStaticMarkup(
      createElement(KeyframeGraphEditor, {
        clip: makeClip({ cubic_bezier: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 } }),
        property: "zoom",
        playheadLocalMs: 500,
        fallbackValue: 1.0,
        selectedKeyframeId: "kf_0",
        customHandlesById: {},
        onSelectProperty: () => {},
        onSelectKeyframe: () => {},
        onSeekLocalMs: () => {},
        onUpdateKeyframe: () => {},
        onApplySplinePreset: () => {},
        onUpdateSegmentHandles: () => {},
        onQuickAddAtPlayhead: () => {},
      }),
    );
    const smoothVisible = extractVisibleText(smoothHtml);
    expect(hasRawCubicBezierFormula(smoothVisible)).toBe(false);
    expect(smoothHtml).toContain('data-testid="keyframe-easing-summary"');
    expect(smoothHtml).toContain('data-testid="keyframe-bezier-inputs-grid"');
    expect(smoothHtml).toContain("grid-cols-2");
    expect(smoothHtml).toContain('value="0.42"');
    expect(smoothHtml).toContain('value="0.58"');
    expect(smoothHtml).not.toContain("text-[#63a8eb]");
    expect(smoothHtml).not.toContain("text-[#f0c05a]");

    // 2. スナップ (0.16, 1.00, 0.30, 1.00)
    const snapHtml = renderToStaticMarkup(
      createElement(KeyframeGraphEditor, {
        clip: makeClip({ cubic_bezier: { x1: 0.16, y1: 1, x2: 0.3, y2: 1 } }),
        property: "zoom",
        playheadLocalMs: 500,
        fallbackValue: 1.0,
        selectedKeyframeId: "kf_0",
        customHandlesById: {},
        onSelectProperty: () => {},
        onSelectKeyframe: () => {},
        onSeekLocalMs: () => {},
        onUpdateKeyframe: () => {},
        onApplySplinePreset: () => {},
        onUpdateSegmentHandles: () => {},
        onQuickAddAtPlayhead: () => {},
      }),
    );
    const snapVisible = extractVisibleText(snapHtml);
    expect(hasRawCubicBezierFormula(snapVisible)).toBe(false);
    expect(snapHtml).toContain('value="0.16"');
    expect(snapHtml).toContain('value="0.3"');
  });
});
