import {
  AlertTriangle,
  BookOpen,
  Check,
  Clapperboard,
  Compass,
  Download,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Map as MapIcon,
  MapPin,
  Network,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  hasActiveModalEscapeHandler,
  isImeComposingKeyEvent,
  registerModalEscapeHandler,
} from "../../app/useStudioShortcuts";
import type {
  AssetLibraryEntryDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import { buildAssetThumbnailDataUri } from "../library/assetLibraryClient";
import { CASTING_SCOPE_META, type ShotCastingDocument } from "./shotCastingEngine";
import type { WorldBibleContext, WorldBibleEntry, WorldBibleEntryKind } from "./worldBibleEngine";
import {
  type ResolvedMapPin,
  resolveWorldStageMapView,
  WORLD_KIND_PRESETS,
  WORLD_MAP_PIN_COLOR_META,
  type WorldKindPresetId,
  type WorldMapPinColor,
} from "./worldGraphMapEngine";
import {
  applyCommercialGraphMapDemo,
  applyWorldbuildingGraphMapDemo,
} from "./worldGraphMapPresets";
import { useWorldGraphMapState, worldGraphMapActions } from "./worldGraphMapStore";
import {
  buildWorldStageMapCsv,
  buildWorldStageMapJson,
  buildWorldStageMapMarkdown,
  filterWorldStageMapPins,
  planWorldStageMapImport,
  type WorldStageMapImportPolicy,
} from "./worldStageMapExport";

export interface WorldStageMapPanelProps {
  context: WorldBibleContext;
  visibleEntries: readonly WorldBibleEntry[];
  libraryEntries: readonly AssetLibraryEntryDto_Serialize[];
  castingDocument: ShotCastingDocument;
  timeline?: TimelineSnapshotDto_Serialize | null;
  resolveAssetThumbUrl: (asset: AssetLibraryEntryDto_Serialize) => string;
  onOpenLibraryAsset: (assetId: string) => void;
  onJumpToArticle: (entryId: string) => void;
  onJumpToGraphNode: (entryId: string) => void;
  onJumpToCastingCut: (clipId: string, sceneId: string | null) => void;
  onJumpToCastingScene: (sceneId: string) => void;
  onCreateEntry: (kind: WorldBibleEntryKind) => void;
  /** Optional initial expanded state for the export/share drawer */
  defaultExchangeOpen?: boolean;
}

const PRESET_ORDER: readonly Exclude<WorldKindPresetId, "custom">[] = [
  "all",
  "worldbuilding",
  "commercial",
];

const PIN_COLORS: readonly WorldMapPinColor[] = ["emerald", "sky", "amber", "rose", "violet"];

const MAX_IMPORT_UTF8_BYTES = 5 * 1024 * 1024;
const MAX_MAP_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_MAP_TITLE_LEN = 100;
const MAX_SEARCH_LEN = 160;
const MAX_REGION_NOTE_LEN = 200;
const COPY_RESET_MS = 2200;
const FEEDBACK_ELEMENT_ID = "world-stage-map-feedback";

const ALLOWED_IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|bmp|svg)$/i;

function hasSingleLineControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || code === 0x7f) return true;
  }
  return false;
}

const DISABLED_CONTROL_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

type ExportFormat = "markdown" | "csv" | "json";
type MapFieldErrorKey = "mapTitle" | "search" | "regionNote" | "importJson";

function buildContextKey(context: WorldBibleContext): string {
  const scopePart =
    context.sharedScopeId === undefined
      ? "__undef__"
      : context.sharedScopeId === null
        ? "__null__"
        : `str:${context.sharedScopeId}`;
  return `${context.projectId ?? ""}|${context.seriesId ?? ""}|${scopePart}|${context.episodeId ?? ""}`;
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function formatErr(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === "string" && err.trim()) return err.trim();
  return fallback;
}

function validateMapTitle(raw: string): string | null {
  if (!raw.trim()) return "地図タイトルを入力してください（空白のみは保存できません）。";
  if (hasSingleLineControlChars(raw)) return "地図タイトルに制御文字や改行は使用できません。";
  if (raw.length > MAX_MAP_TITLE_LEN) {
    return `地図タイトルは ${MAX_MAP_TITLE_LEN} 文字以内で入力してください（現在 ${raw.length} 文字）。`;
  }
  return null;
}

function validateSearchQuery(raw: string): string | null {
  if (!raw) return null;
  if (hasSingleLineControlChars(raw)) return "検索語に制御文字や改行は使用できません。";
  if (raw.length > MAX_SEARCH_LEN) {
    return `検索語は ${MAX_SEARCH_LEN} 文字以内で入力してください（現在 ${raw.length} 文字）。`;
  }
  return null;
}

function validateRegionNote(raw: string): string | null {
  if (!raw) return null;
  if (hasSingleLineControlChars(raw)) return "地理・移動メモに制御文字や改行は使用できません。";
  if (raw.length > MAX_REGION_NOTE_LEN) {
    return `地理・移動メモは ${MAX_REGION_NOTE_LEN} 文字以内で入力してください（現在 ${raw.length} 文字）。`;
  }
  return null;
}

function isLikelyImageFile(file: File): boolean {
  if (file.type) {
    return file.type.toLowerCase().startsWith("image/");
  }
  return ALLOWED_IMAGE_EXT_RE.test(file.name);
}

