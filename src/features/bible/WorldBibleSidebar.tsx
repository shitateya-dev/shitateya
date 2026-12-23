import {
  AlertTriangle,
  BookMarked,
  Box,
  Building2,
  CheckSquare,
  Copy,
  Flag,
  Landmark,
  Layers,
  Link2,
  MapPin,
  Package,
  Palette,
  Plus,
  Scale,
  Search,
  ShieldCheck,
  Shirt,
  Sparkles,
  Tag,
  Trash2,
  User,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { isImeComposingKeyEvent } from "../../app/useStudioShortcuts";
import type { AssetLibraryEntryDto_Serialize } from "../../generated/bindings";
import {
  canUseSeriesScope,
  countMissingSamplesForEntry,
  getWorldBibleScopeLabel,
  normalizeWorldBibleTags,
  WORLD_BIBLE_KIND_META,
  WORLD_BIBLE_KIND_ORDER,
  type WorldBibleContext,
  type WorldBibleEntry,
  type WorldBibleEntryKind,
  type WorldBibleKindFilter,
  type WorldBibleScope,
  type WorldBibleScopeFilter,
} from "./worldBibleEngine";

const MAX_SEARCH_LENGTH = 200;
const MAX_BULK_TAG_LENGTH = 24;
const NOTICE_ELEMENT_ID = "world-bible-sidebar-notice";
const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:opacity-100 disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

type SidebarNotice = {
  readonly source: "search" | "bulkTag";
  readonly tone: "alert" | "status";
  readonly text: string;
};

function stripAndDetectControlChars(raw: string): { sanitized: string; hadControl: boolean } {
  let sanitized = "";
  let hadControl = false;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      hadControl = true;
      continue;
    }
    sanitized += raw[i];
  }
  return { sanitized, hadControl };
}

function buildUniqueKeys<T>(
  items: readonly T[],
  getKey: (item: T) => string,
): Array<{ item: T; key: string }> {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = getKey(item);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { item, key: count === 0 ? base : `${base}::dup${count}` };
  });
}

export function WorldBibleKindIcon({
  kind,
  className = "h-3.5 w-3.5",
}: {
  kind: WorldBibleEntryKind;
  className?: string;
}) {
  switch (kind) {
    case "character":
      return <User className={className} strokeWidth={1.7} />;
    case "organization":
      return <Building2 className={className} strokeWidth={1.7} />;
    case "nation":
      return <Flag className={className} strokeWidth={1.7} />;
    case "culture":
      return <Landmark className={className} strokeWidth={1.7} />;
    case "world_rule":
      return <Scale className={className} strokeWidth={1.7} />;
    case "costume":
      return <Shirt className={className} strokeWidth={1.7} />;
    case "location":
      return <MapPin className={className} strokeWidth={1.7} />;
    case "prop":
      return <Box className={className} strokeWidth={1.7} />;
    case "product":
      return <Package className={className} strokeWidth={1.7} />;
    case "art_style":
      return <Palette className={className} strokeWidth={1.7} />;
    case "brand_rule":
      return <ShieldCheck className={className} strokeWidth={1.7} />;
    default:
      return <BookMarked className={className} strokeWidth={1.7} />;
  }
}

