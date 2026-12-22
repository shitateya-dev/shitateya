export type ImageSequenceGapPolicy = "leave_blank" | "hold_previous" | "substitute_path";

export interface ParsedSequenceFilename {
  prefix: string;
  number: number;
  padWidth: number;
  suffix: string;
  extension: string;
}

export interface ImageSequenceFrameEntry {
  number: number;
  path: string;
}

export interface ImageSequenceSpec {
  id: string;
  clipId: string;
  trackId: string;
  name: string;
  prefix: string;
  padWidth: number;
  startNumber: number;
  endNumber: number;
  totalSlots: number;
  frames: ImageSequenceFrameEntry[];
  missingIndices: number[];
  gapPolicy: ImageSequenceGapPolicy;
  substitutePath: string | null;
}

export type ResolvedSequenceSlot =
  | {
      slotIndex: number;
      number: number;
      kind: "image";
      path: string;
      isMissingSlot: false;
    }
  | {
      slotIndex: number;
      number: number;
      kind: "blank";
      isMissingSlot: true;
    }
  | {
      slotIndex: number;
      number: number;
      kind: "hold_previous";
      path: string;
      heldFromNumber: number;
      isMissingSlot: true;
    }
  | {
      slotIndex: number;
      number: number;
      kind: "substitute";
      path: string;
      isMissingSlot: true;
    };

export interface TransparentPngExportPlan {
  outputDir: string;
  prefix: string;
  startNumber: number;
  padWidth: number;
  transparentBackground: boolean;
  frameCount: number;
  plannedPaths: string[];
}

export const MAX_IMAGE_SEQUENCE_SLOTS = 1_000_000;

export function extractBaseName(pathOrName: string): string {
  const parts = pathOrName.split(/[\\/]/);
  return parts[parts.length - 1] ?? pathOrName;
}

export function isPngFilename(pathOrName: string): boolean {
  const base = extractBaseName(pathOrName).trim();
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return false;
  return base.slice(dot + 1).toLowerCase() === "png";
}

export function parseSequenceFilename(pathOrName: string): ParsedSequenceFilename | null {
  const base = extractBaseName(pathOrName).trim();
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return null;
  const stem = base.slice(0, dot);
  const ext = base.slice(dot + 1).toLowerCase();
  if (ext !== "png" || stem.length === 0) return null;

  let end = stem.length;
  while (end > 0 && !isAsciiDigit(stem.charCodeAt(end - 1))) {
    end -= 1;
  }
  if (end === 0) return null;

  let start = end;
  while (start > 0 && isAsciiDigit(stem.charCodeAt(start - 1))) {
    start -= 1;
  }

  const digits = stem.slice(start, end);
  const parsedNum = Number.parseInt(digits, 10);
  if (!Number.isSafeInteger(parsedNum) || parsedNum < 0) return null;

  const padWidth = digits.length > 1 && digits.startsWith("0") ? digits.length : 0;
  return {
    prefix: stem.slice(0, start),
    number: parsedNum,
    padWidth,
    suffix: stem.slice(end),
    extension: ext,
  };
}

export function formatSequenceFilename(prefix: string, number: number, padWidth: number): string {
  const safePrefix = prefix.trim().length > 0 ? prefix : "frame_";
  const numStr = padWidth > 0 ? String(number).padStart(padWidth, "0") : String(number);
  return `${safePrefix}${numStr}.png`;
}

