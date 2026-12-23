import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  FileDiff,
  GitBranch,
  History,
  Layers,
  Link2,
  Lock,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AssetLibraryEntryDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import { buildAssetThumbnailDataUri } from "../library/assetLibraryClient";
import {
  ADOPTION_SCOPE_KIND_LABELS,
  type AdoptionScopeKind,
  type BibleEntryRevision,
  type BibleVersionPresetKind,
  buildRevisionImpactPreview,
  canDeleteRevision,
  formatVersionLabel,
  getAdoptionsForEntry,
  getEntryRevisions,
  type RevisionImpactScopeItem,
} from "./bibleVersionEngine";
import {
  BIBLE_VERSION_HISTORY_LIMIT,
  type BibleVersionDuplicatePolicy,
  type BibleVersionFilterStatus,
  type BibleVersionUndoStack,
  createEmptyBibleVersionUndoStack,
  exportBibleVersionCsv,
  exportBibleVersionJson,
  exportBibleVersionMarkdown,
  filterBibleRevisions,
  filterBibleVersionEntries,
  importBibleVersionPack,
  pushBibleVersionUndo,
  redoBibleVersion,
  undoBibleVersion,
} from "./bibleVersionExport";
import {
  BIBLE_VERSIONS_STORAGE_KEY,
  bibleVersionActions,
  useBibleVersionState,
} from "./bibleVersionStore";
import { extractTimelineCuts, overrideField } from "./shotCastingEngine";
import { shotCastingActions, useShotCastingState } from "./shotCastingStore";
import { WorldBibleKindIcon } from "./WorldBibleSidebar";
import {
  type LinkedSampleRef,
  WORLD_BIBLE_KIND_META,
  type WorldBibleContext,
  type WorldBibleEntry,
} from "./worldBibleEngine";

export interface BibleVersionPanelProps {
  context: WorldBibleContext;
  entries: readonly WorldBibleEntry[];
  selectedEntry: WorldBibleEntry | null;
  libraryEntries: readonly AssetLibraryEntryDto_Serialize[];
  timeline?: TimelineSnapshotDto_Serialize | null;
  resolveAssetThumbUrl: (asset: AssetLibraryEntryDto_Serialize) => string;
  onSelectEntry: (entryId: string) => void;
}

function formatShortIso(iso: string): string {
  if (!iso) return "";
  const trimmed = iso.replace("T", " ").slice(0, 16);
  return trimmed;
}

function SampleSnapshotCard({
  sample,
  libraryById,
  resolveAssetThumbUrl,
  badgeLabel,
  badgeClass,
}: {
  sample: LinkedSampleRef;
  libraryById: ReadonlyMap<string, AssetLibraryEntryDto_Serialize>;
  resolveAssetThumbUrl: (asset: AssetLibraryEntryDto_Serialize) => string;
  badgeLabel?: string;
  badgeClass?: string;
}) {
  const asset = libraryById.get(sample.assetId) ?? null;
  const thumbSrc = asset ? resolveAssetThumbUrl(asset) || buildAssetThumbnailDataUri(asset) : null;

  return (
    <div className="flex items-center gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
      {thumbSrc ? (
        <img
          src={thumbSrc}
          alt={asset?.title || sample.capturedTitle}
          className="h-9 w-11 shrink-0 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] object-cover"
        />
      ) : (
        <div className="flex h-9 w-11 shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[10px] text-[var(--text-muted)]">
          見本
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1">
          {badgeLabel && (
            <span
              className={`rounded-[2px] border px-1 py-0.5 text-[10px] font-semibold leading-none ${badgeClass ?? ""}`}
            >
              {badgeLabel}
            </span>
          )}
          <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)]">
            {sample.roleLabel}
          </span>
        </div>
        <div className="mt-0.5 truncate text-[10.5px] font-semibold text-[var(--text-primary)]">
          {asset?.title || sample.capturedTitle || "見本素材"}
        </div>
        {sample.note && (
          <div className="truncate text-[10px] text-[var(--text-secondary)]">{sample.note}</div>
        )}
      </div>
    </div>
  );
}

