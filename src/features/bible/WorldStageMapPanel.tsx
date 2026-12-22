import {
  AlertTriangle,
  BookOpen,
  Clapperboard,
  Compass,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Map as MapIcon,
  MapPin,
  Network,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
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
}

const PRESET_ORDER: readonly Exclude<WorldKindPresetId, "custom">[] = [
  "all",
  "worldbuilding",
  "commercial",
];

const PIN_COLORS: readonly WorldMapPinColor[] = ["emerald", "sky", "amber", "rose", "violet"];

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
}: WorldStageMapPanelProps) {
  const graphState = useWorldGraphMapState();
  const [zoom, setZoom] = useState(1);
  const [placingLocationId, setPlacingLocationId] = useState<string | null>(null);
  const [draggingPinId, setDraggingPinId] = useState<string | null>(null);
  const [dragPinPreview, setDragPinPreview] = useState<{
    readonly pinId: string;
    readonly xPercent: number;
    readonly yPercent: number;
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

  const selectedPin: ResolvedMapPin | null = useMemo(() => {
    if (graphState.selectedPinId) {
      const exact = mapView.pins.find((p) => p.pin.pinId === graphState.selectedPinId);
      if (exact) return exact;
    }
    return mapView.pins[0] ?? null;
  }, [graphState.selectedPinId, mapView.pins]);

  const activePresetMeta =
    graphState.activePreset !== "custom" ? WORLD_KIND_PRESETS[graphState.activePreset] : null;
  const isCommercialMode = graphState.activePreset === "commercial";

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
    setDraggingPinId(pinItem.pin.pinId);
    setDragPinPreview({
      pinId: pinItem.pin.pinId,
      xPercent: pinItem.pin.xPercent,
      yPercent: pinItem.pin.yPercent,
    });
  };

  const handleBoardPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingPinId) return;
    const { xPercent, yPercent } = computePercentFromPointer(event.clientX, event.clientY);
    setDragPinPreview({ pinId: draggingPinId, xPercent, yPercent });
  };

  const handleBoardPointerUp = () => {
    if (draggingPinId && dragPinPreview) {
      worldGraphMapActions.movePin(draggingPinId, dragPinPreview.xPercent, dragPinPreview.yPercent);
    }
    setDraggingPinId(null);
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
            className="h-[24px] w-[180px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] font-medium text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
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
            className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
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
              className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <span>内蔵グリッドに戻す</span>
            </button>
          )}

          <button
            type="button"
            data-testid="world-map-add-location-btn"
            onClick={() => onCreateEntry("location")}
            className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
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
                      fontSize="9"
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
              {mapView.pins.map((item) => {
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
                        style={{ backgroundColor: colorMeta.hex }}
                        className={`flex h-7 w-7 items-center justify-center rounded-full border-2 border-[var(--bg-surface)] text-white shadow-md transition-transform ${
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
                        <span>{item.locationEntry.title}</span>
                        {item.appearingCuts.length > 0 && (
                          <span className="rounded-[2px] bg-[var(--accent-tint)] px-1 text-[9.5px] tabular-nums text-[var(--accent-focus)]">
                            {item.appearingCuts.length}カット
                          </span>
                        )}
                      </span>
                    </div>
                  </button>
                );
              })}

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
                          className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                        >
                          位置を選んで配置
                        </button>
                        <button
                          type="button"
                          data-testid={`world-map-quick-place-${loc.entryId}`}
                          onClick={() => handleQuickPlaceLocation(loc.entryId, idx)}
                          className="rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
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
                      <span className="inline-flex items-center gap-1 rounded-[3px] border border-emerald-500/45 bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--badge-main-fg)]">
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
                      className="rounded-[3px] border border-[var(--border-default)] p-1 text-[var(--text-secondary)] hover:border-rose-500/50 hover:text-[var(--badge-bonus-fg)]"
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
                              className={`h-4 w-4 rounded-full border-2 border-[var(--bg-surface)] ${
                                active
                                  ? "ring-2 ring-[var(--accent-focus)]"
                                  : "opacity-75 hover:opacity-100"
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
                              <div className="flex h-11 w-14 shrink-0 items-center justify-center rounded-[3px] border border-amber-500/45 bg-amber-500/10 text-[var(--badge-warn-fg)]">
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
                                <p className="text-[9.5px] font-medium text-[var(--badge-warn-fg)]">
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
                          className="inline-flex items-center gap-1 rounded-[3px] border border-violet-500/45 bg-violet-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--badge-teaser-fg)] hover:opacity-90"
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
                            <span className="inline-flex shrink-0 items-center gap-1 text-[9.5px] font-medium text-[var(--accent-focus)]">
                              <span>カットを開く</span>
                              <ExternalLink className="h-2.5 w-2.5" />
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                            {cut.sceneTitle && <span>場面: {cut.sceneTitle}</span>}
                            {cut.timeOfDay && <span>· {cut.timeOfDay}</span>}
                            {cut.weather && <span>· {cut.weather}</span>}
                            {cut.sourceLevel && (
                              <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[9px]">
                                {CASTING_SCOPE_META[cut.sourceLevel].shortLabelJa}指定
                              </span>
                            )}
                          </div>
                          {cut.castMembers.length > 0 && (
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {cut.castMembers.map((member) => (
                                <span
                                  key={member.entryId}
                                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--text-primary)]"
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
