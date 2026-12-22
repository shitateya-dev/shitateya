import { bibleVersionActions } from "./bibleVersionStore";
import { excludeField, overrideField } from "./shotCastingEngine";
import { getShotCastingState, shotCastingActions } from "./shotCastingStore";
import { storyTimelineActions } from "./storyTimelineStore";
import { isEntryVisibleInContext, type WorldBibleContext } from "./worldBibleEngine";
import { getWorldBibleState, worldBibleActions } from "./worldBibleStore";

/**
 * 回想構成と作中時系列の体験サンプルを投入する（未使用作品には自動投入しない）。
 * 出会い前後・所属変更（離反）・衣装変更・冒頭回想カット・時点曖昧カット・
 * 承認済み固定版（#509）・カット固有例外（#508）をすべて 1 クリックで確認できる。
 */
export function applyFlashbackStoryTimelineDemo(context: WorldBibleContext): {
  readonly aoiId: string;
  readonly renId: string;
  readonly guardOrgId: string;
  readonly fleetOrgId: string;
  readonly alleyLocationId: string;
  readonly eventAssignId: string;
  readonly eventEncounterId: string;
  readonly eventDefectionId: string;
  readonly eventCostumeId: string;
  readonly cutFlashbackId: string;
  readonly cutEncounterId: string;
  readonly cutPresentId: string;
  readonly cutAmbiguousId: string;
} {
  worldBibleActions.syncContext(context, { seedIfEmpty: false });
  shotCastingActions.syncContext(context);
  bibleVersionActions.syncContext(context);
  storyTimelineActions.syncContext(context);

  const visible = getWorldBibleState().entries.filter((e) => isEntryVisibleInContext(e, context));
  const findOrCreate = (
    kind: "character" | "organization" | "location",
    title: string,
    disambiguationTag: string,
    summary: string,
    rules: string[],
  ) => {
    const existing = visible.find((e) => e.kind === kind && e.title === title);
    if (existing) return existing;
    return worldBibleActions.addEntry({
      kind,
      title,
      disambiguationTag,
      summary,
      rules,
    });
  };

  const aoi = findOrCreate(
    "character",
    "主人公 アオイ",
    "巡察官から自由船団へ",
    "旧港湾地区を担当していた若手巡察官。レンとの出会いを契機に連邦の裏取引を知り離反する。",
    ["雨天巡回でもフードを被らない", "左手に真鍮の合図灯を持つ"],
  );
  const ren = findOrCreate(
    "character",
    "情報屋 レン",
    "旧港の元船乗り",
    "夜間航行条約の抜け道を知る情報屋。アオイに連邦の裏取引を明かす。",
    ["軒下の逆光で顔半分を影に落とす"],
  );
  const guardOrg = findOrCreate(
    "organization",
    "港湾警備隊",
    "蒼海連邦・旧区画支部",
    "夜間航行と密輸を取り締まる連邦の実働部隊。",
    ["左肩に銀の羅針盤章を付ける"],
  );
  const fleetOrg = findOrCreate(
    "organization",
    "自由船団",
    "旧港湾の民間互助組織",
    "連邦の不当な封鎖に抗う港町住民と元船乗りたちの組織。",
    ["合図は暖色の軒先灯を二度点滅"],
  );
  const alley = findOrCreate(
    "location",
    "雨上がりの旧港路地",
    "出会い・再会の主要舞台",
    "石畳に暖色の軒先灯が映り込む旧港湾の路地裏。",
    ["濡れた石畳の反射に暖色アンバーを残す"],
  );

  // 年表イベント（物語上の発生順）
  const evAssign = storyTimelineActions.upsertEvent({
    dateLabel: "第1年 春 4月",
    eraLabel: "過去編・警備隊時代",
    category: "affiliation_change",
    title: "アオイが港湾警備隊へ配属される",
    summary:
      "アオイが旧区画支部の若手巡察官として配属され、濃紺の警備隊制服と真鍮の合図灯を授与される。",
    involvedEntryIds: [aoi.entryId, guardOrg.entryId],
    locationEntryId: alley.entryId,
    impactSummary: "所属＝港湾警備隊、衣装＝濃紺制服、持ち物＝真鍮の合図灯が開始",
  });
  const evEncounter = storyTimelineActions.upsertEvent({
    dateLabel: "第1年 秋 10月",
    eraLabel: "過去編・出会い",
    category: "encounter",
    title: "旧港路地でアオイとレンが初めて出会う",
    summary:
      "雨上がりの巡回中、アオイは密輸と誤認してレンを追い詰めるが、連邦幹部の裏取引の証拠を突きつけられる。",
    involvedEntryIds: [aoi.entryId, ren.entryId],
    locationEntryId: alley.entryId,
    prerequisiteEventIds: evAssign ? [evAssign.eventId] : [],
    impactSummary:
      "アオイがレンの素性と連邦の裏取引を知る。二人の関係が「未面識」から「警戒しつつ秘密を共有」へ変化",
  });
  const evDefection = storyTimelineActions.upsertEvent({
    dateLabel: "第2年 冬 1月",
    eraLabel: "転機・離反",
    category: "affiliation_change",
    title: "アオイが港湾警備隊を離反し自由船団へ加わる",
    summary: "旧港の住民封鎖命令に背き、アオイは羅針盤章を外して自由船団の協力者となる。",
    involvedEntryIds: [aoi.entryId, guardOrg.entryId, fleetOrg.entryId, ren.entryId],
    locationEntryId: alley.entryId,
    prerequisiteEventIds: evEncounter ? [evEncounter.eventId] : [],
    impactSummary: "所属が港湾警備隊から自由船団へ切り替わり、レンとは共闘する相棒になる",
  });
  const evCostume = storyTimelineActions.upsertEvent({
    dateLabel: "第2年 冬 2月（本編現在）",
    eraLabel: "本編・現在",
    category: "costume_change",
    title: "潜伏用の民間レインコートへ衣替え・偽造通行証を入手",
    summary: "追手を避けるため制服を捨て、民間用の防水レインコートと偽造通行証で旧港を動く。",
    involvedEntryIds: [aoi.entryId, ren.entryId],
    locationEntryId: alley.entryId,
    prerequisiteEventIds: evDefection ? [evDefection.eventId] : [],
    impactSummary: "衣装が濃紺制服から民間レインコートへ切替、持ち物に偽造通行証が追加",
  });

  const eventAssignId = evAssign?.eventId ?? "";
  const eventEncounterId = evEncounter?.eventId ?? "";
  const eventDefectionId = evDefection?.eventId ?? "";
  const eventCostumeId = evCostume?.eventId ?? "";

  // 有効期間付き状態（[開始出来事, 終了出来事) の半開区間）
  storyTimelineActions.upsertFact({
    subjectEntryId: aoi.entryId,
    relatedEntryId: guardOrg.entryId,
    factKind: "affiliation",
    label: "港湾警備隊（若手巡察官）",
    detail: "連邦の夜間航行禁止条約を忠実に守る立場",
    startEventId: eventAssignId,
    endEventId: eventDefectionId,
  });
  storyTimelineActions.upsertFact({
    subjectEntryId: aoi.entryId,
    relatedEntryId: fleetOrg.entryId,
    factKind: "affiliation",
    label: "自由船団（協力者）",
    detail: "港湾警備隊を離反し住民側へ合流した状態",
    startEventId: eventDefectionId,
    endEventId: null,
  });
  storyTimelineActions.upsertFact({
    subjectEntryId: aoi.entryId,
    relatedEntryId: ren.entryId,
    factKind: "knowledge",
    label: "レンとは未面識（連邦の裏取引も知らない）",
    detail: "出会い前はレンの名も裏取引の存在も一切知らない",
    startEventId: null,
    endEventId: eventEncounterId,
  });
  storyTimelineActions.upsertFact({
    subjectEntryId: aoi.entryId,
    relatedEntryId: ren.entryId,
    factKind: "knowledge",
    label: "レンの正体と連邦幹部の裏取引を知っている",
    detail: "旧港路地での出会いで帳簿の写しを見せられ事実を知った",
    startEventId: eventEncounterId,
    endEventId: null,
  });
  storyTimelineActions.upsertFact({
    subjectEntryId: aoi.entryId,
    relatedEntryId: ren.entryId,
    factKind: "relation",
    label: "警戒しつつ秘密を共有する関係",
    detail: "立場は警備隊と情報屋で対立しつつ水面下で連絡を取る",
    startEventId: eventEncounterId,
    endEventId: eventDefectionId,
  });
  storyTimelineActions.upsertFact({
    subjectEntryId: aoi.entryId,
    relatedEntryId: ren.entryId,
    factKind: "relation",
    label: "自由船団で共闘する相棒",
    detail: "離反後は同じ陣営で作戦を共にする",
    startEventId: eventDefectionId,
    endEventId: null,
  });
  storyTimelineActions.upsertFact({
    subjectEntryId: aoi.entryId,
    factKind: "costume",
    label: "港湾警備隊の濃紺制服（銀の羅針盤章）",
    detail: "配属から衣替えまで着用する公式制服",
    startEventId: eventAssignId,
    endEventId: eventCostumeId,
  });
  storyTimelineActions.upsertFact({
    subjectEntryId: aoi.entryId,
    factKind: "costume",
    label: "潜伏用の民間レインコート",
    detail: "連邦の追手を避けるため羅針盤章を外した装い",
    startEventId: eventCostumeId,
    endEventId: null,
  });
  storyTimelineActions.upsertFact({
    subjectEntryId: aoi.entryId,
    factKind: "age",
    label: "19歳（配属1年目）",
    detail: "過去編・出会い当時の年齢",
    startEventId: eventAssignId,
    endEventId: eventDefectionId,
  });
  storyTimelineActions.upsertFact({
    subjectEntryId: aoi.entryId,
    factKind: "age",
    label: "20歳（離反後・本編現在）",
    detail: "第2年冬以降の年齢",
    startEventId: eventDefectionId,
    endEventId: null,
  });
  storyTimelineActions.upsertFact({
    subjectEntryId: aoi.entryId,
    factKind: "item",
    label: "真鍮の合図灯",
    detail: "警備隊支給品。離反後も合図用として持ち続ける",
    startEventId: eventAssignId,
    endEventId: null,
  });
  storyTimelineActions.upsertFact({
    subjectEntryId: aoi.entryId,
    factKind: "item",
    label: "旧港の偽造通行証",
    detail: "衣替えと同時にレンから受け取った通行証",
    startEventId: eventCostumeId,
    endEventId: null,
  });

  // 場面・カット（上映順: 冒頭1番目に「出会い直前の回想カット」を配置して逆転構成を再現）
  const sceneFlashback = shotCastingActions.createScene({
    title: "冒頭回想：出会い直前の単独巡回",
    summary: "上映順は冒頭1番目だが、作中時系列はレンと出会う直前の過去。",
    kindTag: "回想",
  });
  const scenePresent = shotCastingActions.createScene({
    title: "本編現在：旧港路地での密会",
    summary: "離反・衣替え後の現在パート。",
    kindTag: "本編",
  });

  const existingManualCuts = getShotCastingState().document.manualCuts;
  const ensureCut = (name: string, durationMs: number) => {
    const found = existingManualCuts.find((c) => c.name === name);
    if (found) return found;
    return shotCastingActions.addManualCut({ name, durationMs });
  };

  const cutFlashback = ensureCut("C01 冒頭回想：雨上がりの単独巡回", 4500);
  const cutPresent = ensureCut("C02 本編現在：レインコートで合流", 5500);
  const cutEncounter = ensureCut("C03 中盤回想：路地裏での初対面", 6000);
  const cutAmbiguous = ensureCut("C04 挿入案：合図灯を見つめる手元（時点未確定）", 3000);

  shotCastingActions.assignCutToScene(cutFlashback.clipId, sceneFlashback.sceneId);
  shotCastingActions.assignCutToScene(cutPresent.clipId, scenePresent.sceneId);
  shotCastingActions.assignCutToScene(cutEncounter.clipId, sceneFlashback.sceneId);

  // #508 カット固有例外（順序変更でも勝手に変わらない保護対象）
  shotCastingActions.setCastMemberField(
    "cut",
    cutFlashback.clipId,
    { entryId: aoi.entryId, subjectKind: "character", fallbackTitle: aoi.title },
    "costumeOrColor",
    overrideField("雨天のため制服の襟を立てた状態", "冒頭回想の演出意図"),
  );
  shotCastingActions.setCastMemberField(
    "cut",
    cutFlashback.clipId,
    { entryId: ren.entryId, subjectKind: "character", fallbackTitle: ren.title },
    "presence",
    excludeField("出会い直前の単独巡回なのでレンは意図的に映さない"),
  );

  // #509 承認済み固定版（順序変更や回想移動でも勝手に変わらない保護対象）
  const baseRev = bibleVersionActions.ensureBaselineForEntry(aoi);
  bibleVersionActions.registerAdoption({
    entryId: aoi.entryId,
    scopeKind: context.episodeId ? "episode" : "project",
    scopeId: context.episodeId ?? context.projectId ?? "project_default",
    projectId: context.projectId,
    projectTitle: context.projectTitle ?? "現在の作品",
    seriesId: context.seriesId,
    episodeId: context.episodeId ?? null,
    episodeNumber: context.episodeNumber ?? null,
    scopeTitle: context.episodeTitle ?? context.projectTitle ?? "第1話（承認固定）",
    statusLabel: "承認済み・固定",
    adoptedVersionId: baseRev.versionId,
    pinned: true,
    approved: true,
    adoptedReason: "第1話の確定稿として承認固定",
  });

  // 物語上の時点バインディング（上映順とは完全に独立）
  storyTimelineActions.setBinding({
    targetKind: "cut",
    targetId: cutFlashback.clipId,
    status: "confirmed",
    eventId: eventEncounterId,
    phase: "before",
    note: "冒頭へ置いた回想カット。出会い直前なのでレンとは未面識・警備隊所属。",
  });
  storyTimelineActions.setBinding({
    targetKind: "cut",
    targetId: cutPresent.clipId,
    status: "confirmed",
    eventId: eventCostumeId,
    phase: "at",
    note: "離反・衣替え後の現在パート。",
  });
  storyTimelineActions.setBinding({
    targetKind: "cut",
    targetId: cutEncounter.clipId,
    status: "confirmed",
    eventId: eventEncounterId,
    phase: "at",
    note: "中盤に挟む出会いの回想カット。",
  });
  storyTimelineActions.setBinding({
    targetKind: "cut",
    targetId: cutAmbiguous.clipId,
    status: "ambiguous",
    candidateEventIds: [eventEncounterId, eventDefectionId],
    note: "出会いの直後に置くか離反後に置くか脚本検討中。",
  });

  storyTimelineActions.selectCut(cutFlashback.clipId);
  storyTimelineActions.setCompareCut(cutPresent.clipId);

  return {
    aoiId: aoi.entryId,
    renId: ren.entryId,
    guardOrgId: guardOrg.entryId,
    fleetOrgId: fleetOrg.entryId,
    alleyLocationId: alley.entryId,
    eventAssignId,
    eventEncounterId,
    eventDefectionId,
    eventCostumeId,
    cutFlashbackId: cutFlashback.clipId,
    cutEncounterId: cutEncounter.clipId,
    cutPresentId: cutPresent.clipId,
    cutAmbiguousId: cutAmbiguous.clipId,
  };
}
