import {
  AlertTriangle,
  BookOpen,
  Clapperboard,
  Compass,
  Download,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Map as MapIcon,
  MapPin,
  Network,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type {
  AssetLibraryEntryDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import { buildAssetThumbnailDataUri } from "../library/assetLibraryClient";
import { CASTING_SCOPE_META, type ShotCastingDocument } from "./shotCastingEngine";
import type { WorldBibleContext, WorldBibleEntry, WorldBibleEntryKind } from "./worldBibleEngine";
import {
  type ResolvedMapPin,
  resolveWorldStageMapView,
  WORLD_KIND_PRESETS,
  WORLD_MAP_PIN_COLOR_META,
  type WorldKindPresetId,
  type WorldMapPinColor,
} from "./worldGraphMapEngine";
import {
  applyCommercialGraphMapDemo,
  applyWorldbuildingGraphMapDemo,
} from "./worldGraphMapPresets";
import { useWorldGraphMapState, worldGraphMapActions } from "./worldGraphMapStore";
import {
  buildWorldStageMapCsv,
  buildWorldStageMapJson,
  buildWorldStageMapMarkdown,
  filterWorldStageMapPins,
  planWorldStageMapImport,
  type WorldStageMapImportPolicy,
} from "./worldStageMapExport";

export interface WorldStageMapPanelProps {
  context: WorldBibleContext;
  visibleEntries: readonly WorldBibleEntry[];
  libraryEntries: readonly AssetLibraryEntryDto_Serialize[];
  castingDocument: ShotCastingDocument;
  timeline?: TimelineSnapshotDto_Serialize | null;
  resolveAssetThumbUrl: (asset: AssetLibraryEntryDto_Serialize) => string;
  onOpenLibraryAsset: (assetId: string) => void;
  onJumpToArticle: (entryId: string) => void;
  onJumpToGraphNode: (entryId: string) => void;
  onJumpToCastingCut: (clipId: string, sceneId: string | null) => void;
  onJumpToCastingScene: (sceneId: string) => void;
  onCreateEntry: (kind: WorldBibleEntryKind) => void;
  /** Optional initial expanded state for the export/share drawer */
  defaultExchangeOpen?: boolean;
}

const PRESET_ORDER: readonly Exclude<WorldKindPresetId, "custom">[] = [
  "all",
  "worldbuilding",
  "commercial",
];

const PIN_COLORS: readonly WorldMapPinColor[] = ["emerald", "sky", "amber", "rose", "violet"];

const DISABLED_CONTROL_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

type ExportFormat = "markdown" | "csv" | "json";

export function WorldStageMapPanel({
  context,
  visibleEntries,
  libraryEntries,
  castingDocument,
  timeline = null,
  resolveAssetThumbUrl,
  onOpenLibraryAsset,
  onJumpToArticle,
  onJumpToGraphNode,
  onJumpToCastingCut,
  onJumpToCastingScene,
  onCreateEntry,
  defaultExchangeOpen = false,
}: WorldStageMapPanelProps) {
  const graphState = useWorldGraphMapState();
  const [zoom, setZoom] = useState(1);
  const [placingLocationId, setPlacingLocationId] = useState<string | null>(null);
  const [draggingPinId, setDraggingPinId] = useState<string | null>(null);
  const [dragOrigin, setDragOrigin] = useState<{
    readonly pinId: string;
    readonly xPercent: number;
    readonly yPercent: number;
  } | null>(null);
  const [dragPinPreview, setDragPinPreview] = useState<{
    readonly pinId: string;
    readonly xPercent: number;
    readonly yPercent: number;
  } | null>(null);

  // Pin search & filter state
  const [searchQuery, setSearchQuery] = useState("");
  const [colorFilter, setColorFilter] = useState<WorldMapPinColor | "all">("all");
  const [cutsOnlyFilter, setCutsOnlyFilter] = useState(false);

  // Export / Import drawer state
  const [exchangeOpen, setExchangeOpen] = useState(defaultExchangeOpen);
  const [exportFormat, setExportFormat] = useState<ExportFormat>("markdown");
  const [exportOutputText, setExportOutputText] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [importPolicy, setImportPolicy] = useState<WorldStageMapImportPolicy>("skip");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);

  const mapBoardRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const mapView = useMemo(
    () =>
      resolveWorldStageMapView({
        document: graphState.document,
        visibleEntries,
        libraryEntries,
        castingDocument,
        context,
        timeline,
      }),
    [castingDocument, context, graphState.document, libraryEntries, timeline, visibleEntries],
  );

  const filteredPins = useMemo(
    () =>
      filterWorldStageMapPins(mapView.pins, {
        query: searchQuery,
        color: colorFilter,
        cutsOnly: cutsOnlyFilter,
      }),
    [mapView.pins, searchQuery, colorFilter, cutsOnlyFilter],
  );

  const hasActiveFilter = searchQuery.trim().length > 0 || colorFilter !== "all" || cutsOnlyFilter;

  const selectedPin: ResolvedMapPin | null = useMemo(() => {
    if (graphState.selectedPinId) {
      const exact = mapView.pins.find((p) => p.pin.pinId === graphState.selectedPinId);
      if (exact) return exact;
    }
    return filteredPins[0] ?? mapView.pins[0] ?? null;
  }, [filteredPins, graphState.selectedPinId, mapView.pins]);

  const activePresetMeta =
    graphState.activePreset !== "custom" ? WORLD_KIND_PRESETS[graphState.activePreset] : null;
  const isCommercialMode = graphState.activePreset === "commercial";
  const canUndo = graphState.past.length > 0;
  const canRedo = graphState.future.length > 0;

  const computePercentFromPointer = (clientX: number, clientY: number) => {
    const board = mapBoardRef.current;
    if (!board) return { xPercent: 50, yPercent: 50 };
    const rect = board.getBoundingClientRect();
    const xPercent = ((clientX - rect.left) / Math.max(1, rect.width)) * 100;
    const yPercent = ((clientY - rect.top) / Math.max(1, rect.height)) * 100;
    return {
      xPercent: Math.max(4, Math.min(96, Math.round(xPercent * 10) / 10)),
      yPercent: Math.max(6, Math.min(94, Math.round(yPercent * 10) / 10)),
    };
  };

  const handleBoardClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (!placingLocationId) return;
    const { xPercent, yPercent } = computePercentFromPointer(event.clientX, event.clientY);
    worldGraphMapActions.placePin({
      locationEntryId: placingLocationId,
      xPercent,
      yPercent,
      color: isCommercialMode ? "amber" : "emerald",
    });
    setPlacingLocationId(null);
  };

  const handlePinPointerDown = (
    event: React.PointerEvent<HTMLButtonElement>,
    pinItem: ResolvedMapPin,
  ) => {
    event.stopPropagation();
    worldGraphMapActions.selectPin(pinItem.pin.pinId);
    const origin = {
      pinId: pinItem.pin.pinId,
      xPercent: pinItem.pin.xPercent,
      yPercent: pinItem.pin.yPercent,
    };
    setDraggingPinId(pinItem.pin.pinId);
    setDragOrigin(origin);
    setDragPinPreview(origin);
  };

  const handleBoardPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingPinId) return;
    const { xPercent, yPercent } = computePercentFromPointer(event.clientX, event.clientY);
    setDragPinPreview({ pinId: draggingPinId, xPercent, yPercent });
  };

  const handleBoardPointerUp = () => {
    if (draggingPinId && dragPinPreview && dragOrigin) {
      const movedX = Math.abs(dragPinPreview.xPercent - dragOrigin.xPercent);
      const movedY = Math.abs(dragPinPreview.yPercent - dragOrigin.yPercent);
      // Avoid polluting Undo history on plain click / zero-distance pointer release
      if (movedX > 0.05 || movedY > 0.05) {
        worldGraphMapActions.movePin(
          draggingPinId,
          dragPinPreview.xPercent,
          dragPinPreview.yPercent,
        );
      }
    }
    setDraggingPinId(null);
    setDragOrigin(null);
    setDragPinPreview(null);
  };

  const handleUploadMapImage = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        worldGraphMapActions.updateMapConfig({
          backgroundImageUrl: reader.result,
          backgroundImageName: file.name,
        });
      }
    };
    reader.readAsDataURL(file);
    event.target.value = "";
  };

  const handleQuickPlaceLocation = (locationEntryId: string, index: number) => {
    const col = index % 3;
    const row = Math.floor(index / 3);
    worldGraphMapActions.placePin({
      locationEntryId,
      xPercent: Math.min(84, 24 + col * 26),
      yPercent: Math.min(82, 28 + row * 24),
      color: isCommercialMode ? "amber" : "emerald",
    });
  };

  const handleClearFilters = () => {
    setSearchQuery("");
    setColorFilter("all");
    setCutsOnlyFilter(false);
  };

  const handleGenerateExport = (format: ExportFormat) => {
    setExportFormat(format);
    const targetPins = mapView.pins;
    if (format === "markdown") {
      setExportOutputText(buildWorldStageMapMarkdown(mapView.mapConfig, targetPins));
      setExchangeFeedback({
        kind: "ok",
        text: `文書形式（Markdown）で ${targetPins.length} 件の地点一覧を書き出しました。`,
      });
    } else if (format === "csv") {
      setExportOutputText(buildWorldStageMapCsv(mapView.mapConfig, targetPins));
      setExchangeFeedback({
        kind: "ok",
        text: `表計算形式（CSV）で ${targetPins.length} 件の地点一覧を書き出しました。`,
      });
    } else {
      setExportOutputText(buildWorldStageMapJson(mapView.mapConfig, targetPins));
      setExchangeFeedback({
        kind: "ok",
        text: `共有形式（JSON）で ${targetPins.length} 件の配置データを書き出しました。`,
      });
    }
  };

  const handleCopyExport = async () => {
    if (!exportOutputText) return;
    try {
      await navigator.clipboard?.writeText(exportOutputText);
      setExchangeFeedback({ kind: "ok", text: "書き出し内容をクリップボードへ複製しました。" });
    } catch {
      setExchangeFeedback({
        kind: "error",
        text: "クリップボードへ複製できませんでした。下の欄から選択してコピーしてください。",
      });
    }
  };

  const handleImportLayout = () => {
    const locationEntries = visibleEntries.filter((e) => e.kind === "location");
    const plan = planWorldStageMapImport(
      importJsonText,
      importPolicy,
      locationEntries,
      mapView.pins,
      isCommercialMode ? "amber" : "emerald",
    );
    if (!plan.ok) {
      setExchangeFeedback({ kind: "error", text: plan.error ?? plan.summary });
      return;
    }
    if (plan.mapTitle || plan.scaleLabel) {
      worldGraphMapActions.updateMapConfig({
        ...(plan.mapTitle ? { mapTitle: plan.mapTitle } : {}),
        ...(plan.scaleLabel ? { scaleLabel: plan.scaleLabel } : {}),
      });
    }
    for (const item of plan.items) {
      worldGraphMapActions.placePin({
        ...(item.existingPinId ? { pinId: item.existingPinId } : {}),
        locationEntryId: item.locationEntryId,
        xPercent: item.xPercent,
        yPercent: item.yPercent,
        color: item.color,
        regionNote: item.regionNote,
      });
    }
    const missingNote =
      plan.missingLocations.length > 0
        ? `（未登録: ${plan.missingLocations.slice(0, 3).join("、")}${plan.missingLocations.length > 3 ? " ほか" : ""}）`
        : "";
    setExchangeFeedback({ kind: "ok", text: `${plan.summary}${missingNote}` });
  };

  return (
    <section
      data-testid="world-stage-map-panel"
      aria-label="舞台地図と地点ピン管理"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {/* Top Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
            <MapIcon className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
            <span>{activePresetMeta?.mapHeadingJa ?? "舞台地図"}</span>
          </span>

          <input
            type="text"
            aria-label="地図タイトル"
            data-testid="world-map-title-input"
            value={mapView.mapConfig.mapTitle}
            onChange={(e) => worldGraphMapActions.updateMapConfig({ mapTitle: e.target.value })}
            className="h-[24px] w-[160px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] font-medium text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />

          <fieldset
            aria-label="用途別プリセット"
            className="m-0 flex items-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5 text-[10px]"
          >
            {PRESET_ORDER.map((presetId) => {
              const meta = WORLD_KIND_PRESETS[presetId];
              const active = graphState.activePreset === presetId;
              return (
                <button
                  key={presetId}
                  type="button"
                  data-testid={`world-map-preset-${presetId}`}
                  aria-pressed={active}
                  onClick={() => worldGraphMapActions.setKindPreset(presetId)}
                  className={`whitespace-nowrap rounded-[3px] px-2 py-0.5 font-medium transition-colors ${
                    active
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {meta.shortLabelJa}
                </button>
              );
            })}
          </fieldset>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {/* Undo / Redo Buttons (backed by worldGraphMapStore history) */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="world-map-undo-btn"
              disabled={!canUndo}
              onClick={() => worldGraphMapActions.undo()}
              title="直前の地図操作を元に戻す"
              className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
            >
              <Undo2 className="h-3 w-3 shrink-0" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              data-testid="world-map-redo-btn"
              disabled={!canRedo}
              onClick={() => worldGraphMapActions.redo()}
              title="取り消した地図操作をやり直す"
              className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
            >
              <Redo2 className="h-3 w-3 shrink-0" />
              <span>やり直す</span>
            </button>
          </div>

          <button
            type="button"
            data-testid="world-map-exchange-toggle"
            aria-expanded={exchangeOpen}
            onClick={() => setExchangeOpen((prev) => !prev)}
            className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
              exchangeOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Download className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span>一覧書出・共有</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleUploadMapImage}
            className="hidden"
          />
          <button
            type="button"
            data-testid="world-map-upload-image-btn"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Upload className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>背景地図画像を読み込み</span>
          </button>

          {mapView.mapConfig.backgroundImageUrl && (
            <button
              type="button"
              data-testid="world-map-clear-image-btn"
              onClick={() =>
                worldGraphMapActions.updateMapConfig({
                  backgroundImageUrl: null,
                  backgroundImageName: null,
                })
              }
              className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <span>内蔵グリッドに戻す</span>
            </button>
          )}

          <button
            type="button"
            data-testid="world-map-add-location-btn"
            onClick={() => onCreateEntry("location")}
            className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>{isCommercialMode ? "撮影場所を追加" : "場所設定を追加"}</span>
          </button>

          <div className="flex items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
            <button
              type="button"
              aria-label="地図を縮小"
              onClick={() => setZoom((z) => Math.max(0.7, Math.round((z - 0.15) * 100) / 100))}
              className="flex h-[22px] w-[22px] items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ZoomOut className="h-3 w-3" />
            </button>
            <span className="px-1.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              aria-label="地図を拡大"
              onClick={() => setZoom((z) => Math.min(2.2, Math.round((z + 0.15) * 100) / 100))}
              className="flex h-[22px] w-[22px] items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ZoomIn className="h-3 w-3" />
            </button>
            <button
              type="button"
              aria-label="縮尺をリセット"
              onClick={() => setZoom(1)}
              className="flex h-[22px] w-[22px] items-center justify-center border-l border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Pin Search & Filter Bar */}
      <div
        data-testid="world-map-filter-bar"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-[10px]"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="relative min-w-0">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]"
            />
            <input
              type="search"
              value={searchQuery}
              data-testid="world-map-search-input"
              aria-label="地点ピンを検索"
              placeholder="場所名・移動メモで検索"
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-[24px] w-[190px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] py-0.5 pr-2 pl-6 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)]"
            />
          </div>

          <fieldset
            className="m-0 flex items-center gap-1 border-0 p-0"
            aria-label="ピン色で絞り込み"
          >
            <button
              type="button"
              data-testid="world-map-filter-color-all"
              aria-pressed={colorFilter === "all"}
              onClick={() => setColorFilter("all")}
              className={`h-[22px] whitespace-nowrap rounded-[3px] border px-1.5 text-[10px] font-medium ${
                colorFilter === "all"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              全色
            </button>
            {PIN_COLORS.map((colorKey) => {
              const meta = WORLD_MAP_PIN_COLOR_META[colorKey];
              const active = colorFilter === colorKey;
              return (
                <button
                  key={colorKey}
                  type="button"
                  data-testid={`world-map-filter-color-${colorKey}`}
                  aria-label={`${meta.labelJa}のピンで絞り込み`}
                  aria-pressed={active}
                  onClick={() => setColorFilter(active ? "all" : colorKey)}
                  title={meta.labelJa}
                  className={`flex h-[22px] w-[22px] items-center justify-center rounded-[3px] border ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-default)]"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    style={{ backgroundColor: meta.hex }}
                    className="h-3 w-3 rounded-full border border-[var(--border-default)]"
                  />
                </button>
              );
            })}
          </fieldset>

          <button
            type="button"
            data-testid="world-map-filter-cuts-only"
            aria-pressed={cutsOnlyFilter}
            onClick={() => setCutsOnlyFilter((prev) => !prev)}
            className={`inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
              cutsOnlyFilter
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Clapperboard className="h-3 w-3 shrink-0" />
            <span>登場カットあり</span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span
            data-testid="world-map-filter-count"
            className="whitespace-nowrap rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium tabular-nums text-[var(--text-secondary)]"
          >
            表示 {filteredPins.length} / {mapView.pins.length} 件
          </span>
          {hasActiveFilter && (
            <button
              type="button"
              data-testid="world-map-filter-clear"
              onClick={handleClearFilters}
              className="inline-flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <X className="h-3 w-3 shrink-0" />
              <span>条件を解除</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Split: Interactive Stage Map Canvas + Right Pin Inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left/Center Map Viewport */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
          {/* Placement Instruction Banner */}
          {placingLocationId && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-primary)]">
              <span>
                地図上の配置したい位置をクリックしてください（対象:{" "}
                {visibleEntries.find((e) => e.entryId === placingLocationId)?.title ?? "場所"}）
              </span>
              <button
                type="button"
                onClick={() => setPlacingLocationId(null)}
                className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
              >
                キャンセル
              </button>
            </div>
          )}

          <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
            <div
              ref={mapBoardRef}
              data-testid="world-stage-map-canvas"
              style={{
                width: `${Math.round(780 * zoom)}px`,
                height: `${Math.round(480 * zoom)}px`,
              }}
              onPointerMove={handleBoardPointerMove}
              onPointerUp={handleBoardPointerUp}
              onPointerLeave={handleBoardPointerUp}
              className="relative shrink-0 overflow-hidden rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-sm"
            >
              {placingLocationId && (
                <button
                  type="button"
                  aria-label="クリックした位置へ地点ピンを配置"
                  onClick={handleBoardClick}
                  className="absolute inset-0 z-30 cursor-crosshair bg-transparent"
                />
              )}
              {/* Background: Uploaded Map Image OR Built-in Cartographic Grid SVG */}
              {mapView.mapConfig.backgroundImageUrl ? (
                <img
                  src={mapView.mapConfig.backgroundImageUrl}
                  alt={mapView.mapConfig.mapTitle}
                  draggable={false}
                  className="pointer-events-none h-full w-full object-cover"
                />
              ) : (
                <svg
                  role="img"
                  aria-label="内蔵の基準グリッド舞台地図"
                  viewBox="0 0 780 480"
                  className="pointer-events-none h-full w-full"
                >
                  <title>内蔵の基準グリッド舞台地図</title>
                  <defs>
                    <pattern
                      id="stage-map-grid-minor"
                      width="26"
                      height="26"
                      patternUnits="userSpaceOnUse"
                    >
                      <path
                        d="M 26 0 L 0 0 0 26"
                        fill="none"
                        stroke="var(--border-subtle)"
                        strokeWidth="0.8"
                      />
                    </pattern>
                    <pattern
                      id="stage-map-grid-major"
                      width="130"
                      height="120"
                      patternUnits="userSpaceOnUse"
                    >
                      <rect width="130" height="120" fill="url(#stage-map-grid-minor)" />
                      <path
                        d="M 130 0 L 0 0 0 120"
                        fill="none"
                        stroke="var(--border-default)"
                        strokeWidth="1.2"
                      />
                    </pattern>
                  </defs>
                  <rect width="780" height="480" fill="var(--bg-panel)" />
                  <rect width="780" height="480" fill="url(#stage-map-grid-major)" />

                  {/* Subtle topographic contour lines */}
                  <path
                    d="M 40 350 Q 180 280 310 330 T 620 260 T 760 220"
                    fill="none"
                    stroke="var(--accent-focus)"
                    strokeWidth="1.25"
                    strokeDasharray="6 6"
                    opacity="0.28"
                  />
                  <path
                    d="M 20 140 Q 220 190 410 130 T 750 175"
                    fill="none"
                    stroke="var(--accent-focus)"
                    strokeWidth="1.25"
                    strokeDasharray="4 6"
                    opacity="0.22"
                  />

                  {/* Sector Labels (A1..F4) */}
                  {["A", "B", "C", "D", "E", "F"].map((colLabel, idx) => (
                    <text
                      key={colLabel}
                      x={idx * 130 + 12}
                      y="18"
                      fill="var(--text-muted)"
                      fontSize="10"
                      fontWeight="600"
                    >
                      {colLabel}
                    </text>
                  ))}
                  {[1, 2, 3, 4].map((rowLabel, idx) => (
                    <text
                      key={rowLabel}
                      x="8"
                      y={idx * 120 + 112}
                      fill="var(--text-muted)"
                      fontSize="10"
                      fontWeight="600"
                    >
                      {rowLabel}
                    </text>
                  ))}

                  {/* Compass Rose */}
                  <g transform="translate(730, 44)">
                    <circle
                      cx="0"
                      cy="0"
                      r="18"
                      fill="var(--bg-surface)"
                      stroke="var(--border-default)"
                      strokeWidth="1.2"
                    />
                    <path d="M 0 -13 L 4 0 L 0 -3 L -4 0 Z" fill="var(--accent-focus)" />
                    <path d="M 0 13 L 4 0 L 0 3 L -4 0 Z" fill="var(--text-muted)" />
                    <text
                      x="0"
                      y="-21"
                      textAnchor="middle"
                      fill="var(--text-secondary)"
                      fontSize="10"
                      fontWeight="700"
                    >
                      N
                    </text>
                  </g>
                </svg>
              )}

              {/* Map Scale & Title Footer Badge */}
              <div className="pointer-events-none absolute bottom-2.5 left-3 flex items-center gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-2.5 py-1 text-[10px] text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--text-primary)]">
                  {mapView.mapConfig.mapTitle}
                </span>
                <span>·</span>
                <span>{mapView.mapConfig.scaleLabel}</span>
              </div>

              {/* Interactive Location Pins (SSOT by locationEntryId) */}
              {filteredPins.map((item) => {
                const isSelected = selectedPin?.pin.pinId === item.pin.pinId;
                const pos =
                  dragPinPreview && dragPinPreview.pinId === item.pin.pinId
                    ? dragPinPreview
                    : item.pin;
                const colorMeta = WORLD_MAP_PIN_COLOR_META[item.pin.color];

                return (
                  <button
                    key={item.pin.pinId}
                    type="button"
                    data-testid={`world-map-pin-${item.locationEntry.entryId}`}
                    aria-pressed={isSelected}
                    style={{
                      left: `${pos.xPercent}%`,
                      top: `${pos.yPercent}%`,
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      worldGraphMapActions.selectPin(item.pin.pinId);
                    }}
                    onPointerDown={(e) => handlePinPointerDown(e, item)}
                    className={`group absolute -translate-x-1/2 -translate-y-1/2 select-none focus:outline-none ${
                      isSelected ? "z-20" : "z-10 hover:z-20"
                    }`}
                  >
                    <div className="flex flex-col items-center gap-1">
                      <span
                        style={{ borderColor: colorMeta.hex }}
                        className={`flex h-7 w-7 items-center justify-center rounded-full border-[3px] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-md transition-transform ${
                          isSelected
                            ? "scale-115 ring-2 ring-[var(--accent-focus)]"
                            : "group-hover:scale-110"
                        }`}
                      >
                        <MapPin className="h-3.5 w-3.5" strokeWidth={2.2} />
                      </span>
                      <span
                        className={`flex items-center gap-1 whitespace-nowrap rounded-[4px] border px-2 py-0.5 text-[10.5px] font-semibold shadow-sm ${
                          isSelected
                            ? "border-[var(--accent-focus)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)]/95 text-[var(--text-primary)]"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          style={{ backgroundColor: colorMeta.hex }}
                          className="inline-block h-2 w-2 shrink-0 rounded-full"
                        />
                        <span>{item.locationEntry.title}</span>
                        {item.appearingCuts.length > 0 && (
                          <span className="rounded-[2px] bg-[var(--accent-tint)] px-1 text-[10px] tabular-nums text-[var(--text-primary)]">
                            {item.appearingCuts.length}カット
                          </span>
                        )}
                      </span>
                    </div>
                  </button>
                );
              })}

              {/* Filtered Empty State Overlay */}
              {mapView.pins.length > 0 && filteredPins.length === 0 && !placingLocationId && (
                <div
                  data-testid="world-map-filtered-empty"
                  className="pointer-events-auto absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[var(--bg-canvas)]/60 p-6 text-center backdrop-blur-[1px]"
                >
                  <div className="max-w-sm space-y-2 rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 shadow-md">
                    <p className="text-[11px] font-medium text-[var(--text-primary)]">
                      絞り込み条件に一致する地点ピンはありません。
                    </p>
                    <button
                      type="button"
                      onClick={handleClearFilters}
                      className="inline-flex h-[26px] items-center gap-1 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <X className="h-3 w-3" />
                      <span>条件を解除</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Empty Map Guidance Overlay */}
              {mapView.pins.length === 0 && !placingLocationId && (
                <div
                  data-testid="world-map-empty-overlay"
                  className="pointer-events-auto absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)]/55 p-6 text-center backdrop-blur-[1px]"
                >
                  <div className="max-w-md space-y-1.5 rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 shadow-md">
                    <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
                      {isCommercialMode
                        ? "撮影場所をロケ地図へ配置できます（任意）"
                        : "舞台地図は必要な作品だけで使えます"}
                    </h2>
                    <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      地図を使わない作品でも既存の設定や編集に支障はありません。場所設定をピン配置すると、地点クリックだけで説明・背景見本・登場カット一覧をそのままたどれます。
                    </p>
                    <div className="flex flex-wrap justify-center gap-1.5 pt-2">
                      {mapView.unpinnedLocationEntries.length > 0 ? (
                        <button
                          type="button"
                          data-testid="world-map-quick-place-first-btn"
                          onClick={() => {
                            const first = mapView.unpinnedLocationEntries[0];
                            if (first) handleQuickPlaceLocation(first.entryId, 0);
                          }}
                          className="inline-flex h-[26px] items-center gap-1 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10.5px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <MapPin className="h-3 w-3 text-[var(--accent-focus)]" />
                          <span>「{mapView.unpinnedLocationEntries[0]?.title}」を地図へ配置</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            data-testid="world-map-demo-worldbuilding-btn"
                            onClick={() => applyWorldbuildingGraphMapDemo(context, libraryEntries)}
                            className="inline-flex h-[26px] items-center gap-1 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10.5px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            <Sparkles className="h-3 w-3 text-[var(--accent-focus)]" />
                            <span>物語・舞台地図サンプル</span>
                          </button>
                          <button
                            type="button"
                            data-testid="world-map-demo-commercial-btn"
                            onClick={() => applyCommercialGraphMapDemo(context, libraryEntries)}
                            className="inline-flex h-[26px] items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            <Compass className="h-3 w-3 text-[var(--accent-focus)]" />
                            <span>広告ロケ地図サンプル</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Location Pin Inspector */}
        <aside
          data-testid="world-map-inspector"
          aria-label="地点ピンの説明・背景見本・登場カット"
          className="flex w-[340px] shrink-0 flex-col overflow-hidden border-l border-[var(--border-default)] bg-[var(--bg-panel)] xl:w-[376px]"
        >
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
            {/* Export & JSON Layout Share Drawer */}
            {exchangeOpen && (
              <div
                data-testid="world-map-exchange-drawer"
                className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 text-[10px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="font-semibold text-[var(--text-primary)]">
                    ロケ・舞台一覧の書き出しと共有
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      data-testid="world-map-export-md-btn"
                      onClick={() => handleGenerateExport("markdown")}
                      className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-medium ${
                        exportFormat === "markdown" && exportOutputText
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      Markdown
                    </button>
                    <button
                      type="button"
                      data-testid="world-map-export-csv-btn"
                      onClick={() => handleGenerateExport("csv")}
                      className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-medium ${
                        exportFormat === "csv" && exportOutputText
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      CSV
                    </button>
                    <button
                      type="button"
                      data-testid="world-map-export-json-btn"
                      onClick={() => handleGenerateExport("json")}
                      className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-medium ${
                        exportFormat === "json" && exportOutputText
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      JSON
                    </button>
                    <button
                      type="button"
                      disabled={!exportOutputText}
                      data-testid="world-map-copy-export-btn"
                      onClick={handleCopyExport}
                      className={`rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
                    >
                      複製
                    </button>
                  </div>
                </div>

                {exportOutputText && (
                  <textarea
                    readOnly
                    rows={4}
                    value={exportOutputText}
                    data-testid="world-map-export-textarea"
                    aria-label="書き出した一覧データ"
                    className="font-timecode w-full resize-y rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none"
                  />
                )}

                <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <label
                      htmlFor="world-map-import-policy-select"
                      className="text-[10px] font-medium text-[var(--text-secondary)]"
                    >
                      重複時の扱い
                    </label>
                    <select
                      id="world-map-import-policy-select"
                      value={importPolicy}
                      data-testid="world-map-import-policy-select"
                      onChange={(e) => setImportPolicy(e.target.value as WorldStageMapImportPolicy)}
                      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    >
                      <option value="skip">既存ピンを維持（スキップ）</option>
                      <option value="overwrite">座標・色・メモを上書き</option>
                      <option value="unpinned_only">未配置地点のみ追加</option>
                    </select>
                  </div>
                  <textarea
                    rows={3}
                    value={importJsonText}
                    data-testid="world-map-import-textarea"
                    placeholder="受け取った共有データ（JSON）を貼り付け"
                    aria-label="取り込む地図配置データ"
                    onChange={(e) => setImportJsonText(e.target.value)}
                    className="font-timecode w-full resize-y rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)]"
                  />
                  <button
                    type="button"
                    data-testid="world-map-import-json-btn"
                    onClick={handleImportLayout}
                    className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-3 w-3 shrink-0" />
                    <span>地図配置を取り込む</span>
                  </button>
                </div>

                {exchangeFeedback && (
                  <p
                    data-testid="world-map-exchange-feedback"
                    role={exchangeFeedback.kind === "error" ? "alert" : "status"}
                    className={`m-0 rounded-[3px] border px-2 py-1 text-[10px] leading-snug ${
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

            {/* Unpinned Location Tray */}
            {mapView.unpinnedLocationEntries.length > 0 && (
              <div className="space-y-1.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                <div className="flex items-center justify-between text-[10.5px] font-semibold text-[var(--text-primary)]">
                  <span>
                    未配置の{isCommercialMode ? "撮影場所" : "場所設定"}（
                    {mapView.unpinnedLocationEntries.length} 件）
                  </span>
                </div>
                <div className="space-y-1">
                  {mapView.unpinnedLocationEntries.map((loc, idx) => (
                    <div
                      key={loc.entryId}
                      className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1"
                    >
                      <span className="min-w-0 truncate text-[11px] font-medium text-[var(--text-primary)]">
                        {loc.title}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          data-testid={`world-map-place-mode-${loc.entryId}`}
                          onClick={() => setPlacingLocationId(loc.entryId)}
                          className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                        >
                          位置を選んで配置
                        </button>
                        <button
                          type="button"
                          data-testid={`world-map-quick-place-${loc.entryId}`}
                          onClick={() => handleQuickPlaceLocation(loc.entryId, idx)}
                          className="rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          配置
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Selected Pin Full SSOT Detail */}
            {selectedPin ? (
              <div data-testid="world-map-pin-inspector" className="space-y-3">
                {/* 1. Location Setting Explanation (SSOT from #507 WorldBibleEntry) */}
                <div className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <span className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-emerald-fg)]">
                        <MapPin className="h-2.5 w-2.5" />
                        <span>{isCommercialMode ? "撮影場所" : "場所・舞台"}</span>
                      </span>
                      <h3
                        data-testid="world-map-selected-pin-title"
                        className="truncate text-[14px] font-bold text-[var(--text-primary)]"
                      >
                        {selectedPin.locationEntry.title}
                      </h3>
                      {selectedPin.locationEntry.disambiguationTag && (
                        <p className="text-[10px] text-[var(--text-secondary)]">
                          {selectedPin.locationEntry.disambiguationTag}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label="地図からこの地点ピンを外す"
                      onClick={() => worldGraphMapActions.removePin(selectedPin.pin.pinId)}
                      className="rounded-[3px] border border-[var(--border-default)] p-1 text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {selectedPin.locationEntry.summary ? (
                    <p
                      data-testid="world-map-selected-pin-summary"
                      className="text-[11px] leading-relaxed text-[var(--text-secondary)]"
                    >
                      {selectedPin.locationEntry.summary}
                    </p>
                  ) : (
                    <p className="text-[10.5px] text-[var(--text-muted)]">
                      場所の要約はまだ記入されていません。
                    </p>
                  )}

                  {selectedPin.locationEntry.rules.length > 0 && (
                    <ul className="space-y-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 text-[10.5px] text-[var(--text-primary)]">
                      {selectedPin.locationEntry.rules.map((rule) => (
                        <li key={rule} className="flex items-start gap-1.5">
                          <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]" />
                          <span>{rule}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {/* Map Pin Memo + Color Swatches */}
                  <div className="space-y-1.5 pt-1">
                    <label className="block space-y-1 text-[10px] text-[var(--text-secondary)]">
                      <span>地図上の地理・移動メモ</span>
                      <input
                        type="text"
                        value={selectedPin.pin.regionNote}
                        onChange={(e) =>
                          worldGraphMapActions.placePin({
                            pinId: selectedPin.pin.pinId,
                            locationEntryId: selectedPin.pin.locationEntryId,
                            xPercent: selectedPin.pin.xPercent,
                            yPercent: selectedPin.pin.yPercent,
                            color: selectedPin.pin.color,
                            regionNote: e.target.value,
                          })
                        }
                        placeholder="例: 北門から徒歩8分 / スタジオAから車で25分"
                        className="h-[26px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                    </label>
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] text-[var(--text-secondary)]">ピン色:</span>
                      <div className="flex items-center gap-1">
                        {PIN_COLORS.map((colorKey) => {
                          const meta = WORLD_MAP_PIN_COLOR_META[colorKey];
                          const active = selectedPin.pin.color === colorKey;
                          return (
                            <button
                              key={colorKey}
                              type="button"
                              aria-label={`ピン色を${meta.labelJa}に変更`}
                              aria-pressed={active}
                              onClick={() =>
                                worldGraphMapActions.placePin({
                                  pinId: selectedPin.pin.pinId,
                                  locationEntryId: selectedPin.pin.locationEntryId,
                                  xPercent: selectedPin.pin.xPercent,
                                  yPercent: selectedPin.pin.yPercent,
                                  color: colorKey,
                                  regionNote: selectedPin.pin.regionNote,
                                })
                              }
                              style={{ backgroundColor: meta.hex }}
                              className={`h-4 w-4 rounded-full border-2 border-[var(--bg-surface)] transition-transform ${
                                active
                                  ? "scale-110 ring-2 ring-[var(--accent-focus)]"
                                  : "hover:scale-105"
                              }`}
                            />
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* Direct Jumps to Article & Graph */}
                  <div className="grid grid-cols-2 gap-1.5 pt-1">
                    <button
                      type="button"
                      data-testid="world-map-jump-article-btn"
                      onClick={() => onJumpToArticle(selectedPin.locationEntry.entryId)}
                      className="inline-flex h-[26px] items-center justify-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10.5px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <BookOpen className="h-3 w-3 text-[var(--accent-focus)]" />
                      <span>場所の設定を開く</span>
                    </button>
                    <button
                      type="button"
                      data-testid="world-map-jump-graph-btn"
                      onClick={() => onJumpToGraphNode(selectedPin.locationEntry.entryId)}
                      className="inline-flex h-[26px] items-center justify-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Network className="h-3 w-3 text-[var(--accent-focus)]" />
                      <span>相関図で見る</span>
                    </button>
                  </div>
                </div>

                {/* 2. Linked Background Samples (#507 Shared Asset Library SSOT) */}
                <div
                  data-testid="world-map-pin-samples"
                  className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                      <ImageIcon className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                      <span>紐づく背景見本</span>
                    </span>
                    <span className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                      {selectedPin.linkedSamples.length} 件
                    </span>
                  </div>

                  {selectedPin.linkedSamples.length === 0 ? (
                    <p className="text-[10.5px] text-[var(--text-secondary)]">
                      この場所へ紐づく背景見本はまだありません。「場所の設定を開く」から共有ライブラリーの見本を紐づけられます。
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {selectedPin.linkedSamples.map((sample) => {
                        const resolvedAsset = sample.asset;
                        const thumbUrl = resolvedAsset
                          ? resolveAssetThumbUrl(resolvedAsset) ||
                            buildAssetThumbnailDataUri(resolvedAsset)
                          : null;
                        return (
                          <div
                            key={sample.ref.assetId}
                            className="flex items-center gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
                          >
                            {thumbUrl ? (
                              <img
                                src={thumbUrl}
                                alt={resolvedAsset?.title ?? sample.ref.capturedTitle}
                                className="h-11 w-14 shrink-0 rounded-[3px] border border-[var(--border-default)] object-cover"
                              />
                            ) : (
                              <div className="flex h-11 w-14 shrink-0 items-center justify-center rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]">
                                <AlertTriangle className="h-4 w-4" />
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                                {resolvedAsset ? resolvedAsset.title : sample.ref.capturedTitle}
                              </p>
                              <p className="truncate text-[10px] text-[var(--text-secondary)]">
                                {sample.ref.roleLabel}
                                {sample.ref.note ? ` · ${sample.ref.note}` : ""}
                              </p>
                              {sample.status === "missing" && (
                                <p className="text-[10px] font-medium text-[var(--tone-amber-fg)]">
                                  共有ライブラリーで見本が未検出です
                                </p>
                              )}
                            </div>
                            {resolvedAsset && (
                              <button
                                type="button"
                                data-testid={`world-map-open-sample-${resolvedAsset.id}`}
                                onClick={() => onOpenLibraryAsset(resolvedAsset.id)}
                                className="inline-flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                              >
                                <span>見本</span>
                                <ExternalLink className="h-2.5 w-2.5" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 3. Appearing Cuts & Scenes (#508 Shot Casting SSOT) */}
                <div
                  data-testid="world-map-pin-cuts"
                  className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                      <Clapperboard className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                      <span>この場所が登場するカット一覧</span>
                    </span>
                    <span className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                      {selectedPin.appearingCuts.length} カット
                    </span>
                  </div>

                  {selectedPin.appearingScenes.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {selectedPin.appearingScenes.map((scene) => (
                        <button
                          key={scene.sceneId}
                          type="button"
                          data-testid={`world-map-jump-scene-${scene.sceneId}`}
                          onClick={() => onJumpToCastingScene(scene.sceneId)}
                          className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-purple-fg)] hover:bg-[var(--tone-purple-bg-hover)]"
                        >
                          <span>場面: {scene.sceneTitle}</span>
                          <ExternalLink className="h-2.5 w-2.5" />
                        </button>
                      ))}
                    </div>
                  )}

                  {selectedPin.appearingCuts.length === 0 ? (
                    <p className="text-[10.5px] text-[var(--text-secondary)]">
                      まだこの場所が割り当てられたカットはありません。「場面割り当て」タブで場所を指定するとここへ自動連携されます。
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {selectedPin.appearingCuts.map((cut) => (
                        <button
                          key={cut.clipId}
                          type="button"
                          data-testid={`world-map-jump-cut-${cut.clipId}`}
                          onClick={() => onJumpToCastingCut(cut.clipId, cut.sceneId)}
                          className="w-full space-y-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 text-left transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                              <Film className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                              <span className="truncate">{cut.clipName}</span>
                            </span>
                            <span className="inline-flex shrink-0 items-center gap-1 text-[10px] font-medium text-[var(--accent-focus)]">
                              <span>カットを開く</span>
                              <ExternalLink className="h-2.5 w-2.5" />
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                            {cut.sceneTitle && <span>場面: {cut.sceneTitle}</span>}
                            {cut.timeOfDay && <span>· {cut.timeOfDay}</span>}
                            {cut.weather && <span>· {cut.weather}</span>}
                            {cut.sourceLevel && (
                              <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px]">
                                {CASTING_SCOPE_META[cut.sourceLevel].shortLabelJa}指定
                              </span>
                            )}
                          </div>
                          {cut.castMembers.length > 0 && (
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {cut.castMembers.map((member) => (
                                <span
                                  key={member.entryId}
                                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)]"
                                >
                                  {member.displayTitle}
                                  {member.costumeOrColor ? `（${member.costumeOrColor}）` : ""}
                                </span>
                              ))}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="rounded-[6px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-center text-[11px] text-[var(--text-secondary)]">
                地図上の地点ピンを選択すると、場所の説明・背景見本・登場カット一覧をここへ表示します。
              </div>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}
