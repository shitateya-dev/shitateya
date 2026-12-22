import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  applyFlashbackStoryTimelineDemo,
  bibleVersionActions,
  compareCutStoryStates,
  excludeField,
  extractTimelineCuts,
  getBibleVersionState,
  getShotCastingState,
  getStoryTimelineState,
  getWorldBibleState,
  isEntryVisibleInContext,
  overrideField,
  previewStoryEventReorder,
  resolveCutStoryTimeline,
  resolveStoryPointSnapshot,
  STORY_TIMELINE_STORAGE_KEY,
  shotCastingActions,
  storyTimelineActions,
  type TimelineCutDescriptor,
  type WorldBibleContext,
  WorldBibleWorkspace,
  worldBibleActions,
  worldGraphMapActions,
} from "../features/bible";
import type { TimelineSnapshotDto_Serialize } from "../generated/bindings";

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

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

/**
 * HTML文字列からタグ属性を取り除き、利用者が画面上で読むテキストだけを抽出する。
 * 一般制作者向け UI に内部管理 ID (`wb_...`, `cut_...`, `scene_...`, `ste_...`, `stf_...`, `ver_...`) が露出していないか検査する。
 */
function stripHtmlTagsToVisibleText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function buildTimelineWithClips(
  clips: readonly {
    readonly id: string;
    readonly name: string;
    readonly startMs: number;
    readonly durationMs: number;
  }[],
): Promise<TimelineSnapshotDto_Serialize> {
  const client = createBrowserStudioClient();
  const project = await client.createProject({
    name: "第1話 潮待ちの回想",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });
  const base = await client.getTimeline(project.id);
  const videoTrack = requireValue(
    base.tracks.find((t) => t.kind === "video"),
    "videoTrack",
  );
  const withClips = await client.appendMediaClips({
    projectId: project.id,
    trackId: videoTrack.id,
    items: clips.map((c) => ({
      name: c.name,
      sourcePath: `/media/${c.name}.mp4`,
      durationMs: c.durationMs,
    })),
  });
  const tracks = withClips.tracks.map((track) => {
    if (track.id !== videoTrack.id) return track;
    return {
      ...track,
      clips: track.clips.map((clip, idx) => {
        const spec = clips[idx];
        if (!spec) return clip;
        return {
          ...clip,
          id: spec.id,
          name: spec.name,
          startMs: spec.startMs,
          durationMs: spec.durationMs,
        };
      }),
    };
  });
  return {
    ...withClips,
    tracks,
  };
}

const STORY_CONTEXT: WorldBibleContext = {
  projectId: "proj_ep01_flashback",
  projectTitle: "第1話 潮待ちの回想",
  seriesId: "series_sokai_chronicle",
  seriesTitle: "蒼海年代記",
  sharedScopeId: "scope_sokai_chronicle",
  episodeId: "ep_01",
  episodeTitle: "第1話 潮待ちの回想",
  episodeNumber: 1,
};

afterEach(() => {
  storyTimelineActions.resetAllForTests();
  worldGraphMapActions.resetAllForTests();
  bibleVersionActions.resetAllForTests();
  shotCastingActions.resetAllForTests();
  worldBibleActions.resetAllForTests();
  vi.restoreAllMocks();
});

