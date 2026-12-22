import {
  ArrowLeftRight,
  Box,
  Code2,
  Download,
  Eye,
  Film,
  Image as ImageIcon,
  Layers,
  Music,
  Scale,
  Sparkles,
  Star,
} from "lucide-react";
import type { AssetLibraryEntryDto_Serialize, AssetLibraryKindDto } from "../../generated/bindings";
import { ASSET_KIND_META } from "./assetLibraryClient";
import {
  type AssetComparisonSideSummary,
  buildAssetComparisonReport,
} from "./assetLibraryStyleBible";

export interface AssetComparisonPanelProps {
  pickedEntries: readonly AssetLibraryEntryDto_Serialize[];
  candidateEntries: readonly AssetLibraryEntryDto_Serialize[];
  mutating: boolean;
  projectName: string;
  resolveThumbSrc: (entry: AssetLibraryEntryDto_Serialize) => string;
  onThumbError: (entryId: string) => void;
  onImportEntry: (entry: AssetLibraryEntryDto_Serialize) => void;
  onOpenDetail: (entryId: string) => void;
  onSwapPair: (leftId: string, rightId: string) => void;
  onOpenStyleBible: () => void;
  onQuickPickTopTwo: () => void;
}

function CompareKindIcon({ kind }: { kind: AssetLibraryKindDto }) {
  switch (kind) {
    case "model3d":
      return <Box className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />;
    case "video":
      return <Film className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />;
    case "audio":
      return <Music className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />;
    default:
      return <ImageIcon className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />;
  }
}

interface SideCardProps {
  sideLabel: string;
  sideKey: "left" | "right";
  entry: AssetLibraryEntryDto_Serialize;
  summary: AssetComparisonSideSummary;
  uniqueTags: readonly string[];
  isHigherRated: boolean;
  mutating: boolean;
  thumbSrc: string;
  onThumbError: (entryId: string) => void;
  onImportEntry: (entry: AssetLibraryEntryDto_Serialize) => void;
  onOpenDetail: (entryId: string) => void;
}

