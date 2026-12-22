import { bibleVersionActions, getBibleVersionState } from "./bibleVersionStore";
import { getShotCastingState, shotCastingActions } from "./shotCastingStore";
import { storyConsistencyActions } from "./storyConsistencyStore";
import { applyFlashbackStoryTimelineDemo } from "./storyTimelinePresets";
import { storyTimelineActions } from "./storyTimelineStore";
import { isEntryVisibleInContext, type WorldBibleContext } from "./worldBibleEngine";
import { getWorldBibleState, worldBibleActions } from "./worldBibleStore";

export const LICENSED_CONSISTENCY_SAMPLE_ID = "bench_sokai_flashback_v1";
export const LICENSED_CONSISTENCY_SAMPLE_TITLE =
  "第1話 潮待ちの回想（使用許可済み検証見本：4種不一致＋設定不足＋カット例外）";

/**
 * 整合性検査の評価見本を投入する（未使用作品には自動投入しない）。
 * PR #543 の回想年表デモを土台にしつつ、出会う前の知識・口調・衣装・季節の 4 種不一致、
 * 設定不足（時点曖昧カット＋口調未登録人物）、#508 カット例外の尊重、および
 * 使用許可のある同一見本での人単独 vs 検査支援の比較評価記録を 1 クリックで確認できる。
 */