describe("作中時系列の年表と回想時の人物知識・所属・状態の保持 利用者シナリオ (Issue #512)", () => {
  it("シナリオ 1 (クローズ条件 1): 出会い・所属変更・衣装変更を年表に置き、前後場面から当時の状態と根拠の出来事をたどれ、未来の状態が過去場面へ混入しない（改名追従・内部ID非露出）", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const demo = applyFlashbackStoryTimelineDemo(STORY_CONTEXT);
    const tlState = getStoryTimelineState();
    const visibleEntries = getWorldBibleState().entries.filter((e) =>
      isEntryVisibleInContext(e, STORY_CONTEXT),
    );

    // 1. 出会いの「直前」スナップショット: 警備隊所属・濃紺制服・19歳・レンとは未面識。離反や衣替え、レンの正体は未来として遮断。
    const beforeEncounter = requireValue(
      resolveStoryPointSnapshot(
        tlState.document,
        tlState.scopeKey,
        demo.eventEncounterId,
        "before",
        visibleEntries,
      ),
      "beforeEncounter",
    );
    const aoiBefore = requireValue(
      beforeEncounter.subjectSnapshots.find((s) => s.subjectEntryId === demo.aoiId),
      "aoiBefore",
    );
    const activeLabelsBefore = aoiBefore.activeFacts.map((f) => f.fact.label);
    const futureLabelsBefore = aoiBefore.futureBlockedFacts.map((f) => f.fact.label);

    expect(activeLabelsBefore).toContain("港湾警備隊（若手巡察官）");
    expect(activeLabelsBefore).toContain("レンとは未面識（連邦の裏取引も知らない）");
    expect(activeLabelsBefore).toContain("港湾警備隊の濃紺制服（銀の羅針盤章）");
    expect(activeLabelsBefore).toContain("19歳（配属1年目）");
    expect(activeLabelsBefore).toContain("真鍮の合図灯");

    // 未来の出来事・事実（出会い後の知識・離反後の所属・衣替え後の衣装・偽造通行証）は過去場面に一切混入しない
    expect(activeLabelsBefore).not.toContain("レンの正体と連邦幹部の裏取引を知っている");
    expect(activeLabelsBefore).not.toContain("自由船団（協力者）");
    expect(activeLabelsBefore).not.toContain("潜伏用の民間レインコート");
    expect(activeLabelsBefore).not.toContain("旧港の偽造通行証");
    expect(futureLabelsBefore).toContain("レンの正体と連邦幹部の裏取引を知っている");
    expect(futureLabelsBefore).toContain("自由船団（協力者）");
    expect(futureLabelsBefore).toContain("潜伏用の民間レインコート");

    // 根拠の出来事をたどれること
    const guardFactBefore = requireValue(
      aoiBefore.activeFacts.find((f) => f.fact.label === "港湾警備隊（若手巡察官）"),
      "guardFactBefore",
    );
    expect(guardFactBefore.startEvent?.title).toBe("アオイが港湾警備隊へ配属される");
    expect(guardFactBefore.endEvent?.title).toBe("アオイが港湾警備隊を離反し自由船団へ加わる");

    // 2. 出会いの「時点」スナップショット: レンの正体を知り、関係が「警戒しつつ秘密を共有」へ変化。まだ警備隊所属＆濃紺制服。
    const atEncounter = requireValue(
      resolveStoryPointSnapshot(
        tlState.document,
        tlState.scopeKey,
        demo.eventEncounterId,
        "at",
        visibleEntries,
      ),
      "atEncounter",
    );
    const aoiAtEncounter = requireValue(
      atEncounter.subjectSnapshots.find((s) => s.subjectEntryId === demo.aoiId),
      "aoiAtEncounter",
    );
    const activeLabelsAtEncounter = aoiAtEncounter.activeFacts.map((f) => f.fact.label);
    expect(activeLabelsAtEncounter).toContain("レンの正体と連邦幹部の裏取引を知っている");
    expect(activeLabelsAtEncounter).toContain("警戒しつつ秘密を共有する関係");
    expect(activeLabelsAtEncounter).toContain("港湾警備隊（若手巡察官）");
    expect(activeLabelsAtEncounter).not.toContain("レンとは未面識（連邦の裏取引も知らない）");
    expect(activeLabelsAtEncounter).not.toContain("自由船団（協力者）");

    // 3. 衣替え（現在）時点: 自由船団所属・民間レインコート・20歳・共闘する相棒・偽造通行証へ切り替わっている
    const atCostume = requireValue(
      resolveStoryPointSnapshot(
        tlState.document,
        tlState.scopeKey,
        demo.eventCostumeId,
        "at",
        visibleEntries,
      ),
      "atCostume",
    );
    const aoiAtCostume = requireValue(
      atCostume.subjectSnapshots.find((s) => s.subjectEntryId === demo.aoiId),
      "aoiAtCostume",
    );
    const activeLabelsAtCostume = aoiAtCostume.activeFacts.map((f) => f.fact.label);
    expect(activeLabelsAtCostume).toContain("自由船団（協力者）");
    expect(activeLabelsAtCostume).toContain("潜伏用の民間レインコート");
    expect(activeLabelsAtCostume).toContain("20歳（離反後・本編現在）");
    expect(activeLabelsAtCostume).toContain("自由船団で共闘する相棒");
    expect(activeLabelsAtCostume).toContain("旧港の偽造通行証");
    expect(activeLabelsAtCostume).not.toContain("港湾警備隊（若手巡察官）");
    expect(activeLabelsAtCostume).not.toContain("港湾警備隊の濃紺制服（銀の羅針盤章）");

    // 4. 設定記事の改名追従（不変 entryId で参照しているため改名しても途切れない）
    worldBibleActions.updateEntry(demo.aoiId, { title: "蒼井 ミナト" }, "主人公名を改訂");
    const renamedVisible = getWorldBibleState().entries.filter((e) =>
      isEntryVisibleInContext(e, STORY_CONTEXT),
    );
    const renamedSnap = requireValue(
      resolveStoryPointSnapshot(
        getStoryTimelineState().document,
        tlState.scopeKey,
        demo.eventEncounterId,
        "before",
        renamedVisible,
      ),
      "renamedSnap",
    );
    expect(renamedSnap.subjectSnapshots.some((s) => s.subjectTitle === "蒼井 ミナト")).toBe(true);

    // 5. 永続化と再読込後の再現
    expect(storage.getItem(STORY_TIMELINE_STORAGE_KEY)).toContain("アオイが港湾警備隊へ配属される");
    storyTimelineActions.reloadFromStorage();
    expect(getStoryTimelineState().document.events.length).toBeGreaterThanOrEqual(4);

    // 6. UI レンダリング検証（3軸表示＋内部管理 ID が一般制作者画面に一切露出しないこと）
    const html = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context: STORY_CONTEXT,
        initialTab: "timeline",
      }),
    );
    const visibleText = stripHtmlTagsToVisibleText(html);
    expect(visibleText).toContain("軸1 上映順");
    expect(visibleText).toContain("軸2 物語上の時点");
    expect(visibleText).toContain("軸3 設定改訂版");
    expect(visibleText).toContain("蒼井 ミナト");
    expect(visibleText).toContain("港湾警備隊（若手巡察官）");
    expect(visibleText).toContain("未来の事実");
    expect(visibleText).not.toMatch(/\b(wb|cut|scene|ste|stf|ver)_[a-z0-9_]+\b/i);
  });

  it("シナリオ 2 (クローズ条件 2): 回想カットを本編後半から冒頭（00:00）へ並べ替えても、物語上の時点・当時の知識/所属・採用した設定版は一切変わらない", async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const demo = applyFlashbackStoryTimelineDemo(STORY_CONTEXT);
    const visibleEntries = getWorldBibleState().entries.filter((e) =>
      isEntryVisibleInContext(e, STORY_CONTEXT),
    );

    // 元の並び: 本編現在が冒頭 (00:00), 回想カットが後半 (00:12)
    const timelineBeforeMove = await buildTimelineWithClips([
      {
        id: demo.cutPresentId,
        name: "C02 本編現在：レインコートで合流",
        startMs: 0,
        durationMs: 6000,
      },
      {
        id: demo.cutEncounterId,
        name: "C03 中盤回想：路地裏での初対面",
        startMs: 6000,
        durationMs: 6000,
      },
      {
        id: demo.cutFlashbackId,
        name: "C01 回想：出会い直前の単独巡回",
        startMs: 12000,
        durationMs: 4500,
      },
    ]);
    const cutsBefore = extractTimelineCuts(
      timelineBeforeMove,
      getShotCastingState().document.manualCuts,
      STORY_CONTEXT.projectId,
    );
    const flashbackCutBefore = requireValue(
      cutsBefore.find((c) => c.clipId === demo.cutFlashbackId),
      "flashbackCutBefore",
    );
    const resolvedBefore = resolveCutStoryTimeline(
      getStoryTimelineState().document,
      getStoryTimelineState().scopeKey,
      flashbackCutBefore,
      {
        visibleEntries,
        castingDoc: getShotCastingState().document,
        versionDoc: getBibleVersionState().document,
        context: STORY_CONTEXT,
      },
    );
    expect(resolvedBefore.playbackOrder).toBe(3);
    expect(resolvedBefore.resolutionStatus).toBe("confirmed");
    expect(resolvedBefore.snapshot?.anchorEvent.eventId).toBe(demo.eventEncounterId);
    expect(resolvedBefore.snapshot?.phase).toBe("before");

    // 並べ替え後: 回想カットを冒頭 1 番目 (00:00) へ移動し、本編現在を後半 (00:10) へ移動
    const timelineAfterMove = await buildTimelineWithClips([
      {
        id: demo.cutFlashbackId,
        name: "C01 冒頭回想：出会い直前の単独巡回",
        startMs: 0,
        durationMs: 4500,
      },
      {
        id: demo.cutEncounterId,
        name: "C03 中盤回想：路地裏での初対面",
        startMs: 4500,
        durationMs: 6000,
      },
      {
        id: demo.cutPresentId,
        name: "C02 本編現在：レインコートで合流",
        startMs: 10500,
        durationMs: 6000,
      },
    ]);
    const cutsAfter = extractTimelineCuts(
      timelineAfterMove,
      getShotCastingState().document.manualCuts,
      STORY_CONTEXT.projectId,
    );
    const flashbackCutAfter = requireValue(
      cutsAfter.find((c) => c.clipId === demo.cutFlashbackId),
      "flashbackCutAfter",
    );
    const presentCutAfter = requireValue(
      cutsAfter.find((c) => c.clipId === demo.cutPresentId),
      "presentCutAfter",
    );

    const resolvedAfter = resolveCutStoryTimeline(
      getStoryTimelineState().document,
      getStoryTimelineState().scopeKey,
      flashbackCutAfter,
      {
        visibleEntries,
        castingDoc: getShotCastingState().document,
        versionDoc: getBibleVersionState().document,
        context: STORY_CONTEXT,
      },
    );
    const resolvedPresentAfter = resolveCutStoryTimeline(
      getStoryTimelineState().document,
      getStoryTimelineState().scopeKey,
      presentCutAfter,
      {
        visibleEntries,
        castingDoc: getShotCastingState().document,
        versionDoc: getBibleVersionState().document,
        context: STORY_CONTEXT,
      },
    );

    // 軸1（上映順）だけが 3 -> 1 へ変わり、軸2（物語時点・当時状態）と軸3（採用版・カット例外）は完全一致
    expect(resolvedAfter.playbackOrder).toBe(1);
    expect(resolvedAfter.cut.startMs).toBe(0);
    expect(resolvedAfter.snapshot?.anchorEvent.eventId).toBe(
      resolvedBefore.snapshot?.anchorEvent.eventId,
    );
    expect(resolvedAfter.snapshot?.phase).toBe(resolvedBefore.snapshot?.phase);
    expect(
      resolvedAfter.snapshot?.subjectSnapshots[0]?.activeFacts.map((f) => f.fact.label),
    ).toEqual(resolvedBefore.snapshot?.subjectSnapshots[0]?.activeFacts.map((f) => f.fact.label));
    expect(resolvedAfter.adoptedVersions).toEqual(resolvedBefore.adoptedVersions);
    expect(resolvedAfter.adoptedVersions.some((v) => v.pinned && v.versionLabel === "v1")).toBe(
      true,
    );
    expect(
      resolvedAfter.cutExceptions.map(({ clipId, labelJa, mode, detailJa, reason }) => ({
        clipId,
        labelJa,
        mode,
        detailJa,
        reason,
      })),
    ).toEqual(
      resolvedBefore.cutExceptions.map(({ clipId, labelJa, mode, detailJa, reason }) => ({
        clipId,
        labelJa,
        mode,
        detailJa,
        reason,
      })),
    );
    expect(resolvedAfter.cutExceptions[0]?.clipName).toBe("C01 冒頭回想：出会い直前の単独巡回");

    // さらに本編現在が冒頭 (1番目) で回想が後半 (3番目) に並んだ場合は回想逆転（isFlashbackInversion）として検出される
    const presentCutBefore = requireValue(
      cutsBefore.find((c) => c.clipId === demo.cutPresentId),
      "presentCutBefore",
    );
    const resolvedPresentBefore = resolveCutStoryTimeline(
      getStoryTimelineState().document,
      getStoryTimelineState().scopeKey,
      presentCutBefore,
      {
        visibleEntries,
        castingDoc: getShotCastingState().document,
        versionDoc: getBibleVersionState().document,
        context: STORY_CONTEXT,
      },
    );
    const comparison = compareCutStoryStates(resolvedPresentBefore, resolvedBefore);
    expect(comparison.isFlashbackInversion).toBe(true);
    expect(comparison.subjectDiffs.length).toBeGreaterThan(0);
    const aoiDiff = requireValue(
      comparison.subjectDiffs.find((d) => d.subjectEntryId === demo.aoiId),
      "aoiDiff",
    );
    expect(aoiDiff.onlyInCutA.some((f) => f.fact.label === "自由船団（協力者）")).toBe(true);
    expect(aoiDiff.onlyInCutB.some((f) => f.fact.label === "港湾警備隊（若手巡察官）")).toBe(true);
    // 冒頭回想移動後の比較でも差分が一貫していること
    const comparisonAfter = compareCutStoryStates(resolvedAfter, resolvedPresentAfter);
    expect(comparisonAfter.isFlashbackInversion).toBe(false);
  });

  it("シナリオ 3 (クローズ条件 2 — Ambiguous Time Guard): 時点が未定または複数候補で曖昧な場合は推測で未来/現在を適用せず確定を促し、確定後に当時の状態を解決する", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const demo = applyFlashbackStoryTimelineDemo(STORY_CONTEXT);
    const visibleEntries = getWorldBibleState().entries.filter((e) =>
      isEntryVisibleInContext(e, STORY_CONTEXT),
    );

    // 1. 複数候補で曖昧なカット（demo.cutAmbiguousId）
    const ambiguousCut: TimelineCutDescriptor = {
      clipId: demo.cutAmbiguousId,
      clipName: "C04 挿入案：合図灯を見つめる手元（時点未確定）",
      trackId: "track_v1",
      trackName: "映像 V1",
      trackKind: "video",
      startMs: 16000,
      durationMs: 3000,
      orderIndex: 3,
      isManualPreStoryboard: false,
    };
    const resolvedAmbiguous = resolveCutStoryTimeline(
      getStoryTimelineState().document,
      getStoryTimelineState().scopeKey,
      ambiguousCut,
      {
        visibleEntries,
        castingDoc: getShotCastingState().document,
        versionDoc: getBibleVersionState().document,
        context: STORY_CONTEXT,
      },
    );
    expect(resolvedAmbiguous.resolutionStatus).toBe("ambiguous");
    expect(resolvedAmbiguous.requiresConfirmation).toBe(true);
    expect(resolvedAmbiguous.snapshot).toBeNull(); // 推測で未来・現在を絶対に適用しない
    expect(resolvedAmbiguous.candidateEvents).toHaveLength(2);
    expect(resolvedAmbiguous.confirmationPromptJa).toContain("時点が曖昧です");

    // 2. 時点がまったく未定のカット（バインディング未登録）
    const unsetCut: TimelineCutDescriptor = {
      clipId: "cut_brand_new_unset",
      clipName: "C05 新規挿入カット（時点未定）",
      trackId: "track_v1",
      trackName: "映像 V1",
      trackKind: "video",
      startMs: 19000,
      durationMs: 2500,
      orderIndex: 4,
      isManualPreStoryboard: false,
    };
    const resolvedUnset = resolveCutStoryTimeline(
      getStoryTimelineState().document,
      getStoryTimelineState().scopeKey,
      unsetCut,
      {
        visibleEntries,
        castingDoc: getShotCastingState().document,
        versionDoc: getBibleVersionState().document,
        context: STORY_CONTEXT,
      },
    );
    expect(resolvedUnset.resolutionStatus).toBe("unset");
    expect(resolvedUnset.requiresConfirmation).toBe(true);
    expect(resolvedUnset.snapshot).toBeNull();
    expect(resolvedUnset.confirmationPromptJa).toContain("時点が未定です");
    expect(resolvedUnset.candidateEvents.length).toBeGreaterThanOrEqual(4);

    // 3. UI レンダリングで曖昧カットを選択した際、Ambiguous Time Guard ガイドが出ること
    storyTimelineActions.selectCut(demo.cutAmbiguousId);
    const htmlAmbiguous = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context: STORY_CONTEXT,
        initialTab: "timeline",
      }),
    );
    const visibleAmbiguous = stripHtmlTagsToVisibleText(htmlAmbiguous);
    expect(visibleAmbiguous).toContain("時点が曖昧です");
    expect(visibleAmbiguous).toContain("推測で未来や現在の設定を適用していません");
    expect(visibleAmbiguous).not.toMatch(/\b(wb|cut|scene|ste|stf|ver)_[a-z0-9_]+\b/i);

    // 4. 候補から「出会い（時点）」を確定すると初めて当時スナップショットが解決表示される
    storyTimelineActions.setBinding({
      targetKind: "cut",
      targetId: demo.cutAmbiguousId,
      status: "confirmed",
      eventId: demo.eventEncounterId,
      phase: "at",
    });
    const resolvedConfirmed = resolveCutStoryTimeline(
      getStoryTimelineState().document,
      getStoryTimelineState().scopeKey,
      ambiguousCut,
      {
        visibleEntries,
        castingDoc: getShotCastingState().document,
        versionDoc: getBibleVersionState().document,
        context: STORY_CONTEXT,
      },
    );
    expect(resolvedConfirmed.resolutionStatus).toBe("confirmed");
    expect(resolvedConfirmed.requiresConfirmation).toBe(false);
    expect(resolvedConfirmed.snapshot?.anchorEvent.eventId).toBe(demo.eventEncounterId);
    expect(
      resolvedConfirmed.snapshot?.subjectSnapshots[0]?.activeFacts.some(
        (f) => f.fact.label === "レンの正体と連邦幹部の裏取引を知っている",
      ),
    ).toBe(true);
  });

  it("シナリオ 4 (クローズ条件 3): 出来事の順序変更前に影響場面と矛盾の可能性（期間逆転・前提逆転・知識変化）を確認でき、承認固定版（#509）とカット固有例外（#508）は勝手に変わらない", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const demo = applyFlashbackStoryTimelineDemo(STORY_CONTEXT);
    const visibleEntries = getWorldBibleState().entries.filter((e) =>
      isEntryVisibleInContext(e, STORY_CONTEXT),
    );
    const cuts = extractTimelineCuts(
      null,
      getShotCastingState().document.manualCuts,
      STORY_CONTEXT.projectId,
    );

    // 変更前の #509 承認済み固定版と #508 カット固有例外のスナップショットを控えておく
    const versionDocBefore = JSON.stringify(getBibleVersionState().document);
    const castingDocBefore = JSON.stringify(getShotCastingState().document);

    // 出来事「離反（order 2）」を「配属（order 0）」より前の order 0 へ移動しようとする事前プレビュー
    const preview = requireValue(
      previewStoryEventReorder(
        getStoryTimelineState().document,
        getStoryTimelineState().scopeKey,
        demo.eventDefectionId,
        0,
        {
          visibleEntries,
          cuts,
          castingDoc: getShotCastingState().document,
          versionDoc: getBibleVersionState().document,
        },
      ),
      "reorderPreview",
    );

    expect(preview.isNoOp).toBe(false);
    expect(preview.fromOrder).toBe(2);
    expect(preview.toOrder).toBe(0);
    expect(preview.hasContradictions).toBe(true);

    // 期間逆転（港湾警備隊：配属→離反が逆転）と前提逆転（離反が前提の出会いより前になる）が検出されること
    const kinds = preview.contradictions.map((c) => c.kind);
    expect(kinds).toContain("inverted_span");
    expect(kinds).toContain("prerequisite_violation");
    expect(kinds).toContain("knowledge_timeline_shift");

    // 影響する場面・カットが一覧で取得できること
    expect(preview.affectedTargets.length).toBeGreaterThan(0);
    const affectedFlashback = preview.affectedTargets.find(
      (t) => t.targetId === demo.cutFlashbackId,
    );
    expect(affectedFlashback).toBeDefined();
    expect(affectedFlashback?.gainedFacts.some((f) => f.fact.label === "自由船団（協力者）")).toBe(
      true,
    );
    expect(
      affectedFlashback?.lostFacts.some((f) => f.fact.label === "港湾警備隊（若手巡察官）"),
    ).toBe(true);

    // 保護対象（承認固定版とカット固有例外）が事前確認に表示されること
    expect(preview.preservedPinnedVersions.length).toBeGreaterThanOrEqual(1);
    expect(preview.preservedCastingExceptions.length).toBeGreaterThanOrEqual(2);
    expect(
      preview.preservedCastingExceptions.some(
        (ex) => ex.mode === "exclude" && ex.clipId === demo.cutFlashbackId,
      ),
    ).toBe(true);

    // 実際に順序変更を実行しても、#509 固定版と #508 カット固有例外（override / exclude）は 1 バイトも変わらない
    storyTimelineActions.reorderEvent(demo.eventDefectionId, 0);
    expect(JSON.stringify(getBibleVersionState().document)).toBe(versionDocBefore);
    expect(JSON.stringify(getShotCastingState().document)).toBe(castingDocBefore);

    // Undo で年表の順序変更自体も安全に元へ戻せる
    expect(storyTimelineActions.undo()).toBe(true);
    const restoredOrder = getStoryTimelineState().document.events.find(
      (e) => e.eventId === demo.eventDefectionId,
    )?.order;
    expect(restoredOrder).toBe(2);
    expect(storyTimelineActions.redo()).toBe(true);
    expect(
      getStoryTimelineState().document.events.find((e) => e.eventId === demo.eventDefectionId)
        ?.order,
    ).toBe(0);
  });

  it("シナリオ 5 (年表未使用作品の互換性): 年表を登録しない通常作品では既存編集に支障なく警告も出ない", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const commercialContext: WorldBibleContext = {
      projectId: "proj_single_cm",
      projectTitle: "新商品ボトル 15秒CM",
      seriesId: null,
      seriesTitle: null,
      sharedScopeId: undefined,
    };
    worldBibleActions.syncContext(commercialContext, { seedIfEmpty: false });
    shotCastingActions.syncContext(commercialContext);
    bibleVersionActions.syncContext(commercialContext);
    storyTimelineActions.syncContext(commercialContext);

    const product = worldBibleActions.addEntry({
      kind: "product",
      title: "保温ボトル マットブラック",
      summary: "15秒CMの主役商品。",
    });
    const cut = shotCastingActions.addManualCut({ name: "C01 商品寄りカット", durationMs: 3000 });
    shotCastingActions.setCastMemberField(
      "cut",
      cut.clipId,
      { entryId: product.entryId, subjectKind: "product", fallbackTitle: product.title },
      "costumeOrColor",
      overrideField("限定マットネイビー", "CMラストカット特例"),
    );
    shotCastingActions.setCastMemberField(
      "cut",
      cut.clipId,
      { entryId: product.entryId, subjectKind: "product", fallbackTitle: product.title },
      "props",
      excludeField("余計な小物は映さない"),
    );

    const visibleEntries = getWorldBibleState().entries.filter((e) =>
      isEntryVisibleInContext(e, commercialContext),
    );
    const cuts = extractTimelineCuts(
      null,
      getShotCastingState().document.manualCuts,
      commercialContext.projectId,
    );
    const firstCut = requireValue(cuts[0], "firstCut");
    const resolved = resolveCutStoryTimeline(
      getStoryTimelineState().document,
      getStoryTimelineState().scopeKey,
      firstCut,
      {
        visibleEntries,
        castingDoc: getShotCastingState().document,
        versionDoc: getBibleVersionState().document,
        context: commercialContext,
      },
    );

    // 年表未使用作品では強制的な曖昧警告を出さない（not_used / requiresConfirmation: false）
    expect(resolved.resolutionStatus).toBe("not_used");
    expect(resolved.requiresConfirmation).toBe(false);
    expect(resolved.confirmationPromptJa).toBeNull();
    expect(resolved.cutExceptions).toHaveLength(2);

    // 一覧タブでも不要な年表バーは出ず、年表タブでは穏やかな案内が出る
    const articlesHtml = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context: commercialContext,
        initialTab: "articles",
      }),
    );
    expect(articlesHtml).not.toContain("world-bible-editor-timeline-bar");

    const timelineHtml = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context: commercialContext,
        initialTab: "timeline",
      }),
    );
    const visibleText = stripHtmlTagsToVisibleText(timelineHtml);
    expect(visibleText).toContain("作中時系列の年表は必要な作品だけ使えます");
    expect(visibleText).toContain("最初の出来事を年表に追加");
    expect(visibleText).not.toMatch(/\b(wb|cut|scene|ste|stf|ver)_[a-z0-9_]+\b/i);
  });
});
