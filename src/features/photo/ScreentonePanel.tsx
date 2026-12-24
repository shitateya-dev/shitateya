import {
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileJson,
  Lock,
  Plus,
  Redo2,
  RotateCcw,
  Share2,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import { PrintCmykPreflightStudioPanel } from "./PrintCmykPreflightStudioPanel";
import {
  BLEND_MODE_OPTIONS,
  CENTER_MAX,
  CENTER_MIN,
  clampFinite,
  clampIntFinite,
  DEFAULT_SEED,
  DENSITY_MAX,
  DENSITY_MIN,
  ELLIPSE_R_MAX,
  ELLIPSE_R_MIN,
  exportCompositeSvg,
  exportCssSnippet,
  exportSharePackJson,
  GRAD_ANGLE_MAX,
  GRAD_ANGLE_MIN,
  GRADIENT_TYPE_OPTIONS,
  HALFTONE_ANGLE_MAX,
  HALFTONE_ANGLE_MIN,
  HALFTONE_SHAPE_OPTIONS,
  type HalftoneGradientType,
  type HalftoneShape,
  JITTER_MAX,
  JITTER_MIN,
  type LayerBlendMode,
  LINE_COUNT_MAX,
  LINE_COUNT_MIN,
  LINE_WIDTH_MAX,
  LINE_WIDTH_MIN,
  LPI_MAX,
  LPI_MIN,
  MAX_HISTORY_STEPS,
  MAX_LAYERS_PER_PROJECT,
  MAX_PACK_UTF8_BYTES,
  OPACITY_MAX,
  OPACITY_MIN,
  SCREENTONE_BUILTIN_PRESETS,
  SCREENTONE_COLOR_OPTIONS,
  SEED_MAX,
  SEED_MIN,
  SPEEDLINE_MODE_OPTIONS,
  type SpeedlineMode,
  TAPER_MAX,
  TAPER_MIN,
  type ToneColorToken,
} from "./screentoneEngine";
import { screentoneActions, useScreentoneProjectState } from "./screentoneStore";

export interface ScreentonePanelProps {
  readonly projectId: string | null;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly disabled?: boolean;
  readonly defaultShareOpen?: boolean;
  readonly storage?: Storage | null;
  readonly blobRevokeGraceMs?: number;
}

type PanelFeedback = {
  readonly tone: "ok" | "error";
  readonly message: string;
  readonly source: "name" | "share" | "general";
} | null;

const BTN_BASE =
  "inline-flex min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const BTN_ACTIVE =
  "inline-flex min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const BTN_DANGER =
  "inline-flex min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] font-medium text-[var(--btn-danger-fg)] transition-colors hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const INPUT_BASE =
  "w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const SELECT_BASE =
  "w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-0.5 text-[10px] text-[var(--select-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

export function ScreentonePanel({
  projectId,
  canvasWidth,
  canvasHeight,
  disabled = false,
  defaultShareOpen = false,
  storage,
  blobRevokeGraceMs = 4000,
}: ScreentonePanelProps) {
  const snapshot = useScreentoneProjectState(projectId, storage);
  const { data, undoStack, redoStack, loadCorrupted } = snapshot;
  const isLocked = disabled || !projectId;
  const studioLocked = isLocked || data.locked;

  const selectedLayer =
    data.layers.find((l) => l.id === data.selectedLayerId) ??
    (data.layers.length > 0 ? data.layers[data.layers.length - 1] : null);
  const layerLocked = studioLocked || Boolean(selectedLayer?.locked);

  const [shareOpen, setShareOpen] = useState(defaultShareOpen);
  const [importText, setImportText] = useState("");
  const [renameDraft, setRenameDraft] = useState(selectedLayer?.name ?? "");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<PanelFeedback>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const readerGenRef = useRef(0);
  const pendingBlobUrlsRef = useRef<Array<{ url: string; timer: ReturnType<typeof setTimeout> }>>(
    [],
  );

  const confirmTargetLayer = confirmDeleteId
    ? (data.layers.find((l) => l.id === confirmDeleteId) ?? null)
    : null;

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const reader = activeReaderRef.current;
    activeReaderRef.current = null;
    if (reader) {
      try {
        reader.abort();
      } catch {
        // ignore abort exceptions on finished readers
      }
    }
  }, []);

  // Keep rename draft synced across project switch, layer switch, or external rename (e.g. Undo)
  const renameSyncKey = `${projectId ?? ""}\0${selectedLayer?.id ?? ""}\0${selectedLayer?.name ?? ""}`;
  const lastRenameSyncKeyRef = useRef(renameSyncKey);
  useEffect(() => {
    if (lastRenameSyncKeyRef.current !== renameSyncKey) {
      lastRenameSyncKeyRef.current = renameSyncKey;
      setRenameDraft(selectedLayer?.name ?? "");
    }
  }, [renameSyncKey, selectedLayer?.name]);

  // Clear orphaned confirmation modal ID if target layer vanished via Undo/reset/import
  useEffect(() => {
    if (confirmDeleteId && !confirmTargetLayer) {
      setConfirmDeleteId(null);
    }
  }, [confirmDeleteId, confirmTargetLayer]);

  // Reset transient state & abort reads when switching projects or becoming disabled
  useEffect(() => {
    abortActiveReader();
    setImportText("");
    setConfirmDeleteId(null);
    setFeedback(null);
    if (disabled || !projectId) {
      setShareOpen(false);
    }
  }, [abortActiveReader, disabled, projectId]);

  // LIFO Escape: share drawer (registered before confirm modal so modal closes first)
  useEffect(() => {
    if (!shareOpen || isLocked) return;
    return registerModalEscapeHandler(() => {
      setShareOpen(false);
    });
  }, [isLocked, shareOpen]);

  // LIFO Escape: delete confirmation modal (top-most, cleared when target layer disappears)
  useEffect(() => {
    if (!confirmTargetLayer || isLocked) return;
    return registerModalEscapeHandler(() => {
      setConfirmDeleteId(null);
    });
  }, [confirmTargetLayer, isLocked]);

  // Clean up pending FileReader & blob URLs on unmount
  useEffect(() => {
    return () => {
      abortActiveReader();
      for (const entry of pendingBlobUrlsRef.current) {
        clearTimeout(entry.timer);
        try {
          URL.revokeObjectURL(entry.url);
        } catch {
          // ignore
        }
      }
      pendingBlobUrlsRef.current = [];
    };
  }, [abortActiveReader]);

  const guardActionKeyDown = useCallback((ev: KeyboardEvent<HTMLButtonElement>) => {
    if (isImeComposingKeyEvent(ev) || ev.repeat || ev.altKey) {
      ev.preventDefault();
    }
  }, []);

  const guardInputKeyDown = useCallback((ev: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingKeyEvent(ev) || ev.altKey) return;
    if (ev.key === "Enter" && ev.repeat) {
      ev.preventDefault();
    }
  }, []);

  const triggerDownload = useCallback(
    (content: string, filename: string, mimeType: string) => {
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        setFeedback({
          tone: "error",
          message: "この環境ではファイル書き出しに対応していません。",
          source: "share",
        });
        return;
      }
      try {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        anchor.rel = "noopener";
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();

        const timer = setTimeout(() => {
          pendingBlobUrlsRef.current = pendingBlobUrlsRef.current.filter((e) => e.url !== url);
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore
          }
        }, blobRevokeGraceMs);
        pendingBlobUrlsRef.current.push({ url, timer });
        setFeedback({ tone: "ok", message: `「${filename}」を書き出しました。`, source: "share" });
      } catch {
        setFeedback({
          tone: "error",
          message: "ファイル書き出しに失敗しました。",
          source: "share",
        });
      }
    },
    [blobRevokeGraceMs],
  );

  const applyResult = useCallback(
    (
      res: { readonly ok: boolean; readonly error?: string; readonly message?: string },
      source: "name" | "share" | "general" = "general",
      clearOnOk = false,
    ) => {
      if (!res.ok) {
        setFeedback({
          tone: "error",
          message: res.error && res.error.trim().length > 0 ? res.error : "操作に失敗しました。",
          source,
        });
        return false;
      }
      if (res.message) {
        setFeedback({ tone: "ok", message: res.message, source });
      } else if (clearOnOk) {
        setFeedback(null);
      }
      return true;
    },
    [],
  );

  const handleRenameCommit = useCallback(() => {
    if (!selectedLayer || layerLocked) return;
    const res = screentoneActions.renameLayer(projectId, selectedLayer.id, renameDraft, storage);
    applyResult(res, "name", true);
  }, [applyResult, layerLocked, projectId, renameDraft, selectedLayer, storage]);

  const handleImportJson = useCallback(() => {
    if (studioLocked) return;
    const res = screentoneActions.importSharePackJson(projectId, importText, storage);
    if (applyResult(res, "share", false)) {
      setImportText("");
    }
  }, [applyResult, importText, projectId, storage, studioLocked]);

  const handleImportFile = useCallback(
    (ev: ChangeEvent<HTMLInputElement>) => {
      const file = ev.target.files?.[0];
      ev.target.value = "";
      if (!file || studioLocked) return;

      // Cancel any in-flight read first so late responses never overwrite the new selection.
      abortActiveReader();

      if (file.size > MAX_PACK_UTF8_BYTES) {
        setFeedback({
          tone: "error",
          message: `ファイルサイズが上限（${MAX_PACK_UTF8_BYTES.toLocaleString("en-US")} bytes）を超えています。`,
          source: "share",
        });
        return;
      }

      if (file.size === 0) {
        setFeedback({
          tone: "error",
          message: "選択されたファイルが空です。",
          source: "share",
        });
        return;
      }

      const gen = readerGenRef.current;
      const reader = new FileReader();
      activeReaderRef.current = reader;

      reader.onload = () => {
        if (readerGenRef.current !== gen || activeReaderRef.current !== reader) return;
        activeReaderRef.current = null;
        const raw = typeof reader.result === "string" ? reader.result : "";
        if (raw.trim().length === 0) {
          setFeedback({
            tone: "error",
            message: "ファイル内容が空のため読み込めません。",
            source: "share",
          });
          return;
        }
        setImportText(raw);
        setFeedback({
          tone: "ok",
          message: "ファイルを読み込みました。「検証して適用」を押してください。",
          source: "share",
        });
      };

      reader.onerror = () => {
        if (readerGenRef.current !== gen || activeReaderRef.current !== reader) return;
        activeReaderRef.current = null;
        const errDetail = reader.error?.message?.trim();
        setFeedback({
          tone: "error",
          message:
            errDetail && errDetail.length > 0
              ? `ファイル読込失敗: ${errDetail}`
              : "ファイルの読み込みに失敗しました。",
          source: "share",
        });
      };

      reader.readAsText(file, "utf-8");
    },
    [abortActiveReader, studioLocked],
  );

  const selectedIndex = selectedLayer
    ? data.layers.findIndex((l) => l.id === selectedLayer.id)
    : -1;

  const showError = feedback?.tone === "error" || (loadCorrupted && !feedback);
  const bannerMessage =
    feedback?.message ??
    (loadCorrupted
      ? "保存データが破損していたため既定設定で復旧しました（他作品には影響ありません）。"
      : "");

  return (
    <div
      data-testid="photo-screentone-panel"
      className="flex flex-col gap-2 bg-[var(--bg-panel)] p-2.5 text-[10px] text-[var(--text-secondary)]"
    >
      {/* Master toolbar */}
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          data-testid="screentone-enabled-toggle"
          disabled={isLocked}
          aria-pressed={data.enabled}
          onKeyDown={guardActionKeyDown}
          onClick={() =>
            applyResult(
              screentoneActions.setEnabled(projectId, !data.enabled, storage),
              "general",
              true,
            )
          }
          className={data.enabled ? BTN_ACTIVE : BTN_BASE}
        >
          <span>{data.enabled ? "有効" : "無効"}</span>
        </button>
        <button
          type="button"
          data-testid="screentone-lock-toggle"
          disabled={isLocked}
          aria-pressed={data.locked}
          onKeyDown={guardActionKeyDown}
          onClick={() =>
            applyResult(
              screentoneActions.setLocked(projectId, !data.locked, storage),
              "general",
              true,
            )
          }
          className={data.locked ? BTN_ACTIVE : BTN_BASE}
        >
          {data.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
          <span>{data.locked ? "ロック中" : "固定"}</span>
        </button>
        <button
          type="button"
          data-testid="screentone-share-toggle"
          disabled={isLocked}
          aria-expanded={shareOpen}
          onKeyDown={guardActionKeyDown}
          onClick={() => setShareOpen((v) => !v)}
          className={shareOpen ? BTN_ACTIVE : BTN_BASE}
        >
          <Share2 className="h-3 w-3" />
          <span>共有・出力</span>
        </button>
        <button
          type="button"
          data-testid="screentone-reset-btn"
          disabled={studioLocked}
          aria-label="網点トーン・集中線設定を初期化"
          onKeyDown={guardActionKeyDown}
          onClick={() =>
            applyResult(screentoneActions.resetProject(projectId, storage), "general", false)
          }
          className={BTN_BASE}
        >
          <RotateCcw className="h-3 w-3" />
          <span>初期化</span>
        </button>
      </div>

      {/* History row */}
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="screentone-undo-btn"
            disabled={isLocked || undoStack.length === 0}
            aria-label="元に戻す"
            onKeyDown={guardActionKeyDown}
            onClick={() => applyResult(screentoneActions.undo(projectId, storage), "general", true)}
            className={BTN_BASE}
          >
            <Undo2 className="h-3 w-3" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="screentone-redo-btn"
            disabled={isLocked || redoStack.length === 0}
            aria-label="やり直す"
            onKeyDown={guardActionKeyDown}
            onClick={() => applyResult(screentoneActions.redo(projectId, storage), "general", true)}
            className={BTN_BASE}
          >
            <Redo2 className="h-3 w-3" />
            <span>進む</span>
          </button>
        </div>
        <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
          履歴 {undoStack.length}/{MAX_HISTORY_STEPS}
        </span>
      </div>

      {/* Single feedback / alert region (max 1 role="alert", never empty) */}
      {!isLocked && bannerMessage.length > 0 && (
        <div
          role={showError ? "alert" : "status"}
          data-testid="screentone-feedback"
          className={`rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${
            showError
              ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          {bannerMessage}
        </div>
      )}

      {/* Built-in presets */}
      <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <span className="font-semibold text-[var(--text-primary)]">代表演出プリセット</span>
        <div className="grid grid-cols-2 gap-1">
          {SCREENTONE_BUILTIN_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              data-testid={`screentone-preset-btn-${preset.id}`}
              disabled={studioLocked}
              title={preset.note}
              onKeyDown={guardActionKeyDown}
              onClick={() =>
                applyResult(
                  screentoneActions.applyPreset(projectId, preset.id, storage),
                  "general",
                  false,
                )
              }
              className={BTN_BASE}
            >
              <span className="truncate">{preset.name}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Layer Stack */}
      <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between gap-1">
          <span className="font-semibold text-[var(--text-primary)]">レイヤースタック</span>
          <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
            {data.layers.length}/{MAX_LAYERS_PER_PROJECT}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            data-testid="screentone-add-halftone-btn"
            disabled={studioLocked}
            onKeyDown={guardActionKeyDown}
            onClick={() =>
              applyResult(
                screentoneActions.addLayer(projectId, "halftone", storage),
                "general",
                false,
              )
            }
            className={BTN_BASE}
          >
            <Plus className="h-3 w-3" />
            <span>網点追加</span>
          </button>
          <button
            type="button"
            data-testid="screentone-add-speedline-btn"
            disabled={studioLocked}
            onKeyDown={guardActionKeyDown}
            onClick={() =>
              applyResult(
                screentoneActions.addLayer(projectId, "speedline", storage),
                "general",
                false,
              )
            }
            className={BTN_BASE}
          >
            <Plus className="h-3 w-3" />
            <span>集中線追加</span>
          </button>
        </div>

        {data.layers.length === 0 ? (
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]">
            レイヤーがありません。上から追加するかプリセットを選んでください。
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            {[...data.layers].reverse().map((layer) => {
              const isSelected = selectedLayer?.id === layer.id;
              return (
                <div
                  key={layer.id}
                  data-testid={`screentone-layer-item-${layer.id}`}
                  className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-1 ${
                    isSelected
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)]"
                  }`}
                >
                  <button
                    type="button"
                    data-testid={`screentone-layer-visible-${layer.id}`}
                    disabled={isLocked}
                    aria-label={`${layer.name} の表示切替`}
                    aria-pressed={layer.visible}
                    onKeyDown={guardActionKeyDown}
                    onClick={() =>
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          layer.id,
                          (prev) => ({ ...prev, visible: !prev.visible }),
                          { allowWhenLocked: true, storage },
                        ),
                        "general",
                        true,
                      )
                    }
                    className="shrink-0 p-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:text-[var(--select-fg-disabled)]"
                  >
                    {layer.visible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                  </button>
                  <button
                    type="button"
                    data-testid={`screentone-layer-select-${layer.id}`}
                    disabled={isLocked}
                    onKeyDown={guardActionKeyDown}
                    onClick={() => screentoneActions.selectLayer(projectId, layer.id, storage)}
                    className="min-w-0 flex-1 truncate text-left text-[10px] font-medium text-[var(--text-primary)] disabled:text-[var(--select-fg-disabled)]"
                  >
                    {layer.name}
                  </button>
                  <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                    {layer.kind === "halftone" ? "網" : "線"}
                  </span>
                  <button
                    type="button"
                    data-testid={`screentone-layer-lock-${layer.id}`}
                    disabled={isLocked}
                    aria-label={`${layer.name} のロック切替`}
                    aria-pressed={layer.locked}
                    onKeyDown={guardActionKeyDown}
                    onClick={() =>
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          layer.id,
                          (prev) => ({ ...prev, locked: !prev.locked }),
                          { allowWhenLocked: true, storage },
                        ),
                        "general",
                        true,
                      )
                    }
                    className="shrink-0 p-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:text-[var(--select-fg-disabled)]"
                  >
                    {layer.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {selectedLayer && (
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            <button
              type="button"
              data-testid="screentone-layer-move-up-btn"
              disabled={studioLocked || selectedIndex >= data.layers.length - 1}
              aria-label="選択レイヤーを前面へ移動"
              onKeyDown={guardActionKeyDown}
              onClick={() =>
                applyResult(
                  screentoneActions.moveLayer(projectId, selectedLayer.id, "up", storage),
                  "general",
                  true,
                )
              }
              className={BTN_BASE}
            >
              <ArrowUp className="h-3 w-3" />
              <span>前へ</span>
            </button>
            <button
              type="button"
              data-testid="screentone-layer-move-down-btn"
              disabled={studioLocked || selectedIndex <= 0}
              aria-label="選択レイヤーを背面へ移動"
              onKeyDown={guardActionKeyDown}
              onClick={() =>
                applyResult(
                  screentoneActions.moveLayer(projectId, selectedLayer.id, "down", storage),
                  "general",
                  true,
                )
              }
              className={BTN_BASE}
            >
              <ArrowDown className="h-3 w-3" />
              <span>後へ</span>
            </button>
            <button
              type="button"
              data-testid="screentone-layer-duplicate-btn"
              disabled={studioLocked}
              aria-label="選択レイヤーを複製"
              onKeyDown={guardActionKeyDown}
              onClick={() =>
                applyResult(
                  screentoneActions.duplicateLayer(projectId, selectedLayer.id, storage),
                  "general",
                  false,
                )
              }
              className={BTN_BASE}
            >
              <Copy className="h-3 w-3" />
              <span>複製</span>
            </button>
            <button
              type="button"
              data-testid="screentone-layer-delete-btn"
              disabled={layerLocked}
              aria-label="選択レイヤーを削除"
              onKeyDown={guardActionKeyDown}
              onClick={() => setConfirmDeleteId(selectedLayer.id)}
              className={BTN_DANGER}
            >
              <Trash2 className="h-3 w-3" />
              <span>削除</span>
            </button>
          </div>
        )}
      </div>

      {/* Selected Layer Inspector */}
      {selectedLayer && (
        <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
          <span className="font-semibold text-[var(--text-primary)]">
            選択レイヤー設定（{selectedLayer.kind === "halftone" ? "網点トーン" : "集中線・流線"}）
          </span>

          {/* Rename */}
          <div className="flex items-center gap-1">
            <input
              type="text"
              data-testid="screentone-layer-name-input"
              aria-label="レイヤー名"
              aria-invalid={feedback?.source === "name" && feedback.tone === "error"}
              disabled={layerLocked}
              value={renameDraft}
              onChange={(ev) => setRenameDraft(ev.target.value)}
              onKeyDown={(ev) => {
                if (isImeComposingKeyEvent(ev) || ev.altKey) return;
                if (ev.key === "Enter") {
                  if (ev.repeat) {
                    ev.preventDefault();
                    return;
                  }
                  ev.preventDefault();
                  handleRenameCommit();
                }
              }}
              className={INPUT_BASE}
            />
            <button
              type="button"
              data-testid="screentone-layer-name-apply-btn"
              disabled={layerLocked}
              onKeyDown={guardActionKeyDown}
              onClick={handleRenameCommit}
              className={`${BTN_BASE} shrink-0`}
            >
              <span>変更</span>
            </button>
          </div>

          {/* Blend / Opacity / Color */}
          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-muted)]">ブレンド</span>
              <select
                data-testid="screentone-blend-select"
                disabled={layerLocked}
                value={selectedLayer.blendMode}
                onChange={(ev) =>
                  applyResult(
                    screentoneActions.updateLayer(
                      projectId,
                      selectedLayer.id,
                      (prev) => ({ ...prev, blendMode: ev.target.value as LayerBlendMode }),
                      { storage },
                    ),
                    "general",
                    true,
                  )
                }
                className={SELECT_BASE}
              >
                {BLEND_MODE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-0.5">
              <span className="text-[10px] text-[var(--text-muted)]">インク色</span>
              <select
                data-testid="screentone-color-select"
                disabled={layerLocked}
                value={selectedLayer.colorToken}
                onChange={(ev) =>
                  applyResult(
                    screentoneActions.updateLayer(
                      projectId,
                      selectedLayer.id,
                      (prev) => ({ ...prev, colorToken: ev.target.value as ToneColorToken }),
                      { storage },
                    ),
                    "general",
                    true,
                  )
                }
                className={SELECT_BASE}
              >
                {SCREENTONE_COLOR_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="flex flex-col gap-0.5">
            <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
              <span>不透明度</span>
              <span>{Math.round(selectedLayer.opacity * 100)}%</span>
            </span>
            <input
              type="range"
              data-testid="screentone-opacity-slider"
              className="st-range w-full"
              disabled={layerLocked}
              min={OPACITY_MIN}
              max={OPACITY_MAX}
              step={0.01}
              value={selectedLayer.opacity}
              onChange={(ev) =>
                applyResult(
                  screentoneActions.updateLayer(
                    projectId,
                    selectedLayer.id,
                    (prev) => ({
                      ...prev,
                      opacity: clampFinite(
                        Number(ev.target.value),
                        OPACITY_MIN,
                        OPACITY_MAX,
                        prev.opacity,
                      ),
                    }),
                    { storage },
                  ),
                  "general",
                  true,
                )
              }
            />
          </label>

          {/* Halftone controls */}
          {selectedLayer.kind === "halftone" ? (
            <div className="flex flex-col gap-1.5 pt-1">
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5">
                  <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                    <span>線数 (LPI)</span>
                    <span>{selectedLayer.halftone.lpi}</span>
                  </span>
                  <input
                    type="range"
                    data-testid="screentone-lpi-slider"
                    className="st-range w-full"
                    disabled={layerLocked}
                    min={LPI_MIN}
                    max={LPI_MAX}
                    step={1}
                    value={selectedLayer.halftone.lpi}
                    onChange={(ev) =>
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            halftone: {
                              ...prev.halftone,
                              lpi: clampIntFinite(Number(ev.target.value), LPI_MIN, LPI_MAX, 60),
                            },
                          }),
                          { storage },
                        ),
                        "general",
                        true,
                      )
                    }
                  />
                </label>

                <label className="flex flex-col gap-0.5">
                  <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                    <span>角度</span>
                    <span>{selectedLayer.halftone.angleDeg}°</span>
                  </span>
                  <input
                    type="range"
                    data-testid="screentone-angle-slider"
                    className="st-range w-full"
                    disabled={layerLocked}
                    min={HALFTONE_ANGLE_MIN}
                    max={HALFTONE_ANGLE_MAX}
                    step={1}
                    value={selectedLayer.halftone.angleDeg}
                    onChange={(ev) =>
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            halftone: {
                              ...prev.halftone,
                              angleDeg: clampFinite(
                                Number(ev.target.value),
                                HALFTONE_ANGLE_MIN,
                                HALFTONE_ANGLE_MAX,
                                45,
                              ),
                            },
                          }),
                          { storage },
                        ),
                        "general",
                        true,
                      )
                    }
                  />
                </label>
              </div>

              <div className="flex flex-wrap gap-1">
                {HALFTONE_SHAPE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`screentone-shape-${opt.id}`}
                    disabled={layerLocked}
                    aria-pressed={selectedLayer.halftone.shape === opt.id}
                    onKeyDown={guardActionKeyDown}
                    onClick={() =>
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            halftone: { ...prev.halftone, shape: opt.id as HalftoneShape },
                          }),
                          { storage },
                        ),
                        "general",
                        true,
                      )
                    }
                    className={selectedLayer.halftone.shape === opt.id ? BTN_ACTIVE : BTN_BASE}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <label className="flex flex-col gap-0.5">
                <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                  <span>濃度</span>
                  <span>{Math.round(selectedLayer.halftone.density * 100)}%</span>
                </span>
                <input
                  type="range"
                  data-testid="screentone-density-slider"
                  className="st-range w-full"
                  disabled={layerLocked}
                  min={DENSITY_MIN}
                  max={DENSITY_MAX}
                  step={0.01}
                  value={selectedLayer.halftone.density}
                  onChange={(ev) =>
                    applyResult(
                      screentoneActions.updateLayer(
                        projectId,
                        selectedLayer.id,
                        (prev) => ({
                          ...prev,
                          halftone: {
                            ...prev.halftone,
                            density: clampFinite(
                              Number(ev.target.value),
                              DENSITY_MIN,
                              DENSITY_MAX,
                              0.35,
                            ),
                          },
                        }),
                        { storage },
                      ),
                      "general",
                      true,
                    )
                  }
                />
              </label>

              <div className="flex flex-wrap items-center gap-1">
                {GRADIENT_TYPE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`screentone-gradient-${opt.id}`}
                    disabled={layerLocked}
                    aria-pressed={selectedLayer.halftone.gradientType === opt.id}
                    onKeyDown={guardActionKeyDown}
                    onClick={() =>
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            halftone: {
                              ...prev.halftone,
                              gradientType: opt.id as HalftoneGradientType,
                            },
                          }),
                          { storage },
                        ),
                        "general",
                        true,
                      )
                    }
                    className={
                      selectedLayer.halftone.gradientType === opt.id ? BTN_ACTIVE : BTN_BASE
                    }
                  >
                    {opt.label}
                  </button>
                ))}
                <button
                  type="button"
                  data-testid="screentone-invert-toggle"
                  disabled={layerLocked}
                  aria-pressed={selectedLayer.halftone.invert}
                  onKeyDown={guardActionKeyDown}
                  onClick={() =>
                    applyResult(
                      screentoneActions.updateLayer(
                        projectId,
                        selectedLayer.id,
                        (prev) => ({
                          ...prev,
                          halftone: { ...prev.halftone, invert: !prev.halftone.invert },
                        }),
                        { storage },
                      ),
                      "general",
                      true,
                    )
                  }
                  className={selectedLayer.halftone.invert ? BTN_ACTIVE : BTN_BASE}
                >
                  反転
                </button>
              </div>

              {selectedLayer.halftone.gradientType !== "none" && (
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="flex flex-col gap-0.5">
                    <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                      <span>開始</span>
                      <span>{Math.round(selectedLayer.halftone.gradientStart * 100)}%</span>
                    </span>
                    <input
                      type="range"
                      data-testid="screentone-grad-start-slider"
                      className="st-range w-full"
                      disabled={layerLocked}
                      min={0}
                      max={1}
                      step={0.01}
                      value={selectedLayer.halftone.gradientStart}
                      onChange={(ev) =>
                        applyResult(
                          screentoneActions.updateLayer(
                            projectId,
                            selectedLayer.id,
                            (prev) => ({
                              ...prev,
                              halftone: {
                                ...prev.halftone,
                                gradientStart: clampFinite(Number(ev.target.value), 0, 1, 0.85),
                              },
                            }),
                            { storage },
                          ),
                          "general",
                          true,
                        )
                      }
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                      <span>終了</span>
                      <span>{Math.round(selectedLayer.halftone.gradientEnd * 100)}%</span>
                    </span>
                    <input
                      type="range"
                      data-testid="screentone-grad-end-slider"
                      className="st-range w-full"
                      disabled={layerLocked}
                      min={0}
                      max={1}
                      step={0.01}
                      value={selectedLayer.halftone.gradientEnd}
                      onChange={(ev) =>
                        applyResult(
                          screentoneActions.updateLayer(
                            projectId,
                            selectedLayer.id,
                            (prev) => ({
                              ...prev,
                              halftone: {
                                ...prev.halftone,
                                gradientEnd: clampFinite(Number(ev.target.value), 0, 1, 0.05),
                              },
                            }),
                            { storage },
                          ),
                          "general",
                          true,
                        )
                      }
                    />
                  </label>
                  {selectedLayer.halftone.gradientType === "linear" && (
                    <label className="col-span-2 flex flex-col gap-0.5">
                      <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                        <span>グラデ方向</span>
                        <span>{selectedLayer.halftone.gradientAngleDeg}°</span>
                      </span>
                      <input
                        type="range"
                        data-testid="screentone-grad-angle-slider"
                        className="st-range w-full"
                        disabled={layerLocked}
                        min={GRAD_ANGLE_MIN}
                        max={GRAD_ANGLE_MAX}
                        step={1}
                        value={selectedLayer.halftone.gradientAngleDeg}
                        onChange={(ev) =>
                          applyResult(
                            screentoneActions.updateLayer(
                              projectId,
                              selectedLayer.id,
                              (prev) => ({
                                ...prev,
                                halftone: {
                                  ...prev.halftone,
                                  gradientAngleDeg: clampFinite(
                                    Number(ev.target.value),
                                    GRAD_ANGLE_MIN,
                                    GRAD_ANGLE_MAX,
                                    90,
                                  ),
                                },
                              }),
                              { storage },
                            ),
                            "general",
                            true,
                          )
                        }
                      />
                    </label>
                  )}
                </div>
              )}
            </div>
          ) : (
            /* Speedline controls */
            <div className="flex flex-col gap-1.5 pt-1">
              <div className="grid grid-cols-3 gap-1">
                {SPEEDLINE_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`screentone-speed-mode-${opt.id}`}
                    disabled={layerLocked}
                    aria-pressed={selectedLayer.speedline.mode === opt.id}
                    onKeyDown={guardActionKeyDown}
                    onClick={() =>
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            speedline: { ...prev.speedline, mode: opt.id as SpeedlineMode },
                          }),
                          { storage },
                        ),
                        "general",
                        true,
                      )
                    }
                    className={selectedLayer.speedline.mode === opt.id ? BTN_ACTIVE : BTN_BASE}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-[36px_1fr_1fr] items-center gap-1">
                <span className="text-[10px] text-[var(--text-muted)]">中心</span>
                <input
                  type="number"
                  data-testid="screentone-center-x-input"
                  aria-label="効果線中心 X座標"
                  disabled={layerLocked}
                  min={CENTER_MIN}
                  max={CENTER_MAX}
                  step={0.05}
                  value={selectedLayer.speedline.center.x}
                  onKeyDown={guardInputKeyDown}
                  onChange={(ev) => {
                    const v = Number(ev.target.value);
                    if (!Number.isFinite(v)) return;
                    applyResult(
                      screentoneActions.updateLayer(
                        projectId,
                        selectedLayer.id,
                        (prev) => ({
                          ...prev,
                          speedline: {
                            ...prev.speedline,
                            center: {
                              ...prev.speedline.center,
                              x: clampFinite(v, CENTER_MIN, CENTER_MAX, 0.5),
                            },
                          },
                        }),
                        { storage },
                      ),
                      "general",
                      true,
                    );
                  }}
                  className={INPUT_BASE}
                />
                <input
                  type="number"
                  data-testid="screentone-center-y-input"
                  aria-label="効果線中心 Y座標"
                  disabled={layerLocked}
                  min={CENTER_MIN}
                  max={CENTER_MAX}
                  step={0.05}
                  value={selectedLayer.speedline.center.y}
                  onKeyDown={guardInputKeyDown}
                  onChange={(ev) => {
                    const v = Number(ev.target.value);
                    if (!Number.isFinite(v)) return;
                    applyResult(
                      screentoneActions.updateLayer(
                        projectId,
                        selectedLayer.id,
                        (prev) => ({
                          ...prev,
                          speedline: {
                            ...prev.speedline,
                            center: {
                              ...prev.speedline.center,
                              y: clampFinite(v, CENTER_MIN, CENTER_MAX, 0.5),
                            },
                          },
                        }),
                        { storage },
                      ),
                      "general",
                      true,
                    );
                  }}
                  className={INPUT_BASE}
                />
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5">
                  <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                    <span>余白 Rx</span>
                    <span>{selectedLayer.speedline.ellipseRx.toFixed(2)}</span>
                  </span>
                  <input
                    type="range"
                    data-testid="screentone-ellipse-rx-slider"
                    className="st-range w-full"
                    disabled={layerLocked}
                    min={ELLIPSE_R_MIN}
                    max={ELLIPSE_R_MAX}
                    step={0.01}
                    value={selectedLayer.speedline.ellipseRx}
                    onChange={(ev) =>
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            speedline: {
                              ...prev.speedline,
                              ellipseRx: clampFinite(
                                Number(ev.target.value),
                                ELLIPSE_R_MIN,
                                ELLIPSE_R_MAX,
                                0.24,
                              ),
                            },
                          }),
                          { storage },
                        ),
                        "general",
                        true,
                      )
                    }
                  />
                </label>

                <label className="flex flex-col gap-0.5">
                  <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                    <span>余白 Ry</span>
                    <span>{selectedLayer.speedline.ellipseRy.toFixed(2)}</span>
                  </span>
                  <input
                    type="range"
                    data-testid="screentone-ellipse-ry-slider"
                    className="st-range w-full"
                    disabled={layerLocked}
                    min={ELLIPSE_R_MIN}
                    max={ELLIPSE_R_MAX}
                    step={0.01}
                    value={selectedLayer.speedline.ellipseRy}
                    onChange={(ev) =>
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            speedline: {
                              ...prev.speedline,
                              ellipseRy: clampFinite(
                                Number(ev.target.value),
                                ELLIPSE_R_MIN,
                                ELLIPSE_R_MAX,
                                0.28,
                              ),
                            },
                          }),
                          { storage },
                        ),
                        "general",
                        true,
                      )
                    }
                  />
                </label>

                <label className="flex flex-col gap-0.5">
                  <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                    <span>本数</span>
                    <span>{selectedLayer.speedline.lineCount}</span>
                  </span>
                  <input
                    type="range"
                    data-testid="screentone-line-count-slider"
                    className="st-range w-full"
                    disabled={layerLocked}
                    min={LINE_COUNT_MIN}
                    max={LINE_COUNT_MAX}
                    step={1}
                    value={selectedLayer.speedline.lineCount}
                    onChange={(ev) =>
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            speedline: {
                              ...prev.speedline,
                              lineCount: clampIntFinite(
                                Number(ev.target.value),
                                LINE_COUNT_MIN,
                                LINE_COUNT_MAX,
                                96,
                              ),
                            },
                          }),
                          { storage },
                        ),
                        "general",
                        true,
                      )
                    }
                  />
                </label>

                <label className="flex flex-col gap-0.5">
                  <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                    <span>線幅</span>
                    <span>{selectedLayer.speedline.lineWidth.toFixed(1)}px</span>
                  </span>
                  <input
                    type="range"
                    data-testid="screentone-line-width-slider"
                    className="st-range w-full"
                    disabled={layerLocked}
                    min={LINE_WIDTH_MIN}
                    max={LINE_WIDTH_MAX}
                    step={0.5}
                    value={selectedLayer.speedline.lineWidth}
                    onChange={(ev) =>
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            speedline: {
                              ...prev.speedline,
                              lineWidth: clampFinite(
                                Number(ev.target.value),
                                LINE_WIDTH_MIN,
                                LINE_WIDTH_MAX,
                                4.0,
                              ),
                            },
                          }),
                          { storage },
                        ),
                        "general",
                        true,
                      )
                    }
                  />
                </label>

                <label className="flex flex-col gap-0.5">
                  <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                    <span>入り抜き</span>
                    <span>{Math.round(selectedLayer.speedline.taper * 100)}%</span>
                  </span>
                  <input
                    type="range"
                    data-testid="screentone-taper-slider"
                    className="st-range w-full"
                    disabled={layerLocked}
                    min={TAPER_MIN}
                    max={TAPER_MAX}
                    step={0.01}
                    value={selectedLayer.speedline.taper}
                    onChange={(ev) =>
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            speedline: {
                              ...prev.speedline,
                              taper: clampFinite(
                                Number(ev.target.value),
                                TAPER_MIN,
                                TAPER_MAX,
                                0.85,
                              ),
                            },
                          }),
                          { storage },
                        ),
                        "general",
                        true,
                      )
                    }
                  />
                </label>

                <label className="flex flex-col gap-0.5">
                  <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                    <span>ばらつき</span>
                    <span>{Math.round(selectedLayer.speedline.jitter * 100)}%</span>
                  </span>
                  <input
                    type="range"
                    data-testid="screentone-jitter-slider"
                    className="st-range w-full"
                    disabled={layerLocked}
                    min={JITTER_MIN}
                    max={JITTER_MAX}
                    step={0.01}
                    value={selectedLayer.speedline.jitter}
                    onChange={(ev) =>
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            speedline: {
                              ...prev.speedline,
                              jitter: clampFinite(
                                Number(ev.target.value),
                                JITTER_MIN,
                                JITTER_MAX,
                                0.35,
                              ),
                            },
                          }),
                          { storage },
                        ),
                        "general",
                        true,
                      )
                    }
                  />
                </label>
              </div>

              <div className="grid grid-cols-[1fr_76px] items-end gap-1.5">
                <label className="flex flex-col gap-0.5">
                  <span className="flex justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                    <span>基準角</span>
                    <span>{selectedLayer.speedline.angleDeg}°</span>
                  </span>
                  <input
                    type="range"
                    data-testid="screentone-speed-angle-slider"
                    className="st-range w-full"
                    disabled={layerLocked}
                    min={GRAD_ANGLE_MIN}
                    max={GRAD_ANGLE_MAX}
                    step={1}
                    value={selectedLayer.speedline.angleDeg}
                    onChange={(ev) =>
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            speedline: {
                              ...prev.speedline,
                              angleDeg: clampFinite(
                                Number(ev.target.value),
                                GRAD_ANGLE_MIN,
                                GRAD_ANGLE_MAX,
                                18,
                              ),
                            },
                          }),
                          { storage },
                        ),
                        "general",
                        true,
                      )
                    }
                  />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-[var(--text-muted)]">シード</span>
                  <input
                    type="number"
                    data-testid="screentone-seed-input"
                    aria-label="乱数シード"
                    disabled={layerLocked}
                    min={SEED_MIN}
                    max={SEED_MAX}
                    step={1}
                    value={selectedLayer.speedline.seed}
                    onKeyDown={guardInputKeyDown}
                    onChange={(ev) => {
                      const v = Number(ev.target.value);
                      if (!Number.isFinite(v)) return;
                      applyResult(
                        screentoneActions.updateLayer(
                          projectId,
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            speedline: {
                              ...prev.speedline,
                              seed: clampIntFinite(v, SEED_MIN, SEED_MAX, DEFAULT_SEED),
                            },
                          }),
                          { storage },
                        ),
                        "general",
                        true,
                      );
                    }}
                    className={INPUT_BASE}
                  />
                </label>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Share / Export / Import Drawer */}
      {shareOpen && !isLocked && (
        <div
          data-testid="screentone-share-drawer"
          className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-2"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[var(--text-primary)]">書き出し・JSON読込</span>
            <button
              type="button"
              data-testid="screentone-share-close-btn"
              aria-label="共有欄を閉じる"
              onKeyDown={guardActionKeyDown}
              onClick={() => setShareOpen(false)}
              className={BTN_BASE}
            >
              <X className="h-3 w-3" />
            </button>
          </div>

          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              data-testid="screentone-export-json-btn"
              disabled={isLocked}
              onKeyDown={guardActionKeyDown}
              onClick={() =>
                triggerDownload(
                  exportSharePackJson(data),
                  "screentone-pack.json",
                  "application/json;charset=utf-8",
                )
              }
              className={BTN_BASE}
            >
              <FileJson className="h-3 w-3" />
              <span>JSON</span>
            </button>
            <button
              type="button"
              data-testid="screentone-export-svg-btn"
              disabled={isLocked}
              onKeyDown={guardActionKeyDown}
              onClick={() =>
                triggerDownload(
                  exportCompositeSvg(data, canvasWidth, canvasHeight),
                  "screentone-overlay.svg",
                  "image/svg+xml;charset=utf-8",
                )
              }
              className={BTN_BASE}
            >
              <Download className="h-3 w-3" />
              <span>SVG</span>
            </button>
            <button
              type="button"
              data-testid="screentone-export-css-btn"
              disabled={isLocked}
              onKeyDown={guardActionKeyDown}
              onClick={() =>
                triggerDownload(
                  exportCssSnippet(data),
                  "screentone-styles.css",
                  "text/css;charset=utf-8",
                )
              }
              className={BTN_BASE}
            >
              <Download className="h-3 w-3" />
              <span>CSS</span>
            </button>
          </div>

          <div className="flex items-center gap-1">
            <input
              ref={fileInputRef}
              type="file"
              data-testid="screentone-import-file-input"
              accept=".json,application/json"
              className="hidden"
              onChange={handleImportFile}
            />
            <button
              type="button"
              data-testid="screentone-import-file-btn"
              disabled={studioLocked}
              onKeyDown={guardActionKeyDown}
              onClick={() => fileInputRef.current?.click()}
              className={BTN_BASE}
            >
              <Upload className="h-3 w-3" />
              <span>JSONファイル読込</span>
            </button>
          </div>

          <textarea
            data-testid="screentone-import-textarea"
            disabled={studioLocked}
            aria-invalid={feedback?.source === "share" && feedback.tone === "error"}
            rows={3}
            placeholder="共有JSONを貼り付け（最大 1 MiB / 深さ16 / 重複・汚染キー拒否）"
            value={importText}
            onChange={(ev) => setImportText(ev.target.value)}
            onKeyDown={(ev) => {
              if (isImeComposingKeyEvent(ev) || ev.repeat || ev.altKey) return;
            }}
            className={`${INPUT_BASE} resize-y font-mono`}
          />

          <button
            type="button"
            data-testid="screentone-import-apply-btn"
            disabled={studioLocked || importText.trim().length === 0}
            onKeyDown={guardActionKeyDown}
            onClick={handleImportJson}
            className={BTN_ACTIVE}
          >
            検証して適用
          </button>
        </div>
      )}

      {/* In-app Delete Confirmation Modal (LIFO Escape top-most) */}
      {confirmTargetLayer && !isLocked && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="レイヤー削除の確認"
          data-testid="screentone-delete-confirm-modal"
          className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] p-2 text-[var(--btn-danger-fg)]"
        >
          <span className="font-semibold">「{confirmTargetLayer.name}」を削除しますか？</span>
          <div className="flex items-center justify-end gap-1">
            <button
              type="button"
              data-testid="screentone-delete-cancel-btn"
              onKeyDown={guardActionKeyDown}
              onClick={() => setConfirmDeleteId(null)}
              className={BTN_BASE}
            >
              キャンセル
            </button>
            <button
              type="button"
              data-testid="screentone-delete-confirm-btn"
              onKeyDown={guardActionKeyDown}
              onClick={() => {
                const targetId = confirmTargetLayer.id;
                setConfirmDeleteId(null);
                applyResult(
                  screentoneActions.removeLayer(projectId, targetId, storage),
                  "general",
                  false,
                );
              }}
              className={BTN_DANGER}
            >
              削除する
            </button>
          </div>
        </div>
      )}
      <PrintCmykPreflightStudioPanel
        projectId={projectId}
        disabled={disabled}
        storage={storage}
        blobRevokeGraceMs={blobRevokeGraceMs}
      />
    </div>
  );
}
