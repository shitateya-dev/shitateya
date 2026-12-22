import { BookOpen, Check, Copy, ExternalLink, Sparkles, Star, X } from "lucide-react";
import { useMemo } from "react";
import type { AssetLibraryEntryDto_Serialize } from "../../generated/bindings";
import { ASSET_KIND_META } from "./assetLibraryClient";
import {
  buildMultiAssetStyleBible,
  type StyleBibleFormat,
  type StyleBibleSourceCitation,
} from "./assetLibraryStyleBible";

export interface AssetStyleBiblePanelProps {
  pickedEntries: readonly AssetLibraryEntryDto_Serialize[];
  candidateEntries: readonly AssetLibraryEntryDto_Serialize[];
  worldBibleCitations?: readonly StyleBibleSourceCitation[];
  targetTheme: string;
  format: StyleBibleFormat;
  copied: boolean;
  resolveThumbSrc: (entry: AssetLibraryEntryDto_Serialize) => string;
  onThumbError: (entryId: string) => void;
  onChangeTargetTheme: (theme: string) => void;
  onChangeFormat: (format: StyleBibleFormat) => void;
  onRemoveReference: (entryId: string) => void;
  onCopyBible: (markdown: string, referenceCount: number) => void;
  onQuickPickTopThree: () => void;
  onOpenBibleEntry?: (entryId: string) => void;
}

