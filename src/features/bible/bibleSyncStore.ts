import { useSyncExternalStore } from "react";
import {
  type BibleProposalDecision,
  type BibleProposalOperation,
  type BibleSyncEntrySnapshot,
  type BibleSyncProposal,
  type BibleVisibility,
  computeProposalDiffFields,
  fnv1aHex,
} from "./bibleSyncEngine";

export const BIBLE_SYNC_STORAGE_KEY = "shitateya.bible_sync.v1";

export interface BibleSyncStoreState {
  readonly proposals: readonly BibleSyncProposal[];
  readonly visibilityByEntryId: Readonly<Record<string, BibleVisibility>>;
  readonly selectedExternalEntryIds: readonly string[];
  readonly includeInternalNotes: boolean;
  readonly statusMessage: string;
  readonly nextSeq: number;
  readonly initialized: boolean;
}

const INITIAL_STATE: BibleSyncStoreState = {
  proposals: [],
  visibilityByEntryId: {},
  selectedExternalEntryIds: [],
  includeInternalNotes: false,
  statusMessage: "外部連携は待機中です（既定で自動反映・自動送信は行いません）",
  nextSeq: 1,
  initialized: false,
};

let state: BibleSyncStoreState = INITIAL_STATE;
const listeners = new Set<() => void>();

function getStorage(): Storage | null {
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function persist() {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      BIBLE_SYNC_STORAGE_KEY,
      JSON.stringify({
        proposals: state.proposals,
        visibilityByEntryId: state.visibilityByEntryId,
        selectedExternalEntryIds: state.selectedExternalEntryIds,
        includeInternalNotes: state.includeInternalNotes,
        nextSeq: state.nextSeq,
      }),
    );
  } catch {
    // ignore storage quota errors
  }
}

function loadFromStorage() {
  const storage = getStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(BIBLE_SYNC_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<BibleSyncStoreState>;
    state = {
      ...state,
      proposals: Array.isArray(parsed.proposals) ? parsed.proposals : [],
      visibilityByEntryId:
        parsed.visibilityByEntryId && typeof parsed.visibilityByEntryId === "object"
          ? parsed.visibilityByEntryId
          : {},
      selectedExternalEntryIds: Array.isArray(parsed.selectedExternalEntryIds)
        ? parsed.selectedExternalEntryIds
        : [],
      includeInternalNotes: Boolean(parsed.includeInternalNotes),
      nextSeq: typeof parsed.nextSeq === "number" && parsed.nextSeq >= 1 ? parsed.nextSeq : 1,
      initialized: true,
    };
  } catch {
    // keep defaults
  }
}

function ensureInitialized() {
  if (!state.initialized) {
    loadFromStorage();
    state = { ...state, initialized: true };
  }
}

