/**
 * Photoshop-grade Actions & Multi-Step Batch Macro Engine.
 *
 * Pure TypeScript domain & workflow module (zero React/DOM dependencies except
 * optional `localStorage` persistence under `shitateya:actionsMacro:v1`).
 */

export type MacroActionStepKind =
  | "photo_color_grade"
  | "photo_smart_filter"
  | "photo_layer_style"
  | "timeline_preset"
  | "timeline_color_look"
  | "subtitle_style";

export type MacroActionCategory = "photo" | "timeline" | "both";

export type MacroActionParamValue = number | string | boolean;

export interface MacroActionStep {
  id: string;
  kind: MacroActionStepKind;
  labelJa: string;
  enabled: boolean;
  params: Record<string, MacroActionParamValue>;
}

export interface RecordedActionMacro {
  id: string;
  name: string;
  category: MacroActionCategory;
  description: string;
  builtIn?: boolean;
  createdAt: string;
  steps: MacroActionStep[];
}

export type MacroStepExecutionStatus = "applied" | "skipped" | "failed";

export interface MacroStepExecutionResult {
  stepId: string;
  kind: MacroActionStepKind;
  labelJa: string;
  status: MacroStepExecutionStatus;
  messageJa?: string;
}

export interface ActionMacroExecutionSummary {
  macroId: string;
  macroName: string;
  appliedCount: number;
  skippedCount: number;
  failedCount: number;
  stepResults: MacroStepExecutionResult[];
  summaryJa: string;
}

export type ActionMacroStepExecutorResult =
  | undefined
  | boolean
  | {
      status?: MacroStepExecutionStatus;
      messageJa?: string;
    };

export type ActionMacroStepExecutor =
  | ((step: MacroActionStep, index: number, macro: RecordedActionMacro) => void)
  | ((step: MacroActionStep, index: number, macro: RecordedActionMacro) => Promise<void>)
  | ((
      step: MacroActionStep,
      index: number,
      macro: RecordedActionMacro,
    ) => ActionMacroStepExecutorResult | Promise<ActionMacroStepExecutorResult>);

export interface ActionRecorderSessionState {
  active: boolean;
  name: string;
  category: MacroActionCategory;
  description: string;
  startedAt: string | null;
  steps: MacroActionStep[];
}

export type ActionMacrosJsonParseResult =
  { ok: true; macros: RecordedActionMacro[] } | { ok: false; errorJa: string };

export interface QuickMacroStepTemplate {
  templateId: string;
  kind: MacroActionStepKind;
  labelJa: string;
  category: MacroActionCategory;
  params: Record<string, MacroActionParamValue>;
}

export const ACTION_MACROS_STORAGE_KEY = "shitateya:actionsMacro:v1";
export const ACTION_MACROS_JSON_SCHEMA = "shitateya.actions-macro.v1";

const VALID_STEP_KINDS = new Set<MacroActionStepKind>([
  "photo_color_grade",
  "photo_smart_filter",
  "photo_layer_style",
  "timeline_preset",
  "timeline_color_look",
  "subtitle_style",
]);

const VALID_CATEGORIES = new Set<MacroActionCategory>(["photo", "timeline", "both"]);

const CATEGORY_LABELS_JA: Record<MacroActionCategory, string> = {
  photo: "写真",
  timeline: "動画",
  both: "共通",
};

const STEP_KIND_LABELS_JA: Record<MacroActionStepKind, string> = {
  photo_color_grade: "写真色調",
  photo_smart_filter: "フィルター",
  photo_layer_style: "レイヤー効果",
  timeline_preset: "動画演出",
  timeline_color_look: "色調ルック",
  subtitle_style: "字幕",
};

export function formatMacroCategoryLabelJa(category: MacroActionCategory): string {
  return CATEGORY_LABELS_JA[category] ?? "共通";
}

export function formatMacroStepKindLabelJa(kind: MacroActionStepKind): string {
  return STEP_KIND_LABELS_JA[kind] ?? "操作";
}

