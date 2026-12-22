import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyCommercialGraphMapDemo,
  applyWorldbuildingGraphMapDemo,
  bibleVersionActions,
  getContextualKindShortLabel,
  getShotCastingState,
  getWorldBibleState,
  getWorldGraphMapState,
  isEntryVisibleInContext,
  overrideField,
  resolveWorldGraphView,
  resolveWorldStageMapView,
  shotCastingActions,
  WORLD_GRAPH_MAP_STORAGE_KEY,
  type WorldBibleContext,
  WorldBibleWorkspace,
  worldBibleActions,
  worldGraphMapActions,
} from "../features/bible";
import { createSeedLibraryEntries } from "../features/library";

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
 * 一般制作者向け UI に内部管理 ID (`wb_...`, `cut_...`, `rel_...`, `pin_...`) が露出していないか検査する。
 */
function stripHtmlTagsToVisibleText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

afterEach(() => {
  worldGraphMapActions.resetAllForTests();
  bibleVersionActions.resetAllForTests();
  shotCastingActions.resetAllForTests();
  worldBibleActions.resetAllForTests();
  vi.restoreAllMocks();
});

describe("設定間のつながり（人物相関図）と舞台地図の双方向ジャンプ 利用者シナリオ (Issue #511)", () => {
  it("シナリオ 1 (クローズ条件 1): 人物・組織・国・文化・世界のルールを必要な種別だけ整理し、人物相関図から関係の向き・所属・根拠設定を確認・ジャンプできる（内部ID非露出）", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const storyContext: WorldBibleContext = {
      projectId: "proj_ep01_port",
      projectTitle: "第1話 潮待ちの夜",
      seriesId: "series_sokai_chronicle",
      seriesTitle: "蒼海年代記",
      sharedScopeId: "scope_sokai",
      episodeId: "ep_01",
      episodeTitle: "第1話 潮待ちの夜",
      episodeNumber: 1,
    };

    worldBibleActions.syncContext(storyContext, { seedIfEmpty: false });
    shotCastingActions.syncContext(storyContext);
    worldGraphMapActions.syncContext(storyContext);

    const nation = worldBibleActions.addEntry({
      kind: "nation",
      title: "蒼海連邦",
      summary: "七つの港湾都市を結ぶ海洋連邦。",
    });
    const org = worldBibleActions.addEntry({
      kind: "organization",
      title: "港湾警備隊",
      summary: "夜間航行と密輸を取り締まる連邦の実働部隊。",
    });
    const culture = worldBibleActions.addEntry({
      kind: "culture",
      title: "潮待ちの灯り",
      summary: "雨上がりの夜に軒先へ暖色の手提げ灯を吊るす風習。",
    });
    const rule = worldBibleActions.addEntry({
      kind: "world_rule",
      title: "夜間航行禁止条約",
      summary: "日没から夜明けまで無許可船舶の出入港を禁じる連邦基本法。",
      rules: ["許可灯は暖色アンバーのみ有効"],
    });
    const aoi = worldBibleActions.addEntry({
      kind: "character",
      title: "主人公 アオイ",
      disambiguationTag: "旧区画・若手巡察官",
      summary: "港湾警備隊に所属する若手隊員。",
    });
    const ren = worldBibleActions.addEntry({
      kind: "character",
      title: "情報屋 レン",
      disambiguationTag: "旧港の連絡役",
      summary: "夜間条約の抜け道を知る元船乗り。",
    });
    // 広告用の不要な種別（商品）も1件混ぜておき、物語プリセットで除外されることも検証
    const unusedProduct = worldBibleActions.addEntry({
      kind: "product",
      title: "タイアップ予定ボトル",
      summary: "物語本編の相関図には出さない種別。",
    });

    // 所属を登録（アオイ → 港湾警備隊、港湾警備隊 → 蒼海連邦）
    worldGraphMapActions.upsertAffiliation({
      memberEntryId: aoi.entryId,
      groupEntryId: org.entryId,
      roleLabel: "若手巡察官",
      evidenceEntryId: rule.entryId,
    });
    worldGraphMapActions.upsertAffiliation({
      memberEntryId: org.entryId,
      groupEntryId: nation.entryId,
      roleLabel: "海運局直轄部隊",
    });

    // 有向関係と根拠設定を登録
    const rivalry = requireValue(
      worldGraphMapActions.upsertRelation({
        sourceEntryId: aoi.entryId,
        targetEntryId: ren.entryId,
        label: "夜間条約をめぐり監視・対立",
        direction: "directed",
        category: "rivalry",
        evidenceEntryId: rule.entryId,
        evidenceNote: "連邦基本法第4条により夜間荷揚げを取り締まる立場",
      }),
      "rivalry",
    );

    // 物語・世界観プリセットに絞り込むと、人物・組織・国・文化・世界のルール・場所だけが出て商品は隠れる
    worldGraphMapActions.setKindPreset("worldbuilding");
    // ドラッグ配置（ノード位置更新）＋向き反転＋Undo で元に戻ることも検証
    worldGraphMapActions.moveNode(aoi.entryId, { x: 140, y: 210 });
    worldGraphMapActions.reverseRelation(rivalry.relationId);
    expect(
      getWorldGraphMapState().document.relations.find((r) => r.relationId === rivalry.relationId)
        ?.sourceEntryId,
    ).toBe(ren.entryId);
    worldGraphMapActions.undo();
    expect(
      getWorldGraphMapState().document.relations.find((r) => r.relationId === rivalry.relationId)
        ?.sourceEntryId,
    ).toBe(aoi.entryId);

    // localStorage へ永続化されていることを確認
    expect(storage.getItem(WORLD_GRAPH_MAP_STORAGE_KEY)).toContain(rivalry.relationId);

    const visibleEntries = getWorldBibleState().entries.filter((e) =>
      isEntryVisibleInContext(e, storyContext),
    );
    const graphView = resolveWorldGraphView({
      document: getWorldGraphMapState().document,
      visibleEntries,
      enabledKinds: getWorldGraphMapState().enabledKinds,
      castingDocument: getShotCastingState().document,
      context: storyContext,
    });

    // 商品は除外され、物語に必要な種別だけがノードとして解決される
    expect(graphView.nodes.some((n) => n.entry.entryId === unusedProduct.entryId)).toBe(false);
    expect(graphView.nodes.some((n) => n.entry.entryId === nation.entryId)).toBe(true);
    expect(graphView.nodes.some((n) => n.entry.entryId === culture.entryId)).toBe(true);
    expect(graphView.hiddenByKindCount).toBe(1);

    // 所属ハル（グループ枠）と有向関係・根拠設定が単一正本から解決される
    expect(graphView.affiliationHulls.length).toBeGreaterThanOrEqual(2);
    const resolvedEdge = requireValue(
      graphView.edges.find((e) => e.edge.relationId === rivalry.relationId),
      "resolvedEdge",
    );
    expect(resolvedEdge.sourceEntry.title).toBe("主人公 アオイ");
    expect(resolvedEdge.targetEntry.title).toBe("情報屋 レン");
    expect(resolvedEdge.edge.direction).toBe("directed");
    expect(resolvedEdge.evidenceEntry?.entryId).toBe(rule.entryId);
    expect(resolvedEdge.evidenceEntry?.title).toBe("夜間航行禁止条約");

    const aoiNode = requireValue(
      graphView.nodes.find((n) => n.entry.entryId === aoi.entryId),
      "aoiNode",
    );
    expect(aoiNode.position).toEqual({ x: 140, y: 210 });
    expect(aoiNode.affiliations[0]?.groupEntry.title).toBe("港湾警備隊");

    // UI 統合確認: 相関図タブで関係を選択した状態で根拠設定ジャンプ導線が描画され、内部IDが露出しないこと
    worldGraphMapActions.selectRelation(rivalry.relationId);
    const html = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context: storyContext,
        initialTab: "graph",
      }),
    );

    expect(html).toContain('data-testid="world-bible-tab-graph"');
    expect(html).toContain('data-testid="world-graph-svg"');
    expect(html).toContain('data-testid="world-graph-relation-inspector"');
    expect(html).toContain('data-testid="world-graph-jump-evidence-btn"');
    expect(html).toContain("夜間航行禁止条約");
    expect(html).toContain("夜間条約をめぐり監視・対立");

    const visibleText = stripHtmlTagsToVisibleText(html);
    expect(visibleText).not.toMatch(/\bwb_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\brel_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\baff_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\bcut_[a-z0-9_]+\b/i);
  });

  it("シナリオ 2 (クローズ条件 2): 舞台地図上の地点ピンから場所説明・背景見本・登場カット一覧へ直接進め、場所名・人物名を変更しても不変ID参照で同じ地点と相関を失わずにたどれる", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const library = createSeedLibraryEntries();
    const bgSample = requireValue(
      library.find((item) => item.kind === "image") ?? library[0],
      "bgSample",
    );

    const storyContext: WorldBibleContext = {
      projectId: "proj_ep01_map",
      projectTitle: "第1話 潮待ちの夜",
      seriesId: "series_sokai_map",
      seriesTitle: "蒼海年代記",
      sharedScopeId: "scope_sokai_map",
      episodeId: "ep_01",
      episodeTitle: "第1話 潮待ちの夜",
      episodeNumber: 1,
    };

    worldBibleActions.syncContext(storyContext, { seedIfEmpty: false });
    shotCastingActions.syncContext(storyContext);
    worldGraphMapActions.syncContext(storyContext);

    const aoi = worldBibleActions.addEntry({
      kind: "character",
      title: "主人公 アオイ",
      summary: "旧港湾を担当する若手巡察官。",
    });
    const ren = worldBibleActions.addEntry({
      kind: "character",
      title: "情報屋 レン",
      summary: "旧港の連絡役。",
    });
    const alley = worldBibleActions.addEntry({
      kind: "location",
      title: "雨上がりの旧港路地",
      disambiguationTag: "第1話 導入",
      summary: "石畳に暖色の軒先灯が映り込む主要舞台。",
      rules: ["中央の人物シルエットを確保する"],
      linkedSamples: [
        {
          assetId: bgSample.id,
          roleLabel: "背景美術見本",
          capturedTitle: bgSample.title,
          capturedKind: bgSample.kind,
          note: "石畳反射と軒先灯の色温度基準",
          linkedAtIso: "2026-12-22T09:00:00.000Z",
        },
      ],
    });

    // 相関リンクと地図ピンを配置（背景地図画像アップロード＋移動も確認）
    worldGraphMapActions.upsertRelation({
      sourceEntryId: aoi.entryId,
      targetEntryId: alley.entryId,
      label: "夜間巡回エリア",
      direction: "directed",
      category: "command",
    });
    worldGraphMapActions.updateMapConfig({
      mapTitle: "旧港湾エリア舞台地図",
      scaleLabel: "1マス = 200m",
      backgroundImageUrl: "data:image/png;base64,iVBORw0KGgo=",
      backgroundImageName: "port-map.png",
    });
    const pin = requireValue(
      worldGraphMapActions.placePin({
        locationEntryId: alley.entryId,
        xPercent: 32,
        yPercent: 56,
        color: "amber",
        regionNote: "北防波堤から徒歩8分",
      }),
      "pin",
    );
    worldGraphMapActions.movePin(pin.pinId, 41.5, 62);

    // #508 場面とカットへ不変IDで場所と人物を割り当て
    const scene = shotCastingActions.createScene({
      title: "第1話 夜間巡回・対峙パート",
      kindTag: "本編・夜",
    });
    shotCastingActions.setConditionField(
      "scene",
      scene.sceneId,
      "locationEntryId",
      overrideField(alley.entryId, "旧港路地の対峙"),
    );
    shotCastingActions.setConditionField(
      "scene",
      scene.sceneId,
      "timeOfDay",
      overrideField("夜", "雨上がり"),
    );
    shotCastingActions.setCastMemberField(
      "scene",
      scene.sceneId,
      { entryId: aoi.entryId, subjectKind: "character", fallbackTitle: aoi.title },
      "presence",
      overrideField(true, "主役"),
    );
    shotCastingActions.setCastMemberField(
      "scene",
      scene.sceneId,
      { entryId: ren.entryId, subjectKind: "character", fallbackTitle: ren.title },
      "presence",
      overrideField(true, "対峙相手"),
    );

    const cut1 = shotCastingActions.addManualCut({
      name: "C01_旧港路地・軒先灯ロング",
      durationMs: 3600,
    });
    const cut2 = shotCastingActions.addManualCut({
      name: "C02_アオイとレンの対峙",
      durationMs: 4200,
    });
    shotCastingActions.assignCutToScene(cut1.clipId, scene.sceneId);
    shotCastingActions.assignCutToScene(cut2.clipId, scene.sceneId);

    // 改名前: 場所説明・背景見本・登場カット一覧がすべて解決される
    const beforeMapView = resolveWorldStageMapView({
      document: getWorldGraphMapState().document,
      visibleEntries: getWorldBibleState().entries,
      libraryEntries: library,
      castingDocument: getShotCastingState().document,
      context: storyContext,
    });
    const beforePin = requireValue(
      beforeMapView.pins.find((p) => p.pin.pinId === pin.pinId),
      "beforePin",
    );
    expect(beforePin.pin.xPercent).toBe(41.5);
    expect(beforePin.pin.yPercent).toBe(62);
    expect(beforePin.locationEntry.title).toBe("雨上がりの旧港路地");
    expect(beforePin.linkedSamples).toHaveLength(1);
    expect(beforePin.linkedSamples[0]?.status).toBe("resolved");
    expect(beforePin.linkedSamples[0]?.asset?.id).toBe(bgSample.id);
    expect(beforePin.appearingCuts.map((c) => c.clipName)).toEqual([
      "C01_旧港路地・軒先灯ロング",
      "C02_アオイとレンの対峙",
    ]);
    expect(beforePin.appearingCuts[0]?.castMembers.map((m) => m.displayTitle)).toContain(
      "主人公 アオイ",
    );

    // ★ 場所名と人物名を両方とも改名する！
    worldBibleActions.updateEntry(alley.entryId, {
      title: "旧港・石畳の路地裏（改訂名）",
    });
    worldBibleActions.updateEntry(aoi.entryId, {
      title: "蒼井 ミナト",
    });

    // 改名後も不変ID参照により、同じ地点ピン・同じ座標・同じ背景見本・同じ登場カット・同じ人物相関を失わずにたどれる
    const afterEntries = getWorldBibleState().entries;
    const afterMapView = resolveWorldStageMapView({
      document: getWorldGraphMapState().document,
      visibleEntries: afterEntries,
      libraryEntries: library,
      castingDocument: getShotCastingState().document,
      context: storyContext,
    });
    const afterPin = requireValue(
      afterMapView.pins.find((p) => p.pin.pinId === pin.pinId),
      "afterPin",
    );
    expect(afterPin.locationEntry.entryId).toBe(alley.entryId);
    expect(afterPin.locationEntry.title).toBe("旧港・石畳の路地裏（改訂名）");
    expect(afterPin.pin.xPercent).toBe(41.5);
    expect(afterPin.pin.yPercent).toBe(62);
    expect(afterPin.linkedSamples[0]?.asset?.id).toBe(bgSample.id);
    expect(afterPin.appearingCuts).toHaveLength(2);
    expect(afterPin.appearingCuts[0]?.castMembers.map((m) => m.displayTitle)).toContain(
      "蒼井 ミナト",
    );
    expect(afterPin.appearingCuts[0]?.castMembers.map((m) => m.displayTitle)).not.toContain(
      "主人公 アオイ",
    );

    const afterGraphView = resolveWorldGraphView({
      document: getWorldGraphMapState().document,
      visibleEntries: afterEntries,
      enabledKinds: getWorldGraphMapState().enabledKinds,
      castingDocument: getShotCastingState().document,
      context: storyContext,
    });
    expect(afterGraphView.edges[0]?.sourceEntry.title).toBe("蒼井 ミナト");
    expect(afterGraphView.edges[0]?.targetEntry.title).toBe("旧港・石畳の路地裏（改訂名）");

    // UI 統合確認: 舞台地図タブに改名後の場所名・登場人物名・登場カットへのジャンプボタンが描画され、内部IDが露出しない
    const html = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context: storyContext,
        initialTab: "map",
      }),
    );
    expect(html).toContain('data-testid="world-stage-map-panel"');
    expect(html).toContain('data-testid="world-map-pin-inspector"');
    expect(html).toContain("旧港・石畳の路地裏（改訂名）");
    expect(html).toContain("蒼井 ミナト");
    expect(html).toContain("C01_旧港路地・軒先灯ロング");
    expect(html).toContain(`data-testid="world-map-jump-cut-${cut1.clipId}"`);

    const visibleText = stripHtmlTagsToVisibleText(html);
    expect(visibleText).not.toMatch(/\bwb_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\bpin_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\bcut_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\bscene_[a-z0-9_]+\b/i);

    // 境界条件: 紐づけていた見本が共有ライブラリーから消えてもクラッシュせず欠損状態が安全に表示される
    const missingSampleMapView = resolveWorldStageMapView({
      document: getWorldGraphMapState().document,
      visibleEntries: afterEntries,
      libraryEntries: [],
      castingDocument: getShotCastingState().document,
      context: storyContext,
    });
    expect(missingSampleMapView.pins[0]?.linkedSamples[0]?.status).toBe("missing");
  });

  it("シナリオ 3 (クローズ条件 3): 相関図や地図を使わない作品でも既存編集に支障がなく、広告・実写企画では「出演者・商品・撮影場所」の3種別だけで同じ相関・ロケ地図・登場カット参照が完結する（他案件混入なし）", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const library = createSeedLibraryEntries();

    // Part A: 相関図・地図を一切使わない単発作品（未使用作品互換性）
    const plainContext: WorldBibleContext = {
      projectId: "proj_plain_vlog",
      projectTitle: "日常Vlog編集",
      seriesId: null,
      sharedScopeId: null,
    };
    worldBibleActions.syncContext(plainContext, { seedIfEmpty: false });
    shotCastingActions.syncContext(plainContext);
    worldGraphMapActions.syncContext(plainContext);

    const plainEntry = worldBibleActions.addEntry({
      kind: "custom",
      title: "テロップ表記ルール",
      summary: "相関図も地図も使わない単発動画のメモ。",
    });
    expect(getWorldGraphMapState().document.relations).toHaveLength(0);
    expect(getWorldGraphMapState().document.pins).toHaveLength(0);

    // 一覧タブは通常どおり編集可能で、相関図・地図タブを開いても強制入力なしで穏やかに表示される
    const plainArticlesHtml = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, { context: plainContext, initialTab: "articles" }),
    );
    expect(plainArticlesHtml).toContain("テロップ表記ルール");
    expect(plainArticlesHtml).not.toContain('data-testid="world-bible-editor-graph-map-bar"');

    const plainMapHtml = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, { context: plainContext, initialTab: "map" }),
    );
    expect(plainMapHtml).toContain('data-testid="world-map-empty-overlay"');

    // Part B: 広告・商品紹介・実写企画の単発案件へ切り替え（他案件の plainEntry は混入させない）
    const cmContext: WorldBibleContext = {
      projectId: "proj_cm_speaker_2026",
      projectTitle: "新製品BluetoothスピーカーCM",
      seriesId: null,
      sharedScopeId: null,
    };
    applyCommercialGraphMapDemo(cmContext, library);

    const cmVisibleEntries = getWorldBibleState().entries.filter((e) =>
      isEntryVisibleInContext(e, cmContext),
    );
    // 単発Vlogの設定は広告案件へ一切混入しない
    expect(cmVisibleEntries.some((e) => e.entryId === plainEntry.entryId)).toBe(false);

    // 広告プリセットでは出演者(character)・商品(product)・撮影場所(location)の3種別のみ有効
    expect(getWorldGraphMapState().activePreset).toBe("commercial");
    expect(getWorldGraphMapState().enabledKinds).toEqual(["character", "product", "location"]);
    expect(getContextualKindShortLabel("character", "commercial")).toBe("出演者");
    expect(getContextualKindShortLabel("product", "commercial")).toBe("商品");
    expect(getContextualKindShortLabel("location", "commercial")).toBe("撮影場所");

    // 根拠としてブランド規定を追加しても、ノードには出さず関係の根拠設定としてライブ解決できる
    const brandRule = worldBibleActions.addEntry({
      kind: "brand_rule",
      title: "ロゴ余白・正式表記規定",
      summary: "ロゴ周囲0.5倍以上の余白を確保する。",
    });
    const cmEntriesWithRule = getWorldBibleState().entries.filter((e) =>
      isEntryVisibleInContext(e, cmContext),
    );
    const firstRel = requireValue(getWorldGraphMapState().document.relations[0], "firstRel");
    worldGraphMapActions.upsertRelation({
      ...firstRel,
      evidenceEntryId: brandRule.entryId,
    });

    const cmGraphView = resolveWorldGraphView({
      document: getWorldGraphMapState().document,
      visibleEntries: cmEntriesWithRule,
      enabledKinds: getWorldGraphMapState().enabledKinds,
      castingDocument: getShotCastingState().document,
      context: cmContext,
    });
    expect(
      cmGraphView.nodes.every((n) => ["character", "product", "location"].includes(n.entry.kind)),
    ).toBe(true);
    expect(cmGraphView.edges.some((e) => e.evidenceEntry?.entryId === brandRule.entryId)).toBe(
      true,
    );

    const cmMapView = resolveWorldStageMapView({
      document: getWorldGraphMapState().document,
      visibleEntries: cmEntriesWithRule,
      libraryEntries: library,
      castingDocument: getShotCastingState().document,
      context: cmContext,
    });
    expect(cmMapView.pins).toHaveLength(2);
    const studioPin = requireValue(
      cmMapView.pins.find((p) => p.locationEntry.title.includes("ハウススタジオ")),
      "studioPin",
    );
    expect(studioPin.linkedSamples).toHaveLength(1);
    expect(studioPin.appearingCuts.some((c) => c.clipName.includes("CM01"))).toBe(true);

    // 広告モードの実画面レンダリング確認（出演者・商品・撮影場所の見出しとロケ地図が出る）
    const cmGraphHtml = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, { context: cmContext, initialTab: "graph" }),
    );
    expect(cmGraphHtml).toContain("出演者・商品・撮影場所の相関図");
    expect(cmGraphHtml).toContain("主演キャスト ミナ");

    // 地図上でハウススタジオの地点ピンを選択すると、その場所の登場カット（CM01）が表示される
    worldGraphMapActions.selectPin(studioPin.pin.pinId);
    const cmMapHtml = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, { context: cmContext, initialTab: "map" }),
    );
    expect(cmMapHtml).toContain("ロケ地図（撮影場所）");
    expect(cmMapHtml).toContain("CM01_書斎テーブル・商品寄り");

    // 物語デモ投入ヘルパーも別コンテキストで破綻なく動作することを確認
    const storyDemoContext: WorldBibleContext = {
      projectId: "proj_story_demo_check",
      projectTitle: "物語デモ確認",
      seriesId: "series_demo_check",
      seriesTitle: "物語デモシリーズ",
      sharedScopeId: "scope_demo_check",
    };
    applyWorldbuildingGraphMapDemo(storyDemoContext, library);
    expect(getWorldGraphMapState().activePreset).toBe("worldbuilding");
  });
});
