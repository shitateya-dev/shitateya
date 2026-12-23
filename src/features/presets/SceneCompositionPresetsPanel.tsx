import {
  Check,
  Clapperboard,
  Copy,
  Film,
  Layers,
  Pencil,
  Play,
  Plus,
  Search,
  Sparkles,
  Subtitles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getActiveStudioSessionBridge,
  subscribeActiveStudioSessionChange,
} from "../../app/studioClient";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type {
  MediaAssetDto_Serialize,
  PresetColorTemplateDto,
  PresetSubtitleTemplateDto,
  SceneCompositionPresetDto_Deserialize,
  SceneCompositionPresetDto_Serialize,
  SceneOverlaySpecDto,
  SceneSlotSpecDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import {
  buildSlotEntranceKeyframes,
  cloneSceneCompositionPreset,
  computeSlotPreviewRect,
  detectSlotEntranceKind,
  formatAcceptedKindsJa,
  formatOverlaySummaryJa,
  formatSlotEntranceArrow,
  formatSlotEntranceLabelJa,
  listAvailableSubtitleDefaultPresets,
  type SlotEntranceAnimationKind,
  slugifyScenePresetId,
} from "./scenePresetsClient";
import {
  filterScenePresets,
  getScenePresetsState,
  scenePresetsStoreActions,
  useScenePresetsState,
} from "./scenePresetsStore";

const MAX_SCENE_NAME_LENGTH = 80;
const MAX_SCENE_DESC_LENGTH = 240;
const MAX_SLOT_LABEL_LENGTH = 60;
const STRICT_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const STRICT_INTEGER_RE = /^[+-]?\d+$/;

function hasControlCharacter(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export type PresetValidationResult<T> = { ok: true; value: T } | { ok: false; message: string };

/**
 * Normalizes full-width ASCII digits, decimal point, and mathematical minus/plus signs.
 * Intentionally excludes katakana prolonged sound mark (`ー`, U+30FC) to avoid mis-conversion.
 */
export function normalizePresetNumericText(raw: string): string {
  return raw
    .trim()
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/．/g, ".")
    .replace(/＋/g, "+")
    .replace(/[－−]/g, "-");
}

export function parseStrictPresetNumber(
  raw: string,
  opts: {
    label: string;
    min: number;
    max: number;
    integer?: boolean;
    allowNegative?: boolean;
  },
): PresetValidationResult<number> {
  const normalized = normalizePresetNumericText(raw);
  if (normalized.length === 0) {
    return { ok: false, message: `${opts.label}を入力してください` };
  }
  const re = opts.integer ? STRICT_INTEGER_RE : STRICT_DECIMAL_RE;
  if (!re.test(normalized)) {
    return {
      ok: false,
      message: opts.integer
        ? `${opts.label}は整数で入力してください（${opts.min}〜${opts.max}）`
        : `${opts.label}は数値で入力してください（${opts.min}〜${opts.max}）`,
    };
  }
  const value = Number(normalized);
  if (!Number.isFinite(value)) {
    return { ok: false, message: `${opts.label}に有効な数値を入力してください` };
  }
  if (!opts.allowNegative && (value < 0 || Object.is(value, -0))) {
    return {
      ok: false,
      message: `${opts.label}に負の値は指定できません（${opts.min}〜${opts.max}）`,
    };
  }
  if (value < opts.min || value > opts.max) {
    return {
      ok: false,
      message: `${opts.label}は ${opts.min}〜${opts.max} の範囲で入力してください`,
    };
  }
  return { ok: true, value: Object.is(value, -0) ? 0 : value };
}

export function validateScenePresetText(
  raw: string,
  label: string,
  maxLength: number,
  options?: { allowEmpty?: boolean },
): PresetValidationResult<string> {
  if (hasControlCharacter(raw)) {
    return { ok: false, message: `${label}に制御文字は使用できません` };
  }
  const trimmed = raw.trim();
  if (!options?.allowEmpty && trimmed.length === 0) {
    return { ok: false, message: `${label}を入力してください（空白のみは保存できません）` };
  }
  if (trimmed.length > maxLength) {
    return { ok: false, message: `${label}は${maxLength}文字以内で入力してください` };
  }
  return { ok: true, value: trimmed };
}

function formatNumericDraft(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return Number(value.toFixed(3)).toString();
}

const SLOT_PALETTE = [
  { fill: "rgba(59, 130, 246, 0.34)", stroke: "#60a5fa", badge: "#2563eb" },
  { fill: "rgba(16, 185, 129, 0.34)", stroke: "#34d399", badge: "#059669" },
  { fill: "rgba(245, 158, 11, 0.34)", stroke: "#fbbf24", badge: "#d97706" },
  { fill: "rgba(168, 85, 247, 0.34)", stroke: "#c084fc", badge: "#9333ea" },
  { fill: "rgba(236, 72, 153, 0.34)", stroke: "#f472b6", badge: "#db2777" },
  { fill: "rgba(6, 182, 212, 0.34)", stroke: "#22d3ee", badge: "#0891b2" },
  { fill: "rgba(239, 68, 68, 0.34)", stroke: "#f87171", badge: "#dc2626" },
  { fill: "rgba(132, 204, 22, 0.34)", stroke: "#a3e635", badge: "#65a30d" },
] as const;

const DEMO_MEDIA_PATHS = [
  "/demo/scene_photo_01.png",
  "/demo/scene_photo_02.png",
  "/demo/scene_video_01.mp4",
  "/demo/scene_video_02.mp4",
];

function overlaySemanticKey(overlay: SceneOverlaySpecDto): string {
  switch (overlay.kind) {
    case "cinema_letterbox":
      return `lb_${overlay.aspectRatio ?? 2.35}_${overlay.colorHex}`;
    case "film_strip_frame":
      return `film_${overlay.edge}_${overlay.holeCount}_${overlay.frameColorHex}`;
    case "split_divider":
      return `split_${overlay.orientation}_${overlay.positions.join("_")}_${overlay.colorHex}`;
  }
}

export interface SceneLayoutSvgPreviewProps {
  preset: Pick<
    SceneCompositionPresetDto_Serialize,
    "slots" | "overlays" | "sceneColorGrade" | "subtitleDefault"
  >;
  compact?: boolean;
  highlightedSlotKey?: string | null;
  className?: string;
}

export interface SlotPreviewLabelBox {
  readonly slotKey: string;
  readonly zOrder: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly badgeWidth: number;
  readonly badgeText: string;
  readonly displayLabel: string | null;
}

function boxesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  gapX: number,
  gapY: number,
): boolean {
  return !(
    a.x + a.width + gapX <= b.x ||
    b.x + b.width + gapX <= a.x ||
    a.y + a.height + gapY <= b.y ||
    b.y + b.height + gapY <= a.y
  );
}

function estimateTextPx(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 0x7f ? fontSize * 0.98 : fontSize * 0.6;
  }
  return Math.ceil(width);
}

export function computeSlotPreviewLabelLayouts(
  sortedSlots: readonly { slot: SceneSlotSpecDto_Serialize; index: number }[],
  stageWidth: number,
  stageHeight: number,
  compact: boolean,
): SlotPreviewLabelBox[] {
  const placed: SlotPreviewLabelBox[] = [];
  const gapX = compact ? 2 : 4;
  const gapY = compact ? 2 : 3;

  for (const { slot } of sortedSlots) {
    const rect = computeSlotPreviewRect(slot);
    const rx = rect.x * stageWidth;
    const ry = rect.y * stageHeight;
    const rw = Math.max(compact ? 10 : 24, rect.width * stageWidth);
    const rh = Math.max(compact ? 8 : 18, rect.height * stageHeight);
    const entrance = detectSlotEntranceKind(slot);
    const arrow = formatSlotEntranceArrow(entrance);
    const badgeText = `Z${slot.zOrder}${arrow ? ` ${arrow}` : ""}`;

    if (compact) {
      const pillW = Math.min(stageWidth - 4, arrow ? 30 : 20);
      const pillH = 11;
      const baseX = Math.max(2, Math.min(stageWidth - pillW - 2, rx + 3));
      const baseY = Math.max(2, Math.min(stageHeight - pillH - 2, ry + 3));
      let candX = baseX;
      let candY = baseY;

      for (let attempt = 0; attempt < 16; attempt += 1) {
        const candidate = { x: candX, y: candY, width: pillW, height: pillH };
        if (!placed.some((box) => boxesOverlap(candidate, box, gapX, gapY))) {
          break;
        }
        candY += pillH + gapY;
        if (candY + pillH > stageHeight - 2) {
          candY = baseY;
          candX = Math.min(stageWidth - pillW - 2, candX + pillW + gapX);
        }
      }

      placed.push({
        slotKey: slot.slotKey,
        zOrder: slot.zOrder,
        x: Math.round(candX * 10) / 10,
        y: Math.round(candY * 10) / 10,
        width: pillW,
        height: pillH,
        badgeWidth: pillW,
        badgeText,
        displayLabel: null,
      });
      continue;
    }

    const badgeW = arrow ? 36 : 24;
    const pillH = 16;
    const canShowLabel = rw >= 76 && rh >= 24;
    const truncated = slot.label.length > 14 ? `${slot.label.slice(0, 13)}…` : slot.label;
    const displayLabel = canShowLabel ? truncated : null;
    const labelTextW = displayLabel ? estimateTextPx(displayLabel, 8.8) : 0;
    const rawPillW = displayLabel ? badgeW + 6 + labelTextW + 6 : badgeW + 2;
    const maxPillW = Math.max(badgeW + 2, Math.min(stageWidth - 10, rw - 10));
    const pillW = Math.min(rawPillW, maxPillW);

    const baseX = Math.max(4, Math.min(stageWidth - pillW - 4, rx + 5));
    const baseY = Math.max(4, Math.min(stageHeight - pillH - 4, ry + 5));
    let candX = baseX;
    let candY = baseY;

    for (let attempt = 0; attempt < 24; attempt += 1) {
      const candidate = { x: candX, y: candY, width: pillW, height: pillH };
      if (!placed.some((box) => boxesOverlap(candidate, box, gapX, gapY))) {
        break;
      }
      candY += pillH + gapY;
      if (candY + pillH > Math.min(stageHeight - 4, ry + rh - 4)) {
        const nextColX = candX + pillW + gapX;
        if (nextColX + pillW <= stageWidth - 4) {
          candX = nextColX;
          candY = baseY;
        } else {
          candY = Math.min(stageHeight - pillH - 4, candY);
          break;
        }
      }
    }

    placed.push({
      slotKey: slot.slotKey,
      zOrder: slot.zOrder,
      x: Math.round(candX * 10) / 10,
      y: Math.round(candY * 10) / 10,
      width: Math.round(pillW * 10) / 10,
      height: pillH,
      badgeWidth: badgeW,
      badgeText,
      displayLabel,
    });
  }

  return placed;
}

