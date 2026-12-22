import { AlertTriangle, CheckCircle2, Layers, ShieldAlert, Undo2 } from "lucide-react";
import { useState } from "react";
import {
  AUTO_EDIT_TX_STATUS_LABEL_JA,
  autoEditTxActions,
  normalizeAutoEditSourceLabel,
  useAutoEditTxState,
} from "./autoEditTxStore";

export interface AutoEditTransactionsSectionProps {
  className?: string;
}

export function AutoEditTransactionsSection({ className = "" }: AutoEditTransactionsSectionProps) {
  const txState = useAutoEditTxState();
  const [feedback, setFeedback] = useState<string | null>(null);

  const appliedCount = txState.transactions.filter((t) => t.status === "applied").length;
  const conflictCount = txState.transactions.filter((t) => t.status === "conflicted").length;

  const handleUndo = (txId: string, force = false) => {
    const res = autoEditTxActions.undoTransaction(txId, force);
    if (!res.ok) {
      setFeedback(res.error ?? "一括取り消しを完了できませんでした");
    } else {
      setFeedback(null);
    }
  };

  return (
    <div
      data-testid="auto-edit-tx-section"
      className={`flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto bg-[var(--bg-panel)] p-2.5 text-[11px] text-[var(--text-primary)] ${className}`.trim()}
    >
      {/* サマリー帯 */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Layers className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
          <span className="font-semibold text-[var(--text-primary)]">自動編集履歴</span>
          <span
            data-testid="auto-edit-tx-applied-badge"
            className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--text-primary)]"
          >
            適用済み {appliedCount}
          </span>
          <span
            data-testid="auto-edit-tx-dedup-badge"
            className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            重複防止 {txState.deduplicatedSkipCount}
          </span>
          {conflictCount > 0 && (
            <span
              data-testid="auto-edit-tx-conflict-badge"
              className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--btn-danger-fg)]"
            >
              <AlertTriangle className="h-3 w-3" />
              <span>要再確認 {conflictCount}</span>
            </span>
          )}
        </div>
        <span
          data-testid="auto-edit-tx-status"
          className="text-[10px] text-[var(--text-secondary)]"
        >
          {feedback ?? txState.statusMessage}
        </span>
      </div>

      {feedback && (
        <div
          role="alert"
          data-testid="auto-edit-tx-alert"
          className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[10.5px] text-[var(--btn-danger-fg)]"
        >
          {feedback}
        </div>
      )}

      {txState.transactions.length === 0 ? (
        <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-[11px] text-[var(--text-secondary)]">
          自動編集の実行履歴はまだありません。外部の道具からの複数ステップ編集は、やり直し重複防止・手直し競合停止・一括取り消し対応の記録としてここに表示されます。
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {txState.transactions.map((tx) => (
            <article
              key={tx.txId}
              data-testid="auto-edit-tx-card"
              className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${
                      tx.status === "conflicted"
                        ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        : tx.status === "applied"
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {tx.status === "conflicted" && <ShieldAlert className="h-3 w-3" />}
                    {tx.status === "applied" && <CheckCircle2 className="h-3 w-3" />}
                    <span>{AUTO_EDIT_TX_STATUS_LABEL_JA[tx.status]}</span>
                  </span>
                  <span className="font-semibold text-[var(--text-primary)]">{tx.label}</span>
                  <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                    {tx.stepCount} ステップ
                  </span>
                  <span className="text-[10px] text-[var(--text-secondary)]">
                    元: {normalizeAutoEditSourceLabel(tx.sourceLabel)}
                  </span>
                </div>

                {tx.status === "applied" && (
                  <div className="flex items-center gap-1">
                    {tx.postApplyHumanEdited ? (
                      <button
                        type="button"
                        data-testid="auto-edit-tx-force-undo-btn"
                        onClick={() => handleUndo(tx.txId, true)}
                        className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--btn-danger-fg)] hover:opacity-90"
                      >
                        <Undo2 className="h-3 w-3" />
                        <span>確認して一括取消</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid="auto-edit-tx-undo-btn"
                        onClick={() => handleUndo(tx.txId, false)}
                        className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-on-solid)] hover:opacity-90"
                      >
                        <Undo2 className="h-3 w-3" />
                        <span>一括で取り消す</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {tx.targetLabels.length > 0 && (
                <div className="text-[10.5px] text-[var(--text-secondary)]">
                  対象場面: {tx.targetLabels.join("、")}
                </div>
              )}

              {tx.conflictDetail && (
                <div className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10.5px] text-[var(--btn-danger-fg)]">
                  {tx.conflictDetail}
                </div>
              )}

              {tx.postApplyHumanEdited && tx.status === "applied" && (
                <div className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10.5px] text-[var(--btn-danger-fg)]">
                  適用後に人手修正があります。通常の取り消しは安全のため停止されます。
                </div>
              )}

              {tx.note && <div className="text-[10px] text-[var(--text-secondary)]">{tx.note}</div>}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