export function buildImageSequenceFromPaths(
  paths: readonly string[],
  options: {
    id?: string;
    clipId?: string;
    trackId?: string;
    name?: string;
    gapPolicy?: ImageSequenceGapPolicy;
    substitutePath?: string | null;
  } = {},
): ImageSequenceSpec {
  if (paths.length === 0) {
    throw new Error("連番PNGの読み込みには1枚以上の透過PNGファイルが必要です");
  }

  const byNumber = new Map<number, string>();
  let detectedPrefix: string | null = null;
  let detectedPadWidth = 0;

  for (const raw of paths) {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new Error("連番PNGのファイルパスが空です");
    }
    const parsed = parseSequenceFilename(trimmed);
    if (!parsed) {
      throw new Error(`番号付きのPNGファイル名として解析できません: ${extractBaseName(trimmed)}`);
    }
    if (byNumber.has(parsed.number)) {
      throw new Error(`連番番号 ${parsed.number} が重複しています`);
    }
    if (detectedPrefix === null) {
      detectedPrefix = parsed.prefix;
    }
    if (parsed.padWidth > detectedPadWidth) {
      detectedPadWidth = parsed.padWidth;
    }
    byNumber.set(parsed.number, trimmed);
  }

  const sortedNumbers = [...byNumber.keys()].sort((a, b) => a - b);
  const startNumber = sortedNumbers[0];
  const endNumber = sortedNumbers[sortedNumbers.length - 1];
  const totalSlots = endNumber - startNumber + 1;

  if (totalSlots <= 0 || totalSlots > MAX_IMAGE_SEQUENCE_SLOTS) {
    throw new Error(`連番PNGの番号範囲が不正です (${startNumber}..=${endNumber})`);
  }

  const frames: ImageSequenceFrameEntry[] = sortedNumbers.map((number) => ({
    number,
    path: byNumber.get(number) ?? "",
  }));

  const missingIndices: number[] = [];
  for (let n = startNumber; n <= endNumber; n += 1) {
    if (!byNumber.has(n)) {
      missingIndices.push(n);
    }
  }

  const gapPolicy: ImageSequenceGapPolicy = options.gapPolicy ?? "leave_blank";
  const substitutePath =
    options.substitutePath && options.substitutePath.trim().length > 0
      ? options.substitutePath.trim()
      : null;

  if (gapPolicy === "substitute_path" && missingIndices.length > 0 && !substitutePath) {
    throw new Error("欠番を「指定画像で補う」にする場合は差し替え用PNG画像を指定してください");
  }

  const prefix = detectedPrefix ?? "cel_";
  const cleanPrefixLabel = prefix.replace(/[_-]+$/, "") || "作画連番";
  const clipId = options.clipId ?? `seq_${startNumber}_${endNumber}`;

  return {
    id: options.id ?? clipId,
    clipId,
    trackId: options.trackId ?? "v2",
    name: options.name?.trim() || `${cleanPrefixLabel} (${startNumber}-${endNumber})`,
    prefix,
    padWidth: detectedPadWidth,
    startNumber,
    endNumber,
    totalSlots,
    frames,
    missingIndices,
    gapPolicy,
    substitutePath,
  };
}

export function resolveSequenceSlot(
  spec: ImageSequenceSpec,
  slotOffset: number,
): ResolvedSequenceSlot {
  const number = spec.startNumber + slotOffset;
  const direct = spec.frames.find((f) => f.number === number);
  if (direct) {
    return {
      slotIndex: slotOffset,
      number,
      kind: "image",
      path: direct.path,
      isMissingSlot: false,
    };
  }

  if (spec.gapPolicy === "hold_previous") {
    let prev: ImageSequenceFrameEntry | null = null;
    for (const f of spec.frames) {
      if (f.number < number) {
        prev = f;
      } else {
        break;
      }
    }
    if (prev) {
      return {
        slotIndex: slotOffset,
        number,
        kind: "hold_previous",
        path: prev.path,
        heldFromNumber: prev.number,
        isMissingSlot: true,
      };
    }
    return {
      slotIndex: slotOffset,
      number,
      kind: "blank",
      isMissingSlot: true,
    };
  }

  if (spec.gapPolicy === "substitute_path" && spec.substitutePath) {
    return {
      slotIndex: slotOffset,
      number,
      kind: "substitute",
      path: spec.substitutePath,
      isMissingSlot: true,
    };
  }

  return {
    slotIndex: slotOffset,
    number,
    kind: "blank",
    isMissingSlot: true,
  };
}