export function subscribeBibleSync(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getBibleSyncState(): BibleSyncStoreState {
  ensureInitialized();
  return state;
}

export function useBibleSyncState(): BibleSyncStoreState {
  return useSyncExternalStore(subscribeBibleSync, getBibleSyncState, () => state);
}

export const bibleSyncActions = {
  resetForTest() {
    state = { ...INITIAL_STATE, initialized: true };
    const storage = getStorage();
    try {
      storage?.removeItem(BIBLE_SYNC_STORAGE_KEY);
    } catch {
      // ignore
    }
    emit();
  },

  setEntryVisibility(entryId: string, visibility: BibleVisibility) {
    ensureInitialized();
    const nextSelected =
      visibility === "restricted"
        ? state.selectedExternalEntryIds.filter((id) => id !== entryId)
        : state.selectedExternalEntryIds;
    state = {
      ...state,
      visibilityByEntryId: { ...state.visibilityByEntryId, [entryId]: visibility },
      selectedExternalEntryIds: nextSelected,
      statusMessage: "公開範囲を更新しました",
    };
    persist();
    emit();
  },

  toggleExternalSelection(entryId: string, allow: boolean) {
    ensureInitialized();
    if (!allow) {
      state = {
        ...state,
        statusMessage: "別作品または未公開・制限設定の資料は送信対象に選べません",
      };
      emit();
      return;
    }
    const exists = state.selectedExternalEntryIds.includes(entryId);
    const next = exists
      ? state.selectedExternalEntryIds.filter((id) => id !== entryId)
      : [...state.selectedExternalEntryIds, entryId];
    state = {
      ...state,
      selectedExternalEntryIds: next,
      statusMessage: `外部送信の対象を ${next.length} 件選択中です（自動送信しません）`,
    };
    persist();
    emit();
  },

  clearExternalSelection() {
    ensureInitialized();
    state = {
      ...state,
      selectedExternalEntryIds: [],
      statusMessage: "外部送信の対象選択をすべて解除しました",
    };
    persist();
    emit();
  },

  setIncludeInternalNotes(include: boolean) {
    ensureInitialized();
    state = {
      ...state,
      includeInternalNotes: include,
      statusMessage: include
        ? "選択済みの内部メモを送信候補に含める設定にしました（未公開・制限は常に除外）"
        : "内部メモを外部送信から除外する既定設定に戻しました",
    };
    persist();
    emit();
  },

  proposeChange(params: {
    operation: BibleProposalOperation;
    target: BibleSyncEntrySnapshot | null;
    targetScopeLabelJa?: string;
    baseRevisionHash?: string | null;
    idempotencyKey?: string;
    proposedTitle?: string;
    proposedSummary?: string;
    proposedRules?: readonly string[];
    proposedDetails?: string;
    proposedVersionNumber?: number;
    reason?: string;
    sourceLabel?: string;
  }): { deduplicated: boolean; proposal: BibleSyncProposal } {
    ensureInitialized();
    const idemKey =
      params.idempotencyKey?.trim() ||
      `idem_${fnv1aHex([
        params.operation,
        params.target?.entryId ?? "",
        params.proposedTitle ?? "",
        params.proposedSummary ?? "",
        (params.proposedRules ?? []).join("\n"),
        params.proposedDetails ?? "",
        String(params.proposedVersionNumber ?? ""),
      ])}`;

    const duplicate = state.proposals.find(
      (p) =>
        p.idempotencyKey === idemKey &&
        (p.status === "pending" || p.status === "conflicted" || p.status === "applied"),
    );
    if (duplicate) {
      state = {
        ...state,
        statusMessage: "同じ内容の提案は既に登録済みのため重複追加しませんでした",
      };
      emit();
      return { deduplicated: true, proposal: duplicate };
    }

    const diffFields = computeProposalDiffFields(params.target, {
      operation: params.operation,
      proposedTitle: params.proposedTitle,
      proposedSummary: params.proposedSummary,
      proposedRules: params.proposedRules,
      proposedDetails: params.proposedDetails,
      proposedVersionNumber: params.proposedVersionNumber,
    });

    const isConflicted = Boolean(
      params.target &&
        params.baseRevisionHash &&
        params.baseRevisionHash !== params.target.revisionHash,
    );

    const proposal: BibleSyncProposal = {
      proposalId: `prop_${state.nextSeq}`,
      idempotencyKey: idemKey,
      operation: params.operation,
      targetEntryId: params.target?.entryId ?? null,
      targetTitle: params.target?.title ?? params.proposedTitle ?? "新規設定",
      targetScopeLabelJa: params.targetScopeLabelJa ?? params.target?.projectLabel ?? "現在の作品",
      baseRevisionHash: params.baseRevisionHash ?? params.target?.revisionHash ?? null,
      proposedTitle: params.proposedTitle,
      proposedSummary: params.proposedSummary,
      proposedRules: params.proposedRules,
      proposedDetails: params.proposedDetails,
      proposedVersionNumber: params.proposedVersionNumber,
      reason: params.reason?.trim() || "内容確認のための変更提案",
      sourceLabel: params.sourceLabel?.trim() || "外部連携 / CLI・MCP",
      status: isConflicted ? "conflicted" : "pending",
      diffFields,
      conflictFields: isConflicted ? diffFields.map((d) => d.labelJa) : [],
      conflictDetail: isConflicted
        ? "提案の基準版から人が先に内容を編集しています。最新内容で差分を再確認してから判断してください。"
        : null,
      decisionNote: null,
      undoSnapshot: null,
      createdAtIso: new Date().toISOString(),
      resolvedAtIso: null,
    };

    state = {
      ...state,
      proposals: [proposal, ...state.proposals],
      nextSeq: state.nextSeq + 1,
      statusMessage: isConflicted
        ? "人の先行編集を検出したため「要再確認（競合）」で停止しました"
        : "変更提案を確認待ちへ追加しました（まだ反映されていません）",
    };
    persist();
    emit();
    return { deduplicated: false, proposal };
  },

  decideProposal(params: {
    proposalId: string;
    decision: BibleProposalDecision;
    liveTarget: BibleSyncEntrySnapshot | null;
    note?: string;
    onApplyToEntry?: (proposal: BibleSyncProposal) => void;
    onUndoEntry?: (proposal: BibleSyncProposal) => void;
  }): { ok: boolean; error?: string } {
    ensureInitialized();
    const idx = state.proposals.findIndex((p) => p.proposalId === params.proposalId);
    if (idx < 0) return { ok: false, error: "対象の変更提案が見つかりません" };
    const current = state.proposals[idx];

    const replaceAt = (next: BibleSyncProposal, statusMessage: string) => {
      const copy = state.proposals.slice();
      copy[idx] = next;
      state = { ...state, proposals: copy, statusMessage };
      persist();
      emit();
    };

    if (params.decision === "reject") {
      if (current.status !== "pending" && current.status !== "conflicted") {
        return { ok: false, error: "この状態の提案は却下できません" };
      }
      replaceAt(
        {
          ...current,
          status: "rejected",
          decisionNote: params.note ?? "確認のうえ却下",
          resolvedAtIso: new Date().toISOString(),
        },
        `「${current.targetTitle}」の変更提案を却下しました`,
      );
      return { ok: true };
    }

    if (params.decision === "rebase_accept") {
      if (current.status !== "conflicted") {
        return { ok: false, error: "競合中の提案のみ再確認できます" };
      }
      const freshDiffs = computeProposalDiffFields(params.liveTarget, current);
      replaceAt(
        {
          ...current,
          status: "pending",
          baseRevisionHash: params.liveTarget?.revisionHash ?? current.baseRevisionHash,
          diffFields: freshDiffs,
          conflictFields: [],
          conflictDetail: null,
          decisionNote: params.note ?? "最新内容で差分を再確認済み",
        },
        `「${current.targetTitle}」の差分を最新内容で再計算し、確認待ちへ戻しました`,
      );
      return { ok: true };
    }

    if (params.decision === "apply") {
      if (current.status === "conflicted") {
        return {
          ok: false,
          error: "人の先行編集と競合しているため採用できません。最新内容で再確認してください。",
        };
      }
      if (current.status !== "pending") {
        return {
          ok: false,
          error: "この状態の提案はそのまま採用できません（新しい提案を作成してください）",
        };
      }
      if (
        current.operation === "update_entry" &&
        params.liveTarget &&
        current.baseRevisionHash &&
        current.baseRevisionHash !== params.liveTarget.revisionHash
      ) {
        replaceAt(
          {
            ...current,
            status: "conflicted",
            conflictFields: current.diffFields.map((d) => d.labelJa),
            conflictDetail: "採用直前に人の先行編集が検出されました。自動上書きを停止しました。",
          },
          "人の先行編集を検出したため自動上書きを停止しました",
        );
        return {
          ok: false,
          error: "人の先行編集が検出されたため自動上書きを停止しました。",
        };
      }
      if (current.operation === "set_adoption" && params.liveTarget?.pinned) {
        return {
          ok: false,
          error: "承認済み固定（保護ロック）の話は固定解除なしに採用版を変更できません。",
        };
      }
      const undoSnapshot = params.liveTarget
        ? {
            previousTitle: params.liveTarget.title,
            previousSummary: params.liveTarget.summary,
            previousDetails: params.liveTarget.details,
            previousRules: params.liveTarget.rules,
            previousVersionNumber: params.liveTarget.adoptedVersionNumber,
          }
        : null;
      params.onApplyToEntry?.(current);
      replaceAt(
        {
          ...current,
          status: "applied",
          undoSnapshot,
          decisionNote: params.note ?? "差分確認のうえ採用",
          resolvedAtIso: new Date().toISOString(),
        },
        `「${current.targetTitle}」の変更提案を採用しました`,
      );
      return { ok: true };
    }

    if (params.decision === "undo") {
      if (current.status !== "applied") {
        return { ok: false, error: "採用済みの提案のみ取り消せます" };
      }
      params.onUndoEntry?.(current);
      replaceAt(
        {
          ...current,
          status: "undone",
          undoSnapshot: null,
          decisionNote: params.note ?? "採用を取り消し",
          resolvedAtIso: new Date().toISOString(),
        },
        `「${current.targetTitle}」の変更提案を取り消し、直前の状態へ戻しました`,
      );
      return { ok: true };
    }

    return { ok: false, error: "未対応の操作です" };
  },
};