export function applyStoryConsistencyBenchmarkDemo(context: WorldBibleContext): {
  readonly sampleId: string;
  readonly aoiId: string;
  readonly renId: string;
  readonly minaId: string;
  readonly alleyLocationId: string;
  readonly eventEncounterId: string;
  readonly eventCostumeId: string;
  readonly cutFlashbackId: string;
  readonly cutEncounterId: string;
  readonly cutPresentId: string;
  readonly cutAmbiguousId: string;
  readonly cutUnconfiguredId: string;
} {
  const base = applyFlashbackStoryTimelineDemo(context);
  storyConsistencyActions.syncContext(context);

  // 主人公 アオイの設定記事と採用固定版へ「口調の決まり」を含める
  const visible = getWorldBibleState().entries.filter((e) => isEntryVisibleInContext(e, context));
  const aoi = visible.find((e) => e.entryId === base.aoiId);
  if (aoi) {
    const toneRule = "一人称は「私」、任務中は丁寧語・敬語を保ち砕けた乱暴な口調は使わない";
    const nextRules = aoi.rules.includes(toneRule) ? aoi.rules : [...aoi.rules, toneRule];
    worldBibleActions.updateEntry(
      aoi.entryId,
      { rules: nextRules },
      "口調の決まりを設定資料へ追記",
    );

    const updatedAoi = getWorldBibleState().entries.find((e) => e.entryId === base.aoiId);
    if (updatedAoi) {
      const existingRevs =
        getBibleVersionState().document.revisionsByEntry[updatedAoi.entryId] ?? [];
      const hasToneRev = existingRevs.some((r) => r.snapshot.rules.includes(toneRule));
      if (!hasToneRev) {
        const rev = bibleVersionActions.createRevision(updatedAoi, {
          changeReason: "第1話確定稿へ口調の決まり（一人称「私」・丁寧語）を反映",
          authorLabel: "監督",
        });
        if (rev) {
          bibleVersionActions.registerAdoption({
            entryId: updatedAoi.entryId,
            scopeKind: context.episodeId ? "episode" : "project",
            scopeId: context.episodeId ?? context.projectId ?? "project_default",
            projectId: context.projectId,
            projectTitle: context.projectTitle ?? "現在の作品",
            seriesId: context.seriesId,
            episodeId: context.episodeId ?? null,
            episodeNumber: context.episodeNumber ?? null,
            scopeTitle: context.episodeTitle ?? context.projectTitle ?? "第1話（承認固定）",
            statusLabel: "承認済み・固定",
            adoptedVersionId: rev.versionId,
            pinned: true,
            approved: true,
            adoptedReason: "口調・衣装基準を含む第1話確定稿として承認固定",
          });
        }
      }
    }
  }

  // 口調・衣装の基準がまだ未登録の人物を追加（設定不足 vs 矛盾の区別を確認するため）
  let mina = visible.find((e) => e.kind === "character" && e.title === "見習い港湾職員 ミナ");
  if (!mina) {
    mina = worldBibleActions.addEntry({
      kind: "character",
      title: "見習い港湾職員 ミナ",
      disambiguationTag: "口調・衣装ルール未登録",
      summary: "旧港倉庫で荷揚げ記録を届ける連絡役（詳細な口調・衣装規定はまだ未定）。",
      rules: [],
    });
  }

  // 補足カットを追加し、作中時点を「出会い時点」に紐づけ
  const existingManual = getShotCastingState().document.manualCuts;
  const cutUnconfigured =
    existingManual.find((c) => c.name === "C05 補足カット：旧港倉庫の連絡役") ??
    shotCastingActions.addManualCut({
      name: "C05 補足カット：旧港倉庫の連絡役",
      durationMs: 3200,
    });
  storyTimelineActions.setBinding({
    targetKind: "cut",
    targetId: cutUnconfigured.clipId,
    status: "confirmed",
    eventId: base.eventEncounterId,
    phase: "at",
    note: "同時期の旧港倉庫の連絡カット。",
  });

  // 評価見本メタ（使用許可済み）
  storyConsistencyActions.setSampleMeta({
    sampleId: LICENSED_CONSISTENCY_SAMPLE_ID,
    title: LICENSED_CONSISTENCY_SAMPLE_TITLE,
    licenseStatus: "licensed",
    licenseNote: "Shitateya 検証用オリジナル見本（使用許可済み・外部送信なし・ローカル完結）",
    expectedContradictionCount: 4,
  });

  // 検査対象カット 5 件を登録
  // 1. C01: 出会う前の知識の混入 ＋ 口調の不一致 ＋ #508 カット例外（襟を立てた制服・レン非表示）尊重
  storyConsistencyActions.upsertDraft({
    clipId: base.cutFlashbackId,
    cutTitle: "C01 冒頭回想：雨上がりの単独巡回",
    speakerEntryId: base.aoiId,
    speakerFallbackName: "主人公 アオイ",
    dialogueText: "レンから聞いた連邦幹部の裏取引の帳簿……俺に任せな、今夜のうちに片づけてやるぜ。",
    actionNote: "雨上がりの石畳を単独で見回りながら、合図灯の火を確かめる。",
    depictedCostume: "雨天のため制服の襟を立てた状態（濃紺制服）",
    depictedSeason: "秋（10月・肌寒い雨上がり）",
    visualNote: "濡れた石畳に暖色の軒先灯が映る秋の夜道。",
  });

  // 2. C03: 衣装の不一致（衣替え前の出会い時点なのに潜伏用レインコートを着用）
  storyConsistencyActions.upsertDraft({
    clipId: base.cutEncounterId,
    cutTitle: "C03 中盤回想：路地裏での初対面",
    speakerEntryId: base.aoiId,
    speakerFallbackName: "主人公 アオイ",
    dialogueText:
      "止まりなさい。私は旧区画支部の巡察官です。夜間航行禁止条約違反の疑いで職務質問します。",
    actionNote: "路地裏の影へ合図灯を向け、初めて相手と対峙する。",
    depictedCostume: "潜伏用の民間レインコート",
    depictedSeason: "秋（10月）",
    visualNote: "旧港路地の軒先灯と濡れた石畳。",
  });

  // 3. C02: 季節の不一致（第2年 冬 2月なのに真夏の入道雲・半袖・蝉の声）
  storyConsistencyActions.upsertDraft({
    clipId: base.cutPresentId,
    cutTitle: "C02 本編現在：レインコートで合流",
    speakerEntryId: base.aoiId,
    speakerFallbackName: "主人公 アオイ",
    dialogueText:
      "レン、偽造通行証は受け取りました。それにしても真夏の入道雲と蝉の声がすごいですね。",
    actionNote: "旧港の軒下でレンと合流し、次の航路を確認する。",
    depictedCostume: "潜伏用の民間レインコート",
    depictedSeason: "真夏（8月・入道雲と蝉の声・半袖シャツ）",
    visualNote: "強烈な夏の直射日光と入道雲、半袖の通行人。",
  });

  // 4. C04: 設定不足（作中時点が曖昧・2候補のため矛盾と断定せず保留）
  storyConsistencyActions.upsertDraft({
    clipId: base.cutAmbiguousId,
    cutTitle: "C04 挿入案：合図灯を見つめる手元（時点未確定）",
    speakerEntryId: base.aoiId,
    speakerFallbackName: "主人公 アオイ",
    dialogueText: "この真鍮の合図灯だけは、あの頃からずっと変わらないですね。",
    actionNote: "手元の合図灯をアップで見つめるインサートカット。",
    depictedCostume: "港湾警備隊の濃紺制服",
    depictedSeason: "秋（10月）",
    visualNote: "手元クローズアップ。",
  });

  // 5. C05: 設定不足（話し手の口調・衣装基準が設定資料・年表に未登録のため保留）
  storyConsistencyActions.upsertDraft({
    clipId: cutUnconfigured.clipId,
    cutTitle: "C05 補足カット：旧港倉庫の連絡役",
    speakerEntryId: mina.entryId,
    speakerFallbackName: mina.title,
    dialogueText: "荷揚げの記録をお持ちしました。倉庫の奥に置いておきます。",
    actionNote: "帳簿の束を倉庫の机へ置く。",
    depictedCostume: "港湾倉庫の作業着",
    depictedSeason: "秋（10月）",
    visualNote: "倉庫内の薄暗い作業灯。",
  });

  // 使用許可済み同一見本での基準比較記録（人だけの確認 vs 整合性検査支援）
  storyConsistencyActions.recordComparisonResult({
    sampleId: LICENSED_CONSISTENCY_SAMPLE_ID,
    sampleTitle: LICENSED_CONSISTENCY_SAMPLE_TITLE,
    licenseStatus: "licensed",
    licenseNote: "Shitateya 検証用オリジナル見本（使用許可済み・外部送信なし・ローカル完結）",
    manualMissedCount: 2,
    manualFalsePositiveCount: 1,
    manualReviewMinutes: 24,
    manualFixMinutes: 14,
    assistedMissedCount: 0,
    assistedFalsePositiveCount: 1,
    assistedReviewMinutes: 9,
    assistedFixMinutes: 12,
    assistedEvidenceTraceableCount: 4,
    assistedTotalEvaluatedFindings: 4,
    directorMemo:
      "回想カットでの出会い前知識混入と衣装の前後逆転を初回で拾え、根拠リンクから該当カット・採用版・年表時点へ即座に戻れた。",
  });

  return {
    sampleId: LICENSED_CONSISTENCY_SAMPLE_ID,
    aoiId: base.aoiId,
    renId: base.renId,
    minaId: mina.entryId,
    alleyLocationId: base.alleyLocationId,
    eventEncounterId: base.eventEncounterId,
    eventCostumeId: base.eventCostumeId,
    cutFlashbackId: base.cutFlashbackId,
    cutEncounterId: base.cutEncounterId,
    cutPresentId: base.cutPresentId,
    cutAmbiguousId: base.cutAmbiguousId,
    cutUnconfiguredId: cutUnconfigured.clipId,
  };
}