export function SceneLayoutSvgPreview({
  preset,
  compact = false,
  highlightedSlotKey = null,
  className = "",
}: SceneLayoutSvgPreviewProps) {
  const width = compact ? 128 : 320;
  const height = compact ? 72 : 180;
  const sortedSlots = useMemo(
    () =>
      preset.slots
        .map((slot, index) => ({ slot, index }))
        .sort((a, b) => a.slot.zOrder - b.slot.zOrder || a.index - b.index),
    [preset.slots],
  );
  const labelLayouts = useMemo(
    () => computeSlotPreviewLabelLayouts(sortedSlots, width, height, compact),
    [sortedSlots, width, height, compact],
  );

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`シーン構成レイアウトプレビュー（${preset.slots.length}スロット）`}
      data-testid={compact ? "scene-mini-svg-preview" : "scene-stage-svg-preview"}
      className={`block shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--meter-well-bg)] ${className}`}
    >
      {/* Subtle 16:9 stage grid */}
      <line
        x1={width / 2}
        y1={0}
        x2={width / 2}
        y2={height}
        stroke="#222630"
        strokeWidth={compact ? 0.6 : 1}
        strokeDasharray={compact ? "2 2" : "4 4"}
      />
      <line
        x1={0}
        y1={height / 2}
        x2={width}
        y2={height / 2}
        stroke="#222630"
        strokeWidth={compact ? 0.6 : 1}
        strokeDasharray={compact ? "2 2" : "4 4"}
      />

      {/* Pass 1: Slot rectangles ordered by zOrder */}
      {sortedSlots.map(({ slot, index }) => {
        const rect = computeSlotPreviewRect(slot);
        const rx = rect.x * width;
        const ry = rect.y * height;
        const rw = Math.max(compact ? 10 : 24, rect.width * width);
        const rh = Math.max(compact ? 8 : 18, rect.height * height);
        const palette = SLOT_PALETTE[index % SLOT_PALETTE.length];
        const isHighlighted = highlightedSlotKey === slot.slotKey;

        return (
          <g
            key={`${slot.slotKey}_${index}`}
            data-slot-preview={slot.slotKey}
            data-slot-z={slot.zOrder}
          >
            <rect
              x={rx + 1}
              y={ry + 1}
              width={Math.max(4, rw - 2)}
              height={Math.max(4, rh - 2)}
              rx={compact ? 1.5 : 3}
              fill={palette.fill}
              stroke={isHighlighted ? "#ffffff" : palette.stroke}
              strokeWidth={isHighlighted ? (compact ? 1.5 : 2.2) : compact ? 1 : 1.4}
              opacity={slot.opacity ?? 1}
            />
            {!compact && slot.startOffsetMs > 0 && rw >= 60 && rh >= 26 && (
              <text x={rx + rw - 6} y={ry + rh - 6} textAnchor="end" fill="#cbd5e1" fontSize={8}>
                {`+${slot.startOffsetMs}ms`}
              </text>
            )}
          </g>
        );
      })}

      {/* Pass 2: Non-overlapping stacked slot label pills drawn above all slot fills */}
      {sortedSlots.map(({ slot, index }, sortedIdx) => {
        const palette = SLOT_PALETTE[index % SLOT_PALETTE.length];
        const box = labelLayouts[sortedIdx];
        if (!box) return null;

        if (compact) {
          return (
            <g
              key={`label_${slot.slotKey}_${index}`}
              data-slot-label-pill={slot.slotKey}
              data-label-x={box.x}
              data-label-y={box.y}
              data-label-width={box.width}
              data-label-height={box.height}
            >
              <rect
                x={box.x}
                y={box.y}
                width={box.width}
                height={box.height}
                rx={2}
                fill="var(--canvas-hud-bg)"
                stroke={palette.stroke}
                strokeWidth={0.7}
              />
              <text x={box.x + 2.5} y={box.y + 8.3} fill="#f8fafc" fontSize={7.2} fontWeight={700}>
                {box.badgeText}
              </text>
            </g>
          );
        }

        return (
          <g
            key={`label_${slot.slotKey}_${index}`}
            data-slot-label-pill={slot.slotKey}
            data-label-x={box.x}
            data-label-y={box.y}
            data-label-width={box.width}
            data-label-height={box.height}
          >
            <rect
              x={box.x}
              y={box.y}
              width={box.width}
              height={box.height}
              rx={3}
              fill="var(--canvas-hud-bg)"
              stroke={palette.stroke}
              strokeWidth={0.9}
            />
            <rect
              x={box.x + 1}
              y={box.y + 1}
              width={box.badgeWidth}
              height={box.height - 2}
              rx={2}
              fill={palette.badge}
            />
            <text x={box.x + 4} y={box.y + 11.2} fill="#ffffff" fontSize={8.5} fontWeight={700}>
              {box.badgeText}
            </text>
            {box.displayLabel && (
              <text
                x={box.x + box.badgeWidth + 6}
                y={box.y + 11.2}
                fill="#f8fafc"
                fontSize={8.8}
                fontWeight={600}
              >
                {box.displayLabel}
              </text>
            )}
          </g>
        );
      })}

      {/* Procedural Decorative Overlays */}
      {preset.overlays.map((overlay) => {
        const ovKey = overlaySemanticKey(overlay);
        if (overlay.kind === "cinema_letterbox") {
          const stageAspect = 16 / 9;
          const targetAspect = overlay.aspectRatio ?? 2.35;
          const barFraction =
            targetAspect > stageAspect ? (1 - stageAspect / targetAspect) / 2 : 0.12;
          const barH = Math.max(compact ? 6 : 14, barFraction * height);
          const opacity = overlay.opacity ?? 1;
          return (
            <g key={ovKey} data-overlay-preview="cinema_letterbox">
              <rect
                x={0}
                y={0}
                width={width}
                height={barH}
                fill={overlay.colorHex}
                opacity={opacity}
              />
              <rect
                x={0}
                y={height - barH}
                width={width}
                height={barH}
                fill={overlay.colorHex}
                opacity={opacity}
              />
            </g>
          );
        }
        if (overlay.kind === "film_strip_frame") {
          const barRatio = overlay.barRatio ?? 0.12;
          const holeCount = Math.max(4, Math.min(18, overlay.holeCount || 10));
          if (overlay.edge === "left_right") {
            const barW = Math.max(compact ? 8 : 18, barRatio * width);
            const holeW = barW * 0.45;
            const holeH = (height / holeCount) * 0.52;
            const holeIndices = Array.from({ length: holeCount }, (_, i) => i);
            return (
              <g key={ovKey} data-overlay-preview="film_strip_frame">
                <rect x={0} y={0} width={barW} height={height} fill={overlay.frameColorHex} />
                <rect
                  x={width - barW}
                  y={0}
                  width={barW}
                  height={height}
                  fill={overlay.frameColorHex}
                />
                {holeIndices.map((hIdx) => {
                  const hy = (hIdx + 0.5) * (height / holeCount) - holeH / 2;
                  return (
                    <g key={hIdx}>
                      <rect
                        x={(barW - holeW) / 2}
                        y={hy}
                        width={holeW}
                        height={holeH}
                        rx={1}
                        fill={overlay.holeColorHex}
                      />
                      <rect
                        x={width - barW + (barW - holeW) / 2}
                        y={hy}
                        width={holeW}
                        height={holeH}
                        rx={1}
                        fill={overlay.holeColorHex}
                      />
                    </g>
                  );
                })}
              </g>
            );
          }
          const barH = Math.max(compact ? 7 : 18, barRatio * height);
          const holeW = (width / holeCount) * 0.48;
          const holeH = barH * 0.46;
          const holeIndices = Array.from({ length: holeCount }, (_, i) => i);
          return (
            <g key={ovKey} data-overlay-preview="film_strip_frame">
              <rect x={0} y={0} width={width} height={barH} fill={overlay.frameColorHex} />
              <rect
                x={0}
                y={height - barH}
                width={width}
                height={barH}
                fill={overlay.frameColorHex}
              />
              {holeIndices.map((hIdx) => {
                const hx = (hIdx + 0.5) * (width / holeCount) - holeW / 2;
                return (
                  <g key={hIdx}>
                    <rect
                      x={hx}
                      y={(barH - holeH) / 2}
                      width={holeW}
                      height={holeH}
                      rx={1}
                      fill={overlay.holeColorHex}
                    />
                    <rect
                      x={hx}
                      y={height - barH + (barH - holeH) / 2}
                      width={holeW}
                      height={holeH}
                      rx={1}
                      fill={overlay.holeColorHex}
                    />
                  </g>
                );
              })}
            </g>
          );
        }
        if (overlay.kind === "split_divider") {
          const thickness = compact
            ? Math.max(1, overlay.thicknessPx / 3)
            : Math.max(1.5, overlay.thicknessPx / 1.5);
          return (
            <g key={ovKey} data-overlay-preview="split_divider">
              {overlay.positions.map((pos) => {
                const norm = typeof pos === "number" ? pos : 0.5;
                if (overlay.orientation === "vertical") {
                  const x = norm * width;
                  return (
                    <line
                      key={`v_${norm}`}
                      x1={x}
                      y1={0}
                      x2={x}
                      y2={height}
                      stroke={overlay.colorHex}
                      strokeWidth={thickness}
                    />
                  );
                }
                const y = norm * height;
                return (
                  <line
                    key={`h_${norm}`}
                    x1={0}
                    y1={y}
                    x2={width}
                    y2={y}
                    stroke={overlay.colorHex}
                    strokeWidth={thickness}
                  />
                );
              })}
            </g>
          );
        }
        return null;
      })}

      {/* Subtitle Default Indicator */}
      {preset.subtitleDefault && !compact && (
        <g data-subtitle-preview="true">
          <rect
            x={width * 0.22}
            y={preset.subtitleDefault.position === "top" ? 12 : height - 24}
            width={width * 0.56}
            height={14}
            rx={2}
            fill={
              (preset.subtitleDefault.backgroundOpacity ?? 0) > 0.05
                ? preset.subtitleDefault.backgroundHex
                : "var(--canvas-hud-bg)"
            }
            opacity={0.85}
          />
          <text
            x={width / 2}
            y={preset.subtitleDefault.position === "top" ? 22 : height - 14}
            textAnchor="middle"
            fill={preset.subtitleDefault.colorHex || "#f8fafc"}
            fontSize={8.5}
          >
            既定字幕サンプル
          </text>
        </g>
      )}
    </svg>
  );
}

interface CustomBuilderDraft {
  id: string;
  isEditingExisting: boolean;
  name: string;
  description: string;
  defaultDurationSec: number;
  slots: SceneSlotSpecDto_Serialize[];
  overlays: SceneOverlaySpecDto[];
  enableColorGrade: boolean;
  contrast: number;
  temperature: number;
  subtitlePresetId: string;
}

function createNewSlotDraft(index: number): SceneSlotSpecDto_Serialize {
  const col = index % 2;
  const row = Math.floor(index / 2);
  const posX = Number(((col === 0 ? -0.22 : 0.22) + (row % 2) * 0.02).toFixed(2));
  const posY = Number(Math.max(-0.36, Math.min(0.36, -0.24 + row * 0.24)).toFixed(2));
  return {
    slotKey: `slot_${index + 1}`,
    label: `スロット ${index + 1}`,
    acceptedKinds: ["image", "video"],
    zOrder: index,
    startOffsetMs: index * 200,
    fitMode: "cover",
    posX,
    posY,
    scale: 0.48,
    rotation: 0,
    opacity: 1,
    keyframes: [],
    effects: [],
  };
}

function createEmptyBuilderDraft(): CustomBuilderDraft {
  return {
    id: "",
    isEditingExisting: false,
    name: "カスタムシーン構成",
    description: "複数素材を自由に配置するカスタムシーンプリセット",
    defaultDurationSec: 4,
    slots: [createNewSlotDraft(0), createNewSlotDraft(1)],
    overlays: [],
    enableColorGrade: false,
    contrast: 0.2,
    temperature: 0.08,
    subtitlePresetId: "",
  };
}

function createBuilderDraftFromPreset(
  preset: SceneCompositionPresetDto_Serialize,
  asCopy: boolean,
): CustomBuilderDraft {
  const cloned = cloneSceneCompositionPreset(preset);
  return {
    id: asCopy ? "" : cloned.id,
    isEditingExisting: !asCopy && !cloned.isBuiltin,
    name: asCopy ? `${cloned.name}（カスタム）` : cloned.name,
    description: cloned.description,
    defaultDurationSec: Number((cloned.defaultDurationMs / 1000).toFixed(2)),
    slots: cloned.slots,
    overlays: cloned.overlays,
    enableColorGrade: Boolean(cloned.sceneColorGrade),
    contrast: cloned.sceneColorGrade?.contrast ?? 0.2,
    temperature: cloned.sceneColorGrade?.temperature ?? 0.08,
    subtitlePresetId: "",
  };
}

export interface SceneCompositionPresetsPanelProps {
  projectIdOverride?: string | null;
  mediaPoolOverride?: readonly MediaAssetDto_Serialize[];
  timelineOverride?: TimelineSnapshotDto_Serialize | null;
  playheadMsOverride?: number;
  className?: string;
}