export const QUICK_MACRO_STEP_TEMPLATES: readonly QuickMacroStepTemplate[] = [
  {
    templateId: "step_photo_punch_grade",
    kind: "photo_color_grade",
    labelJa: "明るさ＆コントラスト強調",
    category: "photo",
    params: { exposure: 0.24, contrast: 0.26, saturation: 0.2, temperature: 0.05 },
  },
  {
    templateId: "step_photo_warm_balance",
    kind: "photo_color_grade",
    labelJa: "温かみホワイトバランス",
    category: "photo",
    params: { exposure: 0.12, contrast: 0.02, saturation: 0.06, temperature: 0.14 },
  },
  {
    templateId: "step_photo_sharpen",
    kind: "photo_smart_filter",
    labelJa: "輪郭シャープ",
    category: "photo",
    params: { filter: "sharpen", amount: 130, radius: 1.3, threshold: 4 },
  },
  {
    templateId: "step_photo_denoise",
    kind: "photo_smart_filter",
    labelJa: "ノイズ軽減",
    category: "photo",
    params: { filter: "denoise", strength: 36, spatialRadius: 2 },
  },
  {
    templateId: "step_photo_vignette",
    kind: "photo_smart_filter",
    labelJa: "周辺減光",
    category: "both",
    params: { filter: "vignette", amount: -36, midpoint: 52, feather: 65 },
  },
  {
    templateId: "step_photo_film_grain",
    kind: "photo_smart_filter",
    labelJa: "フィルム粒子",
    category: "both",
    params: { filter: "film_grain", amount: 26, size: 1.5, monochrome: true },
  },
  {
    templateId: "step_photo_drop_shadow_stroke",
    kind: "photo_layer_style",
    labelJa: "強調ドロップシャドウ＆白縁",
    category: "photo",
    params: {
      style: "drop_shadow",
      preset: "youtube-punch-title",
      stroke: true,
      strokeColor: "#ffffff",
      strokeSizePx: 6,
      shadowOpacity: 0.78,
    },
  },
  {
    templateId: "step_photo_outer_glow",
    kind: "photo_layer_style",
    labelJa: "光彩ハイライト",
    category: "photo",
    params: {
      style: "outer_glow",
      preset: "neon-cyber-glow",
      glowColor: "#ffe08a",
      glowBlurPx: 18,
    },
  },
  {
    templateId: "step_timeline_pop_in",
    kind: "timeline_preset",
    labelJa: "ポップイン登場",
    category: "timeline",
    params: { presetId: "builtin_anim_pop_in" },
  },
  {
    templateId: "step_timeline_whip_zoom",
    kind: "timeline_preset",
    labelJa: "ホイップズーム切替",
    category: "timeline",
    params: { presetId: "builtin_transition_whip_zoom_in" },
  },
  {
    templateId: "step_timeline_look_cinema",
    kind: "timeline_color_look",
    labelJa: "シネマ色調ルック",
    category: "both",
    params: {
      look: "cinema",
      exposure: -0.04,
      contrast: 0.22,
      saturation: -0.06,
      temperature: 0.14,
    },
  },
  {
    templateId: "step_timeline_look_vlog",
    kind: "timeline_color_look",
    labelJa: "鮮やか色調ルック",
    category: "timeline",
    params: { look: "vlog", exposure: 0.16, contrast: 0.16, saturation: 0.2, temperature: 0.04 },
  },
  {
    templateId: "step_subtitle_punch",
    kind: "subtitle_style",
    labelJa: "見やすい強調字幕スタイル",
    category: "timeline",
    params: { style: "punch", presetId: "builtin_subtitle_emphasis_box" },
  },
  {
    templateId: "step_subtitle_cinema",
    kind: "subtitle_style",
    labelJa: "シネマ細字字幕スタイル",
    category: "timeline",
    params: { style: "cinema", presetId: "builtin_subtitle_cinematic_thin" },
  },
] as const;

