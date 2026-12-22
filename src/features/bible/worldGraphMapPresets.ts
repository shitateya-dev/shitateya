import type { AssetLibraryEntryDto_Serialize } from "../../generated/bindings";
import { overrideField } from "./shotCastingEngine";
import { shotCastingActions } from "./shotCastingStore";
import type { WorldBibleContext } from "./worldBibleEngine";
import { worldBibleActions } from "./worldBibleStore";
import { worldGraphMapActions } from "./worldGraphMapStore";

/**
 * 物語・世界観（人物・組織・国・文化・世界のルール・場所）の体験サンプルを投入する。
 * 未使用作品には自動投入せず、制作者が明示的にボタンを押したときだけ呼び出す。
 */
export function applyWorldbuildingGraphMapDemo(
  context: WorldBibleContext,
  libraryEntries: readonly AssetLibraryEntryDto_Serialize[],
): void {
  worldBibleActions.syncContext(context, { seedIfEmpty: false });
  shotCastingActions.syncContext(context);
  worldGraphMapActions.syncContext(context);

  const bgSample = libraryEntries.find((a) => a.kind === "image") ?? libraryEntries[0] ?? null;
  const propSample = libraryEntries.find((a) => a.kind === "model3d") ?? libraryEntries[1] ?? null;

  const nation = worldBibleActions.addEntry({
    kind: "nation",
    title: "蒼海連邦",
    disambiguationTag: "海運交易国家",
    summary: "七つの港湾都市を結ぶ海洋連邦。夜間の灯台網と海運条約で秩序を保つ。",
    rules: ["連邦旗は濃紺地に銀の羅針盤", "夜間は外洋船の入港を制限する"],
    details: "物語前半の主要舞台となる連邦国家。旧港湾地区と新市街で治安・街並みが異なる。",
  });

  const org = worldBibleActions.addEntry({
    kind: "organization",
    title: "港湾警備隊",
    disambiguationTag: "旧区画支部",
    summary: "夜間航行と密輸を取り締まる連邦の実働部隊。旧港湾の路地裏を巡回する。",
    rules: ["隊員は左肩に銀色の羅針盤章を付ける", "夜間巡回は必ず二人一組で行う"],
    details: "蒼海連邦の海運局直轄。老朽化した旧区画の見張りを担う。",
  });

  const rule = worldBibleActions.addEntry({
    kind: "world_rule",
    title: "夜間航行禁止条約",
    disambiguationTag: "連邦基本法 第4条",
    summary: "日没から夜明けまで、許可灯を持たない船舶の出入港を禁じる厳格な条約。",
    rules: [
      "許可灯は暖色アンバーのみ有効（青色灯は違法信号とみなす）",
      "違反船を発見した警備隊員はその場で停船命令を出す義務がある",
    ],
    details: "主人公と密輸商人の対立を生む核心ルール。すべての夜間シーンで前提となる。",
  });

  const culture = worldBibleActions.addEntry({
    kind: "culture",
    title: "潮待ちの灯り",
    disambiguationTag: "港町の生活習慣",
    summary: "雨上がりの夜に軒先へ暖色の手提げ灯を吊るし、無事の帰港を祈る風習。",
    rules: ["路地裏の店舗は雨上がりに必ず軒先灯を灯す", "弔事の日だけ灯を消す"],
    details: "背景美術の光源設計の根拠となる生活習慣。",
  });

  const aoi = worldBibleActions.addEntry({
    kind: "character",
    title: "主人公 アオイ",
    disambiguationTag: "警備隊・若手巡察官",
    summary: "旧港湾地区を担当する実直な若手隊員。条約順守と住民の暮らしの間で揺れる。",
    rules: ["雨天巡回でもフードを被らず前髪が濡れる演出にする", "左手に真鍮の合図灯を持つ"],
    details: "港湾警備隊に所属。かつて師匠から旧区画の抜け道を教わった。",
  });

  const ren = worldBibleActions.addEntry({
    kind: "character",
    title: "情報屋 レン",
    disambiguationTag: "旧港の連絡役",
    summary: "夜間条約の抜け道を知り尽くす元船乗り。アオイとは旧知だが立場が対立する。",
    rules: ["常に軒下の暗がりから現れ、顔半分に逆光を当てる"],
    details: "旧港の路地裏を拠点に、港町住民の生活物資を運ぶ。",
  });

  const alley = worldBibleActions.addEntry({
    kind: "location",
    title: "雨上がりの旧港路地",
    disambiguationTag: "第1話 導入・夜間巡回",
    summary: "石畳に暖色の軒先灯が映り込む旧港湾の路地。アオイとレンが対峙する主要舞台。",
    rules: ["濡れた石畳の反射にティールとアンバーの対比を残す", "中央の人物シルエットを確保する"],
    details: "潮待ちの灯りの風習が色濃く残る区画。",
    linkedSamples: bgSample
      ? [
          {
            assetId: bgSample.id,
            roleLabel: "背景美術見本",
            capturedTitle: bgSample.title,
            capturedKind: bgSample.kind,
            note: "石畳反射と軒先灯の色温度基準",
            linkedAtIso: "2026-12-22T09:00:00.000Z",
          },
        ]
      : [],
  });

  const lighthouse = worldBibleActions.addEntry({
    kind: "location",
    title: "北防波堤の灯台詰所",
    disambiguationTag: "警備隊・監視拠点",
    summary: "港湾警備隊が夜間航行を監視する石造りの灯台と詰所。海霧の視界が狭い。",
    rules: ["灯台の回転光は 4 秒周期で画面を横切る"],
    details: "旧港路地から徒歩 8 分の岬先端に位置する。",
    linkedSamples: propSample
      ? [
          {
            assetId: propSample.id,
            roleLabel: "詰所照明・小物見本",
            capturedTitle: propSample.title,
            capturedKind: propSample.kind,
            note: "詰所内の暖色ランプ基準",
            linkedAtIso: "2026-12-22T09:00:00.000Z",
          },
        ]
      : [],
  });

  // Affiliations
  worldGraphMapActions.upsertAffiliation({
    memberEntryId: org.entryId,
    groupEntryId: nation.entryId,
    roleLabel: "海運局直轄部隊",
    evidenceEntryId: rule.entryId,
    evidenceNote: "連邦基本法に基づき旧港湾の警備権限を持つ",
  });
  worldGraphMapActions.upsertAffiliation({
    memberEntryId: aoi.entryId,
    groupEntryId: org.entryId,
    roleLabel: "旧区画・若手巡察官",
    evidenceEntryId: rule.entryId,
    evidenceNote: "夜間巡回シフトを担当",
  });

  // Directed Relations with Evidence
  worldGraphMapActions.upsertRelation({
    sourceEntryId: aoi.entryId,
    targetEntryId: ren.entryId,
    label: "夜間条約をめぐり対立・監視",
    direction: "directed",
    category: "rivalry",
    evidenceEntryId: rule.entryId,
    evidenceNote: "無許可の夜間荷揚げを取り締まる立場だが、かつての恩義もある",
  });
  worldGraphMapActions.upsertRelation({
    sourceEntryId: ren.entryId,
    targetEntryId: alley.entryId,
    label: "連絡拠点として利用",
    direction: "directed",
    category: "trade",
    evidenceEntryId: culture.entryId,
    evidenceNote: "潮待ちの灯りの軒先を合図に使う",
  });
  worldGraphMapActions.upsertRelation({
    sourceEntryId: org.entryId,
    targetEntryId: lighthouse.entryId,
    label: "夜間監視を管轄",
    direction: "directed",
    category: "command",
    evidenceEntryId: rule.entryId,
    evidenceNote: "日没後の出入港をすべて監視する",
  });

  // Map config + Pins
  worldGraphMapActions.updateMapConfig({
    mapTitle: "蒼海連邦・旧港湾エリア舞台地図",
    scaleLabel: "1マス = 約200m（徒歩圏）",
  });
  worldGraphMapActions.placePin({
    locationEntryId: alley.entryId,
    xPercent: 34,
    yPercent: 58,
    color: "amber",
    regionNote: "軒先灯が並ぶ石畳の通り。北防波堤から徒歩8分",
  });
  worldGraphMapActions.placePin({
    locationEntryId: lighthouse.entryId,
    xPercent: 72,
    yPercent: 28,
    color: "sky",
    regionNote: "外洋を見渡す岬の先端。夜間監視の起点",
  });

  // Scenes & Cuts (#508) so Map Pins immediately link to cuts!
  const patrolScene = shotCastingActions.createScene({
    title: "第1話 夜間巡回・対峙パート",
    summary: "雨上がりの旧港路地でアオイがレンと向き合う場面",
    kindTag: "本編・夜",
  });
  shotCastingActions.setConditionField(
    "scene",
    patrolScene.sceneId,
    "locationEntryId",
    overrideField(alley.entryId, "路地裏の対峙シーン"),
  );
  shotCastingActions.setConditionField(
    "scene",
    patrolScene.sceneId,
    "timeOfDay",
    overrideField("夜", "雨上がり直後"),
  );
  shotCastingActions.setConditionField(
    "scene",
    patrolScene.sceneId,
    "weather",
    overrideField("雨上がり", "石畳に反射あり"),
  );
  shotCastingActions.setCastMemberField(
    "scene",
    patrolScene.sceneId,
    { entryId: aoi.entryId, subjectKind: "character", fallbackTitle: aoi.title },
    "presence",
    overrideField(true, "巡回主役"),
  );
  shotCastingActions.setCastMemberField(
    "scene",
    patrolScene.sceneId,
    { entryId: ren.entryId, subjectKind: "character", fallbackTitle: ren.title },
    "presence",
    overrideField(true, "軒下から登場"),
  );

  const c1 = shotCastingActions.addManualCut({
    name: "C01_旧港路地・軒先灯ロング",
    durationMs: 3600,
  });
  const c2 = shotCastingActions.addManualCut({
    name: "C02_アオイとレンの対峙",
    durationMs: 4200,
  });
  const c3 = shotCastingActions.addManualCut({
    name: "C03_北防波堤灯台の警報回転光",
    durationMs: 2800,
  });
  shotCastingActions.assignCutToScene(c1.clipId, patrolScene.sceneId);
  shotCastingActions.assignCutToScene(c2.clipId, patrolScene.sceneId);
  shotCastingActions.setConditionField(
    "cut",
    c3.clipId,
    "locationEntryId",
    overrideField(lighthouse.entryId, "灯台詰所カット"),
  );
  shotCastingActions.setConditionField(
    "cut",
    c3.clipId,
    "timeOfDay",
    overrideField("深夜", "霧が濃い"),
  );
  shotCastingActions.setCastMemberField(
    "cut",
    c3.clipId,
    { entryId: aoi.entryId, subjectKind: "character", fallbackTitle: aoi.title },
    "presence",
    overrideField(true, "無線報告"),
  );

  worldGraphMapActions.setKindPreset("worldbuilding");
}