function ComparisonSideColumn({
  sideLabel,
  sideKey,
  entry,
  summary,
  uniqueTags,
  isHigherRated,
  mutating,
  thumbSrc,
  onThumbError,
  onImportEntry,
  onOpenDetail,
}: SideCardProps) {
  const kindMeta = ASSET_KIND_META[summary.kind];
  return (
    <div
      data-testid={`asset-library-compare-${sideKey}`}
      className="flex min-w-0 flex-col justify-between gap-2.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
    >
      <div className="space-y-2">
        {/* Column Header */}
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 rounded-[3px] border border-[var(--accent-focus)]/50 bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]">
              {sideLabel}
            </span>
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[9.5px] font-semibold"
              style={{
                backgroundColor: kindMeta.badgeBg,
                borderColor: kindMeta.badgeBorder,
                color: kindMeta.badgeText,
              }}
            >
              <CompareKindIcon kind={summary.kind} />
              <span>{summary.kindLabelJa}</span>
            </span>
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-0.5 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
              isHigherRated
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--status-warn)]"
            }`}
          >
            <Star className="h-2.5 w-2.5 fill-current" />
            <span>{summary.rating}/5</span>
          </span>
        </div>

        {/* Thumbnail */}
        <div className="relative h-[112px] w-full overflow-hidden rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] xl:h-[136px]">
          <img
            src={thumbSrc}
            alt={summary.title}
            onError={() => onThumbError(entry.id)}
            className="h-full w-full object-cover"
          />
          {summary.geometryBadge && (
            <span className="absolute bottom-1 right-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-1.5 py-0.5 font-mono text-[9.5px] tabular-nums text-[var(--text-primary)]">
              {summary.geometryBadge}
            </span>
          )}
        </div>

        {/* Title & File Meta */}
        <div>
          <h4 className="line-clamp-2 text-[12px] font-semibold leading-snug text-[var(--text-primary)]">
            {summary.title}
          </h4>
          <div className="mt-0.5 flex items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
            <span className="truncate font-mono text-[var(--text-secondary)]">
              {summary.originalFilename}
            </span>
            <span className="shrink-0 tabular-nums">{summary.fileSizeLabel}</span>
          </div>
        </div>

        {/* Style Summary */}
        <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
          <div className="text-[9.5px] font-semibold text-[var(--text-muted)]">テイスト要約</div>
          <p className="mt-0.5 break-words text-[10.5px] leading-relaxed text-[var(--text-primary)]">
            {summary.styleSummary || "未記入"}
          </p>
        </div>

        {/* Quality Notes */}
        <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
          <div className="text-[9.5px] font-semibold text-[var(--text-muted)]">品質メモ</div>
          <p className="mt-0.5 break-words text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
            {summary.qualityNotes || "未記入"}
          </p>
        </div>

        {/* Unique Tags */}
        <div className="space-y-1">
          <div className="text-[9.5px] font-semibold text-[var(--text-muted)]">
            この素材のみのタグ（{uniqueTags.length}件）
          </div>
          {uniqueTags.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {uniqueTags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-full border border-[var(--accent-focus)]/45 bg-[var(--accent-tint)] px-1.5 py-0.5 text-[9.5px] text-[var(--text-primary)]"
                >
                  #{tag}
                </span>
              ))}
            </div>
          ) : (
            <span className="text-[10px] text-[var(--text-muted)]">差分タグなし</span>
          )}
        </div>

        {/* Prompt & Script Overview */}
        <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 text-[10px]">
          <div className="flex items-center justify-between gap-1 text-[var(--text-secondary)]">
            <span>プロンプト</span>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">
              {summary.hasPrompt ? `あり (${summary.promptLength}文字)` : "未登録"}
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-1 text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1">
              <Code2 className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
              <span>生成スクリプト</span>
            </span>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">
              {summary.hasScript
                ? `${summary.scriptLanguage ?? "python"} · ${summary.scriptLineCount}行`
                : "未登録"}
            </span>
          </div>
          {summary.boundsLabel && (
            <div className="mt-1 flex items-center justify-between gap-1 text-[var(--text-secondary)]">
              <span>3D 寸法</span>
              <span className="font-mono tabular-nums text-[var(--text-primary)]">
                {summary.boundsLabel}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Per-Side Actions */}
      <div className="flex flex-col gap-1.5 pt-1">
        <button
          type="button"
          data-testid={`asset-library-compare-import-${sideKey}`}
          disabled={mutating}
          onClick={() => onImportEntry(entry)}
          className="flex h-[28px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[4px] bg-[var(--accent-focus)] px-2 text-[11px] font-semibold text-[var(--accent-on-solid)] transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Download className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
          <span>こちらをタイムライン／写真へ配置</span>
        </button>
        <button
          type="button"
          data-testid={`asset-library-compare-detail-${sideKey}`}
          onClick={() => onOpenDetail(entry.id)}
          className="flex h-[26px] w-full items-center justify-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Eye className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span>こちらを詳細表示</span>
        </button>
      </div>
    </div>
  );
}

export function AssetComparisonPanel({
  pickedEntries,
  candidateEntries,
  mutating,
  projectName,
  resolveThumbSrc,
  onThumbError,
  onImportEntry,
  onOpenDetail,
  onSwapPair,
  onOpenStyleBible,
  onQuickPickTopTwo,
}: AssetComparisonPanelProps) {
  if (pickedEntries.length < 2) {
    const canQuickPick = candidateEntries.length >= 2;
    return (
      <div
        data-testid="asset-library-compare-empty"
        className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <div className="flex h-10 w-10 items-center justify-center rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--accent-focus)]">
          <Scale className="h-5 w-5" strokeWidth={1.6} />
        </div>
        <div className="space-y-1">
          <p className="text-[12.5px] font-semibold text-[var(--text-primary)]">
            2 件の候補素材を選択すると並べて比較できます
          </p>
          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            左の素材カードの「選択」チェックボックスで 2 件以上選んでください（現在{" "}
            {pickedEntries.length} / 2 件）。
          </p>
        </div>
        {canQuickPick && (
          <button
            type="button"
            data-testid="asset-library-compare-quick-pick-btn"
            onClick={onQuickPickTopTwo}
            className="rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25"
          >
            表示中の上位 2 件を選択して比較
          </button>
        )}
      </div>
    );
  }

  const leftEntry = pickedEntries[0];
  const rightEntry = pickedEntries[1];
  const report = buildAssetComparisonReport(leftEntry, rightEntry);

  return (
    <div
      data-testid="asset-library-compare-view"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Compare Header Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Scale className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.8} />
          <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
            2 素材の並べて比較
          </span>
          <span
            data-testid="asset-library-compare-rating-verdict"
            className="rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-amber-fg)]"
          >
            {report.ratingVerdictJa}
          </span>
          {pickedEntries.length > 2 && (
            <span className="text-[10px] text-[var(--text-muted)]">
              （選択中 {pickedEntries.length} 件の先頭 2 件を表示）
            </span>
          )}
        </div>
        <button
          type="button"
          data-testid="asset-library-compare-swap-btn"
          onClick={() => onSwapPair(leftEntry.id, rightEntry.id)}
          className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <ArrowLeftRight className="h-3 w-3" />
          <span>左右入替</span>
        </button>
      </div>

      {/* Scrollable Comparison Body */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {/* Two Side-by-Side Candidate Columns */}
        <div className="grid grid-cols-2 gap-2.5">
          <ComparisonSideColumn
            sideLabel="候補 A"
            sideKey="left"
            entry={leftEntry}
            summary={report.left}
            uniqueTags={report.leftOnlyTags}
            isHigherRated={report.ratingDiff > 0}
            mutating={mutating}
            thumbSrc={resolveThumbSrc(leftEntry)}
            onThumbError={onThumbError}
            onImportEntry={onImportEntry}
            onOpenDetail={onOpenDetail}
          />
          <ComparisonSideColumn
            sideLabel="候補 B"
            sideKey="right"
            entry={rightEntry}
            summary={report.right}
            uniqueTags={report.rightOnlyTags}
            isHigherRated={report.ratingDiff < 0}
            mutating={mutating}
            thumbSrc={resolveThumbSrc(rightEntry)}
            onThumbError={onThumbError}
            onImportEntry={onImportEntry}
            onOpenDetail={onOpenDetail}
          />
        </div>

        {/* Shared Tags & Diff Summary */}
        <div
          data-testid="asset-library-compare-summary"
          className="space-y-2.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
              <Layers className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
              <span>共通タグ・比較要点</span>
            </span>
            <span className="text-[10px] text-[var(--text-muted)]">
              配置先: <strong className="text-[var(--text-secondary)]">{projectName}</strong>
            </span>
          </div>

          {/* Common Tags */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-medium text-[var(--text-muted)]">共通タグ:</span>
            {report.commonTags.length > 0 ? (
              report.commonTags.map((tag) => (
                <span
                  key={tag}
                  data-testid={`asset-library-compare-common-tag-${tag}`}
                  className="rounded-full border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-emerald-fg)]"
                >
                  #{tag}
                </span>
              ))
            ) : (
              <span className="text-[10.5px] text-[var(--text-muted)]">共通タグなし</span>
            )}
          </div>

          {/* Script & Prompt Comparison Strip */}
          <div className="space-y-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[10.5px]">
            <div className="text-[var(--text-secondary)]">
              <span className="font-semibold text-[var(--text-primary)]">スクリプト比較: </span>
              <span>{report.scriptComparisonSummaryJa}</span>
            </div>
            <div className="text-[var(--text-secondary)]">
              <span className="font-semibold text-[var(--text-primary)]">プロンプト比較: </span>
              <span>{report.promptComparisonSummaryJa}</span>
            </div>
            {report.geometryComparison && (
              <div className="text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--text-primary)]">3D 造形比較: </span>
                <span>{report.geometryComparison.summaryJa}</span>
              </div>
            )}
          </div>

          {/* Commonalities vs Differences */}
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
              <div className="mb-1 text-[10px] font-semibold text-[var(--status-ok)]">共通点</div>
              {report.commonalities.length > 0 ? (
                <ul className="space-y-0.5 text-[10.5px] leading-snug text-[var(--text-secondary)]">
                  {report.commonalities.map((item) => (
                    <li key={item}>・{item}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-[10px] text-[var(--text-muted)]">特筆すべき共通点なし</p>
              )}
            </div>
            <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
              <div className="mb-1 text-[10px] font-semibold text-[var(--status-warn)]">相違点</div>
              {report.differences.length > 0 ? (
                <ul className="space-y-0.5 text-[10.5px] leading-snug text-[var(--text-secondary)]">
                  {report.differences.map((item) => (
                    <li key={item}>・{item}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-[10px] text-[var(--text-muted)]">主な仕様は一致</p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Footer CTA to jump to Unified Style Bible */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2">
        <span className="truncate text-[10.5px] text-[var(--text-secondary)]">
          選択中の {pickedEntries.length} 件をお手本にして統一指示書を作成できます
        </span>
        <button
          type="button"
          data-testid="asset-library-compare-to-bible-btn"
          onClick={onOpenStyleBible}
          className="flex h-[28px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25"
        >
          <Sparkles className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
          <span>統一制作レシピを作成</span>
        </button>
      </div>
    </div>
  );
}
