import {
  AlertTriangle,
  BookOpen,
  CalendarClock,
  Clapperboard,
  Download,
  GitBranch,
  GitPullRequest,
  Library,
  Map as MapIcon,
  Network,
  Plus,
  Redo2,
  ShieldCheck,
  Undo2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AssetLibraryEntryDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import { buildAssetThumbnailDataUri } from "../library/assetLibraryClient";
import { assetLibraryActions, useAssetLibraryState } from "../library/assetLibraryStore";
import { BibleSyncPanel } from "./BibleSyncPanel";
import { BibleVersionPanel } from "./BibleVersionPanel";
import { getAdoptionsForEntry, getEntryRevisions } from "./bibleVersionEngine";
import { bibleVersionActions, useBibleVersionState } from "./bibleVersionStore";
import { ShotCastingBoard } from "./ShotCastingBoard";
import { StoryConsistencyPanel } from "./StoryConsistencyPanel";
import { StoryTimelinePanel } from "./StoryTimelinePanel";
import { extractTimelineCuts } from "./shotCastingEngine";
import {
  shotCastingActions,
  useShotCastingState,
  type WorldBibleWorkspaceTab,
} from "./shotCastingStore";
import { getScopedConsistencyDrafts, runStoryConsistencyCheck } from "./storyConsistencyEngine";
import { storyConsistencyActions, useStoryConsistencyState } from "./storyConsistencyStore";
import {
  getScopedStoryEvents,
  getScopedTemporalFacts,
  type StoryPointPhase,
} from "./storyTimelineEngine";
import { storyTimelineActions, useStoryTimelineState } from "./storyTimelineStore";
import { WorldBibleEditor } from "./WorldBibleEditor";
import { WorldBibleExchangeModal } from "./WorldBibleExchangeModal";
import { WorldBibleSidebar } from "./WorldBibleSidebar";
import { WorldGraphPanel } from "./WorldGraphPanel";
import { WorldStageMapPanel } from "./WorldStageMapPanel";
import {
  collectWorldBibleTags,
  countMissingSamplesForEntry,
  countWorldBibleEntriesByKind,
  detectDuplicateBibleEntryTitles,
  filterWorldBibleEntries,
  isEntryVisibleInContext,
  WORLD_BIBLE_KIND_META,
  type WorldBibleContext,
  type WorldBibleEntryKind,
} from "./worldBibleEngine";
import { useWorldBibleState, worldBibleActions } from "./worldBibleStore";
import { useWorldGraphMapState, worldGraphMapActions } from "./worldGraphMapStore";

export interface WorldBibleWorkspaceProps {
  context: WorldBibleContext;
  timeline?: TimelineSnapshotDto_Serialize | null;
  initialTab?: WorldBibleWorkspaceTab;
  onOpenAssetLibrary?: (assetId?: string | null) => void;
  className?: string;
}

export function WorldBibleWorkspace({
  context,
  timeline = null,
  initialTab,
  onOpenAssetLibrary,
  className = "",
}: WorldBibleWorkspaceProps) {
  const bibleState = useWorldBibleState();
  const castingState = useShotCastingState();
  const versionState = useBibleVersionState();
  const graphMapState = useWorldGraphMapState();
  const storyTimelineState = useStoryTimelineState();
  const consistencyState = useStoryConsistencyState();
  const libraryState = useAssetLibraryState();

  const {
    projectId,
    projectTitle,
    seriesId,
    seriesTitle,
    sharedScopeId,
    episodeId,
    episodeTitle,
    episodeNumber,
  } = context;

  useEffect(() => {
    const syncedContext: WorldBibleContext = {
      projectId,
      projectTitle,
      seriesId,
      seriesTitle,
      sharedScopeId,
      episodeId,
      episodeTitle,
      episodeNumber,
    };
    worldBibleActions.syncContext(syncedContext);
    shotCastingActions.syncContext(syncedContext);
    bibleVersionActions.syncContext(syncedContext);
    worldGraphMapActions.syncContext(syncedContext);
    storyTimelineActions.syncContext(syncedContext);
    storyConsistencyActions.syncContext(syncedContext);
  }, [
    episodeId,
    episodeNumber,
    episodeTitle,
    projectId,
    projectTitle,
    seriesId,
    seriesTitle,
    sharedScopeId,
  ]);

  useEffect(() => {
    if (initialTab) {
      shotCastingActions.setActiveTab(initialTab);
    }
  }, [initialTab]);

  useEffect(() => {
    if (!libraryState.initialized && !libraryState.loading) {
      void assetLibraryActions.loadEntries();
    }
  }, [libraryState.initialized, libraryState.loading]);

  const effectiveContext: WorldBibleContext = useMemo(
    () => ({
      ...(bibleState.initialized ? bibleState.context : context),
      episodeId: context.episodeId ?? castingState.context.episodeId ?? null,
      episodeTitle: context.episodeTitle ?? castingState.context.episodeTitle ?? null,
      episodeNumber: context.episodeNumber ?? castingState.context.episodeNumber ?? null,
    }),
    [bibleState.context, bibleState.initialized, castingState.context, context],
  );

  const [tabOverride, setTabOverride] = useState<WorldBibleWorkspaceTab | null>(initialTab ?? null);
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const activeTab: WorldBibleWorkspaceTab = tabOverride ?? castingState.activeTab;

  const handleSwitchTab = useCallback((tab: WorldBibleWorkspaceTab) => {
    setTabOverride(null);
    shotCastingActions.setActiveTab(tab);
  }, []);

  const canUndo =
    activeTab === "casting"
      ? castingState.past.length > 0
      : activeTab === "timeline"
        ? storyTimelineState.past.length > 0
        : activeTab === "consistency"
          ? consistencyState.past.length > 0
          : activeTab === "graph" || activeTab === "map"
            ? graphMapState.past.length > 0
            : activeTab === "articles"
              ? bibleState.past.length > 0
              : false;
  const canRedo =
    activeTab === "casting"
      ? castingState.future.length > 0
      : activeTab === "timeline"
        ? storyTimelineState.future.length > 0
        : activeTab === "consistency"
          ? consistencyState.future.length > 0
          : activeTab === "graph" || activeTab === "map"
            ? graphMapState.future.length > 0
            : activeTab === "articles"
              ? bibleState.future.length > 0
              : false;
  const activeStatusMessage =
    activeTab === "casting"
      ? castingState.statusMessage
      : activeTab === "timeline"
        ? storyTimelineState.statusMessage
        : activeTab === "consistency"
          ? consistencyState.statusMessage
          : activeTab === "versions"
            ? versionState.statusMessage
            : activeTab === "graph" || activeTab === "map"
              ? graphMapState.statusMessage
              : bibleState.statusMessage;
  const castingLayerCount = Object.keys(castingState.document.layers).length;
  const totalRevisionCount = useMemo(
    () =>
      Object.values(versionState.document.revisionsByEntry).reduce(
        (sum, list) => sum + list.length,
        0,
      ),
    [versionState.document.revisionsByEntry],
  );

  const allVisibleEntries = useMemo(
    () => bibleState.entries.filter((entry) => isEntryVisibleInContext(entry, effectiveContext)),
    [bibleState.entries, effectiveContext],
  );

  const kindCounts = useMemo(
    () => countWorldBibleEntriesByKind(allVisibleEntries),
    [allVisibleEntries],
  );

  const duplicateTitleKeys = useMemo(
    () => detectDuplicateBibleEntryTitles(allVisibleEntries),
    [allVisibleEntries],
  );

  const missingEntryCount = useMemo(
    () =>
      allVisibleEntries.filter(
        (entry) => countMissingSamplesForEntry(entry, libraryState.entries) > 0,
      ).length,
    [allVisibleEntries, libraryState.entries],
  );

  const totalLinkedSamples = useMemo(
    () => allVisibleEntries.reduce((acc, entry) => acc + entry.linkedSamples.length, 0),
    [allVisibleEntries],
  );

  const availableTags = useMemo(
    () => collectWorldBibleTags(allVisibleEntries),
    [allVisibleEntries],
  );

  const filteredEntries = useMemo(
    () =>
      filterWorldBibleEntries(bibleState.entries, {
        context: effectiveContext,
        scopeFilter: bibleState.scopeFilter,
        kindFilter: bibleState.kindFilter,
        tagFilter: bibleState.tagFilter,
        searchText: bibleState.searchText,
        onlyWithMissingSamples: bibleState.onlyWithMissingSamples,
        libraryEntries: libraryState.entries,
      }),
    [
      bibleState.entries,
      bibleState.kindFilter,
      bibleState.onlyWithMissingSamples,
      bibleState.scopeFilter,
      bibleState.searchText,
      bibleState.tagFilter,
      effectiveContext,
      libraryState.entries,
    ],
  );

  const selectedEntry = useMemo(() => {
    if (bibleState.selectedEntryId) {
      const exact = allVisibleEntries.find((e) => e.entryId === bibleState.selectedEntryId);
      if (exact) return exact;
    }
    return filteredEntries[0] ?? allVisibleEntries[0] ?? null;
  }, [allVisibleEntries, bibleState.selectedEntryId, filteredEntries]);

  const sameTitleEntries = useMemo(() => {
    if (!selectedEntry) return [];
    const key = selectedEntry.title.trim().toLowerCase();
    if (!key) return [];
    return allVisibleEntries.filter((e) => e.title.trim().toLowerCase() === key);
  }, [allVisibleEntries, selectedEntry]);

  const versionBadgeByEntryId = useMemo(() => {
    const map: Record<string, { latestLabel: string; pinnedCount: number }> = {};
    for (const entry of allVisibleEntries) {
      const revs = getEntryRevisions(versionState.document, entry.entryId);
      const adoptions = getAdoptionsForEntry(versionState.document, entry.entryId);
      if (revs.length > 0 || adoptions.length > 0) {
        map[entry.entryId] = {
          latestLabel: revs[revs.length - 1]?.label ?? "v1",
          pinnedCount: adoptions.filter((a) => a.pinned).length,
        };
      }
    }
    return map;
  }, [allVisibleEntries, versionState.document]);

  const selectedEntryVersionSummary = useMemo(() => {
    if (!selectedEntry) return undefined;
    const revs = getEntryRevisions(versionState.document, selectedEntry.entryId);
    const adoptions = getAdoptionsForEntry(versionState.document, selectedEntry.entryId);
    return {
      latestLabel: revs[revs.length - 1]?.label ?? "v1",
      revisionCount: Math.max(1, revs.length),
      adoptionCount: adoptions.length,
      pinnedCount: adoptions.filter((a) => a.pinned).length,
    };
  }, [selectedEntry, versionState.document]);

  const resolveAssetThumbUrl = useCallback((asset: AssetLibraryEntryDto_Serialize): string => {
    if (asset.thumbnailUri) return asset.thumbnailUri;
    try {
      const url = assetLibraryActions.getClient().resolveThumbnailUrl(asset);
      if (url) return url;
    } catch {
      // Fall back to deterministic studio SVG
    }
    return buildAssetThumbnailDataUri(asset);
  }, []);

  const handleCreateEntry = useCallback((kind: WorldBibleEntryKind) => {
    const meta = WORLD_BIBLE_KIND_META[kind];
    worldBibleActions.addEntry({
      kind,
      title: `新しい${meta.shortLabelJa}`,
      summary: "",
      rules: [],
      details: "",
    });
  }, []);

  const visibleEntryIds = useMemo(
    () => new Set(allVisibleEntries.map((entry) => entry.entryId)),
    [allVisibleEntries],
  );

  const visibleRelationCount = useMemo(
    () =>
      graphMapState.document.relations.filter(
        (rel) => visibleEntryIds.has(rel.sourceEntryId) && visibleEntryIds.has(rel.targetEntryId),
      ).length,
    [graphMapState.document.relations, visibleEntryIds],
  );

  const visiblePinCount = useMemo(
    () =>
      graphMapState.document.pins.filter((pin) => visibleEntryIds.has(pin.locationEntryId)).length,
    [graphMapState.document.pins, visibleEntryIds],
  );

  const scopedStoryEvents = useMemo(
    () => getScopedStoryEvents(storyTimelineState.document, storyTimelineState.scopeKey),
    [storyTimelineState.document, storyTimelineState.scopeKey],
  );

  const scopedStoryFacts = useMemo(
    () => getScopedTemporalFacts(storyTimelineState.document, storyTimelineState.scopeKey),
    [storyTimelineState.document, storyTimelineState.scopeKey],
  );

  const consistencyBadgeCount = useMemo(() => {
    const drafts = getScopedConsistencyDrafts(consistencyState.document, consistencyState.scopeKey);
    if (drafts.length === 0) return 0;
    const cuts = extractTimelineCuts(
      timeline,
      castingState.document.manualCuts,
      effectiveContext.projectId,
    );
    const result = runStoryConsistencyCheck({
      document: consistencyState.document,
      scopeKey: consistencyState.scopeKey,
      context: effectiveContext,
      visibleEntries: allVisibleEntries,
      castingDoc: castingState.document,
      versionDoc: versionState.document,
      timelineDoc: storyTimelineState.document,
      timelineCuts: cuts,
    });
    return result.contradictionSuspects.length;
  }, [
    allVisibleEntries,
    castingState.document,
    consistencyState.document,
    consistencyState.scopeKey,
    effectiveContext,
    storyTimelineState.document,
    timeline,
    versionState.document,
  ]);

  const selectedEntryTimelineSummary = useMemo(() => {
    if (!selectedEntry) return undefined;
    const eventCount = scopedStoryEvents.filter(
      (ev) =>
        ev.involvedEntryIds.includes(selectedEntry.entryId) ||
        ev.locationEntryId === selectedEntry.entryId,
    ).length;
    const factCount = scopedStoryFacts.filter(
      (fact) =>
        fact.subjectEntryId === selectedEntry.entryId ||
        fact.relatedEntryId === selectedEntry.entryId,
    ).length;
    if (eventCount === 0 && factCount === 0) return undefined;
    return { eventCount, factCount };
  }, [scopedStoryEvents, scopedStoryFacts, selectedEntry]);

  const selectedEntryGraphMapSummary = useMemo(() => {
    if (!selectedEntry) return undefined;
    const relationCount = graphMapState.document.relations.filter(
      (rel) =>
        rel.sourceEntryId === selectedEntry.entryId ||
        rel.targetEntryId === selectedEntry.entryId ||
        rel.evidenceEntryId === selectedEntry.entryId,
    ).length;
    const affiliationCount = graphMapState.document.affiliations.filter(
      (aff) =>
        aff.memberEntryId === selectedEntry.entryId || aff.groupEntryId === selectedEntry.entryId,
    ).length;
    const mapPin =
      graphMapState.document.pins.find((pin) => pin.locationEntryId === selectedEntry.entryId) ??
      null;
    if (relationCount === 0 && affiliationCount === 0 && !mapPin) return undefined;
    return {
      relationCount,
      affiliationCount,
      isPinnedOnMap: mapPin !== null,
    };
  }, [graphMapState.document, selectedEntry]);

  const handleOpenLibraryAsset = useCallback(
    (assetId: string) => {
      assetLibraryActions.selectEntry(assetId);
      onOpenAssetLibrary?.(assetId);
    },
    [onOpenAssetLibrary],
  );

  const handleJumpToArticle = useCallback(
    (entryId: string) => {
      if (!entryId) return;
      worldBibleActions.selectEntry(entryId);
      handleSwitchTab("articles");
    },
    [handleSwitchTab],
  );

  const handleJumpToGraphNode = useCallback(
    (entryId: string) => {
      if (!entryId) return;
      worldGraphMapActions.selectNode(entryId);
      handleSwitchTab("graph");
    },
    [handleSwitchTab],
  );

  const handleJumpToMapLocation = useCallback(
    (locationEntryId: string) => {
      if (!locationEntryId) return;
      const pin = graphMapState.document.pins.find((p) => p.locationEntryId === locationEntryId);
      if (pin) {
        worldGraphMapActions.selectPin(pin.pinId);
      }
      handleSwitchTab("map");
    },
    [graphMapState.document.pins, handleSwitchTab],
  );

  const handleJumpToCastingCut = useCallback(
    (clipId: string, sceneId: string | null) => {
      if (!clipId) return;
      shotCastingActions.selectScope("cut", { sceneId, clipId });
      handleSwitchTab("casting");
    },
    [handleSwitchTab],
  );

  const handleJumpToCastingScene = useCallback(
    (sceneId: string) => {
      if (!sceneId) return;
      shotCastingActions.selectScope("scene", { sceneId });
      handleSwitchTab("casting");
    },
    [handleSwitchTab],
  );

  const handleJumpToVersionEntry = useCallback(
    (entryId: string | null) => {
      if (entryId) {
        worldBibleActions.selectEntry(entryId);
      }
      handleSwitchTab("versions");
    },
    [handleSwitchTab],
  );

  const handleJumpToTimelineEvent = useCallback(
    (eventId: string | null, phase: StoryPointPhase | null, clipId: string | null) => {
      if (eventId) {
        storyTimelineActions.selectEvent(eventId, phase ?? "at");
      }
      if (clipId) {
        storyTimelineActions.selectCut(clipId);
      }
      handleSwitchTab("timeline");
    },
    [handleSwitchTab],
  );

  return (
    <div
      data-testid="world-bible-studio-workspace"
      className={`flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] ${className}`}
    >
      {/* Top Action Bar */}
      <div className="flex h-[36px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex shrink-0 items-center gap-1.5 font-semibold text-[var(--text-primary)]">
            <BookOpen
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
              strokeWidth={1.7}
            />
            <span>設定資料</span>
          </div>
          <span className="h-3.5 w-[1px] shrink-0 bg-[var(--border-default)]" />

          {/* Mode Switcher Tabs: 一覧 / 相関図 / 舞台地図 / 場面割り当て / 版管理 */}
          <div
            role="tablist"
            aria-label="設定資料の作業モード"
            className="flex shrink-0 items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5 text-[10px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "articles"}
              data-testid="world-bible-tab-articles"
              onClick={() => handleSwitchTab("articles")}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] px-2 py-0.5 font-semibold transition-colors ${
                activeTab === "articles"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <BookOpen className="h-3 w-3" />
              <span>一覧</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "graph"}
              data-testid="world-bible-tab-graph"
              onClick={() => handleSwitchTab("graph")}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] px-2 py-0.5 font-semibold transition-colors ${
                activeTab === "graph"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Network className="h-3 w-3" />
              <span>相関図</span>
              {visibleRelationCount > 0 && (
                <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {visibleRelationCount}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "map"}
              data-testid="world-bible-tab-map"
              onClick={() => handleSwitchTab("map")}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] px-2 py-0.5 font-semibold transition-colors ${
                activeTab === "map"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <MapIcon className="h-3 w-3" />
              <span>舞台地図</span>
              {visiblePinCount > 0 && (
                <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {visiblePinCount}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "timeline"}
              data-testid="world-bible-tab-timeline"
              onClick={() => handleSwitchTab("timeline")}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] px-2 py-0.5 font-semibold transition-colors ${
                activeTab === "timeline"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <CalendarClock className="h-3 w-3" />
              <span>年表・時系列</span>
              {scopedStoryEvents.length > 0 && (
                <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {scopedStoryEvents.length}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "casting"}
              data-testid="world-bible-tab-casting"
              onClick={() => handleSwitchTab("casting")}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] px-2 py-0.5 font-semibold transition-colors ${
                activeTab === "casting"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Clapperboard className="h-3 w-3" />
              <span>場面割り当て</span>
              {castingLayerCount > 0 && (
                <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {castingLayerCount}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "versions"}
              data-testid="world-bible-tab-versions"
              onClick={() => handleSwitchTab("versions")}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] px-2 py-0.5 font-semibold transition-colors ${
                activeTab === "versions"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <GitBranch className="h-3 w-3" />
              <span>版管理</span>
              {totalRevisionCount > 0 && (
                <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {totalRevisionCount}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "consistency"}
              data-testid="world-bible-tab-consistency"
              onClick={() => handleSwitchTab("consistency")}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] px-2 py-0.5 font-semibold transition-colors ${
                activeTab === "consistency"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <ShieldCheck className="h-3 w-3" />
              <span>整合性検査</span>
              {consistencyBadgeCount > 0 && (
                <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1 text-[10px] font-bold tabular-nums text-[var(--btn-danger-fg)]">
                  {consistencyBadgeCount}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "sync"}
              data-testid="world-bible-tab-sync"
              onClick={() => handleSwitchTab("sync")}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[2px] px-2 py-0.5 font-semibold transition-colors ${
                activeTab === "sync"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <GitPullRequest className="h-3 w-3" />
              <span>外部連携</span>
            </button>
          </div>

          <span
            data-testid="world-bible-summary-badge"
            className="hidden shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] tabular-nums text-[var(--text-primary)] xl:inline"
          >
            設定 {allVisibleEntries.length} 件 · 見本リンク {totalLinkedSamples} 件
          </span>
          {activeTab === "articles" && missingEntryCount > 0 && (
            <span
              data-testid="world-bible-header-missing-badge"
              className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--tone-amber-fg)]"
            >
              <AlertTriangle className="h-3 w-3" />
              <span>見本未検出 {missingEntryCount} 件</span>
            </span>
          )}
          <span
            data-testid="world-bible-status-message"
            className="hidden min-w-0 truncate text-[10px] text-[var(--text-secondary)] 2xl:inline"
          >
            {activeStatusMessage}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              data-testid="world-bible-undo-btn"
              disabled={!canUndo}
              onClick={() =>
                activeTab === "casting"
                  ? shotCastingActions.undo()
                  : activeTab === "timeline"
                    ? storyTimelineActions.undo()
                    : activeTab === "consistency"
                      ? storyConsistencyActions.undo()
                      : activeTab === "graph" || activeTab === "map"
                        ? worldGraphMapActions.undo()
                        : worldBibleActions.undo()
              }
              title="変更を元に戻す"
              aria-label="設定資料を元に戻す"
              className="flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="world-bible-redo-btn"
              disabled={!canRedo}
              onClick={() =>
                activeTab === "casting"
                  ? shotCastingActions.redo()
                  : activeTab === "timeline"
                    ? storyTimelineActions.redo()
                    : activeTab === "consistency"
                      ? storyConsistencyActions.redo()
                      : activeTab === "graph" || activeTab === "map"
                        ? worldGraphMapActions.redo()
                        : worldBibleActions.redo()
              }
              title="変更をやり直す"
              aria-label="設定資料をやり直す"
              className="flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
          </div>

          {activeTab === "articles" && (
            <>
              <button
                type="button"
                data-testid="world-bible-exchange-btn"
                onClick={() => setExchangeOpen(true)}
                className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>入出力</span>
              </button>
              <button
                type="button"
                data-testid="world-bible-toolbar-add-btn"
                onClick={() =>
                  handleCreateEntry(
                    bibleState.kindFilter !== "all" ? bibleState.kindFilter : "character",
                  )
                }
                className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>設定を追加</span>
              </button>
            </>
          )}

          {onOpenAssetLibrary && (
            <button
              type="button"
              data-testid="world-bible-open-library-btn"
              onClick={() => onOpenAssetLibrary(null)}
              className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Library className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>共有ライブラリーを開く</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Content: Articles (#507) | Graph (#511) | Stage Map (#511) | Casting (#508) | Versions (#509) */}
      {activeTab === "graph" ? (
        <WorldGraphPanel
          context={effectiveContext}
          visibleEntries={allVisibleEntries}
          libraryEntries={libraryState.entries}
          castingDocument={castingState.document}
          timeline={timeline}
          onJumpToArticle={handleJumpToArticle}
          onJumpToMapLocation={handleJumpToMapLocation}
          onJumpToCastingCut={handleJumpToCastingCut}
          onCreateEntry={handleCreateEntry}
        />
      ) : activeTab === "map" ? (
        <WorldStageMapPanel
          context={effectiveContext}
          visibleEntries={allVisibleEntries}
          libraryEntries={libraryState.entries}
          castingDocument={castingState.document}
          timeline={timeline}
          resolveAssetThumbUrl={resolveAssetThumbUrl}
          onOpenLibraryAsset={handleOpenLibraryAsset}
          onJumpToArticle={handleJumpToArticle}
          onJumpToGraphNode={handleJumpToGraphNode}
          onJumpToCastingCut={handleJumpToCastingCut}
          onJumpToCastingScene={handleJumpToCastingScene}
          onCreateEntry={handleCreateEntry}
        />
      ) : activeTab === "timeline" ? (
        <StoryTimelinePanel
          context={effectiveContext}
          visibleEntries={allVisibleEntries}
          castingDocument={castingState.document}
          versionDocument={versionState.document}
          timeline={timeline}
          onJumpToArticle={handleJumpToArticle}
          onJumpToCastingCut={handleJumpToCastingCut}
          onJumpToVersions={() => handleSwitchTab("versions")}
        />
      ) : activeTab === "casting" ? (
        <ShotCastingBoard
          context={effectiveContext}
          bibleEntries={allVisibleEntries}
          timeline={timeline}
        />
      ) : activeTab === "consistency" ? (
        <StoryConsistencyPanel
          context={effectiveContext}
          visibleEntries={allVisibleEntries}
          castingDocument={castingState.document}
          versionDocument={versionState.document}
          timelineDocument={storyTimelineState.document}
          timeline={timeline}
          onJumpToArticle={handleJumpToArticle}
          onJumpToCastingCut={handleJumpToCastingCut}
          onJumpToVersion={handleJumpToVersionEntry}
          onJumpToTimelineEvent={handleJumpToTimelineEvent}
        />
      ) : activeTab === "sync" ? (
        <BibleSyncPanel
          context={effectiveContext}
          allEntries={bibleState.entries}
          versionDocument={versionState.document}
          onApplyEntryUpdate={(entryId, patch) => {
            worldBibleActions.updateEntry(
              entryId,
              {
                ...(patch.title !== undefined ? { title: patch.title } : {}),
                ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
                ...(patch.details !== undefined ? { details: patch.details } : {}),
                ...(patch.rules !== undefined ? { rules: [...patch.rules] } : {}),
              },
              "外部連携提案の反映",
            );
          }}
          onJumpToArticle={handleJumpToArticle}
        />
      ) : activeTab === "versions" ? (
        <BibleVersionPanel
          context={effectiveContext}
          entries={allVisibleEntries}
          selectedEntry={selectedEntry}
          libraryEntries={libraryState.entries}
          timeline={timeline}
          resolveAssetThumbUrl={resolveAssetThumbUrl}
          onSelectEntry={(id) => worldBibleActions.selectEntry(id)}
        />
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <WorldBibleSidebar
            context={effectiveContext}
            allVisibleEntries={allVisibleEntries}
            filteredEntries={filteredEntries}
            selectedEntryId={selectedEntry?.entryId ?? null}
            duplicateTitleKeys={duplicateTitleKeys}
            kindCounts={kindCounts}
            missingEntryCount={missingEntryCount}
            scopeFilter={bibleState.scopeFilter}
            kindFilter={bibleState.kindFilter}
            tagFilter={bibleState.tagFilter}
            availableTags={availableTags}
            selectedEntryIds={bibleState.selectedEntryIds}
            searchText={bibleState.searchText}
            onlyWithMissingSamples={bibleState.onlyWithMissingSamples}
            libraryEntries={libraryState.entries}
            versionBadgeByEntryId={versionBadgeByEntryId}
            onSelectEntry={(id) => worldBibleActions.selectEntry(id)}
            onChangeScopeFilter={(scope) => worldBibleActions.setScopeFilter(scope)}
            onChangeKindFilter={(kind) => worldBibleActions.setKindFilter(kind)}
            onChangeTagFilter={(tag) => worldBibleActions.setTagFilter(tag)}
            onToggleEntrySelection={(id) => worldBibleActions.toggleEntrySelection(id)}
            onSelectAllVisible={(ids) => worldBibleActions.selectAllEntries(ids)}
            onClearSelection={() => worldBibleActions.clearEntrySelection()}
            onBulkSetScope={(ids, scope) => worldBibleActions.bulkSetScope(ids, scope)}
            onBulkAddTag={(ids, tag) => worldBibleActions.bulkAddTag(ids, tag)}
            onBulkRemoveTag={(ids, tag) => worldBibleActions.bulkRemoveTag(ids, tag)}
            onBulkDuplicate={(ids) => worldBibleActions.bulkDuplicateEntries(ids)}
            onBulkRemove={(ids) => worldBibleActions.bulkRemoveEntries(ids)}
            onChangeSearchText={(text) => worldBibleActions.setSearchText(text)}
            onToggleOnlyMissing={() =>
              worldBibleActions.setOnlyWithMissingSamples(!bibleState.onlyWithMissingSamples)
            }
            onClearFilters={() => worldBibleActions.clearFilters()}
            onCreateEntry={handleCreateEntry}
            onLoadStarterEntries={() => worldBibleActions.loadStarterEntriesForCurrentContext()}
          />

          <WorldBibleEditor
            entry={selectedEntry}
            context={effectiveContext}
            isDuplicateTitle={
              selectedEntry
                ? duplicateTitleKeys.has(selectedEntry.title.trim().toLowerCase())
                : false
            }
            sameTitleEntries={sameTitleEntries}
            libraryEntries={libraryState.entries}
            resolveAssetThumbUrl={resolveAssetThumbUrl}
            versionSummary={selectedEntryVersionSummary}
            onOpenVersionsTab={() => handleSwitchTab("versions")}
            graphMapSummary={selectedEntryGraphMapSummary}
            onOpenGraphTab={
              selectedEntry ? () => handleJumpToGraphNode(selectedEntry.entryId) : undefined
            }
            onOpenMapTab={
              selectedEntry?.kind === "location"
                ? () => handleJumpToMapLocation(selectedEntry.entryId)
                : undefined
            }
            storyTimelineSummary={selectedEntryTimelineSummary}
            onOpenTimelineTab={() => handleSwitchTab("timeline")}
            onUpdateEntry={(entryId, patch, label) =>
              worldBibleActions.updateEntry(entryId, patch, label)
            }
            onRemoveEntry={(entryId) => worldBibleActions.removeEntry(entryId)}
            onSelectEntry={(entryId) => worldBibleActions.selectEntry(entryId)}
            onLinkSample={(entryId, asset, roleLabel, note) =>
              worldBibleActions.linkSample(entryId, { asset, roleLabel, note })
            }
            onUpdateSampleMeta={(entryId, assetId, patch) =>
              worldBibleActions.updateSampleMeta(entryId, assetId, patch)
            }
            onUnlinkSample={(entryId, assetId) => worldBibleActions.unlinkSample(entryId, assetId)}
            onRebindSample={(entryId, oldAssetId, newAsset) =>
              worldBibleActions.rebindSample(entryId, oldAssetId, newAsset)
            }
            onOpenLibraryAsset={handleOpenLibraryAsset}
            onCreateEntry={handleCreateEntry}
          />
        </div>
      )}

      <WorldBibleExchangeModal
        open={exchangeOpen}
        allEntries={allVisibleEntries}
        filteredEntries={filteredEntries}
        documentTitle={
          effectiveContext.seriesTitle || effectiveContext.projectTitle || "設定資料仕様書"
        }
        onClose={() => setExchangeOpen(false)}
        onImportJson={(rawJson, policy) => worldBibleActions.importEntriesFromJson(rawJson, policy)}
      />
    </div>
  );
}