export const BUILT_IN_ACTION_MACROS: readonly RecordedActionMacro[] = [
  {
    id: "action_youtube_thumbnail",
    name: "YouTube サムネ一発仕上げ",
    category: "photo",
    description:
      "視認性の高いコントラスト・輪郭シャープ・強調シャドウと白縁を順番に一括適用します。",
    builtIn: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    steps: [
      {
        id: "yt_step_1",
        kind: "photo_color_grade",
        labelJa: "明るさ＆コントラスト強調",
        enabled: true,
        params: { exposure: 0.25, contrast: 0.28, saturation: 0.22, temperature: 0.06 },
      },
      {
        id: "yt_step_2",
        kind: "photo_smart_filter",
        labelJa: "輪郭シャープ",
        enabled: true,
        params: { filter: "sharpen", amount: 140, radius: 1.4, threshold: 4 },
      },
      {
        id: "yt_step_3",
        kind: "photo_layer_style",
        labelJa: "強調ドロップシャドウ＆白縁",
        enabled: true,
        params: {
          style: "drop_shadow",
          preset: "youtube-punch-title",
          stroke: true,
          strokeColor: "#ffffff",
          strokeSizePx: 6,
          shadowOpacity: 0.78,
        },
      },
    ],
  },
  {
    id: "action_product_clean",
    name: "商品写真クリーン仕上げ",
    category: "photo",
    description: "暗部の露出を持ち上げ、ノイズを抑えて質感を引き立てる繊細なシャープを適用します。",
    builtIn: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    steps: [
      {
        id: "prod_step_1",
        kind: "photo_color_grade",
        labelJa: "露出持ち上げ",
        enabled: true,
        params: { exposure: 0.3, contrast: 0.12, saturation: 0.06, temperature: 0.02 },
      },
      {
        id: "prod_step_2",
        kind: "photo_smart_filter",
        labelJa: "ノイズ軽減",
        enabled: true,
        params: { filter: "denoise", strength: 38, spatialRadius: 2 },
      },
      {
        id: "prod_step_3",
        kind: "photo_smart_filter",
        labelJa: "繊細シャープ",
        enabled: true,
        params: { filter: "sharpen", amount: 95, radius: 1.0, threshold: 6 },
      },
    ],
  },
  {
    id: "action_cinema_film",
    name: "シネマ風フィルム仕上げ",
    category: "both",
    description: "映画調のティール＆オレンジ調色にフィルム粒子と周辺減光を重ねて統一感を出します。",
    builtIn: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    steps: [
      {
        id: "cinema_step_1",
        kind: "timeline_color_look",
        labelJa: "ティール＆オレンジ調色",
        enabled: true,
        params: {
          look: "cinema",
          exposure: -0.05,
          contrast: 0.22,
          saturation: -0.08,
          temperature: 0.14,
        },
      },
      {
        id: "cinema_step_2",
        kind: "photo_smart_filter",
        labelJa: "フィルム粒子",
        enabled: true,
        params: { filter: "film_grain", amount: 26, size: 1.5, monochrome: true },
      },
      {
        id: "cinema_step_3",
        kind: "photo_smart_filter",
        labelJa: "周辺減光",
        enabled: true,
        params: { filter: "vignette", amount: -38, midpoint: 52, feather: 65 },
      },
    ],
  },
  {
    id: "action_portrait_clarity",
    name: "ポートレート透明感レタッチ",
    category: "photo",
    description: "温かみのある色温度と柔らかなコントラスト、自然な肌トーン補正で透明感を出します。",
    builtIn: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    steps: [
      {
        id: "portrait_step_1",
        kind: "photo_color_grade",
        labelJa: "温かみホワイトバランス",
        enabled: true,
        params: { exposure: 0.12, contrast: 0.0, saturation: 0.04, temperature: 0.14 },
      },
      {
        id: "portrait_step_2",
        kind: "photo_color_grade",
        labelJa: "柔らかコントラスト",
        enabled: true,
        params: { exposure: 0.08, contrast: -0.08, saturation: 0.05, temperature: 0.02 },
      },
      {
        id: "portrait_step_3",
        kind: "photo_color_grade",
        labelJa: "肌トーン補正",
        enabled: true,
        params: { exposure: 0.1, contrast: 0.02, saturation: 0.08, temperature: 0.08 },
      },
    ],
  },
  {
    id: "action_short_video_tempo",
    name: "ショート動画テンポ仕上げ",
    category: "timeline",
    description:
      "ポップイン登場・鮮やかな色調ルック・見やすい字幕スタイルを縦動画向けに一括適用します。",
    builtIn: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    steps: [
      {
        id: "short_step_1",
        kind: "timeline_preset",
        labelJa: "ポップイン登場",
        enabled: true,
        params: { presetId: "builtin_anim_pop_in" },
      },
      {
        id: "short_step_2",
        kind: "timeline_color_look",
        labelJa: "鮮やか色調",
        enabled: true,
        params: {
          look: "vlog",
          exposure: 0.18,
          contrast: 0.16,
          saturation: 0.2,
          temperature: 0.04,
        },
      },
      {
        id: "short_step_3",
        kind: "subtitle_style",
        labelJa: "見やすい字幕スタイル",
        enabled: true,
        params: { style: "punch", presetId: "builtin_subtitle_emphasis_box" },
      },
    ],
  },
] as const;

