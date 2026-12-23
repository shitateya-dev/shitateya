import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Clapperboard,
  Clock,
  Copy,
  Download,
  GitBranch,
  HelpCircle,
  Layers,
  Lock,
  Plus,
  Redo2,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { TimelineSnapshotDto_Serialize } from "../../generated/bindings";
import type { BibleVersionDocument } from "./bibleVersionEngine";
import {
  extractTimelineCuts,
  formatTimecodeShort,
  type ShotCastingDocument,
} from "./shotCastingEngine";
import {
  compareCutStoryStates,
  getScopedStoryEvents,
  getScopedTemporalFacts,
  previewStoryEventReorder,
  resolveCutStoryTimeline,
  resolveStoryPointSnapshot,
  STORY_EVENT_CATEGORY_META,
  STORY_EVENT_CATEGORY_ORDER,
  STORY_POINT_PHASE_META,
  type StoryEventCategory,
  type StoryEventReorderPreview,
  type StoryPointPhase,
  TEMPORAL_FACT_KIND_META,
  TEMPORAL_FACT_KIND_ORDER,
  type TemporalFactKind,
} from "./storyTimelineEngine";
import {
  exportStoryTimelineContent,
  filterStoryTimeline,
  formatStoryTimelineImportSummary,
  planStoryTimelineImport,
  type StoryTimelineExportFormat,
  type StoryTimelineImportPolicy,
} from "./storyTimelineExport";
import { applyFlashbackStoryTimelineDemo } from "./storyTimelinePresets";
import { storyTimelineActions, useStoryTimelineState } from "./storyTimelineStore";
import type { WorldBibleContext, WorldBibleEntry } from "./worldBibleEngine";

export interface StoryTimelinePanelProps {
  context: WorldBibleContext;
  visibleEntries: readonly WorldBibleEntry[];
  castingDocument: ShotCastingDocument;
  versionDocument: BibleVersionDocument;
  timeline: TimelineSnapshotDto_Serialize | null;
  onJumpToArticle: (entryId: string) => void;
  onJumpToCastingCut: (clipId: string, sceneId: string | null) => void;
  onJumpToVersions: () => void;
}

type InspectorTab = "event_facts" | "cut_binding";

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:opacity-100 disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;
const OBJECT_URL_REVOKE_DELAY_MS = 1000;
function hasControlChar(raw: string, allowMultiline = false): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (allowMultiline && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function validateTextDraft(
  raw: string,
  options: {
    readonly labelJa: string;
    readonly required?: boolean;
    readonly maxLength: number;
    readonly allowMultiline?: boolean;
  },
):
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly errorJa: string } {
  if (hasControlChar(raw, options.allowMultiline)) {
    return { ok: false, errorJa: `${options.labelJa}に制御文字は入力できません` };
  }
  const trimmed = raw.trim();
  if (options.required && !trimmed) {
    return { ok: false, errorJa: `${options.labelJa}を入力してください` };
  }
  if (trimmed.length > options.maxLength) {
    return {
      ok: false,
      errorJa: `${options.labelJa}は ${options.maxLength} 文字以内で入力してください`,
    };
  }
  return { ok: true, value: trimmed };
}

function readImportFileText(file: File): Promise<string> {
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    return Promise.reject(new Error("ファイルサイズが上限（5 MB）を超えています。"));
  }
  if (typeof file.text === "function") {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    if (typeof FileReader === "undefined") {
      reject(new Error("この環境ではファイル読み込みに対応していません。"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("ファイル内容をテキストとして読み込めませんでした。"));
      }
    };
    reader.onerror = () => reject(new Error("ファイルの読み込みに失敗しました。"));
    reader.onabort = () => reject(new Error("ファイルの読み込みが中断されました。"));
    reader.readAsText(file, "utf-8");
  });
}

function resolveContextKey(context: WorldBibleContext): string {
  return [
    context.projectId ?? "",
    context.seriesId ?? "",
    context.sharedScopeId ?? "",
    context.episodeId ?? "",
  ].join("::");
}

const EXPORT_FORMAT_META: Record<
  StoryTimelineExportFormat,
  { readonly label: string; readonly ext: string; readonly mime: string }
> = {
  markdown: { label: "Markdown", ext: "md", mime: "text/markdown;charset=utf-8" },
  csv: { label: "CSV", ext: "csv", mime: "text/csv;charset=utf-8" },
  json: { label: "JSON", ext: "json", mime: "application/json;charset=utf-8" },
};

