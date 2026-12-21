import { useEffect, useMemo, useState } from "react";
import { isTauriRuntime } from "../../app/studioClient";
import { commands } from "../../generated/bindings";

export type FontDiagnosticTarget = "photo_text" | "subtitle";

export interface FontResolutionDiagnostic {
  readonly requestedFamily: string;
  readonly resolvedFamily: string;
  readonly fellBack: boolean;
  readonly missingGlyphs: readonly string[];
  readonly warnings: readonly string[];
}

export interface FontDiagnosticFallbackOptions {
  readonly availableFamilies?: readonly string[];
  readonly defaultSansFallback?: string;
  readonly defaultSerifFallback?: string;
  readonly defaultMonoFallback?: string;
}

const GENERIC_SANS = new Set(["sans", "sans-serif", "sans serif", "gothic", "ゴシック"]);
const GENERIC_SERIF = new Set(["serif", "mincho", "明朝"]);
const GENERIC_MONO = new Set(["mono", "monospace"]);

const WEIGHT_SUFFIXES = new Set([
  "thin",
  "extralight",
  "ultralight",
  "light",
  "demilight",
  "semilight",
  "regular",
  "normal",
  "book",
  "medium",
  "semibold",
  "demibold",
  "bold",
  "extrabold",
  "ultrabold",
  "black",
  "heavy",
]);

const DEFAULT_KNOWN_FAMILIES = new Set([
  "noto sans jp",
  "noto sans cjk jp",
  "source han sans jp",
  "noto serif jp",
  "noto serif cjk jp",
  "source han serif jp",
  "hiragino sans",
  "hiragino kaku gothic pron",
  "ヒラギノ角ゴ",
  "ヒラギノ角ゴシック",
  "hiragino mincho pron",
  "ヒラギノ明朝",
  "yu gothic",
  "yugothic",
  "yu gothic ui",
  "游ゴシック",
  "yu mincho",
  "yumincho",
  "游明朝",
  "meiryo",
  "meiryo ui",
  "メイリオ",
  "biz udpgothic",
  "ipaexgothic",
  "ipagothic",
  "ipaexmincho",
  "ipamincho",
  "takaogothic",
  "takaomincho",
  "vl gothic",
  "inter",
  "dejavu sans",
  "dejavu serif",
  "dejavu sans mono",
  "liberation sans",
  "liberation serif",
  "liberation mono",
  "noto sans",
  "noto serif",
  "noto sans mono",
  "noto sans mono cjk jp",
  "helvetica neue",
  "helvetica",
  "arial",
  "times new roman",
  "times",
  "menlo",
  "sf mono",
  "courier new",
  "courier",
  "monaco",
]);

function stripTrailingWeightSuffix(family: string): string {
  const lastSpace = family.lastIndexOf(" ");
  if (lastSpace <= 0) return family;
  const stem = family.slice(0, lastSpace).trim();
  const suffix = family
    .slice(lastSpace + 1)
    .toLowerCase()
    .replace(/-/g, "");
  if (stem.length > 0 && WEIGHT_SUFFIXES.has(suffix)) {
    return stem;
  }
  return family;
}

function inferStyleFallbackFamily(
  lowered: string,
  options?: FontDiagnosticFallbackOptions,
): string {
  const defaultSans = options?.defaultSansFallback ?? "Noto Sans JP";
  const defaultSerif = options?.defaultSerifFallback ?? "Noto Serif JP";
  const defaultMono = options?.defaultMonoFallback ?? "monospace";

  const isSerifLike =
    (lowered.includes("serif") || lowered.includes("mincho") || lowered.includes("明朝")) &&
    !lowered.includes("sans");
  if (isSerifLike) return defaultSerif;

  const isMonoLike =
    lowered.includes("mono") ||
    lowered.includes("courier") ||
    lowered.includes("menlo") ||
    lowered.includes("consolas") ||
    lowered.includes("inconsolata");
  if (isMonoLike) return defaultMono;

  return defaultSans;
}

function isUnrenderableFallbackCodePoint(cp: number): boolean {
  // Private Use Area (BMP & Supplementary Planes)
  if (cp >= 0xe000 && cp <= 0xf8ff) return true;
  if (cp >= 0xf0000 && cp <= 0x10ffff) return true;
  // Replacement char & Unicode noncharacters
  if (cp === 0xfffd) return true;
  if (cp >= 0xfdd0 && cp <= 0xfdef) return true;
  if ((cp & 0xffff) >= 0xfffe) return true;
  // Color emoji blocks unsupported by outline rasterizer chains (ab_glyph / usvg)
  if (cp >= 0x1f300 && cp <= 0x1faff) return true;
  return false;
}

export function formatMissingGlyphsDisplay(missingGlyphs: readonly string[]): string {
  const MAX_DISPLAY = 16;
  const shown = missingGlyphs.slice(0, MAX_DISPLAY).map((ch) => {
    const cp = ch.codePointAt(0);
    if (cp === undefined) return ch;
    const hex = cp.toString(16).toUpperCase().padStart(4, "0");
    return `${ch} (U+${hex})`;
  });
  if (missingGlyphs.length > MAX_DISPLAY) {
    return `${shown.join(", ")} ほか ${missingGlyphs.length - MAX_DISPLAY} 文字`;
  }
  return shown.join(", ");
}

