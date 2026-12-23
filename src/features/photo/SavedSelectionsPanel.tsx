import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileJson,
  Layers,
  Pencil,
  Plus,
  Redo2,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import { photoProActions, usePhotoProState } from "./photoProStore";
import { setSelectionInverted, useSelectionInverted } from "./photoTransformHandles";
import {
  clampSavedSelectionFeatherPx,
  clampSavedSelectionMorphPx,
  computeEffectiveChannelAlpha,
  evaluateChannelOperation,
  exportSavedSelectionsPackJson,
  renderAlphaThumbnailData,
  SAVED_SELECTION_FEATHER_MAX,
  SAVED_SELECTION_FEATHER_MIN,
  SAVED_SELECTION_MORPH_MAX,
  SAVED_SELECTION_MORPH_MIN,
  type SavedSelectionChannel,
  type SavedSelectionDuplicateMode,
  SELECTION_COMBINE_MODE_LABELS,
  type SelectionCombineMode,
} from "./savedSelectionEngine";
import { savedSelectionActions, useSavedSelectionProjectState } from "./savedSelectionStore";

export interface SavedSelectionsPanelProps {
  readonly projectId: string | null;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly selectedLayerId: string | null;
  readonly selectedLayerName?: string | null;
  readonly disabled?: boolean;
  readonly defaultShareOpen?: boolean;
  readonly storage?: Storage | null;
}

type FeedbackState = {
  readonly tone: "ok" | "warn" | "error";
  readonly message: string;
  readonly source: "name" | "rename" | "share" | "general";
} | null;

const COMBINE_MODES: readonly SelectionCombineMode[] = ["replace", "add", "subtract", "intersect"];

const DUPLICATE_MODE_OPTIONS: readonly {
  readonly id: SavedSelectionDuplicateMode;
  readonly label: string;
}[] = [
  { id: "skip", label: "スキップ" },
  { id: "rename", label: "別名で追加" },
  { id: "overwrite", label: "上書き" },
];

const ICON_BTN_CLASS =
  "flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const ACTION_BTN_CLASS =
  "inline-flex min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const ACTIVE_BTN_CLASS =
  "inline-flex min-w-0 items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

function ChannelAlphaThumb({ channel }: { readonly channel: SavedSelectionChannel }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const w = 36;
  const h = 24;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext?.("2d");
    if (!ctx) return;
    const pixels = renderAlphaThumbnailData(channel, w, h);
    if (!pixels) return;
    if (typeof ImageData !== "undefined") {
      const imgData = new ImageData(new Uint8ClampedArray(pixels), w, h);
      ctx.putImageData(imgData, 0, 0);
    }
  }, [channel]);

  return (
    <canvas
      ref={canvasRef}
      width={w}
      height={h}
      data-testid={`saved-selection-thumb-${channel.id}`}
      data-coverage-pct={channel.coveragePct}
      aria-label={`${channel.name} のアルファサムネイル（面積率 ${channel.coveragePct}%）`}
      className="h-6 w-9 shrink-0 rounded-[2px] border border-[var(--border-default)]"
      style={{
        backgroundColor: "var(--checker-a)",
        backgroundImage:
          "linear-gradient(45deg, var(--checker-b) 25%, transparent 25%), linear-gradient(-45deg, var(--checker-b) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--checker-b) 75%), linear-gradient(-45deg, transparent 75%, var(--checker-b) 75%)",
        backgroundSize: "8px 8px",
        backgroundPosition: "0 0, 0 4px, 4px -4px, -4px 0",
      }}
    />
  );
}

/**
 * Photoshop「選択範囲を保存／選択範囲を読み込む／チャンネル」級のスタジオ UI。
 * 名前付き選択範囲（アルファチャンネル）の保存・4 種集合演算・加工・レイヤーマスク適用・
 * Undo/Redo・JSON 共有パックを提供する。
 */