export function listAllResolvedSequenceSlots(spec: ImageSequenceSpec): ResolvedSequenceSlot[] {
  const out: ResolvedSequenceSlot[] = [];
  for (let i = 0; i < spec.totalSlots; i += 1) {
    out.push(resolveSequenceSlot(spec, i));
  }
  return out;
}

export function replaceSequenceFrame(
  spec: ImageSequenceSpec,
  frameNumber: number,
  newPath: string,
): ImageSequenceSpec {
  if (frameNumber < spec.startNumber || frameNumber > spec.endNumber) {
    throw new Error(
      `差し替え対象の番号 ${frameNumber} は連番範囲 ${spec.startNumber}..=${spec.endNumber} の外です`,
    );
  }
  const trimmed = newPath.trim();
  if (!trimmed) {
    throw new Error("差し替え用フレームのファイルパスが空です");
  }

  const byNumber = new Map<number, string>();
  for (const entry of spec.frames) {
    byNumber.set(entry.number, entry.path);
  }
  byNumber.set(frameNumber, trimmed);

  const sortedNumbers = [...byNumber.keys()].sort((a, b) => a - b);
  const frames: ImageSequenceFrameEntry[] = sortedNumbers.map((number) => ({
    number,
    path: byNumber.get(number) ?? "",
  }));

  const missingIndices: number[] = [];
  for (let n = spec.startNumber; n <= spec.endNumber; n += 1) {
    if (!byNumber.has(n)) {
      missingIndices.push(n);
    }
  }

  return {
    ...spec,
    frames,
    missingIndices,
  };
}

export function updateSequenceGapPolicy(
  spec: ImageSequenceSpec,
  gapPolicy: ImageSequenceGapPolicy,
  substitutePath?: string | null,
): ImageSequenceSpec {
  const nextSub =
    substitutePath !== undefined
      ? substitutePath && substitutePath.trim().length > 0
        ? substitutePath.trim()
        : null
      : spec.substitutePath;
  if (gapPolicy === "substitute_path" && spec.missingIndices.length > 0 && !nextSub) {
    throw new Error("欠番を「指定画像で補う」にする場合は差し替え用PNG画像を指定してください");
  }
  return {
    ...spec,
    gapPolicy,
    substitutePath: nextSub,
  };
}

export function planTransparentPngSequenceExport(
  spec: ImageSequenceSpec,
  options: {
    outputDir: string;
    prefix?: string;
    startNumber?: number;
    padWidth?: number;
    transparentBackground?: boolean;
  },
): TransparentPngExportPlan {
  const outputDir = options.outputDir.trim();
  if (!outputDir) {
    throw new Error("連番PNGの書き出し先フォルダを指定してください");
  }
  const prefix = options.prefix?.trim() || `${spec.prefix || "frame_"}`;
  const startNumber = options.startNumber ?? 1;
  const padWidth = options.padWidth ?? Math.max(4, spec.padWidth);
  const transparentBackground = options.transparentBackground ?? true;
  const sep = outputDir.endsWith("/") || outputDir.endsWith("\\") ? "" : "/";

  const plannedPaths: string[] = [];
  for (let i = 0; i < spec.totalSlots; i += 1) {
    const fileName = formatSequenceFilename(prefix, startNumber + i, padWidth);
    plannedPaths.push(`${outputDir}${sep}${fileName}`);
  }

  return {
    outputDir,
    prefix,
    startNumber,
    padWidth,
    transparentBackground,
    frameCount: spec.totalSlots,
    plannedPaths,
  };
}

export function createSampleGapSequencePaths(): string[] {
  return [
    "cel_1.png",
    "cel_10.png",
    "cel_2.png",
    "cel_4.png",
    "cel_6.png",
    "cel_7.png",
    "cel_8.png",
    "cel_9.png",
  ];
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}
