import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  BookmarkPlus,
  Clapperboard,
  Monitor,
  Plus,
  RotateCcw,
  Search,
  Smartphone,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  BUILTIN_TITLE_TEMPLATES,
  buildTitleInsertionPayload,
  createCustomTemplateFromOverrides,
  customTitleTemplatesStore,
  DEFAULT_CANVAS_HEIGHT,
  DEFAULT_CANVAS_WIDTH,
  evaluateTitleAnimationCompatibility,
  filterTitleTemplates,
  getTitleAnimationLabel,
  getTitleCategoryLabel,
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

function hexToRgba(hex: string, opacity: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) {
    return `rgba(17, 20, 28, ${opacity})`;
  }
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${opacity})`;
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
  const previewFontPx = Math.max(
    11,
    Math.min(
      isVertical ? 18 : 22,
      Math.round(resolvedSettings.fontSizePx * (isVertical ? 0.28 : 0.34)),
    ),
  );
  const previewSubPx = Math.max(8, Math.round(previewFontPx * 0.56));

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
          <span className="rounded-[2px] bg-black/65 px-1 py-0.5 tabular-nums">
            {coordinates.canvasWidth}×{coordinates.canvasHeight}
          </span>
          <span className="rounded-[2px] bg-black/65 px-1 py-0.5 tabular-nums">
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
}: TitleTemplatesPanelProps) {
  const [customTemplates, setCustomTemplates] = useState<TitleTemplateDefinition[]>(() =>
    initialCustomTemplates ? [...initialCustomTemplates] : customTitleTemplatesStore.load(storage),
  );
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
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const allTemplates = useMemo(
    () => [...customTemplates, ...BUILTIN_TITLE_TEMPLATES],
    [customTemplates],
  );

  const filteredTemplates = useMemo(
    () => filterTitleTemplates(allTemplates, { category: activeCategory, query: searchQuery }),
    [allTemplates, activeCategory, searchQuery],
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

  const updateOverride = <K extends keyof TitleTemplateOverrides>(
    key: K,
    value: TitleTemplateOverrides[K],
  ) => {
    setOverrides((prev) => ({ ...prev, [key]: value }));
  };

  const handleSelectTemplate = (template: TitleTemplateDefinition) => {
    setSelectedTemplateId(template.id);
    setOverrides({});
    setCustomTemplateName("");
    setStatusNotice(null);
  };

  const handleResetDefaults = () => {
    setOverrides({});
    setStatusNotice("テンプレートの初期設定に戻しました。");
  };

  const handleInsertTitle = () => {
    if (disabled) return;
    onInsertTitle?.(livePayload);
    setStatusNotice(
      `「${livePayload.primaryText}」(${formatDurationSeconds(livePayload.durationMs)}) をタイムラインへ挿入しました。`,
    );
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
    setStatusNotice(`マイテンプレート「${created.name}」を保存しました。`);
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
    setStatusNotice(
      target
        ? `マイテンプレート「${target.name}」を削除しました。`
        : "マイテンプレートを削除しました。",
    );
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
            aria-selected={activeCategory === "all"}
            data-category-tab="all"
            onClick={() => setActiveCategory("all")}
            className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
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
                aria-selected={active}
                data-category-tab={categoryMeta.id}
                onClick={() => setActiveCategory(categoryMeta.id)}
                className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {categoryMeta.label}
              </button>
            );
          })}
        </div>

        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-muted)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            data-testid="title-templates-search"
            aria-label="タイトルテンプレートを検索"
            placeholder="テンプレート名・用途・キーワードで検索..."
            className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-6 pr-6 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="検索をクリア"
              onClick={() => setSearchQuery("")}
              className="absolute right-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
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
            条件に一致するタイトルテンプレートが見つかりません。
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
                  aria-pressed={isSelected}
                  onClick={() => handleSelectTemplate(template)}
                  className="flex flex-1 flex-col text-left focus:outline-none"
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
                        <span className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--accent-tint)] px-1 py-0.2 text-[10px] font-medium text-[var(--tone-blue-fg)]">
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

                {template.isCustom && (
                  <button
                    type="button"
                    data-delete-custom-template-id={template.id}
                    aria-label={`${template.name} を削除`}
                    title="マイテンプレートを削除"
                    onClick={() => handleDeleteCustomTemplate(template.id)}
                    className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--canvas-hud-border)] bg-[var(--canvas-hud-bg)] text-[var(--canvas-hud-fg)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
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
              data-preview-aspect-btn="16:9"
              aria-pressed={previewAspect === "16:9"}
              onClick={() => setPreviewAspect("16:9")}
              className={`flex h-[20px] items-center gap-1 rounded-[2px] px-1.5 text-[10px] font-medium ${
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
              data-preview-aspect-btn="9:16"
              aria-pressed={previewAspect === "9:16"}
              onClick={() => setPreviewAspect("9:16")}
              className={`flex h-[20px] items-center gap-1 rounded-[2px] px-1.5 text-[10px] font-medium ${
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
              data-testid="title-input-primary-text"
              value={overrides.primaryText ?? selectedTemplate.defaults.primaryText}
              onChange={(event) => updateOverride("primaryText", event.target.value)}
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </label>

          <label className="space-y-0.5">
            <span className="block text-[10px] font-medium text-[var(--text-secondary)]">
              副見出し（Secondary Text）
            </span>
            <input
              type="text"
              data-testid="title-input-secondary-text"
              value={overrides.secondaryText ?? selectedTemplate.defaults.secondaryText}
              onChange={(event) => updateOverride("secondaryText", event.target.value)}
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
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
                data-testid="title-input-accent-color"
                value={activeSettings.accentColor}
                onChange={(event) => updateOverride("accentColor", event.target.value)}
                className="h-4 w-5 cursor-pointer border-0 bg-transparent p-0"
              />
              <span className="font-mono text-[10px] uppercase text-[var(--text-primary)]">
                {activeSettings.accentColor}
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
                data-testid="title-input-text-color"
                value={activeSettings.textColor}
                onChange={(event) => updateOverride("textColor", event.target.value)}
                className="h-4 w-5 cursor-pointer border-0 bg-transparent p-0"
              />
              <span className="font-mono text-[10px] uppercase text-[var(--text-primary)]">
                {activeSettings.textColor}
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
                {Math.round(activeSettings.backgroundOpacity * 100)}%
              </span>
            </div>
            <input
              type="range"
              data-testid="title-input-bg-opacity"
              min={0}
              max={1}
              step={0.05}
              value={activeSettings.backgroundOpacity}
              onChange={(event) =>
                updateOverride("backgroundOpacity", Number.parseFloat(event.target.value))
              }
              className="st-range w-full"
            />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-0.5">
              <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                <span>フォントサイズ</span>
                <span className="font-mono tabular-nums text-[var(--text-primary)]">
                  {activeSettings.fontSizePx}px
                </span>
              </div>
              <input
                type="range"
                data-testid="title-input-font-size"
                min={MIN_TITLE_FONT_SIZE_PX}
                max={MAX_TITLE_FONT_SIZE_PX}
                step={2}
                value={activeSettings.fontSizePx}
                onChange={(event) =>
                  updateOverride("fontSizePx", Number.parseInt(event.target.value, 10))
                }
                className="st-range w-full"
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
                type="number"
                data-testid="title-input-duration-ms"
                min={MIN_TITLE_DURATION_MS}
                max={MAX_TITLE_DURATION_MS}
                step={100}
                value={activeSettings.durationMs}
                onChange={(event) =>
                  updateOverride("durationMs", Number.parseInt(event.target.value, 10))
                }
                className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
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
              data-testid="title-select-font-family"
              value={activeSettings.fontFamily}
              onChange={(event) => updateOverride("fontFamily", event.target.value)}
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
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
                    aria-pressed={active}
                    aria-label={alignOpt.label}
                    data-align-option={alignOpt.id}
                    onClick={() => updateOverride("alignment", alignOpt.id as TitleAlignment)}
                    className={`flex h-[24px] items-center justify-center rounded-[2px] border transition-colors ${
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
              data-testid="title-select-animation-in"
              value={activeSettings.animationIn}
              onChange={(event) =>
                updateOverride("animationIn", event.target.value as TitleAnimationPreset)
              }
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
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
              data-testid="title-select-animation-out"
              value={activeSettings.animationOut}
              onChange={(event) =>
                updateOverride("animationOut", event.target.value as TitleAnimationPreset)
              }
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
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
              type="number"
              data-testid="title-input-typewriter-reveal-ms"
              aria-label="タイトル文字送り完了時間 (ms)"
              min={1}
              max={activeSettings.durationMs}
              step={100}
              placeholder={String(Math.round(activeSettings.durationMs * 0.6))}
              value={overrides.typewriterRevealMs ?? ""}
              onChange={(event) => {
                const raw = event.target.value.trim();
                updateOverride("typewriterRevealMs", raw === "" ? null : Number.parseInt(raw, 10));
              }}
              className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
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
              data-testid="title-custom-name-input"
              aria-label="マイテンプレート名"
              value={customTemplateName}
              onChange={(event) => setCustomTemplateName(event.target.value)}
              placeholder="マイテンプレート名（省略時は自動命名）"
              className="h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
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

        {/* Status / Sanitization feedback */}
        {(statusNotice || livePayload.sanitizedWarnings.length > 0) && (
          <div
            data-testid="title-status-notice"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
          >
            {statusNotice ?? livePayload.sanitizedWarnings[0]}
          </div>
        )}
      </div>
    </section>
  );
}
