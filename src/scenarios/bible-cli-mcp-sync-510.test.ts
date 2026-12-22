import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { BibleSyncPanel } from "../features/bible/BibleSyncPanel";
import { buildBibleSyncContext, buildExternalSendPreview } from "../features/bible/bibleSyncEngine";
import { bibleSyncActions } from "../features/bible/bibleSyncStore";
import {
  createEmptyBibleVersionDocument,
  createEntryRevision,
  registerEpisodeAdoption,
} from "../features/bible/bibleVersionEngine";
import type { WorldBibleContext, WorldBibleEntry } from "../features/bible/worldBibleEngine";

const ACTIVE_CONTEXT: WorldBibleContext = {
  projectId: "proj_soukai",
  projectTitle: "蒼海戦記",
  seriesId: "series_soukai",
  seriesTitle: "蒼海シリーズ",
  sharedScopeId: "shared_soukai",
  episodeId: "ep_2",
  episodeTitle: "第2話 夏港",
  episodeNumber: 2,
};

function makeEntries(): WorldBibleEntry[] {
  return [
    {
      entryId: "entry_aoi",
      scope: "series",
      projectId: "proj_soukai",
      seriesId: "series_soukai",
      sharedScopeId: "shared_soukai",
      kind: "character",
      title: "アオイ",
      disambiguationTag: "主人公",
      summary: "夏服仕様（第2話更新版）",
      rules: ["左手首に青リボン"],
      details: "第2話設定",
      linkedSamples: [],
      createdAtIso: "2026-12-20T00:00:00Z",
      updatedAtIso: "2026-12-22T00:00:00Z",
    },
    {
      entryId: "entry_internal_note",
      scope: "project",
      projectId: "proj_soukai",
      seriesId: null,
      sharedScopeId: null,
      kind: "world_rule",
      title: "進行メモ",
      disambiguationTag: "内部",
      summary: "第3話プロット",
      rules: [],
      details: "社外秘",
      linkedSamples: [],
      createdAtIso: "2026-12-20T00:00:00Z",
      updatedAtIso: "2026-12-22T00:00:00Z",
    },
    {
      entryId: "entry_secret_item",
      scope: "project",
      projectId: "proj_soukai",
      seriesId: null,
      sharedScopeId: null,
      kind: "character",
      title: "未公開キャラクター",
      disambiguationTag: "極秘",
      summary: "公開前設定",
      rules: [],
      details: "外部送信厳禁",
      linkedSamples: [],
      createdAtIso: "2026-12-20T00:00:00Z",
      updatedAtIso: "2026-12-22T00:00:00Z",
    },
    {
      entryId: "entry_other_aoi",
      scope: "project",
      projectId: "other_project_999",
      seriesId: "other_series",
      sharedScopeId: "other_shared",
      kind: "character",
      title: "アオイ",
      disambiguationTag: "別作品の同名人物",
      summary: "混入してはいけない別作品設定",
      rules: ["赤いマント"],
      details: "別作品専用",
      linkedSamples: [],
      createdAtIso: "2026-12-20T00:00:00Z",
      updatedAtIso: "2026-12-22T00:00:00Z",
    },
  ];
}

function makeVersionDoc(entries: WorldBibleEntry[]) {
  const hero = entries[0];
  let doc = createEmptyBibleVersionDocument();
  const r1 = createEntryRevision(doc, hero, {
    changeReason: "初版",
    snapshot: {
      kind: hero.kind,
      title: hero.title,
      disambiguationTag: hero.disambiguationTag,
      summary: "冬服仕様（第1話承認版）",
      rules: ["紺ブレザー"],
      details: "第1話固定",
      linkedSamples: [],
    },
  });
  doc = r1.document;
  const r2 = createEntryRevision(doc, hero, {
    changeReason: "夏服改訂",
    snapshot: {
      kind: hero.kind,
      title: hero.title,
      disambiguationTag: hero.disambiguationTag,
      summary: "夏服仕様（第2話更新版）",
      rules: ["左手首に青リボン"],
      details: "第2話更新",
      linkedSamples: [],
    },
  });
  doc = r2.document;
  doc = registerEpisodeAdoption(doc, {
    entryId: hero.entryId,
    scopeKind: "episode",
    scopeId: "ep_1",
    scopeTitle: "第1話",
    adoptedVersionId: r1.revision.versionId,
    pinned: true,
    approved: true,
    adoptedReason: "公開済み固定",
  }).document;
  doc = registerEpisodeAdoption(doc, {
    entryId: hero.entryId,
    scopeKind: "episode",
    scopeId: "ep_2",
    scopeTitle: "第2話",
    adoptedVersionId: r2.revision.versionId,
    pinned: false,
    approved: false,
    adoptedReason: "作業中採用",
  }).document;
  return { doc, v1Num: r1.revision.versionNumber, v2Num: r2.revision.versionNumber };
}