function buildOccurrenceKeys(bases: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return bases.map((base) => {
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}__dup_${count}`;
  });
}

function safeBuildFallbackThumb(asset: AssetLibraryEntryDto_Serialize): string | null {
  try {
    const uri = buildAssetThumbnailDataUri(asset);
    return typeof uri === "string" && uri.trim().length > 0 ? uri : null;
  } catch {
    return null;
  }
}

function MapSampleThumb({
  asset,
  alt,
  resolveAssetThumbUrl,
}: {
  asset: AssetLibraryEntryDto_Serialize | null;
  alt: string;
  resolveAssetThumbUrl: (asset: AssetLibraryEntryDto_Serialize) => string;
}) {
  const primarySrc = asset ? resolveAssetThumbUrl(asset)?.trim() || null : null;
  const fallbackSrc = asset ? safeBuildFallbackThumb(asset) : null;
  const identityKey = `${asset?.id ?? "__none__"}|${primarySrc ?? ""}|${fallbackSrc ?? ""}`;
  const [stageState, setStageState] = useState<{
    readonly key: string;
    readonly stage: "primary" | "fallback" | "broken";
  }>({ key: identityKey, stage: primarySrc ? "primary" : fallbackSrc ? "fallback" : "broken" });

  const stage =
    stageState.key === identityKey
      ? stageState.stage
      : primarySrc
        ? "primary"
        : fallbackSrc
          ? "fallback"
          : "broken";

  const currentSrc = stage === "primary" ? primarySrc : stage === "fallback" ? fallbackSrc : null;

  if (!currentSrc) {
    return (
      <div
        data-testid="world-map-sample-thumb-fallback"
        className="flex h-11 w-14 shrink-0 items-center justify-center rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
      >
        <AlertTriangle className="h-4 w-4" />
      </div>
    );
  }

  return (
    <img
      src={currentSrc}
      alt={alt}
      onError={() => {
        if (stage === "primary" && fallbackSrc && fallbackSrc !== primarySrc) {
          setStageState({ key: identityKey, stage: "fallback" });
        } else {
          setStageState({ key: identityKey, stage: "broken" });
        }
      }}
      className="h-11 w-14 shrink-0 rounded-[3px] border border-[var(--border-default)] object-cover"
    />
  );
}

export function WorldStageMapPanel({
  context,
  visibleEntries,
  libraryEntries,
  castingDocument,
  timeline = null,
  resolveAssetThumbUrl,
  onOpenLibraryAsset,
  onJumpToArticle,
  onJumpToGraphNode,
  onJumpToCastingCut,
  onJumpToCastingScene,
  onCreateEntry,
  defaultExchangeOpen = false,
}: WorldStageMapPanelProps) {
  const graphState = useWorldGraphMapState();
  const contextKey = buildContextKey(context);

  const [zoom, setZoom] = useState(1);
  const [placingLocationId, setPlacingLocationId] = useState<string | null>(null);
  const [draggingPinId, setDraggingPinId] = useState<string | null>(null);
  const [dragOrigin, setDragOrigin] = useState<{
    readonly pinId: string;
    readonly xPercent: number;
    readonly yPercent: number;
  } | null>(null);
  const [dragPinPreview, setDragPinPreview] = useState<{
    readonly pinId: string;
    readonly xPercent: number;
    readonly yPercent: number;
  } | null>(null);

  // Pin search & filter state
  const [searchQuery, setSearchQuery] = useState("");
  const [colorFilter, setColorFilter] = useState<WorldMapPinColor | "all">("all");
  const [cutsOnlyFilter, setCutsOnlyFilter] = useState(false);

  // Export / Import drawer state
  const [exchangeOpen, setExchangeOpen] = useState(defaultExchangeOpen);
  const [exportFormat, setExportFormat] = useState<ExportFormat>("markdown");
  const [exportOutputText, setExportOutputText] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [importPolicy, setImportPolicy] = useState<WorldStageMapImportPolicy>("skip");
  const [copiedExport, setCopiedExport] = useState(false);
  const [brokenBgUrl, setBrokenBgUrl] = useState<string | null>(null);

  // Single exclusive panel feedback & inline field validation errors
  const [panelFeedback, setPanelFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<MapFieldErrorKey, string>>>({});

  const mapBoardRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;

  const mountedRef = useRef(true);
  const prevContextKeyRef = useRef(contextKey);
  const imageGenRef = useRef(0);
  const copyGenRef = useRef(0);
  const activeReaderRef = useRef<FileReader | null>(null);
  const copyLockRef = useRef(false);
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const importLockRef = useRef(false);
  const fieldErrorsRef = useRef<Partial<Record<MapFieldErrorKey, string>>>(fieldErrors);
  fieldErrorsRef.current = fieldErrors;

  const clearCopyTimer = useCallback(() => {
    if (copyResetTimerRef.current !== null) {
      clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }
  }, []);

  const abortActiveReader = useCallback(() => {
    const reader = activeReaderRef.current;
    activeReaderRef.current = null;
    if (reader) {
      try {
        reader.abort();
      } catch {
        // Ignore abort errors on already-settled readers
      }
    }
  }, []);

  const setFieldError = useCallback((key: MapFieldErrorKey, message: string | null) => {
    setFieldErrors((prev) => {
      if (!message) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      if (prev[key] === message) return prev;
      return { ...prev, [key]: message };
    });
  }, []);

  const showError = useCallback((text: string) => {
    setPanelFeedback({ kind: "error", text });
  }, []);

  const showOk = useCallback((text: string) => {
    setPanelFeedback({ kind: "ok", text });
  }, []);

  const clearFeedback = useCallback(() => {
    setPanelFeedback(null);
  }, []);

  const clearFieldErrorAndFeedback = useCallback((key: MapFieldErrorKey) => {
    if (!(key in fieldErrorsRef.current)) return;
    const nextErrors = { ...fieldErrorsRef.current };
    delete nextErrors[key];
    fieldErrorsRef.current = nextErrors;
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length === 0) {
      setPanelFeedback((prev) => (prev?.kind === "error" ? null : prev));
    }
  }, []);

  const clearSearchFilter = useCallback(() => {
    setSearchQuery("");
    clearFieldErrorAndFeedback("search");
  }, [clearFieldErrorAndFeedback]);

  const mapView = useMemo(
    () =>
      resolveWorldStageMapView({
        document: graphState.document,
        visibleEntries,
        libraryEntries,
        castingDocument,
        context,
        timeline,
      }),
    [castingDocument, context, graphState.document, libraryEntries, timeline, visibleEntries],
  );

  // Local drafts for mapTitle & regionNote (prevent destructive live-trim / undo spam)
  const [mapTitleDraft, setMapTitleDraft] = useState(mapView.mapConfig.mapTitle);
  const lastStoreMapTitleRef = useRef(mapView.mapConfig.mapTitle);

  useEffect(() => {
    if (lastStoreMapTitleRef.current !== mapView.mapConfig.mapTitle) {
      lastStoreMapTitleRef.current = mapView.mapConfig.mapTitle;
      setMapTitleDraft(mapView.mapConfig.mapTitle);
      setFieldError("mapTitle", null);
    }
  }, [mapView.mapConfig.mapTitle, setFieldError]);

  // Reset broken background tracker when background URL changes
  useEffect(() => {
    if (brokenBgUrl && brokenBgUrl !== mapView.mapConfig.backgroundImageUrl) {
      setBrokenBgUrl(null);
    }
  }, [brokenBgUrl, mapView.mapConfig.backgroundImageUrl]);

  const filteredPins = useMemo(
    () =>
      filterWorldStageMapPins(mapView.pins, {
        query: searchQuery,
        color: colorFilter,
        cutsOnly: cutsOnlyFilter,
      }),
    [mapView.pins, searchQuery, colorFilter, cutsOnlyFilter],
  );

  const hasActiveFilter = searchQuery.trim().length > 0 || colorFilter !== "all" || cutsOnlyFilter;

  const selectedPin: ResolvedMapPin | null = useMemo(() => {
    if (graphState.selectedPinId) {
      const exact = mapView.pins.find((p) => p.pin.pinId === graphState.selectedPinId);
      if (exact) return exact;
    }
    return filteredPins[0] ?? mapView.pins[0] ?? null;
  }, [filteredPins, graphState.selectedPinId, mapView.pins]);

  const selectedPinId = selectedPin?.pin.pinId ?? null;
  const selectedPinNote = selectedPin?.pin.regionNote ?? "";
  const [regionNoteDraft, setRegionNoteDraft] = useState(selectedPinNote);
  const prevPinIdRef = useRef<string | null>(selectedPinId);
  const prevStorePinNoteRef = useRef(selectedPinNote);

  useEffect(() => {
    if (prevPinIdRef.current !== selectedPinId) {
      prevPinIdRef.current = selectedPinId;
      prevStorePinNoteRef.current = selectedPinNote;
      setRegionNoteDraft(selectedPinNote);
      setFieldError("regionNote", null);
      return;
    }
    if (prevStorePinNoteRef.current !== selectedPinNote) {
      prevStorePinNoteRef.current = selectedPinNote;
      setRegionNoteDraft(selectedPinNote);
      setFieldError("regionNote", null);
    }
  }, [selectedPinId, selectedPinNote, setFieldError]);

  // Clear placingLocationId if entry disappears
  useEffect(() => {
    if (!placingLocationId) return;
    if (!visibleEntries.some((e) => e.entryId === placingLocationId)) {
      setPlacingLocationId(null);
    }
  }, [placingLocationId, visibleEntries]);

  // Lifecycle cleanup on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      imageGenRef.current += 1;
      copyGenRef.current += 1;
      abortActiveReader();
      copyLockRef.current = false;
      clearCopyTimer();
    };
  }, [abortActiveReader, clearCopyTimer]);

  // Cleanup drafts, overlays, locks, and async ops on context switch
  useEffect(() => {
    if (prevContextKeyRef.current === contextKey) return;
    prevContextKeyRef.current = contextKey;
    imageGenRef.current += 1;
    copyGenRef.current += 1;
    abortActiveReader();
    copyLockRef.current = false;
    importLockRef.current = false;
    clearCopyTimer();
    setCopiedExport(false);
    setPlacingLocationId(null);
    setDraggingPinId(null);
    setDragOrigin(null);
    setDragPinPreview(null);
    setExchangeOpen(defaultExchangeOpen);
    setExportOutputText("");
    setImportJsonText("");
    setBrokenBgUrl(null);
    setPanelFeedback(null);
    setFieldErrors({});
    lastStoreMapTitleRef.current = mapView.mapConfig.mapTitle;
    setMapTitleDraft(mapView.mapConfig.mapTitle);
    prevPinIdRef.current = selectedPinId;
    prevStorePinNoteRef.current = selectedPinNote;
    setRegionNoteDraft(selectedPinNote);
  }, [
    abortActiveReader,
    clearCopyTimer,
    contextKey,
    defaultExchangeOpen,
    mapView.mapConfig.mapTitle,
    selectedPinId,
    selectedPinNote,
  ]);

  // Helper: clear focused non-empty search first before closing any overlay
  const tryClearFocusedSearch = useCallback((): boolean => {
    if (
      typeof document !== "undefined" &&
      searchInputRef.current &&
      document.activeElement === searchInputRef.current &&
      searchQueryRef.current.length > 0
    ) {
      clearSearchFilter();
      return true;
    }
    return false;
  }, [clearSearchFilter]);

  // Capture-phase window Escape listener (blocks repeat & IME, clears focused search first)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onCaptureKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (isImeComposingKeyEvent(event)) return;
      if (
        searchInputRef.current &&
        typeof document !== "undefined" &&
        document.activeElement === searchInputRef.current
      ) {
        if (event.repeat) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        if (searchQueryRef.current.length > 0) {
          event.preventDefault();
          event.stopImmediatePropagation();
          clearSearchFilter();
        }
      }
    };
    window.addEventListener("keydown", onCaptureKeyDown, true);
    return () => window.removeEventListener("keydown", onCaptureKeyDown, true);
  }, [clearSearchFilter]);

  // LIFO Escape handlers for overlays
  useEffect(() => {
    if (!exchangeOpen) return;
    return registerModalEscapeHandler(() => {
      if (tryClearFocusedSearch()) return;
      setExchangeOpen(false);
    });
  }, [exchangeOpen, tryClearFocusedSearch]);

  useEffect(() => {
    if (!placingLocationId) return;
    return registerModalEscapeHandler(() => {
      if (tryClearFocusedSearch()) return;
      setPlacingLocationId(null);
    });
  }, [placingLocationId, tryClearFocusedSearch]);

  const activePresetMeta =
    graphState.activePreset !== "custom" ? WORLD_KIND_PRESETS[graphState.activePreset] : null;
  const isCommercialMode = graphState.activePreset === "commercial";
  const canUndo = graphState.past.length > 0;
  const canRedo = graphState.future.length > 0;

  const runStoreSafely = useCallback(
    <T,>(label: string, fn: () => T): T | undefined => {
      try {
        return fn();
      } catch (err) {
        showError(`${label}に失敗しました: ${formatErr(err, "想定外のエラーが発生しました")}`);
        return undefined;
      }
    },
    [showError],
  );

  const computePercentFromPointer = (clientX: number, clientY: number) => {
    const board = mapBoardRef.current;
    if (!board) return { xPercent: 50, yPercent: 50 };
    const rect = board.getBoundingClientRect();
    const xPercent = ((clientX - rect.left) / Math.max(1, rect.width)) * 100;
    const yPercent = ((clientY - rect.top) / Math.max(1, rect.height)) * 100;
    return {
      xPercent: Math.max(4, Math.min(96, Math.round(xPercent * 10) / 10)),
      yPercent: Math.max(6, Math.min(94, Math.round(yPercent * 10) / 10)),
    };
  };

  const handleBoardClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (!placingLocationId) return;
    const { xPercent, yPercent } = computePercentFromPointer(event.clientX, event.clientY);
    const placed = runStoreSafely("地点ピンの配置", () =>
      worldGraphMapActions.placePin({
        locationEntryId: placingLocationId,
        xPercent,
        yPercent,
        color: isCommercialMode ? "amber" : "emerald",
      }),
    );
    if (placed === undefined) return;
    if (!placed) {
      showError("地点ピンを配置できませんでした。対象の場所設定を確認してください。");
      return;
    }
    setPlacingLocationId(null);
    clearFeedback();
  };

  const handlePinPointerDown = (
    event: React.PointerEvent<HTMLButtonElement>,
    pinItem: ResolvedMapPin,
  ) => {
    event.stopPropagation();
    runStoreSafely("地点ピンの選択", () => worldGraphMapActions.selectPin(pinItem.pin.pinId));
    const origin = {
      pinId: pinItem.pin.pinId,
      xPercent: pinItem.pin.xPercent,
      yPercent: pinItem.pin.yPercent,
    };
    setDraggingPinId(pinItem.pin.pinId);
    setDragOrigin(origin);
    setDragPinPreview(origin);
  };

  const handleBoardPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingPinId) return;
    const { xPercent, yPercent } = computePercentFromPointer(event.clientX, event.clientY);
    setDragPinPreview({ pinId: draggingPinId, xPercent, yPercent });
  };

  const clearDragState = () => {
    setDraggingPinId(null);
    setDragOrigin(null);
    setDragPinPreview(null);
  };

  const handleBoardPointerUp = () => {
    if (draggingPinId && dragPinPreview && dragOrigin) {
      const movedX = Math.abs(dragPinPreview.xPercent - dragOrigin.xPercent);
      const movedY = Math.abs(dragPinPreview.yPercent - dragOrigin.yPercent);
      if (movedX > 0.05 || movedY > 0.05) {
        runStoreSafely("地点ピンの移動", () =>
          worldGraphMapActions.movePin(
            draggingPinId,
            dragPinPreview.xPercent,
            dragPinPreview.yPercent,
          ),
        );
      }
    }
    clearDragState();
  };

  const handleMapTitleChange = (value: string) => {
    setMapTitleDraft(value);
    const err = validateMapTitle(value);
    if (err) {
      setFieldError("mapTitle", err);
      showError(err);
      return;
    }
    setFieldError("mapTitle", null);
    clearFieldErrorAndFeedback("mapTitle");
    const trimmed = value.trim();
    const updated = runStoreSafely("地図タイトルの更新", () => {
      worldGraphMapActions.updateMapConfig({ mapTitle: trimmed });
      return true;
    });
    if (updated) {
      lastStoreMapTitleRef.current = trimmed;
      if (panelFeedback?.kind === "error" && Object.keys(fieldErrorsRef.current).length === 0) {
        clearFeedback();
      }
    }
  };

  const handleMapTitleBlur = () => {
    const err = validateMapTitle(mapTitleDraft);
    if (err) {
      setFieldError("mapTitle", err);
      showError(err);
      return;
    }
    const trimmed = mapTitleDraft.trim();
    if (trimmed !== mapView.mapConfig.mapTitle) {
      const updated = runStoreSafely("地図タイトルの更新", () => {
        worldGraphMapActions.updateMapConfig({ mapTitle: trimmed });
        return true;
      });
      if (updated) {
        lastStoreMapTitleRef.current = trimmed;
        setMapTitleDraft(trimmed);
      }
    }
  };

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    const err = validateSearchQuery(value);
    if (err) {
      setFieldError("search", err);
      showError(err);
      return;
    }
    clearFieldErrorAndFeedback("search");
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingKeyEvent(event) || event.repeat) return;
    if (event.key === "Escape" && !hasActiveModalEscapeHandler() && searchQuery.length > 0) {
      event.preventDefault();
      clearSearchFilter();
    }
  };

  const handleRegionNoteChange = (value: string) => {
    setRegionNoteDraft(value);
    const err = validateRegionNote(value);
    if (err) {
      setFieldError("regionNote", err);
      showError(err);
      return;
    }
    clearFieldErrorAndFeedback("regionNote");
  };

  const commitRegionNote = useCallback(
    (notifyOnSave: boolean) => {
      if (!selectedPin) return;
      const err = validateRegionNote(regionNoteDraft);
      if (err) {
        setFieldError("regionNote", err);
        showError(err);
        return;
      }
      clearFieldErrorAndFeedback("regionNote");
      const trimmed = regionNoteDraft.trim();
      if (trimmed === selectedPin.pin.regionNote) {
        if (notifyOnSave) {
          showOk("地理・移動メモは最新の内容です。");
        }
        return;
      }
      const saved = runStoreSafely("地理・移動メモの保存", () =>
        worldGraphMapActions.placePin({
          pinId: selectedPin.pin.pinId,
          locationEntryId: selectedPin.pin.locationEntryId,
          xPercent: selectedPin.pin.xPercent,
          yPercent: selectedPin.pin.yPercent,
          color: selectedPin.pin.color,
          regionNote: trimmed,
        }),
      );
      if (saved === undefined) return;
      if (!saved) {
        showError("地理・移動メモを保存できませんでした。");
        return;
      }
      prevStorePinNoteRef.current = trimmed;
      setRegionNoteDraft(trimmed);
      if (notifyOnSave) {
        showOk("地理・移動メモを保存しました。");
      } else if (panelFeedback?.kind === "error") {
        clearFeedback();
      }
    },
    [
      clearFeedback,
      clearFieldErrorAndFeedback,
      panelFeedback?.kind,
      regionNoteDraft,
      runStoreSafely,
      selectedPin,
      setFieldError,
      showError,
      showOk,
    ],
  );

  const handleUploadMapImage = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    // Latest-wins: abort any in-flight read and advance image generation token only
    abortActiveReader();
    imageGenRef.current += 1;
    const gen = imageGenRef.current;

    if (!isLikelyImageFile(file)) {
      showError("画像ファイル（PNG / JPEG / WebP / GIF 等）を選択してください。");
      return;
    }
    if (file.size <= 0) {
      showError("選択した画像ファイルが空のため読み込めませんでした。");
      return;
    }
    if (file.size > MAX_MAP_IMAGE_BYTES) {
      showError("背景地図画像は 5 MB 以下のファイルを選択してください。");
      return;
    }

    let reader: FileReader;
    try {
      reader = new FileReader();
    } catch (err) {
      showError(`背景地図画像の読み込みを開始できませんでした: ${formatErr(err, "不明なエラー")}`);
      return;
    }

    activeReaderRef.current = reader;

    reader.onload = () => {
      if (
        !mountedRef.current ||
        gen !== imageGenRef.current ||
        activeReaderRef.current !== reader
      ) {
        return;
      }
      activeReaderRef.current = null;
      const result = reader.result;
      if (typeof result !== "string" || !result.startsWith("data:image/")) {
        showError("背景地図画像の形式が正しくないため読み込みを中止しました。");
        return;
      }
      const updated = runStoreSafely("背景地図画像の反映", () => {
        worldGraphMapActions.updateMapConfig({
          backgroundImageUrl: result,
          backgroundImageName: file.name,
        });
        return true;
      });
      if (updated) {
        setBrokenBgUrl(null);
        showOk(`背景地図画像「${file.name}」を読み込みました。`);
      }
    };

    reader.onerror = () => {
      if (
        !mountedRef.current ||
        gen !== imageGenRef.current ||
        activeReaderRef.current !== reader
      ) {
        return;
      }
      activeReaderRef.current = null;
      showError("背景地図画像の読み込みに失敗しました。別の画像ファイルでお試しください。");
    };

    reader.onabort = () => {
      if (
        !mountedRef.current ||
        gen !== imageGenRef.current ||
        activeReaderRef.current !== reader
      ) {
        return;
      }
      activeReaderRef.current = null;
      showError("背景地図画像の読み込みが中断されました。もう一度お試しください。");
    };

    try {
      reader.readAsDataURL(file);
    } catch (err) {
      if (activeReaderRef.current === reader) {
        activeReaderRef.current = null;
      }
      if (mountedRef.current && gen === imageGenRef.current) {
        showError(`背景地図画像の読み込みに失敗しました: ${formatErr(err, "読込エラー")}`);
      }
    }
  };

  const handleQuickPlaceLocation = (locationEntryId: string, index: number) => {
    const col = index % 3;
    const row = Math.floor(index / 3);
    const placed = runStoreSafely("地点ピンの配置", () =>
      worldGraphMapActions.placePin({
        locationEntryId,
        xPercent: Math.min(84, 24 + col * 26),
        yPercent: Math.min(82, 28 + row * 24),
        color: isCommercialMode ? "amber" : "emerald",
      }),
    );
    if (placed === undefined) return;
    if (!placed) {
      showError("地点ピンを配置できませんでした。");
      return;
    }
    clearFeedback();
  };

  const handleClearFilters = () => {
    setSearchQuery("");
    setColorFilter("all");
    setCutsOnlyFilter(false);
    clearFieldErrorAndFeedback("search");
  };

  const handleGenerateExport = (format: ExportFormat) => {
    setExportFormat(format);
    const targetPins = mapView.pins;
    try {
      if (format === "markdown") {
        setExportOutputText(buildWorldStageMapMarkdown(mapView.mapConfig, targetPins));
        showOk(`文書形式（Markdown）で ${targetPins.length} 件の地点一覧を書き出しました。`);
      } else if (format === "csv") {
        setExportOutputText(buildWorldStageMapCsv(mapView.mapConfig, targetPins));
        showOk(`表計算形式（CSV）で ${targetPins.length} 件の地点一覧を書き出しました。`);
      } else {
        setExportOutputText(buildWorldStageMapJson(mapView.mapConfig, targetPins));
        showOk(`共有形式（JSON）で ${targetPins.length} 件の配置データを書き出しました。`);
      }
      setCopiedExport(false);
      clearCopyTimer();
    } catch (err) {
      showError(`一覧データの書き出しに失敗しました: ${formatErr(err, "不明なエラー")}`);
    }
  };

  const handleCopyExport = async () => {
    if (!exportOutputText) {
      showError("複製する書き出しデータがありません。先に形式を選んで書き出してください。");
      return;
    }
    if (copyLockRef.current) return;
    const writeText = typeof navigator !== "undefined" ? navigator.clipboard?.writeText : undefined;
    if (typeof writeText !== "function") {
      showError(
        "この環境ではクリップボードへ複製できません。下の欄から選択してコピーしてください。",
      );
      return;
    }

    copyLockRef.current = true;
    const gen = copyGenRef.current;
    try {
      await writeText.call(navigator.clipboard, exportOutputText);
      if (!mountedRef.current || gen !== copyGenRef.current) return;
      clearCopyTimer();
      setCopiedExport(true);
      showOk("書き出し内容をクリップボードへ複製しました。");
      copyResetTimerRef.current = setTimeout(() => {
        copyResetTimerRef.current = null;
        if (mountedRef.current && gen === copyGenRef.current) {
          setCopiedExport(false);
        }
      }, COPY_RESET_MS);
    } catch {
      if (!mountedRef.current || gen !== copyGenRef.current) return;
      setCopiedExport(false);
      showError("クリップボードへ複製できませんでした。下の欄から選択してコピーしてください。");
    } finally {
      if (gen === copyGenRef.current) {
        copyLockRef.current = false;
      }
    }
  };

  const handleImportLayout = () => {
    if (importLockRef.current) return;
    importLockRef.current = true;
    const releaseLockLater = () => {
      queueMicrotask(() => {
        importLockRef.current = false;
      });
    };

    const trimmed = importJsonText.trim();
    if (!trimmed) {
      importLockRef.current = false;
      const msg = "取り込む共有データ（JSON）を貼り付けてください。";
      setFieldError("importJson", msg);
      showError(msg);
      return;
    }
    const byteLen = utf8ByteLength(importJsonText);
    if (byteLen > MAX_IMPORT_UTF8_BYTES) {
      importLockRef.current = false;
      const msg = `共有データが 5 MB 上限を超えています（現在 ${byteLen.toLocaleString()} バイト）。読み込みを中止しました。`;
      setFieldError("importJson", msg);
      showError(msg);
      return;
    }

    const locationEntries = visibleEntries.filter((e) => e.kind === "location");
    let plan: ReturnType<typeof planWorldStageMapImport>;
    try {
      plan = planWorldStageMapImport(
        importJsonText,
        importPolicy,
        locationEntries,
        mapView.pins,
        isCommercialMode ? "amber" : "emerald",
      );
    } catch (err) {
      importLockRef.current = false;
      const msg = `共有データの解析に失敗しました: ${formatErr(err, "形式を確認してください")}`;
      setFieldError("importJson", msg);
      showError(msg);
      return;
    }

    if (!plan.ok) {
      importLockRef.current = false;
      const msg = plan.error ?? (plan.summary || "共有データを取り込めませんでした。");
      setFieldError("importJson", msg);
      showError(msg);
      return;
    }

    const effectiveCount = plan.added + plan.overwritten;
    if (effectiveCount === 0) {
      importLockRef.current = false;
      const missingNote =
        plan.missingLocations.length > 0
          ? `（未登録: ${plan.missingLocations.slice(0, 3).join("、")}${plan.missingLocations.length > 3 ? " ほか" : ""}）`
          : "";
      const msg = `取り込める地点がありませんでした。${plan.summary}${missingNote}`;
      setFieldError("importJson", msg);
      showError(msg);
      return;
    }

    releaseLockLater();

    setFieldError("importJson", null);
    if (plan.mapTitle || plan.scaleLabel) {
      const configOk = runStoreSafely("地図情報の更新", () => {
        worldGraphMapActions.updateMapConfig({
          ...(plan.mapTitle ? { mapTitle: plan.mapTitle } : {}),
          ...(plan.scaleLabel ? { scaleLabel: plan.scaleLabel } : {}),
        });
        return true;
      });
      if (!configOk) return;
      if (plan.mapTitle) {
        lastStoreMapTitleRef.current = plan.mapTitle;
        setMapTitleDraft(plan.mapTitle);
      }
    }

    let failedCount = 0;
    for (const item of plan.items) {
      const placed = runStoreSafely("地点ピンの取り込み", () =>
        worldGraphMapActions.placePin({
          ...(item.existingPinId ? { pinId: item.existingPinId } : {}),
          locationEntryId: item.locationEntryId,
          xPercent: item.xPercent,
          yPercent: item.yPercent,
          color: item.color,
          regionNote: item.regionNote,
        }),
      );
      if (!placed) {
        failedCount += 1;
      }
    }

    const missingNote =
      plan.missingLocations.length > 0
        ? `（未登録: ${plan.missingLocations.slice(0, 3).join("、")}${plan.missingLocations.length > 3 ? " ほか" : ""}）`
        : "";
    if (failedCount > 0) {
      showError(`${failedCount} 件の地点ピンを取り込めませんでした。${plan.summary}${missingNote}`);
      return;
    }
    showOk(`${plan.summary}${missingNote}`);
  };

  const handleRunDemo = (mode: "worldbuilding" | "commercial") => {
    const ok = runStoreSafely("サンプル地図の読み込み", () => {
      if (mode === "worldbuilding") {
        applyWorldbuildingGraphMapDemo(context, libraryEntries);
      } else {
        applyCommercialGraphMapDemo(context, libraryEntries);
      }
      return true;
    });
    if (ok) {
      showOk(
        mode === "worldbuilding"
          ? "物語・舞台地図サンプルを読み込みました。"
          : "広告ロケ地図サンプルを読み込みました。",
      );
    }
  };

  const showBackgroundImage =
    Boolean(mapView.mapConfig.backgroundImageUrl) &&
    brokenBgUrl !== mapView.mapConfig.backgroundImageUrl;

  const pinKeys = buildOccurrenceKeys(filteredPins.map((item) => item.pin.pinId));
  const unpinnedKeys = buildOccurrenceKeys(
    mapView.unpinnedLocationEntries.map((loc) => loc.entryId),
  );
  const selectedRuleKeys = selectedPin ? buildOccurrenceKeys(selectedPin.locationEntry.rules) : [];
  const selectedSampleKeys = selectedPin
    ? buildOccurrenceKeys(selectedPin.linkedSamples.map((s) => s.ref.assetId))
    : [];
  const selectedSceneKeys = selectedPin
    ? buildOccurrenceKeys(selectedPin.appearingScenes.map((s) => s.sceneId))
    : [];
  const selectedCutKeys = selectedPin
    ? buildOccurrenceKeys(selectedPin.appearingCuts.map((c) => c.clipId))
    : [];

  return (
    <section
      data-testid="world-stage-map-panel"
      aria-label="舞台地図と地点ピン管理"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {/* Top Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
            <MapIcon className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
            <span>{activePresetMeta?.mapHeadingJa ?? "舞台地図"}</span>
          </span>

          <input
            type="text"
            aria-label="地図タイトル"
            aria-invalid={Boolean(fieldErrors.mapTitle) || undefined}
            aria-describedby={fieldErrors.mapTitle ? FEEDBACK_ELEMENT_ID : undefined}
            data-testid="world-map-title-input"
            value={mapTitleDraft}
            onChange={(e) => handleMapTitleChange(e.target.value)}
            onBlur={handleMapTitleBlur}
            onKeyDown={(e) => {
              if (isImeComposingKeyEvent(e) || e.repeat) return;
              if (e.key === "Enter") {
                e.preventDefault();
                handleMapTitleBlur();
              }
            }}
            className={`h-[24px] w-full max-w-[180px] min-w-[120px] rounded-[3px] border bg-[var(--bg-canvas)] px-2 text-[11px] font-medium text-[var(--text-primary)] focus:outline-none sm:w-[160px] ${
              fieldErrors.mapTitle
                ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
            }`}
          />

          <fieldset
            aria-label="用途別プリセット"
            className="m-0 flex min-w-0 flex-wrap items-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5 text-[10px]"
          >
            {PRESET_ORDER.map((presetId) => {
              const meta = WORLD_KIND_PRESETS[presetId];
              const active = graphState.activePreset === presetId;
              return (
                <button
                  key={presetId}
                  type="button"
                  data-testid={`world-map-preset-${presetId}`}
                  aria-pressed={active}
                  onClick={() =>
                    runStoreSafely("表示種別の切替", () =>
                      worldGraphMapActions.setKindPreset(presetId),
                    )
                  }
                  className={`whitespace-nowrap rounded-[3px] px-2 py-0.5 font-medium transition-colors ${
                    active
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {meta.shortLabelJa}
                </button>
              );
            })}
          </fieldset>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {/* Undo / Redo Buttons (backed by worldGraphMapStore history) */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="world-map-undo-btn"
              disabled={!canUndo}
              onClick={() =>
                runStoreSafely("操作の取り消し", () => {
                  worldGraphMapActions.undo();
                })
              }
              title="直前の地図操作を元に戻す"
              className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
            >
              <Undo2 className="h-3 w-3 shrink-0" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              data-testid="world-map-redo-btn"
              disabled={!canRedo}
              onClick={() =>
                runStoreSafely("操作のやり直し", () => {
                  worldGraphMapActions.redo();
                })
              }
              title="取り消した地図操作をやり直す"
              className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
            >
              <Redo2 className="h-3 w-3 shrink-0" />
              <span>やり直す</span>
            </button>
          </div>

          <button
            type="button"
            data-testid="world-map-exchange-toggle"
            aria-expanded={exchangeOpen}
            onClick={() => setExchangeOpen((prev) => !prev)}
            className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
              exchangeOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Download className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span>一覧書出・共有</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            data-testid="world-map-upload-image-input"
            onChange={handleUploadMapImage}
            className="hidden"
          />
          <button
            type="button"
            data-testid="world-map-upload-image-btn"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Upload className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span>背景地図画像を読み込み</span>
          </button>

          {mapView.mapConfig.backgroundImageUrl && (
            <button
              type="button"
              data-testid="world-map-clear-image-btn"
              onClick={() => {
                abortActiveReader();
                imageGenRef.current += 1;
                setBrokenBgUrl(null);
                runStoreSafely("内蔵グリッドへの復帰", () => {
                  worldGraphMapActions.updateMapConfig({
                    backgroundImageUrl: null,
                    backgroundImageName: null,
                  });
                });
              }}
              className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <span>内蔵グリッドに戻す</span>
            </button>
          )}

          <button
            type="button"
            data-testid="world-map-add-location-btn"
            onClick={() => runStoreSafely("場所設定の追加", () => onCreateEntry("location"))}
            className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Plus className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span>{isCommercialMode ? "撮影場所を追加" : "場所設定を追加"}</span>
          </button>

          <div className="flex items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
            <button
              type="button"
              aria-label="地図を縮小"
              onClick={() => setZoom((z) => Math.max(0.7, Math.round((z - 0.15) * 100) / 100))}
              className="flex h-[22px] w-[22px] items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ZoomOut className="h-3 w-3" />
            </button>
            <span className="px-1.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              aria-label="地図を拡大"
              onClick={() => setZoom((z) => Math.min(2.2, Math.round((z + 0.15) * 100) / 100))}
              className="flex h-[22px] w-[22px] items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ZoomIn className="h-3 w-3" />
            </button>
            <button
              type="button"
              aria-label="縮尺をリセット"
              onClick={() => setZoom(1)}
              className="flex h-[22px] w-[22px] items-center justify-center border-l border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Pin Search & Filter Bar */}
      <div
        data-testid="world-map-filter-bar"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-[10px]"
      >
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:flex-1">
          <div className="relative flex w-full min-w-0 items-center sm:w-[210px] sm:flex-none">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              data-testid="world-map-search-input"
              aria-label="地点ピンを検索"
              aria-invalid={Boolean(fieldErrors.search) || undefined}
              aria-describedby={fieldErrors.search ? FEEDBACK_ELEMENT_ID : undefined}
              placeholder="場所名・移動メモで検索"
              onChange={(e) => handleSearchChange(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              className={`h-[24px] w-full rounded-[3px] border bg-[var(--bg-canvas)] py-0.5 pr-6 pl-6 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] ${
                fieldErrors.search
                  ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />
            {searchQuery.length > 0 && (
              <button
                type="button"
                data-testid="world-map-search-clear-btn"
                aria-label="検索語をクリア"
                onClick={clearSearchFilter}
                className="absolute top-1/2 right-1 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <fieldset
            className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
            aria-label="ピン色で絞り込み"
          >
            <button
              type="button"
              data-testid="world-map-filter-color-all"
              aria-pressed={colorFilter === "all"}
              onClick={() => setColorFilter("all")}
              className={`h-[22px] whitespace-nowrap rounded-[3px] border px-1.5 text-[10px] font-medium ${
                colorFilter === "all"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              全色
            </button>
            {PIN_COLORS.map((colorKey) => {
              const meta = WORLD_MAP_PIN_COLOR_META[colorKey];
              const active = colorFilter === colorKey;
              return (
                <button
                  key={colorKey}
                  type="button"
                  data-testid={`world-map-filter-color-${colorKey}`}
                  aria-label={`${meta.labelJa}のピンで絞り込み`}
                  aria-pressed={active}
                  onClick={() => setColorFilter(active ? "all" : colorKey)}
                  title={meta.labelJa}
                  className={`flex h-[22px] w-[22px] items-center justify-center rounded-[3px] border ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-default)]"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    style={{ backgroundColor: meta.hex }}
                    className="h-3 w-3 rounded-full border border-[var(--border-default)]"
                  />
                </button>
              );
            })}
          </fieldset>

          <button
            type="button"
            data-testid="world-map-filter-cuts-only"
            aria-pressed={cutsOnlyFilter}
            onClick={() => setCutsOnlyFilter((prev) => !prev)}
            className={`inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
              cutsOnlyFilter
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Clapperboard className="h-3 w-3 shrink-0" />
            <span>登場カットあり</span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span
            data-testid="world-map-filter-count"
            className="whitespace-nowrap rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium tabular-nums text-[var(--text-secondary)]"
          >
            表示 {filteredPins.length} / {mapView.pins.length} 件
          </span>
          {hasActiveFilter && (
            <button
              type="button"
              data-testid="world-map-filter-clear"
              onClick={handleClearFilters}
              className="inline-flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <X className="h-3 w-3 shrink-0" />
              <span>条件を解除</span>
            </button>
          )}
        </div>
      </div>

      {/* Always-visible Exclusive Panel Feedback Banner */}
      {panelFeedback && (
        <div
          id={FEEDBACK_ELEMENT_ID}
          data-testid="world-map-exchange-feedback"
          role={panelFeedback.kind === "error" ? "alert" : "status"}
          className={`flex shrink-0 items-start justify-between gap-2 border-b px-3 py-1.5 text-[11px] leading-snug ${
            panelFeedback.kind === "error"
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          <span className="min-w-0 flex-1">{panelFeedback.text}</span>
          <button
            type="button"
            aria-label="通知を閉じる"
            onClick={clearFeedback}
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Main Split: Interactive Stage Map Canvas + Right/Bottom Pin Inspector */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
        {/* Top/Left Map Viewport */}
        <div
          data-testid="world-map-viewport"
          className="relative flex min-h-[190px] min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]"
        >
          {/* Placement Instruction Banner */}
          {placingLocationId && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-primary)]">
              <span className="min-w-0">
                地図上の配置したい位置をクリックしてください（対象:{" "}
                {visibleEntries.find((e) => e.entryId === placingLocationId)?.title ?? "場所"}）
              </span>
              <button
                type="button"
                data-testid="world-map-cancel-place-btn"
                onClick={() => setPlacingLocationId(null)}
                className="shrink-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
              >
                キャンセル
              </button>
            </div>
          )}

          <div className="flex min-h-0 flex-1 overflow-auto p-3 sm:p-4">
            <div
              ref={mapBoardRef}
              data-testid="world-stage-map-canvas"
              style={{
                width: `${Math.round(780 * zoom)}px`,
                height: `${Math.round(480 * zoom)}px`,
              }}
              onPointerMove={handleBoardPointerMove}
              onPointerUp={handleBoardPointerUp}
              onPointerCancel={clearDragState}
              onPointerLeave={handleBoardPointerUp}
              className="relative m-auto shrink-0 overflow-hidden rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-sm"
            >
              {placingLocationId && (
                <button
                  type="button"
                  aria-label="クリックした位置へ地点ピンを配置"
                  onClick={handleBoardClick}
                  className="absolute inset-0 z-30 cursor-crosshair bg-transparent"
                />
              )}
              {/* Background: Uploaded Map Image OR Built-in Cartographic Grid SVG */}
              {showBackgroundImage ? (
                <img
                  src={mapView.mapConfig.backgroundImageUrl ?? ""}
                  alt={mapView.mapConfig.mapTitle}
                  draggable={false}
                  data-testid="world-map-background-image"
                  onError={() => {
                    const failed = mapView.mapConfig.backgroundImageUrl;
                    if (failed) {
                      setBrokenBgUrl(failed);
                      showError("背景地図画像を表示できなかったため、内蔵グリッドへ戻しました。");
                    }
                  }}
                  className="pointer-events-none h-full w-full object-cover"
                />
              ) : (
                <svg
                  role="img"
                  aria-label="内蔵の基準グリッド舞台地図"
                  viewBox="0 0 780 480"
                  className="pointer-events-none h-full w-full"
                >
                  <title>内蔵の基準グリッド舞台地図</title>
                  <defs>
                    <pattern
                      id="stage-map-grid-minor"
                      width="26"
                      height="26"
                      patternUnits="userSpaceOnUse"
                    >
                      <path
                        d="M 26 0 L 0 0 0 26"
                        fill="none"
                        stroke="var(--border-subtle)"
                        strokeWidth="0.8"
                      />
                    </pattern>
                    <pattern
                      id="stage-map-grid-major"
                      width="130"
                      height="120"
                      patternUnits="userSpaceOnUse"
                    >
                      <rect width="130" height="120" fill="url(#stage-map-grid-minor)" />
                      <path
                        d="M 130 0 L 0 0 0 120"
                        fill="none"
                        stroke="var(--border-default)"
                        strokeWidth="1.2"
                      />
                    </pattern>
                  </defs>
                  <rect width="780" height="480" fill="var(--bg-panel)" />
                  <rect width="780" height="480" fill="url(#stage-map-grid-major)" />

                  {/* Subtle topographic contour lines */}
                  <path
                    d="M 40 350 Q 180 280 310 330 T 620 260 T 760 220"
                    fill="none"
                    stroke="var(--accent-focus)"
                    strokeWidth="1.25"
                    strokeDasharray="6 6"
                    opacity="0.28"
                  />
                  <path
                    d="M 20 140 Q 220 190 410 130 T 750 175"
                    fill="none"
                    stroke="var(--accent-focus)"
                    strokeWidth="1.25"
                    strokeDasharray="4 6"
                    opacity="0.22"
                  />

                  {/* Sector Labels (A1..F4) */}
                  {["A", "B", "C", "D", "E", "F"].map((colLabel, idx) => (
                    <text
                      key={colLabel}
                      x={idx * 130 + 12}
                      y="18"
                      fill="var(--text-muted)"
                      fontSize="10"
                      fontWeight="600"
                    >
                      {colLabel}
                    </text>
                  ))}
                  {[1, 2, 3, 4].map((rowLabel, idx) => (
                    <text
                      key={rowLabel}
                      x="8"
                      y={idx * 120 + 112}
                      fill="var(--text-muted)"
                      fontSize="10"
                      fontWeight="600"
                    >
                      {rowLabel}
                    </text>
                  ))}

                  {/* Compass Rose */}
                  <g transform="translate(730, 44)">
                    <circle
                      cx="0"
                      cy="0"
                      r="18"
                      fill="var(--bg-surface)"
                      stroke="var(--border-default)"
                      strokeWidth="1.2"
                    />
                    <path d="M 0 -13 L 4 0 L 0 -3 L -4 0 Z" fill="var(--accent-focus)" />
                    <path d="M 0 13 L 4 0 L 0 3 L -4 0 Z" fill="var(--text-muted)" />
                    <text
                      x="0"
                      y="-21"
                      textAnchor="middle"
                      fill="var(--text-secondary)"
                      fontSize="10"
                      fontWeight="700"
                    >
                      N
                    </text>
                  </g>
                </svg>
              )}

              {/* Map Scale & Title Footer Badge */}
              <div className="pointer-events-none absolute bottom-2.5 left-3 flex items-center gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-2.5 py-1 text-[10px] text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--text-primary)]">
                  {mapView.mapConfig.mapTitle}
                </span>
                <span>·</span>
                <span>{mapView.mapConfig.scaleLabel}</span>
              </div>

              {/* Interactive Location Pins (SSOT by locationEntryId) */}
              {filteredPins.map((item, idx) => {
                const isSelected = selectedPin?.pin.pinId === item.pin.pinId;
                const pos =
                  dragPinPreview && dragPinPreview.pinId === item.pin.pinId
                    ? dragPinPreview
                    : item.pin;
                const colorMeta = WORLD_MAP_PIN_COLOR_META[item.pin.color];

                return (
                  <button
                    key={pinKeys[idx]}
                    type="button"
                    data-testid={`world-map-pin-${item.locationEntry.entryId}`}
                    aria-pressed={isSelected}
                    style={{
                      left: `${pos.xPercent}%`,
                      top: `${pos.yPercent}%`,
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      runStoreSafely("地点ピンの選択", () =>
                        worldGraphMapActions.selectPin(item.pin.pinId),
                      );
                    }}
                    onPointerDown={(e) => handlePinPointerDown(e, item)}
                    className={`group absolute -translate-x-1/2 -translate-y-1/2 select-none focus:outline-none ${
                      isSelected ? "z-20" : "z-10 hover:z-20"
                    }`}
                  >
                    <div className="flex flex-col items-center gap-1">
                      <span
                        style={{ borderColor: colorMeta.hex }}
                        className={`flex h-7 w-7 items-center justify-center rounded-full border-[3px] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-md transition-transform ${
                          isSelected
                            ? "scale-115 ring-2 ring-[var(--accent-focus)]"
                            : "group-hover:scale-110"
                        }`}
                      >
                        <MapPin className="h-3.5 w-3.5" strokeWidth={2.2} />
                      </span>
                      <span
                        className={`flex items-center gap-1 whitespace-nowrap rounded-[4px] border px-2 py-0.5 text-[11px] font-semibold shadow-sm ${
                          isSelected
                            ? "border-[var(--accent-focus)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)]/95 text-[var(--text-primary)]"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          style={{ backgroundColor: colorMeta.hex }}
                          className="inline-block h-2 w-2 shrink-0 rounded-full"
                        />
                        <span>{item.locationEntry.title}</span>
                        {item.appearingCuts.length > 0 && (
                          <span className="rounded-[2px] bg-[var(--accent-tint)] px-1 text-[10px] tabular-nums text-[var(--text-primary)]">
                            {item.appearingCuts.length}カット
                          </span>
                        )}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Viewport-anchored Filtered Empty State Overlay (visible even on 390px) */}
          {mapView.pins.length > 0 && filteredPins.length === 0 && !placingLocationId && (
            <div
              data-testid="world-map-filtered-empty"
              className="pointer-events-auto absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-[var(--bg-canvas)]/70 p-4 text-center backdrop-blur-[1px]"
            >
              <div className="w-full max-w-sm space-y-2 rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 shadow-md">
                <p className="text-[11px] font-medium text-[var(--text-primary)]">
                  絞り込み条件に一致する地点ピンはありません。
                </p>
                <button
                  type="button"
                  onClick={handleClearFilters}
                  className="inline-flex h-[26px] items-center gap-1 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <X className="h-3 w-3" />
                  <span>条件を解除</span>
                </button>
              </div>
            </div>
          )}

          {/* Viewport-anchored Empty Map Guidance Overlay (visible even on 390px) */}
          {mapView.pins.length === 0 && !placingLocationId && (
            <div
              data-testid="world-map-empty-overlay"
              className="pointer-events-auto absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)]/65 p-4 text-center backdrop-blur-[1px]"
            >
              <div className="w-full max-w-md space-y-1.5 rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 shadow-md">
                <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
                  {isCommercialMode
                    ? "撮影場所をロケ地図へ配置できます（任意）"
                    : "舞台地図は必要な作品だけで使えます"}
                </h2>
                <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  地図を使わない作品でも既存の設定や編集に支障はありません。場所設定をピン配置すると、地点クリックだけで説明・背景見本・登場カット一覧をそのままたどれます。
                </p>
                <div className="flex flex-wrap justify-center gap-1.5 pt-2">
                  {mapView.unpinnedLocationEntries.length > 0 ? (
                    <button
                      type="button"
                      data-testid="world-map-quick-place-first-btn"
                      onClick={() => {
                        const first = mapView.unpinnedLocationEntries[0];
                        if (first) handleQuickPlaceLocation(first.entryId, 0);
                      }}
                      className="inline-flex h-[26px] items-center gap-1 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <MapPin className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                      <span className="max-w-[220px] truncate">
                        「{mapView.unpinnedLocationEntries[0]?.title}」を地図へ配置
                      </span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        data-testid="world-map-demo-worldbuilding-btn"
                        onClick={() => handleRunDemo("worldbuilding")}
                        className="inline-flex h-[26px] items-center gap-1 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                        <span>物語・舞台地図サンプル</span>
                      </button>
                      <button
                        type="button"
                        data-testid="world-map-demo-commercial-btn"
                        onClick={() => handleRunDemo("commercial")}
                        className="inline-flex h-[26px] items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Compass className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                        <span>広告ロケ地図サンプル</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Bottom/Right Location Pin Inspector */}
        <aside
          data-testid="world-map-inspector"
          aria-label="地点ピンの説明・背景見本・登場カット"
          className="flex max-h-[54%] min-h-[180px] w-full shrink-0 flex-col overflow-hidden border-t border-[var(--border-default)] bg-[var(--bg-panel)] md:max-h-none md:min-h-0 md:w-[340px] md:border-t-0 md:border-l xl:w-[376px]"
        >
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
            {/* Export & JSON Layout Share Drawer */}
            {exchangeOpen && (
              <div
                data-testid="world-map-exchange-drawer"
                className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 text-[10px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="font-semibold text-[var(--text-primary)]">
                    ロケ・舞台一覧の書き出しと共有
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      data-testid="world-map-export-md-btn"
                      onClick={() => handleGenerateExport("markdown")}
                      className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-medium ${
                        exportFormat === "markdown" && exportOutputText
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      Markdown
                    </button>
                    <button
                      type="button"
                      data-testid="world-map-export-csv-btn"
                      onClick={() => handleGenerateExport("csv")}
                      className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-medium ${
                        exportFormat === "csv" && exportOutputText
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      CSV
                    </button>
                    <button
                      type="button"
                      data-testid="world-map-export-json-btn"
                      onClick={() => handleGenerateExport("json")}
                      className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-medium ${
                        exportFormat === "json" && exportOutputText
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      JSON
                    </button>
                    <button
                      type="button"
                      disabled={!exportOutputText}
                      data-testid="world-map-copy-export-btn"
                      onClick={() => {
                        void handleCopyExport();
                      }}
                      className={`inline-flex items-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
                    >
                      {copiedExport ? (
                        <>
                          <Check className="h-2.5 w-2.5 shrink-0" />
                          <span>複製済み</span>
                        </>
                      ) : (
                        <span>複製</span>
                      )}
                    </button>
                  </div>
                </div>

                {exportOutputText && (
                  <textarea
                    readOnly
                    rows={4}
                    value={exportOutputText}
                    data-testid="world-map-export-textarea"
                    aria-label="書き出した一覧データ"
                    className="font-timecode w-full resize-y rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none"
                  />
                )}

                <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <label
                      htmlFor="world-map-import-policy-select"
                      className="text-[10px] font-medium text-[var(--text-secondary)]"
                    >
                      重複時の扱い
                    </label>
                    <select
                      id="world-map-import-policy-select"
                      value={importPolicy}
                      data-testid="world-map-import-policy-select"
                      onChange={(e) => setImportPolicy(e.target.value as WorldStageMapImportPolicy)}
                      className="max-w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-0.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
                    >
                      <option value="skip">既存ピンを維持（スキップ）</option>
                      <option value="overwrite">座標・色・メモを上書き</option>
                      <option value="unpinned_only">未配置地点のみ追加</option>
                    </select>
                  </div>
                  <textarea
                    rows={3}
                    value={importJsonText}
                    data-testid="world-map-import-textarea"
                    placeholder="受け取った共有データ（JSON）を貼り付け"
                    aria-label="取り込む地図配置データ"
                    aria-invalid={Boolean(fieldErrors.importJson) || undefined}
                    aria-describedby={fieldErrors.importJson ? FEEDBACK_ELEMENT_ID : undefined}
                    onChange={(e) => {
                      setImportJsonText(e.target.value);
                      if (fieldErrors.importJson) {
                        clearFieldErrorAndFeedback("importJson");
                      }
                    }}
                    className={`font-timecode w-full resize-y rounded-[3px] border bg-[var(--bg-canvas)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] ${
                      fieldErrors.importJson
                        ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                        : "border-[var(--border-subtle)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                  <button
                    type="button"
                    data-testid="world-map-import-json-btn"
                    onClick={handleImportLayout}
                    className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-3 w-3 shrink-0" />
                    <span>地図配置を取り込む</span>
                  </button>
                </div>
              </div>
            )}

            {/* Unpinned Location Tray */}
            {mapView.unpinnedLocationEntries.length > 0 && (
              <div className="space-y-1.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--text-primary)]">
                  <span>
                    未配置の{isCommercialMode ? "撮影場所" : "場所設定"}（
                    {mapView.unpinnedLocationEntries.length} 件）
                  </span>
                </div>
                <div className="space-y-1">
                  {mapView.unpinnedLocationEntries.map((loc, idx) => (
                    <div
                      key={unpinnedKeys[idx]}
                      className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1"
                    >
                      <span className="min-w-0 truncate text-[11px] font-medium text-[var(--text-primary)]">
                        {loc.title}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          data-testid={`world-map-place-mode-${loc.entryId}`}
                          onClick={() => setPlacingLocationId(loc.entryId)}
                          className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                        >
                          位置を選んで配置
                        </button>
                        <button
                          type="button"
                          data-testid={`world-map-quick-place-${loc.entryId}`}
                          onClick={() => handleQuickPlaceLocation(loc.entryId, idx)}
                          className="rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          配置
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Selected Pin Full SSOT Detail */}
            {selectedPin ? (
              <div data-testid="world-map-pin-inspector" className="space-y-3">
                {/* 1. Location Setting Explanation (SSOT from #507 WorldBibleEntry) */}
                <div className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <span className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-emerald-fg)]">
                        <MapPin className="h-2.5 w-2.5" />
                        <span>{isCommercialMode ? "撮影場所" : "場所・舞台"}</span>
                      </span>
                      <h3
                        data-testid="world-map-selected-pin-title"
                        className="truncate text-[14px] font-bold text-[var(--text-primary)]"
                      >
                        {selectedPin.locationEntry.title}
                      </h3>
                      {selectedPin.locationEntry.disambiguationTag && (
                        <p className="text-[10px] text-[var(--text-secondary)]">
                          {selectedPin.locationEntry.disambiguationTag}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label="地図からこの地点ピンを外す"
                      onClick={() =>
                        runStoreSafely("地点ピンの削除", () =>
                          worldGraphMapActions.removePin(selectedPin.pin.pinId),
                        )
                      }
                      className="rounded-[3px] border border-[var(--border-default)] p-1 text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {selectedPin.locationEntry.summary ? (
                    <p
                      data-testid="world-map-selected-pin-summary"
                      className="text-[11px] leading-relaxed text-[var(--text-secondary)]"
                    >
                      {selectedPin.locationEntry.summary}
                    </p>
                  ) : (
                    <p className="text-[11px] text-[var(--text-muted)]">
                      場所の要約はまだ記入されていません。
                    </p>
                  )}

                  {selectedPin.locationEntry.rules.length > 0 && (
                    <ul className="space-y-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 text-[11px] text-[var(--text-primary)]">
                      {selectedPin.locationEntry.rules.map((rule, idx) => (
                        <li key={selectedRuleKeys[idx]} className="flex items-start gap-1.5">
                          <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]" />
                          <span>{rule}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {/* Map Pin Memo (draft-backed) + Color Swatches */}
                  <div className="space-y-1.5 pt-1">
                    <label className="block space-y-1 text-[10px] text-[var(--text-secondary)]">
                      <span>地図上の地理・移動メモ</span>
                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          data-testid="world-map-pin-note-input"
                          aria-invalid={Boolean(fieldErrors.regionNote) || undefined}
                          aria-describedby={
                            fieldErrors.regionNote ? FEEDBACK_ELEMENT_ID : undefined
                          }
                          value={regionNoteDraft}
                          onChange={(e) => handleRegionNoteChange(e.target.value)}
                          onBlur={() => commitRegionNote(false)}
                          onKeyDown={(e) => {
                            if (isImeComposingKeyEvent(e) || e.repeat) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitRegionNote(true);
                            }
                          }}
                          placeholder="例: 北門から徒歩8分 / スタジオAから車で25分"
                          className={`h-[26px] min-w-0 flex-1 rounded-[4px] border bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:outline-none ${
                            fieldErrors.regionNote
                              ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                              : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                          }`}
                        />
                        <button
                          type="button"
                          data-testid="world-map-pin-note-save-btn"
                          onClick={() => commitRegionNote(true)}
                          className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                        >
                          <Save className="h-3 w-3 shrink-0" />
                          <span>保存</span>
                        </button>
                      </div>
                    </label>
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] text-[var(--text-secondary)]">ピン色:</span>
                      <div className="flex items-center gap-1">
                        {PIN_COLORS.map((colorKey) => {
                          const meta = WORLD_MAP_PIN_COLOR_META[colorKey];
                          const active = selectedPin.pin.color === colorKey;
                          return (
                            <button
                              key={colorKey}
                              type="button"
                              aria-label={`ピン色を${meta.labelJa}に変更`}
                              aria-pressed={active}
                              onClick={() =>
                                runStoreSafely("ピン色の変更", () =>
                                  worldGraphMapActions.placePin({
                                    pinId: selectedPin.pin.pinId,
                                    locationEntryId: selectedPin.pin.locationEntryId,
                                    xPercent: selectedPin.pin.xPercent,
                                    yPercent: selectedPin.pin.yPercent,
                                    color: colorKey,
                                    regionNote: selectedPin.pin.regionNote,
                                  }),
                                )
                              }
                              style={{ backgroundColor: meta.hex }}
                              className={`h-4 w-4 rounded-full border-2 border-[var(--bg-surface)] transition-transform ${
                                active
                                  ? "scale-110 ring-2 ring-[var(--accent-focus)]"
                                  : "hover:scale-105"
                              }`}
                            />
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* Direct Jumps to Article & Graph */}
                  <div className="grid grid-cols-2 gap-1.5 pt-1">
                    <button
                      type="button"
                      data-testid="world-map-jump-article-btn"
                      onClick={() => onJumpToArticle(selectedPin.locationEntry.entryId)}
                      className="inline-flex h-[26px] items-center justify-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <BookOpen className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                      <span>場所の設定を開く</span>
                    </button>
                    <button
                      type="button"
                      data-testid="world-map-jump-graph-btn"
                      onClick={() => onJumpToGraphNode(selectedPin.locationEntry.entryId)}
                      className="inline-flex h-[26px] items-center justify-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Network className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                      <span>相関図で見る</span>
                    </button>
                  </div>
                </div>

                {/* 2. Linked Background Samples (#507 Shared Asset Library SSOT) */}
                <div
                  data-testid="world-map-pin-samples"
                  className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                      <ImageIcon className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                      <span>紐づく背景見本</span>
                    </span>
                    <span className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                      {selectedPin.linkedSamples.length} 件
                    </span>
                  </div>

                  {selectedPin.linkedSamples.length === 0 ? (
                    <p className="text-[11px] text-[var(--text-secondary)]">
                      この場所へ紐づく背景見本はまだありません。「場所の設定を開く」から共有ライブラリーの見本を紐づけられます。
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {selectedPin.linkedSamples.map((sample, idx) => {
                        const resolvedAsset = sample.asset;
                        return (
                          <div
                            key={selectedSampleKeys[idx]}
                            className="flex items-center gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
                          >
                            <MapSampleThumb
                              asset={resolvedAsset}
                              alt={resolvedAsset?.title ?? sample.ref.capturedTitle}
                              resolveAssetThumbUrl={resolveAssetThumbUrl}
                            />
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                                {resolvedAsset ? resolvedAsset.title : sample.ref.capturedTitle}
                              </p>
                              <p className="truncate text-[10px] text-[var(--text-secondary)]">
                                {sample.ref.roleLabel}
                                {sample.ref.note ? ` · ${sample.ref.note}` : ""}
                              </p>
                              {sample.status === "missing" && (
                                <p className="text-[10px] font-medium text-[var(--tone-amber-fg)]">
                                  共有ライブラリーで見本が未検出です
                                </p>
                              )}
                            </div>
                            {resolvedAsset && (
                              <button
                                type="button"
                                data-testid={`world-map-open-sample-${resolvedAsset.id}`}
                                onClick={() => onOpenLibraryAsset(resolvedAsset.id)}
                                className="inline-flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                              >
                                <span>見本</span>
                                <ExternalLink className="h-2.5 w-2.5" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 3. Appearing Cuts & Scenes (#508 Shot Casting SSOT) */}
                <div
                  data-testid="world-map-pin-cuts"
                  className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                      <Clapperboard className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                      <span>この場所が登場するカット一覧</span>
                    </span>
                    <span className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                      {selectedPin.appearingCuts.length} カット
                    </span>
                  </div>

                  {selectedPin.appearingScenes.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {selectedPin.appearingScenes.map((scene, idx) => (
                        <button
                          key={selectedSceneKeys[idx]}
                          type="button"
                          data-testid={`world-map-jump-scene-${scene.sceneId}`}
                          onClick={() => onJumpToCastingScene(scene.sceneId)}
                          className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-purple-fg)] hover:bg-[var(--tone-purple-bg-hover)]"
                        >
                          <span>場面: {scene.sceneTitle}</span>
                          <ExternalLink className="h-2.5 w-2.5" />
                        </button>
                      ))}
                    </div>
                  )}

                  {selectedPin.appearingCuts.length === 0 ? (
                    <p className="text-[11px] text-[var(--text-secondary)]">
                      まだこの場所が割り当てられたカットはありません。「場面割り当て」タブで場所を指定するとここへ自動連携されます。
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {selectedPin.appearingCuts.map((cut, cutIdx) => {
                        const memberKeys = buildOccurrenceKeys(
                          cut.castMembers.map((m) => m.entryId),
                        );
                        return (
                          <button
                            key={selectedCutKeys[cutIdx]}
                            type="button"
                            data-testid={`world-map-jump-cut-${cut.clipId}`}
                            onClick={() => onJumpToCastingCut(cut.clipId, cut.sceneId)}
                            className="w-full space-y-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 text-left transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                                <Film className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                                <span className="truncate">{cut.clipName}</span>
                              </span>
                              <span className="inline-flex shrink-0 items-center gap-1 text-[10px] font-medium text-[var(--accent-focus)]">
                                <span>カットを開く</span>
                                <ExternalLink className="h-2.5 w-2.5" />
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                              {cut.sceneTitle && <span>場面: {cut.sceneTitle}</span>}
                              {cut.timeOfDay && <span>· {cut.timeOfDay}</span>}
                              {cut.weather && <span>· {cut.weather}</span>}
                              {cut.sourceLevel && (
                                <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px]">
                                  {CASTING_SCOPE_META[cut.sourceLevel].shortLabelJa}指定
                                </span>
                              )}
                            </div>
                            {cut.castMembers.length > 0 && (
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {cut.castMembers.map((member, mIdx) => (
                                  <span
                                    key={memberKeys[mIdx]}
                                    className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)]"
                                  >
                                    {member.displayTitle}
                                    {member.costumeOrColor ? `（${member.costumeOrColor}）` : ""}
                                  </span>
                                ))}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="rounded-[6px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-center text-[11px] text-[var(--text-secondary)]">
                地図上の地点ピンを選択すると、場所の説明・背景見本・登場カット一覧をここへ表示します。
              </div>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}
