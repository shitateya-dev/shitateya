import {
  ArrowDownUp,
  CheckSquare,
  Film,
  Image as ImageIcon,
  Layers,
  ListPlus,
  Music,
  Plus,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  type MouseEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BUILTIN_TRANSITION_PRESETS,
  type MediaAssetKind,
  type MediaPoolItem,
} from "../../app/studioTypes";
import { formatRulerLabel } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";

export interface MediaPoolProps {
  studio: StudioStateController;
}

export type MediaPoolSortKey = "name" | "duration" | "kind";
export type MediaPoolSortDirection = "asc" | "desc";

const MEDIA_KIND_SORT_ORDER: Record<MediaAssetKind, number> = {
  video: 0,
  photo: 1,
  composite: 2,
  audio: 3,
  transition: 4,
};

const MEDIA_KIND_BADGE_META: Record<MediaAssetKind, { label: string; className: string }> = {
  video: {
    label: "動画",
    className: "border-[#63a8eb]/55 bg-[#63a8eb]/15 text-[#93c5fd]",
  },
  photo: {
    label: "写真",
    className: "border-[#ab87e3]/55 bg-[#ab87e3]/15 text-[#d8b4fe]",
  },
  composite: {
    label: "合成",
    className: "border-[#c4a7ff]/55 bg-[#7c4dff]/20 text-[#e9d5ff]",
  },
  audio: {
    label: "音声",
    className: "border-[#59bf8f]/55 bg-[#59bf8f]/15 text-[#86efac]",
  },
  transition: {
    label: "切替",
    className: "border-[#4b8df8]/55 bg-[#4b8df8]/15 text-[#93c5fd]",
  },
};

const SORT_OPTIONS: readonly { id: MediaPoolSortKey; label: string }[] = [
  { id: "name", label: "名前順" },
  { id: "duration", label: "長さ順" },
  { id: "kind", label: "種類順" },
];

export function sortMediaPoolItems(
  items: readonly MediaPoolItem[],
  sortBy: MediaPoolSortKey,
  direction: MediaPoolSortDirection = "asc",
): MediaPoolItem[] {
  const factor = direction === "desc" ? -1 : 1;
  return items.slice().sort((a, b) => {
    let cmp = 0;
    if (sortBy === "duration") {
      cmp = (a.durationMs ?? 0) - (b.durationMs ?? 0);
    } else if (sortBy === "kind") {
      cmp = (MEDIA_KIND_SORT_ORDER[a.kind] ?? 99) - (MEDIA_KIND_SORT_ORDER[b.kind] ?? 99);
    }
    if (cmp === 0) {
      cmp = a.name.localeCompare(b.name, "ja", { numeric: true, sensitivity: "base" });
    }
    return cmp * factor;
  });
}

const CATEGORIES: { id: "all" | MediaAssetKind; label: string; title?: string }[] = [
  { id: "all", label: "すべて" },
  { id: "photo", label: "写真" },
  { id: "video", label: "動画" },
  { id: "audio", label: "音声" },
  { id: "transition", label: "切替効果", title: "トランジション（切替効果）" },
];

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
    case "transition":
      return <Sparkles className="h-3.5 w-3.5 text-[#4b8df8]" strokeWidth={1.6} />;
  }
}

