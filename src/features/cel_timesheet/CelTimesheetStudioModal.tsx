import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Download,
  ExternalLink,
  Film,
  Layers,
  Pause,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { blurFocusedTextEntryInModal } from "../../app/modalFocusGuards";
import {
  isImeComposingStudioKey,
  useStudioBackdropCloseGuard,
} from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import { saveXdtsSession } from "../timesheet/xdtsSession";
import {
  type CelExportFormat,
  type CelFilterStatus,
  type CelImportPolicy,
  type CelTimingRecipe,
  celRecipeToXdtsText,
  deleteCustomCelRecipe,
  exportCelSheetCsv,
  exportCelSheetJson,
  exportCelSheetMarkdown,
  extractCelRecipeLayers,
  filterCelRecipes,
  filterCelSheetLayers,
  getAllCelRecipes,
  importCelSheetPack,
  loadCustomCelRecipes,
  saveCustomCelRecipes,
  toggleFavoriteCelRecipe,
  upsertCustomCelRecipe,
} from "./celTimesheetExport";
import {
  celTimesheetActions,
  countCellUsages,
  resolveSourceFrameAtOutput,
  resolveVisibleCellAtFrame,
  useCelTimesheetState,
} from "./celTimesheetStore";
import { celTimesheetToXdts } from "./celXdtsBridge";

export interface CelTimesheetStudioModalProps {
  open: boolean;
  onClose: () => void;
}

