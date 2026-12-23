import {
  AlertTriangle,
  ArrowDownUp,
  Box,
  CheckSquare,
  Eye,
  Film,
  FolderArchive,
  GripVertical,
  Image as ImageIcon,
  Layers,
  ListPlus,
  Music,
  Plus,
  Search,
  Sparkles,
  Square,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  type MouseEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BUILTIN_TRANSITION_PRESETS,
  isSvgVectorPath,
  type MediaAssetKind,
  type MediaPoolItem,
} from "../../app/studioTypes";
import { formatRulerLabel } from "../../app/timecode";
import { isImeComposingKeyEvent } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import { mediaAssetMetaActions, parseTagsInput, useMediaAssetMetaMap } from "./mediaAssetMetaStore";
import {
  ASSET_COLOR_LABELS,
  type AssetColorLabel,
  type AssetSortDirection,
  type AssetSortKey,
  computeAssetUsageCounts,
  computeSmartBinCounts,
  DEFAULT_MEDIA_ASSET_METADATA,
  filterAndSortMediaAssets,
  getAssetColorLabelDefinition,
  isMissingMediaAsset,
  isModel3DAsset,
  SMART_BIN_DEFINITIONS,
  type SmartBinId,
  sortMediaAssetsDeterministic,
  toMissingAssetIdSet,
} from "./mediaPoolSmartBins";
import { multicamStoreActions } from "./multicamStore";
import { PortableAssetsModal } from "./PortableAssetsModal";
import { usePortableAssetsState } from "./portableAssetsStore";
import { mapLegacyKindToTransitionStyle } from "./proEditsStore";
import { isPlayableSourceMediaItem } from "./SourceMonitorPanel";
import { sourceMonitorStoreActions, useSourceMonitorStore } from "./sourceMonitorStore";
import {
  clearActiveTimelineDragSession,
  hasOsFileDragType,
  writeMediaAssetDragPayload,
  writePresetDragPayload,
} from "./timelineDirectDnd";

export type MediaPoolTabId = SmartBinId | "transition";

export interface MediaPoolProps {
  studio: StudioStateController;
  missingAssetIds?: ReadonlySet<string> | readonly string[];
  initialSmartBin?: MediaPoolTabId;
  initialQuery?: string;
  initialColorFilter?: AssetColorLabel | "all";
  initialSortBy?: AssetSortKey;
  initialSortDir?: AssetSortDirection;
  initialExpandedMetaAssetId?: string | null;
}

export type MediaPoolSortKey = AssetSortKey;
export type MediaPoolSortDirection = AssetSortDirection;

const MEDIA_KIND_BADGE_META: Record<MediaAssetKind, { label: string; className: string }> = {
  video: {
    label: "動画",
    className:
      "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]",
  },
  photo: {
    label: "写真",
    className:
      "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]",
  },
  composite: {
    label: "合成",
    className:
      "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg-strong)] text-[var(--tone-purple-fg)]",
  },
  audio: {
    label: "音声",
    className:
      "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
  },
  model3d: {
    label: "3D",
    className:
      "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
  },
  transition: {
    label: "切替",
    className:
      "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]",
  },
};

const SORT_OPTIONS: readonly { id: MediaPoolSortKey; label: string }[] = [
  { id: "name", label: "名前" },
  { id: "duration", label: "長さ" },
  { id: "resolution", label: "解像度" },
  { id: "kind", label: "種別" },
  { id: "usage", label: "使用回数" },
];

const FILTER_COLOR_OPTIONS = ASSET_COLOR_LABELS.filter((entry) => entry.id !== "none");

export function sortMediaPoolItems(
  items: readonly MediaPoolItem[],
  sortBy: MediaPoolSortKey,
  direction: MediaPoolSortDirection = "asc",
  usageCounts: Readonly<Record<string, number>> = {},
): MediaPoolItem[] {
  return sortMediaAssetsDeterministic(items, sortBy, direction, usageCounts);
}

function resolveDisplayKind(item: MediaPoolItem): MediaAssetKind {
  if (isModel3DAsset(item)) return "model3d";
  return item.kind;
}

function AssetIcon({ kind }: { kind: MediaAssetKind }) {
  switch (kind) {
    case "composite":
      return <Layers className="h-3.5 w-3.5 text-[#ab87e3]" strokeWidth={1.6} />;
    case "photo":
      return <ImageIcon className="h-3.5 w-3.5 text-[#ab87e3]" strokeWidth={1.6} />;
    case "video":
      return <Film className="h-3.5 w-3.5 text-[#63a8eb]" strokeWidth={1.6} />;
    case "audio":
      return <Music className="h-3.5 w-3.5 text-[#59bf8f]" strokeWidth={1.6} />;
    case "model3d":
      return <Box className="h-3.5 w-3.5 text-[#f59e0b]" strokeWidth={1.6} />;
    case "transition":
      return <Sparkles className="h-3.5 w-3.5 text-[#4b8df8]" strokeWidth={1.6} />;
  }
}

