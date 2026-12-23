import {
  AlertCircle,
  Clapperboard,
  Clock,
  Copy,
  Download,
  FileUp,
  FileVideo,
  Film,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  HardDrive,
  History,
  Layers,
  Pencil,
  Pin,
  Plus,
  Redo2,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Tag,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { blurFocusedTextEntryInModal, createLifoSubEditorStack } from "../../app/modalFocusGuards";
import {
  isImeComposingStudioKey,
  useStudioBackdropCloseGuard,
} from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  DiscoveredProjectFileDto_Serialize,
  ProductionDeliverableKindDto,
  ProjectHubSnapshotDto_Serialize,
  SeriesEpisodeRecordDto,
  SeriesRecordDto,
} from "../../generated/bindings";
import {
  SeriesAssignmentControls,
  type SeriesAssignmentDraft,
} from "../project/SeriesAssignmentControls";
import { SeriesBoardView } from "../project/SeriesBoardView";
import {
  computeDuplicateProjectTitles,
  formatEpisodeBadgeLabel,
  getDeliverableBadgeClass,
  getDeliverableKindLabel,
  isStandaloneProject,
} from "../project/seriesProductionModel";
import {
  addProjectHubTag,
  buildDuplicatedProjectEntry,
  computeDuplicateFileNames,
  countProjectsForFilter,
  DEFAULT_BROWSER_PROJECTS_DIR,
  filterProjectHubEntries,
  formatProjectModifiedLabel,
  loadProjectHubMeta,
  PROJECT_HUB_SORT_OPTIONS,
  PROJECT_QUICK_START_TEMPLATES,
  type ProjectHubFilter,
  type ProjectHubSortOrder,
  type ProjectHubUserMeta,
  type ProjectQuickStartTemplate,
  removeProjectHubTag,
  saveProjectHubMeta,
  sortProjectHubEntries,
  togglePinnedProjectPath,
} from "./projectHubModel";
import {
  addCustomTemplate,
  createEmptyHubHistory,
  deleteCustomTemplate,
  exportProjectHubByFormat,
  getTemplatePurposeLabel,
  importProjectHubJson,
  loadCustomTemplatesState,
  type ProjectHubCustomTemplatesState,
  type ProjectHubHistoryStack,
  type ProjectHubImportPolicy,
  type ProjectHubShareFormat,
  pushHubHistory,
  type ResolvedTemplateEntry,
  redoHubHistory,
  resolveAllTemplates,
  resolvedTemplateToQuickStart,
  type SeriesAssignmentPayload,
  saveCustomTemplatesState,
  type TemplatePurposeKind,
  toggleTemplateFavorite,
  undoHubHistory,
  updateCustomTemplate,
} from "./projectHubTemplatesStore";

export interface OpenProjectModalProps {
  open: boolean;
  studio: StudioStateController;
  snapshot?: ProjectHubSnapshotDto_Serialize | null;
  initialFilter?: ProjectHubFilter;
  onClose: () => void;
  onOpenPath?: (path: string) => void | Promise<void>;
  onBrowseOtherFile?: () => void | Promise<void>;
  onChangeDefaultDir?: (dir: string) => void | Promise<void>;
  onAddRegisteredFolder?: (path: string, label?: string) => void | Promise<void>;
  onRemoveRegisteredFolder?: (folderIdOrPath: string) => void | Promise<void>;
  onCreateSeries?: (title: string) => Promise<SeriesRecordDto | null>;
  onRenameSeries?: (seriesId: string, newTitle: string) => void | Promise<void>;
  onAddSeriesEpisode?: (seriesId: string, title: string) => Promise<SeriesEpisodeRecordDto | null>;
  onRenameSeriesEpisode?: (
    seriesId: string,
    episodeId: string,
    newTitle: string,
  ) => void | Promise<void>;
  onReorderSeriesEpisodes?: (seriesId: string, orderedEpisodeIds: string[]) => void | Promise<void>;
  onAssignFileProduction?: (input: {
    path: string;
    seriesId: string | null;
    episodeId: string | null;
    deliverableKind: ProductionDeliverableKindDto;
    shareSeriesSettings: boolean;
  }) => void | Promise<void>;
  onPickDirectoryPath?: (options: {
    title: string;
    defaultPath?: string;
  }) => Promise<string | null>;
  onRefresh?: () => void | Promise<void>;
  onDuplicateProject?: (
    source: DiscoveredProjectFileDto_Serialize,
    duplicate: DiscoveredProjectFileDto_Serialize,
  ) => void | Promise<void>;
  onCreateFromTemplate?: (template: ProjectQuickStartTemplate) => void | Promise<void>;
}

const EMPTY_SNAPSHOT: ProjectHubSnapshotDto_Serialize = {
  defaultProjectsDir: DEFAULT_BROWSER_PROJECTS_DIR,
  defaultProjectsDirIsCustom: false,
  registeredFolders: [],
  recentProjects: [],
  lastOpenedProjectPath: null,
  dialogDirs: {
    projectOpen: null,
    projectSave: null,
    mediaImport: null,
    exportOutput: null,
  },
  projects: [],
  series: [],
};

const UTF8_ENCODER = new TextEncoder();
const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
const ALLOWED_JSON_MIME_TYPES = new Set(["application/json", "text/json", "text/plain"]);
const MULTI_LINE_JSON_KEYS = new Set(["memo", "script", "qualityNotes", "prompt"]);

function utf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

function hasControlChar(text: string, allowMultiline: boolean): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (allowMultiline && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      continue;
    }
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

function validateTextEntry(
  raw: string,
  fieldLabel: string,
  maxChars: number,
  maxBytes: number,
  options?: { required?: boolean; multiline?: boolean },
): string | null {
  if (hasControlChar(raw, Boolean(options?.multiline))) {
    return `${fieldLabel}に使用できない制御文字が含まれています。`;
  }
  const trimmed = raw.trim();
  if (options?.required && trimmed.length === 0) {
    return `${fieldLabel}を入力してください。`;
  }
  if (trimmed.length > maxChars) {
    return `${fieldLabel}は ${maxChars} 文字以内で入力してください。`;
  }
  if (utf8ByteLength(trimmed) > maxBytes) {
    return `${fieldLabel}は UTF-8 で ${maxBytes} バイト以内で入力してください。`;
  }
  return null;
}

function validateDecodedJsonValue(value: unknown, keyName?: string): string | null {
  if (typeof value === "string") {
    const isMultiline = keyName !== undefined && MULTI_LINE_JSON_KEYS.has(keyName);
    if (hasControlChar(value, isMultiline)) {
      return `共有 JSON の「${keyName ?? "値"}」に使用できない制御文字が含まれています。`;
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const err = validateDecodedJsonValue(item, keyName);
      if (err) return err;
    }
    return null;
  }
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (keyName === "templates") {
      if (typeof rec.label === "string") {
        const labelErr = validateTextEntry(rec.label, "テンプレート名", 40, 160, {
          required: true,
        });
        if (labelErr) return labelErr;
      }
      if (typeof rec.memo === "string") {
        const memoErr = validateTextEntry(rec.memo, "テンプレートメモ", 160, 640, {
          multiline: true,
        });
        if (memoErr) return memoErr;
      }
      if (typeof rec.defaultTitle === "string") {
        const titleErr = validateTextEntry(rec.defaultTitle, "既定作品名", 60, 240);
        if (titleErr) return titleErr;
      }
    }
    for (const [k, v] of Object.entries(rec)) {
      const err = validateDecodedJsonValue(v, k);
      if (err) return err;
    }
  }
  return null;
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below for restricted or headless contexts
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    try {
      textarea.select();
      return document.execCommand("copy");
    } finally {
      textarea.parentNode?.removeChild(textarea);
    }
  } catch {
    return false;
  }
}

function isSelectElementFocused(): boolean {
  return typeof document !== "undefined" && document.activeElement?.tagName === "SELECT";
}

function withOccurrenceKeys(items: readonly string[]): Array<{ value: string; key: string }> {
  const counts = new Map<string, number>();
  return items.map((value) => {
    const next = (counts.get(value) ?? 0) + 1;
    counts.set(value, next);
    return { value, key: `${value}__${next}` };
  });
}

