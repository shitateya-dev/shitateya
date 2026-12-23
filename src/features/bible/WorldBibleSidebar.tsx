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
import { useState } from "react";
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

  return (
    <aside
      data-testid="world-bible-sidebar"
      aria-label="設定資料の一覧と絞り込み"
      className="flex w-[320px] shrink-0 flex-col overflow-hidden border-r border-[var(--border-default)] bg-[var(--bg-panel)] xl:w-[360px]"
    >
      {/* Scope Switcher + Search */}
      <div className="shrink-0 space-y-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
        {/* Scope Tabs */}
        <fieldset
          aria-label="表示スコープ"
          className="m-0 grid grid-cols-3 gap-0.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-[2px]"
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
                className={`flex h-[24px] items-center justify-center gap-1 whitespace-nowrap rounded-[3px] px-1.5 text-[10.5px] font-medium transition-colors ${
                  active
                    ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span>{tab.label}</span>
                <span className="tabular-nums text-[10px]">{tab.count}</span>
              </button>
            );
          })}
        </fieldset>

        {/* Active Scope Notice */}
        <div
          data-testid="world-bible-scope-banner"
          className="flex items-center justify-between gap-1.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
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
            type="text"
            data-testid="world-bible-search-input"
            value={searchText}
            onChange={(e) => onChangeSearchText(e.target.value)}
            placeholder="名称・区別メモ・決まり・見本名で検索..."
            className="h-[28px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-7 pr-7 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
          {searchText && (
            <button
              type="button"
              aria-label="検索語をクリア"
              onClick={() => onChangeSearchText("")}
              className="absolute right-1.5 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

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
        {availableTags.length > 0 && onChangeTagFilter && (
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
            {availableTags.map((item) => {
              const active = tagFilter?.toLowerCase() === item.tag.toLowerCase();
              return (
                <button
                  key={item.tag}
                  type="button"
                  data-testid={`world-bible-tag-chip-${item.tag}`}
                  aria-pressed={active}
                  onClick={() => onChangeTagFilter(active ? null : item.tag)}
                  className={`inline-flex h-[20px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-1.5 text-[10px] font-medium transition-colors ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span className="max-w-[110px] truncate">{item.tag}</span>
                  <span className="tabular-nums text-[var(--text-muted)]">{item.count}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Multi-select controls */}
        {hasMultiSelect && filteredEntries.length > 0 && (
          <div className="flex items-center justify-between gap-1.5 text-[10px]">
            <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
              <CheckSquare className="h-3 w-3" />
              <span>
                複数選択 ({selectedEntryIds.length}/{filteredEntries.length})
              </span>
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="world-bible-select-all-btn"
                onClick={() => onSelectAllVisible?.(filteredEntries.map((entry) => entry.entryId))}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                表示中全選択
              </button>
              {selectedEntryIds.length > 0 && (
                <button
                  type="button"
                  data-testid="world-bible-clear-selection-btn"
                  onClick={() => onClearSelection?.()}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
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
            className={`flex w-full items-center justify-between rounded-[4px] border px-2 py-1 text-[10.5px] font-medium transition-colors ${
              onlyWithMissingSamples
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)]"
            }`}
          >
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>見本未検出のある設定のみ表示</span>
            </span>
            <span className="rounded bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-bold tabular-nums">
              {missingEntryCount} 件
            </span>
          </button>
        )}
        {selectedEntryIds.length > 0 && (
          <div
            data-testid="world-bible-bulk-bar"
            className="space-y-1.5 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] p-2 text-[10px]"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="font-semibold text-[var(--text-primary)]">
                {selectedEntryIds.length} 件を一括操作
              </span>
              <div className="flex items-center gap-1">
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
                  className="inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 text-[10px] font-semibold text-[var(--btn-danger-fg)] enabled:hover:brightness-110"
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
                data-testid="world-bible-bulk-scope-series-btn"
                onClick={() => onBulkSetScope?.(selectedEntryIds, "series")}
                className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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

            <div className="flex items-center gap-1">
              <input
                type="text"
                aria-label="一括タグ名"
                data-testid="world-bible-bulk-tag-input"
                value={bulkTagDraft}
                onChange={(e) => setBulkTagDraft(e.target.value)}
                placeholder="タグ名"
                maxLength={24}
                className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              />
              <button
                type="button"
                data-testid="world-bible-bulk-tag-add-btn"
                onClick={() => {
                  if (!bulkTagDraft.trim()) return;
                  onBulkAddTag?.(selectedEntryIds, bulkTagDraft);
                  setBulkTagDraft("");
                }}
                className="h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                + タグ
              </button>
              <button
                type="button"
                data-testid="world-bible-bulk-tag-remove-btn"
                onClick={() => {
                  if (!bulkTagDraft.trim()) return;
                  onBulkRemoveTag?.(selectedEntryIds, bulkTagDraft);
                  setBulkTagDraft("");
                }}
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
        {filteredEntries.length === 0 ? (
          <div
            data-testid="world-bible-empty-list"
            className="flex flex-col items-center justify-center gap-2.5 rounded-[6px] border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] p-4 text-center"
          >
            <BookMarked className="h-6 w-6 text-[var(--text-muted)]" strokeWidth={1.5} />
            <div className="space-y-1">
              <p className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                {allVisibleEntries.length === 0
                  ? "まだ設定資料がありません"
                  : "条件に一致する設定がありません"}
              </p>
              <p className="text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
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
                  className="h-[26px] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  絞り込みを解除
                </button>
              )}
              <button
                type="button"
                data-testid="world-bible-empty-add-btn"
                onClick={() => onCreateEntry(quickCreateKind)}
                className="border border-transparent flex h-[26px] items-center gap-1 rounded-[4px] bg-[var(--accent-focus)] px-2.5 text-[10.5px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
              >
                <Plus className="h-3 w-3" />
                <span>新しい設定を追加</span>
              </button>
              {allVisibleEntries.length === 0 && onLoadStarterEntries && (
                <button
                  type="button"
                  data-testid="world-bible-load-starter-btn"
                  onClick={onLoadStarterEntries}
                  className="flex h-[26px] items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[10.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Sparkles className="h-3 w-3 text-[var(--accent-focus)]" />
                  <span>見本付きサンプルを読む</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          filteredEntries.map((entry) => {
            const isSelected = entry.entryId === selectedEntryId;
            const isChecked = selectedIdSet.has(entry.entryId);
            const entryTags = normalizeWorldBibleTags(entry.tags);
            const kindMeta = WORLD_BIBLE_KIND_META[entry.kind];
            const isDuplicate = duplicateTitleKeys.has(entry.title.trim().toLowerCase());
            const missingCount = countMissingSamplesForEntry(entry, libraryEntries);
            const versionBadge = versionBadgeByEntryId?.[entry.entryId];
            return (
              <div
                key={entry.entryId}
                className={`flex items-start gap-1.5 rounded-[5px] border p-2 transition-colors ${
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
                        <WorldBibleKindIcon kind={entry.kind} className="h-2.5 w-2.5" />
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
                      className="mt-0.5 truncate text-[10.5px] font-medium text-[var(--tone-blue-fg)]"
                    >
                      区別: {entry.disambiguationTag}
                    </div>
                  )}

                  {/* Summary preview */}
                  {entry.summary && (
                    <p className="mt-1 line-clamp-2 text-[10.5px] leading-snug text-[var(--text-secondary)]">
                      {entry.summary}
                    </p>
                  )}

                  {/* Custom Tags */}
                  {entryTags.length > 0 && (
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {entryTags.slice(0, 3).map((tag) => (
                        <span
                          key={tag}
                          className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0 text-[10px] text-[var(--text-secondary)]"
                        >
                          <Tag className="h-2.5 w-2.5 text-[var(--text-muted)]" />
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
                      <Link2 className="h-3 w-3" />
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
                        <AlertTriangle className="h-2.5 w-2.5" />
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
          className="border border-transparent flex h-[30px] w-full items-center justify-center gap-1.5 rounded-[4px] bg-[var(--accent-focus)] px-3 text-[11.5px] font-semibold text-[var(--accent-on-solid)] transition-opacity enabled:hover:brightness-110"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={2.2} />
          <span>
            新しい設定を追加
            {kindFilter !== "all" ? `（${WORLD_BIBLE_KIND_META[kindFilter].shortLabelJa}）` : ""}
          </span>
        </button>
      </div>
    </aside>
  );
}