export function BibleVersionPanel({
  context,
  entries,
  selectedEntry,
  libraryEntries,
  timeline = null,
  resolveAssetThumbUrl,
  onSelectEntry,
}: BibleVersionPanelProps) {
  const versionState = useBibleVersionState();
  const castingState = useShotCastingState();

  const [composerOpen, setComposerOpen] = useState(false);
  const [draftReason, setDraftReason] = useState("");
  const [draftTitle, setDraftTitle] = useState("");
  const [draftDisambig, setDraftDisambig] = useState("");
  const [draftSummary, setDraftSummary] = useState("");
  const [draftRulesText, setDraftRulesText] = useState("");
  const [draftDetails, setDraftDetails] = useState("");
  const [draftSamples, setDraftSamples] = useState<LinkedSampleRef[]>([]);

  const [compareFromId, setCompareFromId] = useState<string>("");
  const [compareToId, setCompareToId] = useState<string>("");
  const [selectionOverrides, setSelectionOverrides] = useState<Record<string, boolean>>({});
  const [applyReason, setApplyReason] = useState("");
  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Record<string, boolean>>({});

  const [addScopeOpen, setAddScopeOpen] = useState(false);
  const [newScopeKind, setNewScopeKind] = useState<AdoptionScopeKind>("episode");
  const [newScopeTitle, setNewScopeTitle] = useState("");
  const [newScopePinned, setNewScopePinned] = useState(false);
  const [newScopeVersionId, setNewScopeVersionId] = useState("");
  const [newScopeReason, setNewScopeReason] = useState("");
  const [undoStack, setUndoStack] = useState<BibleVersionUndoStack>(() =>
    createEmptyBibleVersionUndoStack(),
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [filterStatus, setFilterStatus] = useState<BibleVersionFilterStatus>("all");
  const [shareOpen, setShareOpen] = useState(false);
  const [shareText, setShareText] = useState("");
  const [duplicatePolicy, setDuplicatePolicy] = useState<BibleVersionDuplicatePolicy>("skip");
  const [toolFeedback, setToolFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(
    null,
  );
  const selfMutationRef = useRef(false);
  const prevDocRef = useRef(versionState.document);
  const prevContextKeyRef = useRef(`${context.projectId ?? ""}:${context.seriesId ?? ""}`);

  useEffect(() => {
    const ctxKey = `${context.projectId ?? ""}:${context.seriesId ?? ""}`;
    if (prevContextKeyRef.current !== ctxKey) {
      prevContextKeyRef.current = ctxKey;
      selfMutationRef.current = false;
      prevDocRef.current = versionState.document;
      setUndoStack(createEmptyBibleVersionUndoStack());
      return;
    }
    if (selfMutationRef.current) {
      selfMutationRef.current = false;
      prevDocRef.current = versionState.document;
      return;
    }
    if (prevDocRef.current !== versionState.document) {
      prevDocRef.current = versionState.document;
      setUndoStack(createEmptyBibleVersionUndoStack());
    }
  }, [context.projectId, context.seriesId, versionState.document]);

  const recordUndoBefore = (label: string) => {
    selfMutationRef.current = true;
    setUndoStack((prev) =>
      pushBibleVersionUndo(prev, versionState.document, label, BIBLE_VERSION_HISTORY_LIMIT),
    );
  };

  const applyDocViaStorage = (nextDoc: typeof versionState.document) => {
    try {
      globalThis.localStorage?.setItem(BIBLE_VERSIONS_STORAGE_KEY, JSON.stringify(nextDoc));
    } catch {
      // Ignore storage errors cleanly
    }
    selfMutationRef.current = true;
    bibleVersionActions.reloadFromStorage();
  };

  const handlePanelUndo = () => {
    const res = undoBibleVersion(undoStack, versionState.document);
    if (!res) return;
    setUndoStack(res.nextStack);
    applyDocViaStorage(res.nextDoc);
    setToolFeedback({ tone: "ok", text: `「${res.label}」を取り消しました。` });
  };

  const handlePanelRedo = () => {
    const res = redoBibleVersion(undoStack, versionState.document);
    if (!res) return;
    setUndoStack(res.nextStack);
    applyDocViaStorage(res.nextDoc);
    setToolFeedback({ tone: "ok", text: `「${res.label}」を進め直しました。` });
  };

  const activeEntry = selectedEntry ?? entries[0] ?? null;

  // Ensure baseline v1 exists for the selected entry automatically
  useEffect(() => {
    if (!activeEntry) return;
    bibleVersionActions.ensureBaselineForEntry(activeEntry);
  }, [activeEntry]);

  const libraryById = useMemo(
    () => new Map(libraryEntries.map((asset) => [asset.id, asset])),
    [libraryEntries],
  );

  const timelineCuts = useMemo(
    () => extractTimelineCuts(timeline, castingState.document.manualCuts, context.projectId),
    [castingState.document.manualCuts, context.projectId, timeline],
  );

  const revisions: BibleEntryRevision[] = useMemo(
    () => (activeEntry ? getEntryRevisions(versionState.document, activeEntry.entryId) : []),
    [activeEntry, versionState.document],
  );

  const adoptions = useMemo(
    () => (activeEntry ? getAdoptionsForEntry(versionState.document, activeEntry.entryId) : []),
    [activeEntry, versionState.document],
  );

  const effectiveToId = useMemo(() => {
    if (revisions.length === 0) return "";
    if (compareToId && revisions.some((r) => r.versionId === compareToId)) {
      return compareToId;
    }
    return revisions[revisions.length - 1].versionId;
  }, [compareToId, revisions]);

  const effectiveFromId = useMemo(() => {
    if (revisions.length === 0) return "";
    if (compareFromId && revisions.some((r) => r.versionId === compareFromId)) {
      return compareFromId;
    }
    if (revisions.length >= 2) {
      const toIdx = revisions.findIndex((r) => r.versionId === effectiveToId);
      const prevIdx = toIdx > 0 ? toIdx - 1 : 0;
      return revisions[prevIdx].versionId;
    }
    return revisions[0].versionId;
  }, [compareFromId, effectiveToId, revisions]);

  const impactPreview = useMemo(() => {
    if (!activeEntry || !effectiveFromId || !effectiveToId) return null;
    return buildRevisionImpactPreview(versionState.document, {
      entryId: activeEntry.entryId,
      fromVersionId: effectiveFromId,
      toVersionId: effectiveToId,
      castingDoc: castingState.document,
      timelineCuts,
      activeProjectId: context.projectId,
    });
  }, [
    activeEntry,
    castingState.document,
    context.projectId,
    effectiveFromId,
    effectiveToId,
    timelineCuts,
    versionState.document,
  ]);

  const isScopeSelected = (item: RevisionImpactScopeItem): boolean => {
    if (item.protectedByPin || item.isAlreadyOnTarget) return false;
    const key = `${effectiveToId}::${item.record.recordId}`;
    if (key in selectionOverrides) {
      return selectionOverrides[key];
    }
    return item.defaultSelected;
  };

  const openRevisionComposer = () => {
    if (!activeEntry) return;
    const latest = revisions[revisions.length - 1];
    const base = latest?.snapshot ?? {
      kind: activeEntry.kind,
      title: activeEntry.title,
      disambiguationTag: activeEntry.disambiguationTag,
      summary: activeEntry.summary,
      rules: activeEntry.rules,
      details: activeEntry.details,
      linkedSamples: activeEntry.linkedSamples,
    };
    setDraftReason("");
    setDraftTitle(base.title);
    setDraftDisambig(base.disambiguationTag);
    setDraftSummary(base.summary);
    setDraftRulesText(base.rules.join("\n"));
    setDraftDetails(base.details);
    setDraftSamples([...base.linkedSamples]);
    setComposerOpen(true);
  };

  const handleCreateRevision = () => {
    if (!activeEntry) return;
    const prevLatest = revisions[revisions.length - 1];
    const rules = draftRulesText
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const created = (() => {
      recordUndoBefore("新版改訂作成");
      return bibleVersionActions.createRevision(activeEntry, {
        changeReason: draftReason.trim() || `v${revisions.length + 1} 改訂`,
        snapshotPatch: {
          kind: activeEntry.kind,
          title: draftTitle.trim() || activeEntry.title,
          disambiguationTag: draftDisambig.trim(),
          summary: draftSummary.trim(),
          rules,
          details: draftDetails.trim(),
          linkedSamples: draftSamples,
        },
      });
    })();
    setComposerOpen(false);
    if (prevLatest) {
      setCompareFromId(prevLatest.versionId);
    }
    setCompareToId(created.versionId);
  };

  const handleToggleDraftSample = (asset: AssetLibraryEntryDto_Serialize) => {
    setDraftSamples((prev) => {
      if (prev.some((s) => s.assetId === asset.id)) {
        return prev.filter((s) => s.assetId !== asset.id);
      }
      return [
        ...prev,
        {
          assetId: asset.id,
          roleLabel: asset.kind === "audio" ? "音の見本" : "改訂見本",
          capturedTitle: asset.title,
          capturedKind: asset.kind,
          note: "新版で追加した見本",
          linkedAtIso: new Date().toISOString(),
        },
      ];
    });
  };

  const handleLoadPreset = (preset: BibleVersionPresetKind) => {
    if (!activeEntry) return;
    recordUndoBefore("改訂検証プリセット読込");
    const res = bibleVersionActions.loadScenarioPreset(activeEntry, preset, context);
    setCompareFromId(res.v1.versionId);
    setCompareToId(res.v2.versionId);

    // Also register a concrete Episode 2 cut-level exception in #508 shotCastingStore
    // so directors can visually confirm cut overrides are preserved across version rollout!
    const ep2ProjectId = context.projectId || "proj_ep02_wip";
    const existingEp2Cut = castingState.document.manualCuts.find(
      (c) => c.projectId === ep2ProjectId,
    );
    const cutId =
      existingEp2Cut?.clipId ??
      (preset === "costume_revision" ? "cut_ep2_flashback" : "cut_ep2_limited_color");
    if (!existingEp2Cut) {
      shotCastingActions.addManualCut({
        clipId: cutId,
        name:
          preset === "costume_revision"
            ? "C02_第2話・回想カット（上着例外）"
            : "C02_第2弾・限定カラー訴求カット",
        durationMs: 3500,
      });
    }
    shotCastingActions.setCastMemberField(
      "cut",
      cutId,
      {
        entryId: activeEntry.entryId,
        subjectKind: preset === "costume_revision" ? "character" : "product",
        fallbackTitle: activeEntry.title,
      },
      "costumeOrColor",
      overrideField(
        preset === "costume_revision"
          ? "黄色いレインコート（回想カット固有例外）"
          : "春限定サクラピンク（カット固有例外）",
        preset === "costume_revision"
          ? "回想カットだけ雨用上着を固定"
          : "限定カラーカットだけ特別色を固定",
      ),
    );
  };

  const handleRegisterScope = () => {
    if (!activeEntry || !newScopeTitle.trim()) return;
    const targetVersionId = newScopeVersionId || revisions[0]?.versionId || "";
    if (!targetVersionId) return;
    const slug = `scope_${Date.now().toString(36)}`;
    recordUndoBefore(`範囲「${newScopeTitle.trim()}」登録`);
    bibleVersionActions.registerAdoption({
      entryId: activeEntry.entryId,
      scopeKind: newScopeKind,
      scopeId: slug,
      projectId: context.projectId ?? slug,
      projectTitle: newScopeTitle.trim(),
      seriesId: context.seriesId,
      episodeId: newScopeKind === "episode" ? slug : null,
      scopeTitle: newScopeTitle.trim(),
      adoptedVersionId: targetVersionId,
      pinned: newScopePinned,
      approved: newScopePinned,
      adoptedReason:
        newScopeReason.trim() ||
        (newScopePinned ? "承認済み・公開済として固定" : "制作開始時の採用版"),
    });
    setAddScopeOpen(false);
    setNewScopeTitle("");
    setNewScopeReason("");
    setNewScopePinned(false);
  };

  const checkedRecordIds = useMemo(() => {
    if (!impactPreview) return [];
    return impactPreview.impactedScopes
      .filter((item) => {
        if (item.protectedByPin || item.isAlreadyOnTarget) return false;
        const key = `${effectiveToId}::${item.record.recordId}`;
        return key in selectionOverrides ? selectionOverrides[key] : item.defaultSelected;
      })
      .map((item) => item.record.recordId);
  }, [effectiveToId, impactPreview, selectionOverrides]);

  const handleApplySelected = () => {
    if (!activeEntry || !impactPreview) return;
    recordUndoBefore("選択範囲への版反映");
    bibleVersionActions.applyRevisionToSelected({
      entryId: activeEntry.entryId,
      targetVersionId: impactPreview.diff.toRevision.versionId,
      selectedRecordIds: checkedRecordIds,
      reason: applyReason.trim() || undefined,
    });
    setApplyReason("");
  };

  const filteredEntries = useMemo(
    () =>
      filterBibleVersionEntries(entries, versionState.document, {
        query: searchQuery,
        status: filterStatus,
      }),
    [entries, versionState.document, searchQuery, filterStatus],
  );

  const filteredRevisions = useMemo(
    () =>
      activeEntry
        ? filterBibleRevisions(revisions, adoptions, versionState.document, activeEntry.entryId, {
            query: searchQuery,
            status: filterStatus,
          })
        : [],
    [activeEntry, adoptions, filterStatus, revisions, searchQuery, versionState.document],
  );

  if (!activeEntry) {
    return (
      <section
        data-testid="bible-version-empty"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] p-6 text-center"
      >
        <Layers className="h-7 w-7 text-[var(--text-muted)]" />
        <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
          版管理する設定資料がありません
        </h2>
        <p className="max-w-md text-[11px] text-[var(--text-secondary)]">
          先に「設定記事・見本」タブから衣装や商品などの設定を追加すると、ここで版を重ねて管理できます。
        </p>
      </section>
    );
  }

  const handleExportReport = (format: "md" | "csv" | "json") => {
    if (!activeEntry) return;
    const input = { entry: activeEntry, doc: versionState.document };
    if (format === "md") {
      setShareText(exportBibleVersionMarkdown(input));
      setToolFeedback({
        tone: "ok",
        text: "版台帳（Markdown・内部識別子と絶対パスなし）を書き出しました。",
      });
      return;
    }
    if (format === "csv") {
      setShareText(exportBibleVersionCsv(input));
      setToolFeedback({
        tone: "ok",
        text: "版台帳（CSV・UTF-8 BOM および数式対策付き）を書き出しました。",
      });
      return;
    }
    setShareText(exportBibleVersionJson(input));
    setToolFeedback({
      tone: "ok",
      text: "共有データ（JSON・内部識別子と絶対パスなし）を書き出しました。",
    });
  };

  const handleImportPack = () => {
    if (!activeEntry) return;
    const res = importBibleVersionPack(
      versionState.document,
      activeEntry,
      shareText,
      duplicatePolicy,
    );
    setToolFeedback({ tone: res.ok ? "ok" : "warn", text: res.message });
    if (!res.ok) return;
    recordUndoBefore("共有版台帳取り込み");
    applyDocViaStorage(res.nextDoc);
  };

  const newestFirstRevisions = [...filteredRevisions].reverse();

  return (
    <div
      data-testid="bible-version-panel"
      className="flex min-h-0 flex-1 overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {/* Left Sidebar: Setting Selector + Frame.io Version Stack */}
      <aside
        data-testid="bible-version-sidebar"
        aria-label="設定の選択と版スタック"
        className="flex w-[300px] shrink-0 flex-col overflow-hidden border-r border-[var(--border-default)] bg-[var(--bg-panel)] xl:w-[330px]"
      >
        {/* Entry Picker */}
        <div className="shrink-0 space-y-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
              対象の設定資料（{entries.length} 件）
            </span>
            <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--accent-focus)]">
              全 {revisions.length} 版
            </span>
          </div>

          <div data-testid="bible-version-filter-bar" className="space-y-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                data-testid="bible-version-search-input"
                aria-label="資料・版を検索"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="資料名・改訂理由・見本名で検索"
                className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pr-2 pl-6 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { key: "all", label: "すべて" },
                  { key: "adopted", label: "採用済" },
                  { key: "unadopted", label: "未採用" },
                  { key: "protected", label: "削除保護" },
                ] as const
              ).map((item) => {
                const active = filterStatus === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-testid={`bible-version-filter-${item.key}`}
                    aria-pressed={active}
                    onClick={() => setFilterStatus(item.key)}
                    className={`h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center justify-between gap-1 text-[10px]">
              <span
                data-testid="bible-version-filter-count"
                className="truncate font-mono text-[var(--text-muted)] tabular-nums"
              >
                資料 {filteredEntries.length} / {entries.length}・版 {filteredRevisions.length} /{" "}
                {revisions.length}
              </span>
              {(searchQuery.length > 0 || filterStatus !== "all") && (
                <button
                  type="button"
                  data-testid="bible-version-filter-clear-btn"
                  onClick={() => {
                    setSearchQuery("");
                    setFilterStatus("all");
                  }}
                  className="inline-flex h-[18px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5 shrink-0" />
                  <span>解除</span>
                </button>
              )}
            </div>
          </div>

          <div className="max-h-[140px] space-y-1 overflow-y-auto pr-0.5">
            {filteredEntries.length === 0 ? (
              <div
                data-testid="bible-version-entries-empty"
                className="rounded-[3px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
              >
                一致する設定資料はありません。
              </div>
            ) : (
              filteredEntries.map((entry) => {
                const isSelected = entry.entryId === activeEntry.entryId;
                const entryRevs = getEntryRevisions(versionState.document, entry.entryId);
                const entryAdoptions = getAdoptionsForEntry(versionState.document, entry.entryId);
                const latestLabel =
                  entryRevs.length > 0 ? entryRevs[entryRevs.length - 1].label : "v1";
                const pinnedCount = entryAdoptions.filter((a) => a.pinned).length;
                return (
                  <button
                    key={entry.entryId}
                    type="button"
                    data-testid={`bible-version-entry-btn-${entry.entryId}`}
                    onClick={() => {
                      onSelectEntry(entry.entryId);
                      setCompareFromId("");
                      setCompareToId("");
                      setComposerOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-[4px] border px-2 py-1.5 text-left transition-colors ${
                      isSelected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <WorldBibleKindIcon
                        kind={entry.kind}
                        className="h-3 w-3 shrink-0 text-[var(--accent-focus)]"
                      />
                      <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                        {entry.title}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[10px] font-bold text-[var(--text-primary)]">
                        {latestLabel}
                      </span>
                      {pinnedCount > 0 && (
                        <span
                          title={`承認済み固定 ${pinnedCount} 件`}
                          className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1 py-0.5 text-[10px] font-semibold text-[var(--badge-main-fg)]"
                        >
                          <Lock className="h-2.5 w-2.5" />
                          <span>{pinnedCount}</span>
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Version Stack List */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-2.5 py-2">
            <div className="flex items-center gap-1.5">
              <GitBranch className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
              <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                版スタック（新しい順）
              </span>
            </div>
            <button
              type="button"
              data-testid="bible-version-open-composer-btn"
              onClick={openRevisionComposer}
              className="border border-transparent inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
            >
              <Plus className="h-3 w-3" />
              <span>新版を作成</span>
            </button>
          </div>

          <div
            data-testid="bible-version-stack-list"
            className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2.5"
          >
            {newestFirstRevisions.length === 0 ? (
              <div
                data-testid="bible-version-stack-empty"
                className="rounded-[4px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-4 text-center text-[10px] text-[var(--text-muted)]"
              >
                条件に一致する版はありません。
              </div>
            ) : null}
            {newestFirstRevisions.map((rev) => {
              const adoptingScopes = adoptions.filter((a) => a.adoptedVersionId === rev.versionId);
              const pinnedScopes = adoptingScopes.filter((a) => a.pinned);
              const deleteCheck = canDeleteRevision(
                versionState.document,
                activeEntry.entryId,
                rev.versionId,
              );
              const isCompareTo = rev.versionId === effectiveToId;
              const isCompareFrom = rev.versionId === effectiveFromId;

              return (
                <div
                  key={rev.versionId}
                  data-testid={`bible-version-card-${rev.label}`}
                  className={`rounded-[5px] border p-2.5 transition-colors ${
                    isCompareTo
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-[var(--text-primary)]">
                        {rev.label}
                      </span>
                      {isCompareTo && (
                        <span className="rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1 py-0.5 text-[10px] font-semibold text-[var(--badge-folder-def-fg)]">
                          比較先
                        </span>
                      )}
                      {isCompareFrom && !isCompareTo && (
                        <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                          比較元
                        </span>
                      )}
                    </div>
                    <span className="inline-flex items-center gap-1 text-[10px] tabular-nums text-[var(--text-muted)]">
                      <Clock className="h-2.5 w-2.5" />
                      {formatShortIso(rev.createdAtIso)}
                    </span>
                  </div>

                  <p className="mt-1.5 text-[10.5px] leading-snug text-[var(--text-primary)]">
                    {rev.changeReason || "変更理由なし"}
                  </p>

                  <div className="mt-2 flex flex-wrap items-center gap-1 text-[10px]">
                    {adoptingScopes.length > 0 ? (
                      <span
                        data-testid={`bible-version-usage-${rev.label}`}
                        className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 font-semibold text-[var(--badge-main-fg)]"
                      >
                        <CheckCircle2 className="h-2.5 w-2.5" />
                        <span>採用中 {adoptingScopes.length} 件</span>
                      </span>
                    ) : (
                      <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[var(--text-muted)]">
                        未採用
                      </span>
                    )}
                    {pinnedScopes.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 font-semibold text-[var(--tone-amber-fg)]">
                        <Lock className="h-2.5 w-2.5" />
                        <span>承認固定 {pinnedScopes.length}</span>
                      </span>
                    )}
                    <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                      見本 {rev.snapshot.linkedSamples.length} 件
                    </span>
                  </div>

                  <div className="mt-2 flex items-center justify-between gap-1 border-t border-[var(--border-subtle)] pt-1.5">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setCompareFromId(rev.versionId)}
                        className="h-[20px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        比較元へ
                      </button>
                      <button
                        type="button"
                        onClick={() => setCompareToId(rev.versionId)}
                        className="h-[20px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        比較先へ
                      </button>
                    </div>
                    <button
                      type="button"
                      data-testid={`bible-version-delete-btn-${rev.label}`}
                      title={deleteCheck.messageJa}
                      aria-label={
                        deleteCheck.allowed
                          ? `${rev.label} を削除`
                          : `${rev.label} は参照中または基準版のため削除保護中`
                      }
                      onClick={() => {
                        if (deleteCheck.allowed) {
                          recordUndoBefore(`${rev.label} の削除`);
                        }
                        bibleVersionActions.deleteRevision(activeEntry.entryId, rev.versionId);
                      }}
                      className={`inline-flex h-[20px] items-center gap-1 rounded-[3px] border px-1.5 text-[10px] font-medium transition-colors ${
                        deleteCheck.allowed
                          ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                          : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)]"
                      }`}
                    >
                      {deleteCheck.allowed ? (
                        <>
                          <Trash2 className="h-2.5 w-2.5" />
                          <span>削除</span>
                        </>
                      ) : (
                        <>
                          <ShieldCheck className="h-2.5 w-2.5" />
                          <span>削除保護</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Preset Quick Loader */}
          <div className="shrink-0 space-y-1.5 border-t border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
            <div className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
              <Sparkles className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>改訂検証プリセット（第1話承認済・第2話作業中）</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="bible-version-preset-costume"
                onClick={() => handleLoadPreset("costume_revision")}
                className="h-[26px] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
              >
                衣装改訂シナリオ
              </button>
              <button
                type="button"
                data-testid="bible-version-preset-product"
                onClick={() => handleLoadPreset("product_rename")}
                className="h-[26px] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
              >
                商品改名シナリオ
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <section
        data-testid="bible-version-main"
        className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4"
      >
        <div className="mx-auto max-w-5xl space-y-4">
          {/* Top Entry Context Banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3.5 py-2.5">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${WORLD_BIBLE_KIND_META[activeEntry.kind].badgeClass}`}
                >
                  <WorldBibleKindIcon kind={activeEntry.kind} className="h-2.5 w-2.5" />
                  <span>{WORLD_BIBLE_KIND_META[activeEntry.kind].shortLabelJa}</span>
                </span>
                <h2 className="truncate text-[13px] font-bold text-[var(--text-primary)]">
                  {activeEntry.title}
                </h2>
                <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                  最新 {revisions[revisions.length - 1]?.label ?? "v1"}
                </span>
              </div>
              <p className="text-[10.5px] text-[var(--text-secondary)]">
                設定の改訂（新版作成）と各話での採用は分離されています。新版を作っても承認済みの話やカット固有の例外は自動で変わりません。
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="bible-version-undo-btn"
                disabled={undoStack.past.length === 0}
                onClick={handlePanelUndo}
                title="版管理操作を1つ戻す"
                className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Undo2 className="h-3 w-3 shrink-0" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="bible-version-redo-btn"
                disabled={undoStack.future.length === 0}
                onClick={handlePanelRedo}
                title="取り消した操作を進め直す"
                className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Redo2 className="h-3 w-3 shrink-0" />
                <span>進む</span>
              </button>
              <button
                type="button"
                data-testid="bible-version-share-toggle-btn"
                aria-expanded={shareOpen}
                onClick={() => setShareOpen((prev) => !prev)}
                className={`inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium transition-colors ${
                  shareOpen
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Share2 className="h-3 w-3 shrink-0" />
                <span>版台帳共有</span>
              </button>
              <button
                type="button"
                data-testid="bible-version-header-new-rev-btn"
                onClick={openRevisionComposer}
                className="border border-transparent flex h-[28px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] bg-[var(--accent-focus)] px-3 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>新版として改訂を作成</span>
              </button>
            </div>
          </div>

          {toolFeedback && (
            <output
              data-testid="bible-version-tool-feedback"
              className={`block rounded-[4px] border px-3 py-1.5 text-[10.5px] ${
                toolFeedback.tone === "warn"
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--badge-main-fg)]"
              }`}
            >
              {toolFeedback.text}
            </output>
          )}

          {shareOpen && (
            <div
              data-testid="bible-version-share-drawer"
              className="space-y-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    data-testid="bible-version-export-md-btn"
                    onClick={() => handleExportReport("md")}
                    className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3 w-3 shrink-0" />
                    <span>MD書出</span>
                  </button>
                  <button
                    type="button"
                    data-testid="bible-version-export-csv-btn"
                    onClick={() => handleExportReport("csv")}
                    className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3 w-3 shrink-0" />
                    <span>CSV書出</span>
                  </button>
                  <button
                    type="button"
                    data-testid="bible-version-export-json-btn"
                    onClick={() => handleExportReport("json")}
                    className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3 w-3 shrink-0" />
                    <span>JSON書出</span>
                  </button>
                  <button
                    type="button"
                    data-testid="bible-version-import-json-btn"
                    onClick={handleImportPack}
                    className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-3 w-3 shrink-0" />
                    <span>JSON読込</span>
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-1 text-[10px]">
                  <span className="shrink-0 text-[var(--text-muted)]">重複時:</span>
                  {(
                    [
                      { key: "skip", label: "スキップ" },
                      { key: "overwrite", label: "上書き" },
                      { key: "rename", label: "別名追加" },
                    ] as const
                  ).map((item) => {
                    const active = duplicatePolicy === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        data-testid={`bible-version-dup-${item.key}`}
                        aria-pressed={active}
                        onClick={() => setDuplicatePolicy(item.key)}
                        className={`h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] transition-colors ${
                          active
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--tone-blue-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <textarea
                data-testid="bible-version-share-textarea"
                aria-label="版台帳共有テキスト"
                rows={4}
                value={shareText}
                onChange={(e) => setShareText(e.target.value)}
                placeholder="書き出した版台帳（Markdown・CSV・JSON）、または受け取った共有JSONをここへ貼り付け"
                className="w-full resize-y rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </div>
          )}

          {/* Feedback / Guard Alert Banner */}
          {versionState.lastAlert && (
            <div
              data-testid="bible-version-alert"
              role="status"
              className={`flex items-start justify-between gap-2 rounded-[5px] border px-3 py-2 text-[11px] ${
                versionState.lastAlert.tone === "danger"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--badge-bonus-fg)]"
                  : versionState.lastAlert.tone === "warning"
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : versionState.lastAlert.tone === "success"
                      ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--badge-main-fg)]"
                      : "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--badge-folder-def-fg)]"
              }`}
            >
              <div className="flex items-start gap-2">
                {versionState.lastAlert.tone === "danger" ? (
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                ) : versionState.lastAlert.tone === "warning" ? (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                ) : (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                )}
                <span>{versionState.lastAlert.message}</span>
              </div>
              <button
                type="button"
                aria-label="通知を閉じる"
                onClick={() => bibleVersionActions.clearAlert()}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* New Revision Composer */}
          {composerOpen && (
            <div
              data-testid="bible-version-composer"
              className="space-y-3 rounded-[6px] border border-[var(--accent-focus)] bg-[var(--bg-panel)] p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <GitBranch className="h-4 w-4 text-[var(--accent-focus)]" />
                  <h3 className="text-[12px] font-bold text-[var(--text-primary)]">
                    新版（{formatVersionLabel(revisions.length + 1)}）として改訂を作成
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setComposerOpen(false)}
                  className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="rounded-[4px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-2.5 py-1.5 text-[10.5px] text-[var(--badge-folder-def-fg)]">
                ここで作成する新版は版スタックへ保存されるだけです。すでに旧版を採用・固定している話や場面は変更されません。
              </div>

              <label className="block space-y-1">
                <span className="text-[10.5px] font-semibold text-[var(--text-primary)]">
                  変更理由（あとで再開したときに判断できる記録）
                </span>
                <input
                  type="text"
                  data-testid="bible-version-reason-input"
                  value={draftReason}
                  onChange={(e) => setDraftReason(e.target.value)}
                  placeholder="例: 第2話から夏服仕様へ改訂・正面見本を差し替え"
                  className="h-[30px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                    改訂後の名称・正式表記
                  </span>
                  <input
                    type="text"
                    data-testid="bible-version-draft-title"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    className="h-[28px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                    区別メモ
                  </span>
                  <input
                    type="text"
                    data-testid="bible-version-draft-disambig"
                    value={draftDisambig}
                    onChange={(e) => setDraftDisambig(e.target.value)}
                    className="h-[28px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                  改訂後の要点（説明）
                </span>
                <textarea
                  rows={2}
                  data-testid="bible-version-draft-summary"
                  value={draftSummary}
                  onChange={(e) => setDraftSummary(e.target.value)}
                  className="w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                    守るべき決まり（1行1項目）
                  </span>
                  <textarea
                    rows={3}
                    data-testid="bible-version-draft-rules"
                    value={draftRulesText}
                    onChange={(e) => setDraftRulesText(e.target.value)}
                    className="w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                    詳細説明・改訂補足
                  </span>
                  <textarea
                    rows={3}
                    data-testid="bible-version-draft-details"
                    value={draftDetails}
                    onChange={(e) => setDraftDetails(e.target.value)}
                    className="w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </label>
              </div>

              {/* Sample selection for new version */}
              <div className="space-y-1.5">
                <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                  新版に含める見本（現在 {draftSamples.length} 件選択中）
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {libraryEntries.slice(0, 8).map((asset) => {
                    const included = draftSamples.some((s) => s.assetId === asset.id);
                    return (
                      <button
                        key={asset.id}
                        type="button"
                        data-testid={`bible-version-draft-sample-${asset.id}`}
                        onClick={() => handleToggleDraftSample(asset)}
                        className={`inline-flex h-[26px] items-center gap-1.5 rounded-[4px] border px-2 text-[10.5px] transition-colors ${
                          included
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <Link2 className="h-3 w-3" />
                        <span className="max-w-[180px] truncate">{asset.title}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                <button
                  type="button"
                  onClick={() => setComposerOpen(false)}
                  className="h-[28px] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  data-testid="bible-version-create-submit-btn"
                  onClick={handleCreateRevision}
                  className="border border-transparent h-[28px] rounded-[4px] bg-[var(--accent-focus)] px-3.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                >
                  新版 {formatVersionLabel(revisions.length + 1)} を保存（反映はまだ行わない）
                </button>
              </div>
            </div>
          )}

          {/* Card 1: Before / After Revision Diff (Close Condition 1) */}
          {impactPreview && (
            <div
              data-testid="bible-version-diff-card"
              className="space-y-3 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <FileDiff className="h-4 w-4 text-[var(--accent-focus)]" />
                  <h3 className="text-[12px] font-bold text-[var(--text-primary)]">
                    変更前後の比較（説明・決まり・見本）
                  </h3>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <label className="flex items-center gap-1">
                    <span className="text-[10px] text-[var(--text-secondary)]">変更前</span>
                    <select
                      data-testid="bible-version-compare-from-select"
                      value={effectiveFromId}
                      onChange={(e) => setCompareFromId(e.target.value)}
                      className="h-[24px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 font-mono text-[10.5px] text-[var(--select-fg)]"
                    >
                      {revisions.map((rev) => (
                        <option key={rev.versionId} value={rev.versionId}>
                          {rev.label}（{rev.changeReason.slice(0, 18)}）
                        </option>
                      ))}
                    </select>
                  </label>
                  <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <label className="flex items-center gap-1">
                    <span className="text-[10px] text-[var(--text-secondary)]">
                      変更後（反映候補）
                    </span>
                    <select
                      data-testid="bible-version-compare-to-select"
                      value={effectiveToId}
                      onChange={(e) => setCompareToId(e.target.value)}
                      className="h-[24px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 font-mono text-[10.5px] text-[var(--select-fg)]"
                    >
                      {revisions.map((rev) => (
                        <option key={rev.versionId} value={rev.versionId}>
                          {rev.label}（{rev.changeReason.slice(0, 18)}）
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>

              {/* Change Summary Pills */}
              <div
                data-testid="bible-version-diff-summary-pills"
                className="flex flex-wrap items-center gap-1.5"
              >
                {impactPreview.diff.hasAnyChange ? (
                  impactPreview.diff.changeSummaryItems.map((pill) => (
                    <span
                      key={pill}
                      className="rounded-[3px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--badge-folder-def-fg)]"
                    >
                      {pill}
                    </span>
                  ))
                ) : (
                  <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                    選択中の2版（{impactPreview.diff.fromRevision.label} と{" "}
                    {impactPreview.diff.toRevision.label}
                    ）に差分はありません。新版を作成するとここで変更前後を比較できます。
                  </span>
                )}
              </div>

              {/* Side-by-side Description & Samples Diff */}
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {/* BEFORE (From Revision) */}
                <div
                  data-testid="bible-version-diff-before"
                  className="space-y-2.5 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
                    <span className="font-mono text-[11px] font-bold text-[var(--text-primary)]">
                      変更前: {impactPreview.diff.fromRevision.label}
                    </span>
                    <span className="truncate text-[10px] text-[var(--text-secondary)]">
                      {impactPreview.diff.fromRevision.changeReason}
                    </span>
                  </div>

                  <div className="space-y-1 text-[11px]">
                    <div className="text-[10px] font-semibold text-[var(--text-muted)]">
                      名称・要点
                    </div>
                    <div
                      className={`rounded-[3px] px-2 py-1 font-semibold ${
                        impactPreview.diff.titleDiff.changed
                          ? "border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--text-primary)]"
                          : "bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                      }`}
                    >
                      {impactPreview.diff.fromRevision.snapshot.title}
                    </div>
                    <p
                      className={`rounded-[3px] p-2 text-[10.5px] leading-relaxed ${
                        impactPreview.diff.summaryDiff.changed
                          ? "border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--text-primary)]"
                          : "bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {impactPreview.diff.fromRevision.snapshot.summary || "（要点なし）"}
                    </p>
                  </div>

                  {impactPreview.diff.fromRevision.snapshot.rules.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-semibold text-[var(--text-muted)]">
                        守るべき決まり（{impactPreview.diff.fromRevision.snapshot.rules.length} 件）
                      </div>
                      <ul className="space-y-1 text-[10.5px]">
                        {impactPreview.diff.fromRevision.snapshot.rules.map((rule) => {
                          const removed = impactPreview.diff.rulesDiff.removed.includes(rule);
                          return (
                            <li
                              key={rule}
                              className={`rounded-[3px] px-2 py-1 ${
                                removed
                                  ? "border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--badge-bonus-fg)] line-through"
                                  : "bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                              }`}
                            >
                              {removed ? "− " : "・"}
                              {rule}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-semibold text-[var(--text-muted)]">
                      見本（{impactPreview.diff.fromRevision.snapshot.linkedSamples.length} 件）
                    </div>
                    {impactPreview.diff.fromRevision.snapshot.linkedSamples.length === 0 ? (
                      <div className="rounded-[3px] bg-[var(--bg-canvas)] px-2 py-2 text-[10px] text-[var(--text-muted)]">
                        見本なし
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {impactPreview.diff.fromRevision.snapshot.linkedSamples.map((ref) => {
                          const isRemoved = impactPreview.diff.samplesDiff.removed.some(
                            (r) => r.assetId === ref.assetId,
                          );
                          return (
                            <SampleSnapshotCard
                              key={ref.assetId}
                              sample={ref}
                              libraryById={libraryById}
                              resolveAssetThumbUrl={resolveAssetThumbUrl}
                              badgeLabel={isRemoved ? "新では削除" : undefined}
                              badgeClass="border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--badge-bonus-fg)]"
                            />
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {/* AFTER (To Revision) */}
                <div
                  data-testid="bible-version-diff-after"
                  className="space-y-2.5 rounded-[5px] border border-[var(--accent-focus)]/60 bg-[var(--bg-surface)] p-3"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
                    <span className="font-mono text-[11px] font-bold text-[var(--accent-focus)]">
                      変更後: {impactPreview.diff.toRevision.label}
                    </span>
                    <span className="truncate text-[10px] text-[var(--text-secondary)]">
                      {impactPreview.diff.toRevision.changeReason}
                    </span>
                  </div>

                  <div className="space-y-1 text-[11px]">
                    <div className="text-[10px] font-semibold text-[var(--text-muted)]">
                      名称・要点
                    </div>
                    <div
                      className={`rounded-[3px] px-2 py-1 font-semibold ${
                        impactPreview.diff.titleDiff.changed
                          ? "border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--text-primary)]"
                          : "bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                      }`}
                    >
                      {impactPreview.diff.toRevision.snapshot.title}
                    </div>
                    <p
                      className={`rounded-[3px] p-2 text-[10.5px] leading-relaxed ${
                        impactPreview.diff.summaryDiff.changed
                          ? "border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--text-primary)]"
                          : "bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {impactPreview.diff.toRevision.snapshot.summary || "（要点なし）"}
                    </p>
                  </div>

                  {impactPreview.diff.toRevision.snapshot.rules.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-semibold text-[var(--text-muted)]">
                        守るべき決まり（{impactPreview.diff.toRevision.snapshot.rules.length} 件）
                      </div>
                      <ul className="space-y-1 text-[10.5px]">
                        {impactPreview.diff.toRevision.snapshot.rules.map((rule) => {
                          const added = impactPreview.diff.rulesDiff.added.includes(rule);
                          return (
                            <li
                              key={rule}
                              className={`rounded-[3px] px-2 py-1 ${
                                added
                                  ? "border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] font-medium text-[var(--badge-main-fg)]"
                                  : "bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                              }`}
                            >
                              {added ? "＋ " : "・"}
                              {rule}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-semibold text-[var(--text-muted)]">
                      見本（{impactPreview.diff.toRevision.snapshot.linkedSamples.length} 件）
                    </div>
                    {impactPreview.diff.toRevision.snapshot.linkedSamples.length === 0 ? (
                      <div className="rounded-[3px] bg-[var(--bg-canvas)] px-2 py-2 text-[10px] text-[var(--text-muted)]">
                        見本なし
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {impactPreview.diff.toRevision.snapshot.linkedSamples.map((ref) => {
                          const isAdded = impactPreview.diff.samplesDiff.added.some(
                            (r) => r.assetId === ref.assetId,
                          );
                          const isModified = impactPreview.diff.samplesDiff.modified.some(
                            (m) => m.after.assetId === ref.assetId,
                          );
                          return (
                            <SampleSnapshotCard
                              key={ref.assetId}
                              sample={ref}
                              libraryById={libraryById}
                              resolveAssetThumbUrl={resolveAssetThumbUrl}
                              badgeLabel={isAdded ? "追加見本" : isModified ? "メモ更新" : "継続"}
                              badgeClass={
                                isAdded
                                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--badge-main-fg)]"
                                  : isModified
                                    ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--badge-folder-def-fg)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                              }
                            />
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Card 2: Impacted Works / Episodes / Cuts & Selective Rollout (Close Conditions 1, 2, 3) */}
          {impactPreview && (
            <div
              data-testid="bible-version-impact-card"
              className="space-y-3 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5">
                    <Layers className="h-4 w-4 text-[var(--accent-focus)]" />
                    <h3 className="text-[12px] font-bold text-[var(--text-primary)]">
                      影響する作品・話・カット一覧と選択的反映
                    </h3>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 text-[10px]">
                    <span className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 tabular-nums text-[var(--text-primary)]">
                      全 {impactPreview.totalScopes} 件
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 font-semibold tabular-nums text-[var(--tone-amber-fg)]">
                      <Lock className="h-2.5 w-2.5" />
                      承認固定保護 {impactPreview.pinnedScopeCount} 件
                    </span>
                    {impactPreview.totalCutExceptionsPreserved > 0 && (
                      <span
                        data-testid="bible-version-cut-exceptions-badge"
                        className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 font-semibold tabular-nums text-[var(--badge-main-fg)]"
                      >
                        <ShieldCheck className="h-2.5 w-2.5" />
                        カット固有例外 {impactPreview.totalCutExceptionsPreserved}{" "}
                        件（反映後も保持）
                      </span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  data-testid="bible-version-add-scope-btn"
                  onClick={() => {
                    setNewScopeVersionId(revisions[0]?.versionId ?? "");
                    setAddScopeOpen((prev) => !prev);
                  }}
                  className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                >
                  <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
                  <span>作品・話を登録</span>
                </button>
              </div>

              {/* Inline Add Scope Form */}
              {addScopeOpen && (
                <div
                  data-testid="bible-version-add-scope-form"
                  className="grid grid-cols-1 gap-2 rounded-[5px] border border-[var(--accent-focus)]/60 bg-[var(--bg-surface)] p-2.5 md:grid-cols-12"
                >
                  <select
                    value={newScopeKind}
                    onChange={(e) => setNewScopeKind(e.target.value as AdoptionScopeKind)}
                    aria-label="登録単位"
                    className="h-[28px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[10.5px] text-[var(--select-fg)] md:col-span-2"
                  >
                    <option value="episode">各話</option>
                    <option value="project">作品</option>
                    <option value="scene">場面</option>
                  </select>
                  <input
                    type="text"
                    data-testid="bible-version-new-scope-title"
                    value={newScopeTitle}
                    onChange={(e) => setNewScopeTitle(e.target.value)}
                    placeholder="例: 第3話 夜の駅舎"
                    className="h-[28px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] md:col-span-3"
                  />
                  <select
                    value={newScopeVersionId}
                    onChange={(e) => setNewScopeVersionId(e.target.value)}
                    aria-label="初期採用版"
                    className="h-[28px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 font-mono text-[10.5px] text-[var(--select-fg)] md:col-span-2"
                  >
                    {revisions.map((rev) => (
                      <option key={rev.versionId} value={rev.versionId}>
                        採用版 {rev.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={newScopeReason}
                    onChange={(e) => setNewScopeReason(e.target.value)}
                    placeholder="採用理由（例: 公開承認済）"
                    className="h-[28px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)] md:col-span-3"
                  />
                  <div className="flex items-center justify-end gap-1.5 md:col-span-2">
                    <label className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={newScopePinned}
                        onChange={(e) => setNewScopePinned(e.target.checked)}
                      />
                      <span>固定</span>
                    </label>
                    <button
                      type="button"
                      data-testid="bible-version-new-scope-submit"
                      onClick={handleRegisterScope}
                      className="border border-transparent h-[26px] rounded-[3px] bg-[var(--accent-focus)] px-2.5 text-[10.5px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                    >
                      追加
                    </button>
                  </div>
                </div>
              )}

              {/* Impacted Scope Rows */}
              {impactPreview.impactedScopes.length === 0 ? (
                <div
                  data-testid="bible-version-no-adoptions"
                  className="rounded-[5px] border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] p-4 text-center text-[11px] text-[var(--text-secondary)]"
                >
                  まだ採用中の作品・話が登録されていません。「作品・話を登録」または左下の「改訂検証プリセット」から第1話・第2話を登録できます。
                </div>
              ) : (
                <div className="space-y-2">
                  {impactPreview.impactedScopes.map((item: RevisionImpactScopeItem) => {
                    const { record, currentRevision, isAlreadyOnTarget, protectedByPin } = item;
                    const checked = isScopeSelected(item);
                    const historyOpen = Boolean(expandedHistoryIds[record.recordId]);
                    const canRollback =
                      !protectedByPin &&
                      Boolean(
                        record.previousVersionId &&
                          revisions.some((r) => r.versionId === record.previousVersionId),
                      );
                    const prevLabel = record.previousVersionNumber
                      ? formatVersionLabel(record.previousVersionNumber)
                      : "前版";

                    return (
                      <div
                        key={record.recordId}
                        data-testid={`bible-version-scope-row-${record.scopeId}`}
                        className={`rounded-[5px] border p-3 transition-colors ${
                          protectedByPin
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)]"
                            : checked
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]/60"
                              : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex min-w-0 items-start gap-2.5">
                            <label className="mt-0.5 flex shrink-0 items-center">
                              <input
                                type="checkbox"
                                data-testid={`bible-version-select-scope-${record.scopeId}`}
                                disabled={protectedByPin || isAlreadyOnTarget}
                                checked={checked}
                                onChange={(e) =>
                                  setSelectionOverrides((prev) => ({
                                    ...prev,
                                    [`${effectiveToId}::${record.recordId}`]: e.target.checked,
                                  }))
                                }
                                title={
                                  protectedByPin
                                    ? "承認済み固定のため保護されています（反映対象から自動除外）"
                                    : isAlreadyOnTarget
                                      ? "すでにこの版を採用済みです"
                                      : `${impactPreview.diff.toRevision.label} を反映する対象に選択`
                                }
                                className="border border-transparent h-4 w-4 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                              />
                            </label>

                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                                  {ADOPTION_SCOPE_KIND_LABELS[record.scopeKind]}
                                </span>
                                <span className="text-[12px] font-bold text-[var(--text-primary)]">
                                  {record.scopeTitle}
                                </span>
                                <span
                                  data-testid={`bible-version-scope-adopted-${record.scopeId}`}
                                  className="rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--text-primary)]"
                                >
                                  採用中:{" "}
                                  {currentRevision?.label ??
                                    formatVersionLabel(record.adoptedVersionNumber)}
                                </span>
                                {protectedByPin ? (
                                  <span
                                    data-testid={`bible-version-scope-pinned-${record.scopeId}`}
                                    className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--tone-amber-fg)]"
                                  >
                                    <Lock className="h-2.5 w-2.5" />
                                    <span>承認済み固定（変更保護）</span>
                                  </span>
                                ) : (
                                  <span className="rounded-[3px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--badge-folder-def-fg)]">
                                    {record.statusLabel}
                                  </span>
                                )}
                                {isAlreadyOnTarget && (
                                  <span className="rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--badge-main-fg)]">
                                    反映済（{impactPreview.diff.toRevision.label}）
                                  </span>
                                )}
                              </div>

                              <div className="text-[10.5px] text-[var(--text-secondary)]">
                                <span className="font-medium text-[var(--text-primary)]">
                                  採用理由:
                                </span>{" "}
                                {record.adoptedReason || "記録なし"}
                                <span className="ml-2 text-[10px] text-[var(--text-muted)]">
                                  ({formatShortIso(record.adoptedAtIso)})
                                </span>
                              </div>

                              {/* Related Scenes & Cuts with #508 Cut Overrides */}
                              {(item.relatedScenes.length > 0 || item.relatedCuts.length > 0) && (
                                <div className="mt-1.5 space-y-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                                    <span>関連場面・カット:</span>
                                    {item.relatedScenes.map((sc) => (
                                      <span
                                        key={sc.sceneId}
                                        className="rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-0.5 text-[10px] text-[var(--badge-teaser-fg)]"
                                      >
                                        場面: {sc.title}
                                      </span>
                                    ))}
                                  </div>
                                  <div className="space-y-1">
                                    {item.relatedCuts.map((cut) => (
                                      <div
                                        key={cut.clipId}
                                        data-testid={`bible-version-cut-${cut.clipId}`}
                                        className="flex flex-wrap items-center gap-1.5 text-[10px]"
                                      >
                                        <span className="font-medium text-[var(--text-primary)]">
                                          ・{cut.clipName}
                                        </span>
                                        {cut.hasCutOverride ? (
                                          <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--badge-main-fg)]">
                                            <ShieldCheck className="h-2.5 w-2.5" />
                                            <span>
                                              カット固有例外保持（
                                              {cut.cutOverrideDetails.join(" / ")}）
                                            </span>
                                          </span>
                                        ) : (
                                          <span className="text-[10px] text-[var(--text-muted)]">
                                            （標準継承）
                                          </span>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Row Action Buttons */}
                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              data-testid={`bible-version-pin-toggle-${record.scopeId}`}
                              onClick={() => {
                                recordUndoBefore(
                                  `「${record.scopeTitle}」の${protectedByPin ? "固定解除" : "承認固定"}`,
                                );
                                bibleVersionActions.setScopePinned(
                                  record.recordId,
                                  !protectedByPin,
                                );
                              }}
                              className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium transition-colors ${
                                protectedByPin
                                  ? "border-[var(--tone-amber-border)] bg-[var(--bg-surface)] text-[var(--tone-amber-fg)] hover:bg-[var(--bg-hover)]"
                                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              {protectedByPin ? (
                                <>
                                  <Unlock className="h-3 w-3" />
                                  <span>固定を解除</span>
                                </>
                              ) : (
                                <>
                                  <Lock className="h-3 w-3" />
                                  <span>承認済み固定</span>
                                </>
                              )}
                            </button>

                            {canRollback && (
                              <button
                                type="button"
                                data-testid={`bible-version-rollback-${record.scopeId}`}
                                onClick={() => {
                                  recordUndoBefore(`「${record.scopeTitle}」の巻き戻し`);
                                  bibleVersionActions.rollbackScope({
                                    entryId: activeEntry.entryId,
                                    recordId: record.recordId,
                                  });
                                }}
                                className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                              >
                                <RotateCcw className="h-3 w-3 text-[var(--accent-focus)]" />
                                <span>この話だけ {prevLabel} へ戻す</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() =>
                                setExpandedHistoryIds((prev) => ({
                                  ...prev,
                                  [record.recordId]: !prev[record.recordId],
                                }))
                              }
                              className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                            >
                              <History className="h-3 w-3" />
                              <span>履歴 {record.adoptionHistory.length}</span>
                              {historyOpen ? (
                                <ChevronUp className="h-3 w-3" />
                              ) : (
                                <ChevronDown className="h-3 w-3" />
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Expandable Persistent Adoption History */}
                        {historyOpen && (
                          <div
                            data-testid={`bible-version-history-${record.scopeId}`}
                            className="mt-2.5 space-y-1 border-t border-[var(--border-subtle)] pt-2 text-[10px]"
                          >
                            <div className="font-semibold text-[var(--text-secondary)]">
                              永続採用履歴（編集履歴 Undo を消去しても残ります）
                            </div>
                            {[...record.adoptionHistory].reverse().map((h) => (
                              <div
                                key={h.id}
                                className="flex flex-wrap items-center gap-1.5 rounded-[3px] bg-[var(--bg-canvas)] px-2 py-1 text-[var(--text-secondary)]"
                              >
                                <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                  {formatShortIso(h.timestampIso)}
                                </span>
                                <span className="font-mono font-semibold text-[var(--text-primary)]">
                                  {h.fromVersionNumber
                                    ? `${formatVersionLabel(h.fromVersionNumber)} → ${formatVersionLabel(h.toVersionNumber)}`
                                    : formatVersionLabel(h.toVersionNumber)}
                                </span>
                                <span>{h.reason}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Selective Apply Footer Bar */}
              {impactPreview.impactedScopes.length > 0 && (
                <div
                  data-testid="bible-version-apply-bar"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
                >
                  <div className="flex min-w-[220px] flex-1 items-center gap-2">
                    <input
                      type="text"
                      data-testid="bible-version-apply-reason-input"
                      value={applyReason}
                      onChange={(e) => setApplyReason(e.target.value)}
                      placeholder={`反映理由メモ（任意・例: 第2話から ${impactPreview.diff.toRevision.label} を採用）`}
                      className="h-[28px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[10px] text-[var(--text-secondary)]">
                      承認固定 {impactPreview.pinnedScopeCount} 件は未変更のまま保護
                    </span>
                    <button
                      type="button"
                      data-testid="bible-version-apply-selected-btn"
                      disabled={checkedRecordIds.length === 0}
                      onClick={handleApplySelected}
                      className="border border-transparent inline-flex h-[28px] items-center gap-1.5 whitespace-nowrap rounded-[4px] bg-[var(--accent-focus)] px-3 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>
                        選択した {checkedRecordIds.length} 件へ{" "}
                        {impactPreview.diff.toRevision.label} を反映
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