export interface WorldBibleSidebarProps {
  context: WorldBibleContext;
  allVisibleEntries: readonly WorldBibleEntry[];
  filteredEntries: readonly WorldBibleEntry[];
  selectedEntryId: string | null;
  duplicateTitleKeys: ReadonlySet<string>;
  kindCounts: Readonly<Record<WorldBibleKindFilter, number>>;
  missingEntryCount: number;
  scopeFilter: WorldBibleScopeFilter;
  kindFilter: WorldBibleKindFilter;
  tagFilter?: string | null;
  availableTags?: readonly { readonly tag: string; readonly count: number }[];
  selectedEntryIds?: readonly string[];
  searchText: string;
  onlyWithMissingSamples: boolean;
  libraryEntries: readonly AssetLibraryEntryDto_Serialize[];
  versionBadgeByEntryId?: Readonly<
    Record<string, { readonly latestLabel: string; readonly pinnedCount: number }>
  >;
  onSelectEntry: (entryId: string) => void;
  onChangeScopeFilter: (scope: WorldBibleScopeFilter) => void;
  onChangeKindFilter: (kind: WorldBibleKindFilter) => void;
  onChangeTagFilter?: (tag: string | null) => void;
  onToggleEntrySelection?: (entryId: string) => void;
  onSelectAllVisible?: (entryIds: readonly string[]) => void;
  onClearSelection?: () => void;
  onBulkSetScope?: (entryIds: readonly string[], scope: WorldBibleScope) => void;
  onBulkAddTag?: (entryIds: readonly string[], tag: string) => void;
  onBulkRemoveTag?: (entryIds: readonly string[], tag: string) => void;
  onBulkDuplicate?: (entryIds: readonly string[]) => void;
  onBulkRemove?: (entryIds: readonly string[]) => void;
  onChangeSearchText: (text: string) => void;
  onToggleOnlyMissing: () => void;
  onClearFilters: () => void;
  onCreateEntry: (kind: WorldBibleEntryKind) => void;
  onLoadStarterEntries?: () => void;
}

