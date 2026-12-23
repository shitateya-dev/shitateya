import {
  BookmarkPlus,
  Copy,
  Download,
  FolderOpen,
  HardDrive,
  Redo2,
  Save,
  Search,
  Settings2,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { blurFocusedTextEntryInModal } from "../../app/modalFocusGuards";
import {
  isImeComposingStudioKey,
  useStudioBackdropCloseGuard,
} from "../../app/studioCanvasPointerGuards";
import { ensureShtExtension } from "../../app/studioTypes";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  ProductionDeliverableKindDto,
  ProjectHubSnapshotDto_Serialize,
  SeriesEpisodeRecordDto,
  SeriesRecordDto,
} from "../../generated/bindings";
import {
  SeriesAssignmentControls,
  type SeriesAssignmentDraft,
} from "../project/SeriesAssignmentControls";
import {
  DEFAULT_BROWSER_PROJECTS_DIR,
  joinPathWithFilename,
  sanitizeProjectFileStem,
} from "./projectHubModel";
import {
  applyNamingRuleToFileName,
  BUILT_IN_SAVE_PROJECT_RULES,
  buildSaveProjectDraftSnapshot,
  buildSaveProjectNamingConfigFromAssignment,
  clampVersionNumber,
  computeSaveProjectRuleDiff,
  createSaveProjectCustomRule,
  createSaveProjectRuleHistory,
  filterSaveProjectRules,
  formatSaveProjectRulePackJson,
  formatSaveProjectRulesCsv,
  formatSaveProjectRulesMarkdown,
  importSaveProjectRulePackJson,
  loadSaveProjectCustomRules,
  pushSaveProjectRuleHistory,
  redoSaveProjectRuleHistory,
  removeSaveProjectCustomRule,
  SAVE_PROJECT_RULE_HISTORY_MAX,
  type SaveProjectDraftSnapshot,
  type SaveProjectRuleImportConflictPolicy,
  type SaveProjectRulePreset,
  type SaveProjectRuleSeparator,
  saveSaveProjectCustomRules,
  toggleSaveProjectRuleFavorite,
  undoSaveProjectRuleHistory,
} from "./saveProjectRuleStore";

export interface SaveProjectProductionAssignment {
  seriesId: string | null;
  episodeId: string | null;
  deliverableKind: ProductionDeliverableKindDto;
  shareSeriesSettings: boolean;
}

export interface SaveProjectModalProps {
  open: boolean;
  studio: StudioStateController;
  snapshot?: ProjectHubSnapshotDto_Serialize | null;
  onClose: () => void;
  onSaveToDefaultDir?: (
    fileName: string,
    productionAssignment?: SaveProjectProductionAssignment | null,
  ) => void | Promise<void>;
  onSaveOneOff?: (
    suggestedFileName: string,
    productionAssignment?: SaveProjectProductionAssignment | null,
  ) => void | Promise<void>;
  onChangeDefaultDir?: (dir: string) => void | Promise<void>;
  onCreateSeries?: (title: string) => Promise<SeriesRecordDto | null>;
  onAddSeriesEpisode?: (seriesId: string, title: string) => Promise<SeriesEpisodeRecordDto | null>;
  onPickDirectoryPath?: (options: {
    title: string;
    defaultPath?: string;
  }) => Promise<string | null>;
}

type SaveRuleShareFormat = "markdown" | "csv" | "json";

