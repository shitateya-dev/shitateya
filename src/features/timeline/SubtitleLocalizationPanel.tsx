import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  Globe,
  Plus,
  Redo2,
  Search,
  Settings2,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { formatRulerLabel } from "../../app/timecode";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import { SubtitleTimingQcStudioPanel } from "./SubtitleTimingQcStudioPanel";
import {
  analyzeLocalizedTrackQc,
  applyGlossaryTermToTranslation,
  type BilingualOrder,
  exportBilingualSubtitlesToAss,
  exportBilingualSubtitlesToSrt,
  exportBilingualSubtitlesToVtt,
  exportLocalizationPackJson,
  exportLocalizationWorksheetCsv,
  exportLocalizationWorksheetMarkdown,
  exportSingleLanguageSubtitles,
  MAX_GLOSSARY_ENTRIES,
  MAX_L10N_JSON_BYTES,
  MAX_TARGET_LANGUAGES,
  parseLocalizationPackJson,
  type SubtitleExportFormat,
  sanitizeExportFilename,
  type TranslationStatus,
  type UntranslatedExportPolicy,
} from "./subtitleLocalizationEngine";
import {
  createEmptyProjectState,
  resolveLocalizationProjectKey,
  subtitleLocalizationActions,
  useSubtitleLocalizationStore,
} from "./subtitleLocalizationStore";

export interface SubtitleLocalizationPanelProps {
  readonly studio: StudioStateController;
  readonly storage?: Storage | null;
}

type CueFilterMode = "all" | "issues" | "untranslated" | "glossary";
type OpenDrawer = null | "add_language" | "qc_settings" | "glossary" | "import_json";

const DISABLED_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const STATUS_LABEL_JA: Readonly<Record<TranslationStatus, string>> = {
  untranslated: "未翻訳",
  draft: "下書き",
  reviewed: "確認済み",
  approved: "承認済み",
};

const BLOB_REVOKE_GRACE_MS = 1000;