let uniqueCounter = 0;

function generateUniqueId(prefix: string): string {
  uniqueCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${uniqueCounter.toString(36)}`;
}

export function cloneMacroActionStep(step: MacroActionStep): MacroActionStep {
  return {
    id: step.id,
    kind: step.kind,
    labelJa: step.labelJa,
    enabled: step.enabled,
    params: { ...step.params },
  };
}

export function cloneActionMacro(macro: RecordedActionMacro): RecordedActionMacro {
  return {
    id: macro.id,
    name: macro.name,
    category: macro.category,
    description: macro.description,
    builtIn: macro.builtIn,
    createdAt: macro.createdAt,
    steps: macro.steps.map(cloneMacroActionStep),
  };
}

export function getBuiltInActionMacros(): RecordedActionMacro[] {
  return BUILT_IN_ACTION_MACROS.map(cloneActionMacro);
}

const BUILT_IN_ACTION_ID_SET = new Set(BUILT_IN_ACTION_MACROS.map((macro) => macro.id));

export function isBuiltInActionMacroId(id: string): boolean {
  return BUILT_IN_ACTION_ID_SET.has(id);
}

function normalizeStepParams(raw: unknown): Record<string, MacroActionParamValue> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, MacroActionParamValue> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = value;
    } else if (typeof value === "string" || typeof value === "boolean") {
      out[key] = value;
    } else {
      return null;
    }
  }
  return out;
}

function normalizeActionStep(raw: unknown, index: number): MacroActionStep | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.kind !== "string" || !VALID_STEP_KINDS.has(obj.kind as MacroActionStepKind)) {
    return null;
  }
  if (typeof obj.labelJa !== "string" || !obj.labelJa.trim()) {
    return null;
  }
  const params = obj.params === undefined ? {} : normalizeStepParams(obj.params);
  if (!params) return null;
  const id =
    typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : generateUniqueId(`step_${index}`);
  return {
    id,
    kind: obj.kind as MacroActionStepKind,
    labelJa: obj.labelJa.trim(),
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : true,
    params,
  };
}

function normalizeActionMacro(raw: unknown, forceCustom: boolean): RecordedActionMacro | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.name !== "string" || !obj.name.trim()) return null;
  if (
    typeof obj.category !== "string" ||
    !VALID_CATEGORIES.has(obj.category as MacroActionCategory)
  ) {
    return null;
  }
  if (!Array.isArray(obj.steps) || obj.steps.length === 0) return null;
  const steps: MacroActionStep[] = [];
  for (let i = 0; i < obj.steps.length; i += 1) {
    const step = normalizeActionStep(obj.steps[i], i);
    if (!step) return null;
    steps.push(step);
  }
  const rawId = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : "";
  const id =
    !rawId || (forceCustom && isBuiltInActionMacroId(rawId))
      ? generateUniqueId("custom_action")
      : rawId;

  return {
    id,
    name: obj.name.trim(),
    category: obj.category as MacroActionCategory,
    description:
      typeof obj.description === "string" && obj.description.trim()
        ? obj.description.trim()
        : `${steps.length}件の編集手順を順番に一括適用します。`,
    builtIn: forceCustom ? false : Boolean(obj.builtIn),
    createdAt:
      typeof obj.createdAt === "string" && obj.createdAt.trim()
        ? obj.createdAt.trim()
        : new Date().toISOString(),
    steps,
  };
}

export function loadCustomActionMacros(): RecordedActionMacro[] {
  if (typeof globalThis.localStorage === "undefined") {
    return [];
  }
  try {
    const raw = globalThis.localStorage.getItem(ACTION_MACROS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as { macros?: unknown }).macros)
        ? (parsed as { macros: unknown[] }).macros
        : null;
    if (!list) return [];
    const loaded: RecordedActionMacro[] = [];
    const seenIds = new Set<string>();
    for (const item of list) {
      const normalized = normalizeActionMacro(item, true);
      if (normalized && !seenIds.has(normalized.id)) {
        seenIds.add(normalized.id);
        loaded.push(normalized);
      }
    }
    return loaded;
  } catch {
    return [];
  }
}

export function saveActionMacros(macros: readonly RecordedActionMacro[]): RecordedActionMacro[] {
  const customOnly = macros
    .filter((macro) => !macro.builtIn && !isBuiltInActionMacroId(macro.id))
    .map((macro) => ({ ...cloneActionMacro(macro), builtIn: false }));

  if (typeof globalThis.localStorage !== "undefined") {
    try {
      globalThis.localStorage.setItem(ACTION_MACROS_STORAGE_KEY, JSON.stringify(customOnly));
    } catch {
      // Ignore storage quota or private mode failures
    }
  }
  return customOnly;
}

export function loadActionMacros(): RecordedActionMacro[] {
  return [...getBuiltInActionMacros(), ...loadCustomActionMacros()];
}

export function clearActionMacrosStorage(): void {
  if (typeof globalThis.localStorage === "undefined") return;
  try {
    globalThis.localStorage.removeItem(ACTION_MACROS_STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
}

export function upsertCustomActionMacro(macro: RecordedActionMacro): RecordedActionMacro[] {
  const clean: RecordedActionMacro = {
    ...cloneActionMacro(macro),
    builtIn: false,
  };
  const existing = loadCustomActionMacros().filter((item) => item.id !== clean.id);
  const next = [...existing, clean];
  saveActionMacros(next);
  return next;
}

export function deleteCustomActionMacro(macroId: string): RecordedActionMacro[] {
  if (isBuiltInActionMacroId(macroId)) {
    return loadCustomActionMacros();
  }
  const next = loadCustomActionMacros().filter((item) => item.id !== macroId);
  saveActionMacros(next);
  return next;
}

/**
 * Step editing pure helpers (immutable)
 */
export function toggleMacroStep(macro: RecordedActionMacro, stepId: string): RecordedActionMacro {
  return {
    ...cloneActionMacro(macro),
    steps: macro.steps.map((step) =>
      step.id === stepId
        ? { ...cloneMacroActionStep(step), enabled: !step.enabled }
        : cloneMacroActionStep(step),
    ),
  };
}

export function moveMacroStep(
  macro: RecordedActionMacro,
  stepId: string,
  direction: -1 | 1,
): RecordedActionMacro {
  const cloned = cloneActionMacro(macro);
  const index = cloned.steps.findIndex((step) => step.id === stepId);
  const targetIndex = index + direction;
  if (index < 0 || targetIndex < 0 || targetIndex >= cloned.steps.length) {
    return cloned;
  }
  const nextSteps = [...cloned.steps];
  const [moved] = nextSteps.splice(index, 1);
  nextSteps.splice(targetIndex, 0, moved);
  return {
    ...cloned,
    steps: nextSteps,
  };
}

export function removeMacroStep(macro: RecordedActionMacro, stepId: string): RecordedActionMacro {
  return {
    ...cloneActionMacro(macro),
    steps: macro.steps.filter((step) => step.id !== stepId).map(cloneMacroActionStep),
  };
}

export function duplicateActionMacro(
  macro: RecordedActionMacro,
  customName?: string,
): RecordedActionMacro {
  const baseName = customName?.trim() || `${macro.name}（複製）`;
  return {
    id: generateUniqueId("custom_action"),
    name: baseName,
    category: macro.category,
    description: macro.description,
    builtIn: false,
    createdAt: new Date().toISOString(),
    steps: macro.steps.map((step, index) => ({
      ...cloneMacroActionStep(step),
      id: generateUniqueId(`step_${index}`),
    })),
  };
}

// ---------------------------------------------------------------------------
// Favorites, Search/Sort, Inline Rename & Append-Step helpers (#599)
// ---------------------------------------------------------------------------

export const ACTION_MACRO_FAVORITES_STORAGE_KEY = "shitateya:actionsMacroFavorites:v1";

export type ActionMacroEditResult =
  | { readonly ok: true; readonly macro: RecordedActionMacro; readonly messageJa: string }
  | {
      readonly ok: false;
      readonly reason: "builtin_protected" | "empty_name";
      readonly messageJa: string;
    };

export function loadActionMacroFavorites(): string[] {
  if (typeof globalThis.localStorage === "undefined") {
    return [];
  }
  try {
    const raw = globalThis.localStorage.getItem(ACTION_MACRO_FAVORITES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item === "string") {
        const trimmed = item.trim();
        if (trimmed.length > 0 && !seen.has(trimmed)) {
          seen.add(trimmed);
          unique.push(trimmed);
        }
      }
    }
    return unique;
  } catch {
    return [];
  }
}

export function saveActionMacroFavorites(favoriteIds: readonly string[]): string[] {
  const unique = Array.from(new Set(favoriteIds.map((id) => id.trim()).filter(Boolean)));
  if (typeof globalThis.localStorage !== "undefined") {
    try {
      globalThis.localStorage.setItem(ACTION_MACRO_FAVORITES_STORAGE_KEY, JSON.stringify(unique));
    } catch {
      // Ignore storage access errors
    }
  }
  return unique;
}

export function toggleActionMacroFavorite(
  favoriteIds: readonly string[],
  macroId: string,
): string[] {
  const trimmed = macroId.trim();
  if (!trimmed) return [...favoriteIds];
  if (favoriteIds.includes(trimmed)) {
    return favoriteIds.filter((id) => id !== trimmed);
  }
  return [...favoriteIds, trimmed];
}

export function countActiveActionMacroFavorites(
  macros: readonly RecordedActionMacro[],
  favoriteIds: readonly string[],
): number {
  const existingIds = new Set(macros.map((macro) => macro.id));
  const seen = new Set<string>();
  let count = 0;
  for (const id of favoriteIds) {
    if (existingIds.has(id) && !seen.has(id)) {
      seen.add(id);
      count += 1;
    }
  }
  return count;
}

export function filterAndSortActionMacros(
  macros: readonly RecordedActionMacro[],
  options: {
    readonly category: "all" | MacroActionCategory;
    readonly query: string;
    readonly favoritesOnly: boolean;
    readonly favoriteIds: readonly string[];
  },
): RecordedActionMacro[] {
  const favoriteSet = new Set(options.favoriteIds);
  const needle = options.query.trim().toLowerCase();

  const matched = macros.filter((macro) => {
    if (options.category !== "all" && macro.category !== options.category) {
      return false;
    }
    if (options.favoritesOnly && !favoriteSet.has(macro.id)) {
      return false;
    }
    if (needle.length > 0) {
      const haystacks = [macro.name, macro.description, ...macro.steps.map((s) => s.labelJa)];
      if (!haystacks.some((text) => text.toLowerCase().includes(needle))) {
        return false;
      }
    }
    return true;
  });

  const pinned: RecordedActionMacro[] = [];
  const rest: RecordedActionMacro[] = [];
  for (const macro of matched) {
    if (favoriteSet.has(macro.id)) {
      pinned.push(macro);
    } else {
      rest.push(macro);
    }
  }
  return [...pinned, ...rest];
}

export function updateCustomActionMacroMeta(
  macro: RecordedActionMacro,
  nextName: string,
  nextDescription: string,
): ActionMacroEditResult {
  if (macro.builtIn || isBuiltInActionMacroId(macro.id)) {
    return {
      ok: false,
      reason: "builtin_protected",
      messageJa: "定番アクションは編集できません。複製してから変更してください。",
    };
  }
  const trimmedName = nextName.trim();
  if (trimmedName.length === 0) {
    return {
      ok: false,
      reason: "empty_name",
      messageJa: "アクション名を入力してください。",
    };
  }
  const trimmedDesc = nextDescription.trim();
  return {
    ok: true,
    macro: {
      ...cloneActionMacro(macro),
      name: trimmedName,
      description: trimmedDesc.length > 0 ? trimmedDesc : macro.description,
    },
    messageJa: `独自アクション「${trimmedName}」を更新しました。`,
  };
}

export function appendStepToCustomActionMacro(
  macro: RecordedActionMacro,
  stepInput: RecordableMacroStepInput,
): ActionMacroEditResult {
  if (macro.builtIn || isBuiltInActionMacroId(macro.id)) {
    return {
      ok: false,
      reason: "builtin_protected",
      messageJa: "定番アクションには手順を追加できません。複製してから編集してください。",
    };
  }
  const existingIds = new Set(macro.steps.map((s) => s.id));
  let newId = stepInput.id?.trim() || generateUniqueId("step");
  while (existingIds.has(newId)) {
    newId = generateUniqueId("step");
  }
  const newStep: MacroActionStep = {
    id: newId,
    kind: stepInput.kind,
    labelJa: stepInput.labelJa.trim() || formatMacroStepKindLabelJa(stepInput.kind),
    enabled: stepInput.enabled ?? true,
    params: { ...stepInput.params },
  };
  const cloned = cloneActionMacro(macro);
  return {
    ok: true,
    macro: {
      ...cloned,
      steps: [...cloned.steps, newStep],
    },
    messageJa: `「${cloned.name}」に手順「${newStep.labelJa}」を追加しました。`,
  };
}

/**
 * Live Recorder Session (both class and pure helpers)
 */
export type RecordableMacroStepInput = Omit<MacroActionStep, "id" | "enabled"> &
  Partial<Pick<MacroActionStep, "id" | "enabled">>;

export function createIdleRecorderState(): ActionRecorderSessionState {
  return {
    active: false,
    name: "",
    category: "both",
    description: "",
    startedAt: null,
    steps: [],
  };
}

export class ActionRecorderSession {
  private state: ActionRecorderSessionState = createIdleRecorderState();

  getState(): ActionRecorderSessionState {
    return {
      ...this.state,
      steps: this.state.steps.map(cloneMacroActionStep),
    };
  }

  startRecording(
    name: string,
    category: MacroActionCategory = "both",
    description = "",
  ): ActionRecorderSessionState {
    const trimmedName = name.trim() || "マイアクション";
    this.state = {
      active: true,
      name: trimmedName,
      category: VALID_CATEGORIES.has(category) ? category : "both",
      description: description.trim(),
      startedAt: new Date().toISOString(),
      steps: [],
    };
    return this.getState();
  }

  recordStep(stepInput: RecordableMacroStepInput): MacroActionStep | null {
    if (!this.state.active) {
      return null;
    }
    const step: MacroActionStep = {
      id: stepInput.id?.trim() || generateUniqueId("rec_step"),
      kind: stepInput.kind,
      labelJa: stepInput.labelJa.trim() || formatMacroStepKindLabelJa(stepInput.kind),
      enabled: stepInput.enabled ?? true,
      params: { ...stepInput.params },
    };
    this.state = {
      ...this.state,
      steps: [...this.state.steps, step],
    };
    return cloneMacroActionStep(step);
  }

  stopRecording(): RecordedActionMacro | null {
    if (!this.state.active) {
      return null;
    }
    const recordedSteps = this.state.steps.map(cloneMacroActionStep);
    const macroName = this.state.name.trim() || "マイアクション";
    const category = this.state.category;
    const description =
      this.state.description.trim() ||
      `${recordedSteps.length}件の操作手順を記録した独自アクション`;
    const createdAt = this.state.startedAt ?? new Date().toISOString();

    this.state = createIdleRecorderState();

    if (recordedSteps.length === 0) {
      return null;
    }

    const savedMacro: RecordedActionMacro = {
      id: generateUniqueId("custom_action"),
      name: macroName,
      category,
      description,
      builtIn: false,
      createdAt,
      steps: recordedSteps,
    };

    upsertCustomActionMacro(savedMacro);
    return cloneActionMacro(savedMacro);
  }

  cancelRecording(): void {
    this.state = createIdleRecorderState();
  }
}

/**
 * Sequential Batch Runner
 */
export async function runActionMacroSequential(
  macro: RecordedActionMacro,
  executor: ActionMacroStepExecutor,
): Promise<ActionMacroExecutionSummary> {
  const stepResults: MacroStepExecutionResult[] = [];
  let appliedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (let index = 0; index < macro.steps.length; index += 1) {
    const step = macro.steps[index];
    if (!step.enabled) {
      skippedCount += 1;
      stepResults.push({
        stepId: step.id,
        kind: step.kind,
        labelJa: step.labelJa,
        status: "skipped",
        messageJa: "手順が無効のためスキップしました",
      });
      continue;
    }

    try {
      const outcome = await executor(cloneMacroActionStep(step), index, macro);
      if (outcome === false) {
        skippedCount += 1;
        stepResults.push({
          stepId: step.id,
          kind: step.kind,
          labelJa: step.labelJa,
          status: "skipped",
        });
      } else if (outcome && typeof outcome === "object" && outcome.status === "skipped") {
        skippedCount += 1;
        stepResults.push({
          stepId: step.id,
          kind: step.kind,
          labelJa: step.labelJa,
          status: "skipped",
          messageJa: outcome.messageJa,
        });
      } else if (outcome && typeof outcome === "object" && outcome.status === "failed") {
        failedCount += 1;
        stepResults.push({
          stepId: step.id,
          kind: step.kind,
          labelJa: step.labelJa,
          status: "failed",
          messageJa: outcome.messageJa ?? "手順の適用に失敗しました",
        });
      } else {
        appliedCount += 1;
        stepResults.push({
          stepId: step.id,
          kind: step.kind,
          labelJa: step.labelJa,
          status: "applied",
          messageJa: outcome && typeof outcome === "object" ? outcome.messageJa : undefined,
        });
      }
    } catch (err) {
      failedCount += 1;
      stepResults.push({
        stepId: step.id,
        kind: step.kind,
        labelJa: step.labelJa,
        status: "failed",
        messageJa: err instanceof Error ? err.message : "手順の実行中にエラーが発生しました",
      });
    }
  }

  const summaryJa =
    failedCount > 0
      ? `「${macro.name}」を実行しました（適用 ${appliedCount}件 / スキップ ${skippedCount}件 / 失敗 ${failedCount}件）`
      : `「${macro.name}」を実行しました（適用 ${appliedCount}件 / スキップ ${skippedCount}件）`;

  return {
    macroId: macro.id,
    macroName: macro.name,
    appliedCount,
    skippedCount,
    failedCount,
    stepResults,
    summaryJa,
  };
}

/**
 * JSON Export / Import Share
 */
export function serializeActionMacrosJson(macros: readonly RecordedActionMacro[]): string {
  const payload = {
    schema: ACTION_MACROS_JSON_SCHEMA,
    exportedAt: new Date().toISOString(),
    macros: macros.map((macro) => ({
      ...cloneActionMacro(macro),
      builtIn: false,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseActionMacrosJson(raw: string): ActionMacrosJsonParseResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      errorJa: "読み込む共有データを入力してください。",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      errorJa: "共有データの形式が正しくありません。JSON 構文を確認してください。",
    };
  }

  let rawList: unknown[];
  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.macros)) {
      rawList = obj.macros;
    } else if (typeof obj.name === "string" && Array.isArray(obj.steps)) {
      rawList = [obj];
    } else {
      return {
        ok: false,
        errorJa: "アクション一覧のデータ構造が正しくありません。",
      };
    }
  } else {
    return {
      ok: false,
      errorJa: "アクション一覧のデータ構造が正しくありません。",
    };
  }

  if (rawList.length === 0) {
    return {
      ok: false,
      errorJa: "読み込めるアクションが含まれていません。",
    };
  }

  const macros: RecordedActionMacro[] = [];
  for (const item of rawList) {
    const normalized = normalizeActionMacro(item, true);
    if (!normalized) {
      return {
        ok: false,
        errorJa: "アクションの名前・対象・手順データに不正な項目が含まれています。",
      };
    }
    macros.push(normalized);
  }

  return { ok: true, macros };
}
