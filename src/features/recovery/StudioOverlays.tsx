import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  History,
  Info,
  Keyboard,
  RotateCcw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import {
  formatDraftClockLabel,
  recoveryStoreActions,
  restoreDraftIntoStudio,
  STUDIO_SHORTCUT_GROUPS,
  type StudioShortcutGroup,
  type StudioToast,
  summarizeRecoveryDraft,
  useRecoveryState,
} from "./recoveryStore";

export interface StudioOverlaysProps {
  studio: StudioStateController;
}

function ToastIcon({ severity }: { severity: StudioToast["severity"] }) {
  switch (severity) {
    case "error":
      return <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--btn-danger-fg)]" />;
    case "warning":
      return <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-warn)]" />;
    case "success":
      return <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-ok)]" />;
    default:
      return <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-focus)]" />;
  }
}

function toastBorderClass(severity: StudioToast["severity"]): string {
  switch (severity) {
    case "error":
      return "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)]";
    case "warning":
      return "border-[var(--status-warn)]/80 bg-[var(--toast-warn-bg)]";
    case "success":
      return "border-[var(--status-ok)]/75 bg-[var(--toast-success-bg)]";
    default:
      return "border-[var(--accent-focus)]/70 bg-[var(--toast-info-bg)]";
  }
}

export function StudioOverlays({ studio }: StudioOverlaysProps) {
  const recovery = useRecoveryState();
  const [shortcutFilter, setShortcutFilter] = useState<"all" | StudioShortcutGroup["id"]>("all");
  const [shortcutQuery, setShortcutQuery] = useState("");
  const shortcutsBackdropMouseDownRef = useRef(false);

  // Auto-dismiss non-persistent toasts based on autoDismissMs
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (const toast of recovery.toasts) {
      if (toast.autoDismissMs !== null && toast.autoDismissMs > 0) {
        const timer = setTimeout(() => {
          recoveryStoreActions.dismissToast(toast.id);
        }, toast.autoDismissMs);
        timers.push(timer);
      }
    }
    return () => {
      for (const timer of timers) {
        clearTimeout(timer);
      }
    };
  }, [recovery.toasts]);

  const filteredShortcutGroups = useMemo(() => {
    const query = shortcutQuery.trim().toLowerCase();
    return STUDIO_SHORTCUT_GROUPS.filter(
      (group) => shortcutFilter === "all" || group.id === shortcutFilter,
    )
      .map((group) => {
        if (!query) return group;
        return {
          ...group,
          entries: group.entries.filter(
            (entry) =>
              entry.description.toLowerCase().includes(query) ||
              entry.keys.some((key) => key.toLowerCase().includes(query)),
          ),
        };
      })
      .filter((group) => group.entries.length > 0);
  }, [shortcutFilter, shortcutQuery]);

  const draftSummary = recovery.pendingRecoveryDraft
    ? summarizeRecoveryDraft(recovery.pendingRecoveryDraft)
    : null;

  return (
    <>
      {/* 1. Crash / Unsaved Autosave Draft Recovery Banner */}
      {recovery.pendingRecoveryDraft && draftSummary && (
        <section
          data-testid="recovery-draft-banner"
          aria-label="自動保存ドラフトの復旧案内"
          className="fixed left-1/2 top-[46px] z-40 flex w-[min(680px,calc(100vw-24px))] -translate-x-1/2 flex-wrap items-center justify-between gap-2.5 rounded-[4px] border border-[var(--status-warn)]/80 bg-[var(--toast-banner-warn-bg)] px-3.5 py-2.5 text-[12px] text-[var(--text-primary)] shadow-2xl"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <History
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-warn)]"
              strokeWidth={1.75}
            />
            <div className="min-w-0">
              <div className="font-semibold text-[var(--text-primary)]">
                前回の未保存ドラフトが見つかりました（{recovery.pendingRecoveryDraft.project.name}）
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-secondary)] tabular-nums">
                自動保存時刻: {formatDraftClockLabel(recovery.pendingRecoveryDraft.savedAtIso)} ·
                レイヤー {draftSummary.layerCount} 件 · クリップ {draftSummary.clipCount} 件 · 字幕{" "}
                {draftSummary.subtitleCount} 件
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              data-testid="recovery-restore-btn"
              disabled={recovery.restoringDraft}
              onClick={() => {
                if (!recovery.pendingRecoveryDraft) return;
                void restoreDraftIntoStudio(recovery.pendingRecoveryDraft, studio).catch(() => {});
              }}
              className="flex h-[28px] items-center gap-1.5 rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{recovery.restoringDraft ? "復元中..." : "前回の作業を復元"}</span>
            </button>
            <button
              type="button"
              data-testid="recovery-discard-btn"
              disabled={recovery.restoringDraft}
              onClick={() => recoveryStoreActions.discardPendingRecoveryDraft()}
              className="flex h-[28px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>破棄</span>
            </button>
          </div>
        </section>
      )}

      {/* 2. Bottom-Center Error / Warning / Success Toast Notification Stack (avoids top toolbar & right inspector tabs) */}
      {recovery.toasts.length > 0 && (
        <div
          data-testid="studio-toast-stack"
          data-toast-position="bottom-center"
          aria-live="polite"
          className="pointer-events-none fixed bottom-[30px] left-1/2 z-50 flex max-h-[38vh] w-[min(420px,calc(100vw-24px))] -translate-x-1/2 flex-col-reverse gap-2 overflow-y-auto"
        >
          {recovery.toasts.map((toast) => (
            <div
              key={toast.id}
              data-testid="studio-toast-item"
              data-toast-severity={toast.severity}
              role={toast.severity === "error" ? "alert" : "status"}
              className={`pointer-events-auto flex items-start gap-2.5 rounded-[4px] border px-3 py-2.5 text-[12px] text-[var(--text-primary)] shadow-2xl ${toastBorderClass(
                toast.severity,
              )}`}
            >
              <ToastIcon severity={toast.severity} />
              <div className="min-w-0 flex-1">
                <div className="font-semibold leading-snug text-[var(--text-primary)]">
                  {toast.title}
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-[var(--text-primary)]">
                  {toast.message}
                </p>
              </div>
              <button
                type="button"
                data-testid="studio-toast-close"
                aria-label="通知を閉じる"
                onClick={() => recoveryStoreActions.dismissToast(toast.id)}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 3. Unsaved Changes Confirmation Dialog */}
      {recovery.pendingGuard && (
        <div
          data-testid="unsaved-guard-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="unsaved-guard-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        >
          <div className="w-full max-w-[440px] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border-default)] px-3.5 py-2.5">
              <div
                id="unsaved-guard-title"
                className="flex items-center gap-2 font-semibold text-[var(--text-primary)]"
              >
                <AlertTriangle className="h-4 w-4 text-[var(--status-warn)]" strokeWidth={1.75} />
                <span>{recovery.pendingGuard.title}</span>
              </div>
              <button
                type="button"
                disabled={recovery.guardBusy}
                onClick={() => recoveryStoreActions.cancelUnsavedGuard()}
                aria-label="キャンセルして閉じる"
                className="flex h-6 w-6 items-center justify-center rounded-[3px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-4">
              <p className="leading-relaxed text-[var(--text-primary)]">
                {recovery.pendingGuard.description}
              </p>
              <p className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                「キャンセル」を選ぶと編集中のレイヤーやタイムラインはそのまま残ります。
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-default)] bg-[var(--bg-panel)] px-3.5 py-2.5">
              <button
                type="button"
                data-testid="unsaved-guard-cancel-btn"
                disabled={recovery.guardBusy}
                onClick={() => recoveryStoreActions.cancelUnsavedGuard()}
                className="h-[28px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="unsaved-guard-discard-btn"
                disabled={recovery.guardBusy}
                onClick={() => void recoveryStoreActions.confirmDiscardAndContinue()}
                className="flex h-[28px] items-center gap-1.5 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-3 text-[11px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>破棄して続行</span>
              </button>
              <button
                type="button"
                data-testid="unsaved-guard-save-btn"
                disabled={recovery.guardBusy}
                onClick={() => void recoveryStoreActions.confirmSaveAndContinue()}
                className="flex h-[28px] items-center gap-1.5 rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-3 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{recovery.guardBusy ? "保存中..." : "保存して続行"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. Pro Keyboard Shortcuts Cheat-Sheet Modal (`?`) */}
      {recovery.shortcutsModalOpen && (
        <div
          data-testid="shortcuts-help-modal"
          role="dialog"
          aria-modal="true"
          aria-label="キーボードショートカット一覧"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          onMouseDown={(event) => {
            shortcutsBackdropMouseDownRef.current =
              event.button === 0 && event.target === event.currentTarget;
          }}
          onMouseUp={(event) => {
            const startedOnBackdrop = shortcutsBackdropMouseDownRef.current;
            shortcutsBackdropMouseDownRef.current = false;
            if (startedOnBackdrop && event.button === 0 && event.target === event.currentTarget) {
              recoveryStoreActions.setShortcutsModalOpen(false);
            }
          }}
        >
          <div className="flex max-h-[85vh] w-full max-w-[760px] flex-col overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] shadow-2xl">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] px-3.5 py-2.5">
              <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                <Keyboard className="h-4 w-4 text-[var(--accent-focus)]" strokeWidth={1.6} />
                <span>キーボードショートカット一覧</span>
                <kbd className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                  ?
                </kbd>
              </div>
              <button
                type="button"
                data-testid="shortcuts-modal-close"
                aria-label="ショートカット一覧を閉じる"
                onClick={() => recoveryStoreActions.setShortcutsModalOpen(false)}
                className="flex h-6 w-6 items-center justify-center rounded-[3px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2">
              <div
                className="flex flex-wrap items-center gap-1"
                role="tablist"
                aria-label="ショートカット分類"
              >
                {(
                  [
                    { id: "all", label: "すべて" },
                    { id: "general", label: "共通・ファイル" },
                    { id: "photo", label: "Photo" },
                    { id: "timeline", label: "Timeline" },
                    { id: "audio", label: "音声 (Fairlight)" },
                    { id: "scene3d", label: "3D スタジオ" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    data-shortcut-tab={tab.id}
                    aria-selected={shortcutFilter === tab.id}
                    onClick={() => setShortcutFilter(tab.id)}
                    className={`rounded-[3px] px-2 py-1 text-[11px] font-medium transition-colors ${
                      shortcutFilter === tab.id
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <input
                type="search"
                value={shortcutQuery}
                onChange={(e) => setShortcutQuery(e.target.value)}
                placeholder="操作やキーで絞り込み..."
                aria-label="ショートカット検索"
                className="h-[26px] w-48 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3.5">
              {filteredShortcutGroups.length === 0 ? (
                <p className="py-8 text-center text-[11px] text-[var(--text-muted)]">
                  一致するショートカットはありません。
                </p>
              ) : (
                filteredShortcutGroups.map((group) => (
                  <section key={group.id} data-shortcut-group={group.id} className="space-y-1.5">
                    <h3 className="text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)]">
                      {group.label}
                    </h3>
                    <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                      {group.entries.map((entry) => (
                        <div
                          key={`${group.id}-${entry.keys.join("+")}-${entry.description}`}
                          className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11px]"
                        >
                          <span className="text-[var(--text-primary)]">{entry.description}</span>
                          <span className="flex shrink-0 items-center gap-0.5">
                            {entry.keys.map((keyLabel) => (
                              <kbd
                                key={keyLabel}
                                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-primary)]"
                              >
                                {keyLabel}
                              </kbd>
                            ))}
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                ))
              )}
            </div>

            <div className="flex shrink-0 items-center justify-between border-t border-[var(--border-default)] bg-[var(--bg-panel)] px-3.5 py-2 text-[10px] text-[var(--text-muted)]">
              <span>入力欄にフォーカス中は単一キーショートカットを自動で一時停止します。</span>
              <span>Esc または ? で閉じる</span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