export function SubtitleLocalizationPanel({ studio, storage }: SubtitleLocalizationPanelProps) {
  const projectId = studio.project?.id ?? null;
  const projectName = studio.project?.name ?? "subtitles";
  const subtitleTrack = studio.timeline?.tracks.find((t) => t.kind === "subtitle") ?? null;
  const baseCues = useMemo(
    () => (subtitleTrack?.subtitleCues ?? []).slice(),
    [subtitleTrack?.subtitleCues],
  );
  const activeBaseCues = useMemo(
    () =>
      baseCues
        .filter((c) => c.text.trim().length > 0)
        .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id)),
    [baseCues],
  );

  const storeSnapshot = useSubtitleLocalizationStore(storage);
  const projectKey = resolveLocalizationProjectKey(projectId);
  const projectState = useMemo(
    () => storeSnapshot.byProjectId[projectKey] ?? createEmptyProjectState(),
    [projectKey, storeSnapshot],
  );
  const data = projectState.data;

  const [selectedLangCode, setSelectedLangCode] = useState<string>(
    () => data.languages[0]?.code ?? "",
  );
  const [filterMode, setFilterMode] = useState<CueFilterMode>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [openDrawer, setOpenDrawer] = useState<OpenDrawer>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  // Add language draft
  const [newLangCode, setNewLangCode] = useState("");
  const [newLangLabel, setNewLangLabel] = useState("");
  const [langCodeInvalid, setLangCodeInvalid] = useState(false);
  const [langLabelInvalid, setLangLabelInvalid] = useState(false);

  // Base language inline edit draft
  const [editingBaseLang, setEditingBaseLang] = useState(false);
  const [baseLangDraft, setBaseLangDraft] = useState(data.baseLanguageCode);
  const [baseLangInvalid, setBaseLangInvalid] = useState(false);

  // QC threshold drafts
  const [cpsDraft, setCpsDraft] = useState("17");
  const [charsDraft, setCharsDraft] = useState("42");
  const [linesDraft, setLinesDraft] = useState("2");
  const [qcCpsInvalid, setQcCpsInvalid] = useState(false);
  const [qcCharsInvalid, setQcCharsInvalid] = useState(false);
  const [qcLinesInvalid, setQcLinesInvalid] = useState(false);

  // Glossary drafts
  const [editingGlossaryId, setEditingGlossaryId] = useState<string | null>(null);
  const [glossarySource, setGlossarySource] = useState("");
  const [glossaryTarget, setGlossaryTarget] = useState("");
  const [glossaryNote, setGlossaryNote] = useState("");
  const [glossarySourceInvalid, setGlossarySourceInvalid] = useState(false);
  const [glossaryTargetInvalid, setGlossaryTargetInvalid] = useState(false);
  const [glossaryNoteInvalid, setGlossaryNoteInvalid] = useState(false);

  // Export controls
  const [exportMode, setExportMode] = useState<"single" | "bilingual">("bilingual");
  const [bilingualOrder, setBilingualOrder] = useState<BilingualOrder>("base_top");
  const [untranslatedPolicy, setUntranslatedPolicy] = useState<UntranslatedExportPolicy>("skip");

  // JSON import paste draft
  const [jsonPasteDraft, setJsonPasteDraft] = useState("");
  const [jsonImportInvalid, setJsonImportInvalid] = useState(false);

  // Refs for lifecycle & race safety
  const mountedRef = useRef(true);
  const activeProjectIdRef = useRef<string | null>(projectId);
  activeProjectIdRef.current = projectId;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const readTokenRef = useRef(0);
  const downloadTimersRef = useRef<Map<number, string>>(new Map());
  const draftSnapshotsRef = useRef<Map<string, boolean>>(new Map());

  // Sync selected language safely when languages change or project switches
  useEffect(() => {
    if (data.languages.length === 0) {
      if (selectedLangCode !== "") setSelectedLangCode("");
      return;
    }
    if (!data.languages.some((l) => l.code === selectedLangCode)) {
      setSelectedLangCode(data.languages[0].code);
    }
  }, [data.languages, selectedLangCode]);

  const activeLanguage = useMemo(
    () => data.languages.find((l) => l.code === selectedLangCode) ?? null,
    [data.languages, selectedLangCode],
  );

  // Sync QC draft fields when switching language
  useEffect(() => {
    if (!activeLanguage) return;
    setCpsDraft(String(activeLanguage.thresholds.maxCps));
    setCharsDraft(String(activeLanguage.thresholds.maxCharsPerLine));
    setLinesDraft(String(activeLanguage.thresholds.maxLines));
    setQcCpsInvalid(false);
    setQcCharsInvalid(false);
    setQcLinesInvalid(false);
  }, [activeLanguage]);

  // Sync base language draft when stored base language changes externally
  useEffect(() => {
    setBaseLangDraft(data.baseLanguageCode);
    setBaseLangInvalid(false);
  }, [data.baseLanguageCode]);

  // Sync target term input when switching active language while editing a glossary entry
  useEffect(() => {
    if (!editingGlossaryId || !activeLanguage) return;
    const found = data.glossary.find((g) => g.id === editingGlossaryId);
    if (found) {
      setGlossaryTarget(found.translations[activeLanguage.code] ?? "");
      setGlossaryTargetInvalid(false);
    }
  }, [activeLanguage, data.glossary, editingGlossaryId]);

  // Reset transient drafts & cancel in-flight FileReader on project switch
  const prevProjectIdRef = useRef<string | null>(projectId);
  useEffect(() => {
    if (prevProjectIdRef.current === projectId) return;
    prevProjectIdRef.current = projectId;
    readTokenRef.current += 1;
    if (activeReaderRef.current) {
      try {
        activeReaderRef.current.abort();
      } catch {
        // Ignore abort errors
      }
      activeReaderRef.current = null;
    }
    draftSnapshotsRef.current.clear();
    setErrorMessage(null);
    setInfoMessage(null);
    setOpenDrawer(null);
    setEditingBaseLang(false);
    setBaseLangInvalid(false);
    setLangCodeInvalid(false);
    setLangLabelInvalid(false);
    setQcCpsInvalid(false);
    setQcCharsInvalid(false);
    setQcLinesInvalid(false);
    setEditingGlossaryId(null);
    setGlossarySourceInvalid(false);
    setGlossaryTargetInvalid(false);
    setGlossaryNoteInvalid(false);
    setJsonImportInvalid(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [projectId]);

  // Mount/unmount cleanup for blob download timers & FileReader (<StrictMode> safe)
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      readTokenRef.current += 1;
      if (activeReaderRef.current) {
        try {
          activeReaderRef.current.abort();
        } catch {
          // Ignore
        }
        activeReaderRef.current = null;
      }
      if (typeof window !== "undefined") {
        for (const [timerId, url] of downloadTimersRef.current) {
          window.clearTimeout(timerId);
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Ignore
          }
        }
      }
      downloadTimersRef.current.clear();
    };
  }, []);

  // LIFO Escape handler for open drawers / inline base language editor
  useEffect(() => {
    if (openDrawer === null && !editingBaseLang) return;
    return registerModalEscapeHandler(() => {
      if (openDrawer !== null) {
        setOpenDrawer(null);
      } else {
        setEditingBaseLang(false);
        setBaseLangDraft(data.baseLanguageCode);
        setBaseLangInvalid(false);
      }
    });
  }, [data.baseLanguageCode, editingBaseLang, openDrawer]);

  // Propagate latest storage error cleanly into single role="alert"
  const displayedAlert = errorMessage ?? storeSnapshot.lastStorageError;

  const setOkInfo = useCallback((msg: string) => {
    setErrorMessage(null);
    subtitleLocalizationActions.clearStorageError();
    setInfoMessage(msg);
  }, []);

  const setAlert = useCallback((msg: string) => {
    setInfoMessage(null);
    setErrorMessage(msg);
  }, []);

  const triggerBlobDownload = useCallback(
    (content: string, mimeType: string, filename: string) => {
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        setAlert("この環境ではファイルダウンロードが利用できません");
        return;
      }
      const safeName = sanitizeExportFilename(filename);
      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = safeName;
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);

      if (typeof window !== "undefined") {
        const timerId = window.setTimeout(() => {
          downloadTimersRef.current.delete(timerId);
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Ignore
          }
        }, BLOB_REVOKE_GRACE_MS);
        downloadTimersRef.current.set(timerId, url);
      } else {
        URL.revokeObjectURL(url);
      }
    },
    [setAlert],
  );

  // Reports per language for language switcher badges
  const reportByLang = useMemo(() => {
    const map: Record<string, ReturnType<typeof analyzeLocalizedTrackQc>> = {};
    for (const lang of data.languages) {
      map[lang.code] = analyzeLocalizedTrackQc(baseCues, data, lang.code);
    }
    return map;
  }, [baseCues, data]);

  const activeReport = activeLanguage ? (reportByLang[activeLanguage.code] ?? null) : null;

  const filteredCues = useMemo(() => {
    if (!activeReport) return [];
    const q = searchQuery.trim().toLowerCase();
    return activeBaseCues.filter((cue) => {
      const qc = activeReport.byCueId[cue.id];
      if (!qc) return false;
      if (filterMode === "issues" && qc.issues.length === 0) return false;
      if (filterMode === "untranslated" && qc.status !== "untranslated") return false;
      if (filterMode === "glossary" && qc.glossaryWarnings.length === 0) return false;
      if (q) {
        const hay = `${cue.text}\n${qc.text}\n${qc.note}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [activeBaseCues, activeReport, filterMode, searchQuery]);

  const shouldIgnoreKey = (e: KeyboardEvent<HTMLElement>): boolean => {
    if (e.repeat || isImeComposingStudioKey(e)) return true;
    return false;
  };

  const handleSaveBaseLanguage = () => {
    const res = subtitleLocalizationActions.setBaseLanguageCode(projectId, baseLangDraft, storage);
    if (!res.ok) {
      setBaseLangInvalid(true);
      setAlert(res.error ?? "基準言語コードを更新できませんでした");
      return;
    }
    setBaseLangInvalid(false);
    setEditingBaseLang(false);
    setOkInfo(`基準言語を「${baseLangDraft.trim()}」に変更しました`);
  };

  const handleAddLanguage = () => {
    const res = subtitleLocalizationActions.addLanguage(
      projectId,
      { code: newLangCode, label: newLangLabel },
      storage,
    );
    if (!res.ok) {
      const msg = res.error ?? "言語を追加できませんでした";
      setLangCodeInvalid(!msg.includes("表示名"));
      setLangLabelInvalid(msg.includes("表示名"));
      setAlert(msg);
      return;
    }
    const addedCode = newLangCode.trim();
    setLangCodeInvalid(false);
    setLangLabelInvalid(false);
    setSelectedLangCode(addedCode);
    setNewLangCode("");
    setNewLangLabel("");
    setOpenDrawer(null);
    setOkInfo(`言語「${addedCode}」を追加しました`);
  };

  const handleRemoveLanguage = (langCode: string) => {
    const res = subtitleLocalizationActions.removeLanguage(projectId, langCode, storage);
    if (!res.ok) {
      setAlert(res.error ?? "言語を削除できませんでした");
      return;
    }
    setOkInfo(`言語「${langCode}」を削除しました（取り消しで復元できます）`);
  };

  const handleSaveThresholds = () => {
    if (!activeLanguage) return;
    const res = subtitleLocalizationActions.updateLanguageThresholds(
      projectId,
      activeLanguage.code,
      { maxCps: cpsDraft, maxCharsPerLine: charsDraft, maxLines: linesDraft },
      storage,
    );
    if (!res.ok) {
      const msg = res.error ?? "QC 基準値を更新できませんでした";
      setQcCpsInvalid(msg.includes("読了速度"));
      setQcCharsInvalid(msg.includes("1 行文字数"));
      setQcLinesInvalid(msg.includes("最大行数"));
      setAlert(msg);
      return;
    }
    setQcCpsInvalid(false);
    setQcCharsInvalid(false);
    setQcLinesInvalid(false);
    setOpenDrawer(null);
    setOkInfo(`${activeLanguage.label} の品質基準を更新しました`);
  };

  const handleSaveGlossary = () => {
    if (!activeLanguage) {
      setGlossarySourceInvalid(true);
      setAlert("先に翻訳対象言語を追加してください");
      return;
    }
    const existing = editingGlossaryId
      ? data.glossary.find((g) => g.id === editingGlossaryId)
      : undefined;
    const nextTranslations: Record<string, string> = existing ? { ...existing.translations } : {};
    if (glossaryTarget.trim()) {
      nextTranslations[activeLanguage.code] = glossaryTarget;
    } else if (existing) {
      delete nextTranslations[activeLanguage.code];
    }
    const res = subtitleLocalizationActions.upsertGlossaryEntry(
      projectId,
      {
        ...(existing ? { id: existing.id } : {}),
        sourceTerm: glossarySource,
        translations: nextTranslations,
        note: glossaryNote,
      },
      storage,
    );
    if (!res.ok) {
      const msg = res.error ?? "用語を保存できませんでした";
      setGlossarySourceInvalid(msg.includes("原文用語") || msg.includes("すでに登録"));
      setGlossaryTargetInvalid(msg.includes("指定訳語"));
      setGlossaryNoteInvalid(msg.includes("補足メモ"));
      setAlert(msg);
      return;
    }
    setGlossarySourceInvalid(false);
    setGlossaryTargetInvalid(false);
    setGlossaryNoteInvalid(false);
    setEditingGlossaryId(null);
    setGlossarySource("");
    setGlossaryTarget("");
    setGlossaryNote("");
    setOkInfo(existing ? "用語集を更新しました" : "用語集に登録しました");
  };

  const handleInsertGlossaryTerm = (
    cueId: string,
    currentText: string,
    status: TranslationStatus,
    targetTerm: string,
  ) => {
    if (!activeLanguage) return;
    const applied = applyGlossaryTermToTranslation(currentText, targetTerm, activeLanguage.code);
    if (!applied.changed) return;
    const nextStatus: TranslationStatus =
      status === "approved" ? "reviewed" : status === "untranslated" ? "draft" : status;
    const res = subtitleLocalizationActions.setCueTranslation(
      projectId,
      activeLanguage.code,
      cueId,
      applied.text,
      storage,
      { recordHistory: true, forceStatus: nextStatus },
    );
    if (!res.ok) {
      setAlert(res.error ?? "指定訳語を挿入できませんでした");
      return;
    }
    setOkInfo(`指定訳語「${targetTerm}」を挿入しました`);
  };

  const handleExportSubtitles = (format: SubtitleExportFormat) => {
    if (!activeLanguage) {
      setAlert("書き出し対象の言語を選択してください");
      return;
    }
    const result =
      exportMode === "bilingual"
        ? format === "srt"
          ? exportBilingualSubtitlesToSrt(baseCues, data, activeLanguage.code, bilingualOrder)
          : format === "vtt"
            ? exportBilingualSubtitlesToVtt(baseCues, data, activeLanguage.code, bilingualOrder)
            : exportBilingualSubtitlesToAss(baseCues, data, activeLanguage.code, bilingualOrder, {
                title: `${projectName} (${activeLanguage.code})`,
              })
        : exportSingleLanguageSubtitles(
            baseCues,
            data,
            activeLanguage.code,
            format,
            untranslatedPolicy,
            { title: `${projectName} (${activeLanguage.code})` },
          );

    const suffix =
      exportMode === "bilingual" ? `bilingual-${activeLanguage.code}` : activeLanguage.code;
    const mime = format === "vtt" ? "text/vtt;charset=utf-8" : "text/plain;charset=utf-8";
    triggerBlobDownload(result.content, mime, `${projectName}_${suffix}.${format}`);
    setOkInfo(
      `${format.toUpperCase()} を書き出しました（出力 ${result.exportedCount} 件 / 除外 ${result.skippedCount} 件）`,
    );
  };

  const handleExportCsv = () => {
    if (!activeLanguage) return;
    const csv = exportLocalizationWorksheetCsv(baseCues, data, activeLanguage.code);
    triggerBlobDownload(
      csv,
      "text/csv;charset=utf-8",
      `${projectName}_l10n_${activeLanguage.code}.csv`,
    );
    setOkInfo(`作業シート CSV（${activeLanguage.label}）を書き出しました`);
  };

  const handleExportMarkdown = () => {
    if (!activeLanguage) return;
    const md = exportLocalizationWorksheetMarkdown(baseCues, data, activeLanguage.code);
    triggerBlobDownload(
      md,
      "text/markdown;charset=utf-8",
      `${projectName}_l10n_${activeLanguage.code}.md`,
    );
    setOkInfo(`作業シート Markdown（${activeLanguage.label}）を書き出しました`);
  };

  const handleExportJson = () => {
    const res = exportLocalizationPackJson(data);
    if (!res.ok) {
      setAlert(res.error);
      return;
    }
    triggerBlobDownload(
      res.json,
      "application/json;charset=utf-8",
      `${projectName}_l10n_pack.json`,
    );
    setOkInfo("ローカライズパック JSON を書き出しました");
  };

  const applyImportedJson = useCallback(
    (raw: string) => {
      const parsed = parseLocalizationPackJson(raw);
      if (!parsed.ok) {
        setJsonImportInvalid(true);
        setAlert(parsed.error);
        return;
      }
      const res = subtitleLocalizationActions.replaceLocalizationData(
        projectId,
        parsed.value,
        storage,
      );
      if (!res.ok) {
        setJsonImportInvalid(true);
        setAlert(res.error ?? "取り込みに失敗しました");
        return;
      }
      setJsonImportInvalid(false);
      setJsonPasteDraft("");
      setOpenDrawer(null);
      setOkInfo("ローカライズパックを取り込みました（取り消しで復元できます）");
    },
    [projectId, setAlert, setOkInfo, storage],
  );

  const handleJsonFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_L10N_JSON_BYTES) {
      e.target.value = "";
      setJsonImportInvalid(true);
      setAlert(
        `JSON ファイルサイズが上限（${MAX_L10N_JSON_BYTES.toLocaleString()} bytes）を超えています`,
      );
      return;
    }
    readTokenRef.current += 1;
    const token = readTokenRef.current;
    const startedProjectId = projectId;
    if (activeReaderRef.current) {
      try {
        activeReaderRef.current.abort();
      } catch {
        // Ignore
      }
    }
    const reader = new FileReader();
    activeReaderRef.current = reader;
    reader.onload = () => {
      if (
        !mountedRef.current ||
        readTokenRef.current !== token ||
        activeProjectIdRef.current !== startedProjectId
      ) {
        return;
      }
      activeReaderRef.current = null;
      if (fileInputRef.current) fileInputRef.current.value = "";
      const text = typeof reader.result === "string" ? reader.result : "";
      applyImportedJson(text);
    };
    reader.onerror = () => {
      if (!mountedRef.current || readTokenRef.current !== token) return;
      activeReaderRef.current = null;
      if (fileInputRef.current) fileInputRef.current.value = "";
      setJsonImportInvalid(true);
      setAlert("ファイルの読み込みに失敗しました");
    };
    reader.onabort = () => {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
      if (fileInputRef.current) fileInputRef.current.value = "";
    };
    reader.readAsText(file, "utf-8");
  };

  return (
    <section
      data-testid="subtitle-l10n-panel"
      aria-label="多言語字幕ローカライズ"
      className="flex min-w-0 flex-col gap-2 text-[11px] text-[var(--text-primary)]"
    >
      {/* Hidden JSON pack file picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        aria-label="ローカライズパック JSON 読込"
        onChange={handleJsonFileChange}
        className="hidden"
      />

      {/* Header + Undo/Redo */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--tone-cyan-fg)]" />
          <span className="truncate font-semibold">多言語字幕</span>
          {editingBaseLang ? (
            <div className="flex items-center gap-1">
              <input
                type="text"
                data-testid="l10n-base-lang-input"
                aria-label="基準言語コード"
                aria-invalid={baseLangInvalid || undefined}
                value={baseLangDraft}
                onChange={(e) => {
                  setBaseLangDraft(e.target.value);
                  if (baseLangInvalid) setBaseLangInvalid(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !shouldIgnoreKey(e)) {
                    e.preventDefault();
                    handleSaveBaseLanguage();
                  }
                }}
                className="h-[20px] w-[58px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)]"
              />
              <button
                type="button"
                data-testid="l10n-save-base-lang"
                onClick={handleSaveBaseLanguage}
                className="h-[20px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1 text-[10px] text-[var(--text-primary)]"
              >
                保存
              </button>
              <button
                type="button"
                aria-label="基準言語編集をキャンセル"
                onClick={() => {
                  setEditingBaseLang(false);
                  setBaseLangDraft(data.baseLanguageCode);
                  setBaseLangInvalid(false);
                }}
                className="rounded-[2px] p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              data-testid="l10n-edit-base-lang"
              title="基準言語コードを変更"
              onClick={() => {
                setBaseLangDraft(data.baseLanguageCode);
                setBaseLangInvalid(false);
                setEditingBaseLang(true);
              }}
              className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
            >
              基準: {data.baseLanguageCode}
            </button>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="l10n-undo-btn"
            disabled={projectState.undoStack.length === 0}
            title="取り消す"
            onClick={() => {
              const res = subtitleLocalizationActions.undo(projectId, storage);
              if (!res.ok) setAlert(res.error ?? "取り消せませんでした");
              else setOkInfo("直前の操作を取り消しました");
            }}
            className={`inline-flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
          >
            <Undo2 className="h-3 w-3" />
            <span>{projectState.undoStack.length}</span>
          </button>
          <button
            type="button"
            data-testid="l10n-redo-btn"
            disabled={projectState.redoStack.length === 0}
            title="やり直す"
            onClick={() => {
              const res = subtitleLocalizationActions.redo(projectId, storage);
              if (!res.ok) setAlert(res.error ?? "やり直せませんでした");
              else setOkInfo("操作をやり直しました");
            }}
            className={`inline-flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
          >
            <Redo2 className="h-3 w-3" />
            <span>{projectState.redoStack.length}</span>
          </button>
        </div>
      </div>

      {/* Single role="alert" region */}
      {displayedAlert && (
        <div
          role="alert"
          data-testid="l10n-alert"
          className="flex items-start justify-between gap-1.5 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <div className="flex min-w-0 items-start gap-1">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            <span className="break-words">{displayedAlert}</span>
          </div>
          <button
            type="button"
            aria-label="エラー通知を閉じる"
            onClick={() => {
              setErrorMessage(null);
              subtitleLocalizationActions.clearStorageError();
            }}
            className="shrink-0 rounded-[2px] p-0.5 hover:bg-[var(--btn-danger-bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Status info notice */}
      {infoMessage && !displayedAlert && (
        <div
          role="status"
          data-testid="l10n-status"
          className="flex items-center justify-between gap-1.5 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          <div className="flex min-w-0 items-center gap-1">
            <CheckCircle2 className="h-3 w-3 shrink-0" />
            <span className="truncate">{infoMessage}</span>
          </div>
          <button
            type="button"
            aria-label="通知を閉じる"
            onClick={() => setInfoMessage(null)}
            className="shrink-0 rounded-[2px] p-0.5 hover:bg-[var(--tone-emerald-bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Language selector pills + Add button */}
      <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
        <div className="flex items-center justify-between gap-1">
          <span className="text-[10px] font-medium text-[var(--text-secondary)]">
            対象言語 ({data.languages.length}/{MAX_TARGET_LANGUAGES})
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="l10n-open-add-lang"
              disabled={data.languages.length >= MAX_TARGET_LANGUAGES}
              onClick={() => setOpenDrawer((d) => (d === "add_language" ? null : "add_language"))}
              className={`inline-flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
            >
              <Plus className="h-3 w-3" />
              <span>追加</span>
            </button>
            <button
              type="button"
              data-testid="l10n-open-qc"
              disabled={!activeLanguage}
              onClick={() => {
                if (openDrawer === "qc_settings") {
                  setOpenDrawer(null);
                } else if (activeLanguage) {
                  setCpsDraft(String(activeLanguage.thresholds.maxCps));
                  setCharsDraft(String(activeLanguage.thresholds.maxCharsPerLine));
                  setLinesDraft(String(activeLanguage.thresholds.maxLines));
                  setQcCpsInvalid(false);
                  setQcCharsInvalid(false);
                  setQcLinesInvalid(false);
                  setOpenDrawer("qc_settings");
                }
              }}
              className={`inline-flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
            >
              <Settings2 className="h-3 w-3" />
              <span>基準</span>
            </button>
            <button
              type="button"
              data-testid="l10n-open-glossary"
              onClick={() => setOpenDrawer((d) => (d === "glossary" ? null : "glossary"))}
              className="inline-flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] hover:bg-[var(--bg-hover)]"
            >
              <BookOpen className="h-3 w-3" />
              <span>用語 ({data.glossary.length})</span>
            </button>
          </div>
        </div>

        {data.languages.length === 0 ? (
          <div className="rounded-[2px] border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-secondary)]">
            翻訳対象言語がありません。「追加」から BCP-47 言語を追加してください。
          </div>
        ) : (
          <div className="flex flex-wrap gap-1">
            {data.languages.map((lang) => {
              const r = reportByLang[lang.code];
              const isSelected = activeLanguage?.code === lang.code;
              return (
                <div key={lang.code} className="inline-flex items-center">
                  <button
                    type="button"
                    data-testid={`l10n-lang-btn-${lang.code}`}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedLangCode(lang.code)}
                    className={`inline-flex h-[24px] items-center gap-1 rounded-l-[2px] border px-1.5 text-[10px] whitespace-nowrap transition-colors ${
                      isSelected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="font-medium">{lang.code}</span>
                    <span className="tabular-nums text-[var(--text-muted)]">
                      {r?.progressPercent ?? 0}%
                    </span>
                    {r && r.issueCueCount > 0 && (
                      <span className="rounded-[2px] bg-[var(--tone-amber-bg)] px-1 text-[10px] tabular-nums text-[var(--tone-amber-fg)]">
                        {r.issueCueCount}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label={`${lang.label} を削除`}
                    title={`${lang.label} (${lang.code}) を削除`}
                    onClick={() => handleRemoveLanguage(lang.code)}
                    className="inline-flex h-[24px] items-center rounded-r-[2px] border border-l-0 border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Active language QC summary bar */}
        {activeLanguage && activeReport && (
          <div className="flex flex-wrap items-center justify-between gap-1 border-t border-[var(--border-subtle)] pt-1.5 text-[10px] text-[var(--text-secondary)]">
            <span className="tabular-nums">
              {activeLanguage.label}: 訳済 {activeReport.translatedCount}/{activeReport.totalCues} (
              {activeReport.progressPercent}%) / 承認 {activeReport.approvedPercent}%
            </span>
            <div className="flex flex-wrap items-center gap-1 tabular-nums">
              <span>{activeReport.thresholds.maxCps} CPS</span>
              <span>{activeReport.thresholds.maxCharsPerLine} 字/行</span>
              <span>最大 {activeReport.thresholds.maxLines} 行</span>
              {activeReport.counts.glossaryMismatch > 0 && (
                <span className="rounded-[2px] bg-[var(--tone-purple-bg)] px-1 text-[var(--tone-purple-fg)]">
                  用語揺れ {activeReport.counts.glossaryMismatch}
                </span>
              )}
            </div>
          </div>
        )}

        {activeReport && activeReport.orphanCueIds.length > 0 && (
          <div className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--toast-banner-warn-bg)] px-1.5 py-1 text-[10px] text-[var(--tone-amber-fg)]">
            <span>基準字幕に無い孤児訳文が {activeReport.orphanCueIds.length} 件あります</span>
            <button
              type="button"
              data-testid="l10n-prune-orphans"
              onClick={() => {
                const res = subtitleLocalizationActions.pruneOrphanTranslations(
                  projectId,
                  activeBaseCues.map((c) => c.id),
                  storage,
                );
                if (!res.ok) setAlert(res.error ?? "整理に失敗しました");
                else setOkInfo("未使用の孤児訳文を整理しました");
              }}
              className="shrink-0 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              整理
            </button>
          </div>
        )}
      </div>

      {/* Collapsible Drawer: Add Language */}
      {openDrawer === "add_language" && (
        <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold">言語を追加 (BCP-47)</span>
            <button type="button" aria-label="閉じる" onClick={() => setOpenDrawer(null)}>
              <X className="h-3 w-3" />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="text"
              aria-label="言語コード"
              aria-invalid={langCodeInvalid || undefined}
              placeholder="例: fr, pt-BR"
              value={newLangCode}
              onChange={(e) => {
                setNewLangCode(e.target.value);
                if (langCodeInvalid) setLangCodeInvalid(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !shouldIgnoreKey(e)) {
                  e.preventDefault();
                  handleAddLanguage();
                }
              }}
              className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
            />
            <input
              type="text"
              aria-label="言語表示名"
              aria-invalid={langLabelInvalid || undefined}
              placeholder="例: フランス語"
              value={newLangLabel}
              onChange={(e) => {
                setNewLangLabel(e.target.value);
                if (langLabelInvalid) setLangLabelInvalid(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !shouldIgnoreKey(e)) {
                  e.preventDefault();
                  handleAddLanguage();
                }
              }}
              className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
            />
          </div>
          <button
            type="button"
            data-testid="l10n-submit-add-lang"
            onClick={handleAddLanguage}
            className="h-[24px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            言語を追加
          </button>
        </div>
      )}

      {/* Collapsible Drawer: QC Settings */}
      {openDrawer === "qc_settings" && activeLanguage && (
        <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold">
              {activeLanguage.label} の読了速度・文字数基準
            </span>
            <button type="button" aria-label="閉じる" onClick={() => setOpenDrawer(null)}>
              <X className="h-3 w-3" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1.5 text-[10px]">
            <label className="flex flex-col gap-0.5">
              <span className="text-[var(--text-secondary)]">上限 CPS</span>
              <input
                type="text"
                inputMode="decimal"
                aria-invalid={qcCpsInvalid || undefined}
                value={cpsDraft}
                onChange={(e) => {
                  setCpsDraft(e.target.value);
                  if (qcCpsInvalid) setQcCpsInvalid(false);
                }}
                className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 tabular-nums text-[var(--text-primary)]"
              />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[var(--text-secondary)]">1行上限字数</span>
              <input
                type="text"
                inputMode="numeric"
                aria-invalid={qcCharsInvalid || undefined}
                value={charsDraft}
                onChange={(e) => {
                  setCharsDraft(e.target.value);
                  if (qcCharsInvalid) setQcCharsInvalid(false);
                }}
                className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 tabular-nums text-[var(--text-primary)]"
              />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[var(--text-secondary)]">最大行数</span>
              <input
                type="text"
                inputMode="numeric"
                aria-invalid={qcLinesInvalid || undefined}
                value={linesDraft}
                onChange={(e) => {
                  setLinesDraft(e.target.value);
                  if (qcLinesInvalid) setQcLinesInvalid(false);
                }}
                className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 tabular-nums text-[var(--text-primary)]"
              />
            </label>
          </div>
          <button
            type="button"
            data-testid="l10n-save-qc"
            onClick={handleSaveThresholds}
            className="h-[24px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            基準を保存
          </button>
        </div>
      )}

      {/* Collapsible Drawer: Glossary */}
      {openDrawer === "glossary" && (
        <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold">
              用語集 ({data.glossary.length}/{MAX_GLOSSARY_ENTRIES})
            </span>
            <button type="button" aria-label="閉じる" onClick={() => setOpenDrawer(null)}>
              <X className="h-3 w-3" />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="text"
              aria-label="原文用語"
              aria-invalid={glossarySourceInvalid || undefined}
              placeholder="原文用語（例: 仕立屋）"
              value={glossarySource}
              onChange={(e) => {
                setGlossarySource(e.target.value);
                if (glossarySourceInvalid) setGlossarySourceInvalid(false);
              }}
              className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
            />
            <input
              type="text"
              aria-label="指定訳語"
              aria-invalid={glossaryTargetInvalid || undefined}
              placeholder={`${activeLanguage?.code ?? "対象"} の指定訳語`}
              value={glossaryTarget}
              onChange={(e) => {
                setGlossaryTarget(e.target.value);
                if (glossaryTargetInvalid) setGlossaryTargetInvalid(false);
              }}
              className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
            />
          </div>
          <div className="flex gap-1">
            <input
              type="text"
              aria-label="用語メモ"
              aria-invalid={glossaryNoteInvalid || undefined}
              placeholder="補足メモ（任意）"
              value={glossaryNote}
              onChange={(e) => {
                setGlossaryNote(e.target.value);
                if (glossaryNoteInvalid) setGlossaryNoteInvalid(false);
              }}
              className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
            />
            {editingGlossaryId && (
              <button
                type="button"
                onClick={() => {
                  setEditingGlossaryId(null);
                  setGlossarySource("");
                  setGlossaryTarget("");
                  setGlossaryNote("");
                  setGlossarySourceInvalid(false);
                  setGlossaryTargetInvalid(false);
                  setGlossaryNoteInvalid(false);
                }}
                className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                取消
              </button>
            )}
            <button
              type="button"
              data-testid="l10n-add-glossary"
              onClick={handleSaveGlossary}
              className="shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              {editingGlossaryId ? "更新" : "登録"}
            </button>
          </div>
          {data.glossary.length > 0 && (
            <ul className="max-h-[140px] space-y-1 overflow-y-auto pt-1">
              {data.glossary.map((entry) => (
                <li
                  key={entry.id}
                  className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px]"
                >
                  <span className="min-w-0 truncate">
                    <strong>{entry.sourceTerm}</strong>
                    {activeLanguage && entry.translations[activeLanguage.code]
                      ? ` → ${entry.translations[activeLanguage.code]}`
                      : " （未指定）"}
                  </span>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      data-testid={`l10n-edit-glossary-${entry.id}`}
                      aria-label={`用語 ${entry.sourceTerm} を編集`}
                      onClick={() => {
                        setEditingGlossaryId(entry.id);
                        setGlossarySource(entry.sourceTerm);
                        setGlossaryTarget(
                          activeLanguage ? (entry.translations[activeLanguage.code] ?? "") : "",
                        );
                        setGlossaryNote(entry.note);
                        setGlossarySourceInvalid(false);
                        setGlossaryTargetInvalid(false);
                        setGlossaryNoteInvalid(false);
                      }}
                      className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      編集
                    </button>
                    <button
                      type="button"
                      aria-label={`用語 ${entry.sourceTerm} を削除`}
                      onClick={() => {
                        const res = subtitleLocalizationActions.removeGlossaryEntry(
                          projectId,
                          entry.id,
                          storage,
                        );
                        if (!res.ok) setAlert(res.error ?? "削除に失敗しました");
                        else if (editingGlossaryId === entry.id) {
                          setEditingGlossaryId(null);
                          setGlossarySource("");
                          setGlossaryTarget("");
                          setGlossaryNote("");
                        }
                      }}
                      className="shrink-0 rounded-[2px] p-0.5 text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Search + Filter */}
      <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            aria-label="多言語字幕を検索"
            placeholder="原文・訳文・訳注を検索..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-6 pr-2 text-[10px] text-[var(--text-primary)]"
          />
        </div>
        <div className="flex flex-wrap gap-1">
          {(
            [
              { id: "all", label: "すべて" },
              { id: "issues", label: "問題あり" },
              { id: "untranslated", label: "未翻訳" },
              { id: "glossary", label: "用語揺れ" },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filterMode === f.id}
              onClick={() => setFilterMode(f.id)}
              className={`h-[22px] rounded-[2px] border px-1.5 text-[10px] whitespace-nowrap ${
                filterMode === f.id
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Parallel Cue Editor List */}
      <div className="flex flex-col gap-1.5">
        {activeBaseCues.length === 0 ? (
          <div className="rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-4 text-center text-[10px] text-[var(--text-secondary)]">
            タイムラインに基準字幕がありません。「字幕」タブから字幕を追加するか SRT
            を読み込んでください。
          </div>
        ) : !activeLanguage ? (
          <div className="rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-3 text-center text-[10px] text-[var(--text-secondary)]">
            翻訳対象言語を選択または追加してください。
          </div>
        ) : filteredCues.length === 0 ? (
          <div className="rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-3 text-center text-[10px] text-[var(--text-secondary)]">
            条件に一致する字幕はありません。
          </div>
        ) : (
          filteredCues.map((cue) => {
            const qc = activeReport?.byCueId[cue.id];
            if (!qc) return null;
            const draftKey = `${projectId ?? ""}:${activeLanguage.code}:${cue.id}`;
            return (
              <div
                key={cue.id}
                data-testid={`l10n-cue-row-${cue.id}`}
                className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <button
                    type="button"
                    data-testid={`l10n-jump-${cue.id}`}
                    onClick={() => {
                      studio.setPlayheadMs(cue.startMs);
                      studio.setSelectedSubtitleCueId(cue.id);
                    }}
                    className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-timecode text-[10px] text-[var(--tone-cyan-fg)] hover:bg-[var(--bg-hover)]"
                  >
                    <Clock className="h-2.5 w-2.5" />
                    <span>{formatRulerLabel(cue.startMs)}</span>
                  </button>
                  <div className="flex items-center gap-1">
                    {qc.cps !== null && (
                      <span
                        className={`rounded-[2px] px-1 py-0.5 text-[10px] tabular-nums ${
                          qc.issues.some((i) => i.code === "cps_exceeded")
                            ? "bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                            : "bg-[var(--bg-canvas)] text-[var(--text-muted)]"
                        }`}
                      >
                        {qc.cps.toFixed(1)} CPS
                      </span>
                    )}
                    <select
                      aria-label={`${cue.id} の翻訳状態`}
                      value={qc.status}
                      onChange={(e) => {
                        const next = e.target.value as TranslationStatus;
                        const res = subtitleLocalizationActions.setTranslationStatus(
                          projectId,
                          activeLanguage.code,
                          cue.id,
                          next,
                          storage,
                        );
                        if (!res.ok) setAlert(res.error ?? "状態を変更できませんでした");
                      }}
                      className="h-[22px] rounded-[2px] border border-[var(--select-border)] px-1 text-[10px]"
                    >
                      {(Object.keys(STATUS_LABEL_JA) as TranslationStatus[]).map((st) => {
                        const hasText = qc.text.trim().length > 0;
                        const optionDisabled = hasText
                          ? st === "untranslated"
                          : st !== "untranslated";
                        return (
                          <option key={st} value={st} disabled={optionDisabled}>
                            {STATUS_LABEL_JA[st]}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>

                <div className="rounded-[2px] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px] text-[var(--text-secondary)]">
                  {cue.text}
                </div>

                <textarea
                  data-testid={`l10n-cue-textarea-${cue.id}`}
                  aria-label={`${cue.id} の ${activeLanguage.label} 訳文`}
                  rows={2}
                  value={qc.text}
                  placeholder={`${activeLanguage.label} の訳文を入力...`}
                  onFocus={() => {
                    draftSnapshotsRef.current.set(draftKey, true);
                  }}
                  onBlur={() => {
                    draftSnapshotsRef.current.delete(draftKey);
                  }}
                  onChange={(e) => {
                    const isFirstEditInFocus = draftSnapshotsRef.current.get(draftKey) !== false;
                    const res = subtitleLocalizationActions.setCueTranslation(
                      projectId,
                      activeLanguage.code,
                      cue.id,
                      e.target.value,
                      storage,
                      { recordHistory: isFirstEditInFocus },
                    );
                    if (!res.ok) {
                      setAlert(res.error ?? "訳文を保存できませんでした");
                      return;
                    }
                    if (isFirstEditInFocus) {
                      draftSnapshotsRef.current.set(draftKey, false);
                    }
                  }}
                  className="min-h-[42px] w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                />

                <input
                  type="text"
                  aria-label={`${cue.id} の訳注メモ`}
                  placeholder="訳注メモ（任意）"
                  value={qc.note}
                  onFocus={() => {
                    draftSnapshotsRef.current.set(`${draftKey}:note`, true);
                  }}
                  onBlur={() => {
                    draftSnapshotsRef.current.delete(`${draftKey}:note`);
                  }}
                  onChange={(e) => {
                    const nk = `${draftKey}:note`;
                    const isFirst = draftSnapshotsRef.current.get(nk) !== false;
                    const res = subtitleLocalizationActions.setCueNote(
                      projectId,
                      activeLanguage.code,
                      cue.id,
                      e.target.value,
                      storage,
                      { recordHistory: isFirst },
                    );
                    if (!res.ok) {
                      setAlert(res.error ?? "訳注を保存できませんでした");
                      return;
                    }
                    if (isFirst) draftSnapshotsRef.current.set(nk, false);
                  }}
                  className="h-[22px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-secondary)]"
                />

                {qc.issues.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    {qc.issues.map((issue) => (
                      <span
                        key={`${issue.code}:${issue.detailJa}`}
                        title={issue.detailJa}
                        className={`rounded-[2px] px-1 py-0.5 text-[10px] ${
                          issue.code === "glossary_mismatch"
                            ? "bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]"
                            : issue.code === "untranslated"
                              ? "bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                              : "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        }`}
                      >
                        {issue.labelJa}
                      </span>
                    ))}
                  </div>
                )}

                {qc.glossaryWarnings.length > 0 && (
                  <div className="flex flex-col gap-1 pt-0.5">
                    {qc.glossaryWarnings.map((w) => (
                      <div
                        key={w.entryId}
                        className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-purple-fg)]"
                      >
                        <span className="min-w-0 truncate">
                          「{w.sourceTerm}」→「{w.targetTerm}」
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            handleInsertGlossaryTerm(cue.id, qc.text, qc.status, w.targetTerm)
                          }
                          className="shrink-0 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          挿入
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Export & JSON Round-Trip Section */}
      <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
        <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
          書き出し・JSON パック往復
        </span>
        <div className="flex flex-wrap items-center gap-1 text-[10px]">
          <button
            type="button"
            aria-pressed={exportMode === "bilingual"}
            onClick={() => setExportMode("bilingual")}
            className={`h-[22px] rounded-[2px] border px-1.5 ${
              exportMode === "bilingual"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
            }`}
          >
            二言語併記
          </button>
          <button
            type="button"
            aria-pressed={exportMode === "single"}
            onClick={() => setExportMode("single")}
            className={`h-[22px] rounded-[2px] border px-1.5 ${
              exportMode === "single"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
            }`}
          >
            単一言語
          </button>
          {exportMode === "bilingual" ? (
            <select
              aria-label="二言語の上下順"
              value={bilingualOrder}
              onChange={(e) => setBilingualOrder(e.target.value as BilingualOrder)}
              className="h-[22px] rounded-[2px] border border-[var(--select-border)] px-1 text-[10px]"
            >
              <option value="base_top">上:基準 / 下:訳文</option>
              <option value="target_top">上:訳文 / 下:基準</option>
            </select>
          ) : (
            <select
              aria-label="未翻訳時の出力方針"
              value={untranslatedPolicy}
              onChange={(e) => setUntranslatedPolicy(e.target.value as UntranslatedExportPolicy)}
              className="h-[22px] rounded-[2px] border border-[var(--select-border)] px-1 text-[10px]"
            >
              <option value="skip">未翻訳はスキップ</option>
              <option value="fallback_base">未翻訳は基準で代用</option>
            </select>
          )}
        </div>

        <div className="grid grid-cols-3 gap-1">
          {(["srt", "vtt", "ass"] as const).map((fmt) => (
            <button
              key={fmt}
              type="button"
              data-testid={`l10n-export-${fmt}`}
              disabled={!activeLanguage}
              onClick={() => handleExportSubtitles(fmt)}
              className={`inline-flex h-[24px] items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
            >
              <Download className="h-3 w-3" />
              <span>{fmt.toUpperCase()}</span>
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            disabled={!activeLanguage}
            onClick={handleExportCsv}
            className={`inline-flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
          >
            <FileSpreadsheet className="h-3 w-3" />
            <span>作業シート CSV</span>
          </button>
          <button
            type="button"
            disabled={!activeLanguage}
            onClick={handleExportMarkdown}
            className={`inline-flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
          >
            <FileText className="h-3 w-3" />
            <span>Markdown</span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] hover:bg-[var(--bg-hover)]"
          >
            <FileJson className="h-3 w-3" />
            <span>JSON 書出</span>
          </button>
          <button
            type="button"
            data-testid="l10n-open-import-json"
            onClick={() => setOpenDrawer((d) => (d === "import_json" ? null : "import_json"))}
            className="inline-flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] hover:bg-[var(--bg-hover)]"
          >
            <Upload className="h-3 w-3" />
            <span>JSON 読込</span>
          </button>
        </div>

        {openDrawer === "import_json" && (
          <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold">ローカライズ JSON を取り込み</span>
              <button type="button" aria-label="閉じる" onClick={() => setOpenDrawer(null)}>
                <X className="h-3 w-3" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] hover:bg-[var(--bg-hover)]"
            >
              ファイルを選択 (.json)
            </button>
            <textarea
              aria-label="ローカライズ JSON 貼り付け"
              aria-invalid={jsonImportInvalid || undefined}
              rows={3}
              value={jsonPasteDraft}
              onChange={(e) => {
                setJsonPasteDraft(e.target.value);
                if (jsonImportInvalid) setJsonImportInvalid(false);
              }}
              placeholder="または JSON をここに貼り付け..."
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 text-[10px] text-[var(--text-primary)]"
            />
            <button
              type="button"
              data-testid="l10n-apply-import-json"
              onClick={() => applyImportedJson(jsonPasteDraft)}
              className="h-[24px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              取り込みを実行（全置換）
            </button>
          </div>
        )}
      </div>
      <SubtitleTimingQcStudioPanel projectId={projectId} storage={storage} />
    </section>
  );
}