describe("Issue #510: 外部連携・採用版一致・変更提案・競合検出・送信範囲制限", () => {
  beforeEach(() => {
    bibleSyncActions.resetForTest();
    bibleSyncActions.setEntryVisibility("entry_internal_note", "internal");
    bibleSyncActions.setEntryVisibility("entry_secret_item", "restricted");
  });

  it("同一場面で採用版（ep1=v1 固定 / ep2=v2）を解決し、別作品同名人物・内部メモ・未公開極秘を除外する", () => {
    const entries = makeEntries();
    const { doc: versionDoc, v1Num, v2Num } = makeVersionDoc(entries);
    const visibility = {
      entry_internal_note: "internal" as const,
      entry_secret_item: "restricted" as const,
    };

    const ep1Ctx = buildBibleSyncContext({
      entries,
      context: { ...ACTIVE_CONTEXT, episodeId: "ep_1", episodeTitle: "第1話" },
      versionDoc,
      visibilityByEntryId: visibility,
    });
    expect(ep1Ctx.entries).toHaveLength(1);
    expect(ep1Ctx.entries[0].adoptedVersionNumber).toBe(v1Num);
    expect(ep1Ctx.entries[0].pinned).toBe(true);
    expect(ep1Ctx.entries[0].summary).toContain("冬服仕様");
    expect(ep1Ctx.crossProjectFiltered).toBe(1);
    expect(ep1Ctx.internalFiltered).toBe(1);
    expect(ep1Ctx.restrictedFiltered).toBe(1);

    const ep2Ctx = buildBibleSyncContext({
      entries,
      context: ACTIVE_CONTEXT,
      versionDoc,
      visibilityByEntryId: visibility,
    });
    expect(ep2Ctx.entries).toHaveLength(1);
    expect(ep2Ctx.entries[0].adoptedVersionNumber).toBe(v2Num);
    expect(ep2Ctx.entries[0].pinned).toBe(false);
  });

  it("提案キューは自動反映せず、重複防止・競合検出・再確認・採用・取り消し・状態遷移ガードが機能する", () => {
    const entries = makeEntries();
    const { doc: versionDoc } = makeVersionDoc(entries);
    const ctx = buildBibleSyncContext({
      entries,
      context: ACTIVE_CONTEXT,
      versionDoc,
      visibilityByEntryId: {
        entry_internal_note: "internal",
        entry_secret_item: "restricted",
      },
    });
    const target = ctx.entries[0];

    const p1 = bibleSyncActions.proposeChange({
      operation: "update_entry",
      target,
      baseRevisionHash: target.revisionHash,
      proposedSummary: "夏服仕様（麦わら帽子追加）",
      reason: "屋外カット用",
    });
    expect(p1.deduplicated).toBe(false);
    expect(p1.proposal.status).toBe("pending");
    expect(p1.proposal.diffFields).toHaveLength(1);

    // 同一依頼の再送 -> 重複なし
    const pDup = bibleSyncActions.proposeChange({
      operation: "update_entry",
      target,
      baseRevisionHash: target.revisionHash,
      proposedSummary: "夏服仕様（麦わら帽子追加）",
      reason: "屋外カット用",
    });
    expect(pDup.deduplicated).toBe(true);
    expect(pDup.proposal.proposalId).toBe(p1.proposal.proposalId);

    // 採用 -> 取り消し -> 再採用/二重取り消し拒否
    let liveSummary = target.summary;
    const applyRes = bibleSyncActions.decideProposal({
      proposalId: p1.proposal.proposalId,
      decision: "apply",
      liveTarget: target,
      onApplyToEntry: (p) => {
        if (p.proposedSummary) liveSummary = p.proposedSummary;
      },
    });
    expect(applyRes.ok).toBe(true);
    expect(liveSummary).toBe("夏服仕様（麦わら帽子追加）");

    const undoRes = bibleSyncActions.decideProposal({
      proposalId: p1.proposal.proposalId,
      decision: "undo",
      liveTarget: target,
      onUndoEntry: (p) => {
        if (p.undoSnapshot?.previousSummary) liveSummary = p.undoSnapshot.previousSummary;
      },
    });
    expect(undoRes.ok).toBe(true);
    expect(liveSummary).toBe(target.summary);

    expect(
      bibleSyncActions.decideProposal({
        proposalId: p1.proposal.proposalId,
        decision: "undo",
        liveTarget: target,
      }).ok,
    ).toBe(false);
    expect(
      bibleSyncActions.decideProposal({
        proposalId: p1.proposal.proposalId,
        decision: "apply",
        liveTarget: target,
      }).ok,
    ).toBe(false);

    // 人手先行編集との競合検出 -> 自動上書き停止 -> rebase_accept -> pending
    const pConflict = bibleSyncActions.proposeChange({
      operation: "update_entry",
      target,
      baseRevisionHash: "stale-hash-0000",
      proposedSummary: "古い基準からの改訂",
    });
    expect(pConflict.proposal.status).toBe("conflicted");
    expect(
      bibleSyncActions.decideProposal({
        proposalId: pConflict.proposal.proposalId,
        decision: "apply",
        liveTarget: target,
      }).ok,
    ).toBe(false);
    expect(
      bibleSyncActions.decideProposal({
        proposalId: pConflict.proposal.proposalId,
        decision: "rebase_accept",
        liveTarget: target,
      }).ok,
    ).toBe(true);
  });

  it("外部送信は既定オフで 0 件選択を拒否し、別作品・未公開制限・未選択を除外する", () => {
    const entries = makeEntries();
    const { doc: versionDoc } = makeVersionDoc(entries);
    const visibility = {
      entry_internal_note: "internal" as const,
      entry_secret_item: "restricted" as const,
    };

    const emptyRes = buildExternalSendPreview({
      entries,
      context: ACTIVE_CONTEXT,
      versionDoc,
      visibilityByEntryId: visibility,
      selectedEntryIds: [],
      includeInternalNotes: false,
    });
    expect(emptyRes.error).toBeDefined();
    expect(emptyRes.preview).toBeUndefined();

    const previewRes = buildExternalSendPreview({
      entries,
      context: ACTIVE_CONTEXT,
      versionDoc,
      visibilityByEntryId: visibility,
      selectedEntryIds: [
        "entry_aoi",
        "entry_other_aoi",
        "entry_secret_item",
        "entry_internal_note",
      ],
      includeInternalNotes: false,
    });
    expect(previewRes.preview?.externalSendPerformed).toBe(false);
    expect(previewRes.preview?.outgoingEntries.map((e) => e.entryId)).toEqual(["entry_aoi"]);
    expect(previewRes.preview?.excludedItems.map((x) => x.reason)).toEqual(
      expect.arrayContaining(["cross_project", "restricted_unreleased", "internal_excluded"]),
    );
  });

  it("UI パネル描画で内部識別子を露出せず、除外件数・採用版・差分・送信前確認が表示される", () => {
    const entries = makeEntries();
    const { doc: versionDoc, v2Num } = makeVersionDoc(entries);
    const html = renderToStaticMarkup(
      createElement(BibleSyncPanel, {
        context: ACTIVE_CONTEXT,
        allEntries: entries,
        versionDocument: versionDoc,
      }),
    );
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(visibleText).toContain("外部連携・変更提案");
    expect(visibleText).toContain("他作品・非公開除外 3 件");
    expect(visibleText).toContain(`採用版 v${v2Num}`);
    expect(visibleText).toContain("送信内容を確認する（送信は実行しない）");
    expect(visibleText).not.toContain("entry_aoi");
    expect(visibleText).not.toContain("entry_other_aoi");
    expect(visibleText).not.toContain("entry_secret_item");
  });
});
