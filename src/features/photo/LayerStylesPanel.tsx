import {
  BookmarkPlus,
  ClipboardCopy,
  ClipboardPaste,
  Download,
  Eye,
  EyeOff,
  Maximize2,
  RotateCcw,
  Sparkles,
  Star,
  Sun,
  Trash2,
  Upload,
} from "lucide-react";
import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent, normalizeNumericDraftText } from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import { InspectorSlider } from "../inspector/InspectorSlider";
import {
  applyLayerStylePreset,
  cloneLayerStyleConfig,
  countEnabledLayerStyles,
  createDefaultLayerStyleConfig,
  hasActiveLayerStyles,
  isMatchingLayerStylePreset,
  LAYER_BEVEL_STYLES,
  LAYER_STROKE_POSITIONS,
  LAYER_STYLE_BLEND_MODES,
  LAYER_STYLE_CATALOG,
  LAYER_STYLE_PRESETS,
  type LayerBevelStyle,
  type LayerStrokePosition,
  type LayerStyleBlendMode,
  type LayerStyleConfig,
  type LayerStyleKey,
  type LayerStylePresetId,
  serializeLayerStyleCssPreview,
  toggleLayerStyleEffect,
  toggleLayerStyleMaster,
  updateLayerStyleEffect,
} from "./layerStylesEngine";
import {
  ALL_LAYER_STYLE_KEYS,
  applyGlobalLight,
  type CustomLayerStylePreset,
  countActiveFavoriteLayerStyles,
  deleteCustomLayerStyle,
  exportCustomLayerStylesJson,
  importCustomLayerStylesJson,
  loadCustomLayerStyles,
  loadFavoriteLayerStyleIds,
  MAX_SCALE_EFFECTS_PCT,
  MIN_SCALE_EFFECTS_PCT,
  pasteLayerStyleSelective,
  persistCustomLayerStyles,
  saveCustomLayerStyle,
  scaleLayerStyles,
  toggleFavoriteLayerStyleId,
} from "./layerStylesPresetStore";

const SELECTIVE_LABELS: Record<LayerStyleKey, string> = {
  dropShadow: "影",
  stroke: "縁取り",
  outerGlow: "光彩",
  colorOverlay: "色重ね",
  gradientOverlay: "グラデ",
  bevelEmboss: "立体感",
};

export interface LayerStylesPanelProps {
  config: LayerStyleConfig;
  copiedStyle?: LayerStyleConfig | null;
  layerName?: string;
  disabled?: boolean;
  /** Optional initial active style tab in the editor (useful for inspection & testing). */
  defaultActiveStyle?: LayerStyleKey;
  onChange: (next: LayerStyleConfig) => void;
  onCopyStyle?: (style: LayerStyleConfig) => void;
  onPasteStyle?: () => void;
  onReset?: () => void;
  storage?: Storage | null;
}

interface ColorRowProps {
  label: string;
  value: string;
  testId: string;
  disabled?: boolean;
  onChange: (hex: string) => void;
}

const STRICT_LAYER_STYLE_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

/** Normalizes full-width digits/signs/decimal point and strictly rejects partial/exponent/empty strings. */
export function parseStrictLayerStyleNumber(raw: string): number | null {
  const normalized = normalizeNumericDraftText(raw);
  if (!normalized || !STRICT_LAYER_STYLE_NUMBER_RE.test(normalized)) return null;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return null;
  return Object.is(parsed, -0) ? 0 : parsed;
}

