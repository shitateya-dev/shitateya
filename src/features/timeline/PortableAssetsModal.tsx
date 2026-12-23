import { AlertTriangle, CheckCircle2, FolderArchive, Link2, Settings2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  blurFocusedTextEntryInModal,
  createDualBackdropCloseGuard,
} from "../../app/modalFocusGuards";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  type PortableMissingAssetItem,
  portableAssetsActions,
  usePortableAssetsState,
} from "./portableAssetsStore";

export interface PortableAssetsModalProps {
  open: boolean;
  onClose: () => void;
  busy?: boolean;
}

const USAGE_KIND_LABEL_JA: Record<PortableMissingAssetItem["usages"][number]["kind"], string> = {
  layer: "レイヤー",
  media_asset: "素材プール",
  timeline_clip: "クリップ",
  audio_split_edit: "別音声",
};

export function PortableAssetsModal({ open, onClose, busy = false }: PortableAssetsModalProps) {
  const assets = usePortableAssetsState();
  const [draftTargetByKey, setDraftTargetByKey] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const relinkingRef = useRef(false);
  const backdropMouseDownRef = useRef(false);

  const backdropGuardRef = useRef(
    createDualBackdropCloseGuard({
      isBusy: () => busyRef.current || relinkingRef.current,
      onClose: () => {
        if (!busyRef.current && !relinkingRef.current) onCloseRef.current();
      },
      onInvalidateMouseRef: () => {
        backdropMouseDownRef.current = false;
      },
    }),
  );

  useEffect(() => {
    const guard = backdropGuardRef.current;
    return () => {
      guard.reset();
    };
  }, []);

  useEffect(() => {
    if (!open) {
      setFeedback(null);
      setDraftTargetByKey({});
      backdropGuardRef.current.reset();
      return;
    }
    return registerModalEscapeHandler(() => {
      if (busyRef.current || relinkingRef.current) return;
      if (blurFocusedTextEntryInModal(dialogRef.current)) return;
      onCloseRef.current();
    });
  }, [open]);

  if (!open) return null;

  const activeMissing = assets.missingItems.filter((item) => item.relinkedTo === null);
  const restoredItems = assets.missingItems.filter((item) => item.relinkedTo !== null);

  const handleRelink = (item: PortableMissingAssetItem) => {
    if (busyRef.current || relinkingRef.current) return;
    relinkingRef.current = true;
    try {
      const candidate = draftTargetByKey[item.key] ?? "";
      const res = portableAssetsActions.relinkItem(item.key, candidate);
      if (!res.ok) {
        setFeedback(res.error ?? "つなぎ直しに失敗しました");
      } else {
        setFeedback(null);
        setDraftTargetByKey((prev) => {
          const next = { ...prev };
          delete next[item.key];
          return next;
        });
      }
    } finally {
      relinkingRef.current = false;
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="素材収集・不足確認"
      data-testid="portable-assets-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-4"
      onPointerDown={(event) => {
        backdropGuardRef.current.pointerDown({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerUp={(event) => {
        backdropGuardRef.current.pointerUp({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerCancel={(event) => {
        backdropGuardRef.current.pointerCancel(event.pointerId);
      }}
      onMouseDown={(event) => {
        const isBackdrop = event.target === event.currentTarget;
        backdropMouseDownRef.current =
          event.button === 0 && isBackdrop && !busyRef.current && !relinkingRef.current;
        backdropGuardRef.current.mouseDown({
          button: event.button,
          isBackdropTarget: isBackdrop,
        });
      }}
      onMouseUp={(event) => {
        backdropMouseDownRef.current = false;
        backdropGuardRef.current.mouseUp({
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
    >
      <div
        ref={dialogRef}
        className="flex max-h-[88vh] w-full max-w-[780px] flex-col overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <FolderArchive className="h-4 w-4 text-[var(--accent-focus)]" />
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
              素材収集・不足確認
            </h2>
            {activeMissing.length > 0 ? (
              <span
                data-testid="portable-assets-missing-badge"
                className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10.5px] font-semibold tabular-nums text-[var(--btn-danger-fg)]"
              >
                <AlertTriangle className="h-3 w-3" />
                <span>不足 {activeMissing.length} 件</span>
              </span>
            ) : (
              <span
                data-testid="portable-assets-ok-badge"
                className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--text-primary)]"
              >
                <CheckCircle2 className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>不足 0 件</span>
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!busy && !relinkingRef.current) onClose();
            }}
            aria-label="閉じる"
            data-testid="portable-assets-close-btn"
            className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 text-[11.5px]">
          <div
            data-testid="portable-assets-status"
            className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 text-[var(--text-secondary)]"
          >
            {assets.statusMessage}
          </div>

          {feedback && (
            <div
              role="alert"
              data-testid="portable-assets-alert"
              className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-3 py-2 text-[var(--btn-danger-fg)]"
            >
              {feedback}
            </div>
          )}

          {/* Collection Summary */}
          {assets.lastSummary && (
            <section
              data-testid="portable-assets-summary"
              className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3"
            >
              <div className="text-[11px] font-semibold text-[var(--text-primary)]">収集結果</div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5">
                  <div className="text-[10px] text-[var(--text-secondary)]">複写</div>
                  <div className="text-[14px] font-semibold tabular-nums text-[var(--text-primary)]">
                    {assets.lastSummary.copiedCount}
                  </div>
                </div>
                <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5">
                  <div className="text-[10px] text-[var(--text-secondary)]">再利用</div>
                  <div className="text-[14px] font-semibold tabular-nums text-[var(--text-primary)]">
                    {assets.lastSummary.reusedCount}
                  </div>
                </div>
                <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5">
                  <div className="text-[10px] text-[var(--text-secondary)]">同名別名</div>
                  <div className="text-[14px] font-semibold tabular-nums text-[var(--text-primary)]">
                    {assets.lastSummary.renamedCollisionCount}
                  </div>
                </div>
                <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5">
                  <div className="text-[10px] text-[var(--text-secondary)]">不足</div>
                  <div className="text-[14px] font-semibold tabular-nums text-[var(--text-primary)]">
                    {activeMissing.length}
                  </div>
                </div>
              </div>

              {(assets.lastSummary.manifestIncluded ||
                assets.lastSummary.adoptedVersions.length > 0 ||
                assets.lastSummary.cutOverrideLabels.length > 0) && (
                <div
                  data-testid="portable-assets-settings-summary"
                  className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2 text-[10.5px] text-[var(--text-secondary)]"
                >
                  <Settings2 className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span className="font-medium text-[var(--text-primary)]">同梱した設定情報:</span>
                  {assets.lastSummary.adoptedVersions.map((ver) => (
                    <span
                      key={ver}
                      className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                    >
                      採用版 {ver}
                    </span>
                  ))}
                  {assets.lastSummary.cutOverrideLabels.map((label) => (
                    <span
                      key={label}
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                    >
                      例外: {label}
                    </span>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Missing Assets List */}
          <section className="flex flex-col gap-2">
            <div className="text-[11px] font-semibold text-[var(--text-primary)]">
              場面別の不足素材（再リンクで全使用箇所を一括復旧）
            </div>
            {activeMissing.length === 0 ? (
              <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-3 text-[var(--text-secondary)]">
                現在、本編およびまとめた場面のすべてで不足している素材はありません。
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {activeMissing.map((item) => (
                  <article
                    key={item.key}
                    data-testid="portable-missing-card"
                    className="flex flex-col gap-2 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--bg-surface)] p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 text-[var(--btn-danger-fg)]" />
                        <span className="font-semibold text-[var(--text-primary)]">
                          {item.displayName}
                        </span>
                        <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--btn-danger-fg)]">
                          {item.usages.length} 箇所で使用中
                        </span>
                      </div>
                    </div>

                    <ul className="flex flex-col gap-1 pl-1 text-[10.5px] text-[var(--text-secondary)]">
                      {item.usages.map((u) => (
                        <li
                          key={`${item.key}-${u.kind}-${u.sceneName ?? "main"}-${u.name}`}
                          className="flex flex-wrap items-center gap-1.5"
                        >
                          <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)]">
                            {u.sceneName ? `場面: ${u.sceneName}` : "本編タイムライン"}
                          </span>
                          <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)]">
                            {USAGE_KIND_LABEL_JA[u.kind]}
                          </span>
                          <span className="text-[var(--text-primary)]">{u.name}</span>
                        </li>
                      ))}
                    </ul>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <input
                        type="text"
                        disabled={busy}
                        value={draftTargetByKey[item.key] ?? ""}
                        onKeyDown={(e) => {
                          if (isImeComposingKeyEvent(e)) return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleRelink(item);
                          }
                        }}
                        onChange={(e) =>
                          setDraftTargetByKey((prev) => ({
                            ...prev,
                            [item.key]: e.target.value,
                          }))
                        }
                        placeholder="正しい素材ファイル名または場所を入力"
                        aria-label={`${item.displayName} のつなぎ直し先`}
                        data-testid="portable-relink-input"
                        className="w-full min-w-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 sm:min-w-[200px] sm:flex-1"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        data-testid="portable-relink-btn"
                        onClick={() => handleRelink(item)}
                        className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Link2 className="h-3.5 w-3.5" />
                        <span>一括でつなぎ直す</span>
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* Restored Assets */}
          {restoredItems.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                復旧済みの素材
              </div>
              {restoredItems.map((item) => (
                <div
                  key={item.key}
                  data-testid="portable-restored-row"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 py-1.5 text-[10.5px]"
                >
                  <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                    <span>{item.displayName}</span>
                    <span className="text-[var(--text-secondary)]">
                      （{item.usages.length} 箇所すべて復旧）
                    </span>
                  </span>
                  <span className="text-[var(--text-secondary)]">先: {item.relinkedTo}</span>
                </div>
              ))}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