export function WorldBibleSidebar({
  context,
  allVisibleEntries,
  filteredEntries,
  selectedEntryId,
  duplicateTitleKeys,
  kindCounts,
  missingEntryCount,
  scopeFilter,
  kindFilter,
  tagFilter = null,
  availableTags = [],
  selectedEntryIds = [],
  searchText,
  onlyWithMissingSamples,
  libraryEntries,
  versionBadgeByEntryId,
  onSelectEntry,
  onChangeScopeFilter,
  onChangeKindFilter,
  onChangeTagFilter,
  onToggleEntrySelection,
  onSelectAllVisible,
  onClearSelection,
  onBulkSetScope,
  onBulkAddTag,
  onBulkRemoveTag,
  onBulkDuplicate,
  onBulkRemove,
  onChangeSearchText,
  onToggleOnlyMissing,
  onClearFilters,
  onCreateEntry,
  onLoadStarterEntries,
}: WorldBibleSidebarProps) {
  const [bulkTagDraft, setBulkTagDraft] = useState("");
  const [notice, setNotice] = useState<SidebarNotice | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const bulkTagInputRef = useRef<HTMLInputElement | null>(null);
  const searchTextRef = useRef(searchText);
  searchTextRef.current = searchText;
  const bulkTagDraftRef = useRef(bulkTagDraft);
  bulkTagDraftRef.current = bulkTagDraft;
  const onChangeSearchTextRef = useRef(onChangeSearchText);
  onChangeSearchTextRef.current = onChangeSearchText;
  const preserveEmptySearchNoticeRef = useRef(false);

  // Clear stale search-origin notices when searchText becomes empty externally or via Backspace,
  // while preserving a control-character alert that itself stripped the search text to "".
  useEffect(() => {
    if (searchText.length === 0) {
      if (preserveEmptySearchNoticeRef.current) {
        preserveEmptySearchNoticeRef.current = false;
        return;
      }
      setNotice((prev) => (prev?.source === "search" ? null : prev));
    } else {
      preserveEmptySearchNoticeRef.current = false;
    }
  }, [searchText]);

  // Clear stale bulkTag-origin notices when selection is cleared.
  useEffect(() => {
    if (selectedEntryIds.length === 0) {
      setNotice((prev) => (prev?.source === "bulkTag" ? null : prev));
    }
  }, [selectedEntryIds.length]);

  // Handle Escape on search/bulk-tag inputs in capture phase so non-empty drafts clear cleanly
  // before bubbling or downstream capture listeners fire (leaving empty inputs to propagate).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleCaptureKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (isImeComposingKeyEvent(event) || event.repeat) return;
      const activeEl = typeof document !== "undefined" ? document.activeElement : null;
      if (activeEl && activeEl === searchInputRef.current && searchTextRef.current.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        preserveEmptySearchNoticeRef.current = false;
        setNotice((prev) => (prev?.source === "search" ? null : prev));
        onChangeSearchTextRef.current("");
        return;
      }
      if (activeEl && activeEl === bulkTagInputRef.current && bulkTagDraftRef.current.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        setNotice((prev) => (prev?.source === "bulkTag" ? null : prev));
        setBulkTagDraft("");
      }
    };
    window.addEventListener("keydown", handleCaptureKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleCaptureKeyDown, true);
    };
  }, []);

  const handleSearchChange = useCallback(
    (raw: string) => {
      const { sanitized, hadControl } = stripAndDetectControlChars(raw);
      const exceeded = sanitized.length > MAX_SEARCH_LENGTH;
      const finalText = exceeded ? sanitized.slice(0, MAX_SEARCH_LENGTH) : sanitized;

      if (hadControl && exceeded) {
        preserveEmptySearchNoticeRef.current = false;
        setNotice({
          source: "search",
          tone: "alert",
          text: `検索語に制御文字が含まれており除去しました。また ${MAX_SEARCH_LENGTH} 文字の上限を超えたため切り詰めました。`,
        });
      } else if (hadControl) {
        preserveEmptySearchNoticeRef.current =
          finalText.length === 0 && searchTextRef.current.length > 0;
        setNotice({
          source: "search",
          tone: "alert",
          text: "検索語に制御文字は入力できません（自動除去しました）。",
        });
      } else if (exceeded) {
        preserveEmptySearchNoticeRef.current = false;
        setNotice({
          source: "search",
          tone: "alert",
          text: `検索語は ${MAX_SEARCH_LENGTH} 文字以内で入力してください（${MAX_SEARCH_LENGTH} 文字に切り詰めました）。`,
        });
      } else if (finalText.length > 0 && finalText.trim().length === 0) {
        preserveEmptySearchNoticeRef.current = false;
        setNotice({
          source: "search",
          tone: "status",
          text: "空白のみの検索条件です（絞り込みには適用されません）。",
        });
      } else {
        preserveEmptySearchNoticeRef.current = false;
        setNotice((prev) => (prev?.source === "search" ? null : prev));
      }

      onChangeSearchText(finalText);
    },
    [onChangeSearchText],
  );

  const handleClearSearch = useCallback(() => {
    preserveEmptySearchNoticeRef.current = false;
    setNotice((prev) => (prev?.source === "search" ? null : prev));
    onChangeSearchText("");
  }, [onChangeSearchText]);

  const handleBulkTagAction = useCallback(
    (mode: "add" | "remove") => {
      const raw = bulkTagDraft;
      const { hadControl } = stripAndDetectControlChars(raw);
      const trimmed = raw.trim();
      if (hadControl) {
        setNotice({
          source: "bulkTag",
          tone: "alert",
          text: "タグ名に制御文字は使用できません。",
        });
        return;
      }
      if (!trimmed) {
        setNotice({
          source: "bulkTag",
          tone: "alert",
          text: "一括操作するタグ名を入力してください。",
        });
        return;
      }
      if (trimmed.length > MAX_BULK_TAG_LENGTH) {
        setNotice({
          source: "bulkTag",
          tone: "alert",
          text: `タグ名は ${MAX_BULK_TAG_LENGTH} 文字以内で入力してください。`,
        });
        return;
      }
      if (mode === "add") {
        onBulkAddTag?.(selectedEntryIds, trimmed);
        setNotice({
          source: "bulkTag",
          tone: "status",
          text: `選択中の ${selectedEntryIds.length} 件へタグ「${trimmed}」の付与を実行しました。`,
        });
      } else {
        onBulkRemoveTag?.(selectedEntryIds, trimmed);
        setNotice({
          source: "bulkTag",
          tone: "status",
          text: `選択中の ${selectedEntryIds.length} 件からタグ「${trimmed}」の削除を実行しました。`,
        });
      }
      setBulkTagDraft("");
    },
    [bulkTagDraft, onBulkAddTag, onBulkRemoveTag, selectedEntryIds],
  );

  const seriesEnabled = canUseSeriesScope(context);
  const seriesCount = allVisibleEntries.filter((e) => e.scope === "series").length;
  const projectCount = allVisibleEntries.filter((e) => e.scope === "project").length;
  const selectedIdSet = new Set(selectedEntryIds);
  const hasMultiSelect = Boolean(onToggleEntrySelection);
  const hasActiveFilter =
    scopeFilter !== "all" ||
    kindFilter !== "all" ||
    Boolean(tagFilter) ||
    searchText.trim().length > 0 ||
    onlyWithMissingSamples;

  const quickCreateKind: WorldBibleEntryKind = kindFilter !== "all" ? kindFilter : "character";
  const searchHasError = notice?.source === "search" && notice.tone === "alert";
  const bulkTagHasError = notice?.source === "bulkTag" && notice.tone === "alert";
  const keyedTags = buildUniqueKeys(availableTags, (item) => item.tag);
  const keyedEntries = buildUniqueKeys(filteredEntries, (entry) => entry.entryId);

  return (
    <aside
      data-testid="world-bible-sidebar"
      aria-label="設定資料の一覧と絞り込み"
      className="flex w-[min(220px,56vw)] min-w-0 shrink-0 flex-col overflow-hidden border-r border-[var(--border-default)] bg-[var(--bg-panel)] sm:w-[280px] md:w-[320px] xl:w-[360px]"
    >
      {/* Scope Switcher + Search */}
      <div className="shrink-0 space-y-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] p-2 sm:p-2.5">
        {/* Scope Tabs */}
        <fieldset
          aria-label="表示スコープ"
          className="m-0 flex flex-wrap gap-0.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-[2px] sm:grid sm:grid-cols-3"
        >
          {(
            [
              { id: "all", label: "すべて", count: allVisibleEntries.length },
              { id: "series", label: "シリーズ共通", count: seriesCount },
              { id: "project", label: "この作品", count: projectCount },
            ] as const
          ).map((tab) => {
            const active = scopeFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`world-bible-scope-filter-${tab.id}`}
                aria-pressed={active}
                onClick={() => onChangeScopeFilter(tab.id)}
                className={`flex h-[24px] min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[3px] px-1.5 text-[10px] font-medium transition-colors sm:flex-1 sm:text-[11px] ${
                  active
                    ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="truncate">{tab.label}</span>
                <span className="shrink-0 tabular-nums text-[10px]">{tab.count}</span>
              </button>
            );
          })}
        </fieldset>

        {/* Active Scope Notice */}
        <div
          data-testid="world-bible-scope-banner"
          className="flex min-w-0 items-center justify-between gap-1.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
        >
          <span className="flex min-w-0 items-center gap-1 truncate">
            <Layers className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span className="truncate">
              {seriesEnabled
                ? `シリーズ「${context.seriesTitle || context.seriesId}」＋この作品`
                : `単発作品「${context.projectTitle || "現在の作品"}」（別案件と分離）`}
            </span>
          </span>
        </div>

        {/* Search Input */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            ref={searchInputRef}
            type="text"
            aria-label="設定資料を検索"
            aria-invalid={searchHasError ? "true" : undefined}
            aria-describedby={searchHasError ? NOTICE_ELEMENT_ID : undefined}
            data-testid="world-bible-search-input"
            value={searchText}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="名称・区別メモ・決まり・見本名で検索..."
            className={`h-[28px] w-full rounded-[4px] border bg-[var(--bg-canvas)] pl-7 pr-7 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
              searchHasError
                ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
            }`}
          />
          {searchText && (
            <button
              type="button"
              aria-label="検索語をクリア"
              onClick={handleClearSearch}
              className="absolute right-1.5 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {/* Single Exclusive Sidebar Notice (alert / status mutually exclusive) */}
        {notice && (
          <div
            id={NOTICE_ELEMENT_ID}
            role={notice.tone === "alert" ? "alert" : "status"}
            aria-live={notice.tone === "alert" ? "assertive" : "polite"}
            data-testid="world-bible-sidebar-notice"
            className={`flex min-w-0 items-start justify-between gap-2 rounded-[4px] border px-2 py-1.5 text-[11px] leading-snug ${
              notice.tone === "alert"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
            }`}
          >
            <span className="min-w-0 break-words">{notice.text}</span>
            <button
              type="button"
              aria-label="通知を閉じる"
              onClick={() => setNotice(null)}
              className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              閉じる
            </button>
          </div>
        )}

        {/* Kind Filter Chips */}
        <div data-testid="world-bible-kind-filters" className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="world-bible-kind-chip-all"
            aria-pressed={kindFilter === "all"}
            onClick={() => onChangeKindFilter("all")}
            className={`inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-1.5 text-[10px] font-medium transition-colors ${
              kindFilter === "all"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span>全種類</span>
            <span className="tabular-nums">{kindCounts.all}</span>
          </button>
          {WORLD_BIBLE_KIND_ORDER.map((kind) => {
            const meta = WORLD_BIBLE_KIND_META[kind];
            const active = kindFilter === kind;
            const count = kindCounts[kind];
            return (
              <button
                key={kind}
                type="button"
                data-testid={`world-bible-kind-chip-${kind}`}
                aria-pressed={active}
                onClick={() => onChangeKindFilter(kind)}
                title={meta.labelJa}
                className={`inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-1.5 text-[10px] font-medium transition-colors ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <WorldBibleKindIcon kind={kind} className="h-3 w-3 shrink-0" />
                <span>{meta.shortLabelJa}</span>
                {count > 0 && <span className="tabular-nums">{count}</span>}
              </button>
            );
          })}
        </div>

        {/* Custom Tag Filter Chips */}
        {keyedTags.length > 0 && onChangeTagFilter && (
          <div data-testid="world-bible-tag-filters" className="flex flex-wrap items-center gap-1">
            <Tag className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            <button
              type="button"
              data-testid="world-bible-tag-chip-all"
              aria-pressed={!tagFilter}
              onClick={() => onChangeTagFilter(null)}
              className={`inline-flex h-[20px] items-center whitespace-nowrap rounded-[3px] border px-1.5 text-[10px] font-medium transition-colors ${
                !tagFilter
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              全タグ
            </button>
            {keyedTags.map(({ item, key }) => {
              const active = tagFilter?.toLowerCase() === item.tag.toLowerCase();
              return (
                <button
                  key={key}
                  type="button"
                  data-testid={`world-bible-tag-chip-${item.tag}`}
                  aria-pressed={active}
                  onClick={() => onChangeTagFilter(active ? null : item.tag)}
                  className={`inline-flex h-[20px] max-w-full items-center gap-1 whitespace-nowrap rounded-[3px] border px-1.5 text-[10px] font-medium transition-colors ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span className="max-w-[110px] truncate">{item.tag}</span>
                  <span className="shrink-0 tabular-nums text-[var(--text-muted)]">
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Multi-select controls */}
        {hasMultiSelect && filteredEntries.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
            <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
              <CheckSquare className="h-3 w-3 shrink-0" />
              <span className="tabular-nums">
                複数選択 ({selectedEntryIds.length}/{filteredEntries.length})
              </span>
            </span>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="world-bible-select-all-btn"
                onClick={() => onSelectAllVisible?.(filteredEntries.map((entry) => entry.entryId))}
                className="whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                表示中全選択
              </button>
              {selectedEntryIds.length > 0 && (
                <button
                  type="button"
                  data-testid="world-bible-clear-selection-btn"
                  onClick={() => onClearSelection?.()}
                  className="whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  解除
                </button>
              )}
            </div>
          </div>
        )}

        {/* Missing sample filter alert chip */}
        {missingEntryCount > 0 && (
          <button
            type="button"
            data-testid="world-bible-missing-filter-btn"
            aria-pressed={onlyWithMissingSamples}
            onClick={onToggleOnlyMissing}
            className={`flex w-full min-w-0 items-center justify-between gap-1.5 rounded-[4px] border px-2 py-1 text-[11px] font-medium transition-colors ${
              onlyWithMissingSamples
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg-strong)] text-[var(--tone-amber-fg)] ring-1 ring-inset ring-[var(--tone-amber-border)]"
                : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)]"
            }`}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">見本未検出のある設定のみ表示</span>
            </span>
            <span className="shrink-0 whitespace-nowrap rounded bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-bold tabular-nums">
              {missingEntryCount} 件
            </span>
          </button>
        )}

        {selectedEntryIds.length > 0 && (
          <div
            data-testid="world-bible-bulk-bar"
            className="space-y-1.5 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] p-2 text-[10px]"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="font-semibold text-[var(--text-primary)]">
                {selectedEntryIds.length} 件を一括操作
              </span>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  data-testid="world-bible-bulk-duplicate-btn"
                  onClick={() => onBulkDuplicate?.(selectedEntryIds)}
                  className="inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Copy className="h-2.5 w-2.5" />
                  <span>複製</span>
                </button>
                <button
                  type="button"
                  data-testid="world-bible-bulk-delete-btn"
                  onClick={() => onBulkRemove?.(selectedEntryIds)}
                  className="inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 text-[10px] font-semibold text-[var(--btn-danger-fg)] transition-colors enabled:hover:bg-[var(--btn-danger-bg-hover)]"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                  <span>削除</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={!seriesEnabled}
                title={seriesEnabled ? undefined : "単発作品ではシリーズ共通へ変更できません"}
                data-testid="world-bible-bulk-scope-series-btn"
                onClick={() => onBulkSetScope?.(selectedEntryIds, "series")}
                className={`h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                シリーズ共通へ
              </button>
              <button
                type="button"
                data-testid="world-bible-bulk-scope-project-btn"
                onClick={() => onBulkSetScope?.(selectedEntryIds, "project")}
                className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                この作品のみへ
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <input
                ref={bulkTagInputRef}
                type="text"
                aria-label="一括タグ名"
                aria-invalid={bulkTagHasError ? "true" : undefined}
                aria-describedby={bulkTagHasError ? NOTICE_ELEMENT_ID : undefined}
                data-testid="world-bible-bulk-tag-input"
                value={bulkTagDraft}
                onChange={(e) => setBulkTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e) || e.repeat) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleBulkTagAction("add");
                  }
                }}
                placeholder="タグ名"
                className={`h-[22px] min-w-[72px] flex-1 rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none ${
                  bulkTagHasError
                    ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                }`}
              />
              <button
                type="button"
                data-testid="world-bible-bulk-tag-add-btn"
                onClick={() => handleBulkTagAction("add")}
                className="h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                + タグ
              </button>
              <button
                type="button"
                data-testid="world-bible-bulk-tag-remove-btn"
                onClick={() => handleBulkTagAction("remove")}
                className="h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                - タグ
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Article List */}
      <div
        data-testid="world-bible-entry-list"
        className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2"
      >
        {keyedEntries.length === 0 ? (
          <div
            data-testid="world-bible-empty-list"
            className="flex flex-col items-center justify-center gap-2.5 rounded-[6px] border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] p-3 text-center sm:p-4"
          >
            <BookMarked className="h-6 w-6 text-[var(--text-muted)]" strokeWidth={1.5} />
            <div className="space-y-1">
              <p className="text-[12px] font-semibold text-[var(--text-primary)]">
                {allVisibleEntries.length === 0
                  ? "まだ設定資料がありません"
                  : "条件に一致する設定がありません"}
              </p>
              <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                {allVisibleEntries.length === 0
                  ? "人物・衣装・場所・小物・商品・画風・ブランドの決まりから、今の作品に必要な項目だけ登録できます。"
                  : "絞り込み条件を変更するか、新しい設定を追加してください。"}
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-1.5">
              {hasActiveFilter && (
                <button
                  type="button"
                  data-testid="world-bible-clear-filters-btn"
                  onClick={onClearFilters}
                  className="h-[26px] whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  絞り込みを解除
                </button>
              )}
              <button
                type="button"
                data-testid="world-bible-empty-add-btn"
                onClick={() => onCreateEntry(quickCreateKind)}
                className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[4px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] transition-opacity enabled:hover:opacity-90"
              >
                <Plus className="h-3 w-3 shrink-0" />
                <span>新しい設定を追加</span>
              </button>
              {allVisibleEntries.length === 0 && onLoadStarterEntries && (
                <button
                  type="button"
                  data-testid="world-bible-load-starter-btn"
                  onClick={onLoadStarterEntries}
                  className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                  <span>見本付きサンプルを読む</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          keyedEntries.map(({ item: entry, key }) => {
            const isSelected = entry.entryId === selectedEntryId;
            const isChecked = selectedIdSet.has(entry.entryId);
            const entryTags = normalizeWorldBibleTags(entry.tags);
            const kindMeta = WORLD_BIBLE_KIND_META[entry.kind];
            const isDuplicate = duplicateTitleKeys.has(entry.title.trim().toLowerCase());
            const missingCount = countMissingSamplesForEntry(entry, libraryEntries);
            const versionBadge = versionBadgeByEntryId?.[entry.entryId];
            return (
              <div
                key={key}
                className={`flex min-w-0 items-start gap-1.5 rounded-[5px] border p-2 transition-colors ${
                  isSelected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {hasMultiSelect && (
                  <input
                    type="checkbox"
                    aria-label={`${entry.title}を選択`}
                    data-testid={`world-bible-select-checkbox-${entry.entryId}`}
                    checked={isChecked}
                    onChange={() => onToggleEntrySelection?.(entry.entryId)}
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer accent-[var(--accent-focus)]"
                  />
                )}
                <button
                  type="button"
                  data-testid={`world-bible-entry-item-${entry.entryId}`}
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => onSelectEntry(entry.entryId)}
                  className="block min-w-0 flex-1 text-left"
                >
                  {/* Badges row */}
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
                    <div className="flex flex-wrap items-center gap-1">
                      <span
                        className={`inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${kindMeta.badgeClass}`}
                      >
                        <WorldBibleKindIcon kind={entry.kind} className="h-2.5 w-2.5 shrink-0" />
                        <span>{kindMeta.shortLabelJa}</span>
                      </span>
                      <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                        {getWorldBibleScopeLabel(entry.scope)}
                      </span>
                      {versionBadge && (
                        <span className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--text-primary)]">
                          {versionBadge.latestLabel}
                        </span>
                      )}
                      {isDuplicate && (
                        <span
                          data-testid={`world-bible-duplicate-badge-${entry.entryId}`}
                          className="rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-amber-fg)]"
                        >
                          同名あり
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Title & Disambiguation */}
                  <div className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                    {entry.title}
                  </div>
                  {entry.disambiguationTag && (
                    <div
                      data-testid={`world-bible-disambig-${entry.entryId}`}
                      className="mt-0.5 truncate text-[11px] font-medium text-[var(--tone-blue-fg)]"
                    >
                      区別: {entry.disambiguationTag}
                    </div>
                  )}

                  {/* Summary preview */}
                  {entry.summary && (
                    <p className="mt-1 line-clamp-2 break-words text-[11px] leading-snug text-[var(--text-secondary)]">
                      {entry.summary}
                    </p>
                  )}

                  {/* Custom Tags */}
                  {entryTags.length > 0 && (
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {entryTags.slice(0, 3).map((tag) => (
                        <span
                          key={tag}
                          className="inline-flex max-w-full items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0 text-[10px] text-[var(--text-secondary)]"
                        >
                          <Tag className="h-2.5 w-2.5 shrink-0 text-[var(--text-muted)]" />
                          <span className="max-w-[90px] truncate">{tag}</span>
                        </span>
                      ))}
                      {entryTags.length > 3 && (
                        <span className="text-[10px] text-[var(--text-muted)]">
                          +{entryTags.length - 3}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Footer counts */}
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-1 tabular-nums">
                      <Link2 className="h-3 w-3 shrink-0" />
                      <span>見本 {entry.linkedSamples.length} 件</span>
                    </span>
                    {entry.rules.length > 0 && (
                      <span className="tabular-nums">決まり {entry.rules.length} 件</span>
                    )}
                    {missingCount > 0 && (
                      <span
                        data-testid={`world-bible-missing-badge-${entry.entryId}`}
                        className="inline-flex items-center gap-1 rounded bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-amber-fg)]"
                      >
                        <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                        <span>未検出 {missingCount}</span>
                      </span>
                    )}
                  </div>
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* Bottom Quick-Add Bar */}
      <div className="shrink-0 border-t border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
        <button
          type="button"
          data-testid="world-bible-add-entry-btn"
          onClick={() => onCreateEntry(quickCreateKind)}
          className="flex h-[30px] w-full items-center justify-center gap-1.5 rounded-[4px] border border-transparent bg-[var(--accent-focus)] px-3 text-[12px] font-semibold text-[var(--accent-on-solid)] transition-opacity enabled:hover:opacity-90"
        >
          <Plus className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} />
          <span className="truncate">
            新しい設定を追加
            {kindFilter !== "all" ? `（${WORLD_BIBLE_KIND_META[kindFilter].shortLabelJa}）` : ""}
          </span>
        </button>
      </div>
    </aside>
  );
}