/** Normalizes `#rgb` / `#rrggbb` to lowercase 6-digit `#rrggbb` required by native color inputs. */
export function normalizeStyleColorHex(raw: string, fallback = "#000000"): string {
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

function hexRelativeLuminance(hex: string): number {
  const safe = normalizeStyleColorHex(hex, "#d4d4d8");
  const r = Number.parseInt(safe.slice(1, 3), 16) / 255;
  const g = Number.parseInt(safe.slice(3, 5), 16) / 255;
  const b = Number.parseInt(safe.slice(5, 7), 16) / 255;
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** Picks readable preview text ink accounting for color overlay, gradient overlay midpoint, and opacity. */
export function resolveLayerStylePreviewInk(config: LayerStyleConfig): "#141518" | "#f8fafc" {
  const baseLum = hexRelativeLuminance("#e5e7eb");
  if (!config.enabled) return "#141518";
  if (config.gradientOverlay.enabled) {
    const lumStart = hexRelativeLuminance(config.gradientOverlay.startHex);
    const lumEnd = hexRelativeLuminance(config.gradientOverlay.endHex);
    const alpha = Math.max(0, Math.min(1, config.gradientOverlay.opacity));
    const effectiveLum = ((lumStart + lumEnd) / 2) * alpha + baseLum * (1 - alpha);
    return effectiveLum < 0.34 ? "#f8fafc" : "#141518";
  }
  if (config.colorOverlay.enabled) {
    const lum = hexRelativeLuminance(config.colorOverlay.colorHex);
    const alpha = Math.max(0, Math.min(1, config.colorOverlay.opacity));
    const effectiveLum = lum * alpha + baseLum * (1 - alpha);
    return effectiveLum < 0.34 ? "#f8fafc" : "#141518";
  }
  return "#141518";
}

function StyleColorRow({ label, value, testId, disabled = false, onChange }: ColorRowProps) {
  const safeHex = normalizeStyleColorHex(value, "#000000");
  return (
    <div className="flex items-center justify-between gap-2 py-0.5 text-[11px]">
      <span className="truncate text-[var(--text-secondary)]">{label}</span>
      <label className="flex items-center gap-1.5">
        <input
          type="color"
          data-testid={testId}
          aria-label={label}
          disabled={disabled}
          value={safeHex}
          onChange={(e) => onChange(normalizeStyleColorHex(e.target.value, safeHex))}
          className="h-5 w-7 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        />
        <span className="w-[54px] text-right font-mono text-[10px] uppercase text-[var(--text-primary)] tabular-nums">
          {safeHex}
        </span>
      </label>
    </div>
  );
}

interface SegmentedRowProps<T extends string> {
  label: string;
  value: T;
  options: readonly { readonly id: T; readonly label: string }[];
  dataAttrPrefix: string;
  disabled?: boolean;
  onChange: (next: T) => void;
}

function SegmentedOptionRow<T extends string>({
  label,
  value,
  options,
  dataAttrPrefix,
  disabled = false,
  onChange,
}: SegmentedRowProps<T>) {
  return (
    <div className="space-y-1 py-0.5">
      <div className="text-[11px] text-[var(--text-secondary)]">{label}</div>
      <div
        className="grid gap-1"
        style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      >
        {options.map((option) => {
          const selected = option.id === value;
          return (
            <button
              key={option.id}
              type="button"
              disabled={disabled}
              data-testid={`${dataAttrPrefix}-${option.id}`}
              aria-pressed={selected}
              onClick={() => onChange(option.id)}
              className={`h-[22px] rounded-[2px] border px-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                selected
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Classic Photoshop Layer Styles (`fx`) Studio Panel.
 * Dark neutral studio layout with master fx toggle, presets, Copy/Paste/Reset,
 * 6-style checklist, per-style parameter editor, and live miniature preview badge.
 */
export function LayerStylesPanel({
  config,
  copiedStyle = null,
  layerName,
  disabled = false,
  defaultActiveStyle = "dropShadow",
  onChange,
  onCopyStyle,
  onPasteStyle,
  onReset,
  storage,
}: LayerStylesPanelProps) {
  const [activeStyle, setActiveStyle] = useState<LayerStyleKey>(defaultActiveStyle);
  const [customPresets, setCustomPresets] = useState<CustomLayerStylePreset[]>(() =>
    loadCustomLayerStyles(storage),
  );
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() =>
    loadFavoriteLayerStyleIds(storage),
  );
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [customName, setCustomName] = useState("");
  const [localCopied, setLocalCopied] = useState<LayerStyleConfig | null>(null);
  const [pasteKeys, setPasteKeys] = useState<LayerStyleKey[]>(["dropShadow"]);
  const [globalLightLinked, setGlobalLightLinked] = useState(true);
  const [globalAngle, setGlobalAngle] = useState(String(config.dropShadow.angleDeg));
  const [globalAltitude, setGlobalAltitude] = useState("30");
  const [scalePctInput, setScalePctInput] = useState("150");
  const [jsonText, setJsonText] = useState("");
  const [duplicateMode, setDuplicateMode] = useState<"rename" | "skip">("rename");
  const [opNotice, setOpNotice] = useState<{ tone: "ok" | "error"; message: string } | null>(null);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const copyReqSeqRef = useRef(0);
  const fileReadSeqRef = useRef(0);
  const focusedEscapeCleanupRef = useRef<(() => void) | null>(null);
  const suppressNextBlurFieldRef = useRef<"angle" | "altitude" | "scale" | null>(null);
  const committedAngleRef = useRef(String(config.dropShadow.angleDeg));
  const committedAltitudeRef = useRef("30");
  const committedScaleRef = useRef("150");
  const prevLayerNameRef = useRef(layerName);
  const prevDisabledRef = useRef(disabled);
  const layerNameRef = useRef(layerName);
  const disabledRef = useRef(disabled);
  const customPresetsRef = useRef(customPresets);
  const duplicateModeRef = useRef(duplicateMode);
  layerNameRef.current = layerName;
  disabledRef.current = disabled;
  customPresetsRef.current = customPresets;
  duplicateModeRef.current = duplicateMode;

  const releaseFocusedEscape = useCallback(() => {
    const cleanup = focusedEscapeCleanupRef.current;
    focusedEscapeCleanupRef.current = null;
    cleanup?.();
  }, []);

  const bindNumericInputFocus = useCallback(
    (
      event: React.FocusEvent<HTMLInputElement>,
      field: "angle" | "altitude" | "scale",
      onRevert: () => void,
    ) => {
      releaseFocusedEscape();
      suppressNextBlurFieldRef.current = null;
      const inputEl = event.currentTarget;
      let active = true;
      const unregister = registerModalEscapeHandler(() => {
        if (!active) return;
        active = false;
        focusedEscapeCleanupRef.current = null;
        suppressNextBlurFieldRef.current = field;
        unregister();
        onRevert();
        inputEl?.blur?.();
      });
      focusedEscapeCleanupRef.current = () => {
        if (!active) return;
        active = false;
        unregister();
      };
    },
    [releaseFocusedEscape],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      copyReqSeqRef.current += 1;
      fileReadSeqRef.current += 1;
      releaseFocusedEscape();
    };
  }, [releaseFocusedEscape]);

  useEffect(() => {
    const layerChanged = prevLayerNameRef.current !== layerName;
    const becameDisabled = !prevDisabledRef.current && disabled;
    prevLayerNameRef.current = layerName;
    prevDisabledRef.current = disabled;
    if (layerChanged || becameDisabled) {
      copyReqSeqRef.current += 1;
      fileReadSeqRef.current += 1;
      releaseFocusedEscape();
      suppressNextBlurFieldRef.current = null;
      setOpNotice(null);
      const nextAngle = String(config.dropShadow.angleDeg);
      committedAngleRef.current = nextAngle;
      setGlobalAngle(nextAngle);
      setGlobalAltitude(committedAltitudeRef.current);
      setScalePctInput(committedScaleRef.current);
    }
  }, [config.dropShadow.angleDeg, disabled, layerName, releaseFocusedEscape]);

  const effectiveCopied = copiedStyle ?? localCopied;
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const activeFavoriteCount = useMemo(
    () => countActiveFavoriteLayerStyles(customPresets, favoriteIds),
    [customPresets, favoriteIds],
  );
  const sortedBuiltins = useMemo(() => {
    const list = favoriteOnly
      ? LAYER_STYLE_PRESETS.filter((p) => favoriteSet.has(p.id))
      : LAYER_STYLE_PRESETS;
    return [
      ...list.filter((p) => favoriteSet.has(p.id)),
      ...list.filter((p) => !favoriteSet.has(p.id)),
    ];
  }, [favoriteOnly, favoriteSet]);
  const sortedCustoms = useMemo(() => {
    const list = favoriteOnly ? customPresets.filter((p) => favoriteSet.has(p.id)) : customPresets;
    return [
      ...list.filter((p) => favoriteSet.has(p.id)),
      ...list.filter((p) => !favoriteSet.has(p.id)),
    ];
  }, [customPresets, favoriteOnly, favoriteSet]);

  const enabledCount = countEnabledLayerStyles(config);
  const fxActive = hasActiveLayerStyles(config);
  const preview = serializeLayerStyleCssPreview(config);
  const previewInk = resolveLayerStylePreviewInk(config);
  const activeMeta =
    LAYER_STYLE_CATALOG.find((item) => item.key === activeStyle) ?? LAYER_STYLE_CATALOG[0];

  const handleToggleMaster = () => {
    if (disabled) return;
    onChange(toggleLayerStyleMaster(config));
  };

  const handlePresetClick = (presetId: LayerStylePresetId) => {
    if (disabled) return;
    const nextConfig = applyLayerStylePreset(presetId);
    onChange(nextConfig);
    const firstEnabled = LAYER_STYLE_CATALOG.find((item) => nextConfig[item.key].enabled);
    if (firstEnabled) {
      setActiveStyle(firstEnabled.key);
    }
  };

  const handleCopy = () => {
    if (disabled) return;
    const cloned = cloneLayerStyleConfig(config);
    setLocalCopied(cloned);
    onCopyStyle?.(cloned);
    setOpNotice({ tone: "ok", message: "現在のスタイルをコピーしました。" });
  };

  const handlePaste = () => {
    if (disabled || !effectiveCopied) return;
    if (onPasteStyle && copiedStyle) {
      onPasteStyle();
      return;
    }
    onChange(cloneLayerStyleConfig(effectiveCopied));
  };

  const handleSelectivePaste = () => {
    if (disabled) return;
    const res = pasteLayerStyleSelective(config, effectiveCopied, pasteKeys);
    if (!res.ok) {
      setOpNotice({ tone: "error", message: res.error ?? "貼り付けできませんでした。" });
      return;
    }
    onChange(res.config);
    setOpNotice({
      tone: "ok",
      message: `選択した ${res.appliedCount} 項目だけを貼り付けました。`,
    });
  };

  const handleTogglePasteKey = (key: LayerStyleKey) => {
    setPasteKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const handleSaveCustom = () => {
    if (disabled) return;
    const res = saveCustomLayerStyle(customName, config, customPresets, storage);
    if (!res.ok || !res.presets || !res.preset) {
      setOpNotice({ tone: "error", message: res.error ?? "保存できませんでした。" });
      return;
    }
    setCustomPresets(res.presets);
    setCustomName("");
    setOpNotice({ tone: "ok", message: `「${res.preset.name}」を保存しました。` });
  };

  const handleDeleteCustom = (id: string, name: string) => {
    if (disabled) return;
    const res = deleteCustomLayerStyle(id, customPresets, storage);
    if (!res.ok) {
      setOpNotice({ tone: "error", message: res.error ?? "削除できませんでした。" });
      return;
    }
    setCustomPresets(res.presets);
    setOpNotice({ tone: "ok", message: `「${name}」を削除しました。` });
  };

  const handleToggleFavorite = (id: string) => {
    if (disabled) return;
    const next = toggleFavoriteLayerStyleId(id, favoriteIds, storage);
    setFavoriteIds(next);
  };

  const handleApplyGlobalLight = () => {
    if (disabled) return;
    const parsedAngle = parseStrictLayerStyleNumber(globalAngle);
    if (parsedAngle === null) {
      setOpNotice({
        tone: "error",
        message: "光源角度は有効な数値（-180〜180）で入力してください。",
      });
      return;
    }
    const parsedAltitude = parseStrictLayerStyleNumber(globalAltitude);
    if (parsedAltitude === null) {
      setOpNotice({
        tone: "error",
        message: "光源高度は有効な数値（0〜90）で入力してください。",
      });
      return;
    }
    const res = applyGlobalLight(config, parsedAngle, parsedAltitude, globalLightLinked);
    const angleStr = String(res.angleDeg);
    const altitudeStr = String(res.altitudeDeg);
    committedAngleRef.current = angleStr;
    committedAltitudeRef.current = altitudeStr;
    setGlobalAngle(angleStr);
    setGlobalAltitude(altitudeStr);
    if (globalLightLinked) {
      onChange(res.config);
      setOpNotice({
        tone: "ok",
        message: `光源を角度 ${res.angleDeg}°・高度 ${res.altitudeDeg}° に統一しました。`,
      });
    } else {
      setOpNotice({ tone: "ok", message: "光源連動がオフのため個別角度を保持しました。" });
    }
  };

  const handleScaleEffects = (rawPct?: number) => {
    if (disabled) return;
    let pct: number;
    if (rawPct !== undefined) {
      pct = rawPct;
    } else {
      const parsed = parseStrictLayerStyleNumber(scalePctInput);
      if (parsed === null) {
        setOpNotice({
          tone: "error",
          message: `拡大縮小倍率は有効な数値（${MIN_SCALE_EFFECTS_PCT}〜${MAX_SCALE_EFFECTS_PCT}%）で入力してください。`,
        });
        return;
      }
      pct = parsed;
    }
    const res = scaleLayerStyles(config, pct);
    const pctStr = String(Math.round(res.scalePct));
    committedScaleRef.current = pctStr;
    setScalePctInput(pctStr);
    onChange(res.config);
    setOpNotice({
      tone: "ok",
      message:
        res.scaledCount > 0
          ? `有効な ${res.scaledCount} 項目を ${Math.round(res.scalePct)}% に拡大縮小しました。`
          : "拡大縮小できる有効な項目がありません。",
    });
  };

  const handleExportJson = () => {
    if (disabled) return;
    const res = exportCustomLayerStylesJson(customPresets);
    if (!res.ok || !res.json) {
      setOpNotice({ tone: "error", message: res.error ?? "書き出せませんでした。" });
      return;
    }
    setJsonText(res.json);
    setOpNotice({ tone: "ok", message: `自作スタイル ${res.count} 件を JSON に書き出しました。` });
  };

  const handleCopyJson = async () => {
    if (disabled) return;
    const source = jsonText.trim() || exportCustomLayerStylesJson(customPresets).json || "";
    if (!source) {
      setOpNotice({ tone: "error", message: "コピーする自作スタイルがありません。" });
      return;
    }
    setJsonText(source);
    const reqId = copyReqSeqRef.current + 1;
    copyReqSeqRef.current = reqId;
    const targetLayer = layerNameRef.current;
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      setOpNotice({
        tone: "error",
        message:
          "この環境ではクリップボードコピーを利用できません。下の入力欄から手動でコピーしてください。",
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(source);
      if (
        !mountedRef.current ||
        copyReqSeqRef.current !== reqId ||
        disabledRef.current ||
        layerNameRef.current !== targetLayer
      ) {
        return;
      }
      setOpNotice({ tone: "ok", message: "JSON をクリップボードへコピーしました。" });
    } catch {
      if (
        !mountedRef.current ||
        copyReqSeqRef.current !== reqId ||
        disabledRef.current ||
        layerNameRef.current !== targetLayer
      ) {
        return;
      }
      setOpNotice({
        tone: "error",
        message: "クリップボードへのコピーに失敗しました。下の入力欄から手動でコピーしてください。",
      });
    }
  };

  const handleDownloadJson = () => {
    if (disabled) return;
    const res = exportCustomLayerStylesJson(customPresets);
    if (!res.ok || !res.json) {
      setOpNotice({ tone: "error", message: res.error ?? "保存できませんでした。" });
      return;
    }
    setJsonText(res.json);
    try {
      if (
        typeof document === "undefined" ||
        typeof Blob === "undefined" ||
        typeof URL.createObjectURL !== "function"
      ) {
        setOpNotice({
          tone: "error",
          message:
            "この環境ではファイル保存を実行できません。下の入力欄から JSON をコピーしてください。",
        });
        return;
      }
      const blob = new Blob([res.json], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "layer-styles-pack.json";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setOpNotice({
        tone: "ok",
        message: `layer-styles-pack.json（${res.count} 件）を保存しました。`,
      });
    } catch {
      setOpNotice({
        tone: "error",
        message: "ファイルの保存に失敗しました。下の入力欄から JSON をコピーしてください。",
      });
    }
  };

  const applyImportJson = (raw: string) => {
    if (disabledRef.current) return;
    const currentCustoms = customPresetsRef.current;
    const res = importCustomLayerStylesJson(raw, currentCustoms, duplicateModeRef.current);
    if (!res.ok) {
      setOpNotice({ tone: "error", message: res.error ?? "読み込めませんでした。" });
      return;
    }
    const next = [...res.imported, ...currentCustoms];
    persistCustomLayerStyles(next, storage);
    setCustomPresets(next);
    const notes = [`${res.imported.length} 件を読み込みました`];
    if (res.renamedCount > 0) notes.push(`別名追加 ${res.renamedCount} 件`);
    if (res.skippedDuplicate > 0) notes.push(`重複スキップ ${res.skippedDuplicate} 件`);
    if (res.skippedInvalid > 0) notes.push(`不正スキップ ${res.skippedInvalid} 件`);
    setOpNotice({ tone: "ok", message: `${notes.join(" / ")}。` });
  };

  const handleJsonFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const file = inputEl.files?.[0];
    inputEl.value = "";
    if (disabled || !file) return;
    const readId = fileReadSeqRef.current + 1;
    fileReadSeqRef.current = readId;
    const reader = new FileReader();
    const isStale = () =>
      !mountedRef.current || fileReadSeqRef.current !== readId || disabledRef.current;
    reader.onload = () => {
      if (isStale()) return;
      const content = typeof reader.result === "string" ? reader.result : "";
      setJsonText(content);
      applyImportJson(content);
    };
    reader.onerror = () => {
      if (isStale()) return;
      setOpNotice({
        tone: "error",
        message: "選択したファイルの読み込みに失敗しました。ファイル内容と権限を確認してください。",
      });
    };
    reader.onabort = () => {
      if (isStale()) return;
      setOpNotice({
        tone: "error",
        message: "ファイルの読み込みが中断されました。",
      });
    };
    try {
      reader.readAsText(file);
    } catch {
      if (!isStale()) {
        setOpNotice({
          tone: "error",
          message: "選択したファイルを読み込めませんでした。",
        });
      }
    }
  };

  const handleReset = () => {
    if (disabled) return;
    if (onReset) {
      onReset();
      return;
    }
    onChange(createDefaultLayerStyleConfig());
  };

  const handleToggleSubStyle = (key: LayerStyleKey) => {
    if (disabled) return;
    const willEnable = !config[key].enabled;
    onChange(toggleLayerStyleEffect(config, key, willEnable));
    if (willEnable) {
      setActiveStyle(key);
    }
  };

  const editorControlsDisabled = disabled || !config.enabled || !config[activeStyle].enabled;

  return (
    <section
      data-testid="layer-styles-panel"
      aria-label="レイヤースタイル"
      className="space-y-2 px-2.5 py-2 text-[var(--text-primary)]"
    >
      {/* Header Bar: fx Badge + Title + Active Count + Master Toggle */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex h-4 min-w-[20px] shrink-0 items-center justify-center rounded-[2px] border px-1 font-serif text-[10px] font-bold italic ${
              fxActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            fx
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold leading-tight">
              <span className="truncate">レイヤースタイル</span>
              <span
                data-testid="layer-styles-count"
                className="rounded-[2px] bg-[var(--bg-panel)] px-1 py-0 font-mono text-[10px] text-[var(--text-secondary)] tabular-nums"
              >
                {enabledCount}/{LAYER_STYLE_CATALOG.length}
              </span>
            </div>
            {layerName && (
              <div className="truncate text-[10px] text-[var(--text-muted)]">{layerName}</div>
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={disabled}
          data-testid="layer-styles-master-toggle"
          aria-pressed={config.enabled}
          aria-label="レイヤースタイル全体有効切替"
          title={config.enabled ? "全レイヤースタイルを一時無効化" : "レイヤースタイルを有効化"}
          onClick={handleToggleMaster}
          className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.enabled
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
          }`}
        >
          {config.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
          <span>{config.enabled ? "fx 有効" : "fx 無効"}</span>
        </button>
      </div>

      {/* Action Bar: Copy Style / Paste Style / Reset */}
      <div className="grid grid-cols-3 gap-1">
        <button
          type="button"
          disabled={disabled}
          data-testid="layer-styles-copy-button"
          onClick={handleCopy}
          title="このレイヤーのスタイルをクリップボードへコピー"
          className="flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <ClipboardCopy className="h-3 w-3 shrink-0" />
          <span className="truncate">コピー</span>
        </button>
        <button
          type="button"
          disabled={disabled || !effectiveCopied}
          data-testid="layer-styles-paste-button"
          onClick={handlePaste}
          title={
            effectiveCopied
              ? "コピー済みのレイヤースタイルを適用"
              : "先に別レイヤーでスタイルをコピーしてください"
          }
          className="flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <ClipboardPaste className="h-3 w-3 shrink-0" />
          <span className="truncate">貼付</span>
        </button>
        <button
          type="button"
          disabled={disabled}
          data-testid="layer-styles-reset-button"
          onClick={handleReset}
          title="全レイヤースタイルを初期状態へリセット"
          className="flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-3 w-3 shrink-0" />
          <span className="truncate">リセット</span>
        </button>
      </div>

      {/* Selective Paste Controls */}
      <div
        data-testid="layer-styles-selective-paste"
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="flex flex-wrap items-center gap-1">
          {ALL_LAYER_STYLE_KEYS.map((key) => {
            const checked = pasteKeys.includes(key);
            return (
              <button
                key={key}
                type="button"
                disabled={disabled}
                data-testid={`layer-styles-paste-key-${key}`}
                aria-pressed={checked}
                onClick={() => handleTogglePasteKey(key)}
                className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  checked
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {SELECTIVE_LABELS[key]}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          disabled={disabled || !effectiveCopied || pasteKeys.length === 0}
          data-testid="layer-styles-selective-paste-btn"
          onClick={handleSelectivePaste}
          className="flex h-[22px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <ClipboardPaste className="h-3 w-3 shrink-0" />
          <span>選択項目のみ貼付（{pasteKeys.length} 項目）</span>
        </button>
      </div>

      {opNotice && (
        <div
          role={opNotice.tone === "error" ? "alert" : "status"}
          data-testid="layer-styles-op-notice"
          className={`rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${
            opNotice.tone === "error"
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--status-ok)]"
          }`}
        >
          {opNotice.message}
        </div>
      )}

      {/* Live Miniature Preview Badge */}
      <div
        data-testid="layer-styles-preview-badge"
        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2"
      >
        <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <span>ライブ fx プレビュー</span>
          <span className="truncate font-mono">
            {!config.enabled
              ? "バイパス中"
              : preview.activeLabels.length > 0
                ? preview.activeLabels.join(" + ")
                : "スタイル未適用"}
          </span>
        </div>
        <div
          className="flex h-[54px] items-center justify-center overflow-hidden rounded-[2px] border border-[var(--border-subtle)]"
          style={{
            backgroundImage:
              "linear-gradient(45deg, var(--checker-a) 25%, transparent 25%), linear-gradient(-45deg, var(--checker-a) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--checker-a) 75%), linear-gradient(-45deg, transparent 75%, var(--checker-a) 75%)",
            backgroundSize: "12px 12px",
            backgroundPosition: "0 0, 0 6px, 6px -6px, -6px 0",
            backgroundColor: "var(--checker-b)",
          }}
        >
          <div
            data-testid="layer-styles-preview-sample"
            style={{
              filter: preview.filter,
              boxShadow: preview.boxShadow,
              backgroundColor:
                preview.backgroundImage === "none" ? preview.backgroundColor : "transparent",
              backgroundImage: preview.backgroundImage,
              color: previewInk,
            }}
            className="flex h-[30px] min-w-[96px] items-center justify-center rounded-[4px] px-3 text-[13px] font-extrabold tracking-wider"
          >
            <span style={{ textShadow: preview.textShadow }}>Aa 立体</span>
          </div>
        </div>
      </div>

      {/* Bypass Banner */}
      {!config.enabled && enabledCount > 0 && (
        <div
          data-testid="layer-styles-bypass-banner"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          レイヤースタイル全体を一時無効化しています（元画素を劣化なしで表示中）
        </div>
      )}

      {/* Pro Thumbnail / Title Preset Strip + Custom Styles & Favorites */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-1 text-[10px] font-medium text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1">
            <Sparkles className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>プロ用プリセット / 自作</span>
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="layer-styles-fav-filter-btn"
            aria-pressed={favoriteOnly}
            onClick={() => setFavoriteOnly((prev) => !prev)}
            className={`inline-flex items-center gap-0.5 rounded-[2px] border px-1.5 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              favoriteOnly
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Star className={`h-2.5 w-2.5 ${favoriteOnly ? "fill-current" : ""}`} />
            <span>お気に入り {activeFavoriteCount}</span>
          </button>
        </div>
        <div data-testid="layer-styles-custom-section" className="flex items-center gap-1">
          <input
            type="text"
            disabled={disabled}
            data-testid="layer-styles-custom-name"
            aria-label="自作スタイル名"
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            placeholder="自作スタイル名（例: 番組見出し）"
            className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          />
          <button
            type="button"
            disabled={disabled}
            data-testid="layer-styles-save-custom-btn"
            onClick={handleSaveCustom}
            className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <BookmarkPlus className="h-3 w-3 shrink-0" />
            <span>保存</span>
          </button>
        </div>
        <div data-testid="layer-styles-presets" className="grid grid-cols-1 gap-1">
          {sortedCustoms.map((custom) => {
            const isFav = favoriteSet.has(custom.id);
            return (
              <div
                key={custom.id}
                data-custom-layer-style={custom.name}
                className="flex items-center gap-1 rounded-[2px] border border-[var(--accent-focus)]/50 bg-[var(--bg-surface)] px-1.5 py-1"
              >
                <button
                  type="button"
                  disabled={disabled}
                  data-fav-layer-style={custom.id}
                  aria-pressed={isFav}
                  aria-label={`${custom.name} をお気に入り${isFav ? "解除" : "登録"}`}
                  onClick={() => handleToggleFavorite(custom.id)}
                  className={`shrink-0 rounded-[2px] p-0.5 disabled:cursor-not-allowed disabled:opacity-100 ${
                    isFav
                      ? "text-[var(--tone-amber-fg)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Star className={`h-3 w-3 ${isFav ? "fill-current" : ""}`} />
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    onChange(cloneLayerStyleConfig(custom.config));
                    setOpNotice({ tone: "ok", message: `「${custom.name}」を適用しました。` });
                  }}
                  className="flex min-w-0 flex-1 items-center justify-between gap-1 text-left text-[10px] font-medium text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-100"
                >
                  <span className="truncate">{custom.name}</span>
                  <span className="shrink-0 rounded-[2px] bg-[var(--accent-tint)] px-1 text-[10px] text-[var(--tone-blue-fg)]">
                    自作
                  </span>
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-delete-layer-style={custom.name}
                  aria-label={`${custom.name} を削除`}
                  onClick={() => handleDeleteCustom(custom.id, custom.name)}
                  className="shrink-0 rounded-[2px] p-0.5 text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:opacity-100"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            );
          })}
          {sortedBuiltins.map((preset) => {
            const isMatched = isMatchingLayerStylePreset(config, preset.id);
            const isFav = favoriteSet.has(preset.id);
            return (
              <div
                key={preset.id}
                className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-1 transition-colors ${
                  isMatched
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <button
                  type="button"
                  disabled={disabled}
                  data-fav-layer-style={preset.id}
                  aria-pressed={isFav}
                  aria-label={`${preset.label} をお気に入り${isFav ? "解除" : "登録"}`}
                  onClick={() => handleToggleFavorite(preset.id)}
                  className={`shrink-0 rounded-[2px] p-0.5 disabled:cursor-not-allowed disabled:opacity-100 ${
                    isFav
                      ? "text-[var(--tone-amber-fg)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Star className={`h-3 w-3 ${isFav ? "fill-current" : ""}`} />
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-layer-style-preset={preset.id}
                  aria-pressed={isMatched}
                  onClick={() => handlePresetClick(preset.id)}
                  title={preset.description}
                  className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <span className="truncate text-[10px] font-medium">{preset.label}</span>
                  <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                    {preset.englishLabel}
                  </span>
                </button>
              </div>
            );
          })}
          {favoriteOnly && sortedCustoms.length === 0 && sortedBuiltins.length === 0 && (
            <div className="rounded-[2px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]">
              お気に入り登録されたスタイルがありません。星印から登録できます。
            </div>
          )}
        </div>
      </div>

      {/* Classic 6-Style Checklist */}
      <div
        data-testid="layer-styles-checklist"
        className={`rounded-[2px] border p-1 transition-colors ${
          config.enabled
            ? "border-[var(--border-default)] bg-[var(--bg-panel)]"
            : "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
        }`}
      >
        <div
          className={`px-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wide ${
            config.enabled ? "text-[var(--text-muted)]" : "text-[var(--select-fg-disabled)]"
          }`}
        >
          スタイル一覧 (fx)
        </div>
        <div className="space-y-0.5">
          {LAYER_STYLE_CATALOG.map((item) => {
            const isChecked = config[item.key].enabled;
            const isSelected = activeStyle === item.key;

            return (
              <div
                key={item.key}
                data-layer-style-row={item.key}
                data-layer-style-enabled={isChecked ? "true" : "false"}
                className={`flex items-center gap-1.5 rounded-[2px] px-1.5 py-1 transition-colors ${
                  !config.enabled
                    ? isSelected
                      ? "bg-[var(--bg-active)] text-[var(--select-fg-disabled)]"
                      : "text-[var(--select-fg-disabled)] hover:bg-[var(--bg-hover)]"
                    : isSelected
                      ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                      : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                }`}
              >
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={isChecked}
                  data-layer-style-checkbox={item.key}
                  aria-label={`${item.label} を有効化`}
                  onChange={() => handleToggleSubStyle(item.key)}
                  className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
                />
                <button
                  type="button"
                  disabled={disabled}
                  data-layer-style-select={item.key}
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => setActiveStyle(item.key)}
                  className="flex min-w-0 flex-1 items-center justify-between gap-1 text-left disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <span
                    className={`truncate text-[11px] ${
                      !config.enabled
                        ? "text-[var(--select-fg-disabled)]"
                        : isChecked
                          ? "font-medium text-[var(--text-primary)]"
                          : ""
                    }`}
                  >
                    {item.label}
                  </span>
                  <span
                    className={`shrink-0 font-mono text-[10px] ${
                      config.enabled && !disabled
                        ? "text-[var(--text-muted)]"
                        : "text-[var(--select-fg-disabled)]"
                    }`}
                  >
                    {item.englishLabel}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Active Style Parameter Editor */}
      <div
        data-testid="layer-styles-editor"
        data-active-style={activeStyle}
        className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
          <div className="min-w-0">
            <div className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
              {activeMeta.label}
            </div>
            <div className="truncate text-[10px] text-[var(--text-muted)]">
              {activeMeta.summary}
            </div>
          </div>
          <span
            className={`shrink-0 rounded-[2px] px-1.5 py-0.5 text-[10px] font-semibold ${
              config[activeStyle].enabled && config.enabled
                ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {config[activeStyle].enabled ? "ON" : "OFF"}
          </span>
        </div>

        {activeStyle === "dropShadow" && (
          <div className="space-y-1">
            <StyleColorRow
              label="シャドウ色"
              value={config.dropShadow.colorHex}
              testId="drop-shadow-color"
              disabled={editorControlsDisabled}
              onChange={(colorHex) =>
                onChange(updateLayerStyleEffect(config, "dropShadow", { colorHex }))
              }
            />
            <InspectorSlider
              label="不透明度"
              value={Math.round(config.dropShadow.opacity * 100)}
              min={0}
              max={100}
              step={1}
              defaultValue={72}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(pct) =>
                onChange(updateLayerStyleEffect(config, "dropShadow", { opacity: pct / 100 }))
              }
            />
            <InspectorSlider
              label="角度"
              value={config.dropShadow.angleDeg}
              min={-180}
              max={180}
              step={1}
              defaultValue={135}
              precision={0}
              unit="°"
              bipolar
              disabled={editorControlsDisabled}
              onChange={(angleDeg) =>
                onChange(updateLayerStyleEffect(config, "dropShadow", { angleDeg }))
              }
            />
            <InspectorSlider
              label="距離"
              value={config.dropShadow.distancePx}
              min={0}
              max={64}
              step={1}
              defaultValue={6}
              precision={0}
              unit="px"
              disabled={editorControlsDisabled}
              onChange={(distancePx) =>
                onChange(updateLayerStyleEffect(config, "dropShadow", { distancePx }))
              }
            />
            <InspectorSlider
              label="スプレッド"
              value={config.dropShadow.spreadPct}
              min={0}
              max={100}
              step={1}
              defaultValue={12}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(spreadPct) =>
                onChange(updateLayerStyleEffect(config, "dropShadow", { spreadPct }))
              }
            />
            <InspectorSlider
              label="ぼかし"
              value={config.dropShadow.blurPx}
              min={0}
              max={64}
              step={1}
              defaultValue={10}
              precision={0}
              unit="px"
              disabled={editorControlsDisabled}
              onChange={(blurPx) =>
                onChange(updateLayerStyleEffect(config, "dropShadow", { blurPx }))
              }
            />
          </div>
        )}

        {activeStyle === "stroke" && (
          <div className="space-y-1">
            <StyleColorRow
              label="縁取り色"
              value={config.stroke.colorHex}
              testId="stroke-color"
              disabled={editorControlsDisabled}
              onChange={(colorHex) =>
                onChange(updateLayerStyleEffect(config, "stroke", { colorHex }))
              }
            />
            <SegmentedOptionRow<LayerStrokePosition>
              label="位置"
              value={config.stroke.position}
              options={LAYER_STROKE_POSITIONS}
              dataAttrPrefix="stroke-position"
              disabled={editorControlsDisabled}
              onChange={(position) =>
                onChange(updateLayerStyleEffect(config, "stroke", { position }))
              }
            />
            <InspectorSlider
              label="サイズ"
              value={config.stroke.sizePx}
              min={1}
              max={40}
              step={1}
              defaultValue={4}
              precision={0}
              unit="px"
              disabled={editorControlsDisabled}
              onChange={(sizePx) => onChange(updateLayerStyleEffect(config, "stroke", { sizePx }))}
            />
            <InspectorSlider
              label="不透明度"
              value={Math.round(config.stroke.opacity * 100)}
              min={0}
              max={100}
              step={1}
              defaultValue={100}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(pct) =>
                onChange(updateLayerStyleEffect(config, "stroke", { opacity: pct / 100 }))
              }
            />
          </div>
        )}

        {activeStyle === "outerGlow" && (
          <div className="space-y-1">
            <StyleColorRow
              label="発光色"
              value={config.outerGlow.colorHex}
              testId="outer-glow-color"
              disabled={editorControlsDisabled}
              onChange={(colorHex) =>
                onChange(updateLayerStyleEffect(config, "outerGlow", { colorHex }))
              }
            />
            <InspectorSlider
              label="不透明度"
              value={Math.round(config.outerGlow.opacity * 100)}
              min={0}
              max={100}
              step={1}
              defaultValue={85}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(pct) =>
                onChange(updateLayerStyleEffect(config, "outerGlow", { opacity: pct / 100 }))
              }
            />
            <InspectorSlider
              label="スプレッド"
              value={config.outerGlow.spreadPct}
              min={0}
              max={100}
              step={1}
              defaultValue={15}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(spreadPct) =>
                onChange(updateLayerStyleEffect(config, "outerGlow", { spreadPct }))
              }
            />
            <InspectorSlider
              label="ぼかし"
              value={config.outerGlow.blurPx}
              min={0}
              max={64}
              step={1}
              defaultValue={12}
              precision={0}
              unit="px"
              disabled={editorControlsDisabled}
              onChange={(blurPx) =>
                onChange(updateLayerStyleEffect(config, "outerGlow", { blurPx }))
              }
            />
          </div>
        )}

        {activeStyle === "colorOverlay" && (
          <div className="space-y-1">
            <StyleColorRow
              label="オーバーレイ色"
              value={config.colorOverlay.colorHex}
              testId="color-overlay-color"
              disabled={editorControlsDisabled}
              onChange={(colorHex) =>
                onChange(updateLayerStyleEffect(config, "colorOverlay", { colorHex }))
              }
            />
            <SegmentedOptionRow<LayerStyleBlendMode>
              label="ブレンドモード"
              value={config.colorOverlay.blendMode}
              options={LAYER_STYLE_BLEND_MODES}
              dataAttrPrefix="color-overlay-blend"
              disabled={editorControlsDisabled}
              onChange={(blendMode) =>
                onChange(updateLayerStyleEffect(config, "colorOverlay", { blendMode }))
              }
            />
            <InspectorSlider
              label="不透明度"
              value={Math.round(config.colorOverlay.opacity * 100)}
              min={0}
              max={100}
              step={1}
              defaultValue={85}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(pct) =>
                onChange(updateLayerStyleEffect(config, "colorOverlay", { opacity: pct / 100 }))
              }
            />
          </div>
        )}

        {activeStyle === "gradientOverlay" && (
          <div className="space-y-1">
            <div
              data-testid="gradient-overlay-preview-bar"
              className="h-3.5 w-full rounded-[2px] border border-[var(--border-default)]"
              style={{
                backgroundImage: `linear-gradient(90deg, ${config.gradientOverlay.startHex}, ${config.gradientOverlay.endHex})`,
              }}
            />
            <StyleColorRow
              label="開始色"
              value={config.gradientOverlay.startHex}
              testId="gradient-overlay-start-color"
              disabled={editorControlsDisabled}
              onChange={(startHex) =>
                onChange(updateLayerStyleEffect(config, "gradientOverlay", { startHex }))
              }
            />
            <StyleColorRow
              label="終了色"
              value={config.gradientOverlay.endHex}
              testId="gradient-overlay-end-color"
              disabled={editorControlsDisabled}
              onChange={(endHex) =>
                onChange(updateLayerStyleEffect(config, "gradientOverlay", { endHex }))
              }
            />
            <SegmentedOptionRow<LayerStyleBlendMode>
              label="ブレンドモード"
              value={config.gradientOverlay.blendMode}
              options={LAYER_STYLE_BLEND_MODES}
              dataAttrPrefix="gradient-overlay-blend"
              disabled={editorControlsDisabled}
              onChange={(blendMode) =>
                onChange(updateLayerStyleEffect(config, "gradientOverlay", { blendMode }))
              }
            />
            <InspectorSlider
              label="角度"
              value={config.gradientOverlay.angleDeg}
              min={-180}
              max={180}
              step={1}
              defaultValue={90}
              precision={0}
              unit="°"
              bipolar
              disabled={editorControlsDisabled}
              onChange={(angleDeg) =>
                onChange(updateLayerStyleEffect(config, "gradientOverlay", { angleDeg }))
              }
            />
            <InspectorSlider
              label="不透明度"
              value={Math.round(config.gradientOverlay.opacity * 100)}
              min={0}
              max={100}
              step={1}
              defaultValue={90}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(pct) =>
                onChange(updateLayerStyleEffect(config, "gradientOverlay", { opacity: pct / 100 }))
              }
            />
          </div>
        )}

        {activeStyle === "bevelEmboss" && (
          <div className="space-y-1">
            <SegmentedOptionRow<LayerBevelStyle>
              label="ベベルスタイル"
              value={config.bevelEmboss.style}
              options={LAYER_BEVEL_STYLES}
              dataAttrPrefix="bevel-style"
              disabled={editorControlsDisabled}
              onChange={(style) =>
                onChange(updateLayerStyleEffect(config, "bevelEmboss", { style }))
              }
            />
            <InspectorSlider
              label="深さ"
              value={config.bevelEmboss.depthPx}
              min={1}
              max={32}
              step={1}
              defaultValue={4}
              precision={0}
              unit="px"
              disabled={editorControlsDisabled}
              onChange={(depthPx) =>
                onChange(updateLayerStyleEffect(config, "bevelEmboss", { depthPx }))
              }
            />
            <InspectorSlider
              label="光源角度"
              value={config.bevelEmboss.angleDeg}
              min={-180}
              max={180}
              step={1}
              defaultValue={135}
              precision={0}
              unit="°"
              bipolar
              disabled={editorControlsDisabled}
              onChange={(angleDeg) =>
                onChange(updateLayerStyleEffect(config, "bevelEmboss", { angleDeg }))
              }
            />
            <InspectorSlider
              label="ハイライト"
              value={Math.round(config.bevelEmboss.highlightOpacity * 100)}
              min={0}
              max={100}
              step={1}
              defaultValue={85}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(pct) =>
                onChange(
                  updateLayerStyleEffect(config, "bevelEmboss", { highlightOpacity: pct / 100 }),
                )
              }
            />
            <InspectorSlider
              label="シャドウ"
              value={Math.round(config.bevelEmboss.shadowOpacity * 100)}
              min={0}
              max={100}
              step={1}
              defaultValue={65}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(pct) =>
                onChange(
                  updateLayerStyleEffect(config, "bevelEmboss", { shadowOpacity: pct / 100 }),
                )
              }
            />
          </div>
        )}
      </div>

      {/* Global Light & Scale Effects */}
      <div className="grid grid-cols-1 gap-1.5">
        <div
          data-testid="layer-styles-global-light"
          className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
        >
          <div className="flex items-center justify-between gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1">
              <Sun className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>グローバル光源</span>
            </span>
            <label className="inline-flex items-center gap-1 font-normal">
              <input
                type="checkbox"
                disabled={disabled}
                data-testid="layer-styles-global-light-link"
                checked={globalLightLinked}
                onChange={(e) => setGlobalLightLinked(e.target.checked)}
                className="accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
              />
              <span>連動</span>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <label className="flex min-w-[82px] flex-1 items-center gap-1 text-[10px] text-[var(--text-secondary)]">
              <span className="shrink-0">角度</span>
              <input
                type="text"
                inputMode="decimal"
                disabled={disabled}
                data-testid="layer-styles-global-angle"
                value={globalAngle}
                onFocus={(e) =>
                  bindNumericInputFocus(e, "angle", () => setGlobalAngle(committedAngleRef.current))
                }
                onBlur={() => {
                  releaseFocusedEscape();
                  if (suppressNextBlurFieldRef.current === "angle") {
                    suppressNextBlurFieldRef.current = null;
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.repeat && !isImeComposingKeyEvent(e)) {
                    e.preventDefault();
                    const inputEl = e.currentTarget;
                    suppressNextBlurFieldRef.current = "angle";
                    handleApplyGlobalLight();
                    inputEl?.blur?.();
                  }
                }}
                onChange={(e) => {
                  suppressNextBlurFieldRef.current = null;
                  setGlobalAngle(e.target.value);
                }}
                className="h-[22px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-center font-mono text-[10px] tabular-nums text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              />
            </label>
            <label className="flex min-w-[82px] flex-1 items-center gap-1 text-[10px] text-[var(--text-secondary)]">
              <span className="shrink-0">高度</span>
              <input
                type="text"
                inputMode="decimal"
                disabled={disabled}
                data-testid="layer-styles-global-altitude"
                value={globalAltitude}
                onFocus={(e) =>
                  bindNumericInputFocus(e, "altitude", () =>
                    setGlobalAltitude(committedAltitudeRef.current),
                  )
                }
                onBlur={() => {
                  releaseFocusedEscape();
                  if (suppressNextBlurFieldRef.current === "altitude") {
                    suppressNextBlurFieldRef.current = null;
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.repeat && !isImeComposingKeyEvent(e)) {
                    e.preventDefault();
                    const inputEl = e.currentTarget;
                    suppressNextBlurFieldRef.current = "altitude";
                    handleApplyGlobalLight();
                    inputEl?.blur?.();
                  }
                }}
                onChange={(e) => {
                  suppressNextBlurFieldRef.current = null;
                  setGlobalAltitude(e.target.value);
                }}
                className="h-[22px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-center font-mono text-[10px] tabular-nums text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              />
            </label>
            <button
              type="button"
              disabled={disabled}
              data-testid="layer-styles-global-light-apply"
              onClick={handleApplyGlobalLight}
              className="h-[22px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              統一
            </button>
          </div>
        </div>

        <div
          data-testid="layer-styles-scale-section"
          className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
        >
          <div className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
            <Maximize2 className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>効果の一括拡大縮小（25%〜400%）</span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {([50, 150, 200] as const).map((pct) => (
              <button
                key={pct}
                type="button"
                disabled={disabled}
                data-testid={`layer-styles-scale-${pct}`}
                onClick={() => handleScaleEffects(pct)}
                className="h-[22px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-mono text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                {pct}%
              </button>
            ))}
            <input
              type="text"
              inputMode="decimal"
              disabled={disabled}
              data-testid="layer-styles-scale-input"
              aria-label="拡大縮小倍率 (%)"
              value={scalePctInput}
              onFocus={(e) =>
                bindNumericInputFocus(e, "scale", () => setScalePctInput(committedScaleRef.current))
              }
              onBlur={() => {
                releaseFocusedEscape();
                if (suppressNextBlurFieldRef.current === "scale") {
                  suppressNextBlurFieldRef.current = null;
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.repeat && !isImeComposingKeyEvent(e)) {
                  e.preventDefault();
                  const inputEl = e.currentTarget;
                  suppressNextBlurFieldRef.current = "scale";
                  handleScaleEffects();
                  inputEl?.blur?.();
                }
              }}
              onChange={(e) => {
                suppressNextBlurFieldRef.current = null;
                setScalePctInput(e.target.value);
              }}
              className="h-[22px] min-w-[48px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-center font-mono text-[10px] tabular-nums text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="layer-styles-scale-apply"
              onClick={() => handleScaleEffects()}
              className="h-[22px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              適用
            </button>
          </div>
        </div>
      </div>

      {/* JSON Pack Export / Import */}
      <div
        data-testid="layer-styles-json-share"
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
          <span>自作スタイルパック JSON 共有</span>
          <select
            disabled={disabled}
            aria-label="重複時の処理"
            data-testid="layer-styles-dup-mode"
            value={duplicateMode}
            onChange={(e) => setDuplicateMode(e.target.value as "rename" | "skip")}
            className="h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <option value="rename">重複は別名追加</option>
            <option value="skip">重複はスキップ</option>
          </select>
        </div>
        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="layer-styles-json-export-btn"
            onClick={handleExportJson}
            className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            書き出し
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="layer-styles-json-copy-btn"
            onClick={() => void handleCopyJson()}
            className="inline-flex h-[22px] items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <ClipboardCopy className="h-2.5 w-2.5" />
            <span>コピー</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="layer-styles-json-download-btn"
            onClick={handleDownloadJson}
            className="inline-flex h-[22px] items-center justify-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Download className="h-2.5 w-2.5" />
            <span>保存</span>
          </button>
        </div>
        <textarea
          data-testid="layer-styles-json-textarea"
          aria-label="レイヤースタイル共有 JSON"
          disabled={disabled}
          rows={3}
          value={jsonText}
          onChange={(e) => setJsonText(e.target.value)}
          placeholder="共有用 JSON を貼り付け、または「書き出し」を押してください"
          className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        />
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="layer-styles-json-import-btn"
            onClick={() => applyImportJson(jsonText)}
            className="inline-flex h-[22px] flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Upload className="h-2.5 w-2.5" />
            <span>JSON から読み込み</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => jsonFileInputRef.current?.click()}
            className="h-[22px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            選択
          </button>
          <input
            ref={jsonFileInputRef}
            type="file"
            disabled={disabled}
            accept=".json,.txt"
            onChange={handleJsonFileChange}
            className="hidden"
          />
        </div>
      </div>
    </section>
  );
}