export function SceneCompositionPresetsPanel({
  projectIdOverride,
  mediaPoolOverride,
  timelineOverride,
  playheadMsOverride,
  className = "",
}: SceneCompositionPresetsPanelProps) {
  const store = useScenePresetsState();
  const [liveProjectId, setLiveProjectId] = useState<string | null>(projectIdOverride ?? null);
  const [liveMediaPool, setLiveMediaPool] = useState<MediaAssetDto_Serialize[]>(
    mediaPoolOverride ? [...mediaPoolOverride] : [],
  );
  const [liveTimeline, setLiveTimeline] = useState<TimelineSnapshotDto_Serialize | null>(
    timelineOverride ?? null,
  );

  // Capture panel state (strict text drafts + committed values)
  const [captureOpen, setCaptureOpen] = useState(false);
  const [captureName, setCaptureName] = useState("現在のシーン構成");
  const [captureStartSec, setCaptureStartSec] = useState("0");
  const [captureEndSec, setCaptureEndSec] = useState("4");
  const captureStartDraftRef = useRef("0");
  const captureEndDraftRef = useRef("4");
  const lastValidCaptureStartRef = useRef("0");
  const lastValidCaptureEndRef = useRef("4");
  const captureEndManualRef = useRef(false);
  const captureNameRef = useRef("現在のシーン構成");
  const suppressCaptureBlurRef = useRef(false);

  // Apply panel state (strict text drafts + committed values)
  const [slotAssetBindings, setSlotAssetBindings] = useState<Record<string, string>>({});
  const [insertAtSec, setInsertAtSec] = useState("0");
  const [durationSec, setDurationSec] = useState("4");
  const insertAtDraftRef = useRef("0");
  const durationDraftRef = useRef("4");
  const lastValidInsertAtRef = useRef("0");
  const lastValidDurationRef = useRef("4");
  const suppressApplyBlurRef = useRef(false);
  const [applySubtitleDefault, setApplySubtitleDefault] = useState(true);

  // Builder state + text drafts for every numeric input
  const [builderDraft, setBuilderDraft] = useState<CustomBuilderDraft | null>(null);
  const builderDraftRef = useRef<CustomBuilderDraft | null>(null);
  builderDraftRef.current = builderDraft;
  const [selectedBuilderSlotIdx, setSelectedBuilderSlotIdx] = useState<number>(0);
  const [builderFieldDrafts, setBuilderFieldDrafts] = useState<Record<string, string>>({});
  const builderFieldDraftsRef = useRef<Record<string, string>>({});
  const suppressBuilderBlurRef = useRef(false);

  // Search focus state for LIFO Escape
  const [searchFocused, setSearchFocused] = useState(false);
  const searchTextRef = useRef(store.searchText);
  searchTextRef.current = store.searchText;

  // Local exclusive feedback + concurrency/lifecycle refs
  const [localFeedback, setLocalFeedback] = useState<{
    kind: "alert" | "status";
    message: string;
  } | null>(null);
  const [seedBusy, setSeedBusy] = useState(false);
  const actionLockRef = useRef(false);
  const syncTokenRef = useRef(0);
  const mountedRef = useRef(true);
  const lastProjectKeyRef = useRef<string | null | undefined>(projectIdOverride);
  const lastLiveProjectIdRef = useRef<string | null>(projectIdOverride ?? null);

  // Subtitle track default quick bar state
  const subtitleOptions = useMemo(
    () => listAvailableSubtitleDefaultPresets(store.presets),
    [store.presets],
  );
  const [selectedSubtitlePresetId, setSelectedSubtitlePresetId] = useState<string>(
    () => subtitleOptions[0]?.id ?? "builtin_subtitle_standard_bottom",
  );
  const [applySubToExisting, setApplySubToExisting] = useState(false);

  const showLocalError = useCallback((message: string) => {
    if (!mountedRef.current) return;
    setLocalFeedback({ kind: "alert", message });
  }, []);

  const showLocalStatus = useCallback((message: string) => {
    if (!mountedRef.current) return;
    setLocalFeedback({ kind: "status", message });
  }, []);

  const clearAllFeedback = useCallback(() => {
    if (mountedRef.current) setLocalFeedback(null);
    scenePresetsStoreActions.clearFeedback();
  }, []);

  const setBuilderDraftValue = useCallback((key: string, value: string) => {
    builderFieldDraftsRef.current = { ...builderFieldDraftsRef.current, [key]: value };
    setBuilderFieldDrafts(builderFieldDraftsRef.current);
  }, []);

  const clearBuilderFieldDraft = useCallback((key: string) => {
    if (!(key in builderFieldDraftsRef.current)) return;
    const next = { ...builderFieldDraftsRef.current };
    delete next[key];
    builderFieldDraftsRef.current = next;
    setBuilderFieldDrafts(next);
  }, []);

  const updateBuilderDraftSync = useCallback(
    (updater: (prev: CustomBuilderDraft | null) => CustomBuilderDraft | null) => {
      const next = updater(builderDraftRef.current);
      builderDraftRef.current = next;
      setBuilderDraft(next);
    },
    [],
  );

  const resetAllDraftsForProjectSwitch = useCallback(() => {
    suppressCaptureBlurRef.current = true;
    suppressApplyBlurRef.current = false;
    suppressBuilderBlurRef.current = true;
    setCaptureOpen(false);
    setCaptureName("現在のシーン構成");
    captureNameRef.current = "現在のシーン構成";
    setCaptureStartSec("0");
    setCaptureEndSec("4");
    captureStartDraftRef.current = "0";
    captureEndDraftRef.current = "4";
    lastValidCaptureStartRef.current = "0";
    lastValidCaptureEndRef.current = "4";
    captureEndManualRef.current = false;
    updateBuilderDraftSync(() => null);
    setSelectedBuilderSlotIdx(0);
    builderFieldDraftsRef.current = {};
    setBuilderFieldDrafts({});
    setSlotAssetBindings({});
    setInsertAtSec("0");
    insertAtDraftRef.current = "0";
    lastValidInsertAtRef.current = "0";
    setSearchFocused(false);
    setLocalFeedback(null);
    scenePresetsStoreActions.clearFeedback();
  }, [updateBuilderDraftSync]);

  // Keep selectedSubtitlePresetId valid if subtitleOptions changes
  useEffect(() => {
    if (subtitleOptions.length === 0) {
      if (selectedSubtitlePresetId !== "") setSelectedSubtitlePresetId("");
      return;
    }
    if (!subtitleOptions.some((opt) => opt.id === selectedSubtitlePresetId)) {
      setSelectedSubtitlePresetId(subtitleOptions[0].id);
    }
  }, [subtitleOptions, selectedSubtitlePresetId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      syncTokenRef.current += 1;
      actionLockRef.current = false;
    };
  }, []);

  // Detect projectIdOverride prop changes (different ID or null) and reset drafts/feedback
  useEffect(() => {
    if (lastProjectKeyRef.current === projectIdOverride) return;
    lastProjectKeyRef.current = projectIdOverride;
    syncTokenRef.current += 1;
    lastLiveProjectIdRef.current = projectIdOverride ?? null;
    resetAllDraftsForProjectSwitch();
  }, [projectIdOverride, resetAllDraftsForProjectSwitch]);

  const syncLiveStudio = useCallback(async () => {
    if (
      projectIdOverride !== undefined ||
      mediaPoolOverride !== undefined ||
      timelineOverride !== undefined
    ) {
      if (projectIdOverride !== undefined) setLiveProjectId(projectIdOverride);
      if (mediaPoolOverride !== undefined) setLiveMediaPool([...mediaPoolOverride]);
      if (timelineOverride !== undefined) setLiveTimeline(timelineOverride);
      return;
    }
    const token = ++syncTokenRef.current;
    const bridge = getActiveStudioSessionBridge();
    if (!bridge) {
      if (!mountedRef.current || token !== syncTokenRef.current) return;
      if (lastLiveProjectIdRef.current !== null) {
        lastLiveProjectIdRef.current = null;
        resetAllDraftsForProjectSwitch();
      }
      setLiveProjectId(null);
      setLiveMediaPool([]);
      setLiveTimeline(null);
      return;
    }
    const pid = bridge.getProjectId();
    if (pid !== lastLiveProjectIdRef.current) {
      lastLiveProjectIdRef.current = pid;
      resetAllDraftsForProjectSwitch();
    }
    setLiveProjectId(pid);
    try {
      const [proj, tl] = await Promise.all([bridge.getProject(), bridge.getTimeline()]);
      if (!mountedRef.current || token !== syncTokenRef.current) return;
      if (proj) {
        if (proj.id !== lastLiveProjectIdRef.current) {
          lastLiveProjectIdRef.current = proj.id;
          resetAllDraftsForProjectSwitch();
        }
        setLiveProjectId(proj.id);
        setLiveMediaPool(proj.mediaPool);
      }
      if (tl) {
        setLiveTimeline(tl);
        if (tl.totalDurationMs > 0 && !captureEndManualRef.current) {
          const nextEnd = formatNumericDraft(Number((tl.totalDurationMs / 1000).toFixed(1)));
          captureEndDraftRef.current = nextEnd;
          lastValidCaptureEndRef.current = nextEnd;
          setCaptureEndSec(nextEnd);
        }
      }
    } catch (err) {
      if (!mountedRef.current || token !== syncTokenRef.current) return;
      const msg = err instanceof Error ? err.message : "現在の作品情報の同期に失敗しました";
      showLocalError(msg);
    }
  }, [
    mediaPoolOverride,
    projectIdOverride,
    timelineOverride,
    resetAllDraftsForProjectSwitch,
    showLocalError,
  ]);

  useEffect(() => {
    void scenePresetsStoreActions.refreshPresets();
    void syncLiveStudio();
    return subscribeActiveStudioSessionChange(() => {
      void syncLiveStudio();
    });
  }, [syncLiveStudio]);

  // Reset suppress blur flags after state settles when capture/builder re-opens
  useEffect(() => {
    if (captureOpen) {
      suppressCaptureBlurRef.current = false;
    }
  }, [captureOpen]);

  useEffect(() => {
    if (builderDraft) {
      suppressBuilderBlurRef.current = false;
    }
  }, [builderDraft]);

  // LIFO Escape: capture form (synchronously suppresses blur so invalid draft triggers no alert)
  useEffect(() => {
    if (!captureOpen) return;
    return registerModalEscapeHandler(() => {
      suppressCaptureBlurRef.current = true;
      setCaptureOpen(false);
      captureStartDraftRef.current = lastValidCaptureStartRef.current;
      captureEndDraftRef.current = lastValidCaptureEndRef.current;
      setCaptureStartSec(lastValidCaptureStartRef.current);
      setCaptureEndSec(lastValidCaptureEndRef.current);
    });
  }, [captureOpen]);

  // LIFO Escape: custom builder (synchronously suppresses blur and clears field drafts)
  useEffect(() => {
    if (!builderDraft) return;
    return registerModalEscapeHandler(() => {
      suppressBuilderBlurRef.current = true;
      builderFieldDraftsRef.current = {};
      setBuilderFieldDrafts({});
      updateBuilderDraftSync(() => null);
    });
  }, [builderDraft, updateBuilderDraftSync]);

  // LIFO Escape: search input (only while focused; clears query without blurring away unexpectedly)
  useEffect(() => {
    if (!searchFocused) return;
    return registerModalEscapeHandler(() => {
      if (searchTextRef.current.length > 0) {
        searchTextRef.current = "";
        scenePresetsStoreActions.setSearchText("");
      } else {
        setSearchFocused(false);
      }
    });
  }, [searchFocused]);

  const filteredPresets = useMemo(
    () => filterScenePresets(store.presets, store.searchText),
    [store.presets, store.searchText],
  );

  const selectedPreset = useMemo(
    () =>
      store.presets.find((p) => p.id === store.selectedPresetId) ??
      filteredPresets[0] ??
      store.presets[0] ??
      null,
    [filteredPresets, store.presets, store.selectedPresetId],
  );

  const visualMediaPool = useMemo(
    () =>
      liveMediaPool.filter(
        (asset) =>
          asset.kind === "image" ||
          asset.kind === "video" ||
          asset.kind === "psd" ||
          asset.kind === "model3d",
      ),
    [liveMediaPool],
  );

  // Keep apply duration and default slot bindings aligned with selectedPreset & visualMediaPool
  useEffect(() => {
    if (!selectedPreset) return;
    const nextDur = formatNumericDraft(
      Number((selectedPreset.defaultDurationMs / 1000).toFixed(2)),
    );
    durationDraftRef.current = nextDur;
    lastValidDurationRef.current = nextDur;
    setDurationSec(nextDur);
    setSlotAssetBindings((prev) => {
      const next: Record<string, string> = {};
      selectedPreset.slots.forEach((slot, idx) => {
        const existing = prev[slot.slotKey];
        if (existing && visualMediaPool.some((a) => a.id === existing)) {
          next[slot.slotKey] = existing;
        } else if (visualMediaPool.length > 0) {
          next[slot.slotKey] = visualMediaPool[idx % visualMediaPool.length].id;
        } else {
          next[slot.slotKey] = "";
        }
      });
      return next;
    });
  }, [selectedPreset, visualMediaPool]);

  const isBusy = store.busyAction !== null || seedBusy;

  const resolveTargetProjectId = (): string | null => {
    const pid = liveProjectId ?? getActiveStudioSessionBridge()?.getProjectId() ?? null;
    if (!pid || pid.trim().length === 0) {
      showLocalError(
        "対象プロジェクトが読み込まれていません。プロジェクトを開いてから実行してください",
      );
      return null;
    }
    return pid;
  };

  const handleAutoFillSlots = () => {
    if (isBusy || actionLockRef.current) return;
    if (!selectedPreset || visualMediaPool.length === 0) return;
    const next: Record<string, string> = {};
    selectedPreset.slots.forEach((slot, idx) => {
      const preferred = visualMediaPool.filter((asset) => {
        if (slot.acceptedKinds.includes("any")) return true;
        if (asset.kind === "image" || asset.kind === "psd") {
          return slot.acceptedKinds.includes("image");
        }
        return slot.acceptedKinds.includes(asset.kind);
      });
      const pool = preferred.length > 0 ? preferred : visualMediaPool;
      next[slot.slotKey] = pool[idx % pool.length].id;
    });
    setSlotAssetBindings(next);
  };

  const handleSeedDemoMedia = async () => {
    if (isBusy || actionLockRef.current) return;
    const bridge = getActiveStudioSessionBridge();
    if (!bridge) {
      showLocalError("スタジオ接続が利用できないため、サンプル素材を追加できませんでした");
      return;
    }
    const startToken = syncTokenRef.current;
    actionLockRef.current = true;
    setSeedBusy(true);
    setLocalFeedback(null);
    scenePresetsStoreActions.clearFeedback();
    try {
      const added = await bridge.addMediaAssets(DEMO_MEDIA_PATHS);
      if (!mountedRef.current || startToken !== syncTokenRef.current) return;
      if (!Array.isArray(added) || added.length === 0) {
        showLocalError("サンプル素材の追加に失敗しました（追加件数 0 件）");
        return;
      }
      await syncLiveStudio();
      if (mountedRef.current && startToken === syncTokenRef.current) {
        showLocalStatus(`サンプル素材を ${added.length} 件追加しました`);
      }
    } catch (err) {
      if (mountedRef.current && startToken === syncTokenRef.current) {
        const msg = err instanceof Error ? err.message : "サンプル素材の追加に失敗しました";
        showLocalError(msg);
      }
    } finally {
      actionLockRef.current = false;
      if (mountedRef.current) setSeedBusy(false);
    }
  };

  const commitCaptureStartField = (): number | null => {
    const parsed = parseStrictPresetNumber(captureStartDraftRef.current, {
      label: "開始 (秒)",
      min: 0,
      max: 86400,
    });
    if (!parsed.ok) {
      captureStartDraftRef.current = lastValidCaptureStartRef.current;
      setCaptureStartSec(lastValidCaptureStartRef.current);
      showLocalError(parsed.message);
      return null;
    }
    const formatted = formatNumericDraft(parsed.value);
    captureStartDraftRef.current = formatted;
    lastValidCaptureStartRef.current = formatted;
    setCaptureStartSec(formatted);
    return parsed.value;
  };

  const commitCaptureEndField = (): number | null => {
    const parsed = parseStrictPresetNumber(captureEndDraftRef.current, {
      label: "終了 (秒)",
      min: 0.1,
      max: 86400,
    });
    if (!parsed.ok) {
      captureEndDraftRef.current = lastValidCaptureEndRef.current;
      setCaptureEndSec(lastValidCaptureEndRef.current);
      showLocalError(parsed.message);
      return null;
    }
    const formatted = formatNumericDraft(parsed.value);
    captureEndDraftRef.current = formatted;
    lastValidCaptureEndRef.current = formatted;
    setCaptureEndSec(formatted);
    return parsed.value;
  };

  const commitInsertAtField = (): number | null => {
    const parsed = parseStrictPresetNumber(insertAtDraftRef.current, {
      label: "開始位置 (秒)",
      min: 0,
      max: 86400,
    });
    if (!parsed.ok) {
      insertAtDraftRef.current = lastValidInsertAtRef.current;
      setInsertAtSec(lastValidInsertAtRef.current);
      showLocalError(parsed.message);
      return null;
    }
    const formatted = formatNumericDraft(parsed.value);
    insertAtDraftRef.current = formatted;
    lastValidInsertAtRef.current = formatted;
    setInsertAtSec(formatted);
    return parsed.value;
  };

  const commitDurationField = (): number | null => {
    const parsed = parseStrictPresetNumber(durationDraftRef.current, {
      label: "尺 (秒)",
      min: 0.5,
      max: 3600,
    });
    if (!parsed.ok) {
      durationDraftRef.current = lastValidDurationRef.current;
      setDurationSec(lastValidDurationRef.current);
      showLocalError(parsed.message);
      return null;
    }
    const formatted = formatNumericDraft(parsed.value);
    durationDraftRef.current = formatted;
    lastValidDurationRef.current = formatted;
    setDurationSec(formatted);
    return parsed.value;
  };

  const handleApplyScene = async () => {
    if (isBusy || actionLockRef.current || !selectedPreset) return;
    if (visualMediaPool.length === 0) {
      showLocalError("メディアプールに素材がありません");
      return;
    }
    const insertVal = commitInsertAtField();
    if (insertVal === null) return;
    const durVal = commitDurationField();
    if (durVal === null) return;
    const projectId = resolveTargetProjectId();
    if (!projectId) return;

    const assetIds = selectedPreset.slots
      .map(
        (slot, idx) =>
          slotAssetBindings[slot.slotKey] ||
          visualMediaPool[idx % Math.max(1, visualMediaPool.length)]?.id ||
          "",
      )
      .filter((id) => id.length > 0);
    const parsedStartMs = Math.round(insertVal * 1000);
    const parsedDurMs = Math.round(durVal * 1000);
    const startToken = syncTokenRef.current;
    actionLockRef.current = true;
    setLocalFeedback(null);
    try {
      const result = await scenePresetsStoreActions.applyScenePreset(
        {
          projectId,
          presetId: selectedPreset.id,
          mediaAssetIds: assetIds,
          insertAtMs: parsedStartMs,
          durationMs: parsedDurMs,
          applySubtitleDefault: Boolean(selectedPreset.subtitleDefault && applySubtitleDefault),
        },
        timelineOverride || mediaPoolOverride
          ? { timeline: liveTimeline, mediaPool: liveMediaPool }
          : undefined,
      );
      if (!mountedRef.current || startToken !== syncTokenRef.current) return;
      if (!result) {
        showLocalError(
          getScenePresetsState().lastError ?? "シーンプリセットのタイムライン展開に失敗しました",
        );
        return;
      }
      await syncLiveStudio();
    } catch (err) {
      if (mountedRef.current && startToken === syncTokenRef.current) {
        showLocalError(err instanceof Error ? err.message : "シーンプリセットの展開に失敗しました");
      }
    } finally {
      actionLockRef.current = false;
    }
  };

  const handleCaptureTimelineRange = async () => {
    if (isBusy || actionLockRef.current) return;
    const nameCheck = validateScenePresetText(
      captureNameRef.current,
      "プリセット名",
      MAX_SCENE_NAME_LENGTH,
    );
    if (!nameCheck.ok) {
      showLocalError(nameCheck.message);
      return;
    }
    const startSecVal = commitCaptureStartField();
    if (startSecVal === null) return;
    const endSecVal = commitCaptureEndField();
    if (endSecVal === null) return;
    if (endSecVal - startSecVal < 0.1 - 1e-6) {
      showLocalError("終了 (秒) は開始 (秒) より 0.1 秒以上後を指定してください");
      return;
    }
    const projectId = resolveTargetProjectId();
    if (!projectId) return;

    const startMs = Math.round(startSecVal * 1000);
    const endMs = Math.round(endSecVal * 1000);
    const startToken = syncTokenRef.current;
    actionLockRef.current = true;
    setLocalFeedback(null);
    try {
      const captured = await scenePresetsStoreActions.captureTimelineRange(
        {
          projectId,
          startMs,
          endMs,
          id: slugifyScenePresetId(nameCheck.value, "scene_captured"),
          name: nameCheck.value,
          description: `タイムライン ${(startMs / 1000).toFixed(1)}s〜${(endMs / 1000).toFixed(1)}s から自動生成したシーン構成プリセット`,
          tags: ["scene", "captured", "custom"],
        },
        timelineOverride ?? undefined,
      );
      if (!mountedRef.current || startToken !== syncTokenRef.current) return;
      if (!captured) {
        showLocalError(
          getScenePresetsState().lastError ?? "タイムライン区間のプリセット化に失敗しました",
        );
        return;
      }
      suppressCaptureBlurRef.current = true;
      setCaptureOpen(false);
    } catch (err) {
      if (mountedRef.current && startToken === syncTokenRef.current) {
        showLocalError(
          err instanceof Error ? err.message : "タイムライン区間のプリセット化に失敗しました",
        );
      }
    } finally {
      actionLockRef.current = false;
    }
  };

  const handleApplySubtitleDefault = async () => {
    if (isBusy || actionLockRef.current) return;
    if (!selectedSubtitlePresetId) {
      showLocalError("適用する字幕トラック既定プリセットを選択してください");
      return;
    }
    const projectId = resolveTargetProjectId();
    if (!projectId) return;
    const startToken = syncTokenRef.current;
    actionLockRef.current = true;
    setLocalFeedback(null);
    try {
      const result = await scenePresetsStoreActions.applySubtitleDefault(
        {
          projectId,
          presetId: selectedSubtitlePresetId,
          trackId: null,
          applyToExistingCues: applySubToExisting,
        },
        timelineOverride ? { timeline: liveTimeline } : undefined,
      );
      if (!mountedRef.current || startToken !== syncTokenRef.current) return;
      if (!result) {
        showLocalError(
          getScenePresetsState().lastError ?? "字幕トラック既定デザインの設定に失敗しました",
        );
        return;
      }
      await syncLiveStudio();
    } catch (err) {
      if (mountedRef.current && startToken === syncTokenRef.current) {
        showLocalError(
          err instanceof Error ? err.message : "字幕トラック既定デザインの設定に失敗しました",
        );
      }
    } finally {
      actionLockRef.current = false;
    }
  };

  const handleDeleteSelectedPreset = async () => {
    if (isBusy || actionLockRef.current || !selectedPreset || selectedPreset.isBuiltin) return;
    const startToken = syncTokenRef.current;
    actionLockRef.current = true;
    setLocalFeedback(null);
    try {
      const ok = await scenePresetsStoreActions.deletePreset(selectedPreset.id);
      if (!mountedRef.current || startToken !== syncTokenRef.current) return;
      if (!ok) {
        showLocalError(getScenePresetsState().lastError ?? "シーンプリセットの削除に失敗しました");
      }
    } catch (err) {
      if (mountedRef.current && startToken === syncTokenRef.current) {
        showLocalError(err instanceof Error ? err.message : "シーンプリセットの削除に失敗しました");
      }
    } finally {
      actionLockRef.current = false;
    }
  };

  const builderPreviewPreset = useMemo<Pick<
    SceneCompositionPresetDto_Serialize,
    "slots" | "overlays" | "sceneColorGrade" | "subtitleDefault"
  > | null>(() => {
    if (!builderDraft) return null;
    const subOpt = subtitleOptions.find((opt) => opt.id === builderDraft.subtitlePresetId);
    const subtitleDefault: PresetSubtitleTemplateDto | undefined = subOpt
      ? {
          fontFamily: subOpt.style.fontFamily,
          fontSize: subOpt.style.fontSize,
          fontWeight: subOpt.style.fontWeight,
          colorHex: subOpt.style.colorHex,
          outlineColorHex: subOpt.style.outlineColorHex,
          outlineWidth: subOpt.style.outlineWidth ?? 2,
          backgroundHex: subOpt.style.backgroundHex,
          backgroundOpacity: subOpt.style.backgroundOpacity ?? 0.45,
          position: subOpt.style.position,
          offsetX: subOpt.style.offsetX ?? 0,
          offsetY: subOpt.style.offsetY ?? 0,
          letterSpacing: subOpt.style.letterSpacing ?? 0,
          animation: subOpt.style.animation,
        }
      : undefined;
    const sceneColorGrade: PresetColorTemplateDto | undefined = builderDraft.enableColorGrade
      ? {
          exposure: 0,
          contrast: builderDraft.contrast,
          highlights: -0.04,
          shadows: -0.08,
          saturation: -0.05,
          temperature: builderDraft.temperature,
          tint: 0,
        }
      : undefined;
    return {
      slots: builderDraft.slots,
      overlays: builderDraft.overlays,
      ...(sceneColorGrade ? { sceneColorGrade } : {}),
      ...(subtitleDefault ? { subtitleDefault } : {}),
    };
  }, [builderDraft, subtitleOptions]);

  const handleSaveBuilder = async () => {
    const activeDraft = builderDraftRef.current;
    if (!activeDraft || isBusy || actionLockRef.current) return;

    const nameCheck = validateScenePresetText(
      activeDraft.name,
      "プリセット名",
      MAX_SCENE_NAME_LENGTH,
    );
    if (!nameCheck.ok) {
      showLocalError(nameCheck.message);
      return;
    }

    const descCheck = validateScenePresetText(
      activeDraft.description,
      "説明",
      MAX_SCENE_DESC_LENGTH,
      { allowEmpty: true },
    );
    if (!descCheck.ok) {
      showLocalError(descCheck.message);
      return;
    }

    const durRaw =
      builderFieldDraftsRef.current.defaultDurationSec ??
      formatNumericDraft(activeDraft.defaultDurationSec);
    const durCheck = parseStrictPresetNumber(durRaw, {
      label: "全体の尺 (秒)",
      min: 0.5,
      max: 3600,
    });
    if (!durCheck.ok) {
      clearBuilderFieldDraft("defaultDurationSec");
      showLocalError(durCheck.message);
      return;
    }

    if (activeDraft.slots.length === 0) {
      showLocalError("スロットを 1 個以上追加してください");
      return;
    }

    const seenKeys = new Set<string>();
    const validatedSlots: SceneSlotSpecDto_Serialize[] = [];
    for (let i = 0; i < activeDraft.slots.length; i += 1) {
      const slot = activeDraft.slots[i];
      if (!slot.slotKey.trim() || seenKeys.has(slot.slotKey)) {
        showLocalError(`スロットキーが不正または重複しています（#${i + 1}）`);
        return;
      }
      seenKeys.add(slot.slotKey);
      const labelCheck = validateScenePresetText(
        slot.label,
        `スロット #${i + 1} のラベル`,
        MAX_SLOT_LABEL_LENGTH,
      );
      if (!labelCheck.ok) {
        showLocalError(labelCheck.message);
        return;
      }
      const resolveSlotNum = (
        field: string,
        fallback: number,
        opts: {
          label: string;
          min: number;
          max: number;
          integer?: boolean;
          allowNegative?: boolean;
        },
      ): PresetValidationResult<number> => {
        const key = `slot_${i}_${field}`;
        if (!(key in builderFieldDraftsRef.current)) {
          if (!Number.isFinite(fallback)) {
            return { ok: false, message: `スロット #${i + 1} の${opts.label}が無効です` };
          }
          return { ok: true, value: fallback };
        }
        const parsed = parseStrictPresetNumber(builderFieldDraftsRef.current[key], {
          ...opts,
          label: `スロット #${i + 1} の${opts.label}`,
        });
        clearBuilderFieldDraft(key);
        return parsed;
      };
      const zRes = resolveSlotNum("zOrder", slot.zOrder, {
        label: "重ね順 (Z)",
        min: 0,
        max: 99,
        integer: true,
      });
      if (!zRes.ok) {
        showLocalError(zRes.message);
        return;
      }
      const offRes = resolveSlotNum("startOffsetMs", slot.startOffsetMs, {
        label: "開始時間差 (ms)",
        min: 0,
        max: 600000,
        integer: true,
      });
      if (!offRes.ok) {
        showLocalError(offRes.message);
        return;
      }
      const pxRes = resolveSlotNum("posX", slot.posX ?? 0, {
        label: "X位置",
        min: -1,
        max: 1,
        allowNegative: true,
      });
      if (!pxRes.ok) {
        showLocalError(pxRes.message);
        return;
      }
      const pyRes = resolveSlotNum("posY", slot.posY ?? 0, {
        label: "Y位置",
        min: -1,
        max: 1,
        allowNegative: true,
      });
      if (!pyRes.ok) {
        showLocalError(pyRes.message);
        return;
      }
      const scRes = resolveSlotNum("scale", slot.scale ?? 1, {
        label: "拡大率",
        min: 0.1,
        max: 3,
      });
      if (!scRes.ok) {
        showLocalError(scRes.message);
        return;
      }
      const cwRes = resolveSlotNum("cropW", slot.crop?.width ?? 1, {
        label: "クロップ幅",
        min: 0.1,
        max: 1,
      });
      if (!cwRes.ok) {
        showLocalError(cwRes.message);
        return;
      }
      const chRes = resolveSlotNum("cropH", slot.crop?.height ?? 1, {
        label: "クロップ高",
        min: 0.1,
        max: 1,
      });
      if (!chRes.ok) {
        showLocalError(chRes.message);
        return;
      }
      const ent = detectSlotEntranceKind(slot);
      const nextCrop =
        cwRes.value >= 0.999 && chRes.value >= 0.999
          ? undefined
          : {
              shape: "rectangle" as const,
              x: Number(((1 - cwRes.value) / 2).toFixed(3)),
              y: Number(((1 - chRes.value) / 2).toFixed(3)),
              width: cwRes.value,
              height: chRes.value,
              cornerRadius: 0,
              feather: 0,
              gradientAngleDeg: 0,
              invert: false,
              fitCover: false,
            };
      validatedSlots.push({
        ...slot,
        label: labelCheck.value,
        zOrder: zRes.value,
        startOffsetMs: offRes.value,
        posX: pxRes.value,
        posY: pyRes.value,
        scale: scRes.value,
        crop: nextCrop,
        keyframes:
          ent === "none"
            ? slot.keyframes
            : buildSlotEntranceKeyframes(ent, pxRes.value, pyRes.value, scRes.value),
      });
    }

    const contrastRaw =
      builderFieldDraftsRef.current.contrast ?? formatNumericDraft(activeDraft.contrast);
    const contrastCheck = parseStrictPresetNumber(contrastRaw, {
      label: "コントラスト",
      min: -1,
      max: 1,
      allowNegative: true,
    });
    if (activeDraft.enableColorGrade && !contrastCheck.ok) {
      clearBuilderFieldDraft("contrast");
      showLocalError(contrastCheck.message);
      return;
    }

    const tempRaw =
      builderFieldDraftsRef.current.temperature ?? formatNumericDraft(activeDraft.temperature);
    const tempCheck = parseStrictPresetNumber(tempRaw, {
      label: "暖色",
      min: -1,
      max: 1,
      allowNegative: true,
    });
    if (activeDraft.enableColorGrade && !tempCheck.ok) {
      clearBuilderFieldDraft("temperature");
      showLocalError(tempCheck.message);
      return;
    }

    const id = activeDraft.isEditingExisting
      ? activeDraft.id
      : slugifyScenePresetId(nameCheck.value, "scene_custom");
    const subOpt = subtitleOptions.find((opt) => opt.id === activeDraft.subtitlePresetId);
    const subtitleDefault: PresetSubtitleTemplateDto | null = subOpt
      ? {
          fontFamily: subOpt.style.fontFamily,
          fontSize: subOpt.style.fontSize,
          fontWeight: subOpt.style.fontWeight,
          colorHex: subOpt.style.colorHex,
          outlineColorHex: subOpt.style.outlineColorHex,
          outlineWidth: subOpt.style.outlineWidth ?? 2,
          backgroundHex: subOpt.style.backgroundHex,
          backgroundOpacity: subOpt.style.backgroundOpacity ?? 0.45,
          position: subOpt.style.position,
          offsetX: subOpt.style.offsetX ?? 0,
          offsetY: subOpt.style.offsetY ?? 0,
          letterSpacing: subOpt.style.letterSpacing ?? 0,
          animation: subOpt.style.animation,
        }
      : null;

    const payload: SceneCompositionPresetDto_Deserialize = {
      id,
      name: nameCheck.value,
      description: descCheck.value,
      isBuiltin: false,
      tags: ["scene", "custom", `${validatedSlots.length}slots`],
      defaultDurationMs: Math.round(durCheck.value * 1000),
      slots: validatedSlots.map((slot) => ({
        ...slot,
        crop: slot.crop ?? null,
        colorGrade: slot.colorGrade ?? null,
        fitMode: slot.fitMode ?? null,
        blendMode: slot.blendMode ?? null,
        durationMs: slot.durationMs ?? null,
        transitionIn: slot.transitionIn ?? null,
        transitionDurationMs: slot.transitionDurationMs ?? null,
      })),
      overlays: activeDraft.overlays,
      sceneColorGrade: activeDraft.enableColorGrade
        ? {
            exposure: 0,
            contrast: contrastCheck.ok ? contrastCheck.value : activeDraft.contrast,
            highlights: -0.04,
            shadows: -0.08,
            saturation: -0.05,
            temperature: tempCheck.ok ? tempCheck.value : activeDraft.temperature,
            tint: 0,
          }
        : null,
      subtitleDefault,
    };

    const startToken = syncTokenRef.current;
    actionLockRef.current = true;
    setLocalFeedback(null);
    try {
      const saved = await scenePresetsStoreActions.savePreset(payload);
      if (!mountedRef.current || startToken !== syncTokenRef.current) return;
      if (!saved) {
        showLocalError(getScenePresetsState().lastError ?? "シーンプリセットの保存に失敗しました");
        return;
      }
      suppressBuilderBlurRef.current = true;
      builderFieldDraftsRef.current = {};
      setBuilderFieldDrafts({});
      updateBuilderDraftSync(() => null);
    } catch (err) {
      if (mountedRef.current && startToken === syncTokenRef.current) {
        showLocalError(err instanceof Error ? err.message : "シーンプリセットの保存に失敗しました");
      }
    } finally {
      actionLockRef.current = false;
    }
  };

  const toggleBuilderOverlay = (
    kind: "film_strip_frame" | "cinema_letterbox" | "split_h" | "split_v",
  ) => {
    if (isBusy || actionLockRef.current) return;
    updateBuilderDraftSync((prev) => {
      if (!prev) return prev;
      if (kind === "film_strip_frame") {
        const has = prev.overlays.some((o) => o.kind === "film_strip_frame");
        return {
          ...prev,
          overlays: has
            ? prev.overlays.filter((o) => o.kind !== "film_strip_frame")
            : [
                ...prev.overlays,
                {
                  kind: "film_strip_frame",
                  edge: "top_bottom",
                  barRatio: 0.12,
                  frameColorHex: "#0d0d0f",
                  holeColorHex: "#f2efe9",
                  holeCount: 10,
                  borderPx: 2,
                },
              ],
        };
      }
      if (kind === "cinema_letterbox") {
        const has = prev.overlays.some((o) => o.kind === "cinema_letterbox");
        return {
          ...prev,
          overlays: has
            ? prev.overlays.filter((o) => o.kind !== "cinema_letterbox")
            : [
                ...prev.overlays,
                {
                  kind: "cinema_letterbox",
                  aspectRatio: 2.35,
                  colorHex: "#000000",
                  opacity: 1,
                },
              ],
        };
      }
      const orientation = kind === "split_v" ? "vertical" : "horizontal";
      const has = prev.overlays.some(
        (o) => o.kind === "split_divider" && o.orientation === orientation,
      );
      return {
        ...prev,
        overlays: has
          ? prev.overlays.filter(
              (o) => !(o.kind === "split_divider" && o.orientation === orientation),
            )
          : [
              ...prev.overlays,
              {
                kind: "split_divider",
                orientation,
                positions: [0.5],
                thicknessPx: 4,
                colorHex: "#0d0d0f",
              },
            ],
      };
    });
  };

  const updateBuilderSlot = (
    idx: number,
    updater: (slot: SceneSlotSpecDto_Serialize) => SceneSlotSpecDto_Serialize,
  ) => {
    updateBuilderDraftSync((prev) => {
      if (!prev) return prev;
      const nextSlots = prev.slots.map((s, i) => (i === idx ? updater(s) : s));
      return { ...prev, slots: nextSlots };
    });
  };

  const activeBuilderSlot =
    builderDraft?.slots[selectedBuilderSlotIdx] ?? builderDraft?.slots[0] ?? null;

  const customCount = useMemo(
    () => store.presets.filter((p) => !p.isBuiltin).length,
    [store.presets],
  );

  // Exclusive single-banner priority: localError > store.lastError > localStatus > store.statusMessage
  const activeBanner: { kind: "alert" | "status"; message: string } | null =
    localFeedback?.kind === "alert"
      ? localFeedback
      : store.lastError
        ? { kind: "alert", message: store.lastError }
        : localFeedback?.kind === "status"
          ? localFeedback
          : store.statusMessage
            ? { kind: "status", message: store.statusMessage }
            : null;

  const getBuilderSlotFieldValue = (field: string, fallback: number): string => {
    const key = `slot_${selectedBuilderSlotIdx}_${field}`;
    return key in builderFieldDrafts ? builderFieldDrafts[key] : formatNumericDraft(fallback);
  };

  const commitBuilderSlotNumber = (
    field: string,
    opts: { label: string; min: number; max: number; integer?: boolean; allowNegative?: boolean },
    onValid: (val: number) => void,
  ) => {
    const key = `slot_${selectedBuilderSlotIdx}_${field}`;
    if (!(key in builderFieldDraftsRef.current)) return;
    const raw = builderFieldDraftsRef.current[key];
    const parsed = parseStrictPresetNumber(raw, opts);
    clearBuilderFieldDraft(key);
    if (!parsed.ok) {
      showLocalError(parsed.message);
      return;
    }
    onValid(parsed.value);
  };

  const commitBuilderTopNumber = (
    key: "defaultDurationSec" | "contrast" | "temperature",
    opts: { label: string; min: number; max: number; allowNegative?: boolean },
    onValid: (val: number) => void,
  ) => {
    if (!(key in builderFieldDraftsRef.current)) return;
    const raw = builderFieldDraftsRef.current[key];
    const parsed = parseStrictPresetNumber(raw, opts);
    clearBuilderFieldDraft(key);
    if (!parsed.ok) {
      showLocalError(parsed.message);
      return;
    }
    onValid(parsed.value);
  };

  return (
    <div
      data-testid="scene-composition-presets-panel"
      className={`flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      {/* Top Toolbar: Actions + Counts */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="scene-preset-new-btn"
            disabled={isBusy}
            onClick={() => {
              if (isBusy || actionLockRef.current) return;
              builderFieldDraftsRef.current = {};
              setBuilderFieldDrafts({});
              updateBuilderDraftSync(() => createEmptyBuilderDraft());
              setSelectedBuilderSlotIdx(0);
            }}
            className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] enabled:hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Plus className="h-3 w-3 shrink-0" />
            <span>新規作成</span>
          </button>
          <button
            type="button"
            data-testid="scene-preset-capture-toggle-btn"
            aria-expanded={captureOpen}
            disabled={isBusy}
            onClick={() => {
              if (isBusy || actionLockRef.current) return;
              setCaptureOpen((open) => {
                if (open) {
                  suppressCaptureBlurRef.current = true;
                  captureStartDraftRef.current = lastValidCaptureStartRef.current;
                  captureEndDraftRef.current = lastValidCaptureEndRef.current;
                  setCaptureStartSec(lastValidCaptureStartRef.current);
                  setCaptureEndSec(lastValidCaptureEndRef.current);
                }
                return !open;
              });
            }}
            className={`flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              captureOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Clapperboard className="h-3 w-3 shrink-0" />
            <span>タイムライン区間をプリセット化</span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 text-[10px] text-[var(--text-muted)] tabular-nums">
          <span>標準 4</span>
          <span>/</span>
          <span>独自 {customCount}</span>
        </div>
      </div>

      {/* Collapsible 1-Click Timeline Range Capture Bar */}
      {captureOpen && (
        <div
          data-testid="scene-preset-capture-form"
          className="border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2"
        >
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold text-[var(--text-primary)]">
              現在のタイムライン区間をシーンプリセット化
            </span>
            <button
              type="button"
              aria-label="プリセット化フォームを閉じる"
              disabled={isBusy}
              onClick={() => {
                if (isBusy || actionLockRef.current) return;
                suppressCaptureBlurRef.current = true;
                setCaptureOpen(false);
                captureStartDraftRef.current = lastValidCaptureStartRef.current;
                captureEndDraftRef.current = lastValidCaptureEndRef.current;
                setCaptureStartSec(lastValidCaptureStartRef.current);
                setCaptureEndSec(lastValidCaptureEndRef.current);
              }}
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-[160px] flex-1 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>プリセット名</span>
              <input
                type="text"
                data-testid="scene-capture-name-input"
                disabled={isBusy}
                value={captureName}
                onChange={(e) => {
                  const next = e.target.value;
                  captureNameRef.current = next;
                  setCaptureName(next);
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e) || e.repeat) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleCaptureTimelineRange();
                  }
                }}
                placeholder="例: イントロ3段スライド"
                className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              />
            </label>
            <label className="w-[74px] shrink-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>開始 (秒)</span>
              <input
                type="text"
                inputMode="decimal"
                data-testid="scene-capture-start-input"
                disabled={isBusy}
                value={captureStartSec}
                onChange={(e) => {
                  suppressCaptureBlurRef.current = false;
                  const next = e.target.value;
                  captureStartDraftRef.current = next;
                  setCaptureStartSec(next);
                }}
                onBlur={() => {
                  if (suppressCaptureBlurRef.current) {
                    suppressCaptureBlurRef.current = false;
                    return;
                  }
                  commitCaptureStartField();
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e) || e.repeat) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    suppressCaptureBlurRef.current = true;
                    commitCaptureStartField();
                  }
                }}
                className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[11px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              />
            </label>
            <label className="w-[74px] shrink-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>終了 (秒)</span>
              <input
                type="text"
                inputMode="decimal"
                data-testid="scene-capture-end-input"
                disabled={isBusy}
                value={captureEndSec}
                onChange={(e) => {
                  suppressCaptureBlurRef.current = false;
                  const next = e.target.value;
                  captureEndManualRef.current = true;
                  captureEndDraftRef.current = next;
                  setCaptureEndSec(next);
                }}
                onBlur={() => {
                  if (suppressCaptureBlurRef.current) {
                    suppressCaptureBlurRef.current = false;
                    return;
                  }
                  commitCaptureEndField();
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e) || e.repeat) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    suppressCaptureBlurRef.current = true;
                    commitCaptureEndField();
                  }
                }}
                className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[11px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              />
            </label>
            <button
              type="button"
              data-testid="scene-preset-capture-submit-btn"
              disabled={isBusy}
              onClick={() => void handleCaptureTimelineRange()}
              className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] enabled:hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Check className="h-3 w-3 shrink-0" />
              <span>区間を保存</span>
            </button>
          </div>
        </div>
      )}

      {/* Exclusive Single Feedback Status / Error Strip */}
      {activeBanner && (
        <div
          role={activeBanner.kind === "alert" ? "alert" : "status"}
          data-testid={
            activeBanner.kind === "alert"
              ? "scene-presets-error-banner"
              : "scene-presets-status-banner"
          }
          className={`flex items-center justify-between gap-2 border-b px-2.5 py-1.5 text-[10px] ${
            activeBanner.kind === "alert"
              ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          <span className="min-w-0 flex-1 leading-snug">{activeBanner.message}</span>
          <button
            type="button"
            aria-label="通知を閉じる"
            onClick={clearAllFeedback}
            className="shrink-0 rounded-[2px] p-0.5 hover:bg-[var(--bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Main Split Studio Workspace */}
      <div className="flex min-h-0 flex-1 flex-col divide-y divide-[var(--border-default)] overflow-hidden md:flex-row md:divide-x md:divide-y-0">
        {/* Left Column: Search + Scene Preset Cards */}
        <div className="flex min-h-0 flex-col md:w-[310px] md:shrink-0">
          <div className="border-b border-[var(--border-subtle)] px-2 py-1.5">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-muted)]" />
              <input
                type="search"
                aria-label="シーン構成プリセットを検索"
                placeholder="シーン検索（縦3段 / フィルム / 黒帯）"
                value={store.searchText}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setSearchFocused(false)}
                onChange={(e) => {
                  const next = e.target.value;
                  searchTextRef.current = next;
                  scenePresetsStoreActions.setSearchText(next);
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e) || e.repeat) return;
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (searchTextRef.current.length > 0) {
                      searchTextRef.current = "";
                      scenePresetsStoreActions.setSearchText("");
                    } else {
                      setSearchFocused(false);
                    }
                  }
                }}
                className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pr-6 pl-7 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              {store.searchText && (
                <button
                  type="button"
                  aria-label="シーン検索をクリア"
                  onClick={() => {
                    searchTextRef.current = "";
                    scenePresetsStoreActions.setSearchText("");
                  }}
                  className="absolute right-1.5 flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {filteredPresets.length === 0 ? (
              <div className="rounded-[2px] border border-dashed border-[var(--border-default)] px-3 py-6 text-center text-[10px] text-[var(--text-muted)]">
                条件に一致するシーン構成が見つかりませんでした。
              </div>
            ) : (
              <ul
                data-testid="scene-presets-list"
                aria-label="シーン構成プリセット一覧"
                className="space-y-1.5"
              >
                {filteredPresets.map((preset) => {
                  const isSelected = selectedPreset?.id === preset.id && !builderDraft;
                  return (
                    <li
                      key={preset.id}
                      data-scene-preset-card={preset.id}
                      className={`rounded-[2px] border transition-colors ${
                        isSelected
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          if (isBusy || actionLockRef.current) return;
                          suppressBuilderBlurRef.current = true;
                          builderFieldDraftsRef.current = {};
                          setBuilderFieldDrafts({});
                          updateBuilderDraftSync(() => null);
                          scenePresetsStoreActions.selectPreset(preset.id);
                        }}
                        className="flex w-full items-start gap-2 p-1.5 text-left focus:outline-none disabled:cursor-not-allowed disabled:opacity-100"
                      >
                        <SceneLayoutSvgPreview
                          preset={preset}
                          compact={true}
                          className="h-[54px] w-[96px]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                              {preset.name}
                            </span>
                            <span
                              className={`shrink-0 rounded-[2px] border px-1 py-0 text-[10px] font-semibold ${
                                preset.isBuiltin
                                  ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                              }`}
                            >
                              {preset.isBuiltin ? "標準" : "独自"}
                            </span>
                          </div>
                          <p className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-[var(--text-secondary)]">
                            {preset.description}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-[var(--text-muted)] tabular-nums">
                            <span className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[var(--text-secondary)]">
                              {preset.slots.length}スロット
                            </span>
                            <span>{(preset.defaultDurationMs / 1000).toFixed(1)}秒</span>
                            {preset.overlays.length > 0 && (
                              <span className="rounded-[2px] bg-[var(--tone-amber-bg)] px-1 text-[var(--tone-amber-fg)]">
                                装飾枠
                              </span>
                            )}
                            {preset.sceneColorGrade && (
                              <span className="rounded-[2px] bg-[var(--tone-cyan-bg)] px-1 text-[var(--tone-cyan-fg)]">
                                色調
                              </span>
                            )}
                            {preset.subtitleDefault && (
                              <span className="rounded-[2px] bg-[var(--tone-purple-bg)] px-1 text-[var(--tone-purple-fg)]">
                                既定字幕
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        {/* Right Column: Visual Stage + Slot Apply OR General N-Slot Custom Builder + Subtitle Default Bar */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
            {builderDraft && builderPreviewPreset ? (
              /* General N-Slot Custom Scene Builder */
              <div data-testid="scene-preset-builder" className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                    <h3 className="text-[11px] font-semibold text-[var(--text-primary)]">
                      {builderDraft.isEditingExisting
                        ? "カスタムシーン構成を編集"
                        : "新規 Nスロット・シーン構成ビルダー"}
                    </h3>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="scene-builder-cancel-btn"
                      disabled={isBusy}
                      onClick={() => {
                        if (isBusy || actionLockRef.current) return;
                        suppressBuilderBlurRef.current = true;
                        builderFieldDraftsRef.current = {};
                        setBuilderFieldDrafts({});
                        updateBuilderDraftSync(() => null);
                      }}
                      className="h-[24px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      キャンセル
                    </button>
                    <button
                      type="button"
                      data-testid="scene-builder-save-btn"
                      disabled={isBusy}
                      onClick={() => void handleSaveBuilder()}
                      className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] enabled:hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <Check className="h-3 w-3 shrink-0" />
                      <span>プリセットを保存</span>
                    </button>
                  </div>
                </div>

                {/* Live Real-time Stage Preview */}
                <div className="flex justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] p-1.5">
                  <SceneLayoutSvgPreview
                    preset={builderPreviewPreset}
                    highlightedSlotKey={activeBuilderSlot?.slotKey ?? null}
                    className="h-[112px] w-[200px]"
                  />
                </div>

                {/* Metadata */}
                <div className="grid grid-cols-3 gap-2">
                  <label className="col-span-2 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                    <span>プリセット名</span>
                    <input
                      type="text"
                      data-testid="scene-builder-name-input"
                      disabled={isBusy}
                      value={builderDraft.name}
                      onChange={(e) =>
                        updateBuilderDraftSync((prev) =>
                          prev ? { ...prev, name: e.target.value } : prev,
                        )
                      }
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e) || e.repeat) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleSaveBuilder();
                        }
                      }}
                      className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                  <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                    <span>全体の尺 (秒)</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      data-testid="scene-builder-duration-input"
                      disabled={isBusy}
                      value={
                        "defaultDurationSec" in builderFieldDrafts
                          ? builderFieldDrafts.defaultDurationSec
                          : formatNumericDraft(builderDraft.defaultDurationSec)
                      }
                      onChange={(e) => {
                        suppressBuilderBlurRef.current = false;
                        setBuilderDraftValue("defaultDurationSec", e.target.value);
                      }}
                      onBlur={() => {
                        if (suppressBuilderBlurRef.current) {
                          suppressBuilderBlurRef.current = false;
                          return;
                        }
                        commitBuilderTopNumber(
                          "defaultDurationSec",
                          { label: "全体の尺 (秒)", min: 0.5, max: 3600 },
                          (val) =>
                            updateBuilderDraftSync((prev) =>
                              prev ? { ...prev, defaultDurationSec: val } : prev,
                            ),
                        );
                      }}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e) || e.repeat) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          suppressBuilderBlurRef.current = true;
                          commitBuilderTopNumber(
                            "defaultDurationSec",
                            { label: "全体の尺 (秒)", min: 0.5, max: 3600 },
                            (val) =>
                              updateBuilderDraftSync((prev) =>
                                prev ? { ...prev, defaultDurationSec: val } : prev,
                              ),
                          );
                        }
                      }}
                      className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                </div>

                {/* Unbounded N-Slot List */}
                <div className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span
                      data-testid="scene-builder-slot-count"
                      className="text-[10px] font-semibold text-[var(--text-primary)]"
                    >
                      スロット構成（{builderDraft.slots.length}個・無制限に追加可）
                    </span>
                    <button
                      type="button"
                      data-testid="scene-builder-add-slot-btn"
                      onClick={() => {
                        if (isBusy || actionLockRef.current) return;
                        const prevLen = builderDraftRef.current?.slots.length ?? 0;
                        updateBuilderDraftSync((prev) => {
                          if (!prev) return prev;
                          const used = new Set(prev.slots.map((s) => s.slotKey));
                          let seq = prev.slots.length + 1;
                          while (used.has(`slot_${seq}`)) {
                            seq += 1;
                          }
                          const nextSlot = {
                            ...createNewSlotDraft(prev.slots.length),
                            slotKey: `slot_${seq}`,
                            label: `スロット ${seq}`,
                          };
                          return { ...prev, slots: [...prev.slots, nextSlot] };
                        });
                        setSelectedBuilderSlotIdx(prevLen);
                      }}
                      disabled={isBusy}
                      className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] enabled:hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <Plus className="h-3 w-3 shrink-0" />
                      <span>スロット追加</span>
                    </button>
                  </div>

                  {/* Slot Selector Pills */}
                  <div className="mb-2 flex flex-wrap gap-1">
                    {builderDraft.slots.map((slot, idx) => {
                      const active = idx === selectedBuilderSlotIdx;
                      return (
                        <button
                          key={slot.slotKey}
                          type="button"
                          data-builder-slot-tab={idx}
                          onClick={() => setSelectedBuilderSlotIdx(idx)}
                          className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] ${
                            active
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          <span>{`#${idx + 1} ${slot.label}`}</span>
                          <span className="text-[10px] text-[var(--text-muted)]">
                            Z{slot.zOrder}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Active Slot Property Editor */}
                  {activeBuilderSlot && (
                    <div
                      data-testid="scene-builder-slot-editor"
                      className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                          選択中スロット #{selectedBuilderSlotIdx + 1} の詳細設定
                        </span>
                        <button
                          type="button"
                          data-testid="scene-builder-remove-slot-btn"
                          disabled={isBusy || builderDraft.slots.length <= 1}
                          onClick={() => {
                            if (isBusy || actionLockRef.current) return;
                            builderFieldDraftsRef.current = {};
                            setBuilderFieldDrafts({});
                            updateBuilderDraftSync((prev) => {
                              if (!prev || prev.slots.length <= 1) return prev;
                              const next = prev.slots.filter(
                                (_, i) => i !== selectedBuilderSlotIdx,
                              );
                              return { ...prev, slots: next };
                            });
                            setSelectedBuilderSlotIdx((i) => Math.max(0, i - 1));
                          }}
                          className="flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 text-[10px] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          <Trash2 className="h-2.5 w-2.5 shrink-0" />
                          <span>削除</span>
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                        <label className="col-span-2 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                          <span>ラベル</span>
                          <input
                            type="text"
                            data-testid="scene-builder-slot-label"
                            disabled={isBusy}
                            value={activeBuilderSlot.label}
                            onChange={(e) =>
                              updateBuilderSlot(selectedBuilderSlotIdx, (s) => ({
                                ...s,
                                label: e.target.value,
                              }))
                            }
                            onKeyDown={(e) => {
                              if (isImeComposingKeyEvent(e) || e.repeat) return;
                              if (e.key === "Enter") {
                                e.preventDefault();
                                const currentSlot =
                                  builderDraftRef.current?.slots[selectedBuilderSlotIdx] ??
                                  activeBuilderSlot;
                                const check = validateScenePresetText(
                                  currentSlot.label,
                                  `スロット #${selectedBuilderSlotIdx + 1} のラベル`,
                                  MAX_SLOT_LABEL_LENGTH,
                                );
                                if (!check.ok) showLocalError(check.message);
                              }
                            }}
                            className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          />
                        </label>
                        <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                          <span>重ね順 (Z)</span>
                          <input
                            type="text"
                            inputMode="numeric"
                            data-testid="scene-builder-slot-z-input"
                            disabled={isBusy}
                            value={getBuilderSlotFieldValue("zOrder", activeBuilderSlot.zOrder)}
                            onChange={(e) => {
                              suppressBuilderBlurRef.current = false;
                              setBuilderDraftValue(
                                `slot_${selectedBuilderSlotIdx}_zOrder`,
                                e.target.value,
                              );
                            }}
                            onBlur={() => {
                              if (suppressBuilderBlurRef.current) {
                                suppressBuilderBlurRef.current = false;
                                return;
                              }
                              commitBuilderSlotNumber(
                                "zOrder",
                                { label: "重ね順 (Z)", min: 0, max: 99, integer: true },
                                (val) =>
                                  updateBuilderSlot(selectedBuilderSlotIdx, (s) => ({
                                    ...s,
                                    zOrder: val,
                                  })),
                              );
                            }}
                            onKeyDown={(e) => {
                              if (isImeComposingKeyEvent(e) || e.repeat) return;
                              if (e.key === "Enter") {
                                e.preventDefault();
                                suppressBuilderBlurRef.current = true;
                                commitBuilderSlotNumber(
                                  "zOrder",
                                  { label: "重ね順 (Z)", min: 0, max: 99, integer: true },
                                  (val) =>
                                    updateBuilderSlot(selectedBuilderSlotIdx, (s) => ({
                                      ...s,
                                      zOrder: val,
                                    })),
                                );
                              }
                            }}
                            className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          />
                        </label>
                        <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                          <span>開始時間差 (ms)</span>
                          <input
                            type="text"
                            inputMode="numeric"
                            data-testid="scene-builder-slot-offset-input"
                            disabled={isBusy}
                            value={getBuilderSlotFieldValue(
                              "startOffsetMs",
                              activeBuilderSlot.startOffsetMs,
                            )}
                            onChange={(e) => {
                              suppressBuilderBlurRef.current = false;
                              setBuilderDraftValue(
                                `slot_${selectedBuilderSlotIdx}_startOffsetMs`,
                                e.target.value,
                              );
                            }}
                            onBlur={() => {
                              if (suppressBuilderBlurRef.current) {
                                suppressBuilderBlurRef.current = false;
                                return;
                              }
                              commitBuilderSlotNumber(
                                "startOffsetMs",
                                { label: "開始時間差 (ms)", min: 0, max: 600000, integer: true },
                                (val) =>
                                  updateBuilderSlot(selectedBuilderSlotIdx, (s) => ({
                                    ...s,
                                    startOffsetMs: val,
                                  })),
                              );
                            }}
                            onKeyDown={(e) => {
                              if (isImeComposingKeyEvent(e) || e.repeat) return;
                              if (e.key === "Enter") {
                                e.preventDefault();
                                suppressBuilderBlurRef.current = true;
                                commitBuilderSlotNumber(
                                  "startOffsetMs",
                                  { label: "開始時間差 (ms)", min: 0, max: 600000, integer: true },
                                  (val) =>
                                    updateBuilderSlot(selectedBuilderSlotIdx, (s) => ({
                                      ...s,
                                      startOffsetMs: val,
                                    })),
                                );
                              }
                            }}
                            className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          />
                        </label>

                        <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                          <span>X位置</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            data-testid="scene-builder-slot-posx-input"
                            disabled={isBusy}
                            value={getBuilderSlotFieldValue("posX", activeBuilderSlot.posX ?? 0)}
                            onChange={(e) => {
                              suppressBuilderBlurRef.current = false;
                              setBuilderDraftValue(
                                `slot_${selectedBuilderSlotIdx}_posX`,
                                e.target.value,
                              );
                            }}
                            onBlur={() => {
                              if (suppressBuilderBlurRef.current) {
                                suppressBuilderBlurRef.current = false;
                                return;
                              }
                              commitBuilderSlotNumber(
                                "posX",
                                { label: "X位置", min: -1, max: 1, allowNegative: true },
                                (posX) =>
                                  updateBuilderSlot(selectedBuilderSlotIdx, (s) => {
                                    const ent = detectSlotEntranceKind(s);
                                    return {
                                      ...s,
                                      posX,
                                      keyframes:
                                        ent === "none"
                                          ? s.keyframes
                                          : buildSlotEntranceKeyframes(
                                              ent,
                                              posX,
                                              s.posY ?? 0,
                                              s.scale ?? 1,
                                            ),
                                    };
                                  }),
                              );
                            }}
                            onKeyDown={(e) => {
                              if (isImeComposingKeyEvent(e) || e.repeat) return;
                              if (e.key === "Enter") {
                                e.preventDefault();
                                suppressBuilderBlurRef.current = true;
                                commitBuilderSlotNumber(
                                  "posX",
                                  { label: "X位置", min: -1, max: 1, allowNegative: true },
                                  (posX) =>
                                    updateBuilderSlot(selectedBuilderSlotIdx, (s) => {
                                      const ent = detectSlotEntranceKind(s);
                                      return {
                                        ...s,
                                        posX,
                                        keyframes:
                                          ent === "none"
                                            ? s.keyframes
                                            : buildSlotEntranceKeyframes(
                                                ent,
                                                posX,
                                                s.posY ?? 0,
                                                s.scale ?? 1,
                                              ),
                                      };
                                    }),
                                );
                              }
                            }}
                            className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          />
                        </label>
                        <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                          <span>Y位置</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            data-testid="scene-builder-slot-posy-input"
                            disabled={isBusy}
                            value={getBuilderSlotFieldValue("posY", activeBuilderSlot.posY ?? 0)}
                            onChange={(e) => {
                              suppressBuilderBlurRef.current = false;
                              setBuilderDraftValue(
                                `slot_${selectedBuilderSlotIdx}_posY`,
                                e.target.value,
                              );
                            }}
                            onBlur={() => {
                              if (suppressBuilderBlurRef.current) {
                                suppressBuilderBlurRef.current = false;
                                return;
                              }
                              commitBuilderSlotNumber(
                                "posY",
                                { label: "Y位置", min: -1, max: 1, allowNegative: true },
                                (posY) =>
                                  updateBuilderSlot(selectedBuilderSlotIdx, (s) => {
                                    const ent = detectSlotEntranceKind(s);
                                    return {
                                      ...s,
                                      posY,
                                      keyframes:
                                        ent === "none"
                                          ? s.keyframes
                                          : buildSlotEntranceKeyframes(
                                              ent,
                                              s.posX ?? 0,
                                              posY,
                                              s.scale ?? 1,
                                            ),
                                    };
                                  }),
                              );
                            }}
                            onKeyDown={(e) => {
                              if (isImeComposingKeyEvent(e) || e.repeat) return;
                              if (e.key === "Enter") {
                                e.preventDefault();
                                suppressBuilderBlurRef.current = true;
                                commitBuilderSlotNumber(
                                  "posY",
                                  { label: "Y位置", min: -1, max: 1, allowNegative: true },
                                  (posY) =>
                                    updateBuilderSlot(selectedBuilderSlotIdx, (s) => {
                                      const ent = detectSlotEntranceKind(s);
                                      return {
                                        ...s,
                                        posY,
                                        keyframes:
                                          ent === "none"
                                            ? s.keyframes
                                            : buildSlotEntranceKeyframes(
                                                ent,
                                                s.posX ?? 0,
                                                posY,
                                                s.scale ?? 1,
                                              ),
                                      };
                                    }),
                                );
                              }
                            }}
                            className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          />
                        </label>
                        <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                          <span>拡大率</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            data-testid="scene-builder-slot-scale-input"
                            disabled={isBusy}
                            value={getBuilderSlotFieldValue("scale", activeBuilderSlot.scale ?? 1)}
                            onChange={(e) => {
                              suppressBuilderBlurRef.current = false;
                              setBuilderDraftValue(
                                `slot_${selectedBuilderSlotIdx}_scale`,
                                e.target.value,
                              );
                            }}
                            onBlur={() => {
                              if (suppressBuilderBlurRef.current) {
                                suppressBuilderBlurRef.current = false;
                                return;
                              }
                              commitBuilderSlotNumber(
                                "scale",
                                { label: "拡大率", min: 0.1, max: 3 },
                                (scale) =>
                                  updateBuilderSlot(selectedBuilderSlotIdx, (s) => ({
                                    ...s,
                                    scale,
                                  })),
                              );
                            }}
                            onKeyDown={(e) => {
                              if (isImeComposingKeyEvent(e) || e.repeat) return;
                              if (e.key === "Enter") {
                                e.preventDefault();
                                suppressBuilderBlurRef.current = true;
                                commitBuilderSlotNumber(
                                  "scale",
                                  { label: "拡大率", min: 0.1, max: 3 },
                                  (scale) =>
                                    updateBuilderSlot(selectedBuilderSlotIdx, (s) => ({
                                      ...s,
                                      scale,
                                    })),
                                );
                              }
                            }}
                            className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          />
                        </label>
                        <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                          <span>素材種別</span>
                          <select
                            disabled={isBusy}
                            value={activeBuilderSlot.acceptedKinds.join(",")}
                            onChange={(e) =>
                              updateBuilderSlot(selectedBuilderSlotIdx, (s) => ({
                                ...s,
                                acceptedKinds: e.target.value.split(","),
                              }))
                            }
                            className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)]"
                          >
                            <option value="image,video">画像 / 動画</option>
                            <option value="image">画像のみ</option>
                            <option value="video">動画のみ</option>
                            <option value="model3d">3Dモデル</option>
                            <option value="any">すべて</option>
                          </select>
                        </label>

                        <label className="col-span-2 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                          <span>登場アニメ</span>
                          <select
                            data-testid="scene-builder-slot-entrance"
                            disabled={isBusy}
                            value={detectSlotEntranceKind(activeBuilderSlot)}
                            onChange={(e) => {
                              const kind = e.target.value as SlotEntranceAnimationKind;
                              updateBuilderSlot(selectedBuilderSlotIdx, (s) => ({
                                ...s,
                                keyframes: buildSlotEntranceKeyframes(
                                  kind,
                                  s.posX ?? 0,
                                  s.posY ?? 0,
                                  s.scale ?? 1,
                                ),
                              }));
                            }}
                            className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
                          >
                            {(
                              [
                                "none",
                                "from_left",
                                "from_right",
                                "from_bottom",
                                "fade_in",
                                "pop_in",
                              ] as const
                            ).map((kind) => (
                              <option key={kind} value={kind}>
                                {formatSlotEntranceLabelJa(kind)}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                          <span>クロップ幅</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            data-testid="scene-builder-slot-cropw-input"
                            disabled={isBusy}
                            value={getBuilderSlotFieldValue(
                              "cropW",
                              activeBuilderSlot.crop?.width ?? 1,
                            )}
                            onChange={(e) => {
                              suppressBuilderBlurRef.current = false;
                              setBuilderDraftValue(
                                `slot_${selectedBuilderSlotIdx}_cropW`,
                                e.target.value,
                              );
                            }}
                            onBlur={() => {
                              if (suppressBuilderBlurRef.current) {
                                suppressBuilderBlurRef.current = false;
                                return;
                              }
                              commitBuilderSlotNumber(
                                "cropW",
                                { label: "クロップ幅", min: 0.1, max: 1 },
                                (w) =>
                                  updateBuilderSlot(selectedBuilderSlotIdx, (s) => ({
                                    ...s,
                                    crop:
                                      w >= 0.999 && (s.crop?.height ?? 1) >= 0.999
                                        ? undefined
                                        : {
                                            shape: "rectangle",
                                            x: Number(((1 - w) / 2).toFixed(3)),
                                            y: s.crop?.y ?? 0,
                                            width: w,
                                            height: s.crop?.height ?? 1,
                                            cornerRadius: 0,
                                            feather: 0,
                                            gradientAngleDeg: 0,
                                            invert: false,
                                            fitCover: false,
                                          },
                                  })),
                              );
                            }}
                            onKeyDown={(e) => {
                              if (isImeComposingKeyEvent(e) || e.repeat) return;
                              if (e.key === "Enter") {
                                e.preventDefault();
                                suppressBuilderBlurRef.current = true;
                                commitBuilderSlotNumber(
                                  "cropW",
                                  { label: "クロップ幅", min: 0.1, max: 1 },
                                  (w) =>
                                    updateBuilderSlot(selectedBuilderSlotIdx, (s) => ({
                                      ...s,
                                      crop:
                                        w >= 0.999 && (s.crop?.height ?? 1) >= 0.999
                                          ? undefined
                                          : {
                                              shape: "rectangle",
                                              x: Number(((1 - w) / 2).toFixed(3)),
                                              y: s.crop?.y ?? 0,
                                              width: w,
                                              height: s.crop?.height ?? 1,
                                              cornerRadius: 0,
                                              feather: 0,
                                              gradientAngleDeg: 0,
                                              invert: false,
                                              fitCover: false,
                                            },
                                    })),
                                );
                              }
                            }}
                            className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          />
                        </label>
                        <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                          <span>クロップ高</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            data-testid="scene-builder-slot-croph-input"
                            disabled={isBusy}
                            value={getBuilderSlotFieldValue(
                              "cropH",
                              activeBuilderSlot.crop?.height ?? 1,
                            )}
                            onChange={(e) => {
                              suppressBuilderBlurRef.current = false;
                              setBuilderDraftValue(
                                `slot_${selectedBuilderSlotIdx}_cropH`,
                                e.target.value,
                              );
                            }}
                            onBlur={() => {
                              if (suppressBuilderBlurRef.current) {
                                suppressBuilderBlurRef.current = false;
                                return;
                              }
                              commitBuilderSlotNumber(
                                "cropH",
                                { label: "クロップ高", min: 0.1, max: 1 },
                                (h) =>
                                  updateBuilderSlot(selectedBuilderSlotIdx, (s) => ({
                                    ...s,
                                    crop:
                                      h >= 0.999 && (s.crop?.width ?? 1) >= 0.999
                                        ? undefined
                                        : {
                                            shape: "rectangle",
                                            x: s.crop?.x ?? 0,
                                            y: Number(((1 - h) / 2).toFixed(3)),
                                            width: s.crop?.width ?? 1,
                                            height: h,
                                            cornerRadius: 0,
                                            feather: 0,
                                            gradientAngleDeg: 0,
                                            invert: false,
                                            fitCover: false,
                                          },
                                  })),
                              );
                            }}
                            onKeyDown={(e) => {
                              if (isImeComposingKeyEvent(e) || e.repeat) return;
                              if (e.key === "Enter") {
                                e.preventDefault();
                                suppressBuilderBlurRef.current = true;
                                commitBuilderSlotNumber(
                                  "cropH",
                                  { label: "クロップ高", min: 0.1, max: 1 },
                                  (h) =>
                                    updateBuilderSlot(selectedBuilderSlotIdx, (s) => ({
                                      ...s,
                                      crop:
                                        h >= 0.999 && (s.crop?.width ?? 1) >= 0.999
                                          ? undefined
                                          : {
                                              shape: "rectangle",
                                              x: s.crop?.x ?? 0,
                                              y: Number(((1 - h) / 2).toFixed(3)),
                                              width: s.crop?.width ?? 1,
                                              height: h,
                                              cornerRadius: 0,
                                              feather: 0,
                                              gradientAngleDeg: 0,
                                              invert: false,
                                              fitCover: false,
                                            },
                                    })),
                                );
                              }
                            }}
                            className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          />
                        </label>
                      </div>
                    </div>
                  )}
                </div>

                {/* Overlays, Scene Color Grade & Subtitle Default */}
                <div className="space-y-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                      装飾オーバーレイ:
                    </span>
                    <button
                      type="button"
                      data-testid="scene-builder-toggle-filmstrip"
                      disabled={isBusy}
                      onClick={() => toggleBuilderOverlay("film_strip_frame")}
                      className={`h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border px-2 text-[10px] ${
                        builderDraft.overlays.some((o) => o.kind === "film_strip_frame")
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      35mmフィルム枠
                    </button>
                    <button
                      type="button"
                      data-testid="scene-builder-toggle-letterbox"
                      disabled={isBusy}
                      onClick={() => toggleBuilderOverlay("cinema_letterbox")}
                      className={`h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border px-2 text-[10px] ${
                        builderDraft.overlays.some((o) => o.kind === "cinema_letterbox")
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      シネマ黒帯 2.35:1
                    </button>
                    <button
                      type="button"
                      data-testid="scene-builder-toggle-split-h"
                      disabled={isBusy}
                      onClick={() => toggleBuilderOverlay("split_h")}
                      className={`h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border px-2 text-[10px] ${
                        builderDraft.overlays.some(
                          (o) => o.kind === "split_divider" && o.orientation === "horizontal",
                        )
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      横分割線
                    </button>
                    <button
                      type="button"
                      data-testid="scene-builder-toggle-split-v"
                      disabled={isBusy}
                      onClick={() => toggleBuilderOverlay("split_v")}
                      className={`h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border px-2 text-[10px] ${
                        builderDraft.overlays.some(
                          (o) => o.kind === "split_divider" && o.orientation === "vertical",
                        )
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      縦分割線
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border-subtle)] pt-1.5 text-[10px]">
                    <label className="flex shrink-0 items-center gap-1.5 text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        disabled={isBusy}
                        checked={builderDraft.enableColorGrade}
                        onChange={(e) =>
                          updateBuilderDraftSync((prev) =>
                            prev ? { ...prev, enableColorGrade: e.target.checked } : prev,
                          )
                        }
                      />
                      <span>シーン全体色調</span>
                    </label>
                    {builderDraft.enableColorGrade && (
                      <>
                        <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                          <span>コントラスト</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            data-testid="scene-builder-contrast-input"
                            disabled={isBusy}
                            value={
                              "contrast" in builderFieldDrafts
                                ? builderFieldDrafts.contrast
                                : formatNumericDraft(builderDraft.contrast)
                            }
                            onChange={(e) => {
                              suppressBuilderBlurRef.current = false;
                              setBuilderDraftValue("contrast", e.target.value);
                            }}
                            onBlur={() => {
                              if (suppressBuilderBlurRef.current) {
                                suppressBuilderBlurRef.current = false;
                                return;
                              }
                              commitBuilderTopNumber(
                                "contrast",
                                { label: "コントラスト", min: -1, max: 1, allowNegative: true },
                                (contrast) =>
                                  updateBuilderDraftSync((prev) =>
                                    prev ? { ...prev, contrast } : prev,
                                  ),
                              );
                            }}
                            onKeyDown={(e) => {
                              if (isImeComposingKeyEvent(e) || e.repeat) return;
                              if (e.key === "Enter") {
                                e.preventDefault();
                                suppressBuilderBlurRef.current = true;
                                commitBuilderTopNumber(
                                  "contrast",
                                  { label: "コントラスト", min: -1, max: 1, allowNegative: true },
                                  (contrast) =>
                                    updateBuilderDraftSync((prev) =>
                                      prev ? { ...prev, contrast } : prev,
                                    ),
                                );
                              }
                            }}
                            className="h-[20px] w-[54px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          />
                        </label>
                        <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                          <span>暖色</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            data-testid="scene-builder-temp-input"
                            disabled={isBusy}
                            value={
                              "temperature" in builderFieldDrafts
                                ? builderFieldDrafts.temperature
                                : formatNumericDraft(builderDraft.temperature)
                            }
                            onChange={(e) => {
                              suppressBuilderBlurRef.current = false;
                              setBuilderDraftValue("temperature", e.target.value);
                            }}
                            onBlur={() => {
                              if (suppressBuilderBlurRef.current) {
                                suppressBuilderBlurRef.current = false;
                                return;
                              }
                              commitBuilderTopNumber(
                                "temperature",
                                { label: "暖色", min: -1, max: 1, allowNegative: true },
                                (temperature) =>
                                  updateBuilderDraftSync((prev) =>
                                    prev ? { ...prev, temperature } : prev,
                                  ),
                              );
                            }}
                            onKeyDown={(e) => {
                              if (isImeComposingKeyEvent(e) || e.repeat) return;
                              if (e.key === "Enter") {
                                e.preventDefault();
                                suppressBuilderBlurRef.current = true;
                                commitBuilderTopNumber(
                                  "temperature",
                                  { label: "暖色", min: -1, max: 1, allowNegative: true },
                                  (temperature) =>
                                    updateBuilderDraftSync((prev) =>
                                      prev ? { ...prev, temperature } : prev,
                                    ),
                                );
                              }
                            }}
                            className="h-[20px] w-[54px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          />
                        </label>
                      </>
                    )}
                  </div>

                  <label className="flex items-center gap-2 border-t border-[var(--border-subtle)] pt-1.5 text-[10px] text-[var(--text-secondary)]">
                    <span className="shrink-0">既定字幕プリセット:</span>
                    <select
                      disabled={isBusy}
                      value={builderDraft.subtitlePresetId}
                      onChange={(e) =>
                        updateBuilderDraftSync((prev) =>
                          prev ? { ...prev, subtitlePresetId: e.target.value } : prev,
                        )
                      }
                      className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
                    >
                      <option value="">設定しない</option>
                      {subtitleOptions.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
            ) : selectedPreset ? (
              /* Selected Preset Inspector + Media Asset Binding + 1-Click Apply */
              <div data-testid="scene-preset-apply-panel" className="space-y-2.5">
                {/* Header & Preset Actions */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                      <h3 className="text-[12px] font-semibold text-[var(--text-primary)]">
                        {selectedPreset.name}
                      </h3>
                      <span
                        className={`shrink-0 rounded-[2px] border px-1 text-[10px] font-semibold ${
                          selectedPreset.isBuiltin
                            ? "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                            : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                        }`}
                      >
                        {selectedPreset.isBuiltin ? "標準" : "独自"}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[10px] leading-snug text-[var(--text-secondary)]">
                      {selectedPreset.description}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {selectedPreset.isBuiltin ? (
                      <button
                        type="button"
                        data-testid="scene-preset-duplicate-edit-btn"
                        disabled={isBusy}
                        onClick={() => {
                          if (isBusy || actionLockRef.current) return;
                          builderFieldDraftsRef.current = {};
                          setBuilderFieldDrafts({});
                          updateBuilderDraftSync(() =>
                            createBuilderDraftFromPreset(selectedPreset, true),
                          );
                          setSelectedBuilderSlotIdx(0);
                        }}
                        className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Copy className="h-3 w-3 shrink-0" />
                        <span>複製して編集</span>
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          data-testid="scene-preset-edit-btn"
                          disabled={isBusy}
                          onClick={() => {
                            if (isBusy || actionLockRef.current) return;
                            builderFieldDraftsRef.current = {};
                            setBuilderFieldDrafts({});
                            updateBuilderDraftSync(() =>
                              createBuilderDraftFromPreset(selectedPreset, false),
                            );
                            setSelectedBuilderSlotIdx(0);
                          }}
                          className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          <Pencil className="h-3 w-3 shrink-0" />
                          <span>編集</span>
                        </button>
                        <button
                          type="button"
                          data-testid="scene-preset-delete-btn"
                          disabled={isBusy}
                          onClick={() => void handleDeleteSelectedPreset()}
                          className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 text-[10px] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          <Trash2 className="h-3 w-3 shrink-0" />
                          <span>削除</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Live Large SVG Composition Stage */}
                <div className="flex flex-col items-center gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] p-2">
                  <SceneLayoutSvgPreview preset={selectedPreset} className="h-[158px] w-[280px]" />
                  <div className="flex flex-wrap items-center justify-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                    <span className="rounded-[2px] bg-[var(--bg-surface)] px-1.5 py-0.5">
                      スロット {selectedPreset.slots.length}個
                    </span>
                    {selectedPreset.overlays.map((ov) => (
                      <span
                        key={overlaySemanticKey(ov)}
                        className="inline-flex items-center gap-1 rounded-[2px] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[var(--tone-amber-fg)]"
                      >
                        <Film className="h-2.5 w-2.5 shrink-0" />
                        {formatOverlaySummaryJa(ov)}
                      </span>
                    ))}
                    {selectedPreset.sceneColorGrade && (
                      <span className="rounded-[2px] bg-[var(--tone-cyan-bg)] px-1.5 py-0.5 text-[var(--tone-cyan-fg)]">
                        全体色調（コントラスト{" "}
                        {(selectedPreset.sceneColorGrade.contrast ?? 0) >= 0 ? "+" : ""}
                        {Math.round((selectedPreset.sceneColorGrade.contrast ?? 0) * 100)}%）
                      </span>
                    )}
                    {selectedPreset.subtitleDefault && (
                      <span className="rounded-[2px] bg-[var(--tone-purple-bg)] px-1.5 py-0.5 text-[var(--tone-purple-fg)]">
                        既定字幕: {selectedPreset.subtitleDefault.fontFamily}
                      </span>
                    )}
                  </div>
                </div>

                {/* Slot Media Pool Asset Binding */}
                <div className="space-y-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                      素材を差し替えてタイムラインへ展開
                    </span>
                    <div className="flex items-center gap-1.5">
                      {visualMediaPool.length === 0 && (
                        <button
                          type="button"
                          data-testid="scene-preset-seed-demo-media-btn"
                          disabled={isBusy}
                          onClick={() => void handleSeedDemoMedia()}
                          className="h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] enabled:hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          {seedBusy ? "追加中..." : "サンプル素材をプールへ追加"}
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid="scene-preset-autofill-btn"
                        disabled={isBusy || visualMediaPool.length === 0}
                        onClick={handleAutoFillSlots}
                        className="h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        自動割り当て
                      </button>
                    </div>
                  </div>

                  {visualMediaPool.length === 0 ? (
                    <p className="rounded-[2px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-2 text-[10px] text-[var(--text-muted)]">
                      現在のプロジェクトのメディアプールに画像・動画がありません。メディアを追加するか「サンプル素材をプールへ追加」を押してください。
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {selectedPreset.slots.map((slot, idx) => {
                        const arrow = formatSlotEntranceArrow(detectSlotEntranceKind(slot));
                        return (
                          <div
                            key={slot.slotKey}
                            className="flex items-center gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1"
                          >
                            <div className="min-w-[115px] max-w-[155px] shrink-0">
                              <div className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                                {`${idx + 1}. ${slot.label}`}
                              </div>
                              <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)] tabular-nums">
                                <span>Z{slot.zOrder}</span>
                                {slot.startOffsetMs > 0 && <span>+{slot.startOffsetMs}ms</span>}
                                {arrow && <span>{arrow}</span>}
                                <span>{formatAcceptedKindsJa(slot.acceptedKinds)}</span>
                              </div>
                            </div>
                            <select
                              aria-label={`${slot.label}の素材`}
                              data-slot-media-select={slot.slotKey}
                              value={slotAssetBindings[slot.slotKey] ?? ""}
                              onChange={(e) =>
                                setSlotAssetBindings((prev) => ({
                                  ...prev,
                                  [slot.slotKey]: e.target.value,
                                }))
                              }
                              className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                            >
                              {visualMediaPool.map((asset) => (
                                <option key={asset.id} value={asset.id}>
                                  {asset.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Placement Controls + Apply CTA */}
                  <div className="flex flex-wrap items-end justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="w-[78px] shrink-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                        <span>開始位置 (秒)</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          data-testid="scene-apply-insert-sec"
                          disabled={isBusy}
                          value={insertAtSec}
                          onChange={(e) => {
                            suppressApplyBlurRef.current = false;
                            const next = e.target.value;
                            insertAtDraftRef.current = next;
                            setInsertAtSec(next);
                          }}
                          onBlur={() => {
                            if (suppressApplyBlurRef.current) {
                              suppressApplyBlurRef.current = false;
                              return;
                            }
                            commitInsertAtField();
                          }}
                          onKeyDown={(e) => {
                            if (isImeComposingKeyEvent(e) || e.repeat) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              suppressApplyBlurRef.current = true;
                              commitInsertAtField();
                            }
                          }}
                          className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        />
                      </label>
                      {typeof playheadMsOverride === "number" && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            if (isBusy) return;
                            const next = formatNumericDraft(
                              Number((Math.max(0, playheadMsOverride) / 1000).toFixed(2)),
                            );
                            insertAtDraftRef.current = next;
                            lastValidInsertAtRef.current = next;
                            setInsertAtSec(next);
                            setLocalFeedback((prev) => (prev?.kind === "alert" ? null : prev));
                          }}
                          className="h-[24px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          再生位置
                        </button>
                      )}
                      <label className="w-[72px] shrink-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                        <span>尺 (秒)</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          data-testid="scene-apply-duration-sec"
                          disabled={isBusy}
                          value={durationSec}
                          onChange={(e) => {
                            suppressApplyBlurRef.current = false;
                            const next = e.target.value;
                            durationDraftRef.current = next;
                            setDurationSec(next);
                          }}
                          onBlur={() => {
                            if (suppressApplyBlurRef.current) {
                              suppressApplyBlurRef.current = false;
                              return;
                            }
                            commitDurationField();
                          }}
                          onKeyDown={(e) => {
                            if (isImeComposingKeyEvent(e) || e.repeat) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              suppressApplyBlurRef.current = true;
                              commitDurationField();
                            }
                          }}
                          className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        />
                      </label>
                      {selectedPreset.subtitleDefault && (
                        <label className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                          <input
                            type="checkbox"
                            disabled={isBusy}
                            checked={applySubtitleDefault}
                            onChange={(e) => setApplySubtitleDefault(e.target.checked)}
                          />
                          <span>字幕既定も同時適用</span>
                        </label>
                      )}
                    </div>

                    <button
                      type="button"
                      data-testid="scene-preset-apply-btn"
                      disabled={isBusy || visualMediaPool.length === 0}
                      onClick={() => void handleApplyScene()}
                      className="flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 text-[10px] font-semibold text-[var(--text-primary)] enabled:hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <Play className="h-3 w-3 shrink-0" />
                      <span>タイムラインへ一括展開</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* Docked Subtitle Track Default Preset Quick Bar */}
          <div
            data-testid="scene-subtitle-default-bar"
            className="shrink-0 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2"
          >
            <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold text-[var(--text-primary)]">
              <Subtitles className="h-3.5 w-3.5 shrink-0 text-[var(--tone-amber-fg)]" />
              <span>字幕トラックの既定デザイン設定</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <select
                aria-label="字幕トラック既定プリセット"
                data-testid="scene-subtitle-default-select"
                value={selectedSubtitlePresetId}
                onChange={(e) => setSelectedSubtitlePresetId(e.target.value)}
                className="h-[24px] min-w-[150px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              >
                {subtitleOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.name}
                  </option>
                ))}
              </select>
              <label className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  data-testid="scene-subtitle-apply-existing-checkbox"
                  checked={applySubToExisting}
                  onChange={(e) => setApplySubToExisting(e.target.checked)}
                />
                <span>既存字幕へも一括反映</span>
              </label>
              <button
                type="button"
                data-testid="scene-subtitle-default-apply-btn"
                disabled={isBusy}
                onClick={() => void handleApplySubtitleDefault()}
                className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--accent-tint)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Check className="h-3 w-3 shrink-0" />
                <span>既定に設定</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