export function buildFontWarningMessagesJa(input: {
  requestedFamily: string;
  resolvedFamily: string;
  fellBack: boolean;
  missingGlyphs: readonly string[];
}): string[] {
  const warnings: string[] = [];
  if (input.fellBack) {
    const req = input.requestedFamily.trim();
    if (req.length === 0) {
      warnings.push(`書体が未指定のため「${input.resolvedFamily}」で代替描画されます。`);
    } else {
      warnings.push(
        `指定書体「${req}」が見つからないため「${input.resolvedFamily}」で代替描画されます。`,
      );
    }
  }
  if (input.missingGlyphs.length > 0) {
    warnings.push(
      `描画できない文字が含まれています: ${formatMissingGlyphsDisplay(input.missingGlyphs)}`,
    );
  }
  return warnings;
}

export function hasFontDiagnosticWarnings(
  diagnostic: FontResolutionDiagnostic | null | undefined,
): boolean {
  if (!diagnostic) return false;
  return (
    diagnostic.fellBack || diagnostic.missingGlyphs.length > 0 || diagnostic.warnings.length > 0
  );
}

/**
 * Browser / SSR / offline deterministic font diagnostic fallback mirroring
 * `shitateya-core`'s `FontCatalog::resolve` semantics.
 */
export function evaluateFontDiagnosticsFallback(
  fontFamily: string,
  text: string,
  options?: FontDiagnosticFallbackOptions,
): FontResolutionDiagnostic {
  const requestedFamily = fontFamily.trim();
  const baseFamily = stripTrailingWeightSuffix(requestedFamily);
  const lowered = baseFamily.toLowerCase();

  const knownSet = options?.availableFamilies
    ? new Set(options.availableFamilies.map((name) => name.trim().toLowerCase()))
    : DEFAULT_KNOWN_FAMILIES;

  let fellBack = false;
  let resolvedFamily = requestedFamily;

  if (requestedFamily.length === 0) {
    fellBack = true;
    resolvedFamily = options?.defaultSansFallback ?? "Noto Sans JP";
  } else if (GENERIC_SANS.has(lowered)) {
    fellBack = false;
    resolvedFamily = options?.defaultSansFallback ?? "Noto Sans JP";
  } else if (GENERIC_SERIF.has(lowered)) {
    fellBack = false;
    resolvedFamily = options?.defaultSerifFallback ?? "Noto Serif JP";
  } else if (GENERIC_MONO.has(lowered)) {
    fellBack = false;
    resolvedFamily = options?.defaultMonoFallback ?? "monospace";
  } else if (knownSet.has(requestedFamily.toLowerCase()) || knownSet.has(lowered)) {
    fellBack = false;
    resolvedFamily = requestedFamily;
  } else {
    fellBack = true;
    resolvedFamily = inferStyleFallbackFamily(lowered, options);
  }

  const seen = new Set<string>();
  const missingGlyphs: string[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || cp <= 0x20 || seen.has(ch)) {
      continue;
    }
    seen.add(ch);
    if (isUnrenderableFallbackCodePoint(cp)) {
      missingGlyphs.push(ch);
    }
  }

  const warnings = buildFontWarningMessagesJa({
    requestedFamily,
    resolvedFamily,
    fellBack,
    missingGlyphs,
  });

  return {
    requestedFamily,
    resolvedFamily,
    fellBack,
    missingGlyphs,
    warnings,
  };
}

/**
 * Resolves exact font & glyph diagnostics using the Rust `FontCatalog` IPC command
 * in Tauri desktop runtime, falling back cleanly to `evaluateFontDiagnosticsFallback`
 * in browser/test environments.
 */
export async function checkFontResolutionDiagnostic(
  fontFamily: string,
  text: string,
  target: FontDiagnosticTarget,
): Promise<FontResolutionDiagnostic> {
  if (isTauriRuntime() && typeof commands.checkFontResolution === "function") {
    try {
      const dto = await commands.checkFontResolution({
        fontFamily,
        text,
        target,
      });
      return {
        requestedFamily: dto.requestedFamily,
        resolvedFamily: dto.resolvedFamily,
        fellBack: dto.fellBack,
        missingGlyphs: dto.missingGlyphs,
        warnings: dto.warnings,
      };
    } catch {
      // Fall through to deterministic browser fallback if IPC is unavailable.
    }
  }
  return evaluateFontDiagnosticsFallback(fontFamily, text);
}

/**
 * React hook returning immediate font & glyph diagnostics and refreshing from the
 * native Rust `FontCatalog` via Tauri IPC when running in the desktop shell.
 */
export function useFontResolutionDiagnostic(
  fontFamily: string | null | undefined,
  text: string | null | undefined,
  target: FontDiagnosticTarget,
  overrideDiagnostic?: FontResolutionDiagnostic | null,
): FontResolutionDiagnostic | null {
  const enabled = fontFamily != null && text != null;
  const fallback = useMemo<FontResolutionDiagnostic | null>(() => {
    if (overrideDiagnostic !== undefined) {
      return overrideDiagnostic;
    }
    if (!enabled) return null;
    return evaluateFontDiagnosticsFallback(fontFamily, text);
  }, [overrideDiagnostic, enabled, fontFamily, text]);

  const [nativeDiagnostic, setNativeDiagnostic] = useState<FontResolutionDiagnostic | null>(null);

  useEffect(() => {
    if (overrideDiagnostic !== undefined || !enabled || !isTauriRuntime()) {
      setNativeDiagnostic(null);
      return;
    }
    let cancelled = false;
    void checkFontResolutionDiagnostic(fontFamily, text, target).then((result) => {
      if (!cancelled) {
        setNativeDiagnostic(result);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [overrideDiagnostic, enabled, fontFamily, text, target]);

  if (overrideDiagnostic !== undefined) {
    return overrideDiagnostic;
  }
  return nativeDiagnostic ?? fallback;
}
