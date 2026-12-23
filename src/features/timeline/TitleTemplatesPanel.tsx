import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  BookmarkPlus,
  Clapperboard,
  ClipboardCopy,
  Copy,
  Download,
  Monitor,
  Paintbrush,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  Smartphone,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  isImeComposingStudioKey,
  useStudioRangeSliderDrafts,
} from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  BUILTIN_TITLE_TEMPLATES,
  buildTitleInsertionPayload,
  countActiveFavoriteTemplates,
  createCustomTemplateFromOverrides,
  customTitleTemplatesStore,
  DEFAULT_CANVAS_HEIGHT,
  DEFAULT_CANVAS_WIDTH,
  duplicateTitleTemplate,
  evaluateTitleAnimationCompatibility,
  exportCustomTitleTemplatesJson,
  favoriteTitleTemplatesStore,
  filterTitleTemplates,
  getTitleAnimationLabel,
  getTitleCategoryLabel,
  importCustomTitleTemplatesJson,
  MAX_TITLE_DURATION_MS,
  MAX_TITLE_FONT_SIZE_PX,
  MIN_TITLE_DURATION_MS,
  MIN_TITLE_FONT_SIZE_PX,
  resolveVisualVariant,
  TITLE_ALIGNMENT_OPTIONS,
  TITLE_ANIMATION_PRESETS,
  TITLE_FONT_FAMILY_OPTIONS,
  TITLE_TEMPLATE_CATEGORIES,
  type TitleAlignment,
  type TitleAnimationPreset,
  type TitleInsertionPayload,
  type TitleTemplateCategory,
  type TitleTemplateDefaults,
  type TitleTemplateDefinition,
  type TitleTemplateOverrides,
  type TitleVisualVariant,
} from "./titleTemplatesEngine";

export type TitlePreviewAspect = "16:9" | "9:16";

export interface TitleTemplatesPanelProps {
  readonly canvasWidth?: number;
  readonly canvasHeight?: number;
  readonly playheadMs?: number;
  readonly onInsertTitle?: (payload: TitleInsertionPayload) => void;
  readonly initialCustomTemplates?: readonly TitleTemplateDefinition[];
  readonly onCustomTemplatesChange?: (templates: TitleTemplateDefinition[]) => void;
  readonly storage?: Storage | null;
  readonly initialCategory?: TitleTemplateCategory | "all";
  readonly initialQuery?: string;
  readonly initialSelectedTemplateId?: string;
  readonly initialOverrides?: TitleTemplateOverrides;
  readonly initialPreviewAspect?: TitlePreviewAspect;
  readonly disabled?: boolean;
  readonly subtitleCount?: number;
  readonly onApplyStyleToSubtitles?: (
    payload: TitleInsertionPayload,
  ) => Promise<{ appliedCount: number }> | { appliedCount: number };
  readonly onUndoBatchStyle?: () => Promise<boolean> | boolean;
  readonly onRedoBatchStyle?: () => Promise<boolean> | boolean;
  readonly canUndoBatchStyle?: boolean;
  readonly canRedoBatchStyle?: boolean;
}

export interface TitleTemplatesPanelStateSnapshot {
  readonly allTemplates: readonly TitleTemplateDefinition[];
  readonly customTemplates: readonly TitleTemplateDefinition[];
  readonly selectedTemplate: TitleTemplateDefinition;
  readonly overrides: TitleTemplateOverrides;
  readonly previewAspect: TitlePreviewAspect;
  readonly category: TitleTemplateCategory | "all";
  readonly query: string;
}

export interface TitleTemplatesPanelActions {
  readonly getState: () => TitleTemplatesPanelStateSnapshot;
  readonly getFilteredTemplates: () => TitleTemplateDefinition[];
  readonly setCategory: (category: TitleTemplateCategory | "all") => TitleTemplateDefinition[];
  readonly setQuery: (query: string) => TitleTemplateDefinition[];
  readonly selectTemplate: (templateId: string) => TitleTemplateDefinition | null;
  readonly updateOverrides: (patch: TitleTemplateOverrides) => TitleTemplateOverrides;
  readonly resetOverrides: () => void;
  readonly setPreviewAspect: (aspect: TitlePreviewAspect) => TitlePreviewAspect;
  readonly buildCurrentPayload: () => TitleInsertionPayload;
  readonly insertSelectedTitle: () => TitleInsertionPayload;
  readonly saveAsCustomTemplate: (customName?: string) => TitleTemplateDefinition;
  readonly deleteCustomTemplate: (templateId: string) => TitleTemplateDefinition[];
}

function resolveAspectDimensions(
  aspect: TitlePreviewAspect,
  fallbackWidth: number,
  fallbackHeight: number,
): { readonly width: number; readonly height: number } {
  if (aspect === "9:16") {
    return { width: 1080, height: 1920 };
  }
  if (fallbackWidth > fallbackHeight) {
    return { width: fallbackWidth, height: fallbackHeight };
  }
  return { width: DEFAULT_CANVAS_WIDTH, height: DEFAULT_CANVAS_HEIGHT };
}

function formatDurationSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatPlayheadClock(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms));
  const totalSeconds = Math.floor(safeMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const centis = Math.floor((safeMs % 1000) / 10);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(
    centis,
  ).padStart(2, "0")}`;
}

const STRICT_INTEGER_RE = /^[+-]?\d+$/;

function normalizeIntegerInputText(raw: string): string {
  return raw
    .trim()
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/．/g, ".")
    .replace(/＋/g, "+")
    .replace(/[－ー]/g, "-");
}

function parseStrictClampedInteger(raw: string, min: number, max: number): number | null {
  const normalized = normalizeIntegerInputText(raw);
  if (!STRICT_INTEGER_RE.test(normalized)) return null;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || !Number.isSafeInteger(parsed)) return null;
  return Math.max(min, Math.min(max, parsed));
}

function normalizeHexColor(raw: string, fallback = "#11141c"): string {
  const trimmed = raw.trim();
  const match6 = trimmed.match(/^#([0-9a-f]{6})$/i);
  if (match6) return `#${match6[1].toLowerCase()}`;
  const match3 = trimmed.match(/^#([0-9a-f]{3})$/i);
  if (match3) {
    const [r, g, b] = match3[1].toLowerCase().split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return fallback;
}

function hexToRgba(hex: string, opacity: number): string {
  const safeHex = normalizeHexColor(hex, "#11141c");
  const safeOpacity = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1;
  const clean = safeHex.slice(1);
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${safeOpacity})`;
}

/**
 * Cohesive studio controller shared between interactive UI flows and scenario tests.
 */
export function createTitleTemplatesPanelActions(params: {
  readonly canvasWidth?: number;
  readonly canvasHeight?: number;
  readonly playheadMs?: number;
  readonly storage?: Storage | null;
  readonly initialCustomTemplates?: readonly TitleTemplateDefinition[];
  readonly initialCategory?: TitleTemplateCategory | "all";
  readonly initialQuery?: string;
  readonly initialSelectedTemplateId?: string;
  readonly initialOverrides?: TitleTemplateOverrides;
  readonly initialPreviewAspect?: TitlePreviewAspect;
  readonly onInsertTitle?: (payload: TitleInsertionPayload) => void;
  readonly onCustomTemplatesChange?: (templates: TitleTemplateDefinition[]) => void;
}): TitleTemplatesPanelActions {
  const baseCanvasWidth = params.canvasWidth ?? DEFAULT_CANVAS_WIDTH;
  const baseCanvasHeight = params.canvasHeight ?? DEFAULT_CANVAS_HEIGHT;
  const playheadMs = params.playheadMs ?? 0;

  let customTemplates: TitleTemplateDefinition[] = params.initialCustomTemplates
    ? [...params.initialCustomTemplates]
    : customTitleTemplatesStore.load(params.storage);
  let category: TitleTemplateCategory | "all" = params.initialCategory ?? "all";
  let query = params.initialQuery ?? "";
  let previewAspect: TitlePreviewAspect =
    params.initialPreviewAspect ?? (baseCanvasHeight > baseCanvasWidth ? "9:16" : "16:9");

  const getAllTemplates = (): TitleTemplateDefinition[] => [
    ...customTemplates,
    ...BUILTIN_TITLE_TEMPLATES,
  ];

  const resolveSelected = (id?: string): TitleTemplateDefinition => {
    const all = getAllTemplates();
    if (id) {
      const found = all.find((item) => item.id === id);
      if (found) return found;
    }
    return all[0];
  };

  let selectedTemplateId = resolveSelected(params.initialSelectedTemplateId).id;
  let overrides: TitleTemplateOverrides = { ...(params.initialOverrides ?? {}) };

  const getSelectedTemplate = () => resolveSelected(selectedTemplateId);

  const buildCurrentPayload = (): TitleInsertionPayload => {
    const dims = resolveAspectDimensions(previewAspect, baseCanvasWidth, baseCanvasHeight);
    return buildTitleInsertionPayload(
      getSelectedTemplate(),
      overrides,
      dims.width,
      dims.height,
      playheadMs,
    );
  };

  return {
    getState() {
      return {
        allTemplates: getAllTemplates(),
        customTemplates: [...customTemplates],
        selectedTemplate: getSelectedTemplate(),
        overrides: { ...overrides },
        previewAspect,
        category,
        query,
      };
    },
    getFilteredTemplates() {
      return filterTitleTemplates(getAllTemplates(), { category, query });
    },
    setCategory(nextCategory) {
      category = nextCategory;
      return filterTitleTemplates(getAllTemplates(), { category, query });
    },
    setQuery(nextQuery) {
      query = nextQuery;
      return filterTitleTemplates(getAllTemplates(), { category, query });
    },
    selectTemplate(templateId) {
      const found = getAllTemplates().find((item) => item.id === templateId) ?? null;
      if (found) {
        selectedTemplateId = found.id;
        overrides = {};
      }
      return found;
    },
    updateOverrides(patch) {
      overrides = { ...overrides, ...patch };
      return { ...overrides };
    },
    resetOverrides() {
      overrides = {};
    },
    setPreviewAspect(aspect) {
      previewAspect = aspect;
      return previewAspect;
    },
    buildCurrentPayload,
    insertSelectedTitle() {
      const payload = buildCurrentPayload();
      params.onInsertTitle?.(payload);
      return payload;
    },
    saveAsCustomTemplate(customName) {
      const created = createCustomTemplateFromOverrides(getSelectedTemplate(), overrides, {
        name: customName,
      });
      customTemplates = customTitleTemplatesStore.save(created, params.storage);
      selectedTemplateId = created.id;
      overrides = {};
      params.onCustomTemplatesChange?.(customTemplates);
      return created;
    },
    deleteCustomTemplate(templateId) {
      customTemplates = customTitleTemplatesStore.delete(templateId, params.storage);
      if (selectedTemplateId === templateId) {
        selectedTemplateId = getAllTemplates()[0].id;
        overrides = {};
      }
      params.onCustomTemplatesChange?.(customTemplates);
      return [...customTemplates];
    },
  };
}

interface MiniatureSvgProps {
  readonly variant: TitleVisualVariant;
  readonly settings: TitleTemplateDefaults;
  readonly title: string;
}

function TitleTemplateThumbnailSvg({ variant, settings, title }: MiniatureSvgProps) {
  const bgFill = hexToRgba(settings.backgroundColor, Math.max(0.28, settings.backgroundOpacity));
  const accent = settings.accentColor;
  const fg = settings.textColor;

  return (
    <svg
      viewBox="0 0 160 90"
      className="h-full w-full block"
      role="img"
      aria-label={`${title} プレビュー`}
    >
      <title>{title}</title>
      <rect width="160" height="90" fill="#101217" />
      <path
        d="M0 30H160M0 60H160M53.3 0V90M106.6 0V90"
        stroke="#1e222b"
        strokeWidth="0.6"
        strokeDasharray="2 3"
      />

      {variant === "broadcast_bar" && (
        <g>
          <rect x="14" y="56" width="110" height="22" rx="1.5" fill={bgFill} />
          <rect x="14" y="56" width="3.5" height="22" fill={accent} />
          <rect x="23" y="61" width="54" height="5" rx="1" fill={fg} />
          <rect x="23" y="69" width="76" height="3.2" rx="1" fill={fg} opacity="0.65" />
        </g>
      )}

      {variant === "editorial_line" && (
        <g>
          <rect x="14" y="58" width="98" height="20" rx="1" fill={bgFill} opacity="0.7" />
          <line x1="18" y1="68" x2="96" y2="68" stroke={accent} strokeWidth="1.2" />
          <rect x="18" y="60.5" width="48" height="4.5" rx="0.8" fill={fg} />
          <rect x="18" y="71" width="66" height="2.8" rx="0.8" fill={fg} opacity="0.65" />
        </g>
      )}

      {variant === "cinema_card" && (
        <g>
          <rect x="18" y="24" width="124" height="42" rx="2" fill={bgFill} />
          <line x1="58" y1="34" x2="102" y2="34" stroke={accent} strokeWidth="1.5" />
          <rect x="34" y="40" width="92" height="7" rx="1" fill={fg} />
          <rect x="52" y="52" width="56" height="3.2" rx="0.8" fill={fg} opacity="0.65" />
        </g>
      )}

      {variant === "shorts_hook" && (
        <g>
          <rect
            x="20"
            y="16"
            width="120"
            height="26"
            rx="3"
            fill={bgFill}
            stroke={accent}
            strokeWidth="1.4"
          />
          <rect x="30" y="22" width="100" height="6" rx="1" fill={fg} />
          <rect x="46" y="32" width="68" height="4" rx="1" fill={accent} />
        </g>
      )}

      {variant === "pointer_box" && (
        <g>
          <circle cx="42" cy="54" r="3.5" fill={accent} />
          <polyline points="45,52 64,34 74,34" fill="none" stroke={accent} strokeWidth="1.4" />
          <rect
            x="74"
            y="22"
            width="72"
            height="26"
            rx="2"
            fill={bgFill}
            stroke={accent}
            strokeWidth="1"
          />
          <rect x="81" y="28" width="46" height="4.5" rx="0.8" fill={fg} />
          <rect x="81" y="36" width="56" height="3" rx="0.8" fill={fg} opacity="0.65" />
        </g>
      )}

      {variant === "step_badge" && (
        <g>
          <rect x="14" y="14" width="94" height="22" rx="2" fill={bgFill} />
          <rect x="14" y="14" width="32" height="22" rx="2" fill={accent} />
          <rect x="20" y="22" width="20" height="5" rx="1" fill="#0b0d11" />
          <rect x="52" y="19" width="48" height="4" rx="0.8" fill={fg} />
          <rect x="52" y="26" width="38" height="3" rx="0.8" fill={fg} opacity="0.65" />
        </g>
      )}

      {variant === "subscribe_pill" && (
        <g>
          <rect
            x="24"
            y="60"
            width="112"
            height="20"
            rx="10"
            fill={bgFill}
            stroke={accent}
            strokeWidth="1.2"
          />
          <circle cx="35" cy="70" r="5" fill={accent} />
          <polygon points="33.5,67.5 38,70 33.5,72.5" fill="#ffffff" />
          <rect x="45" y="66" width="58" height="4" rx="1" fill={fg} />
          <rect x="45" y="72.5" width="42" height="2.6" rx="0.8" fill={fg} opacity="0.6" />
        </g>
      )}

      {variant === "social_card" && (
        <g>
          <rect x="56" y="56" width="90" height="22" rx="2.5" fill={bgFill} />
          <rect x="142" y="56" width="4" height="22" rx="1" fill={accent} />
          <rect x="74" y="61" width="60" height="4.5" rx="0.8" fill={fg} />
          <rect x="84" y="69" width="50" height="3" rx="0.8" fill={fg} opacity="0.65" />
        </g>
      )}

      {variant === "lyric_punch" && (
        <g>
          <rect x="20" y="31" width="120" height="28" rx="2" fill={bgFill} />
          <rect x="26" y="36" width="108" height="9" rx="1.2" fill={fg} />
          <rect x="48" y="49" width="64" height="3.5" rx="1" fill={accent} />
        </g>
      )}

      {variant === "karaoke_bar" && (
        <g>
          <rect x="18" y="60" width="124" height="19" rx="2" fill={bgFill} />
          <rect x="24" y="65" width="62" height="5" rx="1" fill={accent} />
          <rect x="88" y="65" width="48" height="5" rx="1" fill={fg} opacity="0.55" />
          <rect x="48" y="73" width="64" height="2.6" rx="0.8" fill={fg} opacity="0.6" />
        </g>
      )}
    </svg>
  );
}

interface LiveMonitorPreviewProps {
  readonly payload: TitleInsertionPayload;
  readonly aspect: TitlePreviewAspect;
}

function LiveTitleAspectPreview({ payload, aspect }: LiveMonitorPreviewProps) {
  const { resolvedSettings, coordinates, visualVariant, animation } = payload;
  const isVertical = aspect === "9:16";
  const boxBg = hexToRgba(resolvedSettings.backgroundColor, resolvedSettings.backgroundOpacity);
  const safeFontSizePx = Number.isFinite(resolvedSettings.fontSizePx)
    ? Math.max(
        MIN_TITLE_FONT_SIZE_PX,
        Math.min(MAX_TITLE_FONT_SIZE_PX, resolvedSettings.fontSizePx),
      )
    : 40;
  const previewFontPx = Math.max(
    11,
    Math.min(isVertical ? 18 : 22, Math.round(safeFontSizePx * (isVertical ? 0.28 : 0.34))),
  );
  const previewSubPx = Math.max(10, Math.round(previewFontPx * 0.56));

  const justifyClass =
    resolvedSettings.alignment === "center"
      ? "items-center text-center"
      : resolvedSettings.alignment === "right"
        ? "items-end text-right"
        : "items-start text-left";

  const horizontalAnchorTransform =
    resolvedSettings.alignment === "center"
      ? "-50%"
      : resolvedSettings.alignment === "right"
        ? "-100%"
        : "0%";

  return (
    <div
      data-testid="title-live-preview-stage"
      data-preview-aspect={aspect}
      className="flex items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
    >
      <div
        className={`checkerboard-bg relative overflow-hidden rounded-[2px] border border-[var(--border-default)] ${
          isVertical ? "h-[208px] w-[117px]" : "h-[146px] w-full max-w-[260px]"
        }`}
      >
        {/* Safe area guide rectangle */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute border border-dashed border-white/20"
          style={{
            left: `${coordinates.safeAreaPaddingPct}%`,
            top: `${coordinates.safeAreaPaddingPct}%`,
            right: `${coordinates.safeAreaPaddingPct}%`,
            bottom: `${coordinates.safeAreaPaddingPct}%`,
          }}
        />

        {/* Placed title graphic */}
        <div
          data-testid="title-live-preview-graphic"
          className={`absolute flex max-w-[88%] flex-col ${justifyClass}`}
          style={{
            left: `${coordinates.normalizedX * 100}%`,
            top: `${coordinates.normalizedY * 100}%`,
            transform: `translate(${horizontalAnchorTransform}, -50%)`,
          }}
        >
          <div
            className={`relative px-2 py-1 ${
              visualVariant === "subscribe_pill" ? "rounded-full px-3" : "rounded-[2px]"
            }`}
            style={{
              backgroundColor: boxBg,
              color: resolvedSettings.textColor,
              fontFamily: resolvedSettings.fontFamily,
              borderLeft:
                visualVariant === "broadcast_bar" || visualVariant === "pointer_box"
                  ? `3px solid ${resolvedSettings.accentColor}`
                  : undefined,
              borderRight:
                visualVariant === "social_card"
                  ? `3px solid ${resolvedSettings.accentColor}`
                  : undefined,
              borderTop:
                visualVariant === "shorts_hook"
                  ? `2px solid ${resolvedSettings.accentColor}`
                  : undefined,
              borderBottom:
                visualVariant === "editorial_line" || visualVariant === "karaoke_bar"
                  ? `2px solid ${resolvedSettings.accentColor}`
                  : undefined,
              boxShadow:
                visualVariant === "subscribe_pill"
                  ? `0 0 0 1px ${resolvedSettings.accentColor}`
                  : undefined,
            }}
          >
            {visualVariant === "cinema_card" && (
              <div
                aria-hidden="true"
                className="mx-auto mb-1 h-[2px] w-8"
                style={{ backgroundColor: resolvedSettings.accentColor }}
              />
            )}
            <div
              className="font-bold leading-tight break-words"
              style={{ fontSize: `${previewFontPx}px` }}
            >
              {payload.primaryText}
            </div>
            {payload.secondaryText && (
              <div
                className="mt-0.5 leading-snug opacity-85 break-words"
                style={{
                  fontSize: `${previewSubPx}px`,
                  color:
                    visualVariant === "shorts_hook" || visualVariant === "step_badge"
                      ? resolvedSettings.accentColor
                      : resolvedSettings.textColor,
                }}
              >
                {payload.secondaryText}
              </div>
            )}
          </div>
        </div>

        {/* Bottom HUD */}
        <div className="pointer-events-none absolute inset-x-1 bottom-1 flex items-center justify-between text-[10px] font-mono text-[var(--canvas-hud-fg)]">
          <span className="rounded-[2px] bg-[var(--canvas-hud-bg)] px-1 py-0.5 tabular-nums">
            {coordinates.canvasWidth}×{coordinates.canvasHeight}
          </span>
          <span className="rounded-[2px] bg-[var(--canvas-hud-bg)] px-1 py-0.5 tabular-nums">
            {getTitleAnimationLabel(animation.inPreset)} ·{" "}
            {formatDurationSeconds(payload.durationMs)}
          </span>
        </div>
      </div>
    </div>
  );
}

export function TitleTemplatesPanel({
  canvasWidth = DEFAULT_CANVAS_WIDTH,
  canvasHeight = DEFAULT_CANVAS_HEIGHT,
  playheadMs = 0,
  onInsertTitle,
  initialCustomTemplates,
  onCustomTemplatesChange,
  storage,
  initialCategory = "all",
  initialQuery = "",
  initialSelectedTemplateId,
  initialOverrides,
  initialPreviewAspect,
  disabled = false,
  subtitleCount = 0,
  onApplyStyleToSubtitles,
  onUndoBatchStyle,
  onRedoBatchStyle,
  canUndoBatchStyle = false,
  canRedoBatchStyle = false,
}: TitleTemplatesPanelProps) {
  const [customTemplates, setCustomTemplates] = useState<TitleTemplateDefinition[]>(() =>
    initialCustomTemplates ? [...initialCustomTemplates] : customTitleTemplatesStore.load(storage),
  );
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() =>
    favoriteTitleTemplatesStore.load(storage),
  );
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [jsonStatus, setJsonStatus] = useState<{ tone: "ok" | "error"; message: string } | null>(
    null,
  );
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);
  const [activeCategory, setActiveCategory] = useState<TitleTemplateCategory | "all">(
    initialCategory,
  );
  const [searchQuery, setSearchQuery] = useState(initialQuery);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(() => {
    const initialAll = [
      ...(initialCustomTemplates ?? customTitleTemplatesStore.load(storage)),
      ...BUILTIN_TITLE_TEMPLATES,
    ];
    if (
      initialSelectedTemplateId &&
      initialAll.some((item) => item.id === initialSelectedTemplateId)
    ) {
      return initialSelectedTemplateId;
    }
    return initialAll[0].id;
  });
  const [overrides, setOverrides] = useState<TitleTemplateOverrides>(() => ({
    ...(initialOverrides ?? {}),
  }));
  const [previewAspect, setPreviewAspect] = useState<TitlePreviewAspect>(
    () => initialPreviewAspect ?? (canvasHeight > canvasWidth ? "9:16" : "16:9"),
  );
  const [customTemplateName, setCustomTemplateName] = useState("");
  const [statusNotice, setStatusNotice] = useState<{
    tone: "ok" | "error";
    message: string;
  } | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const batchBusyRef = useRef(false);
  const isMountedRef = useRef(true);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const sliderDrafts = useStudioRangeSliderDrafts();
  const durationFocusedRef = useRef(false);
  const typewriterFocusedRef = useRef(false);
  const durationEscapeUnregRef = useRef<(() => void) | null>(null);
  const typewriterEscapeUnregRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      durationEscapeUnregRef.current?.();
      durationEscapeUnregRef.current = null;
      typewriterEscapeUnregRef.current?.();
      typewriterEscapeUnregRef.current = null;
    };
  }, []);

  const allTemplates = useMemo(
    () => [...customTemplates, ...BUILTIN_TITLE_TEMPLATES],
    [customTemplates],
  );

  const activeFavoriteCount = useMemo(
    () => countActiveFavoriteTemplates(allTemplates, favoriteIds),
    [allTemplates, favoriteIds],
  );

  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);

  const filteredTemplates = useMemo(
    () =>
      filterTitleTemplates(allTemplates, {
        category: activeCategory,
        query: searchQuery,
        favoriteOnly,
        favoriteIds: favoriteSet,
      }),
    [allTemplates, activeCategory, searchQuery, favoriteOnly, favoriteSet],
  );

  const selectedTemplate = useMemo(
    () => allTemplates.find((item) => item.id === selectedTemplateId) ?? allTemplates[0],
    [allTemplates, selectedTemplateId],
  );

  const previewDimensions = useMemo(
    () => resolveAspectDimensions(previewAspect, canvasWidth, canvasHeight),
    [previewAspect, canvasWidth, canvasHeight],
  );

  const livePayload = useMemo(
    () =>
      buildTitleInsertionPayload(
        selectedTemplate,
        overrides,
        previewDimensions.width,
        previewDimensions.height,
        playheadMs,
      ),
    [selectedTemplate, overrides, previewDimensions, playheadMs],
  );

  const animationCompatibility = useMemo(
    () =>
      evaluateTitleAnimationCompatibility({
        animationIn: livePayload.resolvedSettings.animationIn,
        animationOut: livePayload.resolvedSettings.animationOut,
        durationMs: livePayload.resolvedSettings.durationMs,
        typewriterRevealMs: overrides.typewriterRevealMs,
      }),
    [
      livePayload.resolvedSettings.animationIn,
      livePayload.resolvedSettings.animationOut,
      livePayload.resolvedSettings.durationMs,
      overrides.typewriterRevealMs,
    ],
  );

  const activeSettings = livePayload.resolvedSettings;
  const hasOverrides = Object.keys(overrides).length > 0;
  const safeAccentColor = normalizeHexColor(activeSettings.accentColor, "#4b8df8");
  const safeTextColor = normalizeHexColor(activeSettings.textColor, "#ffffff");
  const [durationDraft, setDurationDraft] = useState(() => String(activeSettings.durationMs));
  const [typewriterDraft, setTypewriterDraft] = useState(() =>
    overrides.typewriterRevealMs == null ? "" : String(overrides.typewriterRevealMs),
  );

  useEffect(() => {
    if (!durationFocusedRef.current) {
      setDurationDraft(String(activeSettings.durationMs));
    }
  }, [activeSettings.durationMs]);

  useEffect(() => {
    if (!typewriterFocusedRef.current) {
      setTypewriterDraft(
        overrides.typewriterRevealMs == null ? "" : String(overrides.typewriterRevealMs),
      );
    }
  }, [overrides.typewriterRevealMs]);

  const latestTitleDraftDefaultsRef = useRef({
    durationMs: activeSettings.durationMs,
    typewriterRevealMs: overrides.typewriterRevealMs,
  });
  latestTitleDraftDefaultsRef.current = {
    durationMs: activeSettings.durationMs,
    typewriterRevealMs: overrides.typewriterRevealMs,
  };
  const templateResetKey = `${selectedTemplateId}:${disabled ? "1" : "0"}`;
  const prevTemplateResetKeyRef = useRef(templateResetKey);
  useEffect(() => {
    if (prevTemplateResetKeyRef.current !== templateResetKey) {
      prevTemplateResetKeyRef.current = templateResetKey;
      sliderDrafts.cancelActive(undefined, true);
      setDurationDraft(String(latestTitleDraftDefaultsRef.current.durationMs));
      const tw = latestTitleDraftDefaultsRef.current.typewriterRevealMs;
      setTypewriterDraft(tw == null ? "" : String(tw));
      durationFocusedRef.current = false;
      typewriterFocusedRef.current = false;
      durationEscapeUnregRef.current?.();
      durationEscapeUnregRef.current = null;
      typewriterEscapeUnregRef.current?.();
      typewriterEscapeUnregRef.current = null;
    }
  }, [templateResetKey, sliderDrafts]);

  const updateOverride = <K extends keyof TitleTemplateOverrides>(
    key: K,
    value: TitleTemplateOverrides[K],
  ) => {
    setOverrides((prev) => ({ ...prev, [key]: value }));
  };

  const commitDurationDraft = (raw: string) => {
    if (disabled) {
      setDurationDraft(String(activeSettings.durationMs));
      return;
    }
    const parsed = parseStrictClampedInteger(raw, MIN_TITLE_DURATION_MS, MAX_TITLE_DURATION_MS);
    if (parsed === null) {
      setDurationDraft(String(activeSettings.durationMs));
      return;
    }
    setDurationDraft(String(parsed));
    if (parsed !== activeSettings.durationMs) {
      updateOverride("durationMs", parsed);
    }
  };

  const cancelDurationDraft = () => {
    durationFocusedRef.current = false;
    setDurationDraft(String(latestTitleDraftDefaultsRef.current.durationMs));
  };

  const commitTypewriterDraft = (raw: string) => {
    const fallbackText =
      overrides.typewriterRevealMs == null ? "" : String(overrides.typewriterRevealMs);
    if (disabled) {
      setTypewriterDraft(fallbackText);
      return;
    }
    const normalized = normalizeIntegerInputText(raw);
    if (normalized === "") {
      setTypewriterDraft("");
      if (overrides.typewriterRevealMs !== null && overrides.typewriterRevealMs !== undefined) {
        updateOverride("typewriterRevealMs", null);
      }
      return;
    }
    const parsed = parseStrictClampedInteger(normalized, 1, activeSettings.durationMs);
    if (parsed === null) {
      setTypewriterDraft(fallbackText);
      return;
    }
    setTypewriterDraft(String(parsed));
    if (parsed !== overrides.typewriterRevealMs) {
      updateOverride("typewriterRevealMs", parsed);
    }
  };

  const cancelTypewriterDraft = () => {
    typewriterFocusedRef.current = false;
    const tw = latestTitleDraftDefaultsRef.current.typewriterRevealMs;
    setTypewriterDraft(tw == null ? "" : String(tw));
  };

  const rawBgOpacity = sliderDrafts.getValue("bgOpacity", activeSettings.backgroundOpacity);
  const displayBgOpacity = Number.isFinite(rawBgOpacity)
    ? Math.max(0, Math.min(1, rawBgOpacity))
    : 0.85;
  const rawFontSizePx = sliderDrafts.getValue("fontSizePx", activeSettings.fontSizePx);
  const displayFontSizePx = Number.isFinite(rawFontSizePx)
    ? Math.max(MIN_TITLE_FONT_SIZE_PX, Math.min(MAX_TITLE_FONT_SIZE_PX, rawFontSizePx))
    : 40;

  const handleSelectTemplate = (template: TitleTemplateDefinition) => {
    if (disabled) return;
    setSelectedTemplateId(template.id);
    setOverrides({});
    setCustomTemplateName("");
    setStatusNotice(null);
  };

  const handleResetDefaults = () => {
    if (disabled) return;
    setOverrides({});
    setStatusNotice({ tone: "ok", message: "テンプレートの初期設定に戻しました。" });
  };

  const handleInsertTitle = () => {
    if (disabled) return;
    onInsertTitle?.(livePayload);
    setStatusNotice({
      tone: "ok",
      message: `「${livePayload.primaryText}」(${formatDurationSeconds(livePayload.durationMs)}) をタイムラインへ挿入しました。`,
    });
  };

  const handleSaveCustomTemplate = () => {
    if (disabled) return;
    const created = createCustomTemplateFromOverrides(selectedTemplate, overrides, {
      name: customTemplateName.trim() || undefined,
    });
    const nextCustom = customTitleTemplatesStore.save(created, storage);
    setCustomTemplates(nextCustom);
    setSelectedTemplateId(created.id);
    setOverrides({});
    setCustomTemplateName("");
    onCustomTemplatesChange?.(nextCustom);
    setStatusNotice({ tone: "ok", message: `マイテンプレート「${created.name}」を保存しました。` });
  };

  const handleDeleteCustomTemplate = (templateId: string) => {
    if (disabled) return;
    const target = customTemplates.find((item) => item.id === templateId);
    const nextCustom = customTitleTemplatesStore.delete(templateId, storage);
    setCustomTemplates(nextCustom);
    if (selectedTemplateId === templateId) {
      const nextFallback = nextCustom[0] ?? BUILTIN_TITLE_TEMPLATES[0];
      setSelectedTemplateId(nextFallback.id);
      setOverrides({});
    }
    onCustomTemplatesChange?.(nextCustom);
    setStatusNotice({
      tone: "ok",
      message: target
        ? `マイテンプレート「${target.name}」を削除しました。`
        : "マイテンプレートを削除しました。",
    });
  };

  const handleToggleFavorite = (templateId: string) => {
    if (disabled) return;
    const next = favoriteTitleTemplatesStore.toggle(templateId, storage);
    setFavoriteIds(next);
  };

  const handleDuplicateTemplate = () => {
    if (disabled) return;
    const created = duplicateTitleTemplate(selectedTemplate, allTemplates, overrides);
    const nextCustom = customTitleTemplatesStore.save(created, storage);
    setCustomTemplates(nextCustom);
    setSelectedTemplateId(created.id);
    setOverrides({});
    setCustomTemplateName("");
    onCustomTemplatesChange?.(nextCustom);
    setStatusNotice({ tone: "ok", message: `「${created.name}」として複製しました。` });
  };

  const handleExportJson = () => {
    if (disabled) return;
    const res = exportCustomTitleTemplatesJson(customTemplates);
    if (!res.ok || !res.json) {
      setJsonStatus({ tone: "error", message: res.error ?? "書き出せませんでした。" });
      return;
    }
    setJsonText(res.json);
    setJsonStatus({
      tone: "ok",
      message: `マイテンプレート ${res.count} 件を JSON 形式で書き出しました。`,
    });
  };

  const handleCopyJson = async () => {
    if (disabled) return;
    const source = jsonText.trim()
      ? jsonText
      : (exportCustomTitleTemplatesJson(customTemplates).json ?? "");
    if (!source) {
      setJsonStatus({
        tone: "error",
        message: "コピーするマイテンプレートがまだありません。",
      });
      return;
    }
    setJsonText(source);
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      setJsonStatus({
        tone: "error",
        message: "クリップボードへコピーできませんでした。下の入力欄から手動でコピーしてください。",
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(source);
      if (!isMountedRef.current || disabledRef.current) return;
      setJsonStatus({ tone: "ok", message: "JSON をクリップボードへコピーしました。" });
    } catch {
      if (!isMountedRef.current || disabledRef.current) return;
      setJsonStatus({
        tone: "error",
        message: "クリップボードへのコピーに失敗しました。下の入力欄から手動でコピーしてください。",
      });
    }
  };

  const handleDownloadJson = () => {
    if (disabled) return;
    const res = exportCustomTitleTemplatesJson(customTemplates);
    if (!res.ok || !res.json) {
      setJsonStatus({ tone: "error", message: res.error ?? "保存できませんでした。" });
      return;
    }
    setJsonText(res.json);
    if (typeof document !== "undefined" && typeof Blob !== "undefined") {
      const blob = new Blob([res.json], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "title-templates.json";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    setJsonStatus({
      tone: "ok",
      message: `title-templates.json（${res.count} 件）を保存しました。`,
    });
  };

  const applyImportJson = (raw: string) => {
    const res = importCustomTitleTemplatesJson(raw, allTemplates);
    if (!res.ok) {
      setJsonStatus({ tone: "error", message: res.error ?? "読み込めませんでした。" });
      return;
    }
    let nextCustom = customTemplates;
    for (const tpl of res.imported) {
      nextCustom = customTitleTemplatesStore.save(tpl, storage);
    }
    setCustomTemplates(nextCustom);
    setSelectedTemplateId(res.imported[0].id);
    setOverrides({});
    onCustomTemplatesChange?.(nextCustom);
    const notes = [`${res.imported.length} 件を読み込みました`];
    if (res.renamedCount > 0) notes.push(`重複回避 ${res.renamedCount} 件`);
    if (res.skippedInvalid > 0) notes.push(`不正スキップ ${res.skippedInvalid} 件`);
    setJsonStatus({ tone: "ok", message: `${notes.join(" / ")}。` });
  };

  const handleJsonFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (disabled) {
      event.target.value = "";
      return;
    }
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (!isMountedRef.current || disabledRef.current) return;
      const content = typeof reader.result === "string" ? reader.result : "";
      setJsonText(content);
      applyImportJson(content);
    };
    reader.onerror = () => {
      if (!isMountedRef.current || disabledRef.current) return;
      setJsonStatus({
        tone: "error",
        message: "ファイルの読み込みに失敗しました。内容を確認してから再度お試しください。",
      });
    };
    reader.onabort = () => {
      if (!isMountedRef.current || disabledRef.current) return;
      setJsonStatus({
        tone: "error",
        message: "ファイルの読み込みが中断されました。",
      });
    };
    try {
      reader.readAsText(file);
    } catch {
      setJsonStatus({
        tone: "error",
        message: "ファイルを開けませんでした。JSON またはテキストファイルを選んでください。",
      });
    }
  };

  const handleApplyStyleBatch = async () => {
    if (disabled || batchBusyRef.current || !onApplyStyleToSubtitles || subtitleCount === 0) return;
    batchBusyRef.current = true;
    setBatchBusy(true);
    try {
      const res = await onApplyStyleToSubtitles(livePayload);
      if (!isMountedRef.current) return;
      setStatusNotice({
        tone: "ok",
        message: `既存字幕 ${res.appliedCount} 件へスタイルを一括適用しました。`,
      });
    } catch {
      if (!isMountedRef.current) return;
      setStatusNotice({
        tone: "error",
        message: "既存字幕へのスタイル一括適用に失敗しました。時間をおいて再度お試しください。",
      });
    } finally {
      batchBusyRef.current = false;
      if (isMountedRef.current) setBatchBusy(false);
    }
  };

  const handleUndoBatch = async () => {
    if (disabled || batchBusyRef.current || !onUndoBatchStyle || !canUndoBatchStyle) return;
    batchBusyRef.current = true;
    setBatchBusy(true);
    try {
      const ok = await onUndoBatchStyle();
      if (!isMountedRef.current) return;
      if (ok) {
        setStatusNotice({
          tone: "ok",
          message: "既存字幕への一括スタイル適用を元に戻しました。",
        });
      } else {
        setStatusNotice({
          tone: "error",
          message: "一括スタイル適用を元に戻せませんでした。",
        });
      }
    } catch {
      if (!isMountedRef.current) return;
      setStatusNotice({
        tone: "error",
        message: "一括スタイル適用の取り消しに失敗しました。",
      });
    } finally {
      batchBusyRef.current = false;
      if (isMountedRef.current) setBatchBusy(false);
    }
  };

  const handleRedoBatch = async () => {
    if (disabled || batchBusyRef.current || !onRedoBatchStyle || !canRedoBatchStyle) return;
    batchBusyRef.current = true;
    setBatchBusy(true);
    try {
      const ok = await onRedoBatchStyle();
      if (!isMountedRef.current) return;
      if (ok) {
        setStatusNotice({
          tone: "ok",
          message: "既存字幕への一括スタイル適用をやり直しました。",
        });
      } else {
        setStatusNotice({
          tone: "error",
          message: "一括スタイル適用をやり直せませんでした。",
        });
      }
    } catch {
      if (!isMountedRef.current) return;
      setStatusNotice({
        tone: "error",
        message: "一括スタイル適用のやり直しに失敗しました。",
      });
    } finally {
      batchBusyRef.current = false;
      if (isMountedRef.current) setBatchBusy(false);
    }
  };

  return (
    <section
      data-testid="title-templates-panel"
      aria-label="モーションタイトル・テロップテンプレートスタジオパネル"
      className={`space-y-2.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 text-[11px] text-[var(--text-primary)] ${
        disabled ? "pointer-events-none" : ""
      }`}
    >
      {/* Top Studio Header (compact non-wrapping badges so 284px never causes 2-line breaks) */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] pb-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Clapperboard className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span
            data-testid="title-templates-heading"
            className="shrink-0 whitespace-nowrap font-semibold tracking-tight text-[var(--text-primary)]"
          >
            タイトル
          </span>
          <span
            data-testid="title-templates-count-badge"
            className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            全 {allTemplates.length} 件
          </span>
          {customTemplates.length > 0 && (
            <span
              data-testid="title-custom-count-badge"
              className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)]/50 bg-[var(--accent-tint)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)]"
            >
              マイ {customTemplates.length}
            </span>
          )}
        </div>

        <span
          data-testid="title-playhead-readout"
          className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
        >
          TC {formatPlayheadClock(playheadMs)}
        </span>
      </div>

      {/* Category Filter Tabs & Search */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
        <div
          role="tablist"
          aria-label="タイトルテンプレートカテゴリ"
          className="flex flex-wrap items-center gap-1"
        >
          <button
            type="button"
            role="tab"
            disabled={disabled}
            aria-selected={activeCategory === "all"}
            data-category-tab="all"
            onClick={() => setActiveCategory("all")}
            className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              activeCategory === "all"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            すべて
          </button>
          {TITLE_TEMPLATE_CATEGORIES.map((categoryMeta) => {
            const active = activeCategory === categoryMeta.id;
            return (
              <button
                key={categoryMeta.id}
                type="button"
                role="tab"
                disabled={disabled}
                aria-selected={active}
                data-category-tab={categoryMeta.id}
                onClick={() => setActiveCategory(categoryMeta.id)}
                className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {categoryMeta.label}
              </button>
            );
          })}
          <button
            type="button"
            disabled={disabled}
            data-testid="title-favorite-filter-btn"
            aria-pressed={favoriteOnly}
            onClick={() => setFavoriteOnly((prev) => !prev)}
            className={`inline-flex h-[22px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              favoriteOnly
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Star className={`h-2.5 w-2.5 ${favoriteOnly ? "fill-current" : ""}`} />
            <span>お気に入り {activeFavoriteCount}</span>
          </button>
        </div>

        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-muted)]" />
          <input
            type="text"
            disabled={disabled}
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (isImeComposingStudioKey(event) || event.repeat) return;
              if (event.key === "Escape" && searchQuery) {
                event.preventDefault();
                event.stopPropagation();
                setSearchQuery("");
              }
            }}
            data-testid="title-templates-search"
            aria-label="タイトルテンプレートを検索"
            placeholder="テンプレート名・用途・キーワードで検索..."
            className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-6 pr-6 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          />
          {searchQuery && (
            <button
              type="button"
              disabled={disabled}
              aria-label="検索をクリア"
              onClick={() => setSearchQuery("")}
              className="absolute right-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Template Gallery Cards */}
      <div
        data-testid="title-templates-gallery"
        className="grid max-h-[210px] grid-cols-2 gap-1.5 overflow-y-auto pr-0.5"
      >
        {filteredTemplates.length === 0 ? (
          <div
            data-testid="title-templates-empty"
            className="col-span-2 rounded-[2px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-5 text-center text-[10px] text-[var(--text-muted)]"
          >
            {favoriteOnly && activeFavoriteCount === 0
              ? "お気に入り登録されたテンプレートがまだありません。カードの星印から登録できます。"
              : "条件に一致するタイトルテンプレートが見つかりません。"}
          </div>
        ) : (
          filteredTemplates.map((template) => {
            const isSelected = template.id === selectedTemplate.id;
            const variant = resolveVisualVariant(template);
            return (
              <div
                key={template.id}
                data-template-id={template.id}
                data-template-category={template.category}
                data-template-custom={template.isCustom ? "true" : "false"}
                className={`group relative flex flex-col overflow-hidden rounded-[2px] border transition-colors ${
                  isSelected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] hover:border-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <button
                  type="button"
                  disabled={disabled}
                  aria-pressed={isSelected}
                  onClick={() => handleSelectTemplate(template)}
                  className="flex flex-1 flex-col text-left focus:outline-none disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <div className="aspect-[16/9] w-full overflow-hidden border-b border-[var(--border-subtle)] bg-[#101217]">
                    <TitleTemplateThumbnailSvg
                      variant={variant}
                      settings={template.defaults}
                      title={template.name}
                    />
                  </div>
                  <div className="space-y-0.5 p-1.5">
                    <div className="flex items-start justify-between gap-1">
                      <span
                        title={template.name}
                        className="line-clamp-2 break-words text-[10px] font-semibold leading-tight text-[var(--text-primary)]"
                      >
                        {template.name}
                      </span>
                      {template.isCustom && (
                        <span className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--accent-tint)] px-1 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)]">
                          カスタム
                        </span>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
                      <span className="whitespace-nowrap">
                        {getTitleCategoryLabel(template.category)}
                      </span>
                      <span className="shrink-0 whitespace-nowrap font-mono tabular-nums">
                        {formatDurationSeconds(template.defaults.durationMs)}
                      </span>
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={disabled}
                  data-favorite-template-id={template.id}
                  aria-pressed={favoriteSet.has(template.id)}
                  aria-label={
                    favoriteSet.has(template.id)
                      ? `${template.name} をお気に入り解除`
                      : `${template.name} をお気に入り登録`
                  }
                  title={favoriteSet.has(template.id) ? "お気に入りを解除" : "お気に入りに登録"}
                  onClick={() => handleToggleFavorite(template.id)}
                  className={`absolute left-1 top-1 flex h-5 w-5 items-center justify-center rounded-[2px] border transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    favoriteSet.has(template.id)
                      ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                      : "border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] text-[var(--canvas-hud-fg)] hover:border-[var(--accent-focus)]"
                  }`}
                >
                  <Star
                    className={`h-3 w-3 ${favoriteSet.has(template.id) ? "fill-current" : ""}`}
                  />
                </button>

                {template.isCustom && (
                  <button
                    type="button"
                    disabled={disabled}
                    data-delete-custom-template-id={template.id}
                    aria-label={`${template.name} を削除`}
                    title="マイテンプレートを削除"
                    onClick={() => handleDeleteCustomTemplate(template.id)}
                    className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] text-[var(--canvas-hud-fg)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Selected Template Live Customizer Inspector */}
      <div
        data-testid="title-customizer-inspector"
        className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
              <span
                data-testid="selected-template-name"
                className="truncate font-semibold text-[var(--text-primary)]"
              >
                {selectedTemplate.name}
              </span>
            </div>
            <p className="truncate text-[10px] text-[var(--text-muted)]">
              {selectedTemplate.description}
            </p>
          </div>

          {/* 16:9 / 9:16 Aspect Preview Toggle */}
          <fieldset
            aria-label="プレビューアスペクト比"
            className="m-0 flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5"
          >
            <button
              type="button"
              disabled={disabled}
              data-preview-aspect-btn="16:9"
              aria-pressed={previewAspect === "16:9"}
              onClick={() => setPreviewAspect("16:9")}
              className={`flex h-[20px] items-center gap-1 rounded-[2px] px-1.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                previewAspect === "16:9"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Monitor className="h-2.5 w-2.5" />
              <span>16:9</span>
            </button>
            <button
              type="button"
              disabled={disabled}
              data-preview-aspect-btn="9:16"
              aria-pressed={previewAspect === "9:16"}
              onClick={() => setPreviewAspect("9:16")}
              className={`flex h-[20px] items-center gap-1 rounded-[2px] px-1.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                previewAspect === "9:16"
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Smartphone className="h-2.5 w-2.5" />
              <span>9:16</span>
            </button>
          </fieldset>
        </div>

        {/* Live Responsive Preview */}
        <LiveTitleAspectPreview payload={livePayload} aspect={previewAspect} />

        {/* Text Fields */}
        <div className="grid grid-cols-1 gap-1.5">
          <label className="space-y-0.5">
            <span className="block text-[10px] font-medium text-[var(--text-secondary)]">
              主見出し（Primary Text）
            </span>
            <input
              type="text"
              disabled={disabled}
              data-testid="title-input-primary-text"
              value={overrides.primaryText ?? selectedTemplate.defaults.primaryText}
              onChange={(event) => updateOverride("primaryText", event.target.value)}
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </label>

          <label className="space-y-0.5">
            <span className="block text-[10px] font-medium text-[var(--text-secondary)]">
              副見出し（Secondary Text）
            </span>
            <input
              type="text"
              disabled={disabled}
              data-testid="title-input-secondary-text"
              value={overrides.secondaryText ?? selectedTemplate.defaults.secondaryText}
              onChange={(event) => updateOverride("secondaryText", event.target.value)}
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </label>
        </div>

        {/* Color Controls */}
        <div className="grid grid-cols-2 gap-1.5">
          <label className="space-y-0.5">
            <span className="block text-[10px] font-medium text-[var(--text-secondary)]">
              アクセント色
            </span>
            <div className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5">
              <input
                type="color"
                disabled={disabled}
                data-testid="title-input-accent-color"
                value={safeAccentColor}
                onChange={(event) => updateOverride("accentColor", event.target.value)}
                className="h-4 w-5 cursor-pointer border-0 bg-transparent p-0 disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
              />
              <span className="font-mono text-[10px] uppercase text-[var(--text-primary)]">
                {safeAccentColor}
              </span>
            </div>
          </label>

          <label className="space-y-0.5">
            <span className="block text-[10px] font-medium text-[var(--text-secondary)]">
              文字色
            </span>
            <div className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5">
              <input
                type="color"
                disabled={disabled}
                data-testid="title-input-text-color"
                value={safeTextColor}
                onChange={(event) => updateOverride("textColor", event.target.value)}
                className="h-4 w-5 cursor-pointer border-0 bg-transparent p-0 disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
              />
              <span className="font-mono text-[10px] uppercase text-[var(--text-primary)]">
                {safeTextColor}
              </span>
            </div>
          </label>
        </div>

        {/* Sliders: Background Opacity, Font Size, Duration */}
        <div className="space-y-1.5">
          <label className="block space-y-0.5">
            <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
              <span>背景不透明度</span>
              <span className="font-mono tabular-nums text-[var(--text-primary)]">
                {Math.round(displayBgOpacity * 100)}%
              </span>
            </div>
            <input
              type="range"
              disabled={disabled}
              data-testid="title-input-bg-opacity"
              min={0}
              max={1}
              step={0.05}
              value={displayBgOpacity}
              {...sliderDrafts.bindRange(
                "bgOpacity",
                Number.isFinite(activeSettings.backgroundOpacity)
                  ? Math.max(0, Math.min(1, activeSettings.backgroundOpacity))
                  : 0.85,
                undefined,
                (nextOpacity) => {
                  if (!Number.isFinite(nextOpacity)) return;
                  updateOverride("backgroundOpacity", Math.max(0, Math.min(1, nextOpacity)));
                },
              )}
              className="st-range w-full disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
            />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-0.5">
              <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                <span>フォントサイズ</span>
                <span className="font-mono tabular-nums text-[var(--text-primary)]">
                  {Math.round(displayFontSizePx)}px
                </span>
              </div>
              <input
                type="range"
                disabled={disabled}
                data-testid="title-input-font-size"
                min={MIN_TITLE_FONT_SIZE_PX}
                max={MAX_TITLE_FONT_SIZE_PX}
                step={2}
                value={displayFontSizePx}
                {...sliderDrafts.bindRange(
                  "fontSizePx",
                  Number.isFinite(activeSettings.fontSizePx)
                    ? Math.max(
                        MIN_TITLE_FONT_SIZE_PX,
                        Math.min(MAX_TITLE_FONT_SIZE_PX, Math.round(activeSettings.fontSizePx)),
                      )
                    : 40,
                  undefined,
                  (nextPx) => {
                    if (!Number.isFinite(nextPx)) return;
                    updateOverride(
                      "fontSizePx",
                      Math.max(
                        MIN_TITLE_FONT_SIZE_PX,
                        Math.min(MAX_TITLE_FONT_SIZE_PX, Math.round(nextPx)),
                      ),
                    );
                  },
                )}
                className="st-range w-full disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
              />
            </label>

            <label className="block space-y-0.5">
              <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                <span>表示時間</span>
                <span className="font-mono tabular-nums text-[var(--text-primary)]">
                  {formatDurationSeconds(activeSettings.durationMs)} ({activeSettings.durationMs}ms)
                </span>
              </div>
              <input
                type="text"
                inputMode="numeric"
                disabled={disabled}
                data-testid="title-input-duration-ms"
                value={durationDraft}
                onFocus={(event) => {
                  const inputEl = event.currentTarget;
                  durationFocusedRef.current = true;
                  durationEscapeUnregRef.current?.();
                  durationEscapeUnregRef.current = registerModalEscapeHandler(() => {
                    durationEscapeUnregRef.current?.();
                    durationEscapeUnregRef.current = null;
                    cancelDurationDraft();
                    inputEl.blur();
                  });
                }}
                onChange={(event) => {
                  durationFocusedRef.current = true;
                  setDurationDraft(event.target.value);
                }}
                onBlur={(event) => {
                  durationEscapeUnregRef.current?.();
                  durationEscapeUnregRef.current = null;
                  if (!durationFocusedRef.current) return;
                  durationFocusedRef.current = false;
                  commitDurationDraft(event.currentTarget.value);
                }}
                onKeyDown={(event) => {
                  if (isImeComposingStudioKey(event)) return;
                  if (event.key === "Enter") {
                    if (event.repeat) return;
                    event.preventDefault();
                    durationFocusedRef.current = false;
                    commitDurationDraft(event.currentTarget.value);
                    event.currentTarget.blur();
                  } else if (event.key === "Escape") {
                    if (event.repeat) return;
                    event.preventDefault();
                    event.stopPropagation();
                    cancelDurationDraft();
                    event.currentTarget.blur();
                  }
                }}
                className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              />
            </label>
          </div>
        </div>

        {/* Font Family & Alignment */}
        <div className="grid grid-cols-2 gap-1.5">
          <label className="space-y-0.5">
            <span className="block text-[10px] font-medium text-[var(--text-secondary)]">
              書体（Font）
            </span>
            <select
              disabled={disabled}
              data-testid="title-select-font-family"
              value={activeSettings.fontFamily}
              onChange={(event) => updateOverride("fontFamily", event.target.value)}
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              {TITLE_FONT_FAMILY_OPTIONS.map((font) => (
                <option key={font.id} value={font.id}>
                  {font.label}
                </option>
              ))}
            </select>
          </label>

          <div className="space-y-0.5">
            <span className="block text-[10px] font-medium text-[var(--text-secondary)]">配置</span>
            <div className="grid grid-cols-3 gap-1">
              {TITLE_ALIGNMENT_OPTIONS.map((alignOpt) => {
                const active = activeSettings.alignment === alignOpt.id;
                const Icon =
                  alignOpt.id === "left"
                    ? AlignLeft
                    : alignOpt.id === "center"
                      ? AlignCenter
                      : AlignRight;
                return (
                  <button
                    key={alignOpt.id}
                    type="button"
                    disabled={disabled}
                    aria-pressed={active}
                    aria-label={alignOpt.label}
                    data-align-option={alignOpt.id}
                    onClick={() => updateOverride("alignment", alignOpt.id as TitleAlignment)}
                    className={`flex h-[24px] items-center justify-center rounded-[2px] border transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <Icon className="h-3 w-3" />
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Entrance & Exit Animations */}
        <div className="grid grid-cols-2 gap-1.5">
          <label className="space-y-0.5">
            <span className="block text-[10px] font-medium text-[var(--text-secondary)]">
              出現アニメーション
            </span>
            <select
              disabled={disabled}
              data-testid="title-select-animation-in"
              value={activeSettings.animationIn}
              onChange={(event) =>
                updateOverride("animationIn", event.target.value as TitleAnimationPreset)
              }
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              {TITLE_ANIMATION_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-0.5">
            <span className="block text-[10px] font-medium text-[var(--text-secondary)]">
              終了アニメーション
            </span>
            <select
              disabled={disabled}
              data-testid="title-select-animation-out"
              value={activeSettings.animationOut}
              onChange={(event) =>
                updateOverride("animationOut", event.target.value as TitleAnimationPreset)
              }
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              {TITLE_ANIMATION_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Typewriter Reveal Duration Override */}
        {activeSettings.animationIn === "typewriter" && (
          <label className="block space-y-0.5">
            <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
              <span>文字送り完了時間 (ms)</span>
              <span className="font-mono tabular-nums text-[var(--text-muted)]">
                空欄 = 自動（表示時間の60%）
              </span>
            </div>
            <input
              type="text"
              inputMode="numeric"
              disabled={disabled}
              data-testid="title-input-typewriter-reveal-ms"
              aria-label="タイトル文字送り完了時間 (ms)"
              placeholder={String(Math.round(activeSettings.durationMs * 0.6))}
              value={typewriterDraft}
              onFocus={(event) => {
                const inputEl = event.currentTarget;
                typewriterFocusedRef.current = true;
                typewriterEscapeUnregRef.current?.();
                typewriterEscapeUnregRef.current = registerModalEscapeHandler(() => {
                  typewriterEscapeUnregRef.current?.();
                  typewriterEscapeUnregRef.current = null;
                  cancelTypewriterDraft();
                  inputEl.blur();
                });
              }}
              onChange={(event) => {
                typewriterFocusedRef.current = true;
                setTypewriterDraft(event.target.value);
              }}
              onBlur={(event) => {
                typewriterEscapeUnregRef.current?.();
                typewriterEscapeUnregRef.current = null;
                if (!typewriterFocusedRef.current) return;
                typewriterFocusedRef.current = false;
                commitTypewriterDraft(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (isImeComposingStudioKey(event)) return;
                if (event.key === "Enter") {
                  if (event.repeat) return;
                  event.preventDefault();
                  typewriterFocusedRef.current = false;
                  commitTypewriterDraft(event.currentTarget.value);
                  event.currentTarget.blur();
                } else if (event.key === "Escape") {
                  if (event.repeat) return;
                  event.preventDefault();
                  event.stopPropagation();
                  cancelTypewriterDraft();
                  event.currentTarget.blur();
                }
              }}
              className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </label>
        )}

        {/* Pre-application Animation Compatibility / Validation Notice */}
        {animationCompatibility.message && (
          <div
            role={animationCompatibility.level === "error" ? "alert" : "status"}
            data-testid="title-animation-compatibility-notice"
            data-compatibility-level={animationCompatibility.level}
            className={`rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${
              animationCompatibility.level === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
            }`}
          >
            {animationCompatibility.message}
          </div>
        )}

        {/* Primary Insert Action + Reset */}
        <div className="flex items-center gap-1.5 pt-1">
          <button
            type="button"
            disabled={disabled || !animationCompatibility.canInsert}
            data-testid="title-insert-button"
            onClick={handleInsertTitle}
            className="flex h-[26px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--accent-focus)]/25 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" />
            <span>タイムラインへ挿入</span>
          </button>

          <button
            type="button"
            disabled={disabled || !hasOverrides}
            data-testid="title-reset-defaults-button"
            title="初期値に戻す"
            onClick={handleResetDefaults}
            className="flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-3 w-3 shrink-0" />
            <span>初期値に戻す</span>
          </button>
        </div>

        {/* Save / Delete Custom Template Row */}
        <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
          <div className="flex flex-col gap-1">
            <input
              type="text"
              disabled={disabled}
              data-testid="title-custom-name-input"
              aria-label="マイテンプレート名"
              value={customTemplateName}
              onChange={(event) => setCustomTemplateName(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposingStudioKey(event) || event.repeat) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  handleSaveCustomTemplate();
                } else if (event.key === "Escape" && customTemplateName) {
                  event.preventDefault();
                  event.stopPropagation();
                  setCustomTemplateName("");
                }
              }}
              placeholder="マイテンプレート名（省略時は自動命名）"
              className="h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
            <div className="flex flex-col gap-1">
              <button
                type="button"
                disabled={disabled}
                data-testid="title-save-custom-button"
                onClick={handleSaveCustomTemplate}
                className="flex h-[24px] w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <BookmarkPlus className="h-3 w-3 shrink-0" />
                <span>マイテンプレートとして保存</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="title-duplicate-button"
                onClick={handleDuplicateTemplate}
                className="flex h-[24px] w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Copy className="h-3 w-3 shrink-0" />
                <span>選択中テンプレートを複製</span>
              </button>
            </div>
          </div>

          {selectedTemplate.isCustom && (
            <button
              type="button"
              disabled={disabled}
              data-testid="title-delete-custom-button"
              onClick={() => handleDeleteCustomTemplate(selectedTemplate.id)}
              className="flex h-[22px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Trash2 className="h-3 w-3" />
              <span>選択中のマイテンプレートを削除</span>
            </button>
          )}
        </div>

        {/* Batch Apply Style to Existing Subtitles */}
        <div
          data-testid="title-batch-apply-section"
          className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5"
        >
          <button
            type="button"
            disabled={disabled || batchBusy || !onApplyStyleToSubtitles || subtitleCount === 0}
            data-testid="title-batch-apply-btn"
            onClick={() => void handleApplyStyleBatch()}
            className="flex h-[24px] w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Paintbrush className="h-3 w-3 shrink-0" />
            <span>
              {subtitleCount > 0
                ? `既存字幕へスタイル一括適用（${subtitleCount} 件）`
                : "既存字幕へスタイル一括適用（対象 0 件）"}
            </span>
          </button>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              disabled={disabled || batchBusy || !canUndoBatchStyle}
              data-testid="title-batch-undo-btn"
              onClick={() => void handleUndoBatch()}
              className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-3 w-3 shrink-0" />
              <span>適用を元に戻す</span>
            </button>
            <button
              type="button"
              disabled={disabled || batchBusy || !canRedoBatchStyle}
              data-testid="title-batch-redo-btn"
              onClick={() => void handleRedoBatch()}
              className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-3 w-3 shrink-0" />
              <span>やり直す</span>
            </button>
          </div>
        </div>

        {/* JSON Team Share (Export / Import) */}
        <div
          data-testid="title-json-share-section"
          className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5"
        >
          <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
            マイテンプレート JSON 共有
          </div>
          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              disabled={disabled}
              data-testid="title-json-export-btn"
              onClick={handleExportJson}
              className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <span>書き出し</span>
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="title-json-copy-btn"
              onClick={() => void handleCopyJson()}
              className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <ClipboardCopy className="h-2.5 w-2.5 shrink-0" />
              <span>コピー</span>
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="title-json-download-btn"
              onClick={handleDownloadJson}
              className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Download className="h-2.5 w-2.5 shrink-0" />
              <span>保存</span>
            </button>
          </div>
          <textarea
            data-testid="title-json-textarea"
            aria-label="マイテンプレート共有 JSON"
            disabled={disabled}
            rows={3}
            value={jsonText}
            onChange={(event) => setJsonText(event.target.value)}
            placeholder="共有用 JSON を貼り付け、または「書き出し」を押してください"
            className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          />
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={disabled}
              data-testid="title-json-import-btn"
              onClick={() => applyImportJson(jsonText)}
              className="flex h-[22px] flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Upload className="h-2.5 w-2.5 shrink-0" />
              <span>JSON から読み込み</span>
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => jsonFileInputRef.current?.click()}
              className="flex h-[22px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <span>ファイル選択</span>
            </button>
            <input
              ref={jsonFileInputRef}
              type="file"
              disabled={disabled}
              accept=".json,.txt"
              data-testid="title-json-file-input"
              onChange={handleJsonFileChange}
              className="hidden disabled:bg-[var(--select-bg-disabled)] disabled:opacity-100"
            />
          </div>
          {jsonStatus && (
            <div
              role={jsonStatus.tone === "error" ? "alert" : "status"}
              data-testid="title-json-status"
              className={`rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${
                jsonStatus.tone === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--status-ok)]"
              }`}
            >
              {jsonStatus.message}
            </div>
          )}
        </div>

        {/* Status / Sanitization feedback */}
        {(statusNotice || livePayload.sanitizedWarnings.length > 0) && (
          <div
            role={statusNotice?.tone === "error" ? "alert" : "status"}
            data-testid="title-status-notice"
            className={`rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${
              statusNotice?.tone === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
            }`}
          >
            {statusNotice?.message ?? livePayload.sanitizedWarnings[0]}
          </div>
        )}
      </div>
    </section>
  );
}
