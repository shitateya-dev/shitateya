import { Film, Image as ImageIcon, Layers, Music, Plus, Search, Sparkles } from "lucide-react";
import { useState } from "react";
import type { MediaAssetKind, MediaPoolItem } from "../../app/studioTypes";
import { formatRulerLabel } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";

export interface MediaPoolProps {
  studio: StudioStateController;
}

const CATEGORIES: { id: "all" | MediaAssetKind; label: string }[] = [
  { id: "all", label: "すべて" },
  { id: "photo", label: "写真" },
  { id: "video", label: "動画" },
  { id: "audio", label: "音声" },
  { id: "transition", label: "Tr" },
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

export function MediaPool({ studio }: MediaPoolProps) {
  const [category, setCategory] = useState<"all" | MediaAssetKind>("all");
  const [query, setQuery] = useState("");

  const filtered = studio.mediaPool.filter((item) => {
    const matchCat =
      category === "all" ||
      item.kind === category ||
      (category === "photo" && item.kind === "composite");
    const matchQuery =
      query.trim() === "" || item.name.toLowerCase().includes(query.trim().toLowerCase());
    return matchCat && matchQuery;
  });

  const widthClass =
    studio.density === "desktop"
      ? "w-[260px]"
      : studio.density === "laptop"
        ? "w-[224px]"
        : "w-[244px]";

  return (
    <aside
      aria-label="メディアプール"
      className={`flex ${widthClass} shrink-0 flex-col overflow-hidden border-r border-[var(--border-default)] bg-[var(--bg-panel)]`}
    >
      <div className="flex h-[28px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5">
        <span className="text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)]">
          メディアプール
        </span>
        <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
          {filtered.length} 件
        </span>
      </div>

      {/* Category Tabs */}
      <div className="grid shrink-0 grid-cols-5 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-1 text-[10px]">
        {CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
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

      {/* Search */}
      <div className="shrink-0 border-b border-[var(--border-subtle)] p-1.5">
        <div className="flex h-[24px] items-center gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2">
          <Search className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="素材・トランジションを検索"
            aria-label="メディアプール検索"
            className="min-w-0 flex-1 bg-transparent text-[11px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none"
          />
        </div>
      </div>

      {/* Asset List */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {filtered.map((item: MediaPoolItem) => (
          <div
            key={item.id}
            className="group flex items-center gap-2 border-b border-[var(--border-subtle)] px-2 py-1.5 hover:bg-[var(--bg-hover)]"
          >
            <span
              className="h-6 w-[3px] shrink-0 rounded-[1px]"
              style={{ backgroundColor: item.accentHex }}
            />
            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)]">
              <AssetIcon kind={item.kind} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                {item.name}
              </div>
              <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)] tabular-nums">
                <span>{formatRulerLabel(item.durationMs)}</span>
                {item.resolution && (
                  <>
                    <span>·</span>
                    <span className="truncate">{item.resolution}</span>
                  </>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void studio.addMediaItemToTimeline(item)}
              title={
                item.kind === "transition"
                  ? "選択クリップへトランジションを適用"
                  : "現在プレイヘッド位置のタイムラインへ追加"
              }
              aria-label={`${item.name} をタイムラインへ追加`}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </aside>
  );
}
