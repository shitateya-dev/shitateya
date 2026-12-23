import {
  AlertTriangle,
  ArrowRightLeft,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Copy,
  ExternalLink,
  GitBranch,
  Info,
  Link2,
  Lock,
  MapPin,
  Network,
  Plus,
  Search,
  ShieldAlert,
  Tag,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { AssetLibraryEntryDto_Serialize, AssetLibraryKindDto } from "../../generated/bindings";
import {
  ASSET_KIND_META,
  type AssetLibraryKindFilter,
  buildAssetThumbnailDataUri,
} from "../library/assetLibraryClient";
import { WorldBibleKindIcon } from "./WorldBibleSidebar";
import {
  canUseSeriesScope,
  getWorldBibleScopeLabel,
  normalizeWorldBibleTags,
  resolveEntryLinkedSamples,
  type UpdateWorldBibleEntryPatch,
  WORLD_BIBLE_KIND_META,
  WORLD_BIBLE_KIND_ORDER,
  type WorldBibleContext,
  type WorldBibleEntry,
  type WorldBibleEntryKind,
  type WorldBibleScope,
} from "./worldBibleEngine";

export interface WorldBibleEditorProps {
  entry: WorldBibleEntry | null;
  context: WorldBibleContext;
  isDuplicateTitle: boolean;
  sameTitleEntries: readonly WorldBibleEntry[];
  libraryEntries: readonly AssetLibraryEntryDto_Serialize[];
  resolveAssetThumbUrl: (asset: AssetLibraryEntryDto_Serialize) => string;
  onUpdateEntry: (entryId: string, patch: UpdateWorldBibleEntryPatch, label?: string) => void;
  onRemoveEntry: (entryId: string) => void;
  onSelectEntry: (entryId: string) => void;
  onLinkSample: (
    entryId: string,
    asset: AssetLibraryEntryDto_Serialize,
    roleLabel: string,
    note: string,
  ) => void;
  onUpdateSampleMeta: (
    entryId: string,
    assetId: string,
    patch: { roleLabel?: string; note?: string },
  ) => void;
  onUnlinkSample: (entryId: string, assetId: string) => void;
  onRebindSample: (
    entryId: string,
    oldAssetId: string,
    newAsset: AssetLibraryEntryDto_Serialize,
  ) => void;
  onOpenLibraryAsset: (assetId: string) => void;
  onCreateEntry: (kind: WorldBibleEntryKind) => void;
  versionSummary?: {
    readonly latestLabel: string;
    readonly revisionCount: number;
    readonly adoptionCount: number;
    readonly pinnedCount: number;
  };
  onOpenVersionsTab?: () => void;
  graphMapSummary?: {
    readonly relationCount: number;
    readonly affiliationCount: number;
    readonly isPinnedOnMap: boolean;
  };
  onOpenGraphTab?: () => void;
  onOpenMapTab?: () => void;
  storyTimelineSummary?: {
    readonly eventCount: number;
    readonly factCount: number;
  };
  onOpenTimelineTab?: () => void;
}

const SAMPLE_KIND_FILTERS: readonly { id: AssetLibraryKindFilter; label: string }[] = [
  { id: "all", label: "すべて" },
  { id: "image", label: "画像" },
  { id: "video", label: "動画" },
  { id: "audio", label: "音声" },
  { id: "model3d", label: "3D" },
];

function formatCapturedKindLabel(kind: string): string {
  if (kind in ASSET_KIND_META) {
    return ASSET_KIND_META[kind as AssetLibraryKindDto].labelJa;
  }
  return kind || "素材";
}

export function WorldBibleEditor({
  entry,
  context,
  isDuplicateTitle,
  sameTitleEntries,
  libraryEntries,
  resolveAssetThumbUrl,
  onUpdateEntry,
  onRemoveEntry,
  onSelectEntry,
  onLinkSample,
  onUpdateSampleMeta,
  onUnlinkSample,
  onRebindSample,
  onOpenLibraryAsset,
  onCreateEntry,
  versionSummary,
  onOpenVersionsTab,
  graphMapSummary,
  onOpenGraphTab,
  onOpenMapTab,
  storyTimelineSummary,
  onOpenTimelineTab,
}: WorldBibleEditorProps) {
  const [newRuleText, setNewRuleText] = useState("");
  const [newTagDraft, setNewTagDraft] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState("");
  const [pickerKind, setPickerKind] = useState<AssetLibraryKindFilter>("all");
  const [pickerRoleLabel, setPickerRoleLabel] = useState("");
  const [pickerNote, setPickerNote] = useState("");
  const [rebindingAssetId, setRebindingAssetId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showAdminInfo, setShowAdminInfo] = useState(false);
  const [copiedAdminId, setCopiedAdminId] = useState(false);
  const ruleKeySeqRef = useRef(0);
  const ruleKeysByEntryRef = useRef<Map<string, string[]>>(new Map());

  const resolvedSamples = useMemo(
    () => (entry ? resolveEntryLinkedSamples(entry, libraryEntries) : []),
    [entry, libraryEntries],
  );

  const ruleRowKeys = useMemo(() => {
    if (!entry) return [];
    const existing = ruleKeysByEntryRef.current.get(entry.entryId) ?? [];
    const next = [...existing];
    while (next.length < entry.rules.length) {
      ruleKeySeqRef.current += 1;
      next.push(`${entry.entryId}_rk_${ruleKeySeqRef.current}`);
    }
    if (next.length > entry.rules.length) {
      next.length = entry.rules.length;
    }
    ruleKeysByEntryRef.current.set(entry.entryId, next);
    return next;
  }, [entry]);

  const filteredPickerAssets = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    return libraryEntries.filter((asset) => {
      if (pickerKind !== "all" && asset.kind !== pickerKind) return false;
      if (!q) return true;
      const hay = [
        asset.title,
        asset.originalFilename,
        asset.recipe.styleSummary,
        ...asset.recipe.tags,
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [libraryEntries, pickerKind, pickerSearch]);

  if (!entry) {
    return (
      <section
        data-testid="world-bible-editor-empty"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 bg-[var(--bg-canvas)] p-6 text-center"
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--accent-focus)]">
          <BookOpen className="h-6 w-6" strokeWidth={1.6} />
        </div>
        <div className="max-w-md space-y-1.5">
          <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
            必要な種類の設定資料から整理を始めましょう
          </h2>
          <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
            すべての項目を埋める必要はありません。人物・衣装・場所・小物・商品・画風・ブランドの決まりの中から、今の制作で迷いやすいものだけを登録し、共有ライブラリーの見本と紐づけられます。
          </p>
        </div>
        <div className="flex max-w-lg flex-wrap justify-center gap-1.5">
          {WORLD_BIBLE_KIND_ORDER.filter((k) => k !== "custom").map((kind) => {
            const meta = WORLD_BIBLE_KIND_META[kind];
            return (
              <button
                key={kind}
                type="button"
                data-testid={`world-bible-empty-create-${kind}`}
                onClick={() => onCreateEntry(kind)}
                className="flex h-[30px] items-center gap-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
              >
                <WorldBibleKindIcon
                  kind={kind}
                  className="h-3.5 w-3.5 text-[var(--accent-focus)]"
                />
                <span>{meta.shortLabelJa}を追加</span>
              </button>
            );
          })}
        </div>
      </section>
    );
  }

  const kindMeta = WORLD_BIBLE_KIND_META[entry.kind];
  const seriesEnabled = canUseSeriesScope(context);
  const linkedAssetIds = new Set(entry.linkedSamples.map((ref) => ref.assetId));

  const handleAddRule = () => {
    const clean = newRuleText.trim();
    if (!clean) return;
    onUpdateEntry(
      entry.entryId,
      { rules: [...entry.rules, clean] },
      `「${entry.title}」へ決まりを追加`,
    );
    setNewRuleText("");
  };

  const handleUpdateRule = (index: number, value: string) => {
    const nextRules = entry.rules.map((r, idx) => (idx === index ? value : r));
    onUpdateEntry(entry.entryId, { rules: nextRules }, `「${entry.title}」の決まりを更新`);
  };

  const handleRemoveRule = (index: number) => {
    const nextRules = entry.rules.filter((_, idx) => idx !== index);
    onUpdateEntry(entry.entryId, { rules: nextRules }, `「${entry.title}」の決まりを削除`);
  };

  const handleScopeSwitch = (nextScope: WorldBibleScope) => {
    if (nextScope === entry.scope) return;
    if (nextScope === "series" && !seriesEnabled) return;
    onUpdateEntry(
      entry.entryId,
      {
        scope: nextScope,
        seriesId: nextScope === "series" ? context.seriesId : null,
        sharedScopeId: nextScope === "series" ? (context.sharedScopeId ?? null) : null,
        projectId: nextScope === "project" ? context.projectId : null,
      },
      `「${entry.title}」の共有範囲を「${getWorldBibleScopeLabel(nextScope)}」へ変更`,
    );
  };

  return (
    <section
      data-testid="world-bible-editor"
      aria-label="設定記事の編集と見本連携"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto max-w-4xl space-y-4">
          {/* Header Card: Identity, Kind, Disambiguation, Scope */}
          <div className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3.5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5">
                  <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                    種別
                  </span>
                  <select
                    data-testid="world-bible-kind-select"
                    value={entry.kind}
                    onChange={(e) =>
                      onUpdateEntry(
                        entry.entryId,
                        { kind: e.target.value as WorldBibleEntryKind },
                        `種別を「${WORLD_BIBLE_KIND_META[e.target.value as WorldBibleEntryKind].shortLabelJa}」へ変更`,
                      )
                    }
                    className="h-[26px] rounded-[4px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] font-medium text-[var(--select-fg)]"
                  >
                    {WORLD_BIBLE_KIND_ORDER.map((kind) => (
                      <option key={kind} value={kind}>
                        {WORLD_BIBLE_KIND_META[kind].labelJa}
                      </option>
                    ))}
                  </select>
                </label>

                <button
                  type="button"
                  data-testid="world-bible-admin-info-toggle"
                  aria-expanded={showAdminInfo}
                  title="改名しても参照が切れない管理情報を確認・コピー"
                  onClick={() => setShowAdminInfo((prev) => !prev)}
                  className="inline-flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Info className="h-3 w-3" />
                  <span>管理情報</span>
                </button>
              </div>

              {/* Scope Toggle & Delete */}
              <div className="flex flex-wrap items-center gap-2">
                <fieldset
                  aria-label="設定の適用範囲"
                  className="m-0 flex items-center gap-0.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-[2px]"
                >
                  <button
                    type="button"
                    data-testid="world-bible-entry-scope-series"
                    disabled={!seriesEnabled}
                    aria-pressed={entry.scope === "series"}
                    title={
                      seriesEnabled
                        ? `シリーズ「${context.seriesTitle || context.seriesId}」内の各話で共有`
                        : "シリーズ所属作品を開くと選択できます"
                    }
                    onClick={() => handleScopeSwitch("series")}
                    className={`h-[22px] whitespace-nowrap rounded-[3px] border border-transparent px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      entry.scope === "series"
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    シリーズ共通
                  </button>
                  <button
                    type="button"
                    data-testid="world-bible-entry-scope-project"
                    aria-pressed={entry.scope === "project"}
                    onClick={() => handleScopeSwitch("project")}
                    className={`h-[22px] whitespace-nowrap rounded-[3px] border border-transparent px-2 text-[10px] font-medium transition-colors ${
                      entry.scope === "project"
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    この作品のみ
                  </button>
                </fieldset>

                {confirmDelete ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="h-[24px] rounded-[3px] border border-[var(--border-default)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    >
                      やめる
                    </button>
                    <button
                      type="button"
                      data-testid="world-bible-confirm-delete-btn"
                      onClick={() => {
                        setConfirmDelete(false);
                        onRemoveEntry(entry.entryId);
                      }}
                      className="border border-transparent h-[24px] rounded-[3px] bg-[var(--status-danger)] px-2 text-[10px] font-semibold text-[var(--status-danger-on-solid)] enabled:hover:brightness-110"
                    >
                      本当に削除
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    data-testid="world-bible-delete-entry-btn"
                    onClick={() => setConfirmDelete(true)}
                    title="この設定記事を削除"
                    aria-label="この設定記事を削除"
                    className="flex h-[24px] w-[24px] items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {showAdminInfo && (
              <div
                data-testid="world-bible-admin-info-panel"
                className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[10px] text-[var(--text-secondary)]"
              >
                <span data-testid="world-bible-immutable-id" className="font-mono">
                  管理識別子: {entry.entryId}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(entry.entryId);
                    setCopiedAdminId(true);
                    window.setTimeout(() => setCopiedAdminId(false), 1500);
                  }}
                  className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Copy className="h-3 w-3" />
                  <span>{copiedAdminId ? "コピー済み" : "コピー"}</span>
                </button>
              </div>
            )}

            {/* Duplicate Name Notice */}
            {isDuplicateTitle && (
              <div
                data-testid="world-bible-duplicate-warning"
                className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[5px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2.5 py-2 text-[10.5px] text-[var(--tone-amber-fg)]"
              >
                <div className="flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    同じ名称「{entry.title}」の設定が {sameTitleEntries.length}{" "}
                    件あります。内部参照で厳密に区別されており、改名しても見本リンクは保たれます。区別メモを入力すると一覧で見分けやすくなります。
                  </span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {sameTitleEntries
                    .filter((other) => other.entryId !== entry.entryId)
                    .map((other) => (
                      <button
                        key={other.entryId}
                        type="button"
                        onClick={() => onSelectEntry(other.entryId)}
                        className="rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        別の「{other.title}」
                        {other.disambiguationTag ? `（${other.disambiguationTag}）` : ""}
                        へ移動
                      </button>
                    ))}
                </div>
              </div>
            )}

            {/* Title + Disambiguation Grid */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
              <label className="block space-y-1 md:col-span-7">
                <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                  設定の名称（改名しても見本リンクは切れません）
                </span>
                <input
                  type="text"
                  data-testid="world-bible-title-input"
                  value={entry.title}
                  onChange={(e) =>
                    onUpdateEntry(entry.entryId, { title: e.target.value }, "設定名称を変更")
                  }
                  placeholder={kindMeta.placeholderTitle}
                  className="h-[32px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[13px] font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </label>

              <label className="block space-y-1 md:col-span-5">
                <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                  同名区別メモ（任意）
                </span>
                <input
                  type="text"
                  data-testid="world-bible-disambig-input"
                  value={entry.disambiguationTag}
                  onChange={(e) =>
                    onUpdateEntry(
                      entry.entryId,
                      { disambiguationTag: e.target.value },
                      "区別メモを変更",
                    )
                  }
                  placeholder="例: 第1話 現代編 / クライアントA向け"
                  className="h-[32px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </label>
            </div>

            {/* Custom Tags Editor (#688) */}
            <div
              data-testid="world-bible-tags-editor"
              className="mt-2.5 flex flex-wrap items-center gap-1.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10.5px]"
            >
              <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-secondary)]">
                <Tag className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>タグ</span>
              </span>
              {normalizeWorldBibleTags(entry.tags).map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)]"
                >
                  <span>{tag}</span>
                  <button
                    type="button"
                    aria-label={`タグ「${tag}」を削除`}
                    data-testid={`world-bible-tag-remove-${tag}`}
                    onClick={() =>
                      onUpdateEntry(
                        entry.entryId,
                        {
                          tags: normalizeWorldBibleTags(entry.tags).filter(
                            (t) => t.toLowerCase() !== tag.toLowerCase(),
                          ),
                        },
                        `タグ「${tag}」を削除`,
                      )
                    }
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              ))}
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  data-testid="world-bible-tag-input"
                  aria-label="追加するタグ名"
                  value={newTagDraft}
                  onChange={(e) => setNewTagDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && newTagDraft.trim()) {
                      e.preventDefault();
                      const nextTags = normalizeWorldBibleTags([
                        ...normalizeWorldBibleTags(entry.tags),
                        newTagDraft,
                      ]);
                      onUpdateEntry(
                        entry.entryId,
                        { tags: nextTags },
                        `タグ「${newTagDraft.trim()}」を追加`,
                      );
                      setNewTagDraft("");
                    }
                  }}
                  placeholder="例: 第1章・重要"
                  maxLength={24}
                  className="h-[22px] w-[120px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="world-bible-tag-add-btn"
                  onClick={() => {
                    if (!newTagDraft.trim()) return;
                    const nextTags = normalizeWorldBibleTags([
                      ...normalizeWorldBibleTags(entry.tags),
                      newTagDraft,
                    ]);
                    onUpdateEntry(
                      entry.entryId,
                      { tags: nextTags },
                      `タグ「${newTagDraft.trim()}」を追加`,
                    );
                    setNewTagDraft("");
                  }}
                  className="inline-flex h-[22px] items-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Plus className="h-2.5 w-2.5" />
                  <span>追加</span>
                </button>
              </div>
            </div>

            {/* Version Stack Quick Status Bar (#509) */}
            {versionSummary && onOpenVersionsTab && (
              <div
                data-testid="world-bible-editor-version-bar"
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10.5px]"
              >
                <div className="flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1 font-mono font-bold text-[var(--text-primary)]">
                    <GitBranch className="h-3 w-3 text-[var(--accent-focus)]" />
                    <span>
                      版管理: {versionSummary.latestLabel}（全 {versionSummary.revisionCount} 版）
                    </span>
                  </span>
                  <span>採用記録 {versionSummary.adoptionCount} 件</span>
                  {versionSummary.pinnedCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                      <Lock className="h-2.5 w-2.5" />
                      <span>承認固定 {versionSummary.pinnedCount} 件</span>
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="world-bible-open-versions-btn"
                  onClick={onOpenVersionsTab}
                  className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <GitBranch className="h-3 w-3 text-[var(--accent-focus)]" />
                  <span>版管理・選択改訂を開く</span>
                </button>
              </div>
            )}

            {/* Optional Graph & Map Quick Jump Bar (#511 — only shown when linked) */}
            {graphMapSummary && (onOpenGraphTab || onOpenMapTab) && (
              <div
                data-testid="world-bible-editor-graph-map-bar"
                className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10.5px]"
              >
                <div className="flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                    <Network className="h-3 w-3 text-[var(--accent-focus)]" />
                    <span>
                      相関リンク {graphMapSummary.relationCount} 件 · 所属{" "}
                      {graphMapSummary.affiliationCount} 件
                    </span>
                  </span>
                  {graphMapSummary.isPinnedOnMap && (
                    <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--badge-main-fg)]">
                      <MapPin className="h-2.5 w-2.5" />
                      <span>舞台地図に配置済み</span>
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  {onOpenGraphTab && (
                    <button
                      type="button"
                      data-testid="world-bible-open-graph-btn"
                      onClick={onOpenGraphTab}
                      className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                    >
                      <Network className="h-3 w-3 text-[var(--accent-focus)]" />
                      <span>相関図で見る</span>
                    </button>
                  )}
                  {onOpenMapTab && graphMapSummary.isPinnedOnMap && (
                    <button
                      type="button"
                      data-testid="world-bible-open-map-btn"
                      onClick={onOpenMapTab}
                      className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                    >
                      <MapPin className="h-3 w-3 text-[var(--accent-focus)]" />
                      <span>舞台地図で見る</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Optional Story Timeline Quick Jump Bar (#512 — only shown when linked) */}
            {storyTimelineSummary && onOpenTimelineTab && (
              <div
                data-testid="world-bible-editor-timeline-bar"
                className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10.5px]"
              >
                <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                  <CalendarClock className="h-3 w-3 text-[var(--tone-amber-fg)]" />
                  <span>
                    作中時系列: 関連出来事 {storyTimelineSummary.eventCount} 件 · 状態履歴{" "}
                    {storyTimelineSummary.factCount} 件
                  </span>
                </span>
                <button
                  type="button"
                  data-testid="world-bible-open-timeline-btn"
                  onClick={onOpenTimelineTab}
                  className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                >
                  <CalendarClock className="h-3 w-3 text-[var(--tone-amber-fg)]" />
                  <span>年表・時系列で見る</span>
                </button>
              </div>
            )}
          </div>

          {/* Linked Samples Section (Core Bidirectional Anchor) */}
          <div
            data-testid="world-bible-linked-samples-section"
            className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3.5"
          >
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Link2 className="h-4 w-4 text-[var(--accent-focus)]" strokeWidth={1.8} />
                <h3 className="text-[12px] font-semibold text-[var(--text-primary)]">
                  根拠となる見本（共有素材ライブラリー連携 · {resolvedSamples.length} 件）
                </h3>
              </div>
              <button
                type="button"
                data-testid="world-bible-toggle-sample-picker-btn"
                onClick={() => {
                  setRebindingAssetId(null);
                  setPickerOpen((prev) => !prev);
                }}
                className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10.5px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Plus className="h-3 w-3" />
                <span>{pickerOpen ? "ピッカーを閉じる" : "共有ライブラリーから見本を紐づけ"}</span>
              </button>
            </div>

            {/* Inline Sample Picker */}
            {pickerOpen && (
              <div
                data-testid="world-bible-sample-picker"
                className="mb-3 space-y-2.5 rounded-[5px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                    紐づける見本素材を選択（絵・音・映像・3Dモデル）
                  </span>
                  <button
                    type="button"
                    aria-label="見本ピッカーを閉じる"
                    onClick={() => setPickerOpen(false)}
                    className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    data-testid="world-bible-picker-role-input"
                    value={pickerRoleLabel}
                    onChange={(e) => setPickerRoleLabel(e.target.value)}
                    placeholder="役割ラベル（例: 衣装正面見本 / テーマ音 / 製品3D正本）"
                    className="h-[28px] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                  <input
                    type="text"
                    data-testid="world-bible-picker-note-input"
                    value={pickerNote}
                    onChange={(e) => setPickerNote(e.target.value)}
                    placeholder="参照メモ（例: 金属粗さとLED色味のみ参照）"
                    className="h-[28px] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="relative min-w-[160px] flex-1">
                    <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      data-testid="world-bible-picker-search-input"
                      value={pickerSearch}
                      onChange={(e) => setPickerSearch(e.target.value)}
                      placeholder="共有素材を検索..."
                      className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-6 pr-2 text-[10.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {SAMPLE_KIND_FILTERS.map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setPickerKind(tab.id)}
                        className={`h-[24px] rounded-[3px] border px-2 text-[10px] font-medium ${
                          pickerKind === tab.id
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid max-h-[200px] grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                  {filteredPickerAssets.length === 0 ? (
                    <p className="col-span-full py-3 text-center text-[11px] text-[var(--text-muted)]">
                      該当する見本素材が共有ライブラリーに見つかりません。
                    </p>
                  ) : (
                    filteredPickerAssets.map((asset) => {
                      const alreadyLinked = linkedAssetIds.has(asset.id);
                      const assetKindMeta = ASSET_KIND_META[asset.kind];
                      return (
                        <button
                          key={asset.id}
                          type="button"
                          data-testid={`world-bible-picker-asset-${asset.id}`}
                          onClick={() => {
                            onLinkSample(entry.entryId, asset, pickerRoleLabel, pickerNote);
                            setPickerRoleLabel("");
                            setPickerNote("");
                            setPickerOpen(false);
                          }}
                          className="flex items-center gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 text-left transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                        >
                          <img
                            src={resolveAssetThumbUrl(asset)}
                            alt={asset.title}
                            className="h-9 w-11 shrink-0 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] object-cover"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                              {asset.title}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                              <span>{assetKindMeta.labelJa}</span>
                              {alreadyLinked && (
                                <span className="rounded bg-[var(--tone-emerald-bg)] px-1 text-[var(--badge-main-fg)]">
                                  紐づけ済
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* Linked Samples Grid */}
            {resolvedSamples.length === 0 ? (
              <div
                data-testid="world-bible-no-samples"
                className="rounded-[5px] border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 py-4 text-center text-[11px] text-[var(--text-secondary)]"
              >
                まだ見本が紐づいていません。「共有ライブラリーから見本を紐づけ」から絵・音・映像・3Dモデルを関連付けると、説明と見本を一緒にたどれます。
              </div>
            ) : (
              <div className="space-y-2">
                {resolvedSamples.map((resolved) => {
                  const { ref, status, asset, renamedSinceLink, sameTitleDifferentIdCandidates } =
                    resolved;

                  if (status === "missing" || !asset) {
                    const isRebindingThis = rebindingAssetId === ref.assetId;
                    return (
                      <div
                        key={ref.assetId}
                        data-testid={`world-bible-sample-missing-${ref.assetId}`}
                        className="rounded-[5px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] p-3"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex min-w-0 items-start gap-2">
                            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--tone-amber-fg)]" />
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--tone-amber-fg)]">
                                  見本が見つかりません（元の対応を保持）
                                </span>
                                <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                  役割: {ref.roleLabel}
                                </span>
                                <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                  {formatCapturedKindLabel(ref.capturedKind)}
                                </span>
                              </div>
                              <div className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                                元の見本名: {ref.capturedTitle || "（名称控えなし）"}
                              </div>
                              {showAdminInfo && (
                                <div className="font-mono text-[10px] text-[var(--text-secondary)]">
                                  元の管理識別子: {ref.assetId}
                                </div>
                              )}
                              {ref.note && (
                                <p className="text-[10.5px] text-[var(--text-secondary)]">
                                  参照メモ: {ref.note}
                                </p>
                              )}
                              {sameTitleDifferentIdCandidates.length > 0 && (
                                <p
                                  data-testid={`world-bible-no-auto-replace-notice-${ref.assetId}`}
                                  className="rounded-[4px] border border-[var(--tone-amber-border)] bg-[var(--bg-surface)] px-2 py-1 text-[10.5px] text-[var(--text-primary)]"
                                >
                                  同名の別素材（{sameTitleDifferentIdCandidates.length}{" "}
                                  件）が見つかりましたが、識別子が異なるため
                                  <strong>自動では置き換えていません</strong>
                                  。意図した差し替えの場合のみ「別の見本へ付け替える」から選んでください。
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              data-testid={`world-bible-rebind-open-${ref.assetId}`}
                              onClick={() =>
                                setRebindingAssetId(isRebindingThis ? null : ref.assetId)
                              }
                              className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] px-2 text-[10.5px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            >
                              <ArrowRightLeft className="h-3 w-3 text-[var(--accent-focus)]" />
                              <span>別の見本へ付け替える</span>
                            </button>
                            <button
                              type="button"
                              data-testid={`world-bible-unlink-sample-${ref.assetId}`}
                              onClick={() => onUnlinkSample(entry.entryId, ref.assetId)}
                              className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10.5px] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                            >
                              <Unlink className="h-3 w-3" />
                              <span>解除</span>
                            </button>
                          </div>
                        </div>

                        {isRebindingThis && (
                          <div
                            data-testid={`world-bible-rebind-picker-${ref.assetId}`}
                            className="mt-2.5 space-y-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
                          >
                            <div className="text-[10.5px] font-semibold text-[var(--text-primary)]">
                              付け替え先の見本を明示的に選択してください:
                            </div>
                            <div className="grid max-h-[160px] grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                              {libraryEntries.map((candidate) => (
                                <button
                                  key={candidate.id}
                                  type="button"
                                  data-testid={`world-bible-rebind-choose-${candidate.id}`}
                                  onClick={() => {
                                    onRebindSample(entry.entryId, ref.assetId, candidate);
                                    setRebindingAssetId(null);
                                  }}
                                  className="flex items-center gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 text-left hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                                >
                                  <img
                                    src={resolveAssetThumbUrl(candidate)}
                                    alt={candidate.title}
                                    className="h-8 w-10 shrink-0 rounded-[3px] bg-[var(--meter-well-bg)] object-cover"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate text-[10.5px] font-semibold text-[var(--text-primary)]">
                                      {candidate.title}
                                    </div>
                                    <div className="truncate text-[10px] text-[var(--text-secondary)]">
                                      {ASSET_KIND_META[candidate.kind].labelJa}
                                    </div>
                                  </div>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  }

                  const assetKindMeta = ASSET_KIND_META[asset.kind];
                  const thumbSrc = resolveAssetThumbUrl(asset) || buildAssetThumbnailDataUri(asset);
                  return (
                    <div
                      key={ref.assetId}
                      data-testid={`world-bible-sample-card-${asset.id}`}
                      className="flex flex-col gap-2.5 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 sm:flex-row sm:items-center"
                    >
                      <div className="h-[60px] w-[76px] shrink-0 overflow-hidden rounded-[4px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]">
                        <img
                          src={thumbSrc}
                          alt={asset.title}
                          className="h-full w-full object-cover"
                        />
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--badge-main-fg)]">
                            <CheckCircle2 className="h-2.5 w-2.5" />
                            <span>参照一致</span>
                          </span>
                          <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                            {assetKindMeta.labelJa}
                          </span>
                          {renamedSinceLink && (
                            <span
                              data-testid={`world-bible-sample-renamed-badge-${asset.id}`}
                              className="rounded-[3px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 py-0.5 text-[10px] text-[var(--badge-folder-def-fg)]"
                            >
                              改名追従（旧名: {ref.capturedTitle}）
                            </span>
                          )}
                        </div>

                        <div className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                          {asset.title}
                        </div>

                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          <input
                            type="text"
                            aria-label={`見本「${asset.title}」の役割`}
                            value={ref.roleLabel}
                            onChange={(e) =>
                              onUpdateSampleMeta(entry.entryId, ref.assetId, {
                                roleLabel: e.target.value,
                              })
                            }
                            placeholder="役割（例: 衣装正面見本）"
                            className="h-[24px] rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                          />
                          <input
                            type="text"
                            aria-label={`見本「${asset.title}」の参照メモ`}
                            value={ref.note}
                            onChange={(e) =>
                              onUpdateSampleMeta(entry.entryId, ref.assetId, {
                                note: e.target.value,
                              })
                            }
                            placeholder="参照メモ（例: 色味と質感の基準）"
                            className="h-[24px] rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                          />
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5 sm:flex-col sm:items-end">
                        <button
                          type="button"
                          data-testid={`world-bible-open-sample-btn-${asset.id}`}
                          onClick={() => onOpenLibraryAsset(asset.id)}
                          className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10.5px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <ExternalLink className="h-3 w-3 text-[var(--accent-focus)]" />
                          <span>ライブラリーで開く</span>
                        </button>
                        <button
                          type="button"
                          data-testid={`world-bible-unlink-sample-${asset.id}`}
                          onClick={() => onUnlinkSample(entry.entryId, ref.assetId)}
                          className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                        >
                          <Unlink className="h-3 w-3" />
                          <span>紐づけ解除</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Summary & Guardrail Rules Card */}
          <div className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3.5 space-y-3.5">
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                要点（一目で判断できるまとめ）
              </span>
              <textarea
                rows={3}
                data-testid="world-bible-summary-input"
                value={entry.summary}
                onChange={(e) =>
                  onUpdateEntry(entry.entryId, { summary: e.target.value }, "要点を更新")
                }
                placeholder={kindMeta.placeholderSummary}
                className="w-full resize-y rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5 text-[11.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </label>

            {/* Rules checklist */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                  守るべき決まり・禁止事項（{entry.rules.length} 件 · 統一制作指示書へ自動引用）
                </span>
              </div>

              {entry.rules.length > 0 && (
                <div data-testid="world-bible-rules-list" className="space-y-1.5">
                  {entry.rules.map((rule, idx) => {
                    const rowKey = ruleRowKeys[idx] ?? `${entry.entryId}_rk_fallback_${rule}`;
                    return (
                      <div key={rowKey} className="flex items-center gap-1.5">
                        <span className="w-5 shrink-0 text-right font-mono text-[10px] text-[var(--text-muted)]">
                          {idx + 1}.
                        </span>
                        <input
                          type="text"
                          aria-label={`決まり ${idx + 1}`}
                          value={rule}
                          onChange={(e) => handleUpdateRule(idx, e.target.value)}
                          className="h-[28px] flex-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                        />
                        <button
                          type="button"
                          aria-label={`決まり ${idx + 1} を削除`}
                          onClick={() => handleRemoveRule(idx)}
                          className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  data-testid="world-bible-add-rule-input"
                  value={newRuleText}
                  onChange={(e) => setNewRuleText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddRule();
                    }
                  }}
                  placeholder="新しい決まりを入力（例: ロゴ周囲は高さの0.5倍以上余白を確保）"
                  className="h-[28px] flex-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="world-bible-add-rule-btn"
                  disabled={!newRuleText.trim()}
                  onClick={handleAddRule}
                  className="flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[10.5px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Plus className="h-3 w-3" />
                  <span>決まりを追加</span>
                </button>
              </div>
            </div>

            {/* Detailed Notes */}
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                詳細説明・背景・例外メモ
              </span>
              <textarea
                rows={4}
                data-testid="world-bible-details-input"
                value={entry.details}
                onChange={(e) =>
                  onUpdateEntry(entry.entryId, { details: e.target.value }, "詳細説明を更新")
                }
                placeholder="シーンごとの例外、過去話との差分、クライアントからの補足指示などを自由に記録できます"
                className="w-full resize-y rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5 text-[11.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </label>
          </div>
        </div>
      </div>
    </section>
  );
}
