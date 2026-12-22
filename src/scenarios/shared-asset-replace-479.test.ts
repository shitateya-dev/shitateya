import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import {
  createEmptyBibleVersionDocument,
  ensureBaselineRevision,
  registerEpisodeAdoption,
  resolveAdoptedEntrySnapshot,
} from "../features/bible/bibleVersionEngine";
import type { WorldBibleEntry } from "../features/bible/worldBibleEngine";
import {
  applyAssetVersionToSelectedUsages,
  applyClipSourcePatchesToTimeline,
  canDeleteAssetVersion,
  clearSharedAssetReplaceDoc,
  computeOutputAssetCombination,
  createAssetRevision,
  createEmptySharedAssetReplaceDoc,
  discoverAssetUsages,
  findLinkedBibleImpactForAsset,
  loadSharedAssetReplaceDoc,
  replaceSampleViaNewBibleRevision,
  revertAssetReplaceHistoryEntry,
  SHARED_ASSET_REPLACE_STORAGE_KEY,
  saveSharedAssetReplaceDoc,
  setUsagePinned,
} from "../features/library/sharedAssetReplaceEngine";
import type { AssetLibraryEntryDto_Serialize } from "../generated/bindings";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makeAsset(id: string, title: string, relPath: string): AssetLibraryEntryDto_Serialize {
  return {
    id,
    title,
    kind: "image",
    originalFilename: relPath.split("/").pop() ?? relPath,
    storedRelPath: relPath,
    companionRelPaths: [],
    thumbnailRelPath: null,
    thumbnailUri: null,
    fileSizeBytes: 1024,
    geometry: null,
    recipe: {
      language: "prompt",
      prompt: "",
      script: "",
      styleSummary: "",
      qualityNotes: "",
      tags: [],
      rating: 4,
    },
    createdAtIso: "2026-12-23T00:00:00Z",
    updatedAtIso: "2026-12-23T00:00:00Z",
    usedInProjects: [],
  };
}

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: createMemoryStorage(),
  });
  clearSharedAssetReplaceDoc();
});

afterEach(() => {
  clearSharedAssetReplaceDoc();
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  } else {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});