export function StoryTimelinePanel({
  context,
  visibleEntries,
  castingDocument,
  versionDocument,
  timeline,
  onJumpToArticle,
  onJumpToCastingCut,
  onJumpToVersions,
}: StoryTimelinePanelProps) {
  const timelineState = useStoryTimelineState();
  const {
    document: doc,
    scopeKey,
    selectedEventId,
    selectedPhase,
    selectedCutId,
    compareCutId,
  } = timelineState;

  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("event_facts");
  const [viewMode, setViewMode] = useState<"cut" | "event">("cut");
  const [showAddEventForm, setShowAddEventForm] = useState(false);
  const [showAddFactForm, setShowAddFactForm] = useState(false);
  const [pendingReorder, setPendingReorder] = useState<{
    readonly eventId: string;
    readonly targetOrder: number;
  } | null>(null);
  const [confirmPhaseDraft, setConfirmPhaseDraft] = useState<StoryPointPhase>("at");

  // New event form state
  const [newEventTitle, setNewEventTitle] = useState("");
  const [newEventDate, setNewEventDate] = useState("");
  const [newEventEra, setNewEventEra] = useState("");
  const [newEventCategory, setNewEventCategory] = useState<StoryEventCategory>("encounter");
  const [newEventSummary, setNewEventSummary] = useState("");
  const [newEventPrereqId, setNewEventPrereqId] = useState("");

  // New fact form state
  const [newFactSubjectId, setNewFactSubjectId] = useState("");
  const [newFactRelatedId, setNewFactRelatedId] = useState("");
  const [newFactKind, setNewFactKind] = useState<TemporalFactKind>("knowledge");
  const [newFactLabel, setNewFactLabel] = useState("");
  const [newFactDetail, setNewFactDetail] = useState("");
  const [newFactStartEventId, setNewFactStartEventId] = useState("");
  const [newFactEndEventId, setNewFactEndEventId] = useState("");

  // Ambiguous candidate drafting state
  const [ambiguousCandidatesDraft, setAmbiguousCandidatesDraft] = useState<string[]>([]);
  const [bindingNoteDraft, setBindingNoteDraft] = useState("");

  // Search & category/kind filter state
  const [searchQuery, setSearchQuery] = useState("");
  const [eventCategoryFilter, setEventCategoryFilter] = useState<"all" | StoryEventCategory>("all");
  const [factKindFilter, setFactKindFilter] = useState<"all" | TemporalFactKind>("all");

  // Export & JSON share drawer state
  const [showExchangeDrawer, setShowExchangeDrawer] = useState(false);
  const [exportFormat, setExportFormat] = useState<StoryTimelineExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<StoryTimelineImportPolicy>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    readonly tone: "ok" | "error";
    readonly text: string;
  } | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    readonly tone: "ok" | "error";
    readonly text: string;
  } | null>(null);
  const [isCopyingExport, setIsCopyingExport] = useState(false);
  const [isReadingImportFile, setIsReadingImportFile] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchQueryRef = useRef("");
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const isMountedRef = useRef(true);
  const asyncEpochRef = useRef(0);
  const copyInFlightRef = useRef(false);
  const downloadInFlightRef = useRef(false);
  const importReadingRef = useRef(false);
  const pendingRevokeRef = useRef<Map<ReturnType<typeof setTimeout>, string>>(new Map());
  const escapeRepeatSuppressedRef = useRef(false);
  const escapeKeyHeldRef = useRef(false);

  const updateSearchQuery = useCallback((value: string) => {
    searchQueryRef.current = value;
    setSearchQuery(value);
  }, []);

  const contextKey = useMemo(() => resolveContextKey(context), [context]);
  const prevScopeIdentityRef = useRef(`${scopeKey}::${contextKey}`);
  const prevSelectedCutIdRef = useRef<string | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    const revokeMap = pendingRevokeRef.current;
    return () => {
      isMountedRef.current = false;
      asyncEpochRef.current += 1;
      for (const [timer, url] of revokeMap.entries()) {
        clearTimeout(timer);
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke failures on teardown.
        }
      }
      revokeMap.clear();
    };
  }, []);

  const showActionFeedback = useCallback((tone: "ok" | "error", text: string) => {
    setExchangeFeedback(null);
    setActionFeedback({ tone, text });
  }, []);

  const showExchangeFeedback = useCallback((tone: "ok" | "error", text: string) => {
    setActionFeedback(null);
    setExchangeFeedback({ tone, text });
  }, []);

  const clearNewEventForm = useCallback(() => {
    setNewEventTitle("");
    setNewEventDate("");
    setNewEventEra("");
    setNewEventCategory("encounter");
    setNewEventSummary("");
    setNewEventPrereqId("");
  }, []);

  const clearNewFactForm = useCallback(() => {
    setNewFactSubjectId("");
    setNewFactRelatedId("");
    setNewFactKind("knowledge");
    setNewFactLabel("");
    setNewFactDetail("");
    setNewFactStartEventId("");
    setNewFactEndEventId("");
  }, []);

  // Scope / context switch cleanup
  useEffect(() => {
    const identity = `${scopeKey}::${contextKey}`;
    if (prevScopeIdentityRef.current === identity) return;
    prevScopeIdentityRef.current = identity;
    asyncEpochRef.current += 1;
    copyInFlightRef.current = false;
    downloadInFlightRef.current = false;
    importReadingRef.current = false;
    setIsCopyingExport(false);
    setIsReadingImportFile(false);
    setShowAddEventForm(false);
    setShowAddFactForm(false);
    clearNewEventForm();
    clearNewFactForm();
    setPendingReorder(null);
    setConfirmPhaseDraft("at");
    setAmbiguousCandidatesDraft([]);
    setBindingNoteDraft("");
    updateSearchQuery("");
    setEventCategoryFilter("all");
    setFactKindFilter("all");
    setShowExchangeDrawer(false);
    setExportFormat("markdown");
    setImportPolicy("skip");
    setImportJsonText("");
    if (importFileInputRef.current) {
      importFileInputRef.current.value = "";
    }
    setExchangeFeedback(null);
    setActionFeedback(null);
  }, [scopeKey, contextKey, clearNewEventForm, clearNewFactForm, updateSearchQuery]);

  const scopedEvents = useMemo(() => getScopedStoryEvents(doc, scopeKey), [doc, scopeKey]);
  const scopedFacts = useMemo(() => getScopedTemporalFacts(doc, scopeKey), [doc, scopeKey]);

  const entryLookup = useMemo(() => {
    const map = new Map<string, WorldBibleEntry>();
    for (const entry of visibleEntries) {
      map.set(entry.entryId, entry);
    }
    return map;
  }, [visibleEntries]);

  const filterResult = useMemo(
    () =>
      filterStoryTimeline({
        events: scopedEvents,
        facts: scopedFacts,
        entryLookup,
        filter: {
          query: searchQuery,
          eventCategory: eventCategoryFilter,
          factKind: factKindFilter,
        },
      }),
    [entryLookup, eventCategoryFilter, factKindFilter, scopedEvents, scopedFacts, searchQuery],
  );

  const exportPreview = useMemo(
    () =>
      showExchangeDrawer
        ? exportStoryTimelineContent(exportFormat, {
            events: filterResult.filteredEvents,
            facts: filterResult.filteredFacts,
            entryLookup,
            allEventsForLabels: scopedEvents,
          })
        : "",
    [
      entryLookup,
      exportFormat,
      filterResult.filteredEvents,
      filterResult.filteredFacts,
      scopedEvents,
      showExchangeDrawer,
    ],
  );

  const characterAndSubjectEntries = useMemo(
    () =>
      visibleEntries.filter(
        (e) =>
          e.kind === "character" ||
          e.kind === "organization" ||
          e.kind === "product" ||
          e.kind === "prop",
      ),
    [visibleEntries],
  );

  const timelineCuts = useMemo(
    () => extractTimelineCuts(timeline, castingDocument.manualCuts, context.projectId),
    [timeline, castingDocument.manualCuts, context.projectId],
  );

  const resolvedCuts = useMemo(
    () =>
      timelineCuts.map((cut) =>
        resolveCutStoryTimeline(doc, scopeKey, cut, {
          visibleEntries,
          castingDoc: castingDocument,
          versionDoc: versionDocument,
          context,
        }),
      ),
    [doc, scopeKey, timelineCuts, visibleEntries, castingDocument, versionDocument, context],
  );

  const selectedEvent = useMemo(() => {
    if (selectedEventId) {
      const exact = scopedEvents.find((ev) => ev.eventId === selectedEventId);
      if (exact) return exact;
    }
    return scopedEvents[0] ?? null;
  }, [scopedEvents, selectedEventId]);

  const selectedCutResolved = useMemo(() => {
    if (selectedCutId) {
      const exact = resolvedCuts.find((c) => c.cut.clipId === selectedCutId);
      if (exact) return exact;
    }
    return resolvedCuts[0] ?? null;
  }, [resolvedCuts, selectedCutId]);

  const compareCutResolved = useMemo(() => {
    if (!compareCutId) return null;
    if (selectedCutResolved && compareCutId === selectedCutResolved.cut.clipId) return null;
    return resolvedCuts.find((c) => c.cut.clipId === compareCutId) ?? null;
  }, [resolvedCuts, compareCutId, selectedCutResolved]);

  const eventSnapshot = useMemo(() => {
    if (!selectedEvent) return null;
    return resolveStoryPointSnapshot(
      doc,
      scopeKey,
      selectedEvent.eventId,
      selectedPhase,
      visibleEntries,
    );
  }, [doc, scopeKey, selectedEvent, selectedPhase, visibleEntries]);

  const activeSnapshot =
    viewMode === "cut" && selectedCutResolved ? selectedCutResolved.snapshot : eventSnapshot;

  const cutComparison = useMemo(() => {
    if (!selectedCutResolved || !compareCutResolved) return null;
    return compareCutStoryStates(selectedCutResolved, compareCutResolved);
  }, [selectedCutResolved, compareCutResolved]);

  const reorderPreview: StoryEventReorderPreview | null = useMemo(() => {
    if (!pendingReorder) return null;
    return previewStoryEventReorder(
      doc,
      scopeKey,
      pendingReorder.eventId,
      pendingReorder.targetOrder,
      {
        visibleEntries,
        cuts: timelineCuts,
        castingDoc: castingDocument,
        versionDoc: versionDocument,
      },
    );
  }, [
    pendingReorder,
    doc,
    scopeKey,
    visibleEntries,
    timelineCuts,
    castingDocument,
    versionDocument,
  ]);

  const unconfirmedCutCount = useMemo(
    () => resolvedCuts.filter((c) => c.requiresConfirmation).length,
    [resolvedCuts],
  );

  const pinnedVersionCount = useMemo(
    () => versionDocument.adoptions.filter((a) => a.pinned).length,
    [versionDocument.adoptions],
  );

  const totalCutExceptionCount = useMemo(
    () => resolvedCuts.reduce((sum, c) => sum + c.cutExceptions.length, 0),
    [resolvedCuts],
  );

  const activeCutId = selectedCutResolved?.cut.clipId ?? null;
  useEffect(() => {
    if (prevSelectedCutIdRef.current === activeCutId) return;
    prevSelectedCutIdRef.current = activeCutId;
    setAmbiguousCandidatesDraft([]);
    setBindingNoteDraft("");
  }, [activeCutId]);

  const isMainViewVisible = scopedEvents.length > 0 || showAddEventForm;
  const isExchangeDrawerVisible = isMainViewVisible && showExchangeDrawer;
  const isAddEventFormVisible = showAddEventForm;
  const isAddFactFormVisible =
    isMainViewVisible && inspectorTab === "event_facts" && showAddFactForm;
  const isReorderPreviewVisible =
    isMainViewVisible && Boolean(reorderPreview && !reorderPreview.isNoOp);
  const hasAnyModalOverlay =
    isExchangeDrawerVisible ||
    isAddEventFormVisible ||
    isAddFactFormVisible ||
    isReorderPreviewVisible;

  useEffect(() => {
    if (!hasAnyModalOverlay) {
      escapeRepeatSuppressedRef.current = false;
      escapeKeyHeldRef.current = false;
      return;
    }
    const handleCaptureKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (isImeComposingKeyEvent(event)) return;
      escapeRepeatSuppressedRef.current = Boolean(event.repeat);
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      escapeKeyHeldRef.current = false;
      escapeRepeatSuppressedRef.current = false;
    };
    const handleWindowBlur = () => {
      escapeKeyHeldRef.current = false;
      escapeRepeatSuppressedRef.current = false;
    };
    window.addEventListener("keydown", handleCaptureKeyDown, true);
    window.addEventListener("keyup", handleKeyUp, true);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      window.removeEventListener("keydown", handleCaptureKeyDown, true);
      window.removeEventListener("keyup", handleKeyUp, true);
      window.removeEventListener("blur", handleWindowBlur);
      escapeRepeatSuppressedRef.current = false;
      escapeKeyHeldRef.current = false;
    };
  }, [hasAnyModalOverlay]);

  const handleModalEscape = useCallback(
    (closeOverlay: () => void) => {
      if (escapeKeyHeldRef.current || escapeRepeatSuppressedRef.current) {
        escapeRepeatSuppressedRef.current = false;
        return;
      }
      escapeKeyHeldRef.current = true;
      if (
        typeof document !== "undefined" &&
        searchInputRef.current &&
        document.activeElement === searchInputRef.current &&
        searchQueryRef.current.length > 0
      ) {
        updateSearchQuery("");
        return;
      }
      closeOverlay();
    },
    [updateSearchQuery],
  );

  useEffect(() => {
    if (!isExchangeDrawerVisible) return;
    return registerModalEscapeHandler(() => {
      handleModalEscape(() => setShowExchangeDrawer(false));
    });
  }, [isExchangeDrawerVisible, handleModalEscape]);

  useEffect(() => {
    if (!isAddEventFormVisible) return;
    return registerModalEscapeHandler(() => {
      handleModalEscape(() => setShowAddEventForm(false));
    });
  }, [isAddEventFormVisible, handleModalEscape]);

  useEffect(() => {
    if (!isAddFactFormVisible) return;
    return registerModalEscapeHandler(() => {
      handleModalEscape(() => setShowAddFactForm(false));
    });
  }, [isAddFactFormVisible, handleModalEscape]);

  useEffect(() => {
    if (!isReorderPreviewVisible) return;
    return registerModalEscapeHandler(() => {
      handleModalEscape(() => setPendingReorder(null));
    });
  }, [isReorderPreviewVisible, handleModalEscape]);

  const handleAddEvent = () => {
    const titleVal = validateTextDraft(newEventTitle, {
      labelJa: "出来事の名称",
      required: true,
      maxLength: 160,
    });
    if (!titleVal.ok) {
      showActionFeedback("error", titleVal.errorJa);
      return;
    }
    const dateVal = validateTextDraft(newEventDate, {
      labelJa: "作中の時期",
      maxLength: 80,
    });
    if (!dateVal.ok) {
      showActionFeedback("error", dateVal.errorJa);
      return;
    }
    const eraVal = validateTextDraft(newEventEra, {
      labelJa: "時代・章",
      maxLength: 80,
    });
    if (!eraVal.ok) {
      showActionFeedback("error", eraVal.errorJa);
      return;
    }
    const summaryVal = validateTextDraft(newEventSummary, {
      labelJa: "出来事の概要",
      maxLength: 1000,
      allowMultiline: true,
    });
    if (!summaryVal.ok) {
      showActionFeedback("error", summaryVal.errorJa);
      return;
    }
    const saved = storyTimelineActions.upsertEvent({
      title: titleVal.value,
      dateLabel: dateVal.value || `出来事 ${scopedEvents.length + 1}`,
      eraLabel: eraVal.value,
      category: newEventCategory,
      summary: summaryVal.value,
      prerequisiteEventIds: newEventPrereqId ? [newEventPrereqId] : [],
    });
    if (!saved) {
      showActionFeedback("error", "出来事を年表へ保存できませんでした");
      return;
    }
    clearNewEventForm();
    setShowAddEventForm(false);
    showActionFeedback("ok", `出来事「${saved.title}」を年表へ追加しました`);
  };

  const handleAddFact = () => {
    const subjectId =
      newFactSubjectId ||
      characterAndSubjectEntries[0]?.entryId ||
      visibleEntries[0]?.entryId ||
      "";
    if (!subjectId) {
      showActionFeedback("error", "対象となる設定資料が登録されていません");
      return;
    }
    const labelVal = validateTextDraft(newFactLabel, {
      labelJa: "状態・知識の名称",
      required: true,
      maxLength: 160,
    });
    if (!labelVal.ok) {
      showActionFeedback("error", labelVal.errorJa);
      return;
    }
    const detailVal = validateTextDraft(newFactDetail, {
      labelJa: "補足・根拠メモ",
      maxLength: 500,
    });
    if (!detailVal.ok) {
      showActionFeedback("error", detailVal.errorJa);
      return;
    }
    const saved = storyTimelineActions.upsertFact({
      subjectEntryId: subjectId,
      relatedEntryId: newFactRelatedId || null,
      factKind: newFactKind,
      label: labelVal.value,
      detail: detailVal.value,
      startEventId: newFactStartEventId || null,
      endEventId: newFactEndEventId || null,
    });
    if (!saved) {
      showActionFeedback("error", "有効期間付き状態を保存できませんでした");
      return;
    }
    setNewFactLabel("");
    setNewFactDetail("");
    setShowAddFactForm(false);
    showActionFeedback("ok", `有効期間付き状態「${saved.label}」を保存しました`);
  };

  const handleConfirmCutAtEvent = (clipId: string, eventId: string, phase: StoryPointPhase) => {
    const noteVal = validateTextDraft(bindingNoteDraft, {
      labelJa: "迷っている理由メモ",
      maxLength: 300,
    });
    if (!noteVal.ok) {
      showActionFeedback("error", noteVal.errorJa);
      return;
    }
    const saved = storyTimelineActions.setBinding({
      targetKind: "cut",
      targetId: clipId,
      status: "confirmed",
      eventId,
      phase,
      note: noteVal.value,
    });
    if (!saved) {
      showActionFeedback("error", "物語上の時点を確定できませんでした");
      return;
    }
    setViewMode("cut");
    showActionFeedback("ok", "物語上の時点を確定しました");
  };

  const handleMarkCutAmbiguous = (clipId: string) => {
    const noteVal = validateTextDraft(bindingNoteDraft, {
      labelJa: "迷っている理由メモ",
      maxLength: 300,
    });
    if (!noteVal.ok) {
      showActionFeedback("error", noteVal.errorJa);
      return;
    }
    const candidates =
      ambiguousCandidatesDraft.length > 0
        ? ambiguousCandidatesDraft
        : scopedEvents.slice(0, 2).map((e) => e.eventId);
    const saved = storyTimelineActions.setBinding({
      targetKind: "cut",
      targetId: clipId,
      status: "ambiguous",
      candidateEventIds: candidates,
      note: noteVal.value || "複数候補から検討中",
    });
    if (!saved) {
      showActionFeedback("error", "曖昧状態として記録できませんでした");
      return;
    }
    showActionFeedback("ok", "物語上の時点を曖昧（要確定）として記録しました");
  };

  const handleMarkCutUnset = (clipId: string) => {
    const noteVal = validateTextDraft(bindingNoteDraft, {
      labelJa: "迷っている理由メモ",
      maxLength: 300,
    });
    if (!noteVal.ok) {
      showActionFeedback("error", noteVal.errorJa);
      return;
    }
    const saved = storyTimelineActions.setBinding({
      targetKind: "cut",
      targetId: clipId,
      status: "unset",
      note: noteVal.value,
    });
    if (!saved) {
      showActionFeedback("error", "未定状態へ戻せませんでした");
      return;
    }
    showActionFeedback("ok", "物語上の時点を未定へ戻しました");
  };

  const handleCommitReorder = () => {
    if (!pendingReorder) return;
    const exists = scopedEvents.some((ev) => ev.eventId === pendingReorder.eventId);
    if (!exists) {
      setPendingReorder(null);
      showActionFeedback("error", "対象の出来事が見つからないため順序変更を中止しました");
      return;
    }
    storyTimelineActions.reorderEvent(pendingReorder.eventId, pendingReorder.targetOrder);
    setPendingReorder(null);
    showActionFeedback("ok", "出来事の順序を更新しました");
  };

  const handleLoadDemo = () => {
    applyFlashbackStoryTimelineDemo(context);
    setViewMode("cut");
    setShowAddEventForm(false);
    setShowAddFactForm(false);
    showActionFeedback("ok", "回想構成サンプルを読み込みました");
  };

  const handleClearFilters = () => {
    updateSearchQuery("");
    setEventCategoryFilter("all");
    setFactKindFilter("all");
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingKeyEvent(event) || event.repeat) return;
    if (event.key === "Escape" && searchQueryRef.current.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation?.();
      updateSearchQuery("");
    }
  };

  const handleCopyExport = async () => {
    if (!exportPreview || copyInFlightRef.current) return;
    const epoch = asyncEpochRef.current;
    copyInFlightRef.current = true;
    setIsCopyingExport(true);
    try {
      if (
        typeof navigator === "undefined" ||
        typeof navigator.clipboard?.writeText !== "function"
      ) {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(exportPreview);
      if (!isMountedRef.current || asyncEpochRef.current !== epoch) return;
      showExchangeFeedback(
        "ok",
        `${EXPORT_FORMAT_META[exportFormat].label} 年表をクリップボードへコピーしました。`,
      );
    } catch {
      if (!isMountedRef.current || asyncEpochRef.current !== epoch) return;
      showExchangeFeedback("error", "コピーに失敗しました。プレビューから選択してください。");
    } finally {
      if (isMountedRef.current && asyncEpochRef.current === epoch) {
        copyInFlightRef.current = false;
        setIsCopyingExport(false);
      }
    }
  };

  const handleDownloadExport = () => {
    if (!exportPreview || downloadInFlightRef.current) return;
    downloadInFlightRef.current = true;
    let url: string | null = null;
    try {
      const meta = EXPORT_FORMAT_META[exportFormat];
      const blob = new Blob([exportPreview], { type: meta.mime });
      url = URL.createObjectURL(blob);
      const createdUrl = url;
      const link = document.createElement("a");
      link.href = createdUrl;
      link.download = `story-timeline.${meta.ext}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      const timer = setTimeout(() => {
        pendingRevokeRef.current.delete(timer);
        try {
          URL.revokeObjectURL(createdUrl);
        } catch {
          // Ignore revoke failures.
        }
      }, OBJECT_URL_REVOKE_DELAY_MS);
      pendingRevokeRef.current.set(timer, createdUrl);
      showExchangeFeedback(
        "ok",
        `${meta.label} ファイル（story-timeline.${meta.ext}）を保存しました。`,
      );
    } catch {
      if (url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke failures.
        }
      }
      showExchangeFeedback("error", "ファイルの保存に失敗しました。");
    } finally {
      downloadInFlightRef.current = false;
    }
  };

  const handleImportFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const file = inputEl.files?.[0];
    inputEl.value = "";
    if (!file || importReadingRef.current) return;
    const epoch = asyncEpochRef.current;
    importReadingRef.current = true;
    setIsReadingImportFile(true);
    try {
      const text = await readImportFileText(file);
      if (!isMountedRef.current || asyncEpochRef.current !== epoch) return;
      setImportJsonText(text);
      showExchangeFeedback(
        "ok",
        `ファイル「${file.name}」を読み込みました。「取り込み実行」を押してください。`,
      );
    } catch (err) {
      if (!isMountedRef.current || asyncEpochRef.current !== epoch) return;
      setImportJsonText("");
      const message =
        err instanceof Error && err.message ? err.message : "ファイルの読み込みに失敗しました。";
      showExchangeFeedback("error", message);
    } finally {
      if (isMountedRef.current && asyncEpochRef.current === epoch) {
        importReadingRef.current = false;
        setIsReadingImportFile(false);
      }
    }
  };

  const handleRunImport = () => {
    if (importReadingRef.current) return;
    const plan = planStoryTimelineImport({
      rawJson: importJsonText,
      visibleEntries,
      existingEvents: scopedEvents,
      existingFacts: scopedFacts,
      policy: importPolicy,
    });
    if (!plan.ok) {
      showExchangeFeedback("error", plan.errorMessage);
      return;
    }

    const eventIdByTitle = new Map<string, string>();
    for (const ev of scopedEvents) {
      eventIdByTitle.set(ev.title.trim().toLowerCase(), ev.eventId);
    }

    let failedCount = 0;
    for (const ev of plan.eventsToUpsert) {
      const saved = storyTimelineActions.upsertEvent({
        eventId: ev.existingEventId,
        title: ev.title,
        dateLabel: ev.dateLabel,
        eraLabel: ev.eraLabel,
        category: ev.category,
        summary: ev.summary,
        involvedEntryIds: ev.involvedEntryIds,
        locationEntryId: ev.locationEntryId,
      });
      if (saved) {
        eventIdByTitle.set(saved.title.trim().toLowerCase(), saved.eventId);
      } else {
        failedCount += 1;
      }
    }

    for (const fact of plan.factsToUpsert) {
      const startEventId = fact.startEventTitle
        ? (eventIdByTitle.get(fact.startEventTitle.trim().toLowerCase()) ?? null)
        : null;
      const endEventId = fact.endEventTitle
        ? (eventIdByTitle.get(fact.endEventTitle.trim().toLowerCase()) ?? null)
        : null;
      const savedFact = storyTimelineActions.upsertFact({
        factId: fact.existingFactId,
        subjectEntryId: fact.subjectEntryId,
        relatedEntryId: fact.relatedEntryId,
        factKind: fact.factKind,
        label: fact.label,
        detail: fact.detail,
        startEventId,
        endEventId,
      });
      if (!savedFact) {
        failedCount += 1;
      }
    }

    if (failedCount > 0) {
      showExchangeFeedback(
        "error",
        `取り込み中に ${failedCount} 件保存できませんでした。${formatStoryTimelineImportSummary(plan.stats)}`,
      );
      return;
    }

    showExchangeFeedback("ok", formatStoryTimelineImportSummary(plan.stats));
  };

  // 年表未使用作品向けの穏やかな空状態（後方互換・入力強制なし）
  if (scopedEvents.length === 0 && !showAddEventForm) {
    return (
      <section
        data-testid="story-timeline-empty-state"
        aria-label="作中時系列の年表（未使用）"
        className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]"
      >
        {actionFeedback && (
          <div
            data-testid="story-timeline-feedback-banner"
            role={actionFeedback.tone === "error" ? "alert" : "status"}
            className={`flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-[11px] font-medium ${
              actionFeedback.tone === "ok"
                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
            }`}
          >
            <span className="min-w-0">{actionFeedback.text}</span>
            <button
              type="button"
              onClick={() => setActionFeedback(null)}
              className="shrink-0 whitespace-nowrap rounded-[2px] px-1.5 py-0.5 text-[10px] underline"
            >
              閉じる
            </button>
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-y-auto p-6 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--accent-focus)]">
            <CalendarClock className="h-6 w-6" strokeWidth={1.6} />
          </div>
          <div className="max-w-lg space-y-1.5">
            <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
              作中時系列の年表は必要な作品だけ使えます
            </h2>
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
              出会い・所属変更・衣装変更を年表へ置き、人物の「知っている事実」「所属」「衣装」「持ち物」に有効期間を持たせると、
              回想カットを冒頭や後半へ移しても当時の状態だけを正確に確かめられます。
              年表を使わない通常作品では、このまま一覧・場面割り当て・版管理をそのまま利用できます。
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              data-testid="story-timeline-start-add-event-btn"
              onClick={() => setShowAddEventForm(true)}
              className="inline-flex h-[30px] items-center gap-1.5 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Plus className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
              <span>最初の出来事を年表に追加</span>
            </button>
            <button
              type="button"
              data-testid="story-timeline-load-demo-btn"
              onClick={handleLoadDemo}
              className="inline-flex h-[30px] items-center gap-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--tone-amber-fg)]" />
              <span>回想構成サンプルを読み込む</span>
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      data-testid="story-timeline-panel"
      aria-label="作中時系列の年表と回想時点の検証"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {/* 3つの時間軸 独立管理サマリーバー */}
      <div
        data-testid="story-timeline-three-axes-bar"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-subbar)] px-3 py-1.5 text-[11px]"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 py-0.5 font-semibold text-[var(--tone-blue-fg)]">
            <Clapperboard className="h-3 w-3 shrink-0" />
            <span>軸1 上映順: カット {resolvedCuts.length} 件</span>
          </span>
          <span className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-0.5 font-semibold text-[var(--tone-amber-fg)]">
            <CalendarClock className="h-3 w-3 shrink-0" />
            <span>
              軸2 物語上の時点: 出来事 {scopedEvents.length} 件 · 状態履歴 {scopedFacts.length} 件
            </span>
          </span>
          <span className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-0.5 font-semibold text-[var(--tone-emerald-fg)]">
            <GitBranch className="h-3 w-3 shrink-0" />
            <span>
              軸3 設定改訂版: 承認固定 {pinnedVersionCount} 件 · カット例外 {totalCutExceptionCount}{" "}
              件
            </span>
          </span>
          {unconfirmedCutCount > 0 && (
            <span
              data-testid="story-timeline-unconfirmed-badge"
              className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 font-semibold text-[var(--btn-danger-fg)]"
            >
              <HelpCircle className="h-3 w-3 shrink-0" />
              <span>時点未定・曖昧 {unconfirmedCutCount} 件</span>
            </span>
          )}
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="story-timeline-undo-btn"
            disabled={timelineState.past.length === 0}
            onClick={() => storyTimelineActions.undo()}
            aria-label="直前の年表変更を元に戻す"
            title="直前の出来事・状態の操作を元に戻す"
            className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Undo2 className="h-3 w-3" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="story-timeline-redo-btn"
            disabled={timelineState.future.length === 0}
            onClick={() => storyTimelineActions.redo()}
            aria-label="取り消した年表変更をやり直す"
            title="取り消した出来事・状態の操作をやり直す"
            className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Redo2 className="h-3 w-3" />
            <span>やり直す</span>
          </button>
          <button
            type="button"
            data-testid="story-timeline-exchange-toggle-btn"
            aria-expanded={showExchangeDrawer}
            onClick={() => {
              setShowExchangeDrawer((prev) => !prev);
              setExchangeFeedback(null);
            }}
            className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-semibold transition-colors ${
              showExchangeDrawer
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Download className="h-3 w-3" />
            <span>書出・共有</span>
          </button>
          <button
            type="button"
            data-testid="story-timeline-add-event-toggle-btn"
            onClick={() => setShowAddEventForm((v) => !v)}
            className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>出来事を追加</span>
          </button>
          <button
            type="button"
            data-testid="story-timeline-add-fact-toggle-btn"
            onClick={() => {
              setInspectorTab("event_facts");
              setShowAddFactForm((v) => !v);
            }}
            className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Layers className="h-3 w-3 text-[var(--tone-cyan-fg)]" />
            <span>状態・知識を追加</span>
          </button>
          <button
            type="button"
            data-testid="story-timeline-demo-toolbar-btn"
            onClick={handleLoadDemo}
            className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Sparkles className="h-3 w-3 text-[var(--tone-amber-fg)]" />
            <span>回想サンプル</span>
          </button>
        </div>
      </div>

      {actionFeedback && (
        <div
          data-testid="story-timeline-feedback-banner"
          role={actionFeedback.tone === "error" ? "alert" : "status"}
          className={`flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-[11px] font-medium ${
            actionFeedback.tone === "ok"
              ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
          }`}
        >
          <span className="min-w-0">{actionFeedback.text}</span>
          <button
            type="button"
            onClick={() => setActionFeedback(null)}
            className="shrink-0 whitespace-nowrap rounded-[2px] px-1.5 py-0.5 text-[10px] underline"
          >
            閉じる
          </button>
        </div>
      )}

      {/* 検索・種別絞り込みバー */}
      <div
        data-testid="story-timeline-filter-bar"
        className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1.5"
      >
        <div className="relative flex min-w-0 w-full flex-1 items-center sm:min-w-[190px] sm:max-w-[280px]">
          <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-muted)]" />
          <input
            ref={searchInputRef}
            type="text"
            data-testid="story-timeline-search-input"
            aria-label="出来事・状態をキーワード検索"
            value={searchQuery}
            onChange={(e) => updateSearchQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="出来事・時期・人物・状態内容で検索…"
            className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-6 pr-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
        </div>

        <select
          data-testid="story-timeline-event-category-filter"
          aria-label="出来事種別で絞り込む"
          value={eventCategoryFilter}
          onChange={(e) => setEventCategoryFilter(e.target.value as "all" | StoryEventCategory)}
          className="h-[24px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
        >
          <option value="all">全出来事種別</option>
          {STORY_EVENT_CATEGORY_ORDER.map((cat) => (
            <option key={cat} value={cat}>
              {STORY_EVENT_CATEGORY_META[cat].labelJa}
            </option>
          ))}
        </select>

        <select
          data-testid="story-timeline-fact-kind-filter"
          aria-label="状態種別で絞り込む"
          value={factKindFilter}
          onChange={(e) => setFactKindFilter(e.target.value as "all" | TemporalFactKind)}
          className="h-[24px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
        >
          <option value="all">全状態種別</option>
          {TEMPORAL_FACT_KIND_ORDER.map((kind) => (
            <option key={kind} value={kind}>
              {TEMPORAL_FACT_KIND_META[kind].labelJa}
            </option>
          ))}
        </select>

        <span
          data-testid="story-timeline-filter-count"
          className={`inline-flex h-[22px] items-center rounded-[3px] border px-1.5 text-[10px] font-medium tabular-nums ${
            filterResult.isFiltering
              ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
          }`}
        >
          出来事 {filterResult.filteredEvents.length} / {filterResult.totalEvents} · 状態{" "}
          {filterResult.filteredFacts.length} / {filterResult.totalFacts}
        </span>

        {filterResult.isFiltering && (
          <button
            type="button"
            data-testid="story-timeline-filter-clear-btn"
            onClick={handleClearFilters}
            className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <X className="h-3 w-3" />
            <span>条件解除</span>
          </button>
        )}
      </div>

      {/* 開閉式 3形式書出＆JSON 共有ドロワー */}
      {showExchangeDrawer && (
        <div
          data-testid="story-timeline-exchange-drawer"
          className="grid shrink-0 gap-2.5 border-b border-[var(--border-default)] bg-[var(--bg-subbar)] px-3 py-2.5 lg:grid-cols-2"
        >
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1">
                {(["markdown", "csv", "json"] as const).map((fmt) => {
                  const active = exportFormat === fmt;
                  return (
                    <button
                      key={fmt}
                      type="button"
                      data-testid={`story-timeline-export-format-${fmt}`}
                      aria-pressed={active}
                      onClick={() => {
                        setExportFormat(fmt);
                        setExchangeFeedback(null);
                      }}
                      className={`h-[22px] rounded-[3px] border px-2 text-[10px] font-medium transition-colors ${
                        active
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {EXPORT_FORMAT_META[fmt].label}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="story-timeline-export-copy-btn"
                  disabled={!exportPreview || isCopyingExport}
                  onClick={() => void handleCopyExport()}
                  className={`inline-flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Copy className="h-3 w-3" />
                  <span>{isCopyingExport ? "コピー中…" : "コピー"}</span>
                </button>
                <button
                  type="button"
                  data-testid="story-timeline-export-download-btn"
                  disabled={!exportPreview}
                  onClick={handleDownloadExport}
                  className={`inline-flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Download className="h-3 w-3" />
                  <span>保存</span>
                </button>
              </div>
            </div>
            <textarea
              data-testid="story-timeline-export-preview"
              readOnly
              aria-label="年表書き出しプレビュー"
              rows={4}
              value={exportPreview}
              className="w-full resize-none rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] leading-relaxed text-[var(--text-primary)] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <label className="inline-flex items-center gap-1.5 text-[10px] font-medium text-[var(--text-secondary)]">
                <span>重複時の扱い</span>
                <select
                  data-testid="story-timeline-import-policy"
                  value={importPolicy}
                  onChange={(e) => setImportPolicy(e.target.value as StoryTimelineImportPolicy)}
                  className="h-[22px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                >
                  <option value="skip">既存をスキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="add_only">新規のみ追加</option>
                </select>
              </label>
              <div className="flex items-center gap-1">
                <input
                  ref={importFileInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => void handleImportFileChange(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  data-testid="story-timeline-import-file-btn"
                  disabled={isReadingImportFile}
                  onClick={() => {
                    if (!importReadingRef.current) {
                      importFileInputRef.current?.click();
                    }
                  }}
                  className={`inline-flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Upload className="h-3 w-3" />
                  <span>{isReadingImportFile ? "読込中…" : "ファイル"}</span>
                </button>
                <button
                  type="button"
                  data-testid="story-timeline-import-submit-btn"
                  disabled={isReadingImportFile}
                  onClick={handleRunImport}
                  className={`inline-flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <span>取り込み実行</span>
                </button>
              </div>
            </div>
            <textarea
              data-testid="story-timeline-import-input"
              aria-label="取り込む年表共有 JSON"
              rows={4}
              value={importJsonText}
              onChange={(e) => setImportJsonText(e.target.value)}
              placeholder="shitateya-story-timeline v1 の JSON を貼り付け、または「ファイル」から選択…"
              className="w-full resize-none rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>

          {exchangeFeedback && (
            <div
              data-testid="story-timeline-exchange-feedback"
              role={exchangeFeedback.tone === "error" ? "alert" : "status"}
              className={`rounded-[4px] border px-2.5 py-1.5 text-[10px] font-medium lg:col-span-2 ${
                exchangeFeedback.tone === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              {exchangeFeedback.text}
            </div>
          )}
        </div>
      )}

      {/* メイン 3 カラム（左: 物語年表 / 中央: カット一覧＆当時スナップショット / 右: 詳細編集） */}
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-12 lg:overflow-hidden">
        {/* 左カラム: 物語上の出来事年表 */}
        <aside
          data-testid="story-timeline-events-pane"
          aria-label="物語上の年表"
          className="col-span-1 flex min-h-0 min-w-0 flex-col border-b border-[var(--border-default)] bg-[var(--bg-panel)] lg:col-span-4 lg:overflow-hidden lg:border-r lg:border-b-0 xl:col-span-3"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
            <div className="min-w-0">
              <h3 className="text-[12px] font-semibold text-[var(--text-primary)]">
                物語上の年表（作中時系列）
              </h3>
              <p className="truncate text-[10px] text-[var(--text-secondary)]">
                順序変更時は影響場面と矛盾を事前確認します
              </p>
            </div>
          </div>

          {/* 出来事追加フォーム */}
          {showAddEventForm && (
            <div
              data-testid="story-timeline-add-event-form"
              className="shrink-0 space-y-2 border-b border-[var(--border-default)] bg-[var(--bg-subbar)] p-2.5 text-[11px]"
            >
              <div className="font-semibold text-[var(--text-primary)]">
                新しい出来事を年表へ追加
              </div>
              <input
                type="text"
                data-testid="story-timeline-new-event-title"
                value={newEventTitle}
                onChange={(e) => setNewEventTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e) || e.repeat) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddEvent();
                  }
                }}
                placeholder="出来事の名称（例: 旧港路地での初めての出会い）"
                className="h-[28px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  data-testid="story-timeline-new-event-date"
                  value={newEventDate}
                  onChange={(e) => setNewEventDate(e.target.value)}
                  placeholder="作中の時期（例: 第1年 秋）"
                  className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                />
                <select
                  data-testid="story-timeline-new-event-category"
                  value={newEventCategory}
                  onChange={(e) => setNewEventCategory(e.target.value as StoryEventCategory)}
                  className="h-[26px] w-full rounded-[4px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[11px] text-[var(--select-fg)]"
                >
                  {STORY_EVENT_CATEGORY_ORDER.map((cat) => (
                    <option key={cat} value={cat}>
                      {STORY_EVENT_CATEGORY_META[cat].labelJa}
                    </option>
                  ))}
                </select>
              </div>
              <input
                type="text"
                value={newEventEra}
                onChange={(e) => setNewEventEra(e.target.value)}
                placeholder="時代・章（任意 例: 過去編・出会い）"
                className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
              {scopedEvents.length > 0 && (
                <select
                  value={newEventPrereqId}
                  onChange={(e) => setNewEventPrereqId(e.target.value)}
                  className="h-[26px] w-full rounded-[4px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[11px] text-[var(--select-fg)]"
                >
                  <option value="">前提となる先行出来事（任意）</option>
                  {scopedEvents.map((ev, idx) => (
                    <option key={ev.eventId} value={ev.eventId}>
                      #{idx + 1} {ev.title}
                    </option>
                  ))}
                </select>
              )}
              <textarea
                rows={2}
                value={newEventSummary}
                onChange={(e) => setNewEventSummary(e.target.value)}
                placeholder="出来事の概要・影響する事実（任意）"
                className="w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowAddEventForm(false)}
                  className="h-[24px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  閉じる
                </button>
                <button
                  type="button"
                  data-testid="story-timeline-submit-event-btn"
                  disabled={!newEventTitle.trim()}
                  onClick={handleAddEvent}
                  className={`h-[24px] rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  年表へ追加
                </button>
              </div>
            </div>
          )}

          {/* 出来事カード一覧 */}
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2.5">
            {filterResult.filteredEvents.length === 0 ? (
              <div className="space-y-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-3 text-center text-[11px] text-[var(--text-secondary)]">
                <div>一致する出来事はありません。</div>
                {filterResult.isFiltering && (
                  <button
                    type="button"
                    onClick={handleClearFilters}
                    className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <X className="h-3 w-3" />
                    <span>条件解除</span>
                  </button>
                )}
              </div>
            ) : (
              filterResult.filteredEvents.map((ev) => {
                const idx = scopedEvents.findIndex((item) => item.eventId === ev.eventId);
                const catMeta = STORY_EVENT_CATEGORY_META[ev.category];
                const isSelected = selectedEvent?.eventId === ev.eventId;
                const startCount = scopedFacts.filter((f) => f.startEventId === ev.eventId).length;
                const endCount = scopedFacts.filter((f) => f.endEventId === ev.eventId).length;
                const involvedNames = ev.involvedEntryIds
                  .map((id) => entryLookup.get(id)?.title)
                  .filter((name): name is string => Boolean(name));

                return (
                  <div
                    key={ev.eventId}
                    data-testid="story-timeline-event-card"
                    className={`rounded-[5px] border p-2.5 transition-colors ${
                      isSelected
                        ? "border-[var(--accent-focus)] bg-[var(--bg-surface)] ring-1 ring-inset ring-[var(--accent-focus)]"
                        : "border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <div className="mb-1 flex items-start justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          storyTimelineActions.selectEvent(ev.eventId);
                          setViewMode("event");
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="mb-1 flex flex-wrap items-center gap-1">
                          <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] font-bold tabular-nums text-[var(--text-primary)]">
                            #{idx + 1}
                          </span>
                          <span
                            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${catMeta.badgeClass}`}
                          >
                            {catMeta.labelJa}
                          </span>
                          {ev.dateLabel && (
                            <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                              {ev.dateLabel}
                            </span>
                          )}
                        </div>
                        <div className="text-[12px] font-semibold leading-snug text-[var(--text-primary)]">
                          {ev.title}
                        </div>
                        {ev.eraLabel && (
                          <div className="mt-0.5 text-[10px] text-[var(--text-secondary)]">
                            {ev.eraLabel}
                          </div>
                        )}
                      </button>

                      {/* 順序変更ボタン（事前影響プレビューを起動） */}
                      <div className="flex shrink-0 flex-col gap-0.5">
                        <button
                          type="button"
                          data-testid={`story-timeline-move-up-${idx}`}
                          disabled={idx === 0}
                          title="物語上の順序を 1 つ前へ移動（影響確認を開く）"
                          aria-label={`出来事「${ev.title}」を前へ移動`}
                          onClick={() =>
                            setPendingReorder({ eventId: ev.eventId, targetOrder: idx - 1 })
                          }
                          className={`flex h-[20px] w-[20px] items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          data-testid={`story-timeline-move-down-${idx}`}
                          disabled={idx === scopedEvents.length - 1}
                          title="物語上の順序を 1 つ後ろへ移動（影響確認を開く）"
                          aria-label={`出来事「${ev.title}」を後ろへ移動`}
                          onClick={() =>
                            setPendingReorder({ eventId: ev.eventId, targetOrder: idx + 1 })
                          }
                          className={`flex h-[20px] w-[20px] items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {involvedNames.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {involvedNames.map((name) => (
                          <span
                            key={name}
                            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                          >
                            {name}
                          </span>
                        ))}
                      </div>
                    )}

                    {(startCount > 0 || endCount > 0) && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-[var(--text-secondary)]">
                        {startCount > 0 && <span>開始する状態 {startCount} 件</span>}
                        {endCount > 0 && <span>終了・切替 {endCount} 件</span>}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* 中央カラム: 影響プレビュー + 上映順カット一覧 + 当時スナップショット + 2カット比較 */}
        <main
          data-testid="story-timeline-center-pane"
          aria-label="上映順カットと当時の状態スナップショット"
          className="col-span-1 flex min-h-0 min-w-0 flex-col border-b border-[var(--border-default)] bg-[var(--bg-canvas)] lg:col-span-5 lg:overflow-hidden lg:border-r lg:border-b-0 xl:col-span-6"
        >
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
            {/* 順序変更の影響・矛盾事前確認カード */}
            {reorderPreview && !reorderPreview.isNoOp && (
              <div
                data-testid="story-timeline-reorder-preview"
                className="space-y-2.5 rounded-[6px] border border-[var(--tone-amber-border)] bg-[var(--toast-warn-bg)] p-3 text-[11px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                    <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--tone-amber-fg)]" />
                    <span>
                      順序変更の事前確認: 「{reorderPreview.eventTitle}」を #
                      {reorderPreview.fromOrder + 1} → #{reorderPreview.toOrder + 1} へ移動
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="story-timeline-reorder-cancel-btn"
                      onClick={() => setPendingReorder(null)}
                      className="h-[24px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      キャンセル
                    </button>
                    <button
                      type="button"
                      data-testid="story-timeline-reorder-confirm-btn"
                      onClick={handleCommitReorder}
                      className="h-[24px] rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      影響を確認して順序を変更
                    </button>
                  </div>
                </div>

                {/* 矛盾の可能性一覧 */}
                {reorderPreview.contradictions.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-[var(--btn-danger-fg)]">
                      検出された矛盾・注意（{reorderPreview.contradictions.length} 件）
                    </div>
                    {reorderPreview.contradictions.map((item) => (
                      <div
                        key={item.id}
                        className={`rounded-[4px] border p-2 text-[11px] ${
                          item.severity === "error"
                            ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--text-primary)]"
                            : "border-[var(--tone-amber-border)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
                        }`}
                      >
                        <div className="font-semibold">{item.titleJa}</div>
                        <div className="mt-0.5 text-[10px] text-[var(--text-secondary)]">
                          {item.detailJa}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 rounded-[4px] border border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)]">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[var(--tone-emerald-fg)]" />
                    <span>有効期間の逆転や前提矛盾は検出されませんでした。</span>
                  </div>
                )}

                {/* 影響する場面・カット */}
                {reorderPreview.affectedTargets.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                      影響を受ける場面・カット（{reorderPreview.affectedTargets.length} 件）
                    </div>
                    <div className="space-y-1">
                      {reorderPreview.affectedTargets.map((target) => (
                        <div
                          key={target.bindingKey}
                          className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1.5 text-[10px]"
                        >
                          <div className="font-semibold text-[var(--text-primary)]">
                            {target.targetLabel}（{target.storyPointLabelJa}）
                          </div>
                          {target.gainedFacts.length > 0 && (
                            <div className="text-[var(--tone-emerald-fg)]">
                              追加適用: {target.gainedFacts.map((f) => f.fact.label).join(" / ")}
                            </div>
                          )}
                          {target.lostFacts.length > 0 && (
                            <div className="text-[var(--btn-danger-fg)]">
                              非適用へ変化: {target.lostFacts.map((f) => f.fact.label).join(" / ")}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* 勝手に変更されない保護対象（固定版・カット固有例外） */}
                <div className="rounded-[4px] border border-[var(--tone-emerald-border)] bg-[var(--bg-panel)] px-2.5 py-2 text-[10px]">
                  <div className="flex items-center gap-1 font-semibold text-[var(--tone-emerald-fg)]">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>固定した設定版・カット固有の意図的例外は勝手に変更されません</span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1.5 text-[var(--text-secondary)]">
                    <span>承認固定版: {reorderPreview.preservedPinnedVersions.length} 件保全</span>
                    <span>·</span>
                    <span>
                      カット固有例外・意図的除外: {reorderPreview.preservedCastingExceptions.length}{" "}
                      件保全
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* 上映順カット一覧（再生順 vs 物語上の時点） */}
            <div className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-[12px] font-semibold text-[var(--text-primary)]">
                    上映順カット一覧（再生順と物語上の時点の対応）
                  </h3>
                  <p className="text-[10px] text-[var(--text-secondary)]">
                    回想カットを冒頭や後半へ並べ替えても、紐づく物語上の時点と採用版は変わりません
                  </p>
                </div>
                <div className="flex items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5 text-[10px]">
                  <button
                    type="button"
                    data-testid="story-timeline-view-cut-btn"
                    onClick={() => setViewMode("cut")}
                    className={`rounded-[3px] px-2 py-0.5 font-semibold ${
                      viewMode === "cut"
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    選択カットで見る
                  </button>
                  <button
                    type="button"
                    data-testid="story-timeline-view-event-btn"
                    onClick={() => setViewMode("event")}
                    className={`rounded-[3px] px-2 py-0.5 font-semibold ${
                      viewMode === "event"
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    年表の出来事で見る
                  </button>
                </div>
              </div>

              {resolvedCuts.length === 0 ? (
                <div className="rounded-[4px] border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 py-3 text-[11px] text-[var(--text-secondary)]">
                  まだタイムラインまたは絵コンテ前カットがありません。「場面割り当て」またはタイムラインへカットを追加すると、ここで上映順と物語時点の対応を確認できます。
                </div>
              ) : (
                <div className="space-y-1.5">
                  {resolvedCuts.map((item) => {
                    const isSelected =
                      viewMode === "cut" && selectedCutResolved?.cut.clipId === item.cut.clipId;
                    const isCompare = compareCutResolved?.cut.clipId === item.cut.clipId;
                    return (
                      <div
                        key={item.cut.clipId}
                        data-testid="story-timeline-cut-row"
                        className={`flex flex-wrap items-center justify-between gap-2 rounded-[4px] border px-2.5 py-2 text-[11px] transition-colors ${
                          isSelected
                            ? "border-[var(--accent-focus)] bg-[var(--bg-surface)] ring-1 ring-inset ring-[var(--accent-focus)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            storyTimelineActions.selectCut(item.cut.clipId);
                            setViewMode("cut");
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-[var(--tone-blue-fg)]">
                              上映 #{item.playbackOrder} · {formatTimecodeShort(item.cut.startMs)}
                            </span>
                            <span className="truncate font-semibold text-[var(--text-primary)]">
                              {item.cut.clipName}
                            </span>
                            {item.sceneTitle && (
                              <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                {item.sceneTitle}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                            {item.resolutionStatus === "confirmed" && item.snapshot ? (
                              <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 font-medium text-[var(--tone-amber-fg)]">
                                <Clock className="h-3 w-3 shrink-0" />
                                <span>物語時点: {item.snapshot.pointLabelJa}</span>
                              </span>
                            ) : item.resolutionStatus === "ambiguous" ? (
                              <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 font-semibold text-[var(--btn-danger-fg)]">
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span>
                                  時点が曖昧（候補 {item.candidateEvents.length} 件・要確定）
                                </span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--toast-warn-bg)] px-1.5 py-0.5 font-semibold text-[var(--tone-amber-fg)]">
                                <HelpCircle className="h-3 w-3 shrink-0" />
                                <span>時点が未定（要確定）</span>
                              </span>
                            )}

                            {item.adoptedVersions.some((v) => v.pinned) && (
                              <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-emerald-fg)]">
                                <Lock className="h-2.5 w-2.5" />
                                <span>承認固定版あり</span>
                              </span>
                            )}
                            {item.cutExceptions.length > 0 && (
                              <span className="rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-purple-fg)]">
                                カット例外 {item.cutExceptions.length} 件
                              </span>
                            )}
                          </div>
                        </button>

                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              storyTimelineActions.setCompareCut(isCompare ? null : item.cut.clipId)
                            }
                            className={`h-[22px] rounded-[3px] border px-2 text-[10px] font-medium ${
                              isCompare
                                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            {isCompare ? "比較中" : "比較対象"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              storyTimelineActions.selectCut(item.cut.clipId);
                              setInspectorTab("cut_binding");
                            }}
                            className="h-[22px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            時点設定
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 時点未定・曖昧時の確定促進ガード（Ambiguous Time Guard） */}
            {viewMode === "cut" && selectedCutResolved?.requiresConfirmation && (
              <div
                data-testid="story-timeline-ambiguous-guard"
                className="space-y-2.5 rounded-[6px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] p-3.5 text-[11px]"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--btn-danger-fg)]" />
                  <div className="min-w-0 space-y-1">
                    <div className="font-semibold text-[var(--text-primary)]">
                      「{selectedCutResolved.cut.clipName}」の物語上の時点を確定してください
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {selectedCutResolved.confirmationPromptJa}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-[10px]">
                  <span className="font-semibold text-[var(--text-secondary)]">置く位置:</span>
                  {(["before", "at", "after"] as const).map((ph) => (
                    <button
                      key={ph}
                      type="button"
                      onClick={() => setConfirmPhaseDraft(ph)}
                      className={`h-[22px] rounded-[3px] border px-2 font-medium ${
                        confirmPhaseDraft === ph
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {STORY_POINT_PHASE_META[ph].labelJa}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {selectedCutResolved.candidateEvents.map((ev) => (
                    <button
                      key={ev.eventId}
                      type="button"
                      data-testid="story-timeline-confirm-candidate-btn"
                      onClick={() =>
                        handleConfirmCutAtEvent(
                          selectedCutResolved.cut.clipId,
                          ev.eventId,
                          confirmPhaseDraft,
                        )
                      }
                      className="inline-flex h-[26px] items-center gap-1 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--bg-panel)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 text-[var(--tone-emerald-fg)]" />
                      <span>
                        「{ev.title}」（{STORY_POINT_PHASE_META[confirmPhaseDraft].shortLabelJa}
                        ）で確定
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 確定済みスナップショット: この時点で誰が何を知っていてどこに所属しているか */}
            {activeSnapshot && (
              <div
                data-testid="story-timeline-snapshot-section"
                className="space-y-3 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
                  <div className="min-w-0">
                    <div className="text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                      {viewMode === "cut" && selectedCutResolved
                        ? `上映 #${selectedCutResolved.playbackOrder}「${selectedCutResolved.cut.clipName}」の当時スナップショット`
                        : "選択した年表時点のスナップショット"}
                    </div>
                    <h3 className="text-[12px] font-semibold text-[var(--text-primary)]">
                      {activeSnapshot.pointLabelJa}
                    </h3>
                  </div>

                  {viewMode === "event" && (
                    <div className="flex items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5 text-[10px]">
                      {(["before", "at", "after"] as const).map((ph) => (
                        <button
                          key={ph}
                          type="button"
                          data-testid={`story-timeline-phase-${ph}`}
                          onClick={() => storyTimelineActions.setSelectedPhase(ph)}
                          className={`rounded-[3px] px-2 py-0.5 font-semibold ${
                            selectedPhase === ph
                              ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {STORY_POINT_PHASE_META[ph].shortLabelJa}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* カット固有例外・採用版（軸3）の独立表示 */}
                {viewMode === "cut" &&
                  selectedCutResolved &&
                  (selectedCutResolved.adoptedVersions.length > 0 ||
                    selectedCutResolved.cutExceptions.length > 0) && (
                    <div className="flex flex-wrap items-center gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[10px]">
                      {selectedCutResolved.adoptedVersions.map((ver) => (
                        <button
                          key={`${ver.entryId}_${ver.scopeTitle}`}
                          type="button"
                          onClick={onJumpToVersions}
                          className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-0.5 font-medium text-[var(--tone-emerald-fg)] hover:opacity-90"
                        >
                          {ver.pinned && <Lock className="h-2.5 w-2.5" />}
                          <span>
                            {ver.entryTitle} {ver.versionLabel}（{ver.scopeTitle}）
                          </span>
                        </button>
                      ))}
                      {selectedCutResolved.cutExceptions.map((ex) => (
                        <button
                          key={`${ex.clipId}_${ex.labelJa}_${ex.mode}_${ex.detailJa}`}
                          type="button"
                          onClick={() =>
                            onJumpToCastingCut(
                              selectedCutResolved.cut.clipId,
                              selectedCutResolved.sceneId,
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-2 py-0.5 font-medium text-[var(--tone-purple-fg)] hover:opacity-90"
                        >
                          <span>{ex.detailJa}</span>
                        </button>
                      ))}
                    </div>
                  )}

                {/* 人物ごとの当時の知識・所属・関係・衣装・年齢・持ち物 */}
                {activeSnapshot.subjectSnapshots.length === 0 ? (
                  <div className="rounded-[4px] border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 py-3 text-[11px] text-[var(--text-secondary)]">
                    まだ有効期間付き状態が登録されていません。右側の「状態・知識を追加」から人物の知識・所属・衣装・持ち物を登録してください。
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {activeSnapshot.subjectSnapshots.map((subject) => (
                      <div
                        key={subject.subjectEntryId}
                        data-testid="story-timeline-subject-snapshot"
                        className="space-y-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                              {subject.subjectTitle}
                            </span>
                            {subject.subjectDisambiguationTag && (
                              <span className="text-[10px] text-[var(--text-secondary)]">
                                （{subject.subjectDisambiguationTag}）
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => onJumpToArticle(subject.subjectEntryId)}
                            className="inline-flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          >
                            <BookOpen className="h-3 w-3" />
                            <span>設定記事を開く</span>
                          </button>
                        </div>

                        {/* この時点で有効な状態 */}
                        <div className="space-y-1">
                          {subject.activeFacts.map((item) => {
                            const kindMeta = TEMPORAL_FACT_KIND_META[item.fact.factKind];
                            return (
                              <div
                                key={item.fact.factId}
                                data-testid="story-timeline-active-fact"
                                className="flex flex-wrap items-start justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-[11px]"
                              >
                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span
                                      className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${kindMeta.badgeClass}`}
                                    >
                                      {kindMeta.shortLabelJa}
                                    </span>
                                    <span className="font-semibold text-[var(--text-primary)]">
                                      {item.fact.label}
                                    </span>
                                    {item.relatedTitle && (
                                      <span className="text-[10px] text-[var(--text-secondary)]">
                                        → {item.relatedTitle}
                                      </span>
                                    )}
                                  </div>
                                  {item.fact.detail && (
                                    <div className="text-[10px] text-[var(--text-secondary)]">
                                      {item.fact.detail}
                                    </div>
                                  )}
                                  <div className="text-[10px] text-[var(--text-secondary)]">
                                    根拠: {item.evidenceSummaryJa}
                                  </div>
                                </div>
                                {item.startEvent && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (!item.startEvent) return;
                                      storyTimelineActions.selectEvent(
                                        item.startEvent.eventId,
                                        "at",
                                      );
                                      setViewMode("event");
                                    }}
                                    className="shrink-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                  >
                                    根拠の出来事へ
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>

                        {/* 未来のため非適用（過去回想への混入を遮断している項目） */}
                        {subject.futureBlockedFacts.length > 0 && (
                          <div
                            data-testid="story-timeline-future-blocked"
                            className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2.5 py-1.5 text-[10px]"
                          >
                            <div className="mb-1 font-semibold text-[var(--text-secondary)]">
                              この時点では未発生のため非適用（未来の事実{" "}
                              {subject.futureBlockedFacts.length} 件を遮断中）
                            </div>
                            <div className="flex flex-wrap gap-1">
                              {subject.futureBlockedFacts.map((item) => (
                                <span
                                  key={item.fact.factId}
                                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                                >
                                  {TEMPORAL_FACT_KIND_META[item.fact.factKind].shortLabelJa}:{" "}
                                  {item.fact.label}
                                  {item.startEvent
                                    ? `（後の「${item.startEvent.title}」以降）`
                                    : ""}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 2 カット比較パネル（回想カット vs 現在カット） */}
            {cutComparison && (
              <div
                data-testid="story-timeline-cut-compare"
                className="space-y-2 rounded-[6px] border border-[var(--tone-cyan-border)] bg-[var(--bg-panel)] p-3 text-[11px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                    <ArrowLeftRight className="h-3.5 w-3.5 text-[var(--tone-cyan-fg)]" />
                    <span>
                      2 カット比較: 上映#{cutComparison.cutA.playbackOrder}「
                      {cutComparison.cutA.cut.clipName}」 vs 上映#{cutComparison.cutB.playbackOrder}
                      「{cutComparison.cutB.cut.clipName}」
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => storyTimelineActions.setCompareCut(null)}
                    className="h-[22px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    比較を閉じる
                  </button>
                </div>

                <div
                  className={`rounded-[4px] border px-2.5 py-1.5 text-[10px] ${
                    cutComparison.isFlashbackInversion
                      ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  }`}
                >
                  {cutComparison.orderRelationSummaryJa}
                </div>

                {cutComparison.subjectDiffs.map((diff) => (
                  <div
                    key={diff.subjectEntryId}
                    className="grid grid-cols-1 gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 md:grid-cols-2"
                  >
                    <div>
                      <div className="mb-1 text-[10px] font-semibold text-[var(--tone-blue-fg)]">
                        {diff.subjectTitle} — 「{cutComparison.cutA.cut.clipName}」のみ有効
                      </div>
                      {diff.onlyInCutA.length === 0 ? (
                        <div className="text-[10px] text-[var(--text-secondary)]">差分なし</div>
                      ) : (
                        <ul className="space-y-0.5 text-[10px] text-[var(--text-primary)]">
                          {diff.onlyInCutA.map((f) => (
                            <li key={f.fact.factId}>
                              ・[{TEMPORAL_FACT_KIND_META[f.fact.factKind].shortLabelJa}]{" "}
                              {f.fact.label}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div>
                      <div className="mb-1 text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                        {diff.subjectTitle} — 「{cutComparison.cutB.cut.clipName}」のみ有効
                      </div>
                      {diff.onlyInCutB.length === 0 ? (
                        <div className="text-[10px] text-[var(--text-secondary)]">差分なし</div>
                      ) : (
                        <ul className="space-y-0.5 text-[10px] text-[var(--text-primary)]">
                          {diff.onlyInCutB.map((f) => (
                            <li key={f.fact.factId}>
                              ・[{TEMPORAL_FACT_KIND_META[f.fact.factKind].shortLabelJa}]{" "}
                              {f.fact.label}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </main>

        {/* 右カラム: 詳細インスペクタ（出来事＆状態履歴 / カット時点設定） */}
        <aside
          data-testid="story-timeline-inspector-pane"
          aria-label="出来事と状態履歴の詳細編集"
          className="col-span-1 flex min-h-0 min-w-0 flex-col bg-[var(--bg-panel)] lg:col-span-3 lg:overflow-hidden"
        >
          <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-[10px]">
            <button
              type="button"
              data-testid="story-timeline-inspector-tab-facts"
              onClick={() => setInspectorTab("event_facts")}
              className={`flex-1 rounded-[3px] px-2 py-1 font-semibold ${
                inspectorTab === "event_facts"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              出来事・状態履歴
            </button>
            <button
              type="button"
              data-testid="story-timeline-inspector-tab-binding"
              onClick={() => setInspectorTab("cut_binding")}
              className={`flex-1 rounded-[3px] px-2 py-1 font-semibold ${
                inspectorTab === "cut_binding"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              カット時点設定
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2.5 text-[11px]">
            {inspectorTab === "event_facts" ? (
              <>
                {/* 選択中出来事の詳細 */}
                {selectedEvent && (
                  <div className="space-y-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--text-primary)]">
                        選択中の出来事
                      </span>
                      <button
                        type="button"
                        onClick={() => storyTimelineActions.removeEvent(selectedEvent.eventId)}
                        title="この出来事を年表から削除"
                        className="inline-flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>削除</span>
                      </button>
                    </div>
                    <div className="font-semibold text-[var(--text-primary)]">
                      {selectedEvent.title}
                    </div>
                    {selectedEvent.summary && (
                      <p className="text-[10px] leading-relaxed text-[var(--text-secondary)]">
                        {selectedEvent.summary}
                      </p>
                    )}
                    {selectedEvent.impactSummary && (
                      <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-secondary)]">
                        影響: {selectedEvent.impactSummary}
                      </div>
                    )}
                  </div>
                )}

                {/* 有効期間付き状態の追加フォーム */}
                <div className="space-y-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--text-primary)]">
                      有効期間付き状態（{filterResult.filteredFacts.length}
                      {filterResult.isFiltering ? ` / ${scopedFacts.length}` : ""} 件）
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAddFactForm((v) => !v)}
                      className="inline-flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
                      <span>{showAddFactForm ? "閉じる" : "追加"}</span>
                    </button>
                  </div>

                  {showAddFactForm && (
                    <div
                      data-testid="story-timeline-add-fact-form"
                      className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2"
                    >
                      <select
                        data-testid="story-timeline-new-fact-subject"
                        value={
                          newFactSubjectId ||
                          characterAndSubjectEntries[0]?.entryId ||
                          visibleEntries[0]?.entryId ||
                          ""
                        }
                        onChange={(e) => setNewFactSubjectId(e.target.value)}
                        className="h-[26px] w-full rounded-[4px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[11px] text-[var(--select-fg)]"
                      >
                        {(characterAndSubjectEntries.length > 0
                          ? characterAndSubjectEntries
                          : visibleEntries
                        ).map((entry) => (
                          <option key={entry.entryId} value={entry.entryId}>
                            {entry.title}
                          </option>
                        ))}
                      </select>
                      <select
                        data-testid="story-timeline-new-fact-kind"
                        value={newFactKind}
                        onChange={(e) => setNewFactKind(e.target.value as TemporalFactKind)}
                        className="h-[26px] w-full rounded-[4px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[11px] text-[var(--select-fg)]"
                      >
                        {TEMPORAL_FACT_KIND_ORDER.map((k) => (
                          <option key={k} value={k}>
                            {TEMPORAL_FACT_KIND_META[k].labelJa}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        data-testid="story-timeline-new-fact-label"
                        value={newFactLabel}
                        onChange={(e) => setNewFactLabel(e.target.value)}
                        onKeyDown={(e) => {
                          if (isImeComposingKeyEvent(e) || e.repeat) return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddFact();
                          }
                        }}
                        placeholder={TEMPORAL_FACT_KIND_META[newFactKind].placeholderJa}
                        className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                      />
                      <select
                        value={newFactRelatedId}
                        onChange={(e) => setNewFactRelatedId(e.target.value)}
                        className="h-[26px] w-full rounded-[4px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[11px] text-[var(--select-fg)]"
                      >
                        <option value="">関連する相手・組織（任意）</option>
                        {visibleEntries.map((entry) => (
                          <option key={entry.entryId} value={entry.entryId}>
                            {entry.title}
                          </option>
                        ))}
                      </select>
                      <select
                        value={newFactStartEventId}
                        onChange={(e) => setNewFactStartEventId(e.target.value)}
                        className="h-[26px] w-full rounded-[4px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[11px] text-[var(--select-fg)]"
                      >
                        <option value="">開始: 物語開始前から有効</option>
                        {scopedEvents.map((ev, idx) => (
                          <option key={ev.eventId} value={ev.eventId}>
                            開始: #{idx + 1} {ev.title}
                          </option>
                        ))}
                      </select>
                      <select
                        value={newFactEndEventId}
                        onChange={(e) => setNewFactEndEventId(e.target.value)}
                        className="h-[26px] w-full rounded-[4px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[11px] text-[var(--select-fg)]"
                      >
                        <option value="">終了: 以降ずっと継続</option>
                        {scopedEvents.map((ev, idx) => (
                          <option key={ev.eventId} value={ev.eventId}>
                            終了: #{idx + 1} {ev.title} で切替
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={newFactDetail}
                        onChange={(e) => setNewFactDetail(e.target.value)}
                        placeholder="補足・根拠メモ（任意）"
                        className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                      />
                      <button
                        type="button"
                        data-testid="story-timeline-submit-fact-btn"
                        disabled={!newFactLabel.trim()}
                        onClick={handleAddFact}
                        className={`h-[26px] w-full rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                      >
                        有効期間付き状態を保存
                      </button>
                    </div>
                  )}

                  {/* 登録済み状態一覧 */}
                  <div className="space-y-1.5 pt-1">
                    {filterResult.filteredFacts.length === 0 ? (
                      <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5 text-center text-[10px] text-[var(--text-secondary)]">
                        一致する状態履歴はありません。
                      </div>
                    ) : (
                      filterResult.filteredFacts.map((fact) => {
                        const subj = entryLookup.get(fact.subjectEntryId)?.title ?? "対象設定";
                        const kindMeta = TEMPORAL_FACT_KIND_META[fact.factKind];
                        const startEv = fact.startEventId
                          ? scopedEvents.find((e) => e.eventId === fact.startEventId)
                          : null;
                        const endEv = fact.endEventId
                          ? scopedEvents.find((e) => e.eventId === fact.endEventId)
                          : null;
                        return (
                          <div
                            key={fact.factId}
                            className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 text-[10px]"
                          >
                            <div className="flex items-start justify-between gap-1">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1">
                                  <span
                                    className={`rounded-[2px] border px-1 py-0.5 text-[10px] font-semibold ${kindMeta.badgeClass}`}
                                  >
                                    {kindMeta.shortLabelJa}
                                  </span>
                                  <span className="font-semibold text-[var(--text-primary)]">
                                    {subj}
                                  </span>
                                </div>
                                <div className="mt-0.5 font-medium text-[var(--text-primary)]">
                                  {fact.label}
                                </div>
                                <div className="mt-0.5 text-[10px] text-[var(--text-secondary)]">
                                  {startEv ? startEv.title : "開始前"} 〜{" "}
                                  {endEv ? endEv.title : "継続"}
                                </div>
                              </div>
                              <button
                                type="button"
                                aria-label={`状態「${fact.label}」を削除`}
                                onClick={() => storyTimelineActions.removeFact(fact.factId)}
                                className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[3px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)]"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </>
            ) : (
              /* カット時点設定インスペクタ */
              <div className="space-y-2.5">
                {!selectedCutResolved ? (
                  <div className="rounded-[4px] border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] p-3 text-[11px] text-[var(--text-secondary)]">
                    左中央のカット一覧から対象カットを選択してください。
                  </div>
                ) : (
                  <div className="space-y-2.5 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5">
                    <div>
                      <div className="text-[10px] font-semibold text-[var(--tone-blue-fg)]">
                        上映 #{selectedCutResolved.playbackOrder} ·{" "}
                        {formatTimecodeShort(selectedCutResolved.cut.startMs)}
                      </div>
                      <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                        {selectedCutResolved.cut.clipName}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
                        物語上の時点を確定
                      </div>
                      <div className="flex gap-1">
                        {(["before", "at", "after"] as const).map((ph) => (
                          <button
                            key={ph}
                            type="button"
                            onClick={() => setConfirmPhaseDraft(ph)}
                            className={`flex-1 rounded-[3px] border py-1 text-[10px] font-medium ${
                              confirmPhaseDraft === ph
                                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                            }`}
                          >
                            {STORY_POINT_PHASE_META[ph].shortLabelJa}
                          </button>
                        ))}
                      </div>

                      <div className="space-y-1">
                        {scopedEvents.map((ev, idx) => (
                          <button
                            key={ev.eventId}
                            type="button"
                            onClick={() =>
                              handleConfirmCutAtEvent(
                                selectedCutResolved.cut.clipId,
                                ev.eventId,
                                confirmPhaseDraft,
                              )
                            }
                            className="flex w-full items-center justify-between gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1.5 text-left text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            <span className="truncate">
                              #{idx + 1} {ev.title}
                            </span>
                            <span className="shrink-0 text-[10px] text-[var(--accent-focus)]">
                              確定
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* 曖昧候補・未定への切替 */}
                    <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
                      <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
                        まだ確定できない場合（推測適用を停止）
                      </div>
                      <input
                        type="text"
                        value={bindingNoteDraft}
                        onChange={(e) => setBindingNoteDraft(e.target.value)}
                        placeholder="迷っている理由メモ（任意）"
                        className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                      />
                      <div className="space-y-1">
                        {scopedEvents.map((ev, idx) => {
                          const checked = ambiguousCandidatesDraft.includes(ev.eventId);
                          return (
                            <label
                              key={ev.eventId}
                              className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setAmbiguousCandidatesDraft((prev) =>
                                    checked
                                      ? prev.filter((id) => id !== ev.eventId)
                                      : [...prev, ev.eventId],
                                  )
                                }
                              />
                              <span className="truncate">
                                候補 #{idx + 1} {ev.title}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          data-testid="story-timeline-mark-ambiguous-btn"
                          onClick={() => handleMarkCutAmbiguous(selectedCutResolved.cut.clipId)}
                          className="h-[24px] flex-1 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[10px] font-semibold text-[var(--tone-amber-fg)] hover:opacity-90"
                        >
                          曖昧（要確定）にする
                        </button>
                        <button
                          type="button"
                          data-testid="story-timeline-mark-unset-btn"
                          onClick={() => handleMarkCutUnset(selectedCutResolved.cut.clipId)}
                          className="h-[24px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          未定に戻す
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}