export function OpenProjectModal({
  open,
  studio,
  snapshot,
  initialFilter,
  onClose,
  onOpenPath,
  onBrowseOtherFile,
  onChangeDefaultDir,
  onAddRegisteredFolder,
  onRemoveRegisteredFolder,
  onCreateSeries,
  onRenameSeries,
  onAddSeriesEpisode,
  onRenameSeriesEpisode,
  onReorderSeriesEpisodes,
  onAssignFileProduction,
  onPickDirectoryPath,
  onRefresh,
  onDuplicateProject,
  onCreateFromTemplate,
}: OpenProjectModalProps) {
  const hub = snapshot ?? studio.projectHub ?? EMPTY_SNAPSHOT;
  const seriesList = hub.series ?? [];

  const [filter, setFilter] = useState<ProjectHubFilter>(initialFilter ?? { kind: "all" });
  const [searchQuery, setSearchQuery] = useState("");
  const [hubMeta, setHubMeta] = useState<ProjectHubUserMeta>(() => loadProjectHubMeta());
  const [templatesState, setTemplatesState] = useState<ProjectHubCustomTemplatesState>(() =>
    loadCustomTemplatesState(),
  );
  const [hubHistory, setHubHistory] = useState<ProjectHubHistoryStack>(() =>
    createEmptyHubHistory(),
  );
  const [templateSearch, setTemplateSearch] = useState("");
  const [showCustomTemplateDrawer, setShowCustomTemplateDrawer] = useState(false);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [tplLabelDraft, setTplLabelDraft] = useState("");
  const [tplMemoDraft, setTplMemoDraft] = useState("");
  const [tplWidthDraft, setTplWidthDraft] = useState("1920");
  const [tplHeightDraft, setTplHeightDraft] = useState("1080");
  const [tplFpsDraft, setTplFpsDraft] = useState("30");
  const [tplPurposeDraft, setTplPurposeDraft] = useState<TemplatePurposeKind>("video");
  const [tplFavoriteDraft, setTplFavoriteDraft] = useState(false);
  const [tplFormError, setTplFormError] = useState<string | null>(null);
  const [showShareDrawer, setShowShareDrawer] = useState(false);
  const [shareFormat, setShareFormat] = useState<ProjectHubShareFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<ProjectHubImportPolicy>("skip");
  const [importDraft, setImportDraft] = useState("");
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const importFileInputRef = useRef<HTMLInputElement>(null);
  const importFileReadGenRef = useRef(0);
  const activeFileReaderRef = useRef<FileReader | null>(null);
  const activeObjectUrlsRef = useRef<Set<string>>(new Set());
  const escapeLatchRef = useRef(false);
  const mountedRef = useRef(true);
  const [duplicatedEntries, setDuplicatedEntries] = useState<DiscoveredProjectFileDto_Serialize[]>(
    [],
  );
  const [tagEditorPath, setTagEditorPath] = useState<string | null>(null);
  const [newTagDraft, setNewTagDraft] = useState("");
  const [tagError, setTagError] = useState<string | null>(null);
  const [hubNotice, setHubNotice] = useState<string | null>(null);
  const [editingDefaultDir, setEditingDefaultDir] = useState(false);
  const [defaultDirDraft, setDefaultDirDraft] = useState(hub.defaultProjectsDir);
  const [addingFolder, setAddingFolder] = useState(false);
  const [newFolderPath, setNewFolderPath] = useState("");
  const [newFolderLabel, setNewFolderLabel] = useState("");
  const [addingSeries, setAddingSeries] = useState(false);
  const [newSeriesTitle, setNewSeriesTitle] = useState("");
  const [editingCardPath, setEditingCardPath] = useState<string | null>(null);
  const [cardAssignmentDraft, setCardAssignmentDraft] = useState<SeriesAssignmentDraft | null>(
    null,
  );
  const [searchWarning, setSearchWarning] = useState<string | null>(null);
  const [templateSearchWarning, setTemplateSearchWarning] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const modalRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const setBusySync = (next: boolean) => {
    busyRef.current = next;
    if (mountedRef.current) setBusy(next);
  };
  useEffect(() => {
    mountedRef.current = true;
    const urls = activeObjectUrlsRef.current;
    return () => {
      mountedRef.current = false;
      importFileReadGenRef.current += 1;
      if (activeFileReaderRef.current) {
        try {
          activeFileReaderRef.current.abort();
        } catch {
          // Ignore abort errors during unmount
        }
        activeFileReaderRef.current = null;
      }
      for (const url of urls) {
        URL.revokeObjectURL(url);
      }
      urls.clear();
    };
  }, []);
  const backdropCloseRef = useRef(() => {
    if (busyRef.current) return;
    onCloseRef.current();
  });
  backdropCloseRef.current = () => {
    if (busyRef.current) return;
    onCloseRef.current();
  };
  const backdropGuard = useStudioBackdropCloseGuard(open, backdropCloseRef);

  type SubEditorId =
    | "defaultDir"
    | "addFolder"
    | "addSeries"
    | "cardAssign"
    | "tagEditor"
    | "customTemplate"
    | "shareDrawer";
  const subEditorStackRef = useRef(createLifoSubEditorStack<SubEditorId>());

  // 各サブ編集欄を個別に同期し、既に開いている別欄のスタック順位を崩さない真の LIFO を保つ
  useEffect(() => {
    subEditorStackRef.current.syncOpen("defaultDir", open && editingDefaultDir);
  }, [open, editingDefaultDir]);

  useEffect(() => {
    subEditorStackRef.current.syncOpen("addFolder", open && addingFolder);
  }, [open, addingFolder]);

  useEffect(() => {
    subEditorStackRef.current.syncOpen("addSeries", open && addingSeries);
  }, [open, addingSeries]);

  useEffect(() => {
    subEditorStackRef.current.syncOpen("cardAssign", open && editingCardPath !== null);
  }, [open, editingCardPath]);

  useEffect(() => {
    subEditorStackRef.current.syncOpen("tagEditor", open && tagEditorPath !== null);
  }, [open, tagEditorPath]);

  useEffect(() => {
    subEditorStackRef.current.syncOpen("customTemplate", open && showCustomTemplateDrawer);
  }, [open, showCustomTemplateDrawer]);

  useEffect(() => {
    subEditorStackRef.current.syncOpen("shareDrawer", open && showShareDrawer);
  }, [open, showShareDrawer]);

  useEffect(() => {
    if (!open) {
      escapeLatchRef.current = false;
      importFileReadGenRef.current += 1;
      if (activeFileReaderRef.current) {
        try {
          activeFileReaderRef.current.abort();
        } catch {
          // Ignore abort errors on close
        }
        activeFileReaderRef.current = null;
      }
      subEditorStackRef.current.clear();
      setEditingDefaultDir(false);
      setAddingFolder(false);
      setAddingSeries(false);
      setEditingCardPath(null);
      setCardAssignmentDraft(null);
      setTagEditorPath(null);
      setNewTagDraft("");
      setTagError(null);
      setShowCustomTemplateDrawer(false);
      setEditingTemplateId(null);
      setTplFormError(null);
      setShowShareDrawer(false);
      setShareNotice(null);
      setShareError(null);
      setSearchWarning(null);
      setTemplateSearchWarning(null);
    }
    return () => {
      subEditorStackRef.current.clear();
    };
  }, [open]);

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        escapeLatchRef.current = false;
      }
    };
    const handleBlur = () => {
      escapeLatchRef.current = false;
    };
    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
        escapeLatchRef.current = false;
      }
    };
    window.addEventListener("keyup", handleKeyUp, true);
    window.addEventListener("blur", handleBlur);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    return () => {
      escapeLatchRef.current = false;
      window.removeEventListener("keyup", handleKeyUp, true);
      window.removeEventListener("blur", handleBlur);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      if (busyRef.current) return;
      if (isSelectElementFocused()) return;
      if (escapeLatchRef.current) return;
      escapeLatchRef.current = true;
      const latestSub = subEditorStackRef.current.popLatest();
      if (latestSub === "defaultDir") {
        setEditingDefaultDir(false);
        return;
      }
      if (latestSub === "addFolder") {
        setAddingFolder(false);
        return;
      }
      if (latestSub === "addSeries") {
        setAddingSeries(false);
        return;
      }
      if (latestSub === "cardAssign") {
        setEditingCardPath(null);
        setCardAssignmentDraft(null);
        return;
      }
      if (latestSub === "tagEditor") {
        setTagEditorPath(null);
        setNewTagDraft("");
        setTagError(null);
        return;
      }
      if (latestSub === "customTemplate") {
        setShowCustomTemplateDrawer(false);
        setEditingTemplateId(null);
        setTplFormError(null);
        return;
      }
      if (latestSub === "shareDrawer") {
        setShowShareDrawer(false);
        setShareNotice(null);
        setShareError(null);
        return;
      }
      if (blurFocusedTextEntryInModal(modalRef.current)) return;
      onCloseRef.current();
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setActionError(null);
    setDefaultDirDraft(hub.defaultProjectsDir);
    if (initialFilter) {
      setFilter(initialFilter);
    } else if (typeof window !== "undefined") {
      const viewParam = new URLSearchParams(window.location.search).get("view");
      if (viewParam === "series" && seriesList.length > 0) {
        setFilter({ kind: "series", seriesId: seriesList[0].id });
      } else if (viewParam === "standalone") {
        setFilter({ kind: "standalone" });
      }
    }
  }, [open, hub.defaultProjectsDir, initialFilter, seriesList]);

  useEffect(() => {
    if (!open) return;
    if (onRefresh) {
      void onRefresh();
    } else {
      void studio.refreshProjectHub?.();
    }
  }, [open, onRefresh, studio.refreshProjectHub]);

  const allProjects = useMemo(() => {
    const existingSet = new Set(hub.projects.map((p) => p.canonicalPath));
    const extras = duplicatedEntries.filter((d) => !existingSet.has(d.canonicalPath));
    return extras.length > 0 ? [...extras, ...hub.projects] : hub.projects;
  }, [hub.projects, duplicatedEntries]);

  const filteredProjects = useMemo(() => {
    const filtered = filterProjectHubEntries(allProjects, filter, searchQuery, hubMeta);
    return sortProjectHubEntries(filtered, hubMeta.sortOrder, hubMeta.pinnedPaths);
  }, [allProjects, filter, searchQuery, hubMeta]);

  const resolvedTemplates = useMemo(
    () => resolveAllTemplates(templatesState, templateSearch),
    [templatesState, templateSearch],
  );
  const totalTemplateCount =
    PROJECT_QUICK_START_TEMPLATES.length + templatesState.customTemplates.length;

  const shareExportText = useMemo(
    () =>
      showShareDrawer
        ? exportProjectHubByFormat(shareFormat, filteredProjects, hubMeta, templatesState)
        : "",
    [showShareDrawer, shareFormat, filteredProjects, hubMeta, templatesState],
  );

  const canUndoHub = hubHistory.past.length > 0;
  const canRedoHub = hubHistory.future.length > 0;

  const duplicateFileNames = useMemo(() => computeDuplicateFileNames(allProjects), [allProjects]);
  const duplicateTitles = useMemo(() => computeDuplicateProjectTitles(allProjects), [allProjects]);

  const lastOpenedEntry = useMemo<DiscoveredProjectFileDto_Serialize | null>(() => {
    const byFlag = allProjects.find((item) => item.isLastOpened);
    if (byFlag) return byFlag;
    if (hub.lastOpenedProjectPath) {
      return allProjects.find((item) => item.path === hub.lastOpenedProjectPath) ?? null;
    }
    return null;
  }, [allProjects, hub.lastOpenedProjectPath]);

  const allCount = allProjects.length;
  const pinnedCount = useMemo(
    () => countProjectsForFilter(allProjects, { kind: "pinned" }, hubMeta),
    [allProjects, hubMeta],
  );
  const standaloneCount = useMemo(
    () => countProjectsForFilter(allProjects, { kind: "standalone" }, hubMeta),
    [allProjects, hubMeta],
  );
  const recentCount = useMemo(
    () => countProjectsForFilter(allProjects, { kind: "recent" }, hubMeta),
    [allProjects, hubMeta],
  );
  const defaultCount = useMemo(
    () => countProjectsForFilter(allProjects, { kind: "default" }, hubMeta),
    [allProjects, hubMeta],
  );

  const activeSeries: SeriesRecordDto | null =
    filter.kind === "series"
      ? (seriesList.find((item) => item.id === filter.seriesId) ?? null)
      : null;

  if (!open) return null;

  const updateHubMeta = (next: ProjectHubUserMeta) => {
    setHubHistory((prev) => pushHubHistory(prev, { hubMeta, templatesState }));
    setHubMeta(next);
    saveProjectHubMeta(next);
  };

  const commitTemplatesState = (next: ProjectHubCustomTemplatesState) => {
    setHubHistory((prev) => pushHubHistory(prev, { hubMeta, templatesState }));
    setTemplatesState(next);
    saveCustomTemplatesState(next);
  };

  const applyAssignmentPayload = async (payload: SeriesAssignmentPayload) => {
    if (onAssignFileProduction) {
      await onAssignFileProduction(payload);
    } else {
      await studio.assignProjectFileProduction?.(payload);
    }
  };

  const handleUndoHub = async () => {
    if (busyRef.current || !canUndoHub) return;
    const res = undoHubHistory(hubHistory, { hubMeta, templatesState });
    if (!res.snapshot) return;
    setActionError(null);
    if (res.assignmentToApply) {
      setBusySync(true);
      try {
        await applyAssignmentPayload(res.assignmentToApply);
      } catch (err) {
        if (mountedRef.current) setActionError(err instanceof Error ? err.message : String(err));
        return;
      } finally {
        setBusySync(false);
      }
    }
    if (!mountedRef.current) return;
    setHubHistory(res.stack);
    setHubMeta(res.snapshot.hubMeta);
    saveProjectHubMeta(res.snapshot.hubMeta);
    setTemplatesState(res.snapshot.templatesState);
    saveCustomTemplatesState(res.snapshot.templatesState);
    setHubNotice("直前の整理操作を取り消しました");
  };

  const handleRedoHub = async () => {
    if (busyRef.current || !canRedoHub) return;
    const res = redoHubHistory(hubHistory, { hubMeta, templatesState });
    if (!res.snapshot) return;
    setActionError(null);
    if (res.assignmentToApply) {
      setBusySync(true);
      try {
        await applyAssignmentPayload(res.assignmentToApply);
      } catch (err) {
        if (mountedRef.current) setActionError(err instanceof Error ? err.message : String(err));
        return;
      } finally {
        setBusySync(false);
      }
    }
    if (!mountedRef.current) return;
    setHubHistory(res.stack);
    setHubMeta(res.snapshot.hubMeta);
    saveProjectHubMeta(res.snapshot.hubMeta);
    setTemplatesState(res.snapshot.templatesState);
    saveCustomTemplatesState(res.snapshot.templatesState);
    setHubNotice("取り消した整理操作をやり直しました");
  };

  const openNewCustomTemplateDrawer = () => {
    if (showCustomTemplateDrawer && editingTemplateId === null) {
      setShowCustomTemplateDrawer(false);
      return;
    }
    setEditingTemplateId(null);
    setTplLabelDraft("");
    setTplMemoDraft("");
    setTplWidthDraft("1920");
    setTplHeightDraft("1080");
    setTplFpsDraft("30");
    setTplPurposeDraft("video");
    setTplFavoriteDraft(false);
    setTplFormError(null);
    setShowCustomTemplateDrawer(true);
  };

  const openEditCustomTemplateDrawer = (entry: ResolvedTemplateEntry) => {
    if (entry.isBuiltIn) return;
    setEditingTemplateId(entry.id);
    setTplLabelDraft(entry.label);
    setTplMemoDraft(entry.memo);
    setTplWidthDraft(String(entry.width));
    setTplHeightDraft(String(entry.height));
    setTplFpsDraft(String(entry.fps));
    setTplPurposeDraft(entry.purpose);
    setTplFavoriteDraft(entry.favorite);
    setTplFormError(null);
    setShowCustomTemplateDrawer(true);
  };

  const handleSaveCustomTemplate = () => {
    const labelErr = validateTextEntry(tplLabelDraft, "テンプレート名", 40, 160, {
      required: true,
    });
    if (labelErr) {
      setTplFormError(labelErr);
      return;
    }
    const memoErr = validateTextEntry(tplMemoDraft, "テンプレートメモ", 160, 640, {
      multiline: true,
    });
    if (memoErr) {
      setTplFormError(memoErr);
      return;
    }
    const width = Number(tplWidthDraft);
    const height = Number(tplHeightDraft);
    const fps = Number(tplFpsDraft);
    const draft = {
      label: tplLabelDraft.trim(),
      memo: tplMemoDraft.trim(),
      width,
      height,
      fps,
      purpose: tplPurposeDraft,
      favorite: tplFavoriteDraft,
    };
    const res = editingTemplateId
      ? updateCustomTemplate(templatesState, editingTemplateId, draft)
      : addCustomTemplate(templatesState, draft);
    if (!res.ok || !res.template) {
      setTplFormError(
        res.reason === "empty_label"
          ? "テンプレート名を入力してください。"
          : res.reason === "duplicate_label"
            ? "同じ名前のテンプレートはすでに登録されています。"
            : res.reason === "invalid_dimensions"
              ? "幅・高さは 16〜16384 の整数で入力してください。"
              : res.reason === "invalid_fps"
                ? "FPS は 1〜240 の整数で入力してください。"
                : "既定テンプレートは変更できません。",
      );
      return;
    }
    commitTemplatesState(res.state);
    setShowCustomTemplateDrawer(false);
    setEditingTemplateId(null);
    setTplFormError(null);
    setHubNotice(
      editingTemplateId
        ? `テンプレート「${res.template.label}」を更新しました`
        : `自作テンプレート「${res.template.label}」を保存しました`,
    );
  };

  const handleDeleteCustomTemplate = (entry: ResolvedTemplateEntry) => {
    if (entry.isBuiltIn) return;
    const res = deleteCustomTemplate(templatesState, entry.id);
    if (!res.ok) return;
    commitTemplatesState(res.state);
    if (editingTemplateId === entry.id) {
      setShowCustomTemplateDrawer(false);
      setEditingTemplateId(null);
    }
    setHubNotice(`自作テンプレート「${entry.label}」を削除しました`);
  };

  const handleToggleFavoriteTemplate = (entry: ResolvedTemplateEntry) => {
    const next = toggleTemplateFavorite(templatesState, entry.id);
    commitTemplatesState(next);
    setHubNotice(
      entry.favorite
        ? `「${entry.label}」のお気に入りを解除しました`
        : `「${entry.label}」をお気に入り固定しました`,
    );
  };

  const handleCopyShareExport = async () => {
    setShareError(null);
    setShareNotice(null);
    const ok = await copyTextWithFallback(shareExportText);
    if (!mountedRef.current) return;
    if (ok) {
      setShareNotice("クリップボードへコピーしました");
    } else {
      setShareError(
        "クリップボードへのコピーに失敗しました。書き出しプレビューから手動でコピーしてください。",
      );
    }
  };

  const handleDownloadShareExport = () => {
    setShareError(null);
    setShareNotice(null);
    let url: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    try {
      const ext = shareFormat === "markdown" ? "md" : shareFormat === "csv" ? "csv" : "json";
      const mime =
        shareFormat === "markdown"
          ? "text/markdown;charset=utf-8"
          : shareFormat === "csv"
            ? "text/csv;charset=utf-8"
            : "application/json;charset=utf-8";
      const blob = new Blob([shareExportText], { type: mime });
      url = URL.createObjectURL(blob);
      activeObjectUrlsRef.current.add(url);
      anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `project-hub-ledger.${ext}`;
      document.body.appendChild(anchor);
      anchor.click();
      setShareNotice(`project-hub-ledger.${ext} を保存しました`);
    } catch {
      setShareError("ファイルの保存に失敗しました。");
    } finally {
      if (anchor?.parentNode) {
        anchor.parentNode.removeChild(anchor);
      }
      if (url) {
        URL.revokeObjectURL(url);
        activeObjectUrlsRef.current.delete(url);
      }
    }
  };

  const handleApplyJsonImport = () => {
    setShareError(null);
    setShareNotice(null);
    if (!importDraft.trim()) {
      setShareError("取り込む共有 JSON データを入力してください。");
      return;
    }
    if (utf8ByteLength(importDraft) > MAX_IMPORT_FILE_BYTES) {
      setShareError("共有 JSON データが大きすぎます（上限 2MB）。");
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(importDraft);
    } catch {
      setShareError("JSON の形式が正しくありません。内容を確認してください。");
      return;
    }
    const validationErr = validateDecodedJsonValue(parsed);
    if (validationErr) {
      setShareError(validationErr);
      return;
    }
    const res = importProjectHubJson(templatesState, importDraft, importPolicy);
    if (!res.ok) {
      setShareError(res.error ?? "共有 JSON を読み込めませんでした。");
      return;
    }
    const appliedCount = res.addedCount + res.overwrittenCount + res.renamedCount;
    const parts = [
      `追加 ${res.addedCount}`,
      `上書き ${res.overwrittenCount}`,
      `別名 ${res.renamedCount}`,
      `見送り ${res.skippedCount}`,
    ];
    if (res.protectedBuiltInCount > 0) {
      parts.push(`既定保護 ${res.protectedBuiltInCount}`);
    }
    if (res.sanitizedCount > 0) {
      parts.push(`補正 ${res.sanitizedCount}`);
    }
    if (appliedCount === 0) {
      setShareError(
        `取り込める新しい変更がありませんでした（${parts.join(" / ")}）。入力内容は保持しています。`,
      );
      return;
    }
    commitTemplatesState(res.state);
    setShareNotice(`取り込み完了（${parts.join(" / ")}）`);
    setImportDraft("");
  };

  const handlePickImportFile = (file: File | null) => {
    if (!file) return;
    setShareError(null);
    setShareNotice(null);
    if (!file.name.toLowerCase().endsWith(".json")) {
      setShareError("拡張子が .json の共有ファイルを選択してください。入力内容は保持しています。");
      return;
    }
    const mime = file.type.trim().toLowerCase();
    if (mime && !ALLOWED_JSON_MIME_TYPES.has(mime) && mime !== "application/octet-stream") {
      setShareError("JSON 形式以外のファイルは読み込めません。入力内容は保持しています。");
      return;
    }
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setShareError("共有ファイルが大きすぎます（上限 2MB）。入力内容は保持しています。");
      return;
    }

    const gen = importFileReadGenRef.current + 1;
    importFileReadGenRef.current = gen;
    if (activeFileReaderRef.current) {
      try {
        activeFileReaderRef.current.abort();
      } catch {
        // Ignore abort error from superseded read
      }
      activeFileReaderRef.current = null;
    }

    const reader = new FileReader();
    activeFileReaderRef.current = reader;

    reader.onload = () => {
      if (importFileReadGenRef.current !== gen || !mountedRef.current) return;
      activeFileReaderRef.current = null;
      if (typeof reader.result !== "string") {
        setShareError("ファイル内容を文字列として読み込めませんでした。入力内容は保持しています。");
        return;
      }
      const text = reader.result;
      if (utf8ByteLength(text) > MAX_IMPORT_FILE_BYTES) {
        setShareError("読み込んだデータが大きすぎます（上限 2MB）。入力内容は保持しています。");
        return;
      }
      setImportDraft(text);
      setShareNotice("共有ファイルを読み込み欄へ反映しました。「読込」で確定します。");
    };
    reader.onerror = () => {
      if (importFileReadGenRef.current !== gen || !mountedRef.current) return;
      activeFileReaderRef.current = null;
      setShareError("ファイルの読み込みに失敗しました。入力内容は保持しています。");
    };
    reader.onabort = () => {
      if (importFileReadGenRef.current !== gen || !mountedRef.current) return;
      activeFileReaderRef.current = null;
      setShareError("ファイルの読み込みが中断されました。入力内容は保持しています。");
    };
    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (importFileReadGenRef.current === gen && mountedRef.current) {
        activeFileReaderRef.current = null;
        setShareError("ファイルの読み込みを開始できませんでした。入力内容は保持しています。");
      }
    }
  };

  const handleTogglePin = (item: DiscoveredProjectFileDto_Serialize) => {
    const next = togglePinnedProjectPath(hubMeta, item.canonicalPath);
    updateHubMeta(next);
    const nowPinned = next.pinnedPaths.includes(item.canonicalPath);
    setHubNotice(
      nowPinned
        ? `「${item.title}」をピン留めしました`
        : `「${item.title}」のピン留めを解除しました`,
    );
  };

  const handleAddTag = (item: DiscoveredProjectFileDto_Serialize, rawTag: string) => {
    const err = validateTextEntry(rawTag, "タグ名", 40, 120, { required: true });
    if (err) {
      setTagError(err);
      return;
    }
    const res = addProjectHubTag(hubMeta, item.canonicalPath, rawTag.trim());
    if (!res.added) {
      setTagError(
        res.rejectedReason === "empty"
          ? "タグ名を入力してください。"
          : "同じタグはすでに登録されています。",
      );
      return;
    }
    updateHubMeta(res.meta);
    setNewTagDraft("");
    setTagError(null);
  };

  const handleRemoveTag = (item: DiscoveredProjectFileDto_Serialize, tag: string) => {
    updateHubMeta(removeProjectHubTag(hubMeta, item.canonicalPath, tag));
  };

  const handleDuplicateProject = async (item: DiscoveredProjectFileDto_Serialize) => {
    if (busyRef.current) return;
    setBusySync(true);
    setActionError(null);
    try {
      const dup = buildDuplicatedProjectEntry(item, allProjects);
      if (mountedRef.current) {
        setDuplicatedEntries((prev) => [dup, ...prev]);
      }
      if (onDuplicateProject) {
        await onDuplicateProject(item, dup);
      }
      if (mountedRef.current) {
        setHubNotice(`「${dup.title}」を複製しました`);
      }
    } catch (err) {
      if (mountedRef.current) setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusySync(false);
    }
  };

  const handleCreateFromTemplate = async (entry: ResolvedTemplateEntry) => {
    if (busyRef.current) return;
    const template = resolvedTemplateToQuickStart(entry);
    setBusySync(true);
    setActionError(null);
    try {
      if (onCreateFromTemplate) {
        await onCreateFromTemplate(template);
      } else {
        await studio.createNewProject(
          {
            id: template.aspectPresetId,
            label: template.label,
            shortLabel: template.label,
            width: template.width,
            height: template.height,
            fps: template.fps,
          },
          template.defaultTitle,
        );
        await studio.switchWorkspace?.(template.workspace);
        if (template.targetView === "audio" && typeof document !== "undefined") {
          const audioTab = document.querySelector('[data-testid="workspace-tab-audio"]');
          if (audioTab instanceof HTMLButtonElement) {
            audioTab.click();
          }
        }
      }
      onCloseRef.current();
    } catch (err) {
      if (mountedRef.current) setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusySync(false);
    }
  };

  const handleOpenProjectPath = async (path: string) => {
    if (busyRef.current) return;
    setBusySync(true);
    setActionError(null);
    try {
      const localDup = duplicatedEntries.find((item) => item.canonicalPath === path);
      if (onOpenPath) {
        await onOpenPath(path);
      } else if (localDup) {
        await studio.createNewProject(
          {
            id:
              localDup.height > localDup.width
                ? "vertical_9_16"
                : localDup.width === localDup.height
                  ? "square_1_1"
                  : "landscape_16_9",
            label: localDup.title,
            shortLabel: localDup.title,
            width: localDup.width,
            height: localDup.height,
            fps: localDup.fps,
          },
          localDup.title,
        );
      } else if (studio.openProjectFromHub) {
        await studio.openProjectFromHub(path);
      } else {
        await studio.openProject(path);
      }
      onCloseRef.current();
    } catch (err) {
      if (mountedRef.current) setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusySync(false);
    }
  };

  const handleBrowseOther = async () => {
    if (busyRef.current) return;
    setBusySync(true);
    setActionError(null);
    try {
      if (onBrowseOtherFile) {
        await onBrowseOtherFile();
      } else if (studio.browseProjectFromOtherLocation) {
        await studio.browseProjectFromOtherLocation();
      } else {
        await studio.openProject();
      }
      onCloseRef.current();
    } catch (err) {
      if (mountedRef.current) setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusySync(false);
    }
  };

  const handleClickChangeDefaultDir = async () => {
    setActionError(null);
    const picker = onPickDirectoryPath ?? studio.pickProjectDirectory;
    if (studio.clientMode === "tauri" && picker) {
      const picked = await picker({
        title: "作品の既定の保存先フォルダを選択",
        defaultPath: hub.defaultProjectsDir,
      });
      if (!picked) return;
      await applyDefaultDir(picked);
      return;
    }
    setDefaultDirDraft(hub.defaultProjectsDir);
    setAddingFolder(false);
    setEditingDefaultDir((prev) => !prev);
  };

  const applyDefaultDir = async (dir: string) => {
    if (busyRef.current) return;
    const err = validateTextEntry(dir, "既定の保存先フォルダのパス", 512, 1024, {
      required: true,
    });
    if (err) {
      setActionError(err);
      return;
    }
    const trimmed = dir.trim();
    setBusySync(true);
    setActionError(null);
    try {
      if (onChangeDefaultDir) {
        await onChangeDefaultDir(trimmed);
      } else {
        await studio.setDefaultProjectsDir?.(trimmed);
      }
      if (mountedRef.current) setEditingDefaultDir(false);
    } catch (e) {
      if (mountedRef.current) setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusySync(false);
    }
  };

  const handleClickAddFolder = async () => {
    setActionError(null);
    const picker = onPickDirectoryPath ?? studio.pickProjectDirectory;
    if (studio.clientMode === "tauri" && picker) {
      const picked = await picker({
        title: "チーム・案件フォルダを登録（複製せず元の場所で編集）",
      });
      if (!picked) return;
      await applyAddFolder(picked, "");
      return;
    }
    setEditingDefaultDir(false);
    setAddingFolder((prev) => !prev);
  };

  const applyAddFolder = async (path: string, label: string) => {
    if (busyRef.current) return;
    const pathErr = validateTextEntry(path, "登録する案件フォルダのパス", 512, 1024, {
      required: true,
    });
    if (pathErr) {
      setActionError(pathErr);
      return;
    }
    const labelErr = validateTextEntry(label, "案件フォルダの表示名", 80, 240);
    if (labelErr) {
      setActionError(labelErr);
      return;
    }
    const trimmed = path.trim();
    setBusySync(true);
    setActionError(null);
    try {
      const cleanLabel = label.trim() || undefined;
      if (onAddRegisteredFolder) {
        await onAddRegisteredFolder(trimmed, cleanLabel);
      } else {
        await studio.addRegisteredProjectFolder?.(trimmed, cleanLabel);
      }
      if (mountedRef.current) {
        setNewFolderPath("");
        setNewFolderLabel("");
        setAddingFolder(false);
      }
    } catch (e) {
      if (mountedRef.current) setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusySync(false);
    }
  };

  const handleRemoveFolder = async (folderId: string) => {
    if (busyRef.current) return;
    setBusySync(true);
    setActionError(null);
    try {
      if (onRemoveRegisteredFolder) {
        await onRemoveRegisteredFolder(folderId);
      } else {
        await studio.removeRegisteredProjectFolder?.(folderId);
      }
      if (mountedRef.current && filter.kind === "folder" && filter.folderId === folderId) {
        setFilter({ kind: "all" });
      }
    } catch (err) {
      if (mountedRef.current) setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusySync(false);
    }
  };

  const handleCreateSeries = async (title: string): Promise<SeriesRecordDto | null> => {
    if (busyRef.current) return null;
    const err = validateTextEntry(title, "シリーズ名", 80, 240, { required: true });
    if (err) {
      setActionError(err);
      return null;
    }
    const trimmed = title.trim();
    setBusySync(true);
    setActionError(null);
    try {
      const created = onCreateSeries
        ? await onCreateSeries(trimmed)
        : ((await studio.createProjectSeries?.(trimmed)) ?? null);
      if (created && mountedRef.current) {
        setNewSeriesTitle("");
        setAddingSeries(false);
        setFilter({ kind: "series", seriesId: created.id });
      }
      return created;
    } catch (e) {
      if (mountedRef.current) setActionError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusySync(false);
    }
  };

  const handleRenameSeries = async (seriesId: string, newTitle: string) => {
    if (busyRef.current) return;
    const err = validateTextEntry(newTitle, "シリーズ名", 80, 240, { required: true });
    if (err) {
      setActionError(err);
      return;
    }
    setBusySync(true);
    setActionError(null);
    try {
      if (onRenameSeries) {
        await onRenameSeries(seriesId, newTitle.trim());
      } else {
        await studio.renameProjectSeries?.(seriesId, newTitle.trim());
      }
    } catch (e) {
      if (mountedRef.current) setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusySync(false);
    }
  };

  const handleAddEpisode = async (
    seriesId: string,
    title: string,
  ): Promise<SeriesEpisodeRecordDto | null> => {
    if (busyRef.current) return null;
    const err = validateTextEntry(title, "話タイトル", 80, 240, { required: true });
    if (err) {
      setActionError(err);
      return null;
    }
    setBusySync(true);
    setActionError(null);
    try {
      if (onAddSeriesEpisode) {
        return await onAddSeriesEpisode(seriesId, title.trim());
      }
      return (await studio.addSeriesEpisode?.(seriesId, title.trim())) ?? null;
    } catch (e) {
      if (mountedRef.current) setActionError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusySync(false);
    }
  };

  const handleRenameEpisode = async (seriesId: string, episodeId: string, newTitle: string) => {
    if (busyRef.current) return;
    const err = validateTextEntry(newTitle, "話タイトル", 80, 240, { required: true });
    if (err) {
      setActionError(err);
      return;
    }
    setBusySync(true);
    setActionError(null);
    try {
      if (onRenameSeriesEpisode) {
        await onRenameSeriesEpisode(seriesId, episodeId, newTitle.trim());
      } else {
        await studio.renameSeriesEpisode?.(seriesId, episodeId, newTitle.trim());
      }
    } catch (e) {
      if (mountedRef.current) setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusySync(false);
    }
  };

  const handleReorderEpisodes = async (seriesId: string, orderedIds: string[]) => {
    if (busyRef.current) return;
    setBusySync(true);
    setActionError(null);
    try {
      if (onReorderSeriesEpisodes) {
        await onReorderSeriesEpisodes(seriesId, orderedIds);
      } else {
        await studio.reorderSeriesEpisodes?.(seriesId, orderedIds);
      }
    } catch (e) {
      if (mountedRef.current) setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusySync(false);
    }
  };

  const handleAssignFileProduction = async (input: SeriesAssignmentPayload) => {
    if (busyRef.current) return;
    setBusySync(true);
    setActionError(null);
    const prevItem = allProjects.find((p) => p.path === input.path);
    const prevCtx = prevItem?.productionContext;
    const beforePayload: SeriesAssignmentPayload = {
      path: input.path,
      seriesId: prevCtx?.seriesId ?? null,
      episodeId: prevCtx?.episodeId ?? null,
      deliverableKind: prevCtx?.deliverableKind ?? "standalone",
      shareSeriesSettings: Boolean(prevCtx?.sharedScopeId),
    };
    try {
      await applyAssignmentPayload(input);
      if (!mountedRef.current) return;
      setHubHistory((prev) =>
        pushHubHistory(prev, {
          hubMeta,
          templatesState,
          seriesAssignment: { before: beforePayload, after: input },
        }),
      );
      setEditingCardPath(null);
      setCardAssignmentDraft(null);
      setHubNotice("作品のシリーズ所属を更新しました（ヘッダーの「戻す」で取り消せます）");
    } catch (err) {
      if (mountedRef.current) setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusySync(false);
    }
  };

  const openCardInlineEditor = (item: DiscoveredProjectFileDto_Serialize) => {
    if (editingCardPath === item.path) {
      setEditingCardPath(null);
      setCardAssignmentDraft(null);
      return;
    }
    const ctx = item.productionContext;
    setEditingCardPath(item.path);
    setCardAssignmentDraft({
      mode: ctx?.seriesId ? "series" : "standalone",
      seriesId: ctx?.seriesId ?? seriesList[0]?.id ?? null,
      episodeId: ctx?.episodeId ?? null,
      deliverableKind: ctx?.deliverableKind ?? "standalone",
      shareSeriesSettings: Boolean(ctx?.sharedScopeId),
    });
  };

  const activeFilterLabel =
    filter.kind === "all"
      ? "すべての作品"
      : filter.kind === "pinned"
        ? "ピン留め中の作品"
        : filter.kind === "standalone"
          ? "単発のみ"
          : filter.kind === "recent"
            ? "最近開いた作品"
            : filter.kind === "default"
              ? "既定の保存先"
              : filter.kind === "series"
                ? `シリーズ: ${activeSeries?.title ?? "未選択"}`
                : (hub.registeredFolders.find((f) => f.id === filter.folderId)?.label ??
                  "案件フォルダ");

  return (
    <div
      ref={modalRef}
      data-testid="open-project-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="プロジェクトを開く"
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
        data-testid="open-project-modal"
        className="flex h-[min(680px,calc(100vh-32px))] w-[min(1040px,calc(100vw-32px))] flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] text-[var(--text-primary)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3.5 py-2 sm:px-4 sm:py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <FolderOpen className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.7} />
            <h2 className="shrink-0 whitespace-nowrap text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
              プロジェクトを開く
            </h2>
            <span
              data-testid="project-hub-total-count"
              className="shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              全 {allCount} 件
            </span>
            {seriesList.length > 0 && (
              <span className="shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                シリーズ {seriesList.length}
              </span>
            )}
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="project-hub-undo-btn"
              disabled={busy || !canUndoHub}
              onClick={() => void handleUndoHub()}
              title="直前の整理操作を取り消し"
              aria-label="整理操作を取り消し"
              className="flex h-[26px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-3 w-3" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              data-testid="project-hub-redo-btn"
              disabled={busy || !canRedoHub}
              onClick={() => void handleRedoHub()}
              title="取り消した整理操作をやり直し"
              aria-label="整理操作をやり直し"
              className="flex h-[26px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-3 w-3" />
              <span>進む</span>
            </button>
            <button
              type="button"
              data-testid="project-hub-refresh-btn"
              disabled={busy}
              onClick={() => {
                if (onRefresh) {
                  void onRefresh();
                } else {
                  void studio.refreshProjectHub?.();
                }
              }}
              title="フォルダを再スキャン"
              className="flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <RefreshCw className="h-3 w-3" />
              <span>再読み込み</span>
            </button>
            <button
              type="button"
              data-testid="open-project-modal-close"
              aria-label="プロジェクトを開くダイアログを閉じる"
              disabled={busy}
              onClick={() => {
                if (!busy) onClose();
              }}
              className="flex h-[26px] w-[26px] items-center justify-center rounded-[3px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Default Save Folder Banner & Top Actions */}
        <div
          data-testid="project-hub-default-folder-banner"
          className="shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3.5 py-2 sm:px-4"
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <HardDrive className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
              <span className="shrink-0 whitespace-nowrap text-[11px] font-semibold text-[var(--text-primary)]">
                既定の保存先
              </span>
              <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                {hub.defaultProjectsDirIsCustom ? "カスタム" : "標準"}
              </span>
              <span
                data-testid="project-hub-default-dir-path"
                title={hub.defaultProjectsDir}
                className="min-w-0 flex-1 truncate rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
              >
                {hub.defaultProjectsDir}
              </span>
            </div>

            <div className="flex max-w-full flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="project-hub-change-default-btn"
                disabled={busy}
                onClick={() => void handleClickChangeDefaultDir()}
                className="flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Settings2 className="h-3 w-3 text-[var(--text-secondary)]" />
                <span>保存先を変更</span>
              </button>
              <button
                type="button"
                data-testid="project-hub-add-folder-btn"
                disabled={busy}
                onClick={() => void handleClickAddFolder()}
                className="flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <FolderPlus className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>+ 案件フォルダを追加</span>
              </button>
              <button
                type="button"
                data-testid="project-hub-browse-file-btn"
                disabled={busy}
                onClick={() => void handleBrowseOther()}
                title="既定の保存先や登録済みフォルダ以外の場所から .sht ファイルを選択します"
                className="flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <FolderOpen className="h-3 w-3" />
                <span>別の場所からファイルを選択...</span>
              </button>
            </div>
          </div>

          {editingDefaultDir && (
            <div
              data-testid="project-hub-default-dir-editor"
              className="mt-2 flex flex-wrap items-center gap-2 rounded-[4px] border border-[var(--accent-focus)]/50 bg-[var(--bg-surface)] px-2.5 py-2"
            >
              <label
                htmlFor="project-hub-default-dir-input"
                className="shrink-0 text-[11px] font-medium text-[var(--text-secondary)]"
              >
                新しい既定の保存先:
              </label>
              <input
                id="project-hub-default-dir-input"
                data-testid="project-hub-default-dir-input"
                type="text"
                value={defaultDirDraft}
                onChange={(e) => setDefaultDirDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingStudioKey(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void applyDefaultDir(defaultDirDraft);
                  }
                }}
                placeholder="/Users/.../Shitateya/Projects"
                className="min-w-[220px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <button
                type="button"
                data-testid="project-hub-default-dir-save-btn"
                disabled={busy}
                onClick={() => void applyDefaultDir(defaultDirDraft)}
                className="h-[26px] rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                適用
              </button>
              <button
                type="button"
                onClick={() => setEditingDefaultDir(false)}
                className="h-[26px] rounded-[3px] border border-[var(--border-default)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                キャンセル
              </button>
            </div>
          )}

          {addingFolder && (
            <div
              data-testid="project-hub-add-folder-editor"
              className="mt-2 flex flex-wrap items-center gap-2 rounded-[4px] border border-[var(--accent-focus)]/50 bg-[var(--bg-surface)] px-2.5 py-2"
            >
              <input
                data-testid="project-hub-new-folder-path-input"
                type="text"
                value={newFolderPath}
                onChange={(e) => setNewFolderPath(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingStudioKey(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void applyAddFolder(newFolderPath, newFolderLabel);
                  }
                }}
                placeholder="案件フォルダのパス（例: /Users/team/client-a-campaign）"
                className="min-w-0 flex-1 basis-[200px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <input
                data-testid="project-hub-new-folder-label-input"
                type="text"
                value={newFolderLabel}
                onChange={(e) => setNewFolderLabel(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingStudioKey(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void applyAddFolder(newFolderPath, newFolderLabel);
                  }
                }}
                placeholder="表示名（省略可・例: Client A 案件）"
                className="w-full min-w-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none sm:w-[200px]"
              />
              <button
                type="button"
                data-testid="project-hub-new-folder-confirm-btn"
                disabled={busy}
                onClick={() => void applyAddFolder(newFolderPath, newFolderLabel)}
                className="h-[26px] rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                登録
              </button>
              <button
                type="button"
                onClick={() => setAddingFolder(false)}
                className="h-[26px] rounded-[3px] border border-[var(--border-default)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                キャンセル
              </button>
            </div>
          )}

          {actionError && (
            <div
              role="alert"
              aria-live="assertive"
              className="mt-2 flex items-center gap-1.5 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1 text-[11px] text-[var(--btn-danger-fg)]"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{actionError}</span>
            </div>
          )}
        </div>

        {/* Main 2-Column Body (stacks vertically on mobile) */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
          {/* Left Source & Series Sidebar */}
          <aside
            aria-label="シリーズ・フォルダ絞り込み"
            className="flex max-h-[168px] w-full shrink-0 flex-col gap-1 overflow-y-auto border-b border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 md:max-h-none md:w-[248px] md:border-b-0 md:border-r"
          >
            <button
              type="button"
              data-testid="project-hub-tab-all"
              onClick={() => setFilter({ kind: "all" })}
              className={`flex w-full items-center justify-between rounded-[3px] px-2.5 py-1.5 text-left text-[11px] font-medium transition-colors ${
                filter.kind === "all"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span className="flex items-center gap-1.5 truncate">
                <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">すべて</span>
              </span>
              <span className="text-[10px] tabular-nums text-[var(--text-muted)]">{allCount}</span>
            </button>

            <button
              type="button"
              data-testid="project-hub-tab-pinned"
              onClick={() => setFilter({ kind: "pinned" })}
              className={`flex w-full items-center justify-between rounded-[3px] px-2.5 py-1.5 text-left text-[11px] font-medium transition-colors ${
                filter.kind === "pinned"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span className="flex items-center gap-1.5 truncate">
                <Pin className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">ピン留め</span>
              </span>
              <span className="text-[10px] tabular-nums text-[var(--text-muted)]">
                {pinnedCount}
              </span>
            </button>

            <button
              type="button"
              data-testid="project-hub-tab-standalone"
              onClick={() => setFilter({ kind: "standalone" })}
              className={`flex w-full items-center justify-between rounded-[3px] px-2.5 py-1.5 text-left text-[11px] font-medium transition-colors ${
                filter.kind === "standalone"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span className="flex items-center gap-1.5 truncate">
                <FileVideo className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">単発のみ</span>
              </span>
              <span className="text-[10px] tabular-nums text-[var(--text-muted)]">
                {standaloneCount}
              </span>
            </button>

            <button
              type="button"
              data-testid="project-hub-tab-recent"
              onClick={() => setFilter({ kind: "recent" })}
              className={`flex w-full items-center justify-between rounded-[3px] px-2.5 py-1.5 text-left text-[11px] font-medium transition-colors ${
                filter.kind === "recent"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span className="flex items-center gap-1.5 truncate">
                <History className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">最近開いた作品</span>
              </span>
              <span className="text-[10px] tabular-nums text-[var(--text-muted)]">
                {recentCount}
              </span>
            </button>

            <button
              type="button"
              data-testid="project-hub-tab-default"
              onClick={() => setFilter({ kind: "default" })}
              className={`flex w-full items-center justify-between rounded-[3px] px-2.5 py-1.5 text-left text-[11px] font-medium transition-colors ${
                filter.kind === "default"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span className="flex items-center gap-1.5 truncate">
                <HardDrive className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">既定の保存先</span>
              </span>
              <span className="text-[10px] tabular-nums text-[var(--text-muted)]">
                {defaultCount}
              </span>
            </button>

            <div className="my-1.5 border-t border-[var(--border-subtle)]" />

            {/* Series Section */}
            <div className="flex items-center justify-between px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[var(--text-muted)]">
              <span>シリーズ別</span>
              <button
                type="button"
                data-testid="project-hub-new-series-btn"
                disabled={busy}
                onClick={() => setAddingSeries((prev) => !prev)}
                className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
              >
                <Plus className="h-2.5 w-2.5" />
                <span>新規</span>
              </button>
            </div>

            {addingSeries && (
              <div className="space-y-1.5 rounded-[3px] border border-[var(--accent-focus)]/50 bg-[var(--bg-surface)] p-2">
                <input
                  data-testid="project-hub-new-series-input"
                  type="text"
                  value={newSeriesTitle}
                  onChange={(e) => setNewSeriesTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingStudioKey(e)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleCreateSeries(newSeriesTitle);
                    }
                  }}
                  placeholder="シリーズ名（例: 星屑の仕立て屋）"
                  className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <div className="flex justify-end gap-1">
                  <button
                    type="button"
                    onClick={() => setAddingSeries(false)}
                    className="h-[22px] rounded-[2px] border border-[var(--border-default)] px-1.5 text-[10px] text-[var(--text-secondary)]"
                  >
                    戻る
                  </button>
                  <button
                    type="button"
                    data-testid="project-hub-new-series-confirm-btn"
                    disabled={busy || !newSeriesTitle.trim()}
                    onClick={() => void handleCreateSeries(newSeriesTitle)}
                    className="h-[22px] rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    作成
                  </button>
                </div>
              </div>
            )}

            {seriesList.length === 0 ? (
              <p className="rounded-[3px] border border-dashed border-[var(--border-subtle)] px-2 py-2 text-[10px] leading-relaxed text-[var(--text-muted)]">
                連作をまとめる場合だけシリーズを作成できます。単発動画は登録不要です。
              </p>
            ) : (
              <div className="space-y-1">
                {seriesList.map((series) => {
                  const isActive = filter.kind === "series" && filter.seriesId === series.id;
                  const count = countProjectsForFilter(hub.projects, {
                    kind: "series",
                    seriesId: series.id,
                  });
                  return (
                    <button
                      key={series.id}
                      type="button"
                      data-testid={`project-hub-series-tab-${series.id}`}
                      onClick={() => setFilter({ kind: "series", seriesId: series.id })}
                      className={`flex w-full items-center justify-between rounded-[3px] px-2 py-1.5 text-left text-[11px] transition-colors ${
                        isActive
                          ? "bg-[var(--accent-tint)] font-medium text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Clapperboard className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                        <span className="truncate">{series.title}</span>
                      </span>
                      <span className="ml-1 shrink-0 text-[10px] tabular-nums text-[var(--text-muted)]">
                        {series.episodes.length}話/{count}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="my-1.5 border-t border-[var(--border-subtle)]" />

            <div className="flex items-center justify-between px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[var(--text-muted)]">
              <span>登録済み案件フォルダ</span>
              <span className="tabular-nums">{hub.registeredFolders.length}</span>
            </div>

            {hub.registeredFolders.length === 0 ? (
              <p className="rounded-[3px] border border-dashed border-[var(--border-subtle)] px-2 py-2 text-[10px] leading-relaxed text-[var(--text-muted)]">
                チーム・案件フォルダを登録すると、複製せず元の場所のまま直接編集できます。
              </p>
            ) : (
              <div className="space-y-1">
                {hub.registeredFolders.map((folder) => {
                  const isActive = filter.kind === "folder" && filter.folderId === folder.id;
                  const count = countProjectsForFilter(hub.projects, {
                    kind: "folder",
                    folderId: folder.id,
                  });
                  return (
                    <div
                      key={folder.id}
                      className={`group flex items-center gap-1 rounded-[3px] pr-1 transition-colors ${
                        isActive
                          ? "bg-[var(--accent-tint)] ring-1 ring-inset ring-[var(--accent-focus)]"
                          : "hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <button
                        type="button"
                        data-testid={`project-hub-folder-tab-${folder.id}`}
                        title={folder.path}
                        onClick={() => setFilter({ kind: "folder", folderId: folder.id })}
                        className={`flex min-w-0 flex-1 items-center justify-between px-2 py-1.5 text-left text-[11px] ${
                          isActive
                            ? "font-medium text-[var(--text-primary)]"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                          <span className="truncate">{folder.label}</span>
                        </span>
                        <span className="ml-1 shrink-0 text-[10px] tabular-nums text-[var(--text-muted)]">
                          {count}
                        </span>
                      </button>
                      <button
                        type="button"
                        data-testid={`project-hub-folder-remove-${folder.id}`}
                        aria-label={`${folder.label} の登録を解除`}
                        title="登録を解除（フォルダ内のファイルは削除されません）"
                        onClick={() => void handleRemoveFolder(folder.id)}
                        className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </aside>

          {/* Right Discovery & Series Board Pane */}
          <section className="flex min-h-[260px] min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]">
            {/* Search & Sort Bar */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2 sm:px-3.5">
              <div className="relative w-full min-w-0 flex-1 basis-[180px]">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  data-testid="project-hub-search-input"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setSearchQuery(nextVal);
                    setSearchWarning(
                      hasControlChar(nextVal, false)
                        ? "検索語に使用できない制御文字が含まれています。"
                        : utf8ByteLength(nextVal) > 240
                          ? "検索語は UTF-8 で 240 バイト以内を目安に入力してください。"
                          : null,
                    );
                  }}
                  placeholder="作品名・タグ・シリーズ名・話数・フォルダ名で検索..."
                  className="h-[28px] w-full min-w-0 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] pl-8 pr-2.5 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </div>
              <div className="flex max-w-full flex-wrap items-center gap-2 text-[10px] text-[var(--text-muted)]">
                <span className="hidden sm:inline">{activeFilterLabel}</span>
                {filter.kind === "series" ? (
                  <span>話順（第1話〜）</span>
                ) : (
                  <select
                    data-testid="project-hub-sort-select"
                    aria-label="作品一覧の並び順"
                    value={hubMeta.sortOrder}
                    onChange={(e) =>
                      updateHubMeta({
                        ...hubMeta,
                        sortOrder: e.target.value as ProjectHubSortOrder,
                      })
                    }
                    className="h-[26px] max-w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
                  >
                    {PROJECT_HUB_SORT_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  data-testid="project-hub-share-toggle-btn"
                  aria-expanded={showShareDrawer}
                  onClick={() => {
                    setShowShareDrawer((prev) => !prev);
                    setShareNotice(null);
                    setShareError(null);
                  }}
                  className={`flex h-[26px] shrink-0 items-center gap-1 rounded-[3px] border px-2 text-[10px] font-medium transition-colors ${
                    showShareDrawer
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Download className="h-3 w-3" />
                  <span>台帳・共有</span>
                </button>
              </div>
              {searchWarning && (
                <p
                  role="alert"
                  aria-live="assertive"
                  data-testid="project-hub-search-warning"
                  className="flex w-full items-center gap-1 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                >
                  <AlertCircle className="h-3 w-3 shrink-0" />
                  <span>{searchWarning}</span>
                </p>
              )}
            </div>

            {/* Collapsible Ledger Export & JSON Share Import Drawer */}
            {showShareDrawer && (
              <div
                data-testid="project-hub-share-drawer"
                className="w-full min-w-0 max-w-full shrink-0 space-y-2 overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3.5 py-2"
              >
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <div className="flex shrink-0 items-center gap-1">
                    {(
                      [
                        { id: "markdown", label: "Markdown" },
                        { id: "csv", label: "CSV" },
                        { id: "json", label: "JSON" },
                      ] as const
                    ).map((fmt) => (
                      <button
                        key={fmt.id}
                        type="button"
                        data-testid={`project-hub-export-format-${fmt.id}`}
                        onClick={() => setShareFormat(fmt.id)}
                        className={`h-[24px] shrink-0 rounded-[3px] border px-2 text-[10px] font-medium ${
                          shareFormat === fmt.id
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {fmt.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="project-hub-export-copy-btn"
                      onClick={() => void handleCopyShareExport()}
                      className="flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                    >
                      <Copy className="h-3 w-3" />
                      <span>コピー</span>
                    </button>
                    <button
                      type="button"
                      data-testid="project-hub-export-download-btn"
                      onClick={handleDownloadShareExport}
                      className="flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                    >
                      <Download className="h-3 w-3" />
                      <span>保存</span>
                    </button>
                    <button
                      type="button"
                      aria-label="台帳・共有パネルを閉じる"
                      onClick={() => setShowShareDrawer(false)}
                      className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[3px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                <pre
                  data-testid="project-hub-export-preview"
                  className="max-h-[96px] w-full min-w-0 max-w-full overflow-auto break-all whitespace-pre-wrap rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 font-mono text-[10px] leading-relaxed text-[var(--text-secondary)]"
                >
                  {shareExportText}
                </pre>

                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <div className="flex shrink-0 items-center gap-1.5">
                    <label
                      htmlFor="project-hub-import-policy"
                      className="shrink-0 text-[10px] font-medium text-[var(--text-secondary)]"
                    >
                      重複時
                    </label>
                    <select
                      id="project-hub-import-policy"
                      data-testid="project-hub-import-policy"
                      value={importPolicy}
                      onChange={(e) => setImportPolicy(e.target.value as ProjectHubImportPolicy)}
                      className="h-[24px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
                    >
                      <option value="skip">無視</option>
                      <option value="overwrite">上書き</option>
                      <option value="rename">別名追加</option>
                    </select>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <input
                      ref={importFileInputRef}
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0] ?? null;
                        void handlePickImportFile(file);
                        e.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      data-testid="project-hub-import-file-btn"
                      onClick={() => importFileInputRef.current?.click()}
                      className="flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                    >
                      <FileUp className="h-3 w-3" />
                      <span>ファイル</span>
                    </button>
                    <button
                      type="button"
                      data-testid="project-hub-import-apply-btn"
                      onClick={handleApplyJsonImport}
                      className="h-[24px] shrink-0 rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      読込
                    </button>
                  </div>
                </div>

                <textarea
                  data-testid="project-hub-import-textarea"
                  value={importDraft}
                  onChange={(e) => {
                    setImportDraft(e.target.value);
                    setShareError(null);
                  }}
                  rows={2}
                  placeholder="共有 JSON データを貼り付けて「読込」を押してください（既定 5 種は保護されます）"
                  className="w-full min-w-0 max-w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                />

                {shareNotice && (
                  <p
                    role="status"
                    aria-live="polite"
                    data-testid="project-hub-share-notice"
                    className="rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
                  >
                    {shareNotice}
                  </p>
                )}
                {shareError && (
                  <p
                    role="alert"
                    aria-live="assertive"
                    data-testid="project-hub-share-error"
                    className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {shareError}
                  </p>
                )}
              </div>
            )}

            {/* Quick-Start & Custom Production Templates Strip */}
            {filter.kind !== "series" && (
              <div
                data-testid="project-hub-templates-strip"
                className="w-full min-w-0 max-w-full shrink-0 space-y-1.5 overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/60 px-3.5 py-2"
              >
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="inline-flex shrink-0 items-center gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
                      <Sparkles className="h-3 w-3 text-[var(--accent-focus)]" />
                      <span>新規テンプレート</span>
                    </span>
                    <span
                      data-testid="project-hub-template-count"
                      className="shrink-0 text-[10px] tabular-nums text-[var(--text-muted)]"
                    >
                      表示 {resolvedTemplates.length} / {totalTemplateCount} 件
                    </span>
                  </div>
                  <div className="flex max-w-full flex-wrap items-center gap-1.5">
                    <input
                      data-testid="project-hub-template-search"
                      type="search"
                      value={templateSearch}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setTemplateSearch(nextVal);
                        setTemplateSearchWarning(
                          hasControlChar(nextVal, false)
                            ? "テンプレート検索語に使用できない制御文字が含まれています。"
                            : null,
                        );
                      }}
                      placeholder="テンプレート検索..."
                      className="h-[22px] w-[140px] max-w-full min-w-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                    <button
                      type="button"
                      data-testid="project-hub-custom-template-toggle-btn"
                      onClick={openNewCustomTemplateDrawer}
                      className={`inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[3px] border px-2 text-[10px] font-medium ${
                        showCustomTemplateDrawer
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                      }`}
                    >
                      <Plus className="h-2.5 w-2.5" />
                      <span>自作を保存</span>
                    </button>
                  </div>
                </div>
                {templateSearchWarning && (
                  <p
                    role="alert"
                    aria-live="assertive"
                    data-testid="project-hub-template-search-warning"
                    className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {templateSearchWarning}
                  </p>
                )}

                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  {resolvedTemplates.length === 0 ? (
                    <span className="text-[10px] text-[var(--text-muted)]">
                      条件に一致するテンプレートはありません。
                    </span>
                  ) : (
                    resolvedTemplates.map((tpl) => (
                      <div
                        key={tpl.id}
                        className="inline-flex h-[24px] shrink-0 items-center overflow-hidden rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
                      >
                        <button
                          type="button"
                          data-testid={`project-hub-template-fav-${tpl.id}`}
                          aria-pressed={tpl.favorite}
                          aria-label={`${tpl.label}を${tpl.favorite ? "お気に入り解除" : "お気に入り登録"}`}
                          title={tpl.favorite ? "お気に入り解除" : "先頭へお気に入り固定"}
                          onClick={() => handleToggleFavoriteTemplate(tpl)}
                          className={`flex h-full w-[22px] shrink-0 items-center justify-center border-r border-[var(--border-subtle)] transition-colors ${
                            tpl.favorite
                              ? "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                              : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <Star className={`h-2.5 w-2.5 ${tpl.favorite ? "fill-current" : ""}`} />
                        </button>
                        <button
                          type="button"
                          data-testid={`project-hub-template-${tpl.id}`}
                          disabled={busy}
                          onClick={() => void handleCreateFromTemplate(tpl)}
                          title={`${tpl.label}（${tpl.specLabel}）${tpl.memo ? ` — ${tpl.memo}` : ""}で新規作成`}
                          className="inline-flex h-full shrink-0 items-center gap-1 px-2 text-[10px] text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          <Plus className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                          <span className="font-medium">{tpl.label}</span>
                          <span className="hidden text-[10px] text-[var(--text-muted)] xl:inline">
                            {tpl.specLabel}
                          </span>
                        </button>
                        {!tpl.isBuiltIn && (
                          <>
                            <button
                              type="button"
                              data-testid={`project-hub-template-edit-${tpl.id}`}
                              aria-label={`${tpl.label}を編集`}
                              title="自作テンプレートを編集"
                              onClick={() => openEditCustomTemplateDrawer(tpl)}
                              className="flex h-full w-[20px] shrink-0 items-center justify-center border-l border-[var(--border-subtle)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                              <Pencil className="h-2.5 w-2.5" />
                            </button>
                            <button
                              type="button"
                              data-testid={`project-hub-template-delete-${tpl.id}`}
                              aria-label={`${tpl.label}を削除`}
                              title="自作テンプレートを削除"
                              onClick={() => handleDeleteCustomTemplate(tpl)}
                              className="flex h-full w-[20px] shrink-0 items-center justify-center border-l border-[var(--border-subtle)] text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                            >
                              <Trash2 className="h-2.5 w-2.5" />
                            </button>
                          </>
                        )}
                      </div>
                    ))
                  )}
                </div>

                {showCustomTemplateDrawer && (
                  <div
                    data-testid="project-hub-custom-template-drawer"
                    className="w-full min-w-0 max-w-full space-y-1.5 rounded-[4px] border border-[var(--accent-focus)]/50 bg-[var(--bg-surface)] p-2"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <input
                        data-testid="project-hub-tpl-label-input"
                        type="text"
                        value={tplLabelDraft}
                        onChange={(e) => {
                          setTplLabelDraft(e.target.value);
                          setTplFormError(null);
                        }}
                        placeholder="テンプレート名（例: 社内解説 4K）"
                        className="h-[24px] min-w-[150px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                      <input
                        data-testid="project-hub-tpl-memo-input"
                        type="text"
                        value={tplMemoDraft}
                        onChange={(e) => setTplMemoDraft(e.target.value)}
                        placeholder="メモ（用途・注意点など）"
                        className="h-[24px] min-w-[150px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                        <label className="inline-flex items-center gap-1">
                          <span>幅</span>
                          <input
                            data-testid="project-hub-tpl-width-input"
                            type="number"
                            value={tplWidthDraft}
                            onChange={(e) => setTplWidthDraft(e.target.value)}
                            className="h-[24px] w-[62px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                          />
                        </label>
                        <label className="inline-flex items-center gap-1">
                          <span>高さ</span>
                          <input
                            data-testid="project-hub-tpl-height-input"
                            type="number"
                            value={tplHeightDraft}
                            onChange={(e) => setTplHeightDraft(e.target.value)}
                            className="h-[24px] w-[62px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                          />
                        </label>
                        <label className="inline-flex items-center gap-1">
                          <span>FPS</span>
                          <input
                            data-testid="project-hub-tpl-fps-input"
                            type="number"
                            value={tplFpsDraft}
                            onChange={(e) => setTplFpsDraft(e.target.value)}
                            className="h-[24px] w-[48px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                          />
                        </label>
                        <select
                          data-testid="project-hub-tpl-purpose-select"
                          aria-label="テンプレート用途"
                          value={tplPurposeDraft}
                          onChange={(e) =>
                            setTplPurposeDraft(e.target.value as TemplatePurposeKind)
                          }
                          className="h-[24px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
                        >
                          {(["video", "photo", "audio"] as const).map((kind) => (
                            <option key={kind} value={kind}>
                              {getTemplatePurposeLabel(kind)}
                            </option>
                          ))}
                        </select>
                        <label className="inline-flex cursor-pointer items-center gap-1">
                          <input
                            type="checkbox"
                            checked={tplFavoriteDraft}
                            onChange={(e) => setTplFavoriteDraft(e.target.checked)}
                          />
                          <span>★固定</span>
                        </label>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setShowCustomTemplateDrawer(false);
                            setEditingTemplateId(null);
                            setTplFormError(null);
                          }}
                          className="h-[24px] shrink-0 rounded-[3px] border border-[var(--border-default)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        >
                          キャンセル
                        </button>
                        <button
                          type="button"
                          data-testid="project-hub-tpl-save-btn"
                          onClick={handleSaveCustomTemplate}
                          className="h-[24px] shrink-0 rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          {editingTemplateId ? "更新" : "保存"}
                        </button>
                      </div>
                    </div>
                    {tplFormError && (
                      <p
                        role="alert"
                        aria-live="assertive"
                        data-testid="project-hub-tpl-error"
                        className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                      >
                        {tplFormError}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {hubNotice && (
              <div
                role="status"
                aria-live="polite"
                data-testid="project-hub-notice"
                className="mx-3 mt-2 flex shrink-0 items-center justify-between gap-2 rounded-[3px] border border-[var(--accent-focus)]/40 bg-[var(--accent-tint)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] sm:mx-3.5"
              >
                <span className="min-w-0 break-words">{hubNotice}</span>
                <button
                  type="button"
                  aria-label="通知を閉じる"
                  onClick={() => setHubNotice(null)}
                  className="shrink-0 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}

            {/* 1-Click Last-Opened Resume Strip (hidden inside series board to maximize episode space) */}
            {lastOpenedEntry && !searchQuery.trim() && filter.kind !== "series" && (
              <div
                data-testid="project-hub-last-opened-banner"
                className="mx-3 mt-2.5 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--accent-focus)]/50 bg-[var(--accent-tint)] px-3 py-2 sm:mx-3.5 sm:gap-3"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] bg-[var(--accent-focus)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent-on-solid)]">
                    <Sparkles className="h-3 w-3" />
                    前回の作品
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                        {lastOpenedEntry.title}
                      </span>
                      {lastOpenedEntry.productionContext?.seriesId && (
                        <span className="rounded-[2px] border border-[var(--accent-focus)]/40 bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]">
                          {lastOpenedEntry.productionContext.seriesTitle}
                          {lastOpenedEntry.productionContext.episodeNumber != null
                            ? ` · 第${lastOpenedEntry.productionContext.episodeNumber}話`
                            : ""}
                          {` · ${getDeliverableKindLabel(lastOpenedEntry.productionContext.deliverableKind)}`}
                        </span>
                      )}
                      <span className="shrink-0 font-mono text-[10px] text-[var(--text-secondary)]">
                        {lastOpenedEntry.fileName}
                      </span>
                    </div>
                    <div
                      title={lastOpenedEntry.path}
                      className="truncate text-[10px] text-[var(--text-secondary)]"
                    >
                      {lastOpenedEntry.parentDisplayPath}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="project-hub-resume-last-btn"
                  disabled={busy}
                  onClick={() => void handleOpenProjectPath(lastOpenedEntry.path)}
                  className="h-[26px] shrink-0 whitespace-nowrap rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-3 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  続きから開く
                </button>
              </div>
            )}

            {/* Main List OR Kitsu-style Series & Episodes Board */}
            <div
              data-testid="project-hub-list"
              className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3.5 py-2.5"
            >
              {activeSeries && !searchQuery.trim() ? (
                <SeriesBoardView
                  series={activeSeries}
                  allSeries={seriesList}
                  projects={hub.projects}
                  busy={busy}
                  onOpenProject={handleOpenProjectPath}
                  onRenameSeries={handleRenameSeries}
                  onAddEpisode={handleAddEpisode}
                  onRenameEpisode={handleRenameEpisode}
                  onReorderEpisodes={handleReorderEpisodes}
                  onCreateSeries={handleCreateSeries}
                  onAssignFileProduction={handleAssignFileProduction}
                />
              ) : filteredProjects.length === 0 ? (
                <div
                  data-testid="project-hub-empty"
                  className="flex h-full min-h-[180px] flex-col items-center justify-center rounded-[4px] border border-dashed border-[var(--border-subtle)] p-6 text-center"
                >
                  <FolderOpen className="mb-2 h-7 w-7 text-[var(--text-muted)]" strokeWidth={1.4} />
                  <p className="text-[12px] font-medium text-[var(--text-primary)]">
                    {filter.kind === "pinned"
                      ? "ピン留め中の作品はまだありません"
                      : "該当する作品が見つかりませんでした"}
                  </p>
                  <p className="mt-1 max-w-[380px] text-[11px] text-[var(--text-muted)]">
                    {filter.kind === "pinned"
                      ? "よく開く作品カードのピン留めボタンを押すと、ここに固定表示されます。"
                      : "上の新規テンプレートからすぐ制作を始めるか、「+ 案件フォルダを追加」で保管フォルダを登録してください。"}
                  </p>
                </div>
              ) : (
                filteredProjects.map((item) => {
                  const hasSameFileName = duplicateFileNames.has(item.fileName.toLowerCase());
                  const hasSameTitle = duplicateTitles.has(item.title.trim().toLowerCase());
                  const ctx = item.productionContext;
                  const standalone = isStandaloneProject(ctx);
                  const episodeBadge = formatEpisodeBadgeLabel(ctx);
                  const deliverableKind = standalone ? "standalone" : ctx?.deliverableKind;
                  const isEditingThisCard = editingCardPath === item.path;
                  const isPinned = hubMeta.pinnedPaths.includes(item.canonicalPath);
                  const itemTags = hubMeta.tagsByPath[item.canonicalPath] ?? [];
                  const isEditingTags = tagEditorPath === item.canonicalPath;

                  return (
                    <div
                      key={item.canonicalPath}
                      data-testid="project-hub-card"
                      data-project-path={item.path}
                      className={`group rounded-[4px] border px-3 py-2.5 transition-colors ${
                        item.isLastOpened
                          ? "border-[var(--accent-focus)]/60 bg-[var(--accent-tint)] hover:border-[var(--accent-focus)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] hover:border-[var(--accent-focus)]/70 hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                        <div className="min-w-0 flex-1">
                          {/* Title + Series/Episode/Deliverable Badges Row */}
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              data-testid="project-hub-deliverable-badge"
                              className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${getDeliverableBadgeClass(deliverableKind)}`}
                            >
                              {getDeliverableKindLabel(deliverableKind)}
                            </span>
                            <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                              {item.title}
                            </span>
                            {!standalone && ctx?.seriesTitle && (
                              <span
                                data-testid="project-hub-series-badge"
                                className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--accent-focus)]/45 bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)]"
                              >
                                <Clapperboard className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                                <span>{ctx.seriesTitle}</span>
                              </span>
                            )}
                            {episodeBadge && (
                              <span
                                data-testid="project-hub-episode-badge"
                                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)]"
                              >
                                {episodeBadge}
                              </span>
                            )}
                            <span className="font-mono text-[10px] text-[var(--text-muted)]">
                              {item.fileName}
                            </span>
                            {item.isLastOpened && (
                              <span
                                data-testid="project-hub-last-opened-badge"
                                className="rounded-[2px] bg-[var(--accent-focus)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent-on-solid)]"
                              >
                                前回の作品
                              </span>
                            )}
                            {item.isRecent && !item.isLastOpened && (
                              <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                最近
                              </span>
                            )}
                            {hasSameFileName && (
                              <span
                                data-testid="project-hub-same-name-badge"
                                className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)]"
                              >
                                同名ファイル区別中
                              </span>
                            )}
                            {!hasSameFileName && hasSameTitle && (
                              <span
                                data-testid="project-hub-same-title-badge"
                                className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)]"
                              >
                                同名作品区別中
                              </span>
                            )}
                          </div>

                          {/* Storage Folder Badge + Parent Path + Scope Indicator */}
                          <div
                            title={item.path}
                            className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 text-[11px]"
                          >
                            <span
                              data-testid="project-hub-source-badge"
                              className={`inline-flex shrink-0 items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-medium ${
                                item.sourceKind === "registered_folder"
                                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                                  : item.sourceKind === "default_folder"
                                    ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                              }`}
                            >
                              {item.sourceKind === "registered_folder" ? (
                                <FolderGit2 className="h-3 w-3 shrink-0" />
                              ) : (
                                <HardDrive className="h-3 w-3 shrink-0" />
                              )}
                              <span>{item.sourceFolderLabel}</span>
                            </span>
                            <span
                              data-testid="project-hub-parent-path"
                              className="min-w-0 truncate font-mono text-[10px] text-[var(--text-secondary)]"
                            >
                              {item.parentDisplayPath}
                            </span>
                            {ctx?.sharedScopeId && ctx.seriesTitle && (
                              <span
                                data-testid="project-hub-scope-badge"
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-emerald-fg)]"
                              >
                                <ShieldCheck className="h-2.5 w-2.5" />
                                共有範囲: {ctx.seriesTitle}
                              </span>
                            )}
                          </div>

                          {/* Metadata Chips + User Tags */}
                          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] tabular-nums text-[var(--text-muted)]">
                            <span>
                              {item.width}×{item.height} · {item.fps}fps
                            </span>
                            <span className="flex items-center gap-1">
                              <Layers className="h-3 w-3" />
                              レイヤー {item.layerCount}
                            </span>
                            <span className="flex items-center gap-1">
                              <Film className="h-3 w-3" />
                              クリップ {item.clipCount}
                            </span>
                            <span className="flex items-center gap-1">
                              <Clock className="h-3 w-3" />
                              {formatProjectModifiedLabel(item.modifiedAt)}
                            </span>
                            {withOccurrenceKeys(itemTags).map(({ value: tag, key: tagKey }) => (
                              <span
                                key={tagKey}
                                data-testid="project-hub-card-tag"
                                className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0 text-[10px] font-medium text-[var(--tone-blue-fg)]"
                              >
                                <span>#{tag}</span>
                                <button
                                  type="button"
                                  aria-label={`タグ「${tag}」を削除`}
                                  onClick={() => handleRemoveTag(item, tag)}
                                  className="hover:text-[var(--text-primary)]"
                                >
                                  <X className="h-2.5 w-2.5" />
                                </button>
                              </span>
                            ))}
                            <button
                              type="button"
                              data-testid="project-hub-tag-toggle-btn"
                              onClick={() => {
                                setTagError(null);
                                setNewTagDraft("");
                                setTagEditorPath(isEditingTags ? null : item.canonicalPath);
                              }}
                              className="inline-flex items-center gap-0.5 rounded-[2px] border border-dashed border-[var(--border-default)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                            >
                              <Tag className="h-2.5 w-2.5" />
                              <span>タグ</span>
                            </button>
                          </div>
                        </div>

                        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1">
                          <button
                            type="button"
                            data-testid="project-hub-pin-btn"
                            aria-pressed={isPinned}
                            aria-label={
                              isPinned ? `${item.title}のピン留めを解除` : `${item.title}をピン留め`
                            }
                            title={isPinned ? "ピン留め解除" : "先頭へピン留め"}
                            onClick={() => handleTogglePin(item)}
                            className={`flex h-[28px] w-[28px] items-center justify-center rounded-[3px] border transition-colors ${
                              isPinned
                                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            <Pin className={`h-3.5 w-3.5 ${isPinned ? "fill-current" : ""}`} />
                          </button>
                          <button
                            type="button"
                            data-testid="project-hub-duplicate-btn"
                            disabled={busy}
                            title="元作品を変えずに複製"
                            onClick={() => void handleDuplicateProject(item)}
                            className="flex h-[28px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          >
                            <Copy className="h-3 w-3" />
                            <span>複製</span>
                          </button>
                          <button
                            type="button"
                            data-testid="project-hub-assign-card-btn"
                            disabled={busy}
                            onClick={() => openCardInlineEditor(item)}
                            title="シリーズ・話・本編/予告の所属を設定"
                            className="flex h-[28px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          >
                            <SlidersHorizontal className="h-3 w-3" />
                            <span>所属</span>
                          </button>
                          <button
                            type="button"
                            data-testid="project-hub-open-card-btn"
                            disabled={busy}
                            onClick={() => void handleOpenProjectPath(item.path)}
                            className="h-[28px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--accent-focus)] hover:text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          >
                            開く
                          </button>
                        </div>
                      </div>

                      {isEditingTags && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2">
                          <input
                            type="text"
                            data-testid="project-hub-tag-input"
                            value={newTagDraft}
                            onChange={(e) => {
                              setTagError(null);
                              setNewTagDraft(e.target.value);
                            }}
                            onKeyDown={(e) => {
                              if (isImeComposingStudioKey(e)) return;
                              if (e.key === "Enter") {
                                e.preventDefault();
                                handleAddTag(item, newTagDraft);
                              }
                            }}
                            placeholder="用途タグを入力（例: 縦型 / 進行中）"
                            className="h-[24px] min-w-[140px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                          />
                          <button
                            type="button"
                            data-testid="project-hub-tag-add-btn"
                            onClick={() => handleAddTag(item, newTagDraft)}
                            className="h-[24px] rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          >
                            追加
                          </button>
                          {tagError && (
                            <span
                              role="alert"
                              aria-live="assertive"
                              data-testid="project-hub-tag-error"
                              className="text-[10px] text-[var(--btn-danger-fg)]"
                            >
                              {tagError}
                            </span>
                          )}
                        </div>
                      )}

                      {isEditingThisCard && cardAssignmentDraft && (
                        <div className="mt-2.5 space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
                          <SeriesAssignmentControls
                            seriesList={seriesList}
                            value={cardAssignmentDraft}
                            onChange={setCardAssignmentDraft}
                            onCreateSeries={handleCreateSeries}
                            onAddEpisode={handleAddEpisode}
                            compact
                            disabled={busy}
                          />
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCardPath(null);
                                setCardAssignmentDraft(null);
                              }}
                              className="h-[24px] rounded-[3px] border border-[var(--border-default)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                            >
                              キャンセル
                            </button>
                            <button
                              type="button"
                              data-testid="project-hub-assign-save-btn"
                              disabled={busy}
                              onClick={() =>
                                void handleAssignFileProduction({
                                  path: item.path,
                                  seriesId:
                                    cardAssignmentDraft.mode === "series"
                                      ? cardAssignmentDraft.seriesId
                                      : null,
                                  episodeId:
                                    cardAssignmentDraft.mode === "series"
                                      ? cardAssignmentDraft.episodeId
                                      : null,
                                  deliverableKind:
                                    cardAssignmentDraft.mode === "series"
                                      ? cardAssignmentDraft.deliverableKind
                                      : "standalone",
                                  shareSeriesSettings:
                                    cardAssignmentDraft.mode === "series"
                                      ? cardAssignmentDraft.shareSeriesSettings
                                      : false,
                                })
                              }
                              className="h-[24px] rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                            >
                              所属を保存
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>

        {/* Footer Info Bar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-panel)] px-3.5 py-1.5 text-[10px] text-[var(--text-muted)] sm:px-4">
          <span className="min-w-0">
            シリーズの各話は固有IDで紐づくため、話順変更や改名でも中身は入れ替わりません。単発動画はシリーズ登録不要です。
          </span>
          <span className="shrink-0 whitespace-nowrap">Esc で閉じる</span>
        </div>
      </div>
    </div>
  );
}