function AssetThumbnail({ item, isTauri }: { item: MediaPoolItem; isTauri: boolean }) {
  const [imgError, setImgError] = useState(false);

  if (item.kind === "audio" && item.waveformPeaks && item.waveformPeaks.length > 0) {
    const sampled: { id: string; peak: number }[] = [];
    for (let offset = 0; offset < item.waveformPeaks.length && sampled.length < 16; offset += 4) {
      sampled.push({ id: `${item.id}-wf-${offset}`, peak: item.waveformPeaks[offset] });
    }
    return (
      <div className="flex h-8 w-11 shrink-0 items-end gap-[1px] overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[#141a18] px-1 py-1">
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
      </div>
    );
  }

  const thumbSrc = item.previewDataUrl ?? (isTauri ? item.thumbnailUri : undefined);
  if (thumbSrc && !imgError && item.kind !== "transition") {
    return (
      <div className="h-8 w-11 shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
        <img
          src={thumbSrc}
          alt={item.name}
          onError={() => setImgError(true)}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  return (
    <div className="flex h-8 w-11 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)]">
      <AssetIcon kind={item.kind} />
    </div>
  );
}

export function MediaPool({ studio }: MediaPoolProps) {
  const [category, setCategory] = useState<"all" | MediaAssetKind>("all");
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<MediaPoolSortKey>("name");
  const [sortDir, setSortDir] = useState<MediaPoolSortDirection>("asc");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isTransitionTab = category === "transition";

  const activeSelectionIds = useMemo(
    () => selectedIds.filter((id) => studio.mediaPool.some((item) => item.id === id)),
    [selectedIds, studio.mediaPool],
  );

  const filtered = useMemo(() => {
    const sourceList = isTransitionTab ? [...BUILTIN_TRANSITION_PRESETS] : studio.mediaPool;
    const normalizedQuery = query.trim().toLowerCase();
    const matched = sourceList.filter((item) => {
      const matchCat =
        isTransitionTab ||
        category === "all" ||
        item.kind === category ||
        (category === "photo" && item.kind === "composite");
      const matchQuery =
        normalizedQuery === "" || item.name.toLowerCase().includes(normalizedQuery);
      return matchCat && matchQuery;
    });
    return sortMediaPoolItems(matched, sortBy, sortDir);
  }, [category, isTransitionTab, query, sortBy, sortDir, studio.mediaPool]);

  const widthClass =
    studio.density === "desktop"
      ? "w-[272px]"
      : studio.density === "laptop"
        ? "w-[236px]"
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
    event.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = () => {
    setDragOver(false);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragOver(false);
    if (event.dataTransfer.files && event.dataTransfer.files.length > 0) {
      void studio.addMediaAssetsFromFiles(event.dataTransfer.files);
    }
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
        accept="image/*,video/*,audio/*,.psd"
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
        <button
          type="button"
          onClick={triggerAddMedia}
          title="写真・動画・音声・PSD を追加"
          aria-label="メディアを追加"
          className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
        >
          <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
          <span>追加</span>
        </button>
      </div>

      {/* Category Tabs */}
      <div className="grid shrink-0 grid-cols-5 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-1 text-[10px]">
        {CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            title={cat.title ?? cat.label}
            onClick={() => setCategory(cat.id)}
            className={`rounded-[2px] py-1 font-medium transition-colors ${
              category === cat.id
                ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            {cat.label}
          </button>
        ))}
      </div>

      {/* Search + Sort Bar */}
      <div className="shrink-0 space-y-1 border-b border-[var(--border-subtle)] p-1.5">
        <div className="flex h-[24px] items-center gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2">
          <Search className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={isTransitionTab ? "トランジションを検索" : "素材を検索"}
            aria-label="メディアプール検索"
            className="min-w-0 flex-1 bg-transparent text-[11px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none"
          />
        </div>
        <div
          data-testid="media-pool-sort-bar"
          className="flex items-center justify-between gap-1 text-[9px]"
        >
          <fieldset
            className="m-0 flex items-center gap-0.5 border-0 p-0"
            aria-label="メディアプール並び替え"
          >
            {SORT_OPTIONS.map((opt) => {
              const active = sortBy === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`media-sort-${opt.id}`}
                  aria-pressed={active}
                  onClick={() => setSortBy(opt.id)}
                  className={`rounded-[2px] border px-1.5 py-0.5 font-medium transition-colors ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </fieldset>
          <button
            type="button"
            data-testid="media-sort-dir-toggle"
            onClick={() => setSortDir((prev) => (prev === "asc" ? "desc" : "asc"))}
            title={sortDir === "asc" ? "昇順（クリックで降順）" : "降順（クリックで昇順）"}
            aria-label={sortDir === "asc" ? "昇順" : "降順"}
            className="flex h-[18px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[9px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <ArrowDownUp className="h-2.5 w-2.5" />
            <span>{sortDir === "asc" ? "昇順" : "降順"}</span>
          </button>
        </div>
      </div>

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
                写真・動画・音声・PSD をここへドラッグ＆ドロップするか、ボタンから追加してください。
              </p>
              <button
                type="button"
                onClick={triggerAddMedia}
                className="mt-3 flex items-center justify-center gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 py-1.5 text-center text-[11px] font-medium leading-snug text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25"
              >
                <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                <span>メディアを追加（写真・動画・音声・PSD）</span>
              </button>
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-4 text-center text-[11px] text-[var(--text-muted)]">
            該当する素材がありません
          </div>
        ) : (
          filtered.map((item: MediaPoolItem) => {
            const isSelected = !isTransitionTab && activeSelectionIds.includes(item.id);
            return (
              <div
                key={item.id}
                className={`group flex items-center gap-1.5 border-b border-[var(--border-subtle)] px-1.5 py-1.5 transition-colors ${
                  isSelected ? "bg-[var(--accent-tint)]" : "hover:bg-[var(--bg-hover)]"
                }`}
              >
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
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <AssetThumbnail item={item} isTauri={studio.clientMode === "tauri"} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1">
                      <span
                        data-testid={`media-kind-badge-${item.id}`}
                        className={`shrink-0 rounded-[2px] border px-1 py-[0.5px] text-[8px] font-semibold leading-tight ${MEDIA_KIND_BADGE_META[item.kind].className}`}
                      >
                        {MEDIA_KIND_BADGE_META[item.kind].label}
                      </span>
                      <span className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                        {item.name}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1 text-[10px] text-[var(--text-muted)] tabular-nums">
                      <span>{formatRulerLabel(item.durationMs)}</span>
                      {item.resolution && (
                        <>
                          <span>·</span>
                          <span className="truncate">{item.resolution}</span>
                        </>
                      )}
                    </div>
                  </div>
                </button>

                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => void studio.addMediaItemToTimeline(item, "append")}
                    title={
                      item.kind === "transition"
                        ? "選択クリップへトランジションを適用"
                        : "タイムライン末尾へ順番に追加（重なりなし）"
                    }
                    aria-label={`${item.name} をタイムラインへ追加`}
                    className="flex h-6 w-6 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                  {!isTransitionTab && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedIds((prev) => prev.filter((id) => id !== item.id));
                        void studio.removeMediaAsset(item.id);
                      }}
                      title="メディアプールから削除"
                      aria-label={`${item.name} をメディアプールから削除`}
                      className="flex h-6 w-5 items-center justify-center rounded-[2px] text-[var(--text-muted)] opacity-0 hover:bg-[var(--bg-surface)] hover:text-[var(--status-danger)] group-hover:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Batch Timeline Placement Bar (Explicit Serial Append vs Upper Overlay) */}
      {!isTransitionTab && studio.mediaPool.length > 0 && (
        <div className="shrink-0 space-y-1.5 border-t border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
          <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
            <span className="tabular-nums">
              {activeSelectionIds.length > 0
                ? `${activeSelectionIds.length} 件選択中（Cmd+クリックで複数）`
                : `対象: 表示中 ${filtered.length} 件`}
            </span>
            <button
              type="button"
              onClick={handleSelectAllFiltered}
              className="text-[var(--accent-focus)] hover:underline"
            >
              {activeSelectionIds.length === filtered.length && filtered.length > 0
                ? "選択解除"
                : "全選択"}
            </button>
          </div>
          <div className="flex flex-col gap-1">
            <button
              type="button"
              disabled={batchTargetIds.length === 0}
              onClick={() => void studio.appendMediaClipsToTimeline(batchTargetIds, "append")}
              className="flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25 disabled:opacity-40"
            >
              <ListPlus className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
              <span className="truncate">タイムラインへ順番に追加（直列・重なりなし）</span>
            </button>
            <button
              type="button"
              disabled={batchTargetIds.length === 0}
              onClick={() => void studio.appendMediaClipsToTimeline(batchTargetIds, "overlay")}
              className="flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:opacity-40"
            >
              <Layers className="h-3.5 w-3.5 shrink-0 text-[#ab87e3]" />
              <span className="truncate">上位トラックへ重ねて追加（PiP/コラージュ）</span>
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