/**
 * 広告・商品紹介・実写企画（出演者・商品・撮影場所の3種別のみ）の体験サンプルを投入する。
 */
export function applyCommercialGraphMapDemo(
  context: WorldBibleContext,
  libraryEntries: readonly AssetLibraryEntryDto_Serialize[],
): void {
  worldBibleActions.syncContext(context, { seedIfEmpty: false });
  shotCastingActions.syncContext(context);
  worldGraphMapActions.syncContext(context);

  const productSample =
    libraryEntries.find((a) => a.kind === "model3d") ?? libraryEntries[0] ?? null;
  const locationSample =
    libraryEntries.find((a) => a.kind === "image") ?? libraryEntries[1] ?? null;

  const talent = worldBibleActions.addEntry({
    kind: "character",
    title: "主演キャスト ミナ",
    disambiguationTag: "20代後半・ライフスタイル訴求",
    summary: "朝のワークスペースで商品を自然に使いこなすメイン出演者。",
    rules: ["手元アップでは商品を左手で支えロゴ正面を保つ"],
    details: "広告主ブランドの年間アンバサダー。",
  });

  const speaker = worldBibleActions.addEntry({
    kind: "product",
    title: "精密Bluetoothスピーカー（マット黒）",
    disambiguationTag: "2026冬・主役製品",
    summary: "陽極酸化マットアルミ筐体と暖色アンバーLEDを備えたフラッグシップ機。",
    rules: ["右端のLEDは暖色アンバーのみ", "ロゴ余白を0.5倍以上確保する"],
    details: "物撮りカットと使用シーンの両方で主役として扱う。",
    linkedSamples: productSample
      ? [
          {
            assetId: productSample.id,
            roleLabel: "商品3D正本見本",
            capturedTitle: productSample.title,
            capturedKind: productSample.kind,
            note: "筐体色とLED位置の基準",
            linkedAtIso: "2026-12-22T09:00:00.000Z",
          },
        ]
      : [],
  });

  const studioLoc = worldBibleActions.addEntry({
    kind: "location",
    title: "自然光ハウススタジオ（書斎）",
    disambiguationTag: "都内ロケ地A・朝収録",
    summary: "南向き大窓から柔らかい朝の自然光が入る木目基調の書斎スタジオ。",
    rules: ["背景の小物色は低彩度の木・真鍮トーンで統一する"],
    details: "出演者の生活動線カットと手元インサートを同日収録する。",
    linkedSamples: locationSample
      ? [
          {
            assetId: locationSample.id,
            roleLabel: "ロケハン背景見本",
            capturedTitle: locationSample.title,
            capturedKind: locationSample.kind,
            note: "窓際ライティングと背景ボケ基準",
            linkedAtIso: "2026-12-22T09:00:00.000Z",
          },
        ]
      : [],
  });

  const rooftopLoc = worldBibleActions.addEntry({
    kind: "location",
    title: "夕景テラスロケ地（湾岸）",
    disambiguationTag: "都内ロケ地B・マジックアワー",
    summary: "夕暮れの湾岸を一望できる開放テラス。エンディング訴求カット用。",
    rules: ["逆光シルエットを避けレフ板で筐体ディテールを残す"],
    details: "ハウススタジオから車で25分。",
  });

  worldGraphMapActions.upsertRelation({
    sourceEntryId: talent.entryId,
    targetEntryId: speaker.entryId,
    label: "メイン訴求・手元操作",
    direction: "directed",
    category: "product_tie",
    evidenceEntryId: speaker.entryId,
    evidenceNote: "製品仕様に従い正面ロゴを隠さない持ち方で撮影",
  });
  worldGraphMapActions.upsertRelation({
    sourceEntryId: talent.entryId,
    targetEntryId: studioLoc.entryId,
    label: "午前ロケ収録",
    direction: "directed",
    category: "alliance",
    evidenceEntryId: studioLoc.entryId,
    evidenceNote: "9:00〜12:00の自然光時間帯に収録",
  });
  worldGraphMapActions.upsertRelation({
    sourceEntryId: speaker.entryId,
    targetEntryId: rooftopLoc.entryId,
    label: "エンディング物撮り配置",
    direction: "directed",
    category: "product_tie",
    evidenceEntryId: speaker.entryId,
    evidenceNote: "マジックアワーの暖色LED視認カット",
  });

  worldGraphMapActions.updateMapConfig({
    mapTitle: "都内CMロケ地マップ",
    scaleLabel: "車移動 25分圏内",
  });
  worldGraphMapActions.placePin({
    locationEntryId: studioLoc.entryId,
    xPercent: 32,
    yPercent: 42,
    color: "emerald",
    regionNote: "午前収録（自然光・書斎セット）",
  });
  worldGraphMapActions.placePin({
    locationEntryId: rooftopLoc.entryId,
    xPercent: 74,
    yPercent: 64,
    color: "amber",
    regionNote: "夕方収録（湾岸テラス・ED訴求）",
  });

  const cmScene = shotCastingActions.createScene({
    title: "CM 午前書斎・商品訴求パート",
    summary: "ミナがスピーカーの電源を入れて音楽を流す本編カット",
    kindTag: "CM本編",
  });
  shotCastingActions.setConditionField(
    "scene",
    cmScene.sceneId,
    "locationEntryId",
    overrideField(studioLoc.entryId, "ハウススタジオ書斎"),
  );
  shotCastingActions.setConditionField(
    "scene",
    cmScene.sceneId,
    "timeOfDay",
    overrideField("朝", "自然光メイン"),
  );
  shotCastingActions.setCastMemberField(
    "scene",
    cmScene.sceneId,
    { entryId: talent.entryId, subjectKind: "character", fallbackTitle: talent.title },
    "presence",
    overrideField(true, "主演"),
  );
  shotCastingActions.setCastMemberField(
    "scene",
    cmScene.sceneId,
    { entryId: speaker.entryId, subjectKind: "product", fallbackTitle: speaker.title },
    "presence",
    overrideField(true, "主役商品"),
  );

  const cmCut1 = shotCastingActions.addManualCut({
    name: "CM01_書斎テーブル・商品寄り",
    durationMs: 3000,
  });
  const cmCut2 = shotCastingActions.addManualCut({
    name: "CM02_湾岸テラス・夕景エンディング",
    durationMs: 3500,
  });
  shotCastingActions.assignCutToScene(cmCut1.clipId, cmScene.sceneId);
  shotCastingActions.setConditionField(
    "cut",
    cmCut2.clipId,
    "locationEntryId",
    overrideField(rooftopLoc.entryId, "湾岸テラス収録"),
  );
  shotCastingActions.setConditionField(
    "cut",
    cmCut2.clipId,
    "timeOfDay",
    overrideField("夕方", "マジックアワー"),
  );
  shotCastingActions.setCastMemberField(
    "cut",
    cmCut2.clipId,
    { entryId: speaker.entryId, subjectKind: "product", fallbackTitle: speaker.title },
    "presence",
    overrideField(true, "EDロゴ訴求"),
  );

  worldGraphMapActions.setKindPreset("commercial");
}
