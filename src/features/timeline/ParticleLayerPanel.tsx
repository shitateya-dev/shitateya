import {
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  CloudRain,
  CopyPlus,
  Download,
  Eye,
  EyeOff,
  FolderCog,
  Plus,
  Save,
  Search,
  Shuffle,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import { ParticleForceBudgetStudioPanel } from "./ParticleForceBudgetStudioPanel";
import {
  effectiveDensityAtMs,
  MAX_PARTICLE_DENSITY,
  type ParticleKind,
  type ParticleLayerDepth,
} from "./particleMath";
import {
  filterAndSortParticleRecipes,
  PARTICLE_RECIPE_NAME_MAX,
  PARTICLE_RECIPE_NOTE_MAX,
  type ParticleRecipe,
  type ParticleRecipeConflictPolicy,
  particlePresetActions,
  useParticlePresetStore,
} from "./particlePresetStore";
import { particleStoreActions, useParticleLayerState } from "./particleStore";

export interface ParticleLayerPanelProps {
  studio: StudioStateController;
  /** Optional initial state for the JSON share/exchange drawer */
  defaultExchangeOpen?: boolean;
}

const DISABLED_CONTROL_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const KIND_LABELS: Record<ParticleKind, string> = {
  rain: "雨",
  confetti: "紙吹雪",
};

const DEPTH_LABELS: Record<ParticleLayerDepth, string> = {
  behind: "人物の奥（背面）",
  front: "人物の手前（前面）",
};

export function ParticleLayerPanel({
  studio,
  defaultExchangeOpen = false,
}: ParticleLayerPanelProps) {
  const { particleLayers, selectedId, canUndo, lastError } = useParticleLayerState();
  const presetStore = useParticlePresetStore();
  const [open, setOpen] = useState(true);
  const [overrideError, setOverrideError] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState<{ layerId: string; value: string } | null>(null);

  // Recipe manager state
  const [recipeNameDraft, setRecipeNameDraft] = useState("");
  const [recipeNoteDraft, setRecipeNoteDraft] = useState("");
  const [recipeFavDraft, setRecipeFavDraft] = useState(false);
  const [recipeSearchQuery, setRecipeSearchQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [recipeFeedback, setRecipeFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);

  // JSON pack exchange drawer state
  const [exchangeOpen, setExchangeOpen] = useState(defaultExchangeOpen);
  const [exportJsonText, setExportJsonText] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [importPolicy, setImportPolicy] = useState<ParticleRecipeConflictPolicy>("skip");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);

  const selected = useMemo(
    () => particleLayers.find((p) => p.id === selectedId) ?? particleLayers[0] ?? null,
    [particleLayers, selectedId],
  );

  const filteredRecipes = useMemo(
    () =>
      filterAndSortParticleRecipes(
        presetStore.recipes,
        presetStore.favoriteIds,
        recipeSearchQuery,
        favoritesOnly,
      ),
    [presetStore.recipes, presetStore.favoriteIds, recipeSearchQuery, favoritesOnly],
  );

  const favoriteIdSet = useMemo(() => new Set(presetStore.favoriteIds), [presetStore.favoriteIds]);

  const hasClipboard = presetStore.clipboard !== null;

  const handleDuplicateSelected = () => {
    if (!selected) return;
    const duplicated = particleStoreActions.duplicateLayer(selected.id);
    if (duplicated) {
      setRecipeFeedback({ kind: "ok", text: `「${duplicated.name}」を複製しました。` });
    }
  };

  const handleCopySelected = () => {
    if (!selected) return;
    particlePresetActions.copyFromLayer(selected);
    setRecipeFeedback({ kind: "ok", text: `「${selected.name}」の設定をコピーしました。` });
  };

  const handlePasteToSelected = () => {
    if (!selected || !presetStore.clipboard) {
      setRecipeFeedback({ kind: "error", text: "コピー済みの粒子設定がありません。" });
      return;
    }
    const ok = particleStoreActions.applyParamsToLayer(selected.id, presetStore.clipboard);
    if (ok) {
      setRecipeFeedback({
        kind: "ok",
        text: `「${selected.name}」へコピー済み設定を貼り付けました。`,
      });
    }
  };

  const handleSaveRecipe = () => {
    if (!selected) {
      setRecipeFeedback({
        kind: "error",
        text: "保存する粒子レイヤーを先に追加・選択してください。",
      });
      return;
    }
    const res = particlePresetActions.saveRecipe({
      name: recipeNameDraft,
      note: recipeNoteDraft,
      layer: selected,
      favorite: recipeFavDraft,
    });
    if (!res.ok || !res.recipe) {
      setRecipeFeedback({ kind: "error", text: res.error ?? "レシピを保存できませんでした。" });
      return;
    }
    setRecipeNameDraft("");
    setRecipeNoteDraft("");
    setRecipeFavDraft(false);
    setRecipeFeedback({ kind: "ok", text: `「${res.recipe.name}」を保存しました。` });
  };

  const handleApplyRecipeToSelected = (recipe: ParticleRecipe) => {
    if (!selected) {
      setRecipeFeedback({ kind: "error", text: "反映先の粒子レイヤーを選択してください。" });
      return;
    }
    const ok = particleStoreActions.applyParamsToLayer(selected.id, recipe.params);
    if (ok) {
      setRecipeFeedback({
        kind: "ok",
        text: `「${recipe.name}」を選択層へ反映しました。`,
      });
    }
  };

  const handleAddRecipeAsNewLayer = (recipe: ParticleRecipe) => {
    const created = particleStoreActions.addLayerFromParams(
      recipe.params,
      studio.playheadMs,
      defaultDurationMs,
      recipe.name,
    );
    setRecipeFeedback({
      kind: "ok",
      text: `「${created.name}」を新規層として追加しました。`,
    });
  };

  const handleExportRecipesJson = () => {
    const res = particlePresetActions.exportToJson();
    if (!res.ok) {
      setExportJsonText("");
      setExchangeFeedback({ kind: "error", text: res.error ?? "書き出しできませんでした。" });
      return;
    }
    setExportJsonText(res.json);
    setExchangeFeedback({
      kind: "ok",
      text: `自作レシピ ${res.count}件の共有データを書き出しました。`,
    });
  };

  const handleCopyExportJson = async () => {
    if (!exportJsonText) return;
    try {
      await navigator.clipboard?.writeText(exportJsonText);
      setExchangeFeedback({ kind: "ok", text: "共有データをクリップボードへ複製しました。" });
    } catch {
      setExchangeFeedback({
        kind: "error",
        text: "クリップボードへ複製できませんでした。下の欄から選択してコピーしてください。",
      });
    }
  };

  const handleImportRecipesJson = () => {
    const res = particlePresetActions.importFromJson(importJsonText, importPolicy);
    if (!res.ok) {
      setExchangeFeedback({ kind: "error", text: res.error ?? res.summary });
      return;
    }
    setExchangeFeedback({ kind: "ok", text: res.summary });
  };

  const displayedName =
    selected && nameDraft && nameDraft.layerId === selected.id
      ? nameDraft.value
      : (selected?.name ?? "");

  const commitNameDraft = (layerId: string) => {
    if (nameDraft && nameDraft.layerId === layerId) {
      particleStoreActions.updateLayer(
        layerId,
        (prev) => ({
          ...prev,
          name: nameDraft.value,
        }),
        { gestureKey: `name:${layerId}` },
      );
      setNameDraft(null);
    }
    particleStoreActions.endHistoryGesture(`name:${layerId}`);
  };

  const defaultDurationMs = Math.max(3000, studio.timeline?.totalDurationMs ?? 3000);
  const currentDensity = selected ? effectiveDensityAtMs(selected, studio.playheadMs) : 0;

  return (
    <section
      data-testid="pro-particle-layer-section"
      className="border-b border-[var(--border-default)]"
    >
      <button
        type="button"
        data-testid="particle-section-toggle"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 bg-[var(--bg-surface)] px-2.5 py-2 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          )}
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">雨・紙吹雪（パーティクル）</span>
        </span>
        <span
          data-testid="particle-count-badge"
          className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] tabular-nums"
        >
          {particleLayers.length} 件
        </span>
      </button>

      {open && (
        <div className="space-y-2.5 bg-[var(--bg-panel)] px-2.5 py-2.5 text-[10px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="particle-add-rain-btn"
              onClick={() =>
                particleStoreActions.addPreset(
                  "rain",
                  "behind",
                  studio.playheadMs,
                  defaultDurationMs,
                )
              }
              className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
            >
              <CloudRain className="h-3 w-3" />
              <span>雨を追加</span>
            </button>
            <button
              type="button"
              data-testid="particle-add-confetti-btn"
              onClick={() =>
                particleStoreActions.addPreset(
                  "confetti",
                  "front",
                  studio.playheadMs,
                  defaultDurationMs,
                )
              }
              className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
            >
              <Plus className="h-3 w-3" />
              <span>紙吹雪を追加</span>
            </button>
            <button
              type="button"
              data-testid="particle-undo-btn"
              disabled={!canUndo}
              onClick={() => particleStoreActions.undo()}
              title="直前のパーティクル変更を取り消す"
              className={`ml-auto flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
            >
              <Undo2 className="h-3 w-3" />
              <span>元に戻す</span>
            </button>
          </div>

          {/* Layer Quick Ops: Duplicate / Copy / Paste */}
          <div
            data-testid="particle-quick-ops-bar"
            className="flex flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1"
          >
            <button
              type="button"
              data-testid="particle-duplicate-btn"
              disabled={!selected}
              onClick={handleDuplicateSelected}
              title="選択中の粒子レイヤーを奥・手前重ね用に複製"
              className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
            >
              <CopyPlus className="h-3 w-3 shrink-0" />
              <span>複製</span>
            </button>
            <button
              type="button"
              data-testid="particle-copy-btn"
              disabled={!selected}
              onClick={handleCopySelected}
              title="選択中の粒子設定と途中区間をコピー"
              className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
            >
              <ClipboardCopy className="h-3 w-3 shrink-0" />
              <span>コピー</span>
            </button>
            <button
              type="button"
              data-testid="particle-paste-btn"
              disabled={!selected || !hasClipboard}
              onClick={handlePasteToSelected}
              title={
                hasClipboard
                  ? "コピー済みの粒子設定を選択中の層へ一括貼り付け"
                  : "先にコピーを実行してください"
              }
              className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
                hasClipboard && selected
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
              }`}
            >
              <ClipboardPaste className="h-3 w-3 shrink-0" />
              <span>貼付</span>
            </button>
          </div>

          {lastError && (
            <div
              role="alert"
              data-testid="particle-save-error"
              className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
            >
              <span>{lastError}</span>
              <button
                type="button"
                data-testid="particle-save-error-dismiss"
                aria-label="保存エラーを閉じる"
                onClick={() => particleStoreActions.clearLastError()}
                className="shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] px-1 py-0.5 text-[10px] font-medium hover:bg-[var(--btn-danger-bg-hover)]"
              >
                閉じる
              </button>
            </div>
          )}

          {particleLayers.length === 0 ? (
            <div className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[10px] leading-relaxed text-[var(--text-muted)]">
              同じコマに戻れば必ず同じ位置・回転・色で雨や紙吹雪を再現できます。人物の奥と手前に分けて重ねられます。
            </div>
          ) : (
            <div className="space-y-1">
              {particleLayers.map((layer) => {
                const isSelected = selected?.id === layer.id;
                return (
                  <div
                    key={layer.id}
                    data-testid="particle-layer-row"
                    className={`flex items-center gap-1.5 rounded-[2px] border px-2 py-1 ${
                      isSelected
                        ? "border-[var(--accent-focus)] bg-[var(--bg-active)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    }`}
                  >
                    <button
                      type="button"
                      data-testid="particle-layer-toggle-enabled"
                      aria-label={`${layer.name} の表示を切替`}
                      onClick={() =>
                        particleStoreActions.updateLayer(layer.id, (prev) => ({
                          ...prev,
                          enabled: !prev.enabled,
                        }))
                      }
                      className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      {layer.enabled ? (
                        <Eye className="h-3 w-3 text-[var(--accent-focus)]" />
                      ) : (
                        <EyeOff className="h-3 w-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => particleStoreActions.selectLayer(layer.id)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {layer.name}
                      </span>
                      <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)]">
                        {layer.depth === "behind" ? "奥" : "手前"}
                      </span>
                    </button>
                    <button
                      type="button"
                      data-testid="particle-layer-remove-btn"
                      aria-label={`${layer.name} を削除`}
                      onClick={() => particleStoreActions.removeLayer(layer.id)}
                      className="text-[var(--text-muted)] hover:text-[var(--btn-danger-fg)]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {selected && (
            <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
              <div className="grid grid-cols-[64px_1fr] items-center gap-1.5">
                <label htmlFor="particle-name-input" className="text-[var(--text-secondary)]">
                  名前
                </label>
                <input
                  id="particle-name-input"
                  data-testid="particle-name-input"
                  type="text"
                  value={displayedName}
                  onFocus={() => {
                    particleStoreActions.beginHistoryGesture(`name:${selected.id}`);
                    setNameDraft({ layerId: selected.id, value: selected.name });
                  }}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setNameDraft({ layerId: selected.id, value: nextVal });
                    // Defer empty-string fallback until blur/Enter so select-all + delete does not snap to default name.
                    if (nextVal.trim().length > 0) {
                      particleStoreActions.updateLayer(
                        selected.id,
                        (prev) => ({
                          ...prev,
                          name: nextVal,
                        }),
                        { gestureKey: `name:${selected.id}` },
                      );
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.currentTarget.blur();
                    }
                  }}
                  onBlur={() => commitNameDraft(selected.id)}
                  className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {(["rain", "confetti"] as ParticleKind[]).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    data-testid={`particle-kind-${kind}`}
                    onClick={() =>
                      particleStoreActions.updateLayer(selected.id, (prev) => ({
                        ...prev,
                        kind,
                      }))
                    }
                    className={`rounded-[2px] border px-2 py-1 text-[10px] font-medium ${
                      selected.kind === kind
                        ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {KIND_LABELS[kind]}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {(["behind", "front"] as ParticleLayerDepth[]).map((depth) => (
                  <button
                    key={depth}
                    type="button"
                    data-testid={`particle-depth-${depth}`}
                    onClick={() =>
                      particleStoreActions.updateLayer(selected.id, (prev) => ({
                        ...prev,
                        depth,
                      }))
                    }
                    className={`rounded-[2px] border px-1.5 py-1 text-[10px] font-medium ${
                      selected.depth === depth
                        ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {DEPTH_LABELS[depth]}
                  </button>
                ))}
              </div>

              <div className="space-y-1.5 pt-1">
                <label className="block space-y-0.5">
                  <span className="flex justify-between text-[var(--text-secondary)]">
                    <span>向き（角度）</span>
                    <span className="tabular-nums text-[var(--text-primary)]">
                      {selected.angleDeg.toFixed(0)}°
                    </span>
                  </span>
                  <input
                    type="range"
                    data-testid="particle-angle-slider"
                    min={-75}
                    max={75}
                    step={1}
                    value={selected.angleDeg}
                    onPointerDown={() =>
                      particleStoreActions.beginHistoryGesture(`angle:${selected.id}`)
                    }
                    onPointerUp={() =>
                      particleStoreActions.endHistoryGesture(`angle:${selected.id}`)
                    }
                    onPointerCancel={() =>
                      particleStoreActions.endHistoryGesture(`angle:${selected.id}`)
                    }
                    onBlur={() => particleStoreActions.endHistoryGesture(`angle:${selected.id}`)}
                    onChange={(e) =>
                      particleStoreActions.updateLayer(
                        selected.id,
                        (prev) => ({
                          ...prev,
                          angleDeg: Number(e.target.value),
                        }),
                        { gestureKey: `angle:${selected.id}` },
                      )
                    }
                    className="w-full accent-[var(--accent-focus)]"
                  />
                </label>

                <label className="block space-y-0.5">
                  <span className="flex justify-between text-[var(--text-secondary)]">
                    <span>横風</span>
                    <span className="tabular-nums text-[var(--text-primary)]">
                      {selected.windSpeed.toFixed(2)}
                    </span>
                  </span>
                  <input
                    type="range"
                    data-testid="particle-wind-slider"
                    min={-2}
                    max={2}
                    step={0.05}
                    value={selected.windSpeed}
                    onPointerDown={() =>
                      particleStoreActions.beginHistoryGesture(`wind:${selected.id}`)
                    }
                    onPointerUp={() =>
                      particleStoreActions.endHistoryGesture(`wind:${selected.id}`)
                    }
                    onPointerCancel={() =>
                      particleStoreActions.endHistoryGesture(`wind:${selected.id}`)
                    }
                    onBlur={() => particleStoreActions.endHistoryGesture(`wind:${selected.id}`)}
                    onChange={(e) =>
                      particleStoreActions.updateLayer(
                        selected.id,
                        (prev) => ({
                          ...prev,
                          windSpeed: Number(e.target.value),
                        }),
                        { gestureKey: `wind:${selected.id}` },
                      )
                    }
                    className="w-full accent-[var(--accent-focus)]"
                  />
                </label>

                <div className="block space-y-0.5">
                  <span className="flex items-center justify-between gap-1 text-[var(--text-secondary)]">
                    <span>基本の量（現在位置: {currentDensity} 粒）</span>
                    <input
                      type="number"
                      aria-label="基本の粒数"
                      data-testid="particle-density-input"
                      min={0}
                      max={MAX_PARTICLE_DENSITY}
                      step={5}
                      value={selected.density}
                      onChange={(e) =>
                        particleStoreActions.updateLayer(selected.id, (prev) => ({
                          ...prev,
                          density: Number(e.target.value),
                        }))
                      }
                      className="w-16 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-right text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                  </span>
                  <input
                    type="range"
                    data-testid="particle-density-slider"
                    min={0}
                    max={MAX_PARTICLE_DENSITY}
                    step={5}
                    value={selected.density}
                    onPointerDown={() =>
                      particleStoreActions.beginHistoryGesture(`density:${selected.id}`)
                    }
                    onPointerUp={() =>
                      particleStoreActions.endHistoryGesture(`density:${selected.id}`)
                    }
                    onPointerCancel={() =>
                      particleStoreActions.endHistoryGesture(`density:${selected.id}`)
                    }
                    onBlur={() => particleStoreActions.endHistoryGesture(`density:${selected.id}`)}
                    onChange={(e) =>
                      particleStoreActions.updateLayer(
                        selected.id,
                        (prev) => ({
                          ...prev,
                          density: Number(e.target.value),
                        }),
                        { gestureKey: `density:${selected.id}` },
                      )
                    }
                    className="w-full accent-[var(--accent-focus)]"
                  />
                </div>

                <label className="block space-y-0.5">
                  <span className="flex justify-between text-[var(--text-secondary)]">
                    <span>大きさ</span>
                    <span className="tabular-nums text-[var(--text-primary)]">
                      {selected.sizePx.toFixed(0)} px
                    </span>
                  </span>
                  <input
                    type="range"
                    data-testid="particle-size-slider"
                    min={2}
                    max={64}
                    step={1}
                    value={selected.sizePx}
                    onPointerDown={() =>
                      particleStoreActions.beginHistoryGesture(`size:${selected.id}`)
                    }
                    onPointerUp={() =>
                      particleStoreActions.endHistoryGesture(`size:${selected.id}`)
                    }
                    onPointerCancel={() =>
                      particleStoreActions.endHistoryGesture(`size:${selected.id}`)
                    }
                    onBlur={() => particleStoreActions.endHistoryGesture(`size:${selected.id}`)}
                    onChange={(e) =>
                      particleStoreActions.updateLayer(
                        selected.id,
                        (prev) => ({
                          ...prev,
                          sizePx: Number(e.target.value),
                        }),
                        { gestureKey: `size:${selected.id}` },
                      )
                    }
                    className="w-full accent-[var(--accent-focus)]"
                  />
                </label>

                <label className="block space-y-0.5">
                  <span className="flex justify-between text-[var(--text-secondary)]">
                    <span>落下速度</span>
                    <span className="tabular-nums text-[var(--text-primary)]">
                      {selected.speed.toFixed(2)}
                    </span>
                  </span>
                  <input
                    type="range"
                    data-testid="particle-speed-slider"
                    min={0.1}
                    max={4}
                    step={0.05}
                    value={selected.speed}
                    onPointerDown={() =>
                      particleStoreActions.beginHistoryGesture(`speed:${selected.id}`)
                    }
                    onPointerUp={() =>
                      particleStoreActions.endHistoryGesture(`speed:${selected.id}`)
                    }
                    onPointerCancel={() =>
                      particleStoreActions.endHistoryGesture(`speed:${selected.id}`)
                    }
                    onBlur={() => particleStoreActions.endHistoryGesture(`speed:${selected.id}`)}
                    onChange={(e) =>
                      particleStoreActions.updateLayer(
                        selected.id,
                        (prev) => ({
                          ...prev,
                          speed: Number(e.target.value),
                        }),
                        { gestureKey: `speed:${selected.id}` },
                      )
                    }
                    className="w-full accent-[var(--accent-focus)]"
                  />
                </label>

                <div className="grid grid-cols-[64px_1fr_auto] items-center gap-1.5 pt-0.5">
                  <label htmlFor="particle-seed-input" className="text-[var(--text-secondary)]">
                    シード値
                  </label>
                  <input
                    id="particle-seed-input"
                    data-testid="particle-seed-input"
                    type="number"
                    min={0}
                    max={2147483647}
                    value={selected.seed}
                    onChange={(e) =>
                      particleStoreActions.updateLayer(selected.id, (prev) => ({
                        ...prev,
                        seed: Math.max(0, Math.round(Number(e.target.value) || 0)),
                      }))
                    }
                    className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                  <button
                    type="button"
                    data-testid="particle-seed-randomize-btn"
                    onClick={() =>
                      particleStoreActions.updateLayer(selected.id, (prev) => ({
                        ...prev,
                        seed: (prev.seed * 1103515245 + 12345) & 0x7fffffff,
                      }))
                    }
                    title="別の初期値で配置を変える"
                    className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                  >
                    <Shuffle className="h-3 w-3" />
                  </button>
                </div>

                {selected.kind === "rain" && (
                  <div className="grid grid-cols-[64px_1fr] items-center gap-1.5">
                    <label htmlFor="particle-color-input" className="text-[var(--text-secondary)]">
                      雨の色
                    </label>
                    <input
                      id="particle-color-input"
                      type="color"
                      value={selected.colorHex}
                      onChange={(e) =>
                        particleStoreActions.updateLayer(selected.id, (prev) => ({
                          ...prev,
                          colorHex: e.target.value,
                        }))
                      }
                      className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                    />
                  </div>
                )}
              </div>

              {/* Density override intervals */}
              <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[var(--text-primary)]">途中区間の量変更</span>
                  <button
                    type="button"
                    data-testid="particle-add-override-btn"
                    onClick={() => particleStoreActions.addDensityOverride(selected.id)}
                    className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                  >
                    <Plus className="h-2.5 w-2.5" />
                    <span>区間追加</span>
                  </button>
                </div>
                <p className="text-[10px] leading-relaxed text-[var(--text-muted)]">
                  変更前の区間の粒は位置・番号を変えずに維持されます。
                </p>
                {overrideError && (
                  <div
                    role="alert"
                    data-testid="particle-override-error"
                    className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {overrideError}
                  </div>
                )}
                {selected.densityOverrides.length === 0 ? (
                  <div className="text-[10px] text-[var(--text-muted)]">
                    全体で同じ量（{selected.density} 粒）です。
                  </div>
                ) : (
                  <div className="space-y-1">
                    <div
                      aria-hidden="true"
                      className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-1 px-1 text-[10px] text-[var(--text-secondary)]"
                    >
                      <span>開始 (ms)</span>
                      <span>終了 (ms)</span>
                      <span>粒数</span>
                      <span className="w-3" />
                    </div>
                    {selected.densityOverrides.map((ov) => (
                      <div
                        key={ov.id}
                        data-testid="particle-override-row"
                        className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1"
                      >
                        <input
                          type="number"
                          aria-label="開始ミリ秒"
                          data-testid="particle-override-start"
                          min={0}
                          step={100}
                          value={ov.startMs}
                          onChange={(e) => {
                            const res = particleStoreActions.updateDensityOverride(
                              selected.id,
                              ov.id,
                              { startMs: Number(e.target.value) },
                            );
                            setOverrideError(res.ok ? null : (res.error ?? null));
                          }}
                          className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] tabular-nums text-[var(--text-primary)]"
                        />
                        <input
                          type="number"
                          aria-label="終了ミリ秒"
                          data-testid="particle-override-end"
                          min={100}
                          step={100}
                          value={ov.endMs}
                          onChange={(e) => {
                            const res = particleStoreActions.updateDensityOverride(
                              selected.id,
                              ov.id,
                              { endMs: Number(e.target.value) },
                            );
                            setOverrideError(res.ok ? null : (res.error ?? null));
                          }}
                          className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] tabular-nums text-[var(--text-primary)]"
                        />
                        <input
                          type="number"
                          aria-label="区間の粒数"
                          data-testid="particle-override-density"
                          min={0}
                          max={MAX_PARTICLE_DENSITY}
                          step={5}
                          value={ov.density}
                          onChange={(e) => {
                            const res = particleStoreActions.updateDensityOverride(
                              selected.id,
                              ov.id,
                              { density: Number(e.target.value) },
                            );
                            setOverrideError(res.ok ? null : (res.error ?? null));
                          }}
                          className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] tabular-nums text-[var(--text-primary)]"
                        />
                        <button
                          type="button"
                          data-testid="particle-override-remove"
                          aria-label="区間を削除"
                          onClick={() => {
                            setOverrideError(null);
                            particleStoreActions.removeDensityOverride(selected.id, ov.id);
                          }}
                          className="text-[var(--text-muted)] hover:text-[var(--btn-danger-fg)]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Custom Particle Recipes & JSON Exchange */}
          <div
            data-testid="particle-recipes-section"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
                <FolderCog className="h-3 w-3 shrink-0" />
                自作レシピ（{presetStore.recipes.length}）
              </span>
              <button
                type="button"
                data-testid="particle-exchange-toggle"
                aria-expanded={exchangeOpen}
                onClick={() => setExchangeOpen((prev) => !prev)}
                className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
                  exchangeOpen
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                共有・入出力
              </button>
            </div>

            {/* Save Current Selected Layer as Recipe */}
            <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
              <div className="flex min-w-0 items-center gap-1">
                <input
                  type="text"
                  maxLength={PARTICLE_RECIPE_NAME_MAX}
                  value={recipeNameDraft}
                  data-testid="particle-recipe-name-input"
                  placeholder="レシピ名（例: 強風紙吹雪）"
                  aria-label="自作レシピの名前"
                  onChange={(e) => setRecipeNameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      handleSaveRecipe();
                    }
                  }}
                  className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)]"
                />
                <button
                  type="button"
                  data-testid="particle-recipe-draft-fav-toggle"
                  aria-pressed={recipeFavDraft}
                  title="保存時にお気に入り固定"
                  aria-label="保存時にお気に入り固定"
                  onClick={() => setRecipeFavDraft((prev) => !prev)}
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border ${
                    recipeFavDraft
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--status-warn)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Star className="h-3 w-3" />
                </button>
              </div>
              <div className="flex min-w-0 items-center gap-1">
                <input
                  type="text"
                  maxLength={PARTICLE_RECIPE_NOTE_MAX}
                  value={recipeNoteDraft}
                  data-testid="particle-recipe-note-input"
                  placeholder="演出メモ（サビ後半・奥と重ね等）"
                  aria-label="演出メモ"
                  onChange={(e) => setRecipeNoteDraft(e.target.value)}
                  className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)]"
                />
                <button
                  type="button"
                  data-testid="particle-recipe-save-btn"
                  disabled={!selected}
                  onClick={handleSaveRecipe}
                  title={
                    selected ? "選択中の粒子設定をレシピ保存" : "先に粒子レイヤーを追加してください"
                  }
                  className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-medium text-[var(--accent-on-solid)] ${DISABLED_CONTROL_CLS}`}
                >
                  <Save className="h-3 w-3 shrink-0" />
                  <span>保存</span>
                </button>
              </div>
            </div>

            {recipeFeedback && (
              <p
                data-testid="particle-recipe-feedback"
                role={recipeFeedback.kind === "error" ? "alert" : "status"}
                className={`m-0 rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
                  recipeFeedback.kind === "error"
                    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                }`}
              >
                {recipeFeedback.text}
              </p>
            )}

            {/* Search & Favorites Filter */}
            <div className="flex min-w-0 items-center gap-1">
              <div className="relative min-w-0 flex-1">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]"
                />
                <input
                  type="search"
                  value={recipeSearchQuery}
                  data-testid="particle-recipe-search-input"
                  placeholder="レシピ名・メモ・種別で検索"
                  aria-label="自作レシピを検索"
                  onChange={(e) => setRecipeSearchQuery(e.target.value)}
                  className="w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-1 pr-1.5 pl-6 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)]"
                />
              </div>
              <button
                type="button"
                data-testid="particle-recipe-fav-filter"
                aria-pressed={favoritesOnly}
                onClick={() => setFavoritesOnly((prev) => !prev)}
                className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium ${
                  favoritesOnly
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Star className="h-3 w-3 shrink-0" />
                <span>お気に入り</span>
              </button>
            </div>

            {/* Recipe List */}
            {filteredRecipes.length === 0 ? (
              <p
                data-testid="particle-recipes-empty"
                className="m-0 rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
              >
                {presetStore.recipes.length === 0
                  ? "まだ自作レシピがありません。現在の粒子設定を名前付きで保存できます。"
                  : "条件に一致する自作レシピはありません。"}
              </p>
            ) : (
              <ul
                data-testid="particle-recipes-list"
                className="m-0 flex max-h-52 list-none flex-col gap-1 overflow-y-auto p-0"
              >
                {filteredRecipes.map((recipe) => {
                  const isFav = favoriteIdSet.has(recipe.id);
                  const kindLabel = recipe.params.kind === "rain" ? "雨" : "紙吹雪";
                  const depthLabel = recipe.params.depth === "behind" ? "奥" : "手前";
                  return (
                    <li
                      key={recipe.id}
                      data-testid="particle-recipe-item"
                      className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="h-3 w-3 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                          style={{
                            backgroundColor:
                              recipe.params.kind === "rain"
                                ? recipe.params.colorHex
                                : "var(--accent-focus)",
                          }}
                        />
                        <span className="min-w-0 flex-1 truncate text-[10px] font-medium text-[var(--text-primary)]">
                          {recipe.name}
                        </span>
                        <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] text-[var(--text-muted)]">
                          {kindLabel}・{depthLabel}
                        </span>
                      </div>
                      {(recipe.note || recipe.params.densityOverrides.length > 0) && (
                        <div className="flex flex-wrap items-center gap-1 text-[10px] text-[var(--text-muted)]">
                          {recipe.note && <span className="break-words">{recipe.note}</span>}
                          {recipe.params.densityOverrides.length > 0 && (
                            <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                              区間 {recipe.params.densityOverrides.length}
                            </span>
                          )}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center justify-end gap-1">
                        <button
                          type="button"
                          data-testid="particle-recipe-fav-btn"
                          aria-pressed={isFav}
                          title={isFav ? "お気に入り固定を解除" : "お気に入り固定"}
                          aria-label={`${recipe.name}をお気に入り切替`}
                          onClick={() => particlePresetActions.toggleFavorite(recipe.id)}
                          className={`flex h-5 w-5 items-center justify-center rounded-[2px] border ${
                            isFav
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--status-warn)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <Star className="h-2.5 w-2.5" />
                        </button>
                        <button
                          type="button"
                          data-testid="particle-recipe-apply-btn"
                          disabled={!selected}
                          onClick={() => handleApplyRecipeToSelected(recipe)}
                          className={`whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
                        >
                          選択層に反映
                        </button>
                        <button
                          type="button"
                          data-testid="particle-recipe-add-new-btn"
                          onClick={() => handleAddRecipeAsNewLayer(recipe)}
                          className="whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                        >
                          新規層追加
                        </button>
                        <button
                          type="button"
                          data-testid="particle-recipe-delete-btn"
                          title={`${recipe.name}を削除`}
                          aria-label={`${recipe.name}を削除`}
                          onClick={() => {
                            particlePresetActions.deleteRecipe(recipe.id);
                            setRecipeFeedback({
                              kind: "ok",
                              text: `「${recipe.name}」を削除しました。`,
                            });
                          }}
                          className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {/* JSON Pack Export / Import Drawer */}
            {exchangeOpen && (
              <div
                data-testid="particle-exchange-drawer"
                className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
                    レシピ集の共有データ（JSON）
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      data-testid="particle-export-json-btn"
                      onClick={handleExportRecipesJson}
                      className="flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Download className="h-3 w-3 shrink-0" />
                      書き出し
                    </button>
                    <button
                      type="button"
                      data-testid="particle-copy-json-btn"
                      disabled={!exportJsonText}
                      onClick={handleCopyExportJson}
                      className={`whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
                    >
                      複製
                    </button>
                  </div>
                </div>

                {exportJsonText && (
                  <textarea
                    readOnly
                    rows={4}
                    value={exportJsonText}
                    data-testid="particle-export-json-textarea"
                    aria-label="書き出したレシピデータ"
                    className="font-timecode w-full resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none"
                  />
                )}

                <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <label
                      htmlFor="particle-import-policy-select"
                      className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
                    >
                      重複時の扱い
                    </label>
                    <select
                      id="particle-import-policy-select"
                      value={importPolicy}
                      data-testid="particle-import-policy-select"
                      onChange={(e) =>
                        setImportPolicy(e.target.value as ParticleRecipeConflictPolicy)
                      }
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    >
                      <option value="skip">スキップ</option>
                      <option value="overwrite">上書き</option>
                      <option value="rename">別名追加</option>
                    </select>
                  </div>
                  <textarea
                    rows={3}
                    value={importJsonText}
                    data-testid="particle-import-json-textarea"
                    placeholder="受け取った JSON レシピデータを貼り付け"
                    aria-label="取り込むレシピデータ"
                    onChange={(e) => setImportJsonText(e.target.value)}
                    className="font-timecode w-full resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)]"
                  />
                  <button
                    type="button"
                    data-testid="particle-import-json-btn"
                    onClick={handleImportRecipesJson}
                    className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)]"
                  >
                    <Upload className="h-3 w-3 shrink-0" />
                    レシピを取り込む
                  </button>
                </div>

                {exchangeFeedback && (
                  <p
                    data-testid="particle-exchange-feedback"
                    role={exchangeFeedback.kind === "error" ? "alert" : "status"}
                    className={`m-0 rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
                      exchangeFeedback.kind === "error"
                        ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    }`}
                  >
                    {exchangeFeedback.text}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      <ParticleForceBudgetStudioPanel
        projectId={studio.timeline?.projectId ?? studio.project?.id ?? null}
      />
    </section>
  );
}