const SPEED_OPTIONS = [0.5, 1.0, 1.5] as const;
const BLANK_OPTION = "__BLANK__";

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function triggerDownload(filename: string, text: string) {
  if (typeof document === "undefined" || typeof Blob === "undefined") return;
  const blob = new Blob([text], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CelTimesheetStudioModal({ open, onClose }: CelTimesheetStudioModalProps) {
  const sheet = useCelTimesheetState();
  const [mouthDraft, setMouthDraft] = useState("口A（修正版・笑顔）");
  const [feedback, setFeedback] = useState<{ tone: "ok" | "error"; message: string } | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);

  // Selected exposure state (default to first exposure in mouth layer if available)
  const [selected, setSelected] = useState<{ layerId: string; runId: string }>({
    layerId: "mouth",
    runId: "m_0",
  });
  const [editStart, setEditStart] = useState("1");
  const [editDuration, setEditDuration] = useState("3");
  const [editCellChoice, setEditCellChoice] = useState("0");
  const [editNewKey, setEditNewKey] = useState("");
  const [editNewLabel, setEditNewLabel] = useState("");
  const [editHold, setEditHold] = useState(false);

  const [pasteLayerId, setPasteLayerId] = useState("mouth");
  const [pasteStart, setPasteStart] = useState("16");

  // XDTS bridge state
  const [xdtsText, setXdtsText] = useState("");
  const [xdtsStatus, setXdtsStatus] = useState<{ tone: "ok" | "error"; message: string } | null>(
    null,
  );
  // Filter, timing recipes, and 3-format progress sheet share state
  const [filterQuery, setFilterQuery] = useState("");
  const [filterStatus, setFilterStatus] = useState<CelFilterStatus>("all");
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [customRecipes, setCustomRecipes] = useState<readonly CelTimingRecipe[]>(() =>
    loadCustomCelRecipes(),
  );
  const [recipeNameDraft, setRecipeNameDraft] = useState("");
  const [recipeNoteDraft, setRecipeNoteDraft] = useState("");
  const [recipeSearchQuery, setRecipeSearchQuery] = useState("");
  const [exportFormat, setExportFormat] = useState<CelExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<CelImportPolicy>("rename");
  const [shareText, setShareText] = useState("");
  const [toolsFeedback, setToolsFeedback] = useState<{
    readonly tone: "ok" | "warn" | "error";
    readonly message: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const backdropGuard = useStudioBackdropCloseGuard(open, onCloseRef);

  const selectedLayer =
    sheet.layers.find((l) => l.id === selected.layerId) ?? sheet.layers[0] ?? null;
  const selectedRun =
    selectedLayer?.exposures.find((r) => r.id === selected.runId) ??
    selectedLayer?.exposures[0] ??
    null;

  // Keep draft inputs synced when user clicks a different run or undo/redo shifts it
  const syncEditorFromRun = (layerId: string, runId: string) => {
    const layer = sheet.layers.find((l) => l.id === layerId);
    const run = layer?.exposures.find((r) => r.id === runId);
    if (!layer || !run) return;
    setSelected({ layerId, runId });
    setEditStart(String(run.startFrame + 1));
    setEditDuration(String(run.durationFrames));
    const cellEntries = Object.entries(layer.cellLabels);
    const cellIdx = run.cellKey === null ? -1 : cellEntries.findIndex(([k]) => k === run.cellKey);
    setEditCellChoice(cellIdx >= 0 ? String(cellIdx) : BLANK_OPTION);
    setEditNewKey("");
    setEditNewLabel("");
    setEditHold(run.hold);
    setPasteLayerId(layerId);
    setPasteStart(String(Math.min(sheet.totalFrames, run.startFrame + run.durationFrames + 1)));
    setFeedback(null);
  };

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      if (blurFocusedTextEntryInModal(modalRef.current)) return;
      onCloseRef.current();
    });
  }, [open]);

  // Capture-phase Undo/Redo shortcut handler (prevents app timeline double-undo)
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingStudioKey(event)) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "z") return;
      if (isEditableElement(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) {
        const res = celTimesheetActions.redo();
        if (!res.ok && res.error) setFeedback({ tone: "error", message: res.error });
        else setFeedback({ tone: "ok", message: "操作をやり直しました" });
      } else {
        const res = celTimesheetActions.undo();
        if (!res.ok && res.error) setFeedback({ tone: "error", message: res.error });
        else setFeedback({ tone: "ok", message: "直前の操作を元に戻しました" });
      }
    };
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [open]);

  // Playback loop (steps frames according to fps)
  useEffect(() => {
    if (!open || !isPlaying) return;
    const intervalMs = Math.max(16, Math.round(1000 / Math.max(1, sheet.fps)));
    const timer = window.setInterval(() => {
      const next = (sheet.currentFrame + 1) % sheet.totalFrames;
      celTimesheetActions.setCurrentFrame(next);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [open, isPlaying, sheet.fps, sheet.currentFrame, sheet.totalFrames]);

  useEffect(() => {
    if (!open) setIsPlaying(false);
  }, [open]);

  const filteredSheet = useMemo(
    () => filterCelSheetLayers(sheet.layers, filterQuery, filterStatus),
    [sheet.layers, filterQuery, filterStatus],
  );
  const allRecipes = useMemo(() => getAllCelRecipes(customRecipes), [customRecipes]);
  const filteredRecipes = useMemo(
    () => filterCelRecipes(allRecipes, recipeSearchQuery),
    [allRecipes, recipeSearchQuery],
  );

  if (!open) return null;

  const mouthLayer = sheet.layers.find((l) => l.id === "mouth");
  const mouthAUsages = mouthLayer ? countCellUsages(mouthLayer, "M_a") : 0;
  const resolvedSource = resolveSourceFrameAtOutput(
    sheet.currentFrame,
    sheet.speedFactor,
    sheet.totalFrames,
  );
  const secondsTotal = Math.round((sheet.totalFrames / Math.max(1, sheet.fps)) * 10) / 10;

  const handleStep = (delta: number) => {
    setIsPlaying(false);
    const next = (sheet.currentFrame + delta + sheet.totalFrames) % sheet.totalFrames;
    celTimesheetActions.setCurrentFrame(next);
  };

  const handleUndo = () => {
    const res = celTimesheetActions.undo();
    setFeedback(
      res.ok
        ? { tone: "ok", message: "直前の操作を元に戻しました" }
        : { tone: "error", message: res.error ?? "これ以上元に戻せません" },
    );
  };

  const handleRedo = () => {
    const res = celTimesheetActions.redo();
    setFeedback(
      res.ok
        ? { tone: "ok", message: "操作をやり直しました" }
        : { tone: "error", message: res.error ?? "やり直す操作がありません" },
    );
  };

  const handleApplyEdit = () => {
    if (!selectedLayer || !selectedRun) return;
    const parsedStart = Number.parseInt(editStart, 10) - 1;
    const parsedDur = Number.parseInt(editDuration, 10);
    const useNew = editNewKey.trim().length > 0;
    const cellEntries = Object.entries(selectedLayer.cellLabels);
    const selectedCellIdx =
      editCellChoice === BLANK_OPTION ? -1 : Number.parseInt(editCellChoice, 10);
    const chosenExistingKey =
      selectedCellIdx >= 0 && selectedCellIdx < cellEntries.length
        ? cellEntries[selectedCellIdx][0]
        : null;
    const cellKey = useNew ? editNewKey.trim() : chosenExistingKey;
    const res = celTimesheetActions.updateExposure(selectedLayer.id, selectedRun.id, {
      startFrame: Number.isNaN(parsedStart) ? -1 : parsedStart,
      durationFrames: Number.isNaN(parsedDur) ? 0 : parsedDur,
      cellKey,
      cellLabel: useNew ? editNewLabel.trim() || editNewKey.trim() : undefined,
      hold: editHold,
    });
    if (res.ok) {
      setEditNewKey("");
      setEditNewLabel("");
      setFeedback({ tone: "ok", message: "区間を更新しました" });
    } else {
      setFeedback({ tone: "error", message: res.error ?? "更新に失敗しました" });
    }
  };

  const handlePresetDuration = (duration: 1 | 2 | 3) => {
    if (!selectedLayer || !selectedRun) return;
    const res = celTimesheetActions.setExposureDurationPreset(
      selectedLayer.id,
      selectedRun.id,
      duration,
      false,
    );
    if (res.ok) {
      setEditDuration(String(duration));
      setEditHold(false);
      setFeedback({ tone: "ok", message: `${duration} コマ打ちに変更しました` });
    } else {
      setFeedback({ tone: "error", message: res.error ?? "尺を変更できませんでした" });
    }
  };

  const handleAddAfter = () => {
    if (!selectedLayer) return;
    const start = selectedRun
      ? selectedRun.startFrame + selectedRun.durationFrames
      : sheet.currentFrame;
    const duration = Math.max(1, Number.parseInt(editDuration, 10) || 2);
    const cellEntries = Object.entries(selectedLayer.cellLabels);
    const selectedCellIdx =
      editCellChoice === BLANK_OPTION ? -1 : Number.parseInt(editCellChoice, 10);
    const cellKey =
      selectedCellIdx >= 0 && selectedCellIdx < cellEntries.length
        ? cellEntries[selectedCellIdx][0]
        : null;
    const res = celTimesheetActions.addExposure(selectedLayer.id, {
      startFrame: start,
      durationFrames: duration,
      cellKey,
      hold: false,
    });
    if (res.ok && res.runId) {
      setSelected({ layerId: selectedLayer.id, runId: res.runId });
      setEditStart(String(start + 1));
      setEditDuration(String(duration));
      setEditHold(false);
      setPasteStart(String(Math.min(sheet.totalFrames, start + duration + 1)));
      setFeedback({ tone: "ok", message: "新しい区間を追加しました" });
    } else {
      setFeedback({ tone: "error", message: res.error ?? "区間を追加できませんでした" });
    }
  };

  const handleDuplicate = () => {
    if (!selectedLayer || !selectedRun) return;
    const res = celTimesheetActions.duplicateExposure(selectedLayer.id, selectedRun.id);
    if (res.ok && res.runId) {
      const nextStart = selectedRun.startFrame + selectedRun.durationFrames;
      setSelected({ layerId: selectedLayer.id, runId: res.runId });
      setEditStart(String(nextStart + 1));
      setEditDuration(String(selectedRun.durationFrames));
      setEditHold(selectedRun.hold);
      setFeedback({ tone: "ok", message: "区間を直後へ複製しました" });
    } else {
      setFeedback({ tone: "error", message: res.error ?? "複製できませんでした" });
    }
  };

  const handleDelete = () => {
    if (!selectedLayer || !selectedRun) return;
    const res = celTimesheetActions.deleteExposure(selectedLayer.id, selectedRun.id);
    setFeedback(
      res.ok
        ? { tone: "ok", message: "区間を削除しました" }
        : { tone: "error", message: res.error ?? "削除できませんでした" },
    );
  };

  const handleCopy = () => {
    if (!selectedLayer || !selectedRun) return;
    const res = celTimesheetActions.copyExposure(selectedLayer.id, selectedRun.id);
    setFeedback(
      res.ok
        ? { tone: "ok", message: "区間をコピーしました" }
        : { tone: "error", message: res.error ?? "コピーできませんでした" },
    );
  };

  const handlePaste = () => {
    const start = Number.parseInt(pasteStart, 10) - 1;
    const res = celTimesheetActions.pasteExposure(pasteLayerId, Number.isNaN(start) ? -1 : start);
    if (res.ok && res.runId) {
      const clip = sheet.clipboard;
      setSelected({ layerId: pasteLayerId, runId: res.runId });
      setEditStart(String(start + 1));
      if (clip) {
        setEditDuration(String(clip.durationFrames));
        setEditHold(clip.hold);
      }
      setFeedback({ tone: "ok", message: "コピーした区間を貼り付けました" });
    } else {
      setFeedback({ tone: "error", message: res.error ?? "貼り付けできませんでした" });
    }
  };

  const handleUpdateMouth = () => {
    const res = celTimesheetActions.updateCellLabel("mouth", "M_a", mouthDraft);
    setFeedback(
      res.ok
        ? { tone: "ok", message: "口Aの絵名を一括反映しました" }
        : { tone: "error", message: res.error ?? "更新に失敗しました" },
    );
  };

  const handleShiftBlink = (delta: number) => {
    const res = celTimesheetActions.shiftExposure("eye", "e_1", delta);
    setFeedback(
      res.ok
        ? { tone: "ok", message: `まばたきを ${delta > 0 ? "+1" : "-1"} コマ移動しました` }
        : { tone: "error", message: res.error ?? "移動できませんでした" },
    );
  };

  const handleSaveRecipe = () => {
    const res = upsertCustomCelRecipe(customRecipes, {
      name: recipeNameDraft,
      note: recipeNoteDraft,
      fps: sheet.fps,
      totalFrames: sheet.totalFrames,
      layers: extractCelRecipeLayers(sheet),
    });
    if (!res.ok) {
      setToolsFeedback({ tone: "warn", message: res.message });
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomCelRecipes(res.recipes);
    setRecipeNameDraft("");
    setRecipeNoteDraft("");
    setToolsFeedback({
      tone: "ok",
      message: res.updated
        ? `定番レシピ「${res.recipe.name}」を更新しました`
        : `定番レシピ「${res.recipe.name}」を保存しました`,
    });
  };

  const handleApplyRecipe = (recipe: CelTimingRecipe) => {
    const xdts = celRecipeToXdtsText(recipe.layers, recipe.fps, recipe.totalFrames);
    const res = celTimesheetActions.importFromXdtsText(xdts);
    if (res.ok) {
      setToolsFeedback({
        tone: "ok",
        message: `定番レシピ「${recipe.name}」を適用しました（元に戻すで復帰可能）`,
      });
    } else {
      setToolsFeedback({ tone: "error", message: res.error ?? "レシピ適用に失敗しました" });
    }
  };

  const handleToggleFavoriteRecipe = (name: string) => {
    const next = toggleFavoriteCelRecipe(customRecipes, name);
    setCustomRecipes(next);
    saveCustomCelRecipes(next);
  };

  const handleDeleteRecipe = (name: string) => {
    const res = deleteCustomCelRecipe(customRecipes, name);
    if (!res.deleted) {
      setToolsFeedback({ tone: "warn", message: "既定レシピは削除できません" });
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomCelRecipes(res.recipes);
    setToolsFeedback({ tone: "ok", message: `定番レシピ「${name}」を削除しました` });
  };

  const buildProgressExport = (fmt: CelExportFormat) => {
    if (fmt === "markdown") return exportCelSheetMarkdown(sheet);
    if (fmt === "csv") return exportCelSheetCsv(sheet);
    return exportCelSheetJson(sheet, customRecipes);
  };

  const handleExportProgress = (fmt: CelExportFormat = exportFormat) => {
    const res = buildProgressExport(fmt);
    if (!res.ok) {
      setToolsFeedback({ tone: "warn", message: res.message });
      return;
    }
    setShareText(res.text);
    const label = fmt === "markdown" ? "Markdown" : fmt === "csv" ? "CSV（BOM・数式防御）" : "JSON";
    setToolsFeedback({
      tone: "ok",
      message: `${res.count} 区間を ${label} 形式で書き出しました（内部IDなし）`,
    });
  };

  const handleCopyShareText = () => {
    const res = buildProgressExport(exportFormat);
    const text = shareText.trim() || (res.ok ? res.text : "");
    if (!text) {
      setToolsFeedback({
        tone: "warn",
        message: res.ok ? "コピーする内容がありません" : res.message,
      });
      return;
    }
    if (!shareText.trim() && res.ok) setShareText(res.text);
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => undefined);
    }
    setToolsFeedback({ tone: "ok", message: "進行表テキストをクリップボードへコピーしました" });
  };

  const handleImportPack = () => {
    const res = importCelSheetPack(shareText, customRecipes, sheet.totalFrames, importPolicy);
    if (!res.ok) {
      setToolsFeedback({ tone: "error", message: res.message });
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomCelRecipes(res.recipes);
    if (res.appliedLayers && res.appliedLayers.length > 0) {
      const xdts = celRecipeToXdtsText(res.appliedLayers, res.appliedFps, res.appliedTotalFrames);
      celTimesheetActions.importFromXdtsText(xdts);
    }
    const s = res.summary;
    const parts = [`追加 ${s.added}件`, `上書き ${s.overwritten}件`, `スキップ ${s.skipped}件`];
    if (s.renamed > 0) parts.push(`別名 ${s.renamed}件`);
    if (s.normalized > 0) parts.push(`補正 ${s.normalized}箇所`);
    if (s.invalid > 0) parts.push(`無効 ${s.invalid}件`);
    if (s.protectedBuiltIn > 0) parts.push(`既定保護 ${s.protectedBuiltIn}件`);
    setToolsFeedback({
      tone: s.invalid > 0 || s.normalized > 0 || s.protectedBuiltIn > 0 ? "warn" : "ok",
      message: `取り込み完了: ${parts.join("・")}`,
    });
  };

  const handleReset = () => {
    setIsPlaying(false);
    celTimesheetActions.resetToDefault();
    setMouthDraft("口A（修正版・笑顔）");
    setSelected({ layerId: "mouth", runId: "m_0" });
    setEditStart("1");
    setEditDuration("3");
    setEditCellChoice("0");
    setEditHold(false);
    setFeedback(null);
    setXdtsStatus(null);
  };

  const handleExportXdts = () => {
    const text = celTimesheetToXdts(sheet);
    setXdtsText(text);
    setXdtsStatus({ tone: "ok", message: "現在のセル・タイムシートを XDTS 形式で書き出しました" });
  };

  const handleCopyXdts = async () => {
    const text = xdtsText.trim() || celTimesheetToXdts(sheet);
    setXdtsText(text);
    try {
      await navigator.clipboard.writeText(text);
      setXdtsStatus({ tone: "ok", message: "XDTS をクリップボードへコピーしました" });
    } catch {
      setXdtsStatus({ tone: "ok", message: "書き出し欄のテキストを手動でコピーしてください" });
    }
  };

  const handleDownloadXdts = () => {
    const text = celTimesheetToXdts(sheet);
    setXdtsText(text);
    triggerDownload("cel-sheet.xdts", text);
    setXdtsStatus({ tone: "ok", message: "XDTS ファイル（cel-sheet.xdts）を保存しました" });
  };

  const handleOpenInXdtsStudio = () => {
    const text = celTimesheetToXdts(sheet);
    setXdtsText(text);
    saveXdtsSession({ rawText: text, edits: [], availableByLabel: {} });
    setXdtsStatus({
      tone: "ok",
      message: "XDTS スタジオへ引き渡しました（上部バーの「タイムシート」で開けます）",
    });
  };

  const handleImportXdts = () => {
    const res = celTimesheetActions.importFromXdtsText(xdtsText);
    if (res.ok) {
      setXdtsStatus({
        tone: "ok",
        message: "XDTS から層・区間・空セルを取り込みました",
      });
      setFeedback({ tone: "ok", message: "XDTS 取り込みを完了しました（元に戻すで復帰可能）" });
    } else {
      setXdtsStatus({
        tone: "error",
        message: `取り込みを中止しました（既存シートは保持）: ${res.error ?? "不正な形式です"}`,
      });
    }
  };

  const handleXdtsFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === "string" ? reader.result : "";
      setXdtsText(content);
      const res = celTimesheetActions.importFromXdtsText(content);
      if (res.ok) {
        setXdtsStatus({ tone: "ok", message: `${file.name} から取り込みました` });
      } else {
        setXdtsStatus({
          tone: "error",
          message: `取り込みを中止しました（既存シートは保持）: ${res.error ?? "不正な形式です"}`,
        });
      }
    };
    reader.readAsText(file);
    event.target.value = "";
  };

  return (
    <div
      ref={modalRef}
      role="dialog"
      aria-modal="true"
      aria-label="セル・タイムシート"
      data-testid="cel-timesheet-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          backdropGuard.onMouseDown(event);
        }
      }}
      onPointerDown={backdropGuard.onPointerDown}
      onPointerUp={backdropGuard.onPointerUp}
      onPointerCancel={backdropGuard.onPointerCancel}
    >
      <div className="flex max-h-[92vh] w-full max-w-[1260px] flex-col overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <Film className="h-4 w-4 text-[var(--accent-focus)]" />
            <h2 className="text-[13px] font-semibold">セル・タイムシート</h2>
            <span className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10.5px] font-semibold tabular-nums">
              {sheet.fps}fps / {sheet.totalFrames} コマ（{secondsTotal}秒）
            </span>
            <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10.5px] tabular-nums text-[var(--text-secondary)]">
              表示コマ {resolvedSource + 1}（補間なし）
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="cel-undo-btn"
              disabled={sheet.undoCount === 0}
              onClick={handleUndo}
              title="元に戻す (Ctrl/Cmd+Z)"
              className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10.5px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-3 w-3" />
              <span>元に戻す</span>
            </button>
            <button
              type="button"
              data-testid="cel-redo-btn"
              disabled={sheet.redoCount === 0}
              onClick={handleRedo}
              title="やり直す (Ctrl/Cmd+Shift+Z)"
              className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10.5px] font-medium text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-3 w-3" />
              <span>やり直す</span>
            </button>
            <div className="flex items-center gap-1 text-[10.5px]">
              <span className="text-[var(--text-secondary)]">速度:</span>
              {SPEED_OPTIONS.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  data-testid={`cel-speed-${sp}`}
                  onClick={() => celTimesheetActions.setSpeedFactor(sp)}
                  className={`rounded-[2px] border px-1.5 py-0.5 font-semibold tabular-nums ${
                    sheet.speedFactor === sp
                      ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {sp}x
                </button>
              ))}
            </div>
            <button
              type="button"
              data-testid="cel-reset-btn"
              onClick={handleReset}
              className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>初期状態に戻す</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="閉じる"
              className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Playback & Live Preview Bar */}
        <div
          data-testid="cel-live-preview"
          className="flex flex-wrap items-center gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-4 py-2 text-[11px]"
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="cel-step-prev-btn"
              aria-label="1コマ戻る"
              onClick={() => handleStep(-1)}
              className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="cel-play-btn"
              onClick={() => setIsPlaying((prev) => !prev)}
              className="inline-flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[10.5px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
            >
              {isPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              <span>{isPlaying ? "停止" : "再生"}</span>
            </button>
            <button
              type="button"
              data-testid="cel-step-next-btn"
              aria-label="1コマ進む"
              onClick={() => handleStep(1)}
              className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <input
            type="range"
            data-testid="cel-scrubber"
            aria-label="表示コマ位置"
            min={0}
            max={Math.max(0, sheet.totalFrames - 1)}
            value={sheet.currentFrame}
            onChange={(e) => {
              setIsPlaying(false);
              celTimesheetActions.setCurrentFrame(Number(e.target.value));
            }}
            className="min-w-[140px] flex-1 accent-[var(--accent-focus)]"
          />
          <span className="shrink-0 tabular-nums text-[10.5px] text-[var(--text-secondary)]">
            出力 {sheet.currentFrame + 1}/{sheet.totalFrames} → 参照 {resolvedSource + 1}
          </span>
          <div className="flex flex-wrap items-center gap-1">
            {sheet.layers.map((layer) => {
              const info = resolveVisibleCellAtFrame(layer, resolvedSource);
              return (
                <span
                  key={layer.id}
                  data-testid={`cel-live-${layer.id}`}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                >
                  <span className="font-semibold text-[var(--text-secondary)]">{layer.name}:</span>{" "}
                  {info.label}
                </span>
              );
            })}
          </div>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 text-[11px] lg:flex-row">
          {/* Left: Layer sheet grid */}
          <div className="flex min-w-0 flex-1 flex-col gap-2.5">
            <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-[var(--text-secondary)]">
              {sheet.statusMessage}
            </div>

            {feedback && (
              <div
                role={feedback.tone === "error" ? "alert" : "status"}
                data-testid="cel-feedback"
                className={`rounded-[3px] border px-3 py-1.5 ${
                  feedback.tone === "error"
                    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    : "border-[var(--status-ok)] bg-[var(--bg-surface)] text-[var(--status-ok)]"
                }`}
              >
                {feedback.message}
              </div>
            )}

            {/* Search, Status Filter, Timing Recipes & 3-Format Progress Share Bar */}
            <div
              data-testid="cel-filter-bar"
              className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="relative min-w-[160px] flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]" />
                  <input
                    type="text"
                    data-testid="cel-filter-search-input"
                    placeholder="列名・絵名・コマ番号で検索"
                    value={filterQuery}
                    onChange={(e) => setFilterQuery(e.target.value)}
                    className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] pr-2 pl-6 text-[10.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)]"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      ["all", "すべて"],
                      ["active", "作画区間"],
                      ["hold", "止め"],
                      ["blank", "空セル"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      data-testid={`cel-filter-status-${id}`}
                      aria-pressed={filterStatus === id}
                      onClick={() => setFilterStatus(id)}
                      className={`h-[24px] rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
                        filterStatus === id
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <span
                  data-testid="cel-filter-count"
                  className="shrink-0 whitespace-nowrap font-timecode text-[10px] text-[var(--text-secondary)]"
                >
                  表示 {filteredSheet.matchedCount} / {filteredSheet.totalCount} 区間
                </span>
                {(filterQuery || filterStatus !== "all") && (
                  <button
                    type="button"
                    data-testid="cel-filter-clear-btn"
                    onClick={() => {
                      setFilterQuery("");
                      setFilterStatus("all");
                    }}
                    className="inline-flex h-[24px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <X className="h-2.5 w-2.5" />
                    解除
                  </button>
                )}
              </div>

              <div
                data-testid="cel-tools-bar"
                className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-1.5"
              >
                <button
                  type="button"
                  data-testid="cel-recipes-toggle"
                  aria-expanded={recipesOpen}
                  onClick={() => setRecipesOpen((prev) => !prev)}
                  className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium ${
                    recipesOpen
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Bookmark className="h-3 w-3" />
                  定番レシピ ({allRecipes.length})
                </button>
                <button
                  type="button"
                  data-testid="cel-share-toggle"
                  aria-expanded={shareOpen}
                  onClick={() => {
                    const nextOpen = !shareOpen;
                    setShareOpen(nextOpen);
                    if (nextOpen && !shareText.trim()) {
                      const res = buildProgressExport(exportFormat);
                      if (res.ok) setShareText(res.text);
                    }
                  }}
                  className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium ${
                    shareOpen
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Share2 className="h-3 w-3" />
                  進行表書出・共有
                </button>
              </div>

              {recipesOpen ? (
                <div
                  data-testid="cel-recipes-drawer"
                  className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      type="text"
                      data-testid="cel-recipe-name-input"
                      placeholder="レシピ名（例：会話まばたき）"
                      value={recipeNameDraft}
                      onChange={(e) => setRecipeNameDraft(e.target.value)}
                      className="h-[24px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)]"
                    />
                    <input
                      type="text"
                      data-testid="cel-recipe-note-input"
                      placeholder="用途メモ（任意）"
                      value={recipeNoteDraft}
                      onChange={(e) => setRecipeNoteDraft(e.target.value)}
                      className="h-[24px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)]"
                    />
                    <button
                      type="button"
                      data-testid="cel-recipe-save-btn"
                      onClick={handleSaveRecipe}
                      className="inline-flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                    >
                      <Save className="h-3 w-3" />
                      保存
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="relative min-w-0 flex-1">
                      <Search className="pointer-events-none absolute top-1/2 left-2 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-secondary)]" />
                      <input
                        type="text"
                        data-testid="cel-recipe-search-input"
                        placeholder="レシピ名・メモで検索"
                        value={recipeSearchQuery}
                        onChange={(e) => setRecipeSearchQuery(e.target.value)}
                        className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pr-2 pl-6 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)]"
                      />
                    </div>
                    <span className="shrink-0 font-timecode text-[10px] text-[var(--text-secondary)]">
                      {filteredRecipes.length}/{allRecipes.length}件
                    </span>
                  </div>
                  <div className="grid max-h-[140px] grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2">
                    {filteredRecipes.length === 0 ? (
                      <p className="col-span-full m-0 py-1.5 text-center text-[10px] text-[var(--text-secondary)]">
                        一致するレシピはありません
                      </p>
                    ) : (
                      filteredRecipes.map((recipe) => (
                        <div
                          key={`${recipe.builtIn ? "bi" : "cu"}:${recipe.name}`}
                          data-testid={`cel-recipe-item-${recipe.name}`}
                          className="flex items-start justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
                        >
                          <button
                            type="button"
                            onClick={() => handleApplyRecipe(recipe)}
                            className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left"
                          >
                            <span className="flex w-full min-w-0 items-center gap-1">
                              <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                                {recipe.name}
                              </span>
                              {recipe.builtIn ? (
                                <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)]">
                                  既定
                                </span>
                              ) : null}
                            </span>
                            {recipe.note ? (
                              <span className="line-clamp-1 w-full text-[10px] text-[var(--text-secondary)]">
                                {recipe.note}
                              </span>
                            ) : null}
                          </button>
                          {!recipe.builtIn ? (
                            <div className="flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                aria-label={`${recipe.name} をお気に入り切替`}
                                aria-pressed={recipe.favorite}
                                onClick={() => handleToggleFavoriteRecipe(recipe.name)}
                                className={`inline-flex h-5 w-5 items-center justify-center rounded-[2px] border ${
                                  recipe.favorite
                                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                }`}
                              >
                                <Star
                                  className="h-2.5 w-2.5"
                                  fill={recipe.favorite ? "currentColor" : "none"}
                                />
                              </button>
                              <button
                                type="button"
                                aria-label={`${recipe.name} を削除`}
                                onClick={() => handleDeleteRecipe(recipe.name)}
                                className="inline-flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                              >
                                <Trash2 className="h-2.5 w-2.5" />
                              </button>
                            </div>
                          ) : null}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ) : null}

              {shareOpen ? (
                <div
                  data-testid="cel-share-drawer"
                  className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1">
                      {(["markdown", "csv", "json"] as const).map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          data-testid={`cel-export-format-${fmt}`}
                          aria-pressed={exportFormat === fmt}
                          onClick={() => {
                            setExportFormat(fmt);
                            const res = buildProgressExport(fmt);
                            if (res.ok) setShareText(res.text);
                          }}
                          className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium ${
                            exportFormat === fmt
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          {fmt === "markdown" ? "Markdown" : fmt.toUpperCase()}
                        </button>
                      ))}
                    </div>
                    <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                      <span className="whitespace-nowrap">重複時の扱い</span>
                      <select
                        data-testid="cel-import-policy-select"
                        value={importPolicy}
                        onChange={(e) => setImportPolicy(e.target.value as CelImportPolicy)}
                        className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none"
                      >
                        <option value="rename">別名追加</option>
                        <option value="overwrite">上書き</option>
                        <option value="skip">スキップ</option>
                      </select>
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="cel-export-progress-btn"
                      onClick={() => handleExportProgress(exportFormat)}
                      className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Download className="h-3 w-3" />
                      書き出し
                    </button>
                    <button
                      type="button"
                      data-testid="cel-share-copy-btn"
                      onClick={handleCopyShareText}
                      className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Copy className="h-3 w-3" />
                      コピー
                    </button>
                    <button
                      type="button"
                      data-testid="cel-share-import-btn"
                      onClick={handleImportPack}
                      className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-active)]"
                    >
                      <Upload className="h-3 w-3" />
                      JSON取り込み
                    </button>
                  </div>
                  <textarea
                    data-testid="cel-share-textarea"
                    rows={4}
                    placeholder="書き出した進行表、または受け取った共有 JSON を貼り付け"
                    value={shareText}
                    onChange={(e) => setShareText(e.target.value)}
                    className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)]"
                  />
                </div>
              ) : null}

              {toolsFeedback ? (
                <div
                  role={toolsFeedback.tone === "error" ? "alert" : "status"}
                  data-testid="cel-tools-feedback"
                  className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                    toolsFeedback.tone === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : toolsFeedback.tone === "warn"
                        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        : "border-[var(--status-ok)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {toolsFeedback.message}
                </div>
              ) : null}
            </div>

            {filteredSheet.matchedCount === 0 ? (
              <div
                data-testid="cel-filter-empty"
                className="flex flex-col items-center justify-center gap-1.5 rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-center text-[10.5px] text-[var(--text-secondary)]"
              >
                <span>条件に一致するセル区間が見つかりませんでした。</span>
                <button
                  type="button"
                  onClick={() => {
                    setFilterQuery("");
                    setFilterStatus("all");
                  }}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  絞り込みを解除
                </button>
              </div>
            ) : (
              <div
                data-testid="cel-timesheet-grid"
                className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4"
              >
                {filteredSheet.layers.map((layer) => (
                  <section
                    key={layer.id}
                    data-testid={`cel-layer-${layer.id}`}
                    className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
                  >
                    <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-1">
                      <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                        <Layers className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                        <span>{layer.name}</span>
                      </span>
                      <span className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                        {layer.exposures.length} 区間
                      </span>
                    </div>
                    <div className="flex flex-col gap-1">
                      {layer.exposures.map((run) => {
                        const label = run.cellKey
                          ? (layer.cellLabels[run.cellKey] ?? "未登録")
                          : "空セル（透過）";
                        const isSelected =
                          selectedLayer?.id === layer.id && selectedRun?.id === run.id;
                        const isCurrent =
                          resolvedSource >= run.startFrame &&
                          resolvedSource < run.startFrame + run.durationFrames;
                        return (
                          <button
                            key={run.id}
                            type="button"
                            data-testid={`cel-run-${run.id}`}
                            onClick={() => syncEditorFromRun(layer.id, run.id)}
                            className={`flex w-full flex-col gap-0.5 rounded-[2px] border px-2 py-1 text-left text-[10.5px] transition-colors ${
                              isSelected
                                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                                : run.cellKey === null
                                  ? "border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)]"
                                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1 tabular-nums">
                              <span className="font-semibold">
                                {isCurrent ? "▸ " : ""}
                                {run.startFrame + 1}〜{run.startFrame + run.durationFrames} コマ
                              </span>
                              <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                {run.hold ? "止め" : `${run.durationFrames}コマ打ち`}
                              </span>
                            </div>
                            <div className="truncate text-[10px] text-[var(--text-secondary)]">
                              {label}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            )}

            {/* Quick Operations (preserved from #490) */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                <div className="font-semibold text-[var(--text-primary)]">
                  同じ口の絵を一括で更新（{mouthAUsages} 箇所に反映）
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={mouthDraft}
                    onChange={(e) => setMouthDraft(e.target.value)}
                    aria-label="口Aの新しい絵名"
                    className="min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                  <button
                    type="button"
                    data-testid="cel-update-mouth-btn"
                    onClick={handleUpdateMouth}
                    className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>一括反映</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                <div className="font-semibold text-[var(--text-primary)]">
                  まばたきを 1 コマだけ独立移動（体・口は不変）
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="cel-blink-prev-btn"
                    onClick={() => handleShiftBlink(-1)}
                    className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <ArrowLeft className="h-3 w-3" />
                    <span>1コマ前へ</span>
                  </button>
                  <button
                    type="button"
                    data-testid="cel-blink-next-btn"
                    onClick={() => handleShiftBlink(1)}
                    className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <span>1コマ後へ</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Right: Selected Exposure Inspector & XDTS Bridge */}
          <aside className="flex w-full shrink-0 flex-col gap-2.5 lg:w-[360px]">
            {/* Exposure Editor */}
            <section
              data-testid="cel-editor-panel"
              className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
            >
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-1">
                <span className="font-semibold text-[var(--text-primary)]">選択区間の編集</span>
                {selectedLayer && selectedRun && (
                  <span className="text-[10px] text-[var(--text-secondary)]">
                    {selectedLayer.name} / {selectedRun.startFrame + 1}〜
                    {selectedRun.startFrame + selectedRun.durationFrames} コマ
                  </span>
                )}
              </div>

              {selectedLayer && selectedRun ? (
                <>
                  <div className="grid grid-cols-2 gap-1.5">
                    <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                      <span>開始コマ</span>
                      <input
                        type="number"
                        data-testid="cel-edit-start"
                        min={1}
                        max={sheet.totalFrames}
                        value={editStart}
                        onChange={(e) => setEditStart(e.target.value)}
                        className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                      <span>尺（コマ数）</span>
                      <input
                        type="number"
                        data-testid="cel-edit-duration"
                        min={1}
                        max={sheet.totalFrames}
                        value={editDuration}
                        onChange={(e) => setEditDuration(e.target.value)}
                        className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {([1, 2, 3] as const).map((n) => (
                      <button
                        key={n}
                        type="button"
                        data-testid={`cel-preset-${n}`}
                        onClick={() => handlePresetDuration(n)}
                        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10.5px] font-medium hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                      >
                        {n}コマ打ち
                      </button>
                    ))}
                    <label className="ml-auto inline-flex items-center gap-1 text-[10.5px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        data-testid="cel-edit-hold"
                        checked={editHold}
                        onChange={(e) => setEditHold(e.target.checked)}
                      />
                      <span>止め</span>
                    </label>
                  </div>

                  <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                    <span>絵の割り当て</span>
                    <select
                      data-testid="cel-edit-cell-select"
                      value={editCellChoice}
                      onChange={(e) => setEditCellChoice(e.target.value)}
                      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                    >
                      <option value={BLANK_OPTION}>空セル（透過）</option>
                      {Object.entries(selectedLayer.cellLabels).map(([key, label], idx) => (
                        <option key={key} value={String(idx)}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="text"
                      data-testid="cel-edit-new-key"
                      placeholder="新しい絵の番号（例: 3）"
                      value={editNewKey}
                      onChange={(e) => setEditNewKey(e.target.value)}
                      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                    <input
                      type="text"
                      data-testid="cel-edit-new-label"
                      placeholder="絵名（例: 口C（う））"
                      value={editNewLabel}
                      onChange={(e) => setEditNewLabel(e.target.value)}
                      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                  </div>

                  <button
                    type="button"
                    data-testid="cel-edit-apply-btn"
                    onClick={handleApplyEdit}
                    className="w-full rounded-[3px] bg-[var(--accent-focus)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                  >
                    この内容で区間を更新
                  </button>

                  <div className="grid grid-cols-4 gap-1 border-t border-[var(--border-subtle)] pt-2">
                    <button
                      type="button"
                      data-testid="cel-add-btn"
                      onClick={handleAddAfter}
                      className="inline-flex items-center justify-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] hover:bg-[var(--bg-hover)]"
                    >
                      <Plus className="h-3 w-3" />
                      <span>追加</span>
                    </button>
                    <button
                      type="button"
                      data-testid="cel-dup-btn"
                      onClick={handleDuplicate}
                      className="inline-flex items-center justify-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] hover:bg-[var(--bg-hover)]"
                    >
                      <Copy className="h-3 w-3" />
                      <span>複製</span>
                    </button>
                    <button
                      type="button"
                      data-testid="cel-copy-btn"
                      onClick={handleCopy}
                      className="inline-flex items-center justify-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] hover:bg-[var(--bg-hover)]"
                    >
                      <ClipboardCopy className="h-3 w-3" />
                      <span>コピー</span>
                    </button>
                    <button
                      type="button"
                      data-testid="cel-delete-btn"
                      onClick={handleDelete}
                      className="inline-flex items-center justify-center gap-0.5 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] text-[var(--btn-danger-fg)] enabled:hover:bg-[var(--btn-danger-bg-hover)]"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>削除</span>
                    </button>
                  </div>

                  {/* Paste target controls */}
                  <div className="flex items-center gap-1 pt-0.5">
                    <select
                      data-testid="cel-paste-layer"
                      aria-label="貼り付け先の層"
                      value={pasteLayerId}
                      onChange={(e) => setPasteLayerId(e.target.value)}
                      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10.5px] text-[var(--text-primary)]"
                    >
                      {sheet.layers.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      data-testid="cel-paste-start"
                      aria-label="貼り付け開始コマ"
                      min={1}
                      max={sheet.totalFrames}
                      value={pasteStart}
                      onChange={(e) => setPasteStart(e.target.value)}
                      className="w-[62px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-center text-[10.5px] tabular-nums text-[var(--text-primary)]"
                    />
                    <button
                      type="button"
                      data-testid="cel-paste-btn"
                      onClick={handlePaste}
                      className="inline-flex flex-1 items-center justify-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10.5px] font-medium hover:bg-[var(--bg-hover)]"
                    >
                      <ClipboardPaste className="h-3 w-3" />
                      <span>指定位置に貼付</span>
                    </button>
                  </div>
                </>
              ) : (
                <p className="text-[10.5px] text-[var(--text-secondary)]">
                  左の表から編集したい区間をクリックしてください。
                </p>
              )}
            </section>

            {/* XDTS Bidirectional Bridge */}
            <section
              data-testid="cel-xdts-bridge"
              className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
            >
              <div className="font-semibold text-[var(--text-primary)]">
                標準タイムシート（XDTS）双方向変換
              </div>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  data-testid="cel-xdts-export-btn"
                  onClick={handleExportXdts}
                  className="inline-flex items-center justify-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10.5px] font-semibold text-[var(--text-primary)] enabled:hover:bg-[var(--bg-active)]"
                >
                  <span>XDTS へ書き出し</span>
                </button>
                <button
                  type="button"
                  data-testid="cel-xdts-copy-btn"
                  onClick={handleCopyXdts}
                  className="inline-flex items-center justify-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10.5px] hover:bg-[var(--bg-hover)]"
                >
                  <ClipboardCopy className="h-3 w-3" />
                  <span>コピー</span>
                </button>
                <button
                  type="button"
                  data-testid="cel-xdts-download-btn"
                  onClick={handleDownloadXdts}
                  className="inline-flex items-center justify-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10.5px] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3 w-3" />
                  <span>ファイル保存</span>
                </button>
                <button
                  type="button"
                  data-testid="cel-xdts-open-studio-btn"
                  onClick={handleOpenInXdtsStudio}
                  className="inline-flex items-center justify-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10.5px] hover:bg-[var(--bg-hover)]"
                >
                  <ExternalLink className="h-3 w-3" />
                  <span>スタジオへ渡す</span>
                </button>
              </div>
              <textarea
                data-testid="cel-xdts-textarea"
                aria-label="XDTS データ"
                rows={4}
                value={xdtsText}
                onChange={(e) => setXdtsText(e.target.value)}
                placeholder="XDTS 形式のデータを貼り付けるか「XDTS へ書き出し」を押してください"
                className="w-full resize-y rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="cel-xdts-import-btn"
                  onClick={handleImportXdts}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-[3px] bg-[var(--accent-focus)] px-2 py-1 text-[10.5px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                >
                  <Upload className="h-3 w-3" />
                  <span>XDTS から取り込む</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10.5px] hover:bg-[var(--bg-hover)]"
                >
                  <span>ファイル選択</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xdts,.json,.txt"
                  data-testid="cel-xdts-file-input"
                  onChange={handleXdtsFileChange}
                  className="hidden"
                />
              </div>
              {xdtsStatus && (
                <p
                  role={xdtsStatus.tone === "error" ? "alert" : "status"}
                  data-testid="cel-xdts-status"
                  className={`m-0 text-[10px] leading-snug ${
                    xdtsStatus.tone === "error"
                      ? "text-[var(--btn-danger-fg)]"
                      : "text-[var(--status-ok)]"
                  }`}
                >
                  {xdtsStatus.message}
                </p>
              )}
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}