describe("Issue #479: 共通素材の差し替え前確認・固定場面保護・選択更新・巻き戻し・見本影響確認", () => {
  it("シナリオ1〜3: 使用箇所（複合クリップ内含む）検出、固定場面除外の2か所選択更新、実クリップ参照変更、保存復元、LIFO巻き戻し", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "シリーズ本編",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#14161b" },
    });
    const logoAsset = makeAsset("asset_logo", "共通ロゴ", "assets/shared_logo_v1.png");
    const otherAsset = makeAsset("asset_hero", "主人公 設定画", "assets/hero_v1.png");

    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "ep1_op",
        name: "第1話 冒頭",
        sourcePath: "assets/shared_logo_v1.png",
        startMs: 0,
        durationMs: 2000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });
    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "ep2_op",
        name: "第2話 冒頭",
        sourcePath: "assets/shared_logo_v1.png",
        startMs: 2000,
        durationMs: 2000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });
    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "ep3_op",
        name: "第3話 冒頭",
        sourcePath: "assets/shared_logo_v1.png",
        startMs: 4000,
        durationMs: 2000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });
    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "trailer_logo_src",
        name: "ロゴ",
        sourcePath: "assets/shared_logo_v1.png",
        startMs: 6000,
        durationMs: 1500,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });
    await client.createCompoundClip?.({
      projectId: project.id,
      compoundId: "cmp_trailer",
      name: "予告バンパー",
      selections: [{ trackId: "v1", clipId: "trailer_logo_src" }],
    });
    await client.setCompoundInstanceMetadata?.({
      projectId: project.id,
      clipId: "cmp_trailer",
      meta: { usageLabel: "予告", episodeLabel: "第3話" },
    });
    // 別素材クリップは混入しない
    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "hero_cut",
        name: "主人公カット",
        sourcePath: "assets/hero_v1.png",
        startMs: 8000,
        durationMs: 2000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });

    let timeline = await client.getTimeline(project.id);
    let doc = createEmptySharedAssetReplaceDoc();

    // 使用箇所 4 か所（直下 3 + 複合クリップ内 1）。別素材は混ざらない
    const usagesBefore = discoverAssetUsages(logoAsset, timeline, doc, project.id);
    expect(usagesBefore).toHaveLength(4);
    expect(
      usagesBefore.some((u) => u.scope === "compound" && u.displayLabel.includes("予告バンパー")),
    ).toBe(true);
    expect(discoverAssetUsages(otherAsset, timeline, doc, project.id)).toHaveLength(1);
    const comboBefore = computeOutputAssetCombination(usagesBefore);

    // 新版 v2 を登録しても全場面は v1 のまま
    const v2Res = createAssetRevision(doc, project.id, logoAsset, {
      sourcePath: "assets/shared_logo_v2.png",
      changeReason: "ロゴ刷新",
    });
    expect(v2Res.ok).toBe(true);
    if (!v2Res.ok) return;
    doc = v2Res.doc;
    expect(
      discoverAssetUsages(logoAsset, timeline, doc, project.id).every(
        (u) => u.adoptedVersionLabel === "v1",
      ),
    ).toBe(true);

    // 第1話 冒頭を固定
    const ep1 = usagesBefore.find((u) => u.clipId === "ep1_op");
    const ep2 = usagesBefore.find((u) => u.clipId === "ep2_op");
    const trailerNested = usagesBefore.find((u) => u.scope === "compound");
    expect(ep1 && ep2 && trailerNested).toBeTruthy();
    if (!ep1 || !ep2 || !trailerNested) return;
    doc = setUsagePinned(doc, project.id, ep1, true);
    const usagesPinned = discoverAssetUsages(logoAsset, timeline, doc, project.id);

    // 負の検証: 0件選択・固定場面のみ選択・存在しない版・別素材版
    expect(
      applyAssetVersionToSelectedUsages(
        doc,
        project.id,
        logoAsset,
        usagesPinned,
        [],
        v2Res.version.versionId,
        "x",
      ).ok,
    ).toBe(false);
    expect(
      applyAssetVersionToSelectedUsages(
        doc,
        project.id,
        logoAsset,
        usagesPinned,
        [ep1.usageKey],
        v2Res.version.versionId,
        "x",
      ).ok,
    ).toBe(false);
    expect(
      applyAssetVersionToSelectedUsages(
        doc,
        project.id,
        logoAsset,
        usagesPinned,
        [ep2.usageKey],
        "av_missing_v9",
        "x",
      ).ok,
    ).toBe(false);
    expect(canDeleteAssetVersion(usagesPinned, ep1.adoptedVersionId).ok).toBe(false);

    // 第1話(固定)も誤って指定して、第2話と予告バンパー内の2か所だけ更新 -> 固定は自動除外され2か所のみ更新
    const applyRes = applyAssetVersionToSelectedUsages(
      doc,
      project.id,
      logoAsset,
      usagesPinned,
      [ep1.usageKey, ep2.usageKey, trailerNested.usageKey],
      v2Res.version.versionId,
      "ロゴ刷新",
    );
    expect(applyRes.ok).toBe(true);
    if (!applyRes.ok) return;
    expect(applyRes.patches).toHaveLength(2);
    expect(applyRes.skippedPinnedLabels).toHaveLength(1);
    doc = applyRes.doc;

    // 実タイムラインクリップ（トップレベル＆複合クリップ内）の sourcePath が書き換わることを直接検証
    timeline = applyClipSourcePatchesToTimeline(timeline, applyRes.patches);
    const ep1Clip = timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === "ep1_op");
    const ep2Clip = timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === "ep2_op");
    const ep3Clip = timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === "ep3_op");
    const nestedClip = timeline.compoundDefinitions?.cmp_trailer?.tracks
      .flatMap((t) => t.clips)
      .find((c) => c.id === "trailer_logo_src");
    expect(ep1Clip?.sourcePath).toBe("assets/shared_logo_v1.png");
    expect(ep2Clip?.sourcePath).toBe("assets/shared_logo_v2.png");
    expect(ep3Clip?.sourcePath).toBe("assets/shared_logo_v1.png");
    expect(nestedClip?.sourcePath).toBe("assets/shared_logo_v2.png");

    // 保存・再読込復元＋別作品非波及
    saveSharedAssetReplaceDoc(doc);
    const reloadedDoc = loadSharedAssetReplaceDoc();
    expect(reloadedDoc.projects.other_project).toBeUndefined();
    const usagesAfterReload = discoverAssetUsages(logoAsset, timeline, reloadedDoc, project.id);
    expect(usagesAfterReload.find((u) => u.clipId === "ep1_op")?.pinned).toBe(true);
    expect(usagesAfterReload.find((u) => u.clipId === "ep2_op")?.adoptedVersionLabel).toBe("v2");

    // 同一版への更新は拒否（履歴増えない）
    expect(
      applyAssetVersionToSelectedUsages(
        reloadedDoc,
        project.id,
        logoAsset,
        usagesAfterReload,
        [ep2.usageKey],
        v2Res.version.versionId,
        "重複更新",
      ).ok,
    ).toBe(false);

    // 巻き戻しで実クリップの sourcePath と出力組み合わせ（版・素材）が更新前と完全一致し、固定は維持される
    const revertRes = revertAssetReplaceHistoryEntry(
      reloadedDoc,
      project.id,
      applyRes.historyEntry.id,
      usagesAfterReload,
    );
    expect(revertRes.ok).toBe(true);
    if (!revertRes.ok) return;
    timeline = applyClipSourcePatchesToTimeline(timeline, revertRes.patches);
    const usagesReverted = discoverAssetUsages(logoAsset, timeline, revertRes.doc, project.id);
    expect(
      computeOutputAssetCombination(usagesReverted).map(
        ({ usageKey, sourcePath, versionLabel }) => ({
          usageKey,
          sourcePath,
          versionLabel,
        }),
      ),
    ).toEqual(
      comboBefore.map(({ usageKey, sourcePath, versionLabel }) => ({
        usageKey,
        sourcePath,
        versionLabel,
      })),
    );
    expect(usagesReverted.find((u) => u.clipId === "ep1_op")?.pinned).toBe(true);

    // 二重巻き戻しは拒否
    expect(
      revertAssetReplaceHistoryEntry(
        revertRes.doc,
        project.id,
        applyRes.historyEntry.id,
        usagesReverted,
      ).ok,
    ).toBe(false);

    // 破損データから安全起動
    globalThis.localStorage.setItem(SHARED_ASSET_REPLACE_STORAGE_KEY, "{broken");
    expect(loadSharedAssetReplaceDoc()).toEqual(createEmptySharedAssetReplaceDoc());
  });

  it("シナリオ4: 見本差し替え前に参照中設定と採用済み場面を把握でき、新版追加で承認済み設定・公開版が不変", () => {
    const heroV1 = makeAsset("hero_v1", "主人公 設定画 v1", "assets/hero_v1.png");
    const heroV2 = makeAsset("hero_v2", "主人公 設定画 v2", "assets/hero_v2.png");
    const entry: WorldBibleEntry = {
      entryId: "wb_costume_1",
      kind: "costume",
      title: "主人公の衣装",
      disambiguationTag: "",
      scope: "series",
      seriesId: "s1",
      sharedScopeId: undefined as unknown as null,
      projectId: "p1",
      summary: "標準衣装の決まり",
      rules: ["上着は紺色"],
      details: "ボタンは金",
      linkedSamples: [
        {
          assetId: heroV1.id,
          roleLabel: "正面見本",
          capturedTitle: heroV1.title,
          capturedKind: heroV1.kind,
          note: "初版",
          linkedAtIso: "2026-12-23T00:00:00Z",
        },
      ],
      createdAtIso: "2026-12-23T00:00:00Z",
      updatedAtIso: "2026-12-23T00:00:00Z",
    };

    const base = ensureBaselineRevision(createEmptyBibleVersionDocument(), entry);
    let versionDoc = registerEpisodeAdoption(base.document, {
      entryId: entry.entryId,
      scopeKind: "episode",
      scopeId: "ep1",
      scopeTitle: "第1話",
      statusLabel: "承認済み・公開",
      adoptedVersionId: base.revision.versionId,
      pinned: true,
      approved: true,
    }).document;
    versionDoc = registerEpisodeAdoption(versionDoc, {
      entryId: entry.entryId,
      scopeKind: "episode",
      scopeId: "ep2",
      scopeTitle: "第2話",
      statusLabel: "作業中",
      adoptedVersionId: base.revision.versionId,
      pinned: false,
      approved: false,
    }).document;

    // 差し替え前に参照中設定と承認済み/作業中の両話が見える
    const impacts = findLinkedBibleImpactForAsset(heroV1.id, [entry], versionDoc);
    expect(impacts).toHaveLength(1);
    expect(impacts[0].entryTitle).toBe("主人公の衣装");
    expect(
      impacts[0].adoptions.some((a) => a.scopeTitle === "第1話" && a.approved && a.pinned),
    ).toBe(true);
    expect(impacts[0].adoptions.some((a) => a.scopeTitle === "第2話" && !a.approved)).toBe(true);

    // 差し替え前の承認済み第1話の解決結果
    const ep1Before = resolveAdoptedEntrySnapshot(versionDoc, entry, "episode", "ep1");

    // 新版 v2 として見本差し替え
    const replaced = replaceSampleViaNewBibleRevision(
      versionDoc,
      entry,
      heroV1.id,
      heroV2,
      "第2話向け見本更新",
    );
    expect(replaced.revision.label).toBe("v2");
    expect(replaced.revision.snapshot.linkedSamples[0]?.assetId).toBe(heroV2.id);

    // 承認済み第1話の解決結果が文字・構造とも完全一致（変更 0 件）
    const ep1After = resolveAdoptedEntrySnapshot(replaced.document, entry, "episode", "ep1");
    expect(ep1After).toEqual(ep1Before);
    expect(ep1After.revision?.snapshot.linkedSamples[0]?.assetId).toBe(heroV1.id);
    // 作業中の第2話も自動更新されない
    const ep2After = resolveAdoptedEntrySnapshot(replaced.document, entry, "episode", "ep2");
    expect(ep2After.revision?.snapshot.linkedSamples[0]?.assetId).toBe(heroV1.id);
  });
});