function triggerRuleFileDownload(filename: string, content: string, mimeType: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

const DISABLED_BTN_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

export function SaveProjectModal({
  open,
  studio,
  snapshot,
  onClose,
  onSaveToDefaultDir,
  onSaveOneOff,
  onChangeDefaultDir,
  onCreateSeries,
  onAddSeriesEpisode,
  onPickDirectoryPath,
}: SaveProjectModalProps) {
  const hub = snapshot ?? studio.projectHub;
  const defaultDir = hub?.defaultProjectsDir ?? DEFAULT_BROWSER_PROJECTS_DIR;
  const isCustomDefault = hub?.defaultProjectsDirIsCustom ?? false;
  const seriesList = hub?.series ?? [];

  const [fileNameDraft, setFileNameDraft] = useState("");
  const [editingDefaultDir, setEditingDefaultDir] = useState(false);
  const [defaultDirDraft, setDefaultDirDraft] = useState(defaultDir);
  const [assignmentDraft, setAssignmentDraft] = useState<SeriesAssignmentDraft>({
    mode: "standalone",
    seriesId: null,
    episodeId: null,
    deliverableKind: "standalone",
    shareSeriesSettings: false,
  });
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  // Naming rule state (Issue #1094)
  const [rulePrefix, setRulePrefix] = useState("");
  const [ruleSeparator, setRuleSeparator] = useState<SaveProjectRuleSeparator>("_");
  const [ruleIncludeDate, setRuleIncludeDate] = useState(false);
  const [ruleIncludeVersion, setRuleIncludeVersion] = useState(false);
  const [ruleVersionNumber, setRuleVersionNumber] = useState(1);

  const [customRules, setCustomRules] = useState<SaveProjectRulePreset[]>(
    () => loadSaveProjectCustomRules().rules,
  );
  const [corruptNotice, setCorruptNotice] = useState<string | null>(() => {
    const initial = loadSaveProjectCustomRules();
    if (initial.storageCorrupt) {
      return "保存されていた独自保存ルールが破損していたため、初期状態で読み込みました。";
    }
    if (initial.recoveredCorruptCount > 0) {
      return `破損していた項目 ${initial.recoveredCorruptCount} 件を除外して復旧しました。`;
    }
    return null;
  });

  const [rulesDrawerOpen, setRulesDrawerOpen] = useState(false);
  const [shareDrawerOpen, setShareDrawerOpen] = useState(false);
  const [ruleQuery, setRuleQuery] = useState("");
  const [ruleNameInput, setRuleNameInput] = useState("");
  const [ruleMemoInput, setRuleMemoInput] = useState("");
  const [ruleNotice, setRuleNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [snapshotA, setSnapshotA] = useState<SaveProjectDraftSnapshot | null>(null);
  const [snapshotB, setSnapshotB] = useState<SaveProjectDraftSnapshot | null>(null);

  const [shareFormat, setShareFormat] = useState<SaveRuleShareFormat>("markdown");
  const [shareNotice, setShareNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const [importPolicy, setImportPolicy] = useState<SaveProjectRuleImportConflictPolicy>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [importNotice, setImportNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );

  const currentSnapshot = useMemo(
    () =>
      buildSaveProjectDraftSnapshot(
        fileNameDraft,
        buildSaveProjectNamingConfigFromAssignment(
          assignmentDraft,
          rulePrefix,
          ruleSeparator,
          ruleIncludeDate,
          ruleIncludeVersion,
          ruleVersionNumber,
        ),
      ),
    [
      fileNameDraft,
      assignmentDraft,
      rulePrefix,
      ruleSeparator,
      ruleIncludeDate,
      ruleIncludeVersion,
      ruleVersionNumber,
    ],
  );

  const [history, setHistory] = useState(() => createSaveProjectRuleHistory(currentSnapshot));
  const skipNextHistoryRef = useRef(false);
  const ruleFileInputRef = useRef<HTMLInputElement>(null);

  const modalRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const editingDefaultDirRef = useRef(editingDefaultDir);
  editingDefaultDirRef.current = editingDefaultDir;
  const backdropCloseRef = useRef(() => {
    if (busyRef.current) return;
    onCloseRef.current();
  });
  backdropCloseRef.current = () => {
    if (busyRef.current) return;
    onCloseRef.current();
  };
  const backdropGuard = useStudioBackdropCloseGuard(open, backdropCloseRef);

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      if (busyRef.current) return;
      if (editingDefaultDirRef.current) {
        setEditingDefaultDir(false);
        return;
      }
      if (blurFocusedTextEntryInModal(modalRef.current)) return;
      onCloseRef.current();
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const baseName = studio.project?.name?.trim() || "Untitled Project";
    const initialFileName = `${sanitizeProjectFileStem(baseName)}.sht`;
    setFileNameDraft(initialFileName);
    setDefaultDirDraft(defaultDir);
    setEditingDefaultDir(false);
    setErrorText(null);
    setRulePrefix("");
    setRuleSeparator("_");
    setRuleIncludeDate(false);
    setRuleIncludeVersion(false);
    setRuleVersionNumber(1);
    setSnapshotA(null);
    setSnapshotB(null);
    setRuleNotice(null);
    setShareNotice(null);
    setImportNotice(null);

    const existingCtx = studio.project?.productionContext;
    let initialAssignment: SeriesAssignmentDraft;
    if (existingCtx?.seriesId) {
      initialAssignment = {
        mode: "series",
        seriesId: existingCtx.seriesId,
        episodeId: existingCtx.episodeId ?? null,
        deliverableKind: existingCtx.deliverableKind,
        shareSeriesSettings: Boolean(existingCtx.sharedScopeId),
      };
    } else {
      const demoParam =
        typeof window !== "undefined"
          ? new URLSearchParams(window.location.search).get("demo")
          : null;
      if (demoParam === "save-series" && seriesList.length > 0) {
        initialAssignment = {
          mode: "series",
          seriesId: seriesList[0].id,
          episodeId: seriesList[0].episodes[0]?.id ?? null,
          deliverableKind: "trailer",
          shareSeriesSettings: true,
        };
      } else {
        initialAssignment = {
          mode: "standalone",
          seriesId: null,
          episodeId: null,
          deliverableKind: "standalone",
          shareSeriesSettings: false,
        };
      }
    }
    setAssignmentDraft(initialAssignment);
    const resetSnap = buildSaveProjectDraftSnapshot(
      initialFileName,
      buildSaveProjectNamingConfigFromAssignment(initialAssignment, "", "_", false, false, 1),
    );
    skipNextHistoryRef.current = true;
    setHistory(createSaveProjectRuleHistory(resetSnap));
  }, [open, studio.project?.name, studio.project?.productionContext, defaultDir, seriesList]);

  useEffect(() => {
    if (!open) return;
    if (skipNextHistoryRef.current) {
      skipNextHistoryRef.current = false;
      return;
    }
    setHistory((prev) => pushSaveProjectRuleHistory(prev, currentSnapshot));
  }, [open, currentSnapshot]);

  const applyDraftSnapshot = useCallback(
    (snap: SaveProjectDraftSnapshot, pushToHistory: boolean) => {
      skipNextHistoryRef.current = true;
      if (pushToHistory) {
        setHistory((prev) => pushSaveProjectRuleHistory(prev, snap));
      }
      setFileNameDraft(snap.fileName);
      setRulePrefix(snap.prefix);
      setRuleSeparator(snap.separator);
      setRuleIncludeDate(snap.includeDate);
      setRuleIncludeVersion(snap.includeVersion);
      setRuleVersionNumber(snap.versionNumber);
      setAssignmentDraft((prev) => ({
        ...prev,
        mode: snap.assignmentMode,
        deliverableKind: snap.deliverableKind,
        shareSeriesSettings: snap.assignmentMode === "series" ? snap.shareSeriesSettings : false,
      }));
    },
    [],
  );

  const canUndo = history.index > 0;
  const canRedo = history.index < history.entries.length - 1;

  const handleUndo = useCallback(() => {
    if (!canUndo) return;
    const next = undoSaveProjectRuleHistory(history);
    const target = next.entries[next.index];
    if (!target) return;
    setHistory(next);
    applyDraftSnapshot(target, false);
  }, [canUndo, history, applyDraftSnapshot]);

  const handleRedo = useCallback(() => {
    if (!canRedo) return;
    const next = redoSaveProjectRuleHistory(history);
    const target = next.entries[next.index];
    if (!target) return;
    setHistory(next);
    applyDraftSnapshot(target, false);
  }, [canRedo, history, applyDraftSnapshot]);

  const abDiff = useMemo(
    () => computeSaveProjectRuleDiff(snapshotA, snapshotB),
    [snapshotA, snapshotB],
  );

  const allRules = useMemo(() => [...BUILT_IN_SAVE_PROJECT_RULES, ...customRules], [customRules]);
  const filteredRules = useMemo(
    () => filterSaveProjectRules(allRules, ruleQuery),
    [allRules, ruleQuery],
  );

  const jsonPackResult = useMemo(() => formatSaveProjectRulePackJson(customRules), [customRules]);

  const sharePreviewText = useMemo(() => {
    if (shareFormat === "markdown")
      return formatSaveProjectRulesMarkdown(currentSnapshot, customRules);
    if (shareFormat === "csv") return formatSaveProjectRulesCsv(currentSnapshot, customRules);
    return jsonPackResult.ok ? jsonPackResult.json : "";
  }, [shareFormat, currentSnapshot, customRules, jsonPackResult]);

  const handleApplyNamingToFileName = useCallback(() => {
    const baseName = studio.project?.name?.trim() || fileNameDraft || "project";
    const nextFileName = applyNamingRuleToFileName(baseName, {
      prefix: rulePrefix,
      separator: ruleSeparator,
      includeDate: ruleIncludeDate,
      includeVersion: ruleIncludeVersion,
      versionNumber: ruleVersionNumber,
      assignmentMode: assignmentDraft.mode,
      deliverableKind: assignmentDraft.deliverableKind,
      shareSeriesSettings: assignmentDraft.shareSeriesSettings,
    });
    setFileNameDraft(nextFileName);
    setRuleNotice({ kind: "ok", text: `ファイル名を「${nextFileName}」へ更新しました。` });
  }, [
    studio.project?.name,
    fileNameDraft,
    rulePrefix,
    ruleSeparator,
    ruleIncludeDate,
    ruleIncludeVersion,
    ruleVersionNumber,
    assignmentDraft,
  ]);

  const handleApplyRulePreset = useCallback(
    (rule: SaveProjectRulePreset) => {
      const baseName = studio.project?.name?.trim() || fileNameDraft || "project";
      const nextFileName = applyNamingRuleToFileName(baseName, rule);
      const nextSnap = buildSaveProjectDraftSnapshot(nextFileName, rule);
      applyDraftSnapshot(nextSnap, true);
      setRuleNotice({ kind: "ok", text: `「${rule.label}」を適用しました。` });
    },
    [studio.project?.name, fileNameDraft, applyDraftSnapshot],
  );

  const handleSaveCustomRule = useCallback(() => {
    const res = createSaveProjectCustomRule(
      {
        label: ruleNameInput,
        memo: ruleMemoInput,
        prefix: rulePrefix,
        separator: ruleSeparator,
        includeDate: ruleIncludeDate,
        includeVersion: ruleIncludeVersion,
        versionNumber: ruleVersionNumber,
        assignmentMode: assignmentDraft.mode,
        deliverableKind: assignmentDraft.deliverableKind,
        shareSeriesSettings: assignmentDraft.shareSeriesSettings,
      },
      customRules,
    );
    if (!res.ok) {
      setRuleNotice({ kind: "error", text: res.error });
      return;
    }
    saveSaveProjectCustomRules(res.nextCustomRules);
    setCustomRules(res.nextCustomRules);
    setRuleNameInput("");
    setRuleMemoInput("");
    setRuleNotice({ kind: "ok", text: `「${res.rule.label}」を保存しました。` });
  }, [
    ruleNameInput,
    ruleMemoInput,
    rulePrefix,
    ruleSeparator,
    ruleIncludeDate,
    ruleIncludeVersion,
    ruleVersionNumber,
    assignmentDraft,
    customRules,
  ]);

  const handleRuleInputKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (isImeComposingStudioKey(event)) return;
      if (event.key === "Enter") {
        event.preventDefault();
        handleSaveCustomRule();
      }
    },
    [handleSaveCustomRule],
  );

  const handleToggleFavorite = useCallback(
    (ruleId: string) => {
      const next = toggleSaveProjectRuleFavorite(customRules, ruleId);
      saveSaveProjectCustomRules(next);
      setCustomRules(next);
    },
    [customRules],
  );

  const handleDeleteRule = useCallback(
    (rule: SaveProjectRulePreset) => {
      if (rule.isBuiltIn) return;
      const next = removeSaveProjectCustomRule(customRules, rule.id);
      saveSaveProjectCustomRules(next);
      setCustomRules(next);
      setRuleNotice({ kind: "ok", text: `「${rule.label}」を削除しました。` });
    },
    [customRules],
  );

  const handleCopyShare = useCallback(async () => {
    if (shareFormat === "json" && !jsonPackResult.ok) {
      setShareNotice({ kind: "error", text: jsonPackResult.error ?? "JSON書き出しできません。" });
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(sharePreviewText);
        setShareNotice({ kind: "ok", text: `${shareFormat.toUpperCase()} をコピーしました。` });
      } else {
        setShareNotice({ kind: "error", text: "クリップボードへコピーできませんでした。" });
      }
    } catch {
      setShareNotice({ kind: "error", text: "クリップボードへコピーできませんでした。" });
    }
  }, [shareFormat, jsonPackResult, sharePreviewText]);

  const handleDownloadShare = useCallback(() => {
    if (shareFormat === "json" && !jsonPackResult.ok) {
      setShareNotice({ kind: "error", text: jsonPackResult.error ?? "JSON書き出しできません。" });
      return;
    }
    if (shareFormat === "markdown") {
      triggerRuleFileDownload(
        "save-project-rules.md",
        sharePreviewText,
        "text/markdown;charset=utf-8",
      );
    } else if (shareFormat === "csv") {
      triggerRuleFileDownload("save-project-rules.csv", sharePreviewText, "text/csv;charset=utf-8");
    } else {
      triggerRuleFileDownload(
        "save-project-rules-pack.json",
        sharePreviewText,
        "application/json;charset=utf-8",
      );
    }
    setShareNotice({ kind: "ok", text: `${shareFormat.toUpperCase()} を書き出しました。` });
  }, [shareFormat, jsonPackResult, sharePreviewText]);

  const handleImportJson = useCallback(() => {
    const res = importSaveProjectRulePackJson(importJsonText, customRules, importPolicy);
    if (!res.ok) {
      setImportNotice({ kind: "error", text: res.error ?? "取り込みに失敗しました。" });
      return;
    }
    saveSaveProjectCustomRules(res.nextCustomRules);
    setCustomRules(res.nextCustomRules);
    const { added, overwritten, renamed, skipped, rejected } = res.summary;
    setImportNotice({
      kind: "ok",
      text: `追加${added}・上書き${overwritten}・別名${renamed}・スキップ${skipped}・除外${rejected}`,
    });
    setImportJsonText("");
  }, [importJsonText, customRules, importPolicy]);

  const handleImportFileChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportJsonText(reader.result);
        setImportNotice(null);
      }
    };
    reader.readAsText(file, "utf-8");
    event.target.value = "";
  }, []);

  if (!open) return null;

  const normalizedFileName = ensureShtExtension(
    fileNameDraft.trim() || `${sanitizeProjectFileStem(studio.project?.name ?? "project")}.sht`,
  );
  const fullPreviewPath = joinPathWithFilename(defaultDir, normalizedFileName);

  const buildSubmissionAssignment = (): SaveProjectProductionAssignment | null => {
    if (assignmentDraft.mode === "series") {
      if (!assignmentDraft.seriesId) {
        return null;
      }
      return {
        seriesId: assignmentDraft.seriesId,
        episodeId: assignmentDraft.episodeId,
        deliverableKind:
          assignmentDraft.deliverableKind === "standalone"
            ? "main"
            : assignmentDraft.deliverableKind,
        shareSeriesSettings: assignmentDraft.shareSeriesSettings,
      };
    }
    // If the project previously belonged to a series and user switched back to standalone, clear it.
    if (studio.project?.productionContext?.seriesId) {
      return {
        seriesId: null,
        episodeId: null,
        deliverableKind: "standalone",
        shareSeriesSettings: false,
      };
    }
    return null;
  };

  const handleSaveDefault = async () => {
    if (assignmentDraft.mode === "series" && !assignmentDraft.seriesId) {
      setErrorText("シリーズに紐づける場合はシリーズを選択するか新規作成してください。");
      return;
    }
    setBusy(true);
    setErrorText(null);
    try {
      const assignment = buildSubmissionAssignment();
      if (onSaveToDefaultDir) {
        await onSaveToDefaultDir(normalizedFileName, assignment);
      } else if (studio.saveProjectToDefaultFolder) {
        await studio.saveProjectToDefaultFolder(normalizedFileName, assignment);
      }
      onClose();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveOneOff = async () => {
    if (assignmentDraft.mode === "series" && !assignmentDraft.seriesId) {
      setErrorText("シリーズに紐づける場合はシリーズを選択するか新規作成してください。");
      return;
    }
    setBusy(true);
    setErrorText(null);
    try {
      const assignment = buildSubmissionAssignment();
      if (onSaveOneOff) {
        await onSaveOneOff(normalizedFileName, assignment);
      } else if (studio.saveProjectAsOneOff) {
        await studio.saveProjectAsOneOff(normalizedFileName, assignment);
      } else {
        await studio.saveProjectAs();
      }
      onClose();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleClickChangeDefault = async () => {
    setErrorText(null);
    const picker = onPickDirectoryPath ?? studio.pickProjectDirectory;
    if (studio.clientMode === "tauri" && picker) {
      const picked = await picker({
        title: "作品の既定の保存先フォルダを選択",
        defaultPath: defaultDir,
      });
      if (!picked) return;
      await applyDefaultDir(picked);
      return;
    }
    setDefaultDirDraft(defaultDir);
    setEditingDefaultDir((prev) => !prev);
  };

  const applyDefaultDir = async (nextDir: string) => {
    const trimmed = nextDir.trim();
    if (!trimmed) {
      setErrorText("既定の保存先フォルダを入力してください。");
      return;
    }
    setBusy(true);
    setErrorText(null);
    try {
      if (onChangeDefaultDir) {
        await onChangeDefaultDir(trimmed);
      } else {
        await studio.setDefaultProjectsDir?.(trimmed);
      }
      setEditingDefaultDir(false);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSeries = async (title: string): Promise<SeriesRecordDto | null> => {
    if (onCreateSeries) return onCreateSeries(title);
    return (await studio.createProjectSeries?.(title)) ?? null;
  };

  const handleAddEpisode = async (
    seriesId: string,
    title: string,
  ): Promise<SeriesEpisodeRecordDto | null> => {
    if (onAddSeriesEpisode) return onAddSeriesEpisode(seriesId, title);
    return (await studio.addSeriesEpisode?.(seriesId, title)) ?? null;
  };

  return (
    <div
      ref={modalRef}
      data-testid="save-project-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="プロジェクトを保存"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busyRef.current) {
          backdropGuard.onMouseDown(event);
        }
      }}
      onPointerDown={(event) => {
        if (busyRef.current) {
          backdropGuard.reset();
          return;
        }
        backdropGuard.onPointerDown(event);
      }}
      onPointerUp={backdropGuard.onPointerUp}
      onPointerCancel={backdropGuard.onPointerCancel}
    >
      <div
        data-testid="save-project-modal"
        className="max-h-[calc(100vh-32px)] w-[min(580px,calc(100vw-32px))] overflow-y-auto rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] text-[var(--text-primary)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Save className="h-4 w-4 text-[var(--accent-focus)]" strokeWidth={1.7} />
            <h2 className="text-[13px] font-semibold">新しい作品を保存</h2>
          </div>
          <button
            type="button"
            data-testid="save-project-modal-close"
            aria-label="保存ダイアログを閉じる"
            disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
            className="flex h-[24px] w-[24px] items-center justify-center rounded-[3px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="space-y-3 p-4">
          {/* File Name */}
          <div>
            <label
              htmlFor="save-project-filename-input"
              className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]"
            >
              ファイル名 (.sht)
            </label>
            <input
              id="save-project-filename-input"
              data-testid="save-project-filename-input"
              type="text"
              value={fileNameDraft}
              onChange={(e) => setFileNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposingStudioKey(e)) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleSaveDefault();
                }
              }}
              className="h-[30px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 font-mono text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>

          {/* Compact Naming Rule History, A/B Comparison & Drawer Toggles (Issue #1094) */}
          <div
            data-testid="save-project-rules-toolbar"
            className="flex flex-wrap items-center gap-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1.5"
          >
            <button
              type="button"
              data-testid="save-rule-undo-btn"
              disabled={!canUndo || busy}
              title="編集内容を1つ戻す"
              onClick={handleUndo}
              className={`flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
            >
              <Undo2 className="h-3 w-3" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              data-testid="save-rule-redo-btn"
              disabled={!canRedo || busy}
              title="編集内容を1つやり直す"
              onClick={handleRedo}
              className={`flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
            >
              <Redo2 className="h-3 w-3" />
              <span>進む</span>
            </button>
            <span
              data-testid="save-rule-history-count"
              className="text-[10px] text-[var(--text-secondary)] tabular-nums"
              title={`保持中の履歴: ${history.entries.length} 件 / 最大 ${SAVE_PROJECT_RULE_HISTORY_MAX} 手`}
            >
              履歴 {history.index + 1}/{SAVE_PROJECT_RULE_HISTORY_MAX}
            </span>

            <span className="mx-0.5 h-3.5 w-[1px] bg-[var(--border-subtle)]" aria-hidden="true" />

            <button
              type="button"
              data-testid="save-rule-record-a-btn"
              onClick={() => setSnapshotA(currentSnapshot)}
              className="flex h-[24px] items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              案A記録
            </button>
            <button
              type="button"
              data-testid="save-rule-apply-a-btn"
              disabled={!snapshotA}
              onClick={() => snapshotA && applyDraftSnapshot(snapshotA, true)}
              className={`flex h-[24px] items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
            >
              案A
            </button>
            <button
              type="button"
              data-testid="save-rule-record-b-btn"
              onClick={() => setSnapshotB(currentSnapshot)}
              className="flex h-[24px] items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              案B記録
            </button>
            <button
              type="button"
              data-testid="save-rule-apply-b-btn"
              disabled={!snapshotB}
              onClick={() => snapshotB && applyDraftSnapshot(snapshotB, true)}
              className={`flex h-[24px] items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
            >
              案B
            </button>
            {snapshotA && snapshotB && (
              <span
                data-testid="save-rule-ab-diff-badge"
                className="rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)] tabular-nums"
                title={
                  abDiff.fields.length > 0
                    ? `差分項目: ${abDiff.fields.join(", ")}`
                    : "案Aと案Bは同じ内容です"
                }
              >
                差分 {abDiff.count}項目
              </span>
            )}

            <div className="ml-auto flex items-center gap-1.5">
              <button
                type="button"
                data-testid="save-project-rules-toggle"
                aria-expanded={rulesDrawerOpen}
                onClick={() => setRulesDrawerOpen((prev) => !prev)}
                className={`flex h-[24px] items-center gap-1 rounded-[3px] border px-2 text-[10px] ${
                  rulesDrawerOpen
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <BookmarkPlus className="h-3 w-3" />
                <span className="tabular-nums">独自ルール ({customRules.length})</span>
              </button>
              <button
                type="button"
                data-testid="save-project-share-toggle"
                aria-expanded={shareDrawerOpen}
                onClick={() => setShareDrawerOpen((prev) => !prev)}
                className={`flex h-[24px] items-center gap-1 rounded-[3px] border px-2 text-[10px] ${
                  shareDrawerOpen
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Share2 className="h-3 w-3" />
                <span>共有</span>
              </button>
            </div>
          </div>

          {/* Collapsible Custom Save Rules Drawer */}
          {rulesDrawerOpen && (
            <div
              data-testid="save-project-rules-drawer"
              className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
            >
              {corruptNotice && (
                <div
                  role="status"
                  data-testid="save-rule-corrupt-notice"
                  className="flex items-start justify-between gap-2 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  <span>{corruptNotice}</span>
                  <button
                    type="button"
                    aria-label="復旧通知を閉じる"
                    onClick={() => setCorruptNotice(null)}
                    className="shrink-0 rounded-[2px] text-[var(--tone-amber-fg)] hover:opacity-80"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}

              {/* Naming Pattern Builder */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>接頭辞</span>
                  <input
                    type="text"
                    data-testid="save-rule-prefix-input"
                    value={rulePrefix}
                    onChange={(e) => setRulePrefix(e.target.value)}
                    placeholder="例: DLV"
                    className="h-[24px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>区切り</span>
                  <select
                    data-testid="save-rule-separator-select"
                    value={ruleSeparator}
                    onChange={(e) => setRuleSeparator(e.target.value as SaveProjectRuleSeparator)}
                    className="h-[24px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                  >
                    <option value="_">_ (下線)</option>
                    <option value="-">- (ハイフン)</option>
                    <option value="">区切りなし</option>
                  </select>
                </label>
                <div className="flex items-end gap-1.5">
                  <button
                    type="button"
                    data-testid="save-rule-date-toggle"
                    aria-pressed={ruleIncludeDate}
                    onClick={() => setRuleIncludeDate((prev) => !prev)}
                    className={`flex h-[24px] flex-1 items-center justify-center rounded-[3px] border px-1.5 text-[10px] ${
                      ruleIncludeDate
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    日付
                  </button>
                  <button
                    type="button"
                    data-testid="save-rule-version-toggle"
                    aria-pressed={ruleIncludeVersion}
                    onClick={() => setRuleIncludeVersion((prev) => !prev)}
                    className={`flex h-[24px] flex-1 items-center justify-center rounded-[3px] border px-1.5 text-[10px] ${
                      ruleIncludeVersion
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    版数
                  </button>
                </div>
                <div className="flex items-end gap-1">
                  <input
                    type="number"
                    min={1}
                    max={999}
                    disabled={!ruleIncludeVersion}
                    aria-label="版番号"
                    data-testid="save-rule-version-input"
                    value={ruleVersionNumber}
                    onChange={(e) =>
                      setRuleVersionNumber(clampVersionNumber(Number(e.target.value)))
                    }
                    className={`h-[24px] w-12 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLS}`}
                  />
                  <button
                    type="button"
                    data-testid="save-rule-apply-filename-btn"
                    onClick={handleApplyNamingToFileName}
                    className="h-[24px] flex-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    反映
                  </button>
                </div>
              </div>

              {/* Search & Save Form */}
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  type="text"
                  data-testid="save-rule-search-input"
                  value={ruleQuery}
                  onChange={(e) => setRuleQuery(e.target.value)}
                  placeholder="ルール名・メモ・接頭辞・方針で検索"
                  className="h-[26px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] pl-6 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[1fr_1fr_auto]">
                <input
                  type="text"
                  data-testid="save-rule-name-input"
                  value={ruleNameInput}
                  onChange={(e) => setRuleNameInput(e.target.value)}
                  onKeyDown={handleRuleInputKeyDown}
                  placeholder="ルール名 (例: クライアント提出用)"
                  className="h-[26px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <input
                  type="text"
                  data-testid="save-rule-memo-input"
                  value={ruleMemoInput}
                  onChange={(e) => setRuleMemoInput(e.target.value)}
                  onKeyDown={handleRuleInputKeyDown}
                  placeholder="任意メモ (用途・注意点)"
                  className="h-[26px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="save-rule-create-btn"
                  onClick={handleSaveCustomRule}
                  className="flex h-[26px] items-center justify-center rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  ルール保存
                </button>
              </div>

              {ruleNotice && (
                <div
                  role={ruleNotice.kind === "error" ? "alert" : "status"}
                  data-testid="save-rule-notice"
                  className={`rounded-[3px] border px-2 py-1 text-[10px] ${
                    ruleNotice.kind === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {ruleNotice.text}
                </div>
              )}

              {/* Rules List */}
              <div data-testid="save-rule-list" className="max-h-36 space-y-1 overflow-y-auto">
                {filteredRules.map((rule) => (
                  <div
                    key={rule.id}
                    data-testid="save-rule-item"
                    className="flex items-start gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
                  >
                    {!rule.isBuiltIn ? (
                      <button
                        type="button"
                        aria-label={`${rule.label} をお気に入り${rule.favorite ? "解除" : "登録"}`}
                        aria-pressed={rule.favorite}
                        onClick={() => handleToggleFavorite(rule.id)}
                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] ${
                          rule.favorite
                            ? "text-[var(--tone-amber-fg)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--tone-amber-fg)]"
                        }`}
                      >
                        <Star
                          className="h-3 w-3"
                          fill={rule.favorite ? "currentColor" : "none"}
                          strokeWidth={1.7}
                        />
                      </button>
                    ) : (
                      <span className="mt-0.5 shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)]">
                        既定
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => handleApplyRulePreset(rule)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-medium text-[var(--text-primary)]">
                          {rule.label}
                        </span>
                        <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                          {rule.prefix ? `${rule.prefix}${rule.separator}` : ""}名前
                          {rule.includeDate ? `${rule.separator}日付` : ""}
                          {rule.includeVersion
                            ? `${rule.separator}v${String(rule.versionNumber).padStart(2, "0")}`
                            : ""}
                          .sht
                        </span>
                        <span className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)]">
                          {rule.assignmentMode === "series" ? "シリーズ" : "単発"}
                        </span>
                      </div>
                      {rule.memo && (
                        <div className="truncate text-[10px] text-[var(--text-secondary)]">
                          {rule.memo}
                        </div>
                      )}
                    </button>
                    {!rule.isBuiltIn && (
                      <button
                        type="button"
                        aria-label={`${rule.label} を削除`}
                        onClick={() => handleDeleteRule(rule)}
                        className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg-hover)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                ))}
                {filteredRules.length === 0 && (
                  <p className="py-2 text-center text-[10px] text-[var(--text-secondary)]">
                    条件に一致する保存ルールがありません。
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Collapsible 3-Format Share & Safe JSON Import Drawer */}
          {shareDrawerOpen && (
            <div
              data-testid="save-project-share-drawer"
              className="space-y-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex gap-1">
                  {(
                    [
                      { id: "markdown", label: "Markdown" },
                      { id: "csv", label: "CSV" },
                      { id: "json", label: "JSON" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      data-testid={`save-rule-share-tab-${tab.id}`}
                      aria-pressed={shareFormat === tab.id}
                      onClick={() => {
                        setShareFormat(tab.id);
                        setShareNotice(null);
                      }}
                      className={`h-[24px] rounded-[3px] border px-2.5 text-[10px] ${
                        shareFormat === tab.id
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <div className="flex gap-1">
                  <button
                    type="button"
                    data-testid="save-rule-share-copy-btn"
                    onClick={() => void handleCopyShare()}
                    className="flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Copy className="h-3 w-3" />
                    <span>コピー</span>
                  </button>
                  <button
                    type="button"
                    data-testid="save-rule-share-download-btn"
                    onClick={handleDownloadShare}
                    className="flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3 w-3" />
                    <span>書出</span>
                  </button>
                </div>
              </div>

              {shareFormat === "json" && !jsonPackResult.ok ? (
                <div
                  role="status"
                  data-testid="save-rule-share-empty-guard"
                  className="rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1.5 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  {jsonPackResult.error}
                </div>
              ) : (
                <textarea
                  readOnly
                  data-testid="save-rule-share-preview"
                  value={sharePreviewText}
                  rows={4}
                  aria-label="保存ルール仕様表プレビュー"
                  className="w-full resize-none rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              )}

              {shareNotice && (
                <div
                  role={shareNotice.kind === "error" ? "alert" : "status"}
                  data-testid="save-rule-share-notice"
                  className={`rounded-[3px] border px-2 py-1 text-[10px] ${
                    shareNotice.kind === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {shareNotice.text}
                </div>
              )}

              <div className="h-[1px] bg-[var(--border-subtle)]" />

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    htmlFor="save-rule-import-policy"
                    className="shrink-0 text-[10px] font-medium text-[var(--text-secondary)]"
                  >
                    重複時の扱い:
                  </label>
                  <select
                    id="save-rule-import-policy"
                    data-testid="save-rule-import-policy"
                    value={importPolicy}
                    onChange={(e) =>
                      setImportPolicy(e.target.value as SaveProjectRuleImportConflictPolicy)
                    }
                    className="h-[24px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                  >
                    <option value="skip">スキップ</option>
                    <option value="overwrite">上書き</option>
                    <option value="rename">別名保存</option>
                  </select>
                  <input
                    ref={ruleFileInputRef}
                    type="file"
                    accept=".json,application/json"
                    onChange={handleImportFileChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    data-testid="save-rule-import-file-btn"
                    onClick={() => ruleFileInputRef.current?.click()}
                    className="ml-auto flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-3 w-3" />
                    <span>ファイル選択</span>
                  </button>
                  <button
                    type="button"
                    data-testid="save-rule-import-btn"
                    onClick={handleImportJson}
                    className="flex h-[24px] items-center rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    取り込み
                  </button>
                </div>
                <textarea
                  data-testid="save-rule-import-input"
                  value={importJsonText}
                  onChange={(e) => setImportJsonText(e.target.value)}
                  rows={2}
                  placeholder="取り込む JSON 保存ルールパックを貼り付け"
                  className="w-full resize-none rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                {importNotice && (
                  <div
                    role={importNotice.kind === "error" ? "alert" : "status"}
                    data-testid="save-rule-import-notice"
                    className={`rounded-[3px] border px-2 py-1 text-[10px] ${
                      importNotice.kind === "error"
                        ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    }`}
                  >
                    {importNotice.text}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Optional Series & Episode Membership (defaults to Standalone — zero friction!) */}
          <SeriesAssignmentControls
            seriesList={seriesList}
            value={assignmentDraft}
            onChange={setAssignmentDraft}
            onCreateSeries={handleCreateSeries}
            onAddEpisode={handleAddEpisode}
            disabled={busy}
          />

          {/* Default Save Folder */}
          <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                  既定の保存先
                </span>
                <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                  {isCustomDefault ? "カスタム" : "標準"}
                </span>
              </div>
              <button
                type="button"
                data-testid="save-project-change-default-btn"
                disabled={busy}
                onClick={() => void handleClickChangeDefault()}
                className="flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Settings2 className="h-3 w-3 text-[var(--text-secondary)]" />
                <span>変更</span>
              </button>
            </div>

            <div
              data-testid="save-project-default-dir"
              title={defaultDir}
              className="mt-1.5 truncate rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[11px] text-[var(--text-secondary)]"
            >
              {defaultDir}
            </div>

            {editingDefaultDir && (
              <div className="mt-2 flex items-center gap-1.5">
                <input
                  data-testid="save-project-default-dir-input"
                  type="text"
                  value={defaultDirDraft}
                  onChange={(e) => setDefaultDirDraft(e.target.value)}
                  className="h-[26px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="save-project-default-dir-apply-btn"
                  disabled={busy}
                  onClick={() => void applyDefaultDir(defaultDirDraft)}
                  className="h-[26px] rounded-[3px] border enabled:border-transparent bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  適用
                </button>
              </div>
            )}

            <div className="mt-2 text-[10px] text-[var(--text-secondary)]">
              保存フルパス:{" "}
              <span
                data-testid="save-project-full-preview"
                className="font-mono text-[var(--text-secondary)]"
              >
                {fullPreviewPath}
              </span>
            </div>
          </div>

          {errorText && (
            <div
              role="alert"
              className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
            >
              {errorText}
            </div>
          )}

          {/* Actions */}
          <div className="flex flex-col gap-2 pt-1">
            <button
              type="button"
              data-testid="save-project-default-btn"
              disabled={busy}
              onClick={() => void handleSaveDefault()}
              className="flex h-[32px] w-full items-center justify-center gap-1.5 rounded-[4px] border enabled:border-transparent bg-[var(--accent-focus)] px-3 text-[12px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Save className="h-3.5 w-3.5" />
              <span>既定の保存先に保存</span>
            </button>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                data-testid="save-project-oneoff-btn"
                disabled={busy}
                onClick={() => void handleSaveOneOff()}
                className="flex h-[28px] items-center gap-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 text-[11px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <FolderOpen className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <span>今回だけ別の場所に保存...</span>
              </button>
              <span className="text-[10px] text-[var(--text-secondary)]">
                既定の保存先は変更されません
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
