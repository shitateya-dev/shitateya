import { Bookmark, Search, X } from "lucide-react";

export interface HistorySearchBarProps {
  query: string;
  onQueryChange: (next: string) => void;
  bookmarksOnly: boolean;
  onToggleBookmarksOnly: () => void;
  matchCount: number;
  totalCount: number;
  activeBookmarkCount: number;
}

export function HistorySearchBar({
  query,
  onQueryChange,
  bookmarksOnly,
  onToggleBookmarksOnly,
  matchCount,
  totalCount,
  activeBookmarkCount,
}: HistorySearchBarProps) {
  const hasActiveFilter = query.trim().length > 0 || bookmarksOnly;
  return (
    <div data-testid="history-search-bar" className="space-y-1">
      <div className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]"
            strokeWidth={1.8}
          />
          <input
            type="text"
            data-testid="history-search-input"
            aria-label="操作履歴をキーワード検索"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape" && query.length > 0) {
                onQueryChange("");
              }
            }}
            placeholder="履歴を検索（例: マスク・色調）"
            className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] pr-5 pl-5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
          />
          {query.length > 0 && (
            <button
              type="button"
              data-testid="history-search-clear-btn"
              aria-label="検索語をクリア"
              onClick={() => onQueryChange("")}
              className="absolute top-1/2 right-1 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-2.5 w-2.5" strokeWidth={2} />
            </button>
          )}
        </div>

        <button
          type="button"
          data-testid="history-bookmarks-only-btn"
          aria-pressed={bookmarksOnly}
          onClick={onToggleBookmarksOnly}
          title={bookmarksOnly ? "全件表示へ戻す" : "目印付き履歴のみ表示"}
          className={`inline-flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[9.5px] font-medium transition-colors ${
            bookmarksOnly
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Bookmark className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
          <span className="tabular-nums">{activeBookmarkCount}</span>
        </button>
      </div>

      {hasActiveFilter && (
        <div
          data-testid="history-match-count"
          className="flex items-center justify-between text-[9.5px] text-[var(--text-secondary)] tabular-nums"
        >
          <span>
            一致: {matchCount} / {totalCount} 件
          </span>
          <button
            type="button"
            data-testid="history-filter-reset-btn"
            onClick={() => {
              onQueryChange("");
              if (bookmarksOnly) onToggleBookmarksOnly();
            }}
            className="text-[var(--accent-focus)] hover:underline"
          >
            条件を解除
          </button>
        </div>
      )}
    </div>
  );
}

export interface HistoryBookmarkButtonProps {
  bookmarked: boolean;
  entryLabel: string;
  onToggle: () => void;
}

export function HistoryBookmarkButton({
  bookmarked,
  entryLabel,
  onToggle,
}: HistoryBookmarkButtonProps) {
  return (
    <button
      type="button"
      data-testid="history-bookmark-toggle"
      aria-pressed={bookmarked}
      aria-label={
        bookmarked ? `${entryLabel} のブックマークを解除` : `${entryLabel} をブックマーク`
      }
      title={bookmarked ? "目印を解除" : "重要な手順として目印を付ける"}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={`mt-0.5 mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
        bookmarked
          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
          : "border-transparent text-[var(--text-muted)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
      }`}
    >
      <Bookmark
        className="h-2.5 w-2.5"
        strokeWidth={1.9}
        fill={bookmarked ? "currentColor" : "none"}
      />
    </button>
  );
}