export function SavedSelectionsPanel({
  projectId,
  canvasWidth,
  canvasHeight,
  selectedLayerId,
  selectedLayerName,
  disabled = false,
  defaultShareOpen = false,
  storage,
}: SavedSelectionsPanelProps) {
  const proState = usePhotoProState();
  const isSelectionInverted = useSelectionInverted(Boolean(proState.selection));
  const bucket = useSavedSelectionProjectState(projectId);
  const channels = bucket.channels;

  const saveInputId = useId();
  const renameInputId = useId();
  const featherInputId = useId();
  const morphInputId = useId();
  const shareTextId = useId();
  const feedbackId = useId();

  const [saveName, setSaveName] = useState("");
  const [combineMode, setCombineMode] = useState<SelectionCombineMode>("replace");
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [featherDraft, setFeatherDraft] = useState(0);
  const [morphDraft, setMorphDraft] = useState(0);
  const [shareOpen, setShareOpen] = useState(defaultShareOpen);
  const [duplicateMode, setDuplicateMode] = useState<SavedSelectionDuplicateMode>("skip");
  const [jsonText, setJsonText] = useState("");
  const [feedback, setFeedback] = useState<FeedbackState>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const opLockRef = useRef(false);
  const prevProjectIdRef = useRef<string | null>(projectId);
  const mountedRef = useRef(true);
  const fileReadGenRef = useRef(0);
  const projectIdRef = useRef<string | null>(projectId);
  const panelDisabledRef = useRef(false);

  const hasActiveSelection = Boolean(proState.selection || proState.pathSelectionMask);
  const panelDisabled = disabled || !projectId;
  projectIdRef.current = projectId;
  panelDisabledRef.current = panelDisabled;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fileReadGenRef.current += 1;
    };
  }, []);
  const activeChannel = useMemo(
    () => channels.find((ch) => ch.id === selectedChannelId) ?? channels[0] ?? null,
    [channels, selectedChannelId],
  );
  const activeLayerHasMask = Boolean(
    selectedLayerId && proState.layerSelectionMasks[selectedLayerId],
  );

  // Sync storage override only when the actual Storage reference changes (preserves Undo/Redo under StrictMode).
  useEffect(() => {
    if (storage !== undefined) {
      savedSelectionActions.syncStorageIfChanged(storage);
    }
  }, [storage]);

  // Clear project-scoped transient UI drafts whenever projectId changes.
  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      setSaveName("");
      setRenamingId(null);
      setRenameDraft("");
      setConfirmDeleteId(null);
      setSelectedChannelId(null);
      setFeedback(null);
      setJsonText("");
    }
  }, [projectId]);

  // Clear orphaned rename/delete UI state and feedback if disabled or target channel disappears.
  useEffect(() => {
    if (panelDisabled) {
      fileReadGenRef.current += 1;
      setRenamingId(null);
      setRenameDraft("");
      setConfirmDeleteId(null);
      setShareOpen(false);
      setFeedback(null);
      return;
    }
    if (renamingId && !channels.some((c) => c.id === renamingId)) {
      setRenamingId(null);
      setRenameDraft("");
    }
    if (confirmDeleteId && !channels.some((c) => c.id === confirmDeleteId)) {
      setConfirmDeleteId(null);
    }
  }, [panelDisabled, channels, renamingId, confirmDeleteId]);

  const closeTopTransientLayer = (): boolean => {
    if (renamingId !== null) {
      setRenamingId(null);
      setRenameDraft("");
      setFeedback((prev) => (prev?.source === "rename" ? null : prev));
      return true;
    }
    if (confirmDeleteId !== null) {
      setConfirmDeleteId(null);
      return true;
    }
    if (shareOpen) {
      setShareOpen(false);
      return true;
    }
    return false;
  };

  // LIFO Escape handler integrated cleanly with global studio modal stack.
  useEffect(() => {
    if (panelDisabled) return;
    if (renamingId === null && confirmDeleteId === null && !shareOpen) return;

    const unregisterModal = registerModalEscapeHandler(() => {
      if (renamingId !== null) {
        setRenamingId(null);
        setRenameDraft("");
        setFeedback((prev) => (prev?.source === "rename" ? null : prev));
        return;
      }
      if (confirmDeleteId !== null) {
        setConfirmDeleteId(null);
        return;
      }
      if (shareOpen) {
        setShareOpen(false);
      }
    });
    return () => {
      unregisterModal();
    };
  }, [panelDisabled, renamingId, confirmDeleteId, shareOpen]);

  const runWithOpLock = (fn: () => void) => {
    if (panelDisabled || opLockRef.current) return;
    opLockRef.current = true;
    try {
      fn();
    } finally {
      queueMicrotask(() => {
        opLockRef.current = false;
      });
    }
  };

  const handleSaveCurrentSelection = () => {
    runWithOpLock(() => {
      if (!projectId) return;
      if (!hasActiveSelection) {
        setFeedback({
          tone: "error",
          source: "name",
          message: "保存する選択範囲がありません。先に選択範囲を作成してください。",
        });
        return;
      }
      const res = savedSelectionActions.saveActiveSelection({
        projectId,
        name: saveName,
        selection: proState.selection,
        pathSelectionMask: proState.pathSelectionMask,
        inverted: isSelectionInverted,
        canvasWidth,
        canvasHeight,
        storage,
      });
      if (!res.ok) {
        setFeedback({
          tone: "error",
          source: "name",
          message: res.error ?? "選択範囲の保存に失敗しました。",
        });
        return;
      }
      setSaveName("");
      if (res.channel) setSelectedChannelId(res.channel.id);
      setFeedback({
        tone: "ok",
        source: "general",
        message: res.notice ?? "選択範囲を保存しました。",
      });
    });
  };

  const handleLoadChannel = (
    channel: SavedSelectionChannel,
    mode: SelectionCombineMode = combineMode,
  ) => {
    runWithOpLock(() => {
      const evalResult = evaluateChannelOperation(
        proState.selection,
        proState.pathSelectionMask,
        isSelectionInverted,
        channel,
        mode,
        canvasWidth,
        canvasHeight,
      );
      if (!evalResult) {
        setFeedback({
          tone: "error",
          source: "general",
          message: "チャンネルのマスクデータを評価できませんでした。",
        });
        return;
      }
      setSelectedChannelId(channel.id);
      if (evalResult.isEmpty) {
        setSelectionInverted(false);
        photoProActions.applySelectionWithMask(null, null);
        setFeedback({
          tone: "warn",
          source: "general",
          message: "選択範囲が空になりました。選択を解除しました。",
        });
        return;
      }
      setSelectionInverted(evalResult.inverted);
      photoProActions.applySelectionWithMask(evalResult.selection, evalResult.pathSelectionMask);
      setFeedback({
        tone: "ok",
        source: "general",
        message: `「${channel.name}」を${SELECTION_COMBINE_MODE_LABELS[mode]}で読み込みました（面積率 ${evalResult.coveragePct}%）。`,
      });
    });
  };

  const handleStartRename = (channel: SavedSelectionChannel) => {
    if (panelDisabled) return;
    setConfirmDeleteId(null);
    setRenamingId(channel.id);
    setRenameDraft(channel.name);
    setFeedback((prev) => (prev?.source === "rename" ? null : prev));
  };

  const handleCommitRename = () => {
    runWithOpLock(() => {
      if (!projectId || !renamingId) return;
      const res = savedSelectionActions.renameChannel(projectId, renamingId, renameDraft, storage);
      if (!res.ok) {
        setFeedback({
          tone: "error",
          source: "rename",
          message: res.error ?? "名前の変更に失敗しました。",
        });
        return;
      }
      setRenamingId(null);
      setRenameDraft("");
      setFeedback({
        tone: "ok",
        source: "general",
        message: res.notice ?? "名前を変更しました。",
      });
    });
  };

  const handleDuplicate = (channel: SavedSelectionChannel) => {
    runWithOpLock(() => {
      if (!projectId) return;
      const res = savedSelectionActions.duplicateChannel(projectId, channel.id, storage);
      if (!res.ok) {
        setFeedback({
          tone: "error",
          source: "general",
          message: res.error ?? "複製に失敗しました。",
        });
        return;
      }
      if (res.channel) setSelectedChannelId(res.channel.id);
      setFeedback({
        tone: "ok",
        source: "general",
        message: res.notice ?? "チャンネルを複製しました。",
      });
    });
  };

  const handleDeleteConfirmed = (channelId: string) => {
    runWithOpLock(() => {
      if (!projectId) return;
      const res = savedSelectionActions.deleteChannel(projectId, channelId, storage);
      setConfirmDeleteId(null);
      if (!res.ok) {
        setFeedback({
          tone: "error",
          source: "general",
          message: res.error ?? "削除に失敗しました。",
        });
        return;
      }
      if (selectedChannelId === channelId) {
        setSelectedChannelId(null);
      }
      setFeedback({
        tone: "ok",
        source: "general",
        message: res.notice ?? "チャンネルを削除しました。",
      });
    });
  };

  const handleToggleFavorite = (channel: SavedSelectionChannel) => {
    runWithOpLock(() => {
      if (!projectId) return;
      const res = savedSelectionActions.toggleFavorite(projectId, channel.id, storage);
      if (!res.ok) {
        setFeedback({
          tone: "error",
          source: "general",
          message: res.error ?? "お気に入り更新に失敗しました。",
        });
      }
    });
  };

  const handleMove = (channel: SavedSelectionChannel, direction: "up" | "down") => {
    runWithOpLock(() => {
      if (!projectId) return;
      const res = savedSelectionActions.moveChannel(projectId, channel.id, direction, storage);
      if (!res.ok) {
        setFeedback({
          tone: "error",
          source: "general",
          message: res.error ?? "並び替えに失敗しました。",
        });
      }
    });
  };

  const handleTransform = (kind: "invert" | "feather" | "expand_contract", value = 0) => {
    runWithOpLock(() => {
      if (!projectId || !activeChannel) return;
      const res = savedSelectionActions.transformChannel(
        projectId,
        activeChannel.id,
        kind,
        value,
        storage,
      );
      if (!res.ok) {
        setFeedback({
          tone: "error",
          source: "general",
          message: res.error ?? "加工に失敗しました。",
        });
        return;
      }
      setFeedback({
        tone: res.channel && res.channel.coveragePct === 0 ? "warn" : "ok",
        source: "general",
        message: res.notice ?? "加工を適用しました。",
      });
    });
  };

  const handleApplyToLayerMask = () => {
    runWithOpLock(() => {
      if (!activeChannel || !selectedLayerId) {
        setFeedback({
          tone: "error",
          source: "general",
          message: "マスク適用先のレイヤーとチャンネルを選択してください。",
        });
        return;
      }
      const effective = computeEffectiveChannelAlpha(activeChannel, canvasWidth, canvasHeight);
      if (!effective) {
        setFeedback({
          tone: "error",
          source: "general",
          message: "マスクデータを生成できませんでした。",
        });
        return;
      }
      photoProActions.setLayerSelectionMask(selectedLayerId, {
        width: canvasWidth,
        height: canvasHeight,
        alphaMask: effective,
        sourceChannelId: activeChannel.id,
        sourceChannelName: activeChannel.name,
      });
      setFeedback({
        tone: "ok",
        source: "general",
        message: `「${activeChannel.name}」を${selectedLayerName ? `レイヤー「${selectedLayerName}」` : "選択レイヤー"}のマスクへ適用しました。`,
      });
    });
  };

  const handleClearLayerMask = () => {
    runWithOpLock(() => {
      if (!selectedLayerId) return;
      photoProActions.clearLayerSelectionMask(selectedLayerId);
      setFeedback({
        tone: "ok",
        source: "general",
        message: "選択レイヤーの保存マスクを解除しました。",
      });
    });
  };

  const handleUndo = () => {
    runWithOpLock(() => {
      if (!projectId) return;
      const res = savedSelectionActions.undo(projectId, storage);
      if (!res.ok) {
        setFeedback({ tone: "error", source: "general", message: res.error ?? "元に戻せません。" });
      } else if (res.notice) {
        setFeedback({ tone: "ok", source: "general", message: res.notice });
      }
    });
  };

  const handleRedo = () => {
    runWithOpLock(() => {
      if (!projectId) return;
      const res = savedSelectionActions.redo(projectId, storage);
      if (!res.ok) {
        setFeedback({ tone: "error", source: "general", message: res.error ?? "やり直せません。" });
      } else if (res.notice) {
        setFeedback({ tone: "ok", source: "general", message: res.notice });
      }
    });
  };

  const handleExportJson = () => {
    runWithOpLock(() => {
      const res = exportSavedSelectionsPackJson(channels);
      if (!res.ok || !res.json) {
        setFeedback({
          tone: "error",
          source: "share",
          message: res.error ?? "JSON の書き出しに失敗しました。",
        });
        return;
      }
      setJsonText(res.json);
      setFeedback({
        tone: "ok",
        source: "general",
        message: `${res.count} 件のチャンネルを JSON へ書き出しました。`,
      });
    });
  };

  const handleCopyJson = async () => {
    if (panelDisabled || !jsonText.trim()) return;
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      setFeedback({
        tone: "error",
        source: "share",
        message: "クリップボードへアクセスできないため、JSON テキストを手動でコピーしてください。",
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(jsonText);
      setFeedback({
        tone: "ok",
        source: "general",
        message: "JSON をクリップボードへコピーしました。",
      });
    } catch {
      setFeedback({
        tone: "error",
        source: "share",
        message: "クリップボードへのコピーに失敗しました。",
      });
    }
  };

  const handleDownloadJson = () => {
    if (panelDisabled) return;
    const content = jsonText.trim()
      ? jsonText
      : (() => {
          const exported = exportSavedSelectionsPackJson(channels);
          return exported.ok && exported.json ? exported.json : "";
        })();
    if (!content) {
      setFeedback({
        tone: "error",
        source: "share",
        message: "保存する JSON データがありません。",
      });
      return;
    }
    if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      setFeedback({
        tone: "error",
        source: "share",
        message: "この環境ではファイル保存に対応していません。",
      });
      return;
    }
    const blob = new Blob([content], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = `saved-selections-${projectId ?? "project"}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setFeedback({
        tone: "ok",
        source: "general",
        message: "JSON パックのダウンロードを開始しました。",
      });
    } catch {
      setFeedback({
        tone: "error",
        source: "share",
        message: "JSON ファイルの保存に失敗しました。",
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const handleImportJson = (rawInput?: string) => {
    runWithOpLock(() => {
      if (!projectId) return;
      const sourceText = rawInput ?? jsonText;
      const res = savedSelectionActions.importPack(projectId, sourceText, duplicateMode, storage);
      if (!res.ok) {
        setFeedback({
          tone: "error",
          source: "share",
          message: res.error ?? "JSON の読み込みに失敗しました。",
        });
        return;
      }
      setFeedback({
        tone: res.rejected > 0 ? "warn" : "ok",
        source: "general",
        message: `読み込み完了: 追加 ${res.added} / 上書き ${res.overwritten} / 別名 ${res.renamed} / スキップ ${res.skipped}${res.rejected > 0 ? ` / 拒否 ${res.rejected}` : ""}`,
      });
    });
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 1_048_576) {
      setFeedback({
        tone: "error",
        source: "share",
        message: "ファイルサイズが上限（1 MiB）を超えています。",
      });
      return;
    }
    const gen = fileReadGenRef.current + 1;
    fileReadGenRef.current = gen;
    const targetProjectId = projectId;
    const reader = new FileReader();
    reader.onload = () => {
      if (
        !mountedRef.current ||
        fileReadGenRef.current !== gen ||
        panelDisabledRef.current ||
        projectIdRef.current !== targetProjectId
      ) {
        return;
      }
      const text = typeof reader.result === "string" ? reader.result : "";
      setJsonText(text);
      handleImportJson(text);
    };
    reader.onerror = () => {
      if (!mountedRef.current || fileReadGenRef.current !== gen || panelDisabledRef.current) {
        return;
      }
      setFeedback({
        tone: "error",
        source: "share",
        message: "ファイルの読み取りに失敗しました。",
      });
    };
    reader.readAsText(file, "utf-8");
  };

  const handleSaveInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingKeyEvent(event) || event.repeat) return;
    if (event.key === "Enter") {
      event.preventDefault();
      handleSaveCurrentSelection();
    }
  };

  const handleRenameInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingKeyEvent(event) || event.repeat) return;
    if (event.key === "Enter") {
      event.preventDefault();
      handleCommitRename();
    }
  };

  const feedbackClass =
    feedback?.tone === "error"
      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
      : feedback?.tone === "warn"
        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";

  const isNameInvalid = feedback?.tone === "error" && feedback.source === "name";
  const isRenameInvalid = feedback?.tone === "error" && feedback.source === "rename";
  const isShareInvalid = feedback?.tone === "error" && feedback.source === "share";

  const handlePanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (panelDisabled || event.key !== "Escape" || event.repeat) return;
    if (event.defaultPrevented || isImeComposingKeyEvent(event)) return;
    if (closeTopTransientLayer()) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  return (
    <section
      aria-label="保存済み選択範囲"
      data-testid="saved-selections-panel"
      onKeyDown={handlePanelKeyDown}
      className="space-y-2.5 bg-[var(--bg-panel)] p-2.5 text-[var(--text-primary)]"
    >
      {/* Active selection readout & Undo/Redo */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="min-w-0 text-[10px] text-[var(--text-secondary)]">
          {hasActiveSelection ? (
            <span className="break-words tabular-nums">
              現在選択:{" "}
              {proState.selection
                ? `${Math.round(proState.selection.width)}×${Math.round(proState.selection.height)}px`
                : "パスマスク"}
              {isSelectionInverted ? " / 反転" : ""}
              {proState.selection && proState.selection.featherPx > 0
                ? ` / ぼかし ${proState.selection.featherPx}px`
                : ""}
            </span>
          ) : (
            <span>現在選択なし（読み込みで呼び出し可）</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="saved-selection-undo-btn"
            disabled={panelDisabled || bucket.past.length === 0}
            onClick={handleUndo}
            title="保存済み選択範囲の操作を元に戻す"
            aria-label="元に戻す"
            className={ICON_BTN_CLASS}
          >
            <Undo2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            data-testid="saved-selection-redo-btn"
            disabled={panelDisabled || bucket.future.length === 0}
            onClick={handleRedo}
            title="保存済み選択範囲の操作をやり直す"
            aria-label="やり直す"
            className={ICON_BTN_CLASS}
          >
            <Redo2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Save active selection form */}
      <div className="space-y-1">
        <label
          htmlFor={saveInputId}
          className="block text-[10px] font-medium text-[var(--text-secondary)]"
        >
          現在の選択範囲を名前付き保存
        </label>
        <div className="flex flex-wrap items-stretch gap-1.5">
          <input
            id={saveInputId}
            type="text"
            value={saveName}
            disabled={panelDisabled}
            aria-invalid={isNameInvalid ? "true" : undefined}
            aria-describedby={isNameInvalid ? feedbackId : undefined}
            data-testid="saved-selection-save-input"
            placeholder="例: 商品輪郭"
            onChange={(e) => {
              setSaveName(e.target.value);
              if (feedback?.source === "name") setFeedback(null);
            }}
            onKeyDown={handleSaveInputKeyDown}
            className="min-w-[120px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
          />
          <button
            type="button"
            data-testid="saved-selection-save-btn"
            disabled={panelDisabled || !hasActiveSelection}
            onClick={handleSaveCurrentSelection}
            className={ACTIVE_BTN_CLASS}
          >
            <Plus className="h-3 w-3 shrink-0" />
            <span>保存</span>
          </button>
        </div>
      </div>

      {/* Combine mode selector */}
      <div className="space-y-1">
        <div className="text-[10px] font-medium text-[var(--text-secondary)]">
          読み込み時の集合演算
        </div>
        <fieldset className="grid grid-cols-4 gap-1 border-0 p-0" aria-label="集合演算モード">
          {COMBINE_MODES.map((mode) => {
            const active = combineMode === mode;
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={active}
                disabled={panelDisabled}
                data-testid={`saved-selection-mode-${mode}`}
                onClick={() => setCombineMode(mode)}
                className={active ? ACTIVE_BTN_CLASS : ACTION_BTN_CLASS}
              >
                {SELECTION_COMBINE_MODE_LABELS[mode]}
              </button>
            );
          })}
        </fieldset>
      </div>

      {/* Single feedback / alert banner */}
      {feedback && (
        <div
          id={feedbackId}
          role={feedback.tone === "error" ? "alert" : "status"}
          data-testid="saved-selection-feedback"
          className={`break-words rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${feedbackClass}`}
        >
          {feedback.message}
        </div>
      )}

      {/* Channel list */}
      <div className="space-y-1.5" data-testid="saved-selection-list">
        {channels.length === 0 ? (
          <div className="rounded-[2px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-3 text-center text-[10px] text-[var(--text-muted)]">
            保存済み選択範囲はまだありません。
          </div>
        ) : (
          channels.map((ch, idx) => {
            const isSelected = activeChannel?.id === ch.id;
            const isRenaming = renamingId === ch.id;
            const isConfirmDelete = confirmDeleteId === ch.id;

            return (
              <div
                key={ch.id}
                data-testid={`saved-selection-item-${ch.id}`}
                data-channel-name={ch.name}
                data-favorite={ch.favorite ? "true" : "false"}
                className={`space-y-1.5 rounded-[2px] border p-1.5 transition-colors ${
                  isSelected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                }`}
              >
                <div className="flex items-start gap-2">
                  <button
                    type="button"
                    disabled={panelDisabled}
                    onClick={() => setSelectedChannelId(ch.id)}
                    className="shrink-0 cursor-pointer rounded-[2px] focus:outline-none focus:ring-1 focus:ring-[var(--accent-focus)] disabled:cursor-not-allowed"
                    title="チャンネルを選択"
                  >
                    <ChannelAlphaThumb channel={ch} />
                  </button>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    {isRenaming ? (
                      <div className="flex flex-wrap items-center gap-1">
                        <input
                          id={renameInputId}
                          type="text"
                          value={renameDraft}
                          disabled={panelDisabled}
                          aria-label="新しいチャンネル名"
                          aria-invalid={isRenameInvalid ? "true" : undefined}
                          aria-describedby={isRenameInvalid ? feedbackId : undefined}
                          data-testid={`saved-selection-rename-input-${ch.id}`}
                          onChange={(e) => {
                            setRenameDraft(e.target.value);
                            if (feedback?.source === "rename") setFeedback(null);
                          }}
                          onKeyDown={handleRenameInputKeyDown}
                          className="min-w-[90px] flex-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={panelDisabled}
                          data-testid={`saved-selection-rename-commit-${ch.id}`}
                          onClick={handleCommitRename}
                          aria-label="名前を確定"
                          className={ICON_BTN_CLASS}
                        >
                          <Check className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={panelDisabled}
                          data-testid={`saved-selection-rename-cancel-${ch.id}`}
                          onClick={() => {
                            setRenamingId(null);
                            setRenameDraft("");
                            if (feedback?.source === "rename") setFeedback(null);
                          }}
                          aria-label="名前変更をキャンセル"
                          className={ICON_BTN_CLASS}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={panelDisabled}
                        onClick={() => setSelectedChannelId(ch.id)}
                        className="block w-full break-words text-left text-[11px] font-medium leading-tight text-[var(--text-primary)] disabled:cursor-not-allowed"
                      >
                        {ch.name}
                      </button>
                    )}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-[var(--text-muted)] tabular-nums">
                      <span>
                        {ch.width}×{ch.height}
                      </span>
                      <span>{ch.coveragePct}%</span>
                      {ch.inverted && <span className="text-[var(--tone-amber-fg)]">反転</span>}
                      {ch.featherPx > 0 && <span>ぼかし {ch.featherPx}px</span>}
                    </div>
                  </div>
                </div>

                {/* Row actions */}
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <button
                    type="button"
                    disabled={panelDisabled}
                    data-testid={`saved-selection-load-btn-${ch.id}`}
                    onClick={() => handleLoadChannel(ch)}
                    className={ACTION_BTN_CLASS}
                  >
                    <span>{SELECTION_COMBINE_MODE_LABELS[combineMode]}で読込</span>
                  </button>

                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      disabled={panelDisabled}
                      data-testid={`saved-selection-fav-btn-${ch.id}`}
                      aria-pressed={ch.favorite}
                      aria-label={ch.favorite ? "お気に入り解除" : "お気に入り固定"}
                      title={ch.favorite ? "お気に入り解除" : "お気に入り固定"}
                      onClick={() => handleToggleFavorite(ch)}
                      className={ICON_BTN_CLASS}
                    >
                      <Star
                        className={`h-3 w-3 ${ch.favorite ? "fill-current text-[var(--tone-amber-fg)]" : ""}`}
                      />
                    </button>
                    <button
                      type="button"
                      disabled={
                        panelDisabled || idx === 0 || channels[idx - 1]?.favorite !== ch.favorite
                      }
                      data-testid={`saved-selection-up-btn-${ch.id}`}
                      aria-label="上へ移動"
                      title="上へ移動"
                      onClick={() => handleMove(ch, "up")}
                      className={ICON_BTN_CLASS}
                    >
                      <ArrowUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={
                        panelDisabled ||
                        idx === channels.length - 1 ||
                        channels[idx + 1]?.favorite !== ch.favorite
                      }
                      data-testid={`saved-selection-down-btn-${ch.id}`}
                      aria-label="下へ移動"
                      title="下へ移動"
                      onClick={() => handleMove(ch, "down")}
                      className={ICON_BTN_CLASS}
                    >
                      <ArrowDown className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={panelDisabled}
                      data-testid={`saved-selection-rename-btn-${ch.id}`}
                      aria-label="名前を変更"
                      title="名前を変更"
                      onClick={() => handleStartRename(ch)}
                      className={ICON_BTN_CLASS}
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={panelDisabled}
                      data-testid={`saved-selection-dup-btn-${ch.id}`}
                      aria-label="複製"
                      title="複製"
                      onClick={() => handleDuplicate(ch)}
                      className={ICON_BTN_CLASS}
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                    {isConfirmDelete ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={panelDisabled}
                          data-testid={`saved-selection-delete-confirm-${ch.id}`}
                          onClick={() => handleDeleteConfirmed(ch.id)}
                          className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed"
                        >
                          削除確定
                        </button>
                        <button
                          type="button"
                          disabled={panelDisabled}
                          data-testid={`saved-selection-delete-cancel-${ch.id}`}
                          onClick={() => setConfirmDeleteId(null)}
                          className={ACTION_BTN_CLASS}
                        >
                          戻す
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={panelDisabled}
                        data-testid={`saved-selection-delete-btn-${ch.id}`}
                        aria-label="削除"
                        title="削除"
                        onClick={() => {
                          setRenamingId(null);
                          setConfirmDeleteId(ch.id);
                        }}
                        className={ICON_BTN_CLASS}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Selected channel transforms & layer mask integration */}
      <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
          <span className="font-medium text-[var(--text-secondary)]">
            {activeChannel ? `加工・適用: ${activeChannel.name}` : "加工・レイヤーマスク適用"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={panelDisabled || !activeChannel}
            data-testid="saved-selection-invert-btn"
            onClick={() => handleTransform("invert")}
            className={ACTION_BTN_CLASS}
          >
            反転
          </button>
          <button
            type="button"
            disabled={panelDisabled || !activeChannel || !selectedLayerId}
            data-testid="saved-selection-apply-mask-btn"
            onClick={handleApplyToLayerMask}
            title={
              selectedLayerId ? "選択中のレイヤーへ実効マスクを適用" : "レイヤーを選択してください"
            }
            className={ACTION_BTN_CLASS}
          >
            <Layers className="h-3 w-3 shrink-0" />
            <span>選択レイヤーへマスク適用</span>
          </button>
          {activeLayerHasMask && (
            <button
              type="button"
              disabled={panelDisabled || !selectedLayerId}
              data-testid="saved-selection-clear-mask-btn"
              onClick={handleClearLayerMask}
              className={ACTION_BTN_CLASS}
            >
              マスク解除
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            <label
              htmlFor={featherInputId}
              className="flex items-center justify-between text-[10px] text-[var(--text-secondary)] tabular-nums"
            >
              <span>ぼかし</span>
              <span>{featherDraft}px</span>
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id={featherInputId}
                type="range"
                min={SAVED_SELECTION_FEATHER_MIN}
                max={SAVED_SELECTION_FEATHER_MAX}
                step={1}
                value={featherDraft}
                disabled={panelDisabled || !activeChannel}
                data-testid="saved-selection-feather-input"
                onChange={(e) =>
                  setFeatherDraft(clampSavedSelectionFeatherPx(Number(e.target.value)))
                }
                className="st-range min-w-0 flex-1"
              />
              <button
                type="button"
                disabled={panelDisabled || !activeChannel}
                data-testid="saved-selection-feather-apply-btn"
                onClick={() => handleTransform("feather", featherDraft)}
                className={ACTION_BTN_CLASS}
              >
                適用
              </button>
            </div>
          </div>

          <div className="space-y-1">
            <label
              htmlFor={morphInputId}
              className="flex items-center justify-between text-[10px] text-[var(--text-secondary)] tabular-nums"
            >
              <span>拡張 / 縮小</span>
              <span>{morphDraft > 0 ? `+${morphDraft}` : morphDraft}px</span>
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id={morphInputId}
                type="range"
                min={SAVED_SELECTION_MORPH_MIN}
                max={SAVED_SELECTION_MORPH_MAX}
                step={1}
                value={morphDraft}
                disabled={panelDisabled || !activeChannel}
                data-testid="saved-selection-morph-input"
                onChange={(e) => setMorphDraft(clampSavedSelectionMorphPx(Number(e.target.value)))}
                className="st-range min-w-0 flex-1"
              />
              <button
                type="button"
                disabled={panelDisabled || !activeChannel}
                data-testid="saved-selection-morph-apply-btn"
                onClick={() => handleTransform("expand_contract", morphDraft)}
                className={ACTION_BTN_CLASS}
              >
                適用
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Collapsible JSON share pack */}
      <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <button
          type="button"
          data-testid="saved-selection-share-toggle"
          aria-expanded={shareOpen}
          disabled={panelDisabled}
          onClick={() => setShareOpen((v) => !v)}
          className="flex h-7 w-full items-center justify-between gap-1 px-2 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed"
        >
          <span className="flex items-center gap-1">
            {shareOpen ? (
              <ChevronDown className="h-3 w-3 shrink-0" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0" />
            )}
            <FileJson className="h-3 w-3 shrink-0" />
            <span>JSON 共有（書き出し・読み込み）</span>
          </span>
        </button>

        {shareOpen && (
          <div className="space-y-2 border-t border-[var(--border-subtle)] p-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={panelDisabled}
                data-testid="saved-selection-export-btn"
                onClick={handleExportJson}
                className={ACTION_BTN_CLASS}
              >
                <span>書き出し</span>
              </button>
              <button
                type="button"
                disabled={panelDisabled || !jsonText.trim()}
                data-testid="saved-selection-copy-btn"
                onClick={() => void handleCopyJson()}
                className={ACTION_BTN_CLASS}
              >
                <Copy className="h-3 w-3 shrink-0" />
                <span>コピー</span>
              </button>
              <button
                type="button"
                disabled={panelDisabled || (channels.length === 0 && !jsonText.trim())}
                data-testid="saved-selection-download-btn"
                onClick={handleDownloadJson}
                className={ACTION_BTN_CLASS}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>保存</span>
              </button>
              <button
                type="button"
                disabled={panelDisabled}
                data-testid="saved-selection-file-btn"
                onClick={() => fileInputRef.current?.click()}
                className={ACTION_BTN_CLASS}
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>読込</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                data-testid="saved-selection-file-input"
                onChange={handleFileChange}
                className="hidden"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1 text-[10px]">
              <span className="text-[var(--text-secondary)]">重複時:</span>
              {DUPLICATE_MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={duplicateMode === opt.id}
                  disabled={panelDisabled}
                  data-testid={`saved-selection-dup-policy-${opt.id}`}
                  onClick={() => setDuplicateMode(opt.id)}
                  className={duplicateMode === opt.id ? ACTIVE_BTN_CLASS : ACTION_BTN_CLASS}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="space-y-1">
              <label htmlFor={shareTextId} className="sr-only">
                保存済み選択範囲 JSON データ
              </label>
              <textarea
                id={shareTextId}
                rows={4}
                value={jsonText}
                disabled={panelDisabled}
                aria-invalid={isShareInvalid ? "true" : undefined}
                aria-describedby={isShareInvalid ? feedbackId : undefined}
                data-testid="saved-selection-import-textarea"
                placeholder='{"format":"shitateya-saved-selections","version":1,"channels":[...]}'
                onChange={(e) => {
                  setJsonText(e.target.value);
                  if (feedback?.source === "share") setFeedback(null);
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e) || e.repeat) return;
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    handleImportJson();
                  }
                }}
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed"
              />
              <button
                type="button"
                disabled={panelDisabled || !jsonText.trim()}
                data-testid="saved-selection-import-btn"
                onClick={() => handleImportJson()}
                className={ACTIVE_BTN_CLASS}
              >
                JSON を読み込む
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