function AssetThumbnail({
  item,
  displayKind,
  isTauri,
  isMissing,
}: {
  item: MediaPoolItem;
  displayKind: MediaAssetKind;
  isTauri: boolean;
  isMissing: boolean;
}) {
  const [imgError, setImgError] = useState(false);

  if (displayKind === "audio" && item.waveformPeaks && item.waveformPeaks.length > 0) {
    const sampled: { id: string; peak: number }[] = [];
    for (let offset = 0; offset < item.waveformPeaks.length && sampled.length < 16; offset += 4) {
      sampled.push({ id: `${item.id}-wf-${offset}`, peak: item.waveformPeaks[offset] });
    }
    return (
      <div className="relative flex h-8 w-11 shrink-0 items-end gap-[1px] overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[#141a18] px-1 py-1">
        {sampled.map((bar) => (
          <span
            key={bar.id}
            style={{
              height: `${Math.max(16, Math.round(bar.peak * 100))}%`,
              backgroundColor: item.accentHex,
            }}
            className="flex-1 rounded-[0.5px] opacity-85"
          />
        ))}
        {isMissing && (
          <span className="absolute right-0.5 top-0.5 rounded-[2px] bg-[#141518]/90 p-[1px] text-[#fca5a5]">
            <AlertTriangle className="h-2.5 w-2.5" />
          </span>
        )}
      </div>
    );
  }

  const thumbSrc = item.previewDataUrl ?? (isTauri ? item.thumbnailUri : undefined);
  if (thumbSrc && !imgError && displayKind !== "transition" && displayKind !== "model3d") {
    return (
      <div className="relative h-8 w-11 shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
        <img
          src={thumbSrc}
          alt={item.name}
          onError={() => setImgError(true)}
          className="h-full w-full object-cover"
        />
        {isMissing && (
          <span className="absolute right-0.5 top-0.5 rounded-[2px] bg-[#141518]/90 p-[1px] text-[#fca5a5]">
            <AlertTriangle className="h-2.5 w-2.5" />
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      className={`relative flex h-8 w-11 shrink-0 items-center justify-center rounded-[2px] border bg-[var(--bg-surface)] ${
        isMissing ? "border-[var(--status-danger)]/60" : "border-[var(--border-default)]"
      }`}
    >
      <AssetIcon kind={displayKind} />
      {isMissing && (
        <span className="absolute right-0.5 top-0.5 rounded-[2px] bg-[#141518]/90 p-[1px] text-[#fca5a5]">
          <AlertTriangle className="h-2.5 w-2.5" />
        </span>
      )}
    </div>
  );
}

export function MediaPool({
  studio,
  missingAssetIds,
  initialSmartBin = "all",
  initialQuery = "",
  initialColorFilter = "all",
  initialSortBy = "name",
  initialSortDir = "asc",
  initialExpandedMetaAssetId = null,
}: MediaPoolProps) {
  const [activeBin, setActiveBin] = useState<MediaPoolTabId>(initialSmartBin);
  const [query, setQuery] = useState(initialQuery);
  const [colorFilter, setColorFilter] = useState<AssetColorLabel | "all">(initialColorFilter);
  const [sortBy, setSortBy] = useState<MediaPoolSortKey>(initialSortBy);
  const [sortDir, setSortDir] = useState<MediaPoolSortDirection>(initialSortDir);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [expandedMetaAssetId, setExpandedMetaAssetId] = useState<string | null>(
    initialExpandedMetaAssetId,
  );
  const [dragOver, setDragOver] = useState(false);
  const [draggingAssetId, setDraggingAssetId] = useState<string | null>(null);
  const [collectModalOpen, setCollectModalOpen] = useState(false);
  const [tagsDraft, setTagsDraft] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [removingIds, setRemovingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const projectId = studio.project?.id ?? null;
  const projectIdRef = useRef<string | null>(projectId);
  projectIdRef.current = projectId;
  const prevProjectIdRef = useRef<string | null>(projectId);
  const removingIdsRef = useRef<Set<string>>(new Set());
  const batchBusyRef = useRef(false);
  const skipNextMetaBlurRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      skipNextMetaBlurRef.current = false;
      setSelectedIds([]);
      setExpandedMetaAssetId(null);
      setTagsDraft(null);
      setNoteDraft(null);
      setMediaError(null);
      setDragOver(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (!dragOver || typeof window === "undefined") return;
    const clearDrag = () => setDragOver(false);
    window.addEventListener("blur", clearDrag);
    window.addEventListener("dragend", clearDrag);
    window.addEventListener("drop", clearDrag);
    return () => {
      window.removeEventListener("blur", clearDrag);
      window.removeEventListener("dragend", clearDrag);
      window.removeEventListener("drop", clearDrag);
    };
  }, [dragOver]);

  const portableAssetsState = usePortableAssetsState();
  const activePortableMissingCount = portableAssetsState.missingItems.filter(
    (item) => item.relinkedTo === null,
  ).length;
  const metadataMap = useMediaAssetMetaMap();
  const sourceMonitorSnapshot = useSourceMonitorStore();
  const isTransitionTab = activeBin === "transition";

  const openInSourceMonitor = (item: MediaPoolItem) => {
    if (!isPlayableSourceMediaItem(item)) return;
    multicamStoreActions.setViewMode(
      "program",
      studio.project?.id,
      studio.mediaAssets,
      studio.project?.name,
    );
    sourceMonitorStoreActions.loadAsset({
      assetId: item.id,
      assetName: item.name,
      kind: item.kind,
      sourcePath: item.sourcePath,
      durationMs: item.durationMs,
      switchDisplayMode: "auto",
      preferDualView: studio.viewportWidth >= 1600,
    });
  };

  const missingSet = useMemo(() => toMissingAssetIdSet(missingAssetIds), [missingAssetIds]);

  const usageCounts = useMemo(
    () => computeAssetUsageCounts(studio.mediaPool, studio.timeline?.tracks),
    [studio.mediaPool, studio.timeline?.tracks],
  );

  const smartBinCounts = useMemo(
    () => computeSmartBinCounts(studio.mediaPool, usageCounts, missingSet),
    [studio.mediaPool, usageCounts, missingSet],
  );

  const activeSelectionIds = useMemo(
    () => selectedIds.filter((id) => studio.mediaPool.some((item) => item.id === id)),
    [selectedIds, studio.mediaPool],
  );

  const filtered = useMemo(() => {
    if (isTransitionTab) {
      const normalizedQuery = query.trim().toLowerCase();
      const matched = BUILTIN_TRANSITION_PRESETS.filter(
        (item) => normalizedQuery === "" || item.name.toLowerCase().includes(normalizedQuery),
      );
      return sortMediaAssetsDeterministic(matched, sortBy, sortDir, usageCounts);
    }

    return filterAndSortMediaAssets(
      studio.mediaPool,
      {
        smartBin: activeBin,
        keyword: query,
        colorLabel: colorFilter,
        sortBy,
        sortDirection: sortDir,
      },
      metadataMap,
      usageCounts,
      missingSet,
    );
  }, [
    activeBin,
    colorFilter,
    isTransitionTab,
    metadataMap,
    missingSet,
    query,
    sortBy,
    sortDir,
    studio.mediaPool,
    usageCounts,
  ]);

  const widthClass =
    studio.density === "desktop"
      ? "w-[272px]"
      : studio.density === "laptop"
        ? "w-[252px]"
        : "w-[248px]";

  const triggerAddMedia = () => {
    if (studio.clientMode === "tauri") {
      void studio.addMediaAssetsViaDialog();
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files && event.target.files.length > 0) {
      void studio.addMediaAssetsFromFiles(event.target.files);
    }
    event.target.value = "";
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    if (!hasOsFileDragType(event.dataTransfer)) {
      return;
    }
    event.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    const related = event.relatedTarget as Node | null;
    if (related && event.currentTarget.contains(related)) {
      return;
    }
    setDragOver(false);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    if (!hasOsFileDragType(event.dataTransfer)) {
      return;
    }
    event.preventDefault();
    setDragOver(false);
    if (event.dataTransfer.files && event.dataTransfer.files.length > 0) {
      void studio.addMediaAssetsFromFiles(event.dataTransfer.files);
    }
  };

  const handleAssetCardDragStart = (
    event: DragEvent<HTMLElement>,
    item: MediaPoolItem,
    displayKind: MediaAssetKind,
  ) => {
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")
    ) {
      event.preventDefault();
      return;
    }
    setDraggingAssetId(item.id);
    if (isTransitionTab || item.kind === "transition") {
      const legacyKind = item.transitionKind ?? "cross_dissolve";
      writePresetDragPayload(event.dataTransfer, {
        presetId: item.id,
        category: "transition",
        name: item.name,
        transitionStyle: mapLegacyKindToTransitionStyle(legacyKind),
        transitionKind: legacyKind,
        durationMs: item.durationMs,
      });
    } else {
      writeMediaAssetDragPayload(event.dataTransfer, {
        assetId: item.id,
        kind: displayKind,
        name: item.name,
        durationMs: item.durationMs,
        sourcePath: item.sourcePath,
      });
    }
  };

  const handleAssetCardDragEnd = () => {
    setDraggingAssetId(null);
    clearActiveTimelineDragSession();
  };

  const toggleItemSelection = (id: string, event?: MouseEvent) => {
    setSelectedIds((prev) => {
      const exists = prev.includes(id);
      if (event && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        return exists && prev.length === 1 ? [] : [id];
      }
      return exists ? prev.filter((item) => item !== id) : [...prev, id];
    });
  };

  const toggleCheckboxSelection = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSelectAllFiltered = () => {
    if (isTransitionTab) return;
    const allIds = filtered.map((item) => item.id);
    if (activeSelectionIds.length === allIds.length && allIds.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(allIds);
    }
  };

  const closeMetaEditor = (discard: boolean) => {
    if (discard) {
      skipNextMetaBlurRef.current = true;
    }
    setTagsDraft(null);
    setNoteDraft(null);
    setExpandedMetaAssetId(null);
  };

  const handleToggleMetaEditor = (itemId: string) => {
    skipNextMetaBlurRef.current = false;
    setTagsDraft(null);
    setNoteDraft(null);
    setExpandedMetaAssetId((prev) => (prev === itemId ? null : itemId));
  };

  const handleRemoveAsset = async (assetId: string) => {
    if (removingIdsRef.current.has(assetId)) return;
    const originProjectId = projectIdRef.current;
    removingIdsRef.current.add(assetId);
    setRemovingIds(new Set(removingIdsRef.current));
    setMediaError(null);
    try {
      await studio.removeMediaAsset(assetId);
      if (projectIdRef.current !== originProjectId) return;
      mediaAssetMetaActions.clearAssetMeta(assetId);
      if (mountedRef.current) {
        setSelectedIds((prev) => prev.filter((id) => id !== assetId));
        setExpandedMetaAssetId((prev) => (prev === assetId ? null : prev));
      }
    } catch (err) {
      if (projectIdRef.current === originProjectId && mountedRef.current) {
        setMediaError(err instanceof Error ? err.message : "素材の削除に失敗しました。");
      }
    } finally {
      removingIdsRef.current.delete(assetId);
      if (mountedRef.current) {
        setRemovingIds(new Set(removingIdsRef.current));
      }
    }
  };

  const handleAddSingleToTimeline = async (item: MediaPoolItem) => {
    if (batchBusyRef.current) return;
    const originProjectId = projectIdRef.current;
    batchBusyRef.current = true;
    setBatchBusy(true);
    setMediaError(null);
    try {
      await studio.addMediaItemToTimeline(item, "append");
    } catch (err) {
      if (projectIdRef.current === originProjectId && mountedRef.current) {
        setMediaError(err instanceof Error ? err.message : "タイムラインへの追加に失敗しました。");
      }
    } finally {
      batchBusyRef.current = false;
      if (mountedRef.current) {
        setBatchBusy(false);
      }
    }
  };

  const handleBatchAppend = async (mode: "append" | "overlay") => {
    if (batchBusyRef.current || batchTargetIds.length === 0) return;
    const originProjectId = projectIdRef.current;
    batchBusyRef.current = true;
    setBatchBusy(true);
    setMediaError(null);
    try {
      await studio.appendMediaClipsToTimeline(batchTargetIds, mode);
    } catch (err) {
      if (projectIdRef.current === originProjectId && mountedRef.current) {
        setMediaError(
          err instanceof Error ? err.message : "タイムラインへの一括追加に失敗しました。",
        );
      }
    } finally {
      batchBusyRef.current = false;
      if (mountedRef.current) {
        setBatchBusy(false);
      }
    }
  };

  const batchTargetIds =
    activeSelectionIds.length > 0 ? activeSelectionIds : filtered.map((item) => item.id);

  return (
    <aside
      aria-label="メディアプール"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`flex ${widthClass} shrink-0 flex-col overflow-hidden border-r border-[var(--border-default)] bg-[var(--bg-panel)] ${
        dragOver ? "ring-1 ring-inset ring-[var(--accent-focus)]" : ""
      }`}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,video/*,audio/*,.svg,.psd,.obj,.glb,.gltf,.stl"
        className="hidden"
        onChange={handleFileInputChange}
      />

      {/* Panel Header */}
      <div className="flex h-[28px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)]">
            メディアプール
          </span>
          <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
            {studio.mediaPool.length} 件
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setCollectModalOpen(true)}
            title="素材収集・不足確認"
            aria-label="素材収集・不足確認"
            data-testid="media-pool-collect-btn"
            className={`flex h-[20px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
              activePortableMissingCount > 0
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <FolderArchive className="h-3 w-3 shrink-0" />
            <span>収集</span>
            {activePortableMissingCount > 0 && (
              <span className="tabular-nums font-semibold">{activePortableMissingCount}</span>
            )}
          </button>
          <button
            type="button"
            onClick={triggerAddMedia}
            title="写真・動画・音声・PSD・3D を追加"
            aria-label="メディアを追加"
            className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
          >
            <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>追加</span>
          </button>
        </div>
      </div>

      {/* DaVinci Resolve Smart Bins Bar + Transitions Tab (flex-wrap pills: zero ellipsis clipping) */}
      <div
        data-testid="media-smart-bins"
        className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px]"
      >
        {SMART_BIN_DEFINITIONS.map((bin) => {
          const active = activeBin === bin.id;
          const count = smartBinCounts[bin.id];
          const isMissingAlert = bin.id === "missing" && count > 0;
          return (
            <button
              key={bin.id}
              type="button"
              data-testid={`media-smart-bin-${bin.id}`}
              aria-pressed={active}
              title={bin.title}
              onClick={() => setActiveBin(bin.id)}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] px-1.5 py-0.5 font-medium transition-colors ${
                active
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]/60"
                  : isMissingAlert
                    ? "text-[var(--btn-danger-fg)] hover:bg-[var(--bg-hover)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span className="whitespace-nowrap">{bin.label}</span>
              <span
                data-testid={`media-smart-bin-count-${bin.id}`}
                className={`shrink-0 rounded-[2px] px-1 text-[10px] tabular-nums ${
                  active
                    ? "bg-[var(--bg-canvas)]/70 text-[var(--text-primary)]"
                    : isMissingAlert
                      ? "bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "bg-[var(--bg-surface)] text-[var(--text-muted)]"
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
        <button
          type="button"
          data-testid="media-smart-bin-transition"
          aria-pressed={isTransitionTab}
          title="トランジション（切替効果）"
          onClick={() => setActiveBin("transition")}
          className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] px-1.5 py-0.5 font-medium transition-colors ${
            isTransitionTab
              ? "bg-[var(--bg-active)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]/60"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <span className="whitespace-nowrap">切替効果</span>
          <span className="shrink-0 rounded-[2px] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-muted)] tabular-nums">
            {BUILTIN_TRANSITION_PRESETS.length}
          </span>
        </button>
      </div>

      {/* Compact Search + Sort Row & Slim Color Label Filter */}
      <div className="shrink-0 space-y-1 border-b border-[var(--border-subtle)] px-1.5 py-1">
        <div data-testid="media-pool-sort-bar" className="flex items-center gap-1 text-[10px]">
          <div className="flex h-[22px] min-w-0 flex-1 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5">
            <Search className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            <input
              type="text"
              data-testid="media-pool-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) return;
                if (e.key === "Escape") {
                  if (e.repeat) {
                    if (query.length > 0) {
                      e.preventDefault();
                      e.stopPropagation();
                    }
                    return;
                  }
                  if (query.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    setQuery("");
                  }
                }
              }}
              placeholder={isTransitionTab ? "切替を検索" : "名前・タグ・メモ検索"}
              aria-label="メディアプール検索"
              className="min-w-0 flex-1 bg-transparent text-[10px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none"
            />
            {query.length > 0 && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="検索をクリア"
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <select
            data-testid="media-sort-select"
            aria-label="メディアプール並び替え"
            title="並び替え基準"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as MediaPoolSortKey)}
            className="h-[22px] w-[62px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id} data-testid={`media-sort-${opt.id}`}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            data-testid="media-sort-dir-toggle"
            onClick={() => setSortDir((prev) => (prev === "asc" ? "desc" : "asc"))}
            title={sortDir === "asc" ? "昇順（クリックで降順）" : "降順（クリックで昇順）"}
            aria-label={sortDir === "asc" ? "昇順" : "降順"}
            className="flex h-[22px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <ArrowDownUp className="h-2.5 w-2.5" />
            <span>{sortDir === "asc" ? "昇" : "降"}</span>
          </button>
        </div>

        {/* Color Label Filter Dots */}
        {!isTransitionTab && (
          <div
            data-testid="media-color-filter-bar"
            className="flex items-center justify-between gap-1 px-0.5"
          >
            <span className="shrink-0 text-[10px] text-[var(--text-muted)]">色</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="media-color-filter-all"
                aria-pressed={colorFilter === "all"}
                title="すべての色ラベルを表示"
                onClick={() => setColorFilter("all")}
                className={`rounded-[2px] border px-1 py-[1px] text-[10px] leading-none transition-colors ${
                  colorFilter === "all"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                全
              </button>
              {FILTER_COLOR_OPTIONS.map((color) => {
                const active = colorFilter === color.id;
                return (
                  <button
                    key={color.id}
                    type="button"
                    data-testid={`media-color-filter-${color.id}`}
                    aria-label={`色ラベルで絞り込み: ${color.label}`}
                    aria-pressed={active}
                    title={`${color.label} で絞り込み`}
                    onClick={() => setColorFilter((prev) => (prev === color.id ? "all" : color.id))}
                    className={`h-3.5 w-3.5 rounded-full border transition-transform ${
                      active
                        ? "scale-110 border-[var(--text-primary)] ring-1 ring-[var(--accent-focus)]"
                        : "border-[var(--border-default)] hover:scale-110"
                    }`}
                    style={{ backgroundColor: color.hex }}
                  />
                );
              })}
            </div>
          </div>
        )}
      </div>

      {mediaError && (
        <div
          role="alert"
          data-testid="media-pool-error"
          className="shrink-0 border-b border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
        >
          {mediaError}
        </div>
      )}

      {/* Asset List or Clean Empty State */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!isTransitionTab && studio.mediaPool.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center p-4 text-center">
            <div className="flex w-full flex-col items-center rounded-[4px] border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)]/70 px-3 py-5">
              <Upload className="mb-2 h-5 w-5 text-[var(--text-muted)]" strokeWidth={1.5} />
              <p className="text-[11px] font-medium text-[var(--text-primary)]">
                メディアはまだありません
              </p>
              <p className="mt-1 text-[10px] leading-relaxed text-[var(--text-muted)]">
                写真・動画・音声・PSD・3D
                をここへドラッグ＆ドロップするか、ボタンから追加してください。
              </p>
              <button
                type="button"
                data-testid="media-pool-empty-add-button"
                onClick={triggerAddMedia}
                className="mt-3 inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 py-1.5 text-center text-[11px] font-medium leading-none text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
              >
                <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                <span>メディアを追加</span>
              </button>
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="space-y-2 p-4 text-center text-[11px] text-[var(--text-muted)]">
            <p>該当する素材がありません</p>
            {(activeBin !== "all" || colorFilter !== "all" || query.trim() !== "") &&
              !isTransitionTab && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveBin("all");
                    setColorFilter("all");
                    setQuery("");
                  }}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  フィルタをリセット
                </button>
              )}
          </div>
        ) : (
          filtered.map((item: MediaPoolItem) => {
            const isSelected = !isTransitionTab && activeSelectionIds.includes(item.id);
            const displayKind = resolveDisplayKind(item);
            const usageCount = usageCounts[item.id] ?? 0;
            const isMissing = !isTransitionTab && isMissingMediaAsset(item, missingSet);
            const meta = metadataMap[item.id] ?? DEFAULT_MEDIA_ASSET_METADATA;
            const colorDef = getAssetColorLabelDefinition(meta.colorLabel);
            const isMetaExpanded = !isTransitionTab && expandedMetaAssetId === item.id;
            const canPreviewInSource = !isTransitionTab && isPlayableSourceMediaItem(item);
            const isLoadedInSource =
              canPreviewInSource && sourceMonitorSnapshot.source.assetId === item.id;

            const isDraggingThis = draggingAssetId === item.id;

            return (
              <article
                key={item.id}
                aria-label={item.name}
                draggable={true}
                data-testid={`media-asset-row-${item.id}`}
                data-draggable-kind={isTransitionTab ? "preset" : "media-asset"}
                data-source-loaded={isLoadedInSource ? "true" : "false"}
                onDragStart={(e) => handleAssetCardDragStart(e, item, displayKind)}
                onDragEnd={handleAssetCardDragEnd}
                className={`relative cursor-grab border-b border-[var(--border-subtle)] transition-colors active:cursor-grabbing ${
                  isDraggingThis
                    ? "bg-cyan-500/15 opacity-70 ring-1 ring-inset ring-cyan-400/80"
                    : isSelected
                      ? "bg-[var(--accent-tint)]"
                      : isLoadedInSource
                        ? "bg-cyan-500/10"
                        : "hover:bg-[var(--bg-hover)]"
                }`}
              >
                {meta.colorLabel !== "none" && !isTransitionTab && (
                  <span
                    data-testid={`media-color-strip-${item.id}`}
                    aria-hidden="true"
                    className="absolute bottom-0 left-0 top-0 w-[3px]"
                    style={{ backgroundColor: colorDef.hex }}
                  />
                )}

                <div className="group flex items-center gap-1.5 px-1.5 py-1.5 pl-1.5">
                  <span
                    aria-hidden="true"
                    title={
                      isTransitionTab
                        ? "クリップへドラッグ＆ドロップで適用"
                        : "タイムラインのトラックへドラッグ＆ドロップで配置"
                    }
                    className="flex shrink-0 items-center text-[var(--text-muted)]/55 transition-colors group-hover:text-[var(--tone-cyan-fg)]"
                  >
                    <GripVertical className="h-3 w-3" />
                  </span>
                  {!isTransitionTab && (
                    <button
                      type="button"
                      aria-label={`${item.name} を選択`}
                      aria-pressed={isSelected}
                      onClick={() => toggleCheckboxSelection(item.id)}
                      className="flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      {isSelected ? (
                        <CheckSquare className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                      ) : (
                        <Square className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      if (!isTransitionTab) toggleItemSelection(item.id, e);
                    }}
                    onDoubleClick={() => {
                      if (canPreviewInSource) openInSourceMonitor(item);
                    }}
                    title={
                      canPreviewInSource
                        ? `${item.name}（ダブルクリックでソースモニターへ読込）`
                        : item.name
                    }
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <AssetThumbnail
                      item={item}
                      displayKind={displayKind}
                      isTauri={studio.clientMode === "tauri"}
                      isMissing={isMissing}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span
                          data-testid={`media-kind-badge-${item.id}`}
                          className={`shrink-0 rounded-[2px] border px-1 py-[0.5px] text-[10px] font-semibold leading-tight ${MEDIA_KIND_BADGE_META[displayKind].className}`}
                        >
                          {MEDIA_KIND_BADGE_META[displayKind].label}
                        </span>
                        {displayKind === "photo" && isSvgVectorPath(item.sourcePath) && (
                          <span
                            data-testid={`media-svg-badge-${item.id}`}
                            title="SVG ベクター（拡大・縮小しても劣化せず非破壊再描画）"
                            className="shrink-0 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1 py-[0.5px] text-[10px] font-semibold leading-tight text-[var(--tone-cyan-fg)]"
                          >
                            SVG
                          </span>
                        )}
                        <span className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                          {item.name}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-[var(--text-muted)] tabular-nums">
                        <span>{formatRulerLabel(item.durationMs)}</span>
                        {item.resolution && (
                          <>
                            <span>·</span>
                            <span className="truncate">{item.resolution}</span>
                          </>
                        )}
                        {!isTransitionTab && (
                          <span
                            data-testid={`media-usage-badge-${item.id}`}
                            className={`rounded-[2px] border px-1 py-[0.5px] text-[10px] font-medium leading-tight ${
                              usageCount > 0
                                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                            }`}
                          >
                            {usageCount > 0 ? `使用中 ×${usageCount}` : "未使用"}
                          </span>
                        )}
                        {isMissing && (
                          <span
                            data-testid={`media-missing-badge-${item.id}`}
                            className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1 py-[0.5px] text-[10px] font-semibold leading-tight text-[var(--btn-danger-fg)]"
                          >
                            リンク切れ
                          </span>
                        )}
                      </div>

                      {!isTransitionTab && (meta.tags.length > 0 || meta.note.length > 0) && (
                        <div
                          data-testid={`media-meta-preview-${item.id}`}
                          className="mt-0.5 flex items-center gap-1 overflow-hidden text-[10px] text-[var(--text-secondary)]"
                        >
                          {meta.tags.slice(0, 2).map((tag) => (
                            <span
                              key={tag}
                              className="shrink-0 rounded-[2px] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]"
                            >
                              #{tag}
                            </span>
                          ))}
                          {meta.note && (
                            <span className="truncate text-[10px] text-[var(--text-muted)]">
                              {meta.note}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {canPreviewInSource && (
                      <button
                        type="button"
                        data-testid={`media-source-preview-${item.id}`}
                        aria-pressed={isLoadedInSource}
                        aria-label={`${item.name} をソースモニターで開く`}
                        title="ソースモニターで開いて IN/OUT 範囲を指定"
                        onClick={() => openInSourceMonitor(item)}
                        className={`flex h-6 w-5 items-center justify-center rounded-[2px] border transition-colors ${
                          isLoadedInSource
                            ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                            : "border-transparent text-[var(--text-secondary)] hover:border-[var(--tone-cyan-border)] hover:bg-[var(--bg-surface)] hover:text-[var(--tone-cyan-fg)]"
                        }`}
                      >
                        <Eye className="h-3 w-3" />
                      </button>
                    )}
                    {!isTransitionTab && (
                      <button
                        type="button"
                        data-testid={`media-meta-toggle-${item.id}`}
                        aria-expanded={isMetaExpanded}
                        aria-label={`${item.name} の色ラベルとメモを編集`}
                        title={
                          meta.colorLabel !== "none"
                            ? `色ラベル: ${colorDef.label}（クリックで編集）`
                            : "色ラベル・タグ・メモを編集"
                        }
                        onClick={() => handleToggleMetaEditor(item.id)}
                        className={`flex h-6 w-5 items-center justify-center rounded-[2px] border transition-colors ${
                          isMetaExpanded
                            ? "border-[var(--accent-focus)] bg-[var(--bg-active)]"
                            : "border-transparent hover:border-[var(--border-default)] hover:bg-[var(--bg-surface)]"
                        }`}
                      >
                        {meta.colorLabel !== "none" ? (
                          <span
                            className="h-2.5 w-2.5 rounded-full border border-[var(--text-primary)]/40"
                            style={{ backgroundColor: colorDef.hex }}
                          />
                        ) : (
                          <Tag className="h-3 w-3 text-[var(--text-muted)]" />
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={batchBusy}
                      onClick={() => void handleAddSingleToTimeline(item)}
                      title={
                        item.kind === "transition"
                          ? "選択クリップへトランジションを適用"
                          : "タイムライン末尾へ順番に追加（重なりなし）"
                      }
                      aria-label={`${item.name} をタイムラインへ追加`}
                      className="flex h-6 w-6 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                    {!isTransitionTab && (
                      <button
                        type="button"
                        disabled={removingIds.has(item.id)}
                        onClick={() => void handleRemoveAsset(item.id)}
                        title="メディアプールから削除"
                        aria-label={`${item.name} をメディアプールから削除`}
                        className="flex h-6 w-5 items-center justify-center rounded-[2px] text-[var(--text-muted)] opacity-0 hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] focus-visible:opacity-100 group-hover:opacity-100 max-sm:opacity-100 disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Inline Color Label + Tags + Note Editor */}
                {isMetaExpanded && (
                  <div
                    data-testid={`media-meta-editor-${item.id}`}
                    className="space-y-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-2.5 py-2 text-[10px]"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[10px] text-[var(--text-muted)]">色ラベル</span>
                      <div className="flex items-center gap-1">
                        {ASSET_COLOR_LABELS.map((choice) => {
                          const selected = meta.colorLabel === choice.id;
                          return (
                            <button
                              key={choice.id}
                              type="button"
                              data-testid={`media-color-pick-${item.id}-${choice.id}`}
                              aria-label={`${item.name} に色ラベル ${choice.label} を設定`}
                              aria-pressed={selected}
                              title={choice.label}
                              onClick={() =>
                                mediaAssetMetaActions.setAssetColorLabel(item.id, choice.id)
                              }
                              className={`flex h-4 w-4 items-center justify-center rounded-full border transition-transform ${
                                selected
                                  ? "scale-110 border-[var(--text-primary)] ring-1 ring-[var(--accent-focus)]"
                                  : "border-[var(--border-default)] hover:scale-110"
                              }`}
                              style={{
                                backgroundColor:
                                  choice.id === "none" ? "var(--bg-surface)" : choice.hex,
                              }}
                            >
                              {choice.id === "none" && (
                                <X className="h-2 w-2 text-[var(--text-muted)]" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="w-8 shrink-0 text-[10px] text-[var(--text-muted)]">
                        タグ
                      </span>
                      <input
                        type="text"
                        data-testid={`media-tags-input-${item.id}`}
                        aria-label={`${item.name} のタグ`}
                        value={tagsDraft ?? meta.tags.join(", ")}
                        placeholder="例: OP, インタビュー, B-roll"
                        onChange={(e) => setTagsDraft(e.target.value)}
                        onBlur={(e) => {
                          if (skipNextMetaBlurRef.current) {
                            skipNextMetaBlurRef.current = false;
                            return;
                          }
                          if (tagsDraft === null) return;
                          const nextTags = parseTagsInput(e.currentTarget.value);
                          setTagsDraft(null);
                          mediaAssetMetaActions.setAssetTags(item.id, nextTags);
                        }}
                        onKeyDown={(e) => {
                          if (isImeComposingKeyEvent(e)) return;
                          if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            if (e.repeat) return;
                            closeMetaEditor(true);
                          } else if (e.key === "Enter") {
                            if (e.repeat) {
                              e.preventDefault();
                              return;
                            }
                            e.preventDefault();
                            const nextTags = parseTagsInput(e.currentTarget.value);
                            setTagsDraft(null);
                            mediaAssetMetaActions.setAssetTags(item.id, nextTags);
                          }
                        }}
                        className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
                      />
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="w-8 shrink-0 text-[10px] text-[var(--text-muted)]">
                        メモ
                      </span>
                      <input
                        type="text"
                        data-testid={`media-note-input-${item.id}`}
                        aria-label={`${item.name} の検索メモ`}
                        value={noteDraft ?? meta.note}
                        placeholder="シーン用途・撮影メモ"
                        onChange={(e) => setNoteDraft(e.target.value)}
                        onBlur={(e) => {
                          if (skipNextMetaBlurRef.current) {
                            skipNextMetaBlurRef.current = false;
                            return;
                          }
                          if (noteDraft === null) return;
                          const nextNote = e.currentTarget.value;
                          setNoteDraft(null);
                          mediaAssetMetaActions.setAssetNote(item.id, nextNote);
                        }}
                        onKeyDown={(e) => {
                          if (isImeComposingKeyEvent(e)) return;
                          if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            if (e.repeat) return;
                            closeMetaEditor(true);
                          } else if (e.key === "Enter") {
                            if (e.repeat) {
                              e.preventDefault();
                              return;
                            }
                            e.preventDefault();
                            const nextNote = e.currentTarget.value;
                            setNoteDraft(null);
                            mediaAssetMetaActions.setAssetNote(item.id, nextNote);
                          }
                        }}
                        className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
                      />
                    </div>
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>

      {/* Compact Batch Timeline Placement Bar (preserves vertical height for asset list) */}
      {!isTransitionTab && studio.mediaPool.length > 0 && (
        <div className="shrink-0 space-y-1 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1.5">
          <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
            <span className="truncate tabular-nums">
              {activeSelectionIds.length > 0
                ? `${activeSelectionIds.length} 件選択中`
                : `表示中 ${filtered.length} 件`}
            </span>
            <button
              type="button"
              onClick={handleSelectAllFiltered}
              className="shrink-0 text-[var(--accent-focus)] hover:underline"
            >
              {activeSelectionIds.length === filtered.length && filtered.length > 0
                ? "選択解除"
                : "全選択"}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              disabled={batchBusy || batchTargetIds.length === 0}
              onClick={() => void handleBatchAppend("append")}
              title="タイムラインへ順番に追加（直列・重なりなし）"
              className="flex items-center justify-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              <ListPlus className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
              <span>順番に追加</span>
            </button>
            <button
              type="button"
              disabled={batchBusy || batchTargetIds.length === 0}
              onClick={() => void handleBatchAppend("overlay")}
              title="上位トラックへ重ねて追加（PiP/コラージュ）"
              className="flex items-center justify-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              <Layers className="h-3 w-3 shrink-0 text-[#ab87e3]" />
              <span>重ねて追加</span>
            </button>
          </div>
        </div>
      )}
      <PortableAssetsModal open={collectModalOpen} onClose={() => setCollectModalOpen(false)} />
    </aside>
  );
}
