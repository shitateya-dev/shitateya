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
  RefreshCw,
  ShieldCheck,
  Undo2,
  X,
} from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type {
  AssetLibraryEntryDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import { buildAssetThumbnailDataUri } from "../library/assetLibraryClient";
import {
  assetLibraryActions,
  getAssetLibraryState,
  useAssetLibraryState,
} from "../library/assetLibraryStore";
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

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const WORKSPACE_TAB_ORDER: readonly WorldBibleWorkspaceTab[] = [
  "articles",
  "graph",
  "map",
  "timeline",
  "casting",
  "versions",
  "consistency",
  "sync",
];

function formatWorkspaceError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === "string" && err.trim()) {
    return err.trim();
  }
  return fallback;
}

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

  const contextKey = `${projectId ?? ""}|${seriesId ?? ""}|${sharedScopeId ?? ""}|${episodeId ?? ""}`;
  const prevContextKeyRef = useRef<string>(contextKey);
  const contextGenRef = useRef(0);
  const mountedRef = useRef(true);
  const loadLockRef = useRef(false);
  const activeLoadGenRef = useRef<number | null>(null);
  const staleLoadSuppressedRef = useRef(false);
  const tabButtonRefs = useRef<Partial<Record<WorldBibleWorkspaceTab, HTMLButtonElement | null>>>(
    {},
  );

  const [tabOverride, setTabOverride] = useState<WorldBibleWorkspaceTab | null>(initialTab ?? null);
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [workspaceAlert, setWorkspaceAlert] = useState<{
    readonly message: string;
    readonly canRetryLibrary: boolean;
  } | null>(null);
  const [dismissedLibraryError, setDismissedLibraryError] = useState<string | null>(null);
  const [retryingLibrary, setRetryingLibrary] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadLockRef.current = false;
    };
  }, []);

  const runSafely = useCallback(<T,>(label: string, fn: () => T, fallback: T): T => {
    try {
      const result = fn();
      setWorkspaceAlert(null);
      return result;
    } catch (err) {
      setWorkspaceAlert({
        message: `${label}に失敗しました: ${formatWorkspaceError(err, "想定外のエラーが発生しました")}`,
        canRetryLibrary: false,
      });
      return fallback;
    }
  }, []);

  const runLibraryLoad = useCallback(async () => {
    if (loadLockRef.current) return;
    loadLockRef.current = true;
    const gen = contextGenRef.current;
    activeLoadGenRef.current = gen;
    staleLoadSuppressedRef.current = false;
    setDismissedLibraryError(null);
    setWorkspaceAlert(null);
    setRetryingLibrary(true);
    try {
      await assetLibraryActions.loadEntries();
      if (!mountedRef.current || gen !== contextGenRef.current) {
        return;
      }
      const latestError = getAssetLibraryState().error;
      if (latestError) {
        setWorkspaceAlert({
          message: `共有素材ライブラリーの読み込みに失敗しました: ${latestError}`,
          canRetryLibrary: true,
        });
      }
    } catch (err) {
      if (!mountedRef.current || gen !== contextGenRef.current) {
        return;
      }
      setWorkspaceAlert({
        message: `共有素材ライブラリーの読み込みに失敗しました: ${formatWorkspaceError(err, "通信または保存先を確認してください")}`,
        canRetryLibrary: true,
      });
    } finally {
      if (activeLoadGenRef.current === gen) {
        activeLoadGenRef.current = null;
        loadLockRef.current = false;
        if (mountedRef.current && gen === contextGenRef.current) {
          setRetryingLibrary(false);
        }
      }
    }
  }, []);

  useEffect(() => {
    if (prevContextKeyRef.current !== contextKey) {
      prevContextKeyRef.current = contextKey;
      contextGenRef.current += 1;
      setExchangeOpen(false);
      setWorkspaceAlert(null);
      setDismissedLibraryError(getAssetLibraryState().error ?? null);
      if (activeLoadGenRef.current !== null && activeLoadGenRef.current !== contextGenRef.current) {
        staleLoadSuppressedRef.current = true;
        loadLockRef.current = false;
        setRetryingLibrary(false);
      }
    }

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
    try {
      worldBibleActions.syncContext(syncedContext);
      shotCastingActions.syncContext(syncedContext);
      bibleVersionActions.syncContext(syncedContext);
      worldGraphMapActions.syncContext(syncedContext);
      storyTimelineActions.syncContext(syncedContext);
      storyConsistencyActions.syncContext(syncedContext);
    } catch (err) {
      setWorkspaceAlert({
        message: `設定資料の文脈同期に失敗しました: ${formatWorkspaceError(err, "想定外のエラーが発生しました")}`,
        canRetryLibrary: false,
      });
    }
  }, [
    contextKey,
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
      setTabOverride(null);
      shotCastingActions.setActiveTab(initialTab);
    }
  }, [initialTab]);

  useEffect(() => {
    if (!libraryState.initialized && !libraryState.loading && !loadLockRef.current) {
      void runLibraryLoad();
    }
  }, [libraryState.initialized, libraryState.loading, runLibraryLoad]);

  useEffect(() => {
    if (!exchangeOpen) return;
    return registerModalEscapeHandler(() => {
      setExchangeOpen(false);
    });
  }, [exchangeOpen]);

  const effectiveContext: WorldBibleContext = useMemo(
    () => ({
      ...(bibleState.initialized ? bibleState.context : context),
      episodeId: context.episodeId ?? castingState.context.episodeId ?? null,
      episodeTitle: context.episodeTitle ?? castingState.context.episodeTitle ?? null,
      episodeNumber: context.episodeNumber ?? castingState.context.episodeNumber ?? null,
    }),
    [bibleState.context, bibleState.initialized, castingState.context, context],
  );

  const activeTab: WorldBibleWorkspaceTab = tabOverride ?? castingState.activeTab;

  const handleSwitchTab = useCallback((tab: WorldBibleWorkspaceTab) => {
    setTabOverride(null);
    shotCastingActions.setActiveTab(tab);
  }, []);

  const handleTabListKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (isImeComposingKeyEvent(event) || event.repeat) return;
      const currentIdx = WORKSPACE_TAB_ORDER.indexOf(activeTab);
      if (currentIdx < 0) return;

      let nextIdx = -1;
      if (event.key === "ArrowRight") {
        nextIdx = (currentIdx + 1) % WORKSPACE_TAB_ORDER.length;
      } else if (event.key === "ArrowLeft") {
        nextIdx = (currentIdx - 1 + WORKSPACE_TAB_ORDER.length) % WORKSPACE_TAB_ORDER.length;
      } else if (event.key === "Home") {
        nextIdx = 0;
      } else if (event.key === "End") {
        nextIdx = WORKSPACE_TAB_ORDER.length - 1;
      }
      if (nextIdx < 0) return;

      event.preventDefault();
      const nextTab = WORKSPACE_TAB_ORDER[nextIdx];
      if (!nextTab) return;
      handleSwitchTab(nextTab);
      tabButtonRefs.current[nextTab]?.focus();
    },
    [activeTab, handleSwitchTab],
  );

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

  const handleUndo = useCallback(() => {
    runSafely(
      "元に戻す操作",
      () => {
        switch (activeTab) {
          case "casting":
            shotCastingActions.undo();
            break;
          case "timeline":
            storyTimelineActions.undo();
            break;
          case "consistency":
            storyConsistencyActions.undo();
            break;
          case "graph":
          case "map":
            worldGraphMapActions.undo();
            break;
          case "articles":
            worldBibleActions.undo();
            break;
          default:
            break;
        }
      },
      undefined,
    );
  }, [activeTab, runSafely]);

  const handleRedo = useCallback(() => {
    runSafely(
      "やり直す操作",
      () => {
        switch (activeTab) {
          case "casting":
            shotCastingActions.redo();
            break;
          case "timeline":
            storyTimelineActions.redo();
            break;
          case "consistency":
            storyConsistencyActions.redo();
            break;
          case "graph":
          case "map":
            worldGraphMapActions.redo();
            break;
          case "articles":
            worldBibleActions.redo();
            break;
          default:
            break;
        }
      },
      undefined,
    );
  }, [activeTab, runSafely]);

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
              : activeTab === "sync"
                ? "外部連携の準備ができました"
                : bibleState.statusMessage;

  const storeLibraryError =
    !staleLoadSuppressedRef.current &&
    libraryState.error &&
    libraryState.error !== dismissedLibraryError
      ? {
          message: `共有素材ライブラリーの読み込みに失敗しました: ${libraryState.error}`,
          canRetryLibrary: true,
        }
      : null;
  const activeAlert = workspaceAlert ?? storeLibraryError;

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

  const handleCreateEntry = useCallback(
    (kind: WorldBibleEntryKind) => {
      const meta = WORLD_BIBLE_KIND_META[kind];
      runSafely(
        "設定の追加",
        () => {
          worldBibleActions.addEntry({
            kind,
            title: `新しい${meta.shortLabelJa}`,
            summary: "",
            rules: [],
            details: "",
          });
        },
        undefined,
      );
    },
    [runSafely],
  );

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

  const tabButtonClass = (tab: WorldBibleWorkspaceTab) =>
    `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-2 py-0.5 font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--accent-focus)] ${
      activeTab === tab
        ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
    }`;

  return (
    <div
      data-testid="world-bible-studio-workspace"
      className={`flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] ${className}`}
    >
      {/* Top Action Bar */}
      <div
        data-testid="world-bible-workspace-header"
        className="flex min-h-[36px] shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px]"
      >
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1">
          <div className="flex shrink-0 items-center gap-1.5 font-semibold text-[var(--text-primary)]">
            <BookOpen
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
              strokeWidth={1.7}
            />
            <span className="whitespace-nowrap">設定資料</span>
          </div>
          <span className="hidden h-3.5 w-[1px] shrink-0 bg-[var(--border-default)] sm:inline-block" />

          {/* Mode Switcher Tabs: 一覧 / 相関図 / 舞台地図 / 年表・時系列 / 場面割り当て / 版管理 / 整合性検査 / 外部連携 */}
          <div
            role="tablist"
            aria-label="設定資料の作業モード"
            onKeyDown={handleTabListKeyDown}
            className="flex min-w-0 max-w-full items-center overflow-x-auto rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5 text-[10px]"
          >
            <button
              ref={(el) => {
                tabButtonRefs.current.articles = el;
              }}
              type="button"
              role="tab"
              tabIndex={activeTab === "articles" ? 0 : -1}
              aria-selected={activeTab === "articles"}
              aria-controls="world-bible-panel-articles"
              data-testid="world-bible-tab-articles"
              onClick={() => handleSwitchTab("articles")}
              className={tabButtonClass("articles")}
            >
              <BookOpen className="h-3 w-3 shrink-0" />
              <span>一覧</span>
            </button>
            <button
              ref={(el) => {
                tabButtonRefs.current.graph = el;
              }}
              type="button"
              role="tab"
              tabIndex={activeTab === "graph" ? 0 : -1}
              aria-selected={activeTab === "graph"}
              aria-controls="world-bible-panel-graph"
              data-testid="world-bible-tab-graph"
              onClick={() => handleSwitchTab("graph")}
              className={tabButtonClass("graph")}
            >
              <Network className="h-3 w-3 shrink-0" />
              <span>相関図</span>
              {visibleRelationCount > 0 && (
                <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {visibleRelationCount}
                </span>
              )}
            </button>
            <button
              ref={(el) => {
                tabButtonRefs.current.map = el;
              }}
              type="button"
              role="tab"
              tabIndex={activeTab === "map" ? 0 : -1}
              aria-selected={activeTab === "map"}
              aria-controls="world-bible-panel-map"
              data-testid="world-bible-tab-map"
              onClick={() => handleSwitchTab("map")}
              className={tabButtonClass("map")}
            >
              <MapIcon className="h-3 w-3 shrink-0" />
              <span>舞台地図</span>
              {visiblePinCount > 0 && (
                <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {visiblePinCount}
                </span>
              )}
            </button>
            <button
              ref={(el) => {
                tabButtonRefs.current.timeline = el;
              }}
              type="button"
              role="tab"
              tabIndex={activeTab === "timeline" ? 0 : -1}
              aria-selected={activeTab === "timeline"}
              aria-controls="world-bible-panel-timeline"
              data-testid="world-bible-tab-timeline"
              onClick={() => handleSwitchTab("timeline")}
              className={tabButtonClass("timeline")}
            >
              <CalendarClock className="h-3 w-3 shrink-0" />
              <span>年表・時系列</span>
              {scopedStoryEvents.length > 0 && (
                <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {scopedStoryEvents.length}
                </span>
              )}
            </button>
            <button
              ref={(el) => {
                tabButtonRefs.current.casting = el;
              }}
              type="button"
              role="tab"
              tabIndex={activeTab === "casting" ? 0 : -1}
              aria-selected={activeTab === "casting"}
              aria-controls="world-bible-panel-casting"
              data-testid="world-bible-tab-casting"
              onClick={() => handleSwitchTab("casting")}
              className={tabButtonClass("casting")}
            >
              <Clapperboard className="h-3 w-3 shrink-0" />
              <span>場面割り当て</span>
              {castingLayerCount > 0 && (
                <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {castingLayerCount}
                </span>
              )}
            </button>
            <button
              ref={(el) => {
                tabButtonRefs.current.versions = el;
              }}
              type="button"
              role="tab"
              tabIndex={activeTab === "versions" ? 0 : -1}
              aria-selected={activeTab === "versions"}
              aria-controls="world-bible-panel-versions"
              data-testid="world-bible-tab-versions"
              onClick={() => handleSwitchTab("versions")}
              className={tabButtonClass("versions")}
            >
              <GitBranch className="h-3 w-3 shrink-0" />
              <span>版管理</span>
              {totalRevisionCount > 0 && (
                <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {totalRevisionCount}
                </span>
              )}
            </button>
            <button
              ref={(el) => {
                tabButtonRefs.current.consistency = el;
              }}
              type="button"
              role="tab"
              tabIndex={activeTab === "consistency" ? 0 : -1}
              aria-selected={activeTab === "consistency"}
              aria-controls="world-bible-panel-consistency"
              data-testid="world-bible-tab-consistency"
              onClick={() => handleSwitchTab("consistency")}
              className={tabButtonClass("consistency")}
            >
              <ShieldCheck className="h-3 w-3 shrink-0" />
              <span>整合性検査</span>
              {consistencyBadgeCount > 0 && (
                <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1 text-[10px] font-bold tabular-nums text-[var(--btn-danger-fg)]">
                  {consistencyBadgeCount}
                </span>
              )}
            </button>
            <button
              ref={(el) => {
                tabButtonRefs.current.sync = el;
              }}
              type="button"
              role="tab"
              tabIndex={activeTab === "sync" ? 0 : -1}
              aria-selected={activeTab === "sync"}
              aria-controls="world-bible-panel-sync"
              data-testid="world-bible-tab-sync"
              onClick={() => handleSwitchTab("sync")}
              className={tabButtonClass("sync")}
            >
              <GitPullRequest className="h-3 w-3 shrink-0" />
              <span>外部連携</span>
            </button>
          </div>

          <span
            data-testid="world-bible-summary-badge"
            className="hidden shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] tabular-nums text-[var(--text-primary)] xl:inline"
          >
            設定 {allVisibleEntries.length} 件 · 見本リンク {totalLinkedSamples} 件
          </span>
          {activeTab === "articles" && missingEntryCount > 0 && (
            <span
              data-testid="world-bible-header-missing-badge"
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--tone-amber-fg)]"
            >
              <AlertTriangle className="h-3 w-3 shrink-0" />
              <span>見本未検出 {missingEntryCount} 件</span>
            </span>
          )}
          {!activeAlert && (
            <span
              role="status"
              data-testid="world-bible-status-message"
              className="hidden min-w-0 truncate text-[10px] text-[var(--text-secondary)] 2xl:inline"
            >
              {activeStatusMessage}
            </span>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              data-testid="world-bible-undo-btn"
              disabled={!canUndo}
              onClick={handleUndo}
              title="変更を元に戻す"
              aria-label="設定資料を元に戻す"
              className={`flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="world-bible-redo-btn"
              disabled={!canRedo}
              onClick={handleRedo}
              title="変更をやり直す"
              aria-label="設定資料をやり直す"
              className={`flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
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
                <Download className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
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
                <Plus className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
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
              <Library className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
              <span>共有ライブラリーを開く</span>
            </button>
          )}
        </div>
      </div>

      {/* Workspace-wide Alert Banner (visible on all viewport widths; mutually exclusive with role="status") */}
      {activeAlert && (
        <div
          role="alert"
          data-testid="world-bible-workspace-alert"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-words font-medium">{activeAlert.message}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {activeAlert.canRetryLibrary && (
              <button
                type="button"
                data-testid="world-bible-retry-library-btn"
                disabled={retryingLibrary}
                onClick={() => void runLibraryLoad()}
                className={`inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--bg-surface)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <RefreshCw className="h-3 w-3 shrink-0" />
                <span>{retryingLibrary ? "読込中..." : "再読み込み"}</span>
              </button>
            )}
            <button
              type="button"
              data-testid="world-bible-workspace-alert-close-btn"
              onClick={() => {
                setWorkspaceAlert(null);
                const currentLibErr = getAssetLibraryState().error ?? libraryState.error;
                if (currentLibErr) {
                  setDismissedLibraryError(currentLibErr);
                }
              }}
              className="inline-flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <X className="h-3 w-3 shrink-0" />
              <span>閉じる</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      {activeTab === "graph" ? (
        <div
          id="world-bible-panel-graph"
          role="tabpanel"
          className="flex min-h-0 flex-1 overflow-hidden"
        >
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
        </div>
      ) : activeTab === "map" ? (
        <div
          id="world-bible-panel-map"
          role="tabpanel"
          className="flex min-h-0 flex-1 overflow-hidden"
        >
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
        </div>
      ) : activeTab === "timeline" ? (
        <div
          id="world-bible-panel-timeline"
          role="tabpanel"
          className="flex min-h-0 flex-1 overflow-hidden"
        >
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
        </div>
      ) : activeTab === "casting" ? (
        <div
          id="world-bible-panel-casting"
          role="tabpanel"
          className="flex min-h-0 flex-1 overflow-hidden"
        >
          <ShotCastingBoard
            context={effectiveContext}
            bibleEntries={allVisibleEntries}
            timeline={timeline}
          />
        </div>
      ) : activeTab === "consistency" ? (
        <div
          id="world-bible-panel-consistency"
          role="tabpanel"
          className="flex min-h-0 flex-1 overflow-hidden"
        >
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
        </div>
      ) : activeTab === "sync" ? (
        <div
          id="world-bible-panel-sync"
          role="tabpanel"
          className="flex min-h-0 flex-1 overflow-hidden"
        >
          <BibleSyncPanel
            context={effectiveContext}
            allEntries={bibleState.entries}
            versionDocument={versionState.document}
            onApplyEntryUpdate={(entryId, patch) => {
              runSafely(
                "外部連携提案の反映",
                () => {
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
                },
                undefined,
              );
            }}
            onJumpToArticle={handleJumpToArticle}
          />
        </div>
      ) : activeTab === "versions" ? (
        <div
          id="world-bible-panel-versions"
          role="tabpanel"
          className="flex min-h-0 flex-1 overflow-hidden"
        >
          <BibleVersionPanel
            context={effectiveContext}
            entries={allVisibleEntries}
            selectedEntry={selectedEntry}
            libraryEntries={libraryState.entries}
            timeline={timeline}
            resolveAssetThumbUrl={resolveAssetThumbUrl}
            onSelectEntry={(id) => worldBibleActions.selectEntry(id)}
          />
        </div>
      ) : (
        <div
          id="world-bible-panel-articles"
          role="tabpanel"
          data-testid="world-bible-articles-split"
          className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row [&>aside]:max-h-[42vh] [&>aside]:w-full [&>aside]:shrink-0 [&>aside]:border-b [&>aside]:border-r-0 md:[&>aside]:max-h-none md:[&>aside]:w-[320px] md:[&>aside]:border-b-0 md:[&>aside]:border-r xl:[&>aside]:w-[360px]"
        >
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
            onBulkSetScope={(ids, scope) =>
              runSafely("適用範囲の一括変更", () => worldBibleActions.bulkSetScope(ids, scope), 0)
            }
            onBulkAddTag={(ids, tag) =>
              runSafely("タグの一括付与", () => worldBibleActions.bulkAddTag(ids, tag), 0)
            }
            onBulkRemoveTag={(ids, tag) =>
              runSafely("タグの一括削除", () => worldBibleActions.bulkRemoveTag(ids, tag), 0)
            }
            onBulkDuplicate={(ids) =>
              runSafely("設定の一括複製", () => worldBibleActions.bulkDuplicateEntries(ids), [])
            }
            onBulkRemove={(ids) =>
              runSafely("設定の一括削除", () => worldBibleActions.bulkRemoveEntries(ids), 0)
            }
            onChangeSearchText={(text) => worldBibleActions.setSearchText(text)}
            onToggleOnlyMissing={() =>
              worldBibleActions.setOnlyWithMissingSamples(!bibleState.onlyWithMissingSamples)
            }
            onClearFilters={() => worldBibleActions.clearFilters()}
            onCreateEntry={handleCreateEntry}
            onLoadStarterEntries={() =>
              runSafely(
                "スターター設定の読み込み",
                () => worldBibleActions.loadStarterEntriesForCurrentContext(),
                [],
              )
            }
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
              runSafely(
                label ?? "設定の更新",
                () => worldBibleActions.updateEntry(entryId, patch, label),
                undefined,
              )
            }
            onRemoveEntry={(entryId) =>
              runSafely("設定の削除", () => worldBibleActions.removeEntry(entryId), undefined)
            }
            onSelectEntry={(entryId) => worldBibleActions.selectEntry(entryId)}
            onLinkSample={(entryId, asset, roleLabel, note) =>
              runSafely(
                "見本の紐づけ",
                () => worldBibleActions.linkSample(entryId, { asset, roleLabel, note }),
                undefined,
              )
            }
            onUpdateSampleMeta={(entryId, assetId, patch) =>
              runSafely(
                "見本メモの更新",
                () => worldBibleActions.updateSampleMeta(entryId, assetId, patch),
                undefined,
              )
            }
            onUnlinkSample={(entryId, assetId) =>
              runSafely(
                "見本の紐づけ解除",
                () => worldBibleActions.unlinkSample(entryId, assetId),
                undefined,
              )
            }
            onRebindSample={(entryId, oldAssetId, newAsset) =>
              runSafely(
                "見本の付け替え",
                () => worldBibleActions.rebindSample(entryId, oldAssetId, newAsset),
                undefined,
              )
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
        onImportJson={(rawJson, policy) => {
          try {
            const result = worldBibleActions.importEntriesFromJson(rawJson, policy);
            if (result.ok) {
              setWorkspaceAlert(null);
            }
            return result;
          } catch (err) {
            const message = formatWorkspaceError(err, "取り込み中にエラーが発生しました");
            setWorkspaceAlert({
              message: `設定資料の取り込みに失敗しました: ${message}`,
              canRetryLibrary: false,
            });
            return {
              ok: false,
              entries: bibleState.entries,
              addedCount: 0,
              updatedCount: 0,
              skippedCount: 0,
              invalidCount: 0,
              error: message,
            };
          }
        }}
      />
    </div>
  );
}