export function AssetStyleBiblePanel({
  pickedEntries,
  candidateEntries,
  worldBibleCitations = [],
  targetTheme,
  format,
  copied,
  resolveThumbSrc,
  onThumbError,
  onChangeTargetTheme,
  onChangeFormat,
  onRemoveReference,
  onCopyBible,
  onQuickPickTopThree,
  onOpenBibleEntry,
}: AssetStyleBiblePanelProps) {
  const bible = useMemo(
    () =>
      buildMultiAssetStyleBible(pickedEntries, {
        targetTheme,
        format,
        worldBibleCitations,
      }),
    [format, pickedEntries, targetTheme, worldBibleCitations],
  );

  if (pickedEntries.length < 2) {
    const canQuickPick = candidateEntries.length >= 2;
    return (
      <div
        data-testid="asset-library-style-bible-empty"
        className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <div className="flex h-10 w-10 items-center justify-center rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--accent-focus)]">
          <BookOpen className="h-5 w-5" strokeWidth={1.6} />
        </div>
        <div className="space-y-1">
          <p className="text-[12.5px] font-semibold text-[var(--text-primary)]">
            2〜5 件のお手本素材を選ぶと統一制作指示書を作成できます
          </p>
          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            シリーズでテイスト・品質水準を揃えたい採用済み素材を左の一覧から複数チェックしてください（現在{" "}
            {pickedEntries.length} 件選択中）。
          </p>
        </div>
        {canQuickPick && (
          <button
            type="button"
            data-testid="asset-library-bible-quick-pick-btn"
            onClick={onQuickPickTopThree}
            className="rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25"
          >
            表示中の上位 {Math.min(3, candidateEntries.length)} 件をお手本に選ぶ
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="asset-library-style-bible-view"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.8} />
          <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
            統一スタイルバイブル（AI 制作指示書）
          </span>
          <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
            お手本 {pickedEntries.length} 件 · 平均 ★{bible.averageRating}
          </span>
        </div>

        {/* Output Format Switcher */}
        <fieldset
          aria-label="指示書の出力形式"
          className="m-0 flex items-center gap-0.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-[2px]"
        >
          <button
            type="button"
            data-testid="asset-library-bible-format-standard"
            aria-pressed={format === "standard"}
            onClick={() => onChangeFormat("standard")}
            className={`h-[22px] whitespace-nowrap rounded-[3px] px-2 text-[10px] font-medium transition-colors ${
              format === "standard"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            標準（日英併記）
          </button>
          <button
            type="button"
            data-testid="asset-library-bible-format-compact"
            aria-pressed={format === "compact"}
            onClick={() => onChangeFormat("compact")}
            className={`h-[22px] whitespace-nowrap rounded-[3px] px-2 text-[10px] font-medium transition-colors ${
              format === "compact"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            コンパクト版
          </button>
        </fieldset>
      </div>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {/* Selected Reference Thumbnail Strip */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[10.5px]">
            <span className="font-semibold text-[var(--text-secondary)]">
              束ねたお手本素材（{pickedEntries.length} / 5 件）
            </span>
            <span className="text-[10px] text-[var(--text-muted)]">
              推奨形式: {bible.fileExtensions.join(" / ")}
            </span>
          </div>
          <div
            data-testid="asset-library-bible-references"
            className="flex gap-2 overflow-x-auto pb-1"
          >
            {pickedEntries.map((entry, idx) => {
              const kindMeta = ASSET_KIND_META[entry.kind];
              return (
                <div
                  key={entry.id}
                  data-testid={`asset-library-bible-ref-${entry.id}`}
                  className="flex w-[156px] shrink-0 items-center gap-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="relative h-[40px] w-[46px] shrink-0 overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                    <img
                      src={resolveThumbSrc(entry)}
                      alt={entry.title}
                      onError={() => onThumbError(entry.id)}
                      className="h-full w-full object-cover"
                    />
                    <span className="absolute left-0.5 top-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-1 text-[8.5px] font-bold tabular-nums text-[var(--text-primary)]">
                      #{idx + 1}
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[10.5px] font-semibold text-[var(--text-primary)]">
                      {entry.title}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1 text-[9.5px] text-[var(--text-secondary)]">
                      <span style={{ color: kindMeta.badgeText }}>{kindMeta.shortLabelJa}</span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-0.5 text-[var(--status-warn)]">
                        <Star className="h-2.5 w-2.5 fill-current" />
                        {entry.recipe.rating}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`お手本から「${entry.title}」を外す`}
                    onClick={() => onRemoveReference(entry.id)}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[3px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Target Theme Input */}
        <label className="block space-y-1">
          <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
            次に作りたい素材・テーマ（任意）
          </span>
          <input
            type="text"
            data-testid="asset-library-bible-theme-input"
            value={targetTheme}
            onChange={(event) => onChangeTargetTheme(event.target.value)}
            placeholder="例: 同じテイストのコーヒーミル 3D モデル"
            className="h-[32px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
        </label>

        {/* Extracted Style Summary Pills */}
        <div className="flex flex-wrap items-center gap-1.5 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-2 text-[10px]">
          <span className="font-semibold text-[var(--text-muted)]">共通ルール:</span>
          {bible.commonTags.length > 0 ? (
            bible.commonTags.map((tag) => (
              <span
                key={tag}
                className="rounded-full border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-0.5 font-medium text-[var(--tone-emerald-fg)]"
              >
                共通 #{tag}
              </span>
            ))
          ) : (
            <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[var(--text-secondary)]">
              横断テイスト統合（タグ {bible.allTags.length} 種）
            </span>
          )}
          {bible.scriptLanguages.map((lang) => (
            <span
              key={lang}
              className="rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 font-mono text-[var(--tone-blue-fg)]"
            >
              {lang}
            </span>
          ))}
        </div>

        {/* Linked World Bible Citations */}
        {bible.citations.length > 0 && (
          <div
            data-testid="asset-library-bible-world-citations"
            className="space-y-1.5 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-2"
          >
            <div className="flex items-center justify-between gap-2 text-[10.5px]">
              <span className="flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                <BookOpen className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>出典となる設定資料（{bible.citations.length} 件を自動引用）</span>
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {bible.citations.map((cite) => (
                <button
                  key={cite.entryId}
                  type="button"
                  data-testid={`asset-library-bible-cite-${cite.entryId}`}
                  disabled={!onOpenBibleEntry}
                  onClick={() => onOpenBibleEntry?.(cite.entryId)}
                  className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-default"
                >
                  <span className="text-[var(--text-secondary)]">[{cite.kindLabelJa}]</span>
                  <span className="font-semibold">
                    {cite.title}
                    {cite.disambiguationTag ? `（${cite.disambiguationTag}）` : ""}
                  </span>
                  <span className="font-mono text-[9px] text-[var(--text-muted)]">
                    {cite.entryId}
                  </span>
                  {onOpenBibleEntry && (
                    <ExternalLink className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Generated Markdown Preview */}
        <div className="overflow-hidden rounded-[6px] border border-[var(--tone-blue-border)] bg-[var(--bg-canvas)]">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2.5 py-1.5 text-[10px]">
            <span className="font-semibold text-[var(--tone-blue-fg)]">
              生成済み AI 制作指示書プレビュー（Markdown）
            </span>
            <span className="font-mono tabular-nums text-[var(--text-secondary)]">
              {bible.markdown.length.toLocaleString("ja-JP")} 文字
            </span>
          </div>
          <pre
            data-testid="asset-library-bible-preview"
            className="max-h-[280px] select-text overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[10.5px] leading-relaxed text-[var(--text-primary)] xl:max-h-[380px]"
          >
            {bible.markdown}
          </pre>
        </div>
      </div>

      {/* Sticky Footer CTA */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2.5">
        <span className="truncate text-[10.5px] text-[var(--text-secondary)]">
          Codex / Antigravity / Claude / Blender AI へそのまま貼り付け可能
        </span>
        <button
          type="button"
          data-testid="asset-library-copy-bible-btn"
          onClick={() => onCopyBible(bible.markdown, pickedEntries.length)}
          className="flex h-[32px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] bg-[var(--accent-focus)] px-3.5 text-[12px] font-semibold text-[var(--accent-on-solid)] shadow-sm transition-colors hover:brightness-110"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-[var(--accent-on-solid)]" strokeWidth={2.2} />
          ) : (
            <Copy className="h-3.5 w-3.5" strokeWidth={2} />
          )}
          <span>{copied ? "統一レシピをコピー済み" : "統一レシピをコピー"}</span>
        </button>
      </div>
    </div>
  );
}
