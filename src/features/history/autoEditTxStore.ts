import { useSyncExternalStore } from "react";

export type AutoEditTxStatus = "applied" | "conflicted" | "undone";

export const AUTO_EDIT_TX_STATUS_LABEL_JA: Record<AutoEditTxStatus, string> = {
  applied: "適用済み",
  conflicted: "要再確認（競合）",
  undone: "取消済み",
};

export interface AutoEditTransactionItem {
  readonly txId: string;
  readonly idempotencyKey: string;
  readonly requestDigest: string;
  readonly label: string;
  readonly sourceLabel: string;
  readonly status: AutoEditTxStatus;
  readonly stepCount: number;
  readonly targetLabels: readonly string[];
  readonly conflictDetail: string | null;
  readonly note: string | null;
  readonly postApplyHumanEdited?: boolean;
}

export interface AutoEditTxStoreState {
  readonly transactions: readonly AutoEditTransactionItem[];
  readonly statusMessage: string;
  readonly deduplicatedSkipCount: number;
  readonly nextSeq: number;
  readonly initialized: boolean;
}

export const AUTO_EDIT_TX_DEFAULT_SOURCE_LABEL = "外部連携";

export function normalizeAutoEditSourceLabel(raw?: string | null): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (trimmed.length === 0 || trimmed === "CLI / MCP") {
    return AUTO_EDIT_TX_DEFAULT_SOURCE_LABEL;
  }
  return trimmed;
}

export const AUTO_EDIT_TX_STORAGE_KEY = "shitateya.auto_edit_tx.v1";

const INITIAL_STATE: AutoEditTxStoreState = {
  transactions: [],
  statusMessage: "自動編集の実行履歴はまだありません",
  deduplicatedSkipCount: 0,
  nextSeq: 1,
  initialized: false,
};

let state: AutoEditTxStoreState = INITIAL_STATE;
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
      AUTO_EDIT_TX_STORAGE_KEY,
      JSON.stringify({
        transactions: state.transactions,
        deduplicatedSkipCount: state.deduplicatedSkipCount,
        nextSeq: state.nextSeq,
      }),
    );
  } catch {
    // ignore storage errors
  }
}

function loadFromStorage() {
  const storage = getStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(AUTO_EDIT_TX_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<AutoEditTxStoreState>;
    const transactions = Array.isArray(parsed.transactions)
      ? parsed.transactions.map((item) => ({
          ...item,
          sourceLabel: normalizeAutoEditSourceLabel(item?.sourceLabel),
        }))
      : [];
    const statusMessage =
      typeof parsed.statusMessage === "string" && parsed.statusMessage.trim().length > 0
        ? parsed.statusMessage
        : transactions.length > 0
          ? `記録 ${transactions.length} 件（重複防止・競合停止対応）`
          : INITIAL_STATE.statusMessage;
    state = {
      ...state,
      transactions,
      statusMessage,
      deduplicatedSkipCount:
        typeof parsed.deduplicatedSkipCount === "number" ? parsed.deduplicatedSkipCount : 0,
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

export function subscribeAutoEditTx(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAutoEditTxState(): AutoEditTxStoreState {
  ensureInitialized();
  return state;
}

export function useAutoEditTxState(): AutoEditTxStoreState {
  return useSyncExternalStore(subscribeAutoEditTx, getAutoEditTxState, () => state);
}

export const autoEditTxActions = {
  resetForTest() {
    state = { ...INITIAL_STATE, initialized: true };
    try {
      getStorage()?.removeItem(AUTO_EDIT_TX_STORAGE_KEY);
    } catch {
      // ignore
    }
    emit();
  },

  recordOrDeduplicate(params: {
    idempotencyKey: string;
    requestDigest: string;
    label: string;
    sourceLabel?: string;
    stepCount: number;
    targetLabels: readonly string[];
    preApplyConflict?: boolean;
  }): { deduplicated: boolean; error?: string; item?: AutoEditTransactionItem } {
    ensureInitialized();
    const existing = state.transactions.find((t) => t.idempotencyKey === params.idempotencyKey);
    if (existing) {
      if (existing.requestDigest !== params.requestDigest) {
        const msg =
          "同じ依頼識別子で異なる操作内容が指定されました。誤スキップを防ぐため別の依頼として指定してください。";
        state = { ...state, statusMessage: msg };
        emit();
        return { deduplicated: false, error: msg };
      }
      if (existing.status === "applied") {
        state = {
          ...state,
          deduplicatedSkipCount: state.deduplicatedSkipCount + 1,
          statusMessage: `「${existing.label}」は既に適用済みのため重複追加しませんでした`,
        };
        persist();
        emit();
        return { deduplicated: true, item: existing };
      }
    }

    const item: AutoEditTransactionItem = {
      txId: `tx_${state.nextSeq}`,
      idempotencyKey: params.idempotencyKey,
      requestDigest: params.requestDigest,
      label: params.label.trim() || "自動編集",
      sourceLabel: normalizeAutoEditSourceLabel(params.sourceLabel),
      status: params.preApplyConflict ? "conflicted" : "applied",
      stepCount: Math.max(1, params.stepCount),
      targetLabels: params.targetLabels,
      conflictDetail: params.preApplyConflict
        ? "依頼の作成後に人が対象場面を手直ししています。自動上書きせず停止しました。"
        : null,
      note: null,
      postApplyHumanEdited: false,
    };
    state = {
      ...state,
      transactions: [item, ...state.transactions],
      nextSeq: state.nextSeq + 1,
      statusMessage: params.preApplyConflict
        ? "人の先行編集を検出したため「要再確認（競合）」で停止しました"
        : `「${item.label}」（${item.stepCount} ステップ）を記録しました`,
    };
    persist();
    emit();
    return { deduplicated: false, item };
  },

  markPostApplyHumanEdited(txId: string) {
    ensureInitialized();
    const next = state.transactions.map((t) =>
      t.txId === txId ? { ...t, postApplyHumanEdited: true } : t,
    );
    state = {
      ...state,
      transactions: next,
      statusMessage: "対象場面に人手修正が加えられました（取り消し時は確認を求めます）",
    };
    persist();
    emit();
  },

  undoTransaction(txId: string, force = false): { ok: boolean; error?: string } {
    ensureInitialized();
    const idx = state.transactions.findIndex((t) => t.txId === txId);
    if (idx < 0) {
      return { ok: false, error: "対象の自動編集履歴が見つかりません" };
    }
    const target = state.transactions[idx];
    if (target.status !== "applied") {
      return { ok: false, error: "適用済みの自動編集のみ一括取り消しできます" };
    }
    if (target.postApplyHumanEdited && !force) {
      const msg =
        "適用後に人が対象場面を手直ししています。手直しを消さないよう一括取り消しを停止しました。";
      state = { ...state, statusMessage: msg };
      emit();
      return { ok: false, error: msg };
    }
    const copy = state.transactions.slice();
    copy[idx] = {
      ...target,
      status: "undone",
      note: force ? "確認のうえ一括取り消し完了" : "一括取り消し完了",
    };
    state = {
      ...state,
      transactions: copy,
      statusMessage: `「${target.label}」（${target.stepCount} ステップ）を一括で取り消しました`,
    };
    persist();
    emit();
    return { ok: true };
  },
};
