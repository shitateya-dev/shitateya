export const DEPTH_CAMERA_PRESETS_STORAGE_KEY = "shitateya.depth-camera-inline-presets.v1";
export const DEPTH_CAMERA_PACK_SCHEMA = "shitateya.depth-camera-inline-pack";
export const DEPTH_CAMERA_PACK_VERSION = 1;
export const MAX_DEPTH_HISTORY = 50;
export const MAX_DEPTH_PRESETS = 64;
export const MAX_DEPTH_NAME_LENGTH = 48;
export const MAX_DEPTH_NOTE_LENGTH = 160;
export const MIN_DEPTH_Z = -50;
export const MAX_DEPTH_Z = 50;

export type DepthRoleKey = "foreground" | "subject" | "background" | "custom";
export type DepthPresetCategory = "ボケ" | "標準" | "遠景" | "平面" | "カスタム";
export type DepthDuplicatePolicy = "skip" | "overwrite" | "rename";
export type DepthShareFormat = "markdown" | "csv" | "json";

export interface DepthCameraInlineSnapshot {
  enabled: boolean;
  activePlaneCount: number;
  selectedClipLabel: string;
  selectedPlaneEnabled: boolean;
  selectedRole: DepthRoleKey;
  selectedDepthZ: number | null;
  focusDistance: number | null;
}

export interface DepthCameraInlinePreset {
  id: string;
  name: string;
  note: string;
  category: DepthPresetCategory;
  builtIn: boolean;
  favorite: boolean;
  updatedAt: string;
  enabled: boolean;
  role: DepthRoleKey;
  depthZ: number;
  focusDistance: number;
}

export interface DepthHistoryState {
  entries: DepthCameraInlineSnapshot[];
  index: number;
}

export interface DepthComparisonState {
  slotA: DepthCameraInlineSnapshot | null;
  slotB: DepthCameraInlineSnapshot | null;
  activeSlot: "A" | "B" | null;
}

export interface DepthExportResult {
  ok: boolean;
  content: string;
  error?: string;
}

export interface DepthImportResult {
  ok: boolean;
  presets: DepthCameraInlinePreset[];
  addedCount: number;
  overwrittenCount: number;
  skippedCount: number;
  sanitizedCount: number;
  message: string;
}

export interface DepthStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

const ALLOWED_ROLES: readonly DepthRoleKey[] = ["foreground", "subject", "background", "custom"];
const ALLOWED_CATEGORIES: readonly DepthPresetCategory[] = [
  "ボケ",
  "標準",
  "遠景",
  "平面",
  "カスタム",
];
const LOCAL_PATH_RE =
  /(?:file:\/\/\/?[^\s"'`]+|\/(?:home|Users|var|tmp|opt|mnt|Volumes|private)\/[^\s"'`]+|[A-Za-z]:[\\/][^\s"'`]+)/g;
const INTERNAL_ID_RE =
  /\b(?:proj|clip|trk|track|asset|media|wb|scn|seq|dc)[_-][A-Za-z0-9_-]{3,}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const FORMULA_PREFIX_RE = /^\s*[=+\-@\t\r]/;
const BUILT_IN_UPDATED_AT = "2026-01-01T00:00:00.000Z";

export const BUILT_IN_DEPTH_PRESETS: readonly DepthCameraInlinePreset[] = [
  {
    id: "dc_builtin_fg_bokeh",
    name: "前景ボケ強調",
    note: "手前の小物や枠を前に配置して立体感を強調",
    category: "ボケ",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    enabled: true,
    role: "foreground",
    depthZ: 1.6,
    focusDistance: 1.6,
  },
  {
    id: "dc_builtin_subject_std",
    name: "人物中心標準",
    note: "人物・主役を基準面に置き安定して追従",
    category: "標準",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    enabled: true,
    role: "subject",
    depthZ: 0.0,
    focusDistance: 0.0,
  },
  {
    id: "dc_builtin_bg_pan",
    name: "遠景パン送り",
    note: "背景・遠景へ奥行きを持たせ視線誘導を演出",
    category: "遠景",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    enabled: true,
    role: "background",
    depthZ: -3.0,
    focusDistance: -3.0,
  },
  {
    id: "dc_builtin_flat_reset",
    name: "平面リセット",
    note: "多層カメラを無効化し通常の平面合成へ戻す",
    category: "平面",
    builtIn: true,
    favorite: false,
    updatedAt: BUILT_IN_UPDATED_AT,
    enabled: false,
    role: "subject",
    depthZ: 0.0,
    focusDistance: 0.0,
  },
];

export function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? " " : raw[i];
  }
  return out.replace(/\s+/g, " ").trim();
}

export function sanitizePublicDepthText(raw: string, maxLength: number): string {
  return stripControlChars(raw)
    .replace(LOCAL_PATH_RE, "[経路省略]")
    .replace(INTERNAL_ID_RE, "[識別子省略]")
    .slice(0, maxLength)
    .trim();
}

export function sanitizeDepthNumber(
  raw: unknown,
  fallback = 0,
): { value: number; sanitized: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: fallback, sanitized: true };
  }
  const rounded = Math.round(raw * 10) / 10;
  const clamped = Math.max(MIN_DEPTH_Z, Math.min(MAX_DEPTH_Z, rounded));
  return {
    value: Object.is(clamped, -0) ? 0 : clamped,
    sanitized: Math.abs(clamped - raw) > 1e-6,
  };
}

export function resolveDepthRoleFromZ(depthZ: number | null): DepthRoleKey {
  if (depthZ === null || !Number.isFinite(depthZ)) return "custom";
  if (Math.abs(depthZ - 1.6) < 0.05) return "foreground";
  if (Math.abs(depthZ - 0.0) < 0.05) return "subject";
  if (Math.abs(depthZ + 3.0) < 0.05) return "background";
  return "custom";
}

export function formatDepthRoleKeyJa(role: DepthRoleKey): string {
  switch (role) {
    case "foreground":
      return "前景";
    case "subject":
      return "人物";
    case "background":
      return "背景";
    default:
      return "任意距離";
  }
}

function sanitizeRole(raw: unknown): { value: DepthRoleKey; sanitized: boolean } {
  if (typeof raw === "string" && ALLOWED_ROLES.includes(raw as DepthRoleKey)) {
    return { value: raw as DepthRoleKey, sanitized: false };
  }
  return { value: "subject", sanitized: raw !== undefined };
}

function sanitizeCategory(raw: unknown): DepthPresetCategory {
  if (typeof raw === "string" && ALLOWED_CATEGORIES.includes(raw as DepthPresetCategory)) {
    return raw as DepthPresetCategory;
  }
  return "カスタム";
}

export function cloneBuiltInDepthPresets(): DepthCameraInlinePreset[] {
  return BUILT_IN_DEPTH_PRESETS.map((p) => ({ ...p }));
}

export function cloneDepthSnapshot(snap: DepthCameraInlineSnapshot): DepthCameraInlineSnapshot {
  return { ...snap };
}

export function areDepthSnapshotsEqual(
  a: DepthCameraInlineSnapshot,
  b: DepthCameraInlineSnapshot,
): boolean {
  const depthEq =
    a.selectedDepthZ === b.selectedDepthZ ||
    (a.selectedDepthZ !== null &&
      b.selectedDepthZ !== null &&
      Math.abs(a.selectedDepthZ - b.selectedDepthZ) < 1e-4);
  return (
    a.enabled === b.enabled &&
    a.selectedPlaneEnabled === b.selectedPlaneEnabled &&
    a.activePlaneCount === b.activePlaneCount &&
    depthEq
  );
}

export function createDepthHistory(initial: DepthCameraInlineSnapshot): DepthHistoryState {
  return { entries: [cloneDepthSnapshot(initial)], index: 0 };
}

export function pushDepthHistory(
  history: DepthHistoryState,
  nextSnapshot: DepthCameraInlineSnapshot,
): DepthHistoryState {
  const current = history.entries[history.index];
  const cloned = cloneDepthSnapshot(nextSnapshot);
  if (current && areDepthSnapshotsEqual(current, cloned)) return history;
  const sliced = history.entries.slice(0, history.index + 1);
  sliced.push(cloned);
  const trimmed =
    sliced.length > MAX_DEPTH_HISTORY ? sliced.slice(sliced.length - MAX_DEPTH_HISTORY) : sliced;
  return { entries: trimmed, index: trimmed.length - 1 };
}

export function undoDepthHistory(history: DepthHistoryState): {
  history: DepthHistoryState;
  snapshot: DepthCameraInlineSnapshot | null;
} {
  if (history.index <= 0) return { history, snapshot: null };
  const nextIndex = history.index - 1;
  return {
    history: { ...history, index: nextIndex },
    snapshot: cloneDepthSnapshot(history.entries[nextIndex]),
  };
}

export function redoDepthHistory(history: DepthHistoryState): {
  history: DepthHistoryState;
  snapshot: DepthCameraInlineSnapshot | null;
} {
  if (history.index >= history.entries.length - 1) return { history, snapshot: null };
  const nextIndex = history.index + 1;
  return {
    history: { ...history, index: nextIndex },
    snapshot: cloneDepthSnapshot(history.entries[nextIndex]),
  };
}

export function computeDepthSnapshotDiff(
  a: DepthCameraInlineSnapshot | null,
  b: DepthCameraInlineSnapshot | null,
): { count: number; details: string[] } {
  if (!a || !b) return { count: 0, details: [] };
  const details: string[] = [];
  if (a.enabled !== b.enabled) {
    details.push(`有効状態: ${a.enabled ? "有効" : "平面"} → ${b.enabled ? "有効" : "平面"}`);
  }
  if (a.activePlaneCount !== b.activePlaneCount) {
    details.push(`有効層数: ${a.activePlaneCount} → ${b.activePlaneCount} 層`);
  }
  if (a.selectedPlaneEnabled !== b.selectedPlaneEnabled || a.selectedDepthZ !== b.selectedDepthZ) {
    const za = a.selectedDepthZ !== null ? `Z=${a.selectedDepthZ.toFixed(1)}` : "未定";
    const zb = b.selectedDepthZ !== null ? `Z=${b.selectedDepthZ.toFixed(1)}` : "未定";
    details.push(`選択奥行き: ${za} → ${zb}`);
  }
  if (a.focusDistance !== b.focusDistance) {
    const fa = a.focusDistance !== null ? a.focusDistance.toFixed(1) : "—";
    const fb = b.focusDistance !== null ? b.focusDistance.toFixed(1) : "—";
    details.push(`ピント距離: ${fa} → ${fb}`);
  }
  return { count: details.length, details };
}

export function sortDepthPresets(
  presets: readonly DepthCameraInlinePreset[],
): DepthCameraInlinePreset[] {
  return [...presets].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtIn !== b.builtIn) return a.builtIn ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name, "ja");
  });
}

export function filterDepthPresets(
  presets: readonly DepthCameraInlinePreset[],
  query: string,
): DepthCameraInlinePreset[] {
  const sorted = sortDepthPresets(presets);
  const needle = stripControlChars(query).toLocaleLowerCase("ja-JP");
  if (!needle) return sorted;
  return sorted.filter((p) => {
    const hay =
      `${p.name} ${p.note} ${p.category} ${formatDepthRoleKeyJa(p.role)} Z=${p.depthZ.toFixed(1)}`.toLocaleLowerCase(
        "ja-JP",
      );
    return hay.includes(needle);
  });
}

export function createCustomDepthPreset(params: {
  name: string;
  note?: string;
  snapshot: DepthCameraInlineSnapshot;
  existingPresets: readonly DepthCameraInlinePreset[];
  nowIso?: string;
}): { ok: boolean; preset?: DepthCameraInlinePreset; error?: string } {
  const cleanName = sanitizePublicDepthText(params.name, MAX_DEPTH_NAME_LENGTH);
  if (!cleanName) {
    return { ok: false, error: "奥行きレシピ名を入力してください。" };
  }
  const customCount = params.existingPresets.filter((p) => !p.builtIn).length;
  if (customCount >= MAX_DEPTH_PRESETS) {
    return { ok: false, error: `独自レシピは最大 ${MAX_DEPTH_PRESETS} 件まで保存できます。` };
  }
  const cleanNote = sanitizePublicDepthText(params.note ?? "", MAX_DEPTH_NOTE_LENGTH);
  const safeZ = sanitizeDepthNumber(params.snapshot.selectedDepthZ ?? 0, 0).value;
  const safeFocus = sanitizeDepthNumber(params.snapshot.focusDistance ?? safeZ, safeZ).value;
  const now = params.nowIso ?? new Date().toISOString();
  const id = `dc_custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  return {
    ok: true,
    preset: {
      id,
      name: cleanName,
      note: cleanNote,
      category: "カスタム",
      builtIn: false,
      favorite: false,
      updatedAt: now,
      enabled: Boolean(params.snapshot.enabled),
      role: resolveDepthRoleFromZ(safeZ),
      depthZ: safeZ,
      focusDistance: safeFocus,
    },
  };
}

export function toggleDepthFavorite(
  presets: readonly DepthCameraInlinePreset[],
  presetId: string,
): DepthCameraInlinePreset[] {
  return presets.map((p) => (p.id === presetId ? { ...p, favorite: !p.favorite } : p));
}

export function deleteDepthPreset(
  presets: readonly DepthCameraInlinePreset[],
  presetId: string,
): { ok: boolean; presets: DepthCameraInlinePreset[]; error?: string } {
  const target = presets.find((p) => p.id === presetId);
  if (!target) {
    return { ok: false, presets: [...presets], error: "対象のレシピが見つかりませんでした。" };
  }
  if (target.builtIn) {
    return { ok: false, presets: [...presets], error: "既定の定番奥行き見本は削除できません。" };
  }
  return { ok: true, presets: presets.filter((p) => p.id !== presetId) };
}

function getDefaultStorage(): DepthStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadDepthPresets(storage?: DepthStorageLike | null): {
  presets: DepthCameraInlinePreset[];
  recoveredFromCorruption: boolean;
} {
  const builtIns = cloneBuiltInDepthPresets();
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return { presets: builtIns, recoveredFromCorruption: false };
  let raw: string | null = null;
  try {
    raw = target.getItem(DEPTH_CAMERA_PRESETS_STORAGE_KEY);
  } catch {
    return { presets: builtIns, recoveredFromCorruption: true };
  }
  if (!raw) return { presets: builtIns, recoveredFromCorruption: false };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return { presets: builtIns, recoveredFromCorruption: true };
    }
    const rec = parsed as { favoriteBuiltInIds?: unknown; customPresets?: unknown };
    const favIds = new Set<string>(
      Array.isArray(rec.favoriteBuiltInIds)
        ? rec.favoriteBuiltInIds.filter((id): id is string => typeof id === "string")
        : [],
    );
    const mergedBuiltIns = builtIns.map((p) => ({ ...p, favorite: favIds.has(p.id) }));
    const customList: DepthCameraInlinePreset[] = [];
    if (Array.isArray(rec.customPresets)) {
      for (const item of rec.customPresets.slice(0, MAX_DEPTH_PRESETS)) {
        if (!item || typeof item !== "object") continue;
        const c = item as Record<string, unknown>;
        const name = sanitizePublicDepthText(
          typeof c.name === "string" ? c.name : "",
          MAX_DEPTH_NAME_LENGTH,
        );
        if (!name) continue;
        const safeZ = sanitizeDepthNumber(c.depthZ, 0).value;
        const safeFocus = sanitizeDepthNumber(c.focusDistance, safeZ).value;
        customList.push({
          id:
            typeof c.id === "string" && c.id.trim()
              ? c.id
              : `dc_custom_restored_${customList.length}`,
          name,
          note: sanitizePublicDepthText(
            typeof c.note === "string" ? c.note : "",
            MAX_DEPTH_NOTE_LENGTH,
          ),
          category: sanitizeCategory(c.category),
          builtIn: false,
          favorite: Boolean(c.favorite),
          updatedAt:
            typeof c.updatedAt === "string" && c.updatedAt.trim()
              ? c.updatedAt
              : BUILT_IN_UPDATED_AT,
          enabled: Boolean(c.enabled),
          role: sanitizeRole(c.role).value,
          depthZ: safeZ,
          focusDistance: safeFocus,
        });
      }
    }
    return { presets: [...mergedBuiltIns, ...customList], recoveredFromCorruption: false };
  } catch {
    return { presets: builtIns, recoveredFromCorruption: true };
  }
}

export function saveDepthPresets(
  presets: readonly DepthCameraInlinePreset[],
  storage?: DepthStorageLike | null,
): boolean {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return false;
  try {
    const favoriteBuiltInIds = presets.filter((p) => p.builtIn && p.favorite).map((p) => p.id);
    const customPresets = presets.filter((p) => !p.builtIn).slice(0, MAX_DEPTH_PRESETS);
    target.setItem(
      DEPTH_CAMERA_PRESETS_STORAGE_KEY,
      JSON.stringify({ favoriteBuiltInIds, customPresets }),
    );
    return true;
  } catch {
    return false;
  }
}

export function escapeCsvCell(raw: string): string {
  const cleaned = raw.replace(/\r?\n/g, " ");
  const safe = FORMULA_PREFIX_RE.test(cleaned) ? `'${cleaned}` : cleaned;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function exportDepthMarkdown(
  snapshot: DepthCameraInlineSnapshot,
  presets: readonly DepthCameraInlinePreset[],
): DepthExportResult {
  const customPresets = sortDepthPresets(presets.filter((p) => !p.builtIn));
  const focusLabel = snapshot.focusDistance !== null ? snapshot.focusDistance.toFixed(1) : "未定";
  const depthLabel =
    snapshot.selectedDepthZ !== null ? `Z=${snapshot.selectedDepthZ.toFixed(1)}` : "未定";
  const lines: string[] = [
    "# 多層カメラ配置設計表",
    "",
    `- 多層カメラ状態: ${snapshot.enabled ? `有効（${snapshot.activePlaneCount} 層）` : "平面"}`,
    `- 現在のピント距離: ${focusLabel}`,
    `- 選択素材: ${sanitizePublicDepthText(snapshot.selectedClipLabel, MAX_DEPTH_NAME_LENGTH) || "未選択"}（${depthLabel}）`,
    `- 保存済み独自レシピ: ${customPresets.length} 件`,
  ];
  if (customPresets.length > 0) {
    lines.push(
      "",
      "## 独自奥行きレシピ",
      "",
      "| 名前 | お気に入り | 有効 | 役割 | 奥行き | ピント距離 | メモ |",
      "| --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const p of customPresets) {
      lines.push(
        `| ${sanitizePublicDepthText(p.name, MAX_DEPTH_NAME_LENGTH)} | ${p.favorite ? "★" : "-"} | ${p.enabled ? "有効" : "平面"} | ${formatDepthRoleKeyJa(p.role)} | Z=${p.depthZ.toFixed(1)} | ${p.focusDistance.toFixed(1)} | ${sanitizePublicDepthText(p.note, MAX_DEPTH_NOTE_LENGTH) || "-"} |`,
      );
    }
  }
  return { ok: true, content: lines.join("\n") };
}

export function exportDepthCsv(
  snapshot: DepthCameraInlineSnapshot,
  presets: readonly DepthCameraInlinePreset[],
): DepthExportResult {
  const header = [
    "種別",
    "名前",
    "メモ",
    "分類",
    "有効状態",
    "役割",
    "奥行きZ",
    "ピント距離",
    "有効層数",
  ]
    .map(escapeCsvCell)
    .join(",");

  const rows: string[] = [header];
  rows.push(
    [
      "現行設定",
      sanitizePublicDepthText(snapshot.selectedClipLabel, MAX_DEPTH_NAME_LENGTH) || "未選択",
      "",
      "現在",
      snapshot.enabled ? "有効" : "平面",
      formatDepthRoleKeyJa(snapshot.selectedRole),
      snapshot.selectedDepthZ !== null ? snapshot.selectedDepthZ.toFixed(1) : "",
      snapshot.focusDistance !== null ? snapshot.focusDistance.toFixed(1) : "",
      String(snapshot.activePlaneCount),
    ]
      .map(escapeCsvCell)
      .join(","),
  );
  for (const p of sortDepthPresets(presets.filter((item) => !item.builtIn))) {
    rows.push(
      [
        "独自レシピ",
        sanitizePublicDepthText(p.name, MAX_DEPTH_NAME_LENGTH),
        sanitizePublicDepthText(p.note, MAX_DEPTH_NOTE_LENGTH),
        p.category,
        p.enabled ? "有効" : "平面",
        formatDepthRoleKeyJa(p.role),
        p.depthZ.toFixed(1),
        p.focusDistance.toFixed(1),
        "",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return { ok: true, content: `\uFEFF${rows.join("\n")}` };
}

export function exportDepthJson(
  presets: readonly DepthCameraInlinePreset[],
  nowIso?: string,
): DepthExportResult {
  const customPresets = sortDepthPresets(presets.filter((p) => !p.builtIn));
  if (customPresets.length === 0) {
    return {
      ok: false,
      content: "",
      error: "書き出す独自レシピがありません。先に現在の奥行き設定を保存してください。",
    };
  }
  const payload = {
    schema: DEPTH_CAMERA_PACK_SCHEMA,
    version: DEPTH_CAMERA_PACK_VERSION,
    exportedAt: nowIso ?? new Date().toISOString(),
    presets: customPresets.map((p) => ({
      name: sanitizePublicDepthText(p.name, MAX_DEPTH_NAME_LENGTH),
      note: sanitizePublicDepthText(p.note, MAX_DEPTH_NOTE_LENGTH),
      category: p.category,
      favorite: p.favorite,
      updatedAt: p.updatedAt,
      enabled: p.enabled,
      role: p.role,
      depthZ: p.depthZ,
      focusDistance: p.focusDistance,
    })),
  };
  return { ok: true, content: JSON.stringify(payload, null, 2) };
}

function makeUniqueName(base: string, existingNames: ReadonlySet<string>): string {
  for (let i = 1; i <= 99; i += 1) {
    const suffix = ` (取込${i})`;
    const candidate = `${base.slice(0, Math.max(1, MAX_DEPTH_NAME_LENGTH - suffix.length))}${suffix}`;
    if (!existingNames.has(candidate)) return candidate;
  }
  return `${base.slice(0, MAX_DEPTH_NAME_LENGTH - 5)} (別名)`;
}

export function importDepthJson(
  rawJson: string,
  existingPresets: readonly DepthCameraInlinePreset[],
  policy: DepthDuplicatePolicy,
  nowIso?: string,
): DepthImportResult {
  const fail = (message: string): DepthImportResult => ({
    ok: false,
    presets: [...existingPresets],
    addedCount: 0,
    overwrittenCount: 0,
    skippedCount: 0,
    sanitizedCount: 0,
    message,
  });

  if (!rawJson.trim()) return fail("取り込む JSON データを貼り付けてください。");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return fail("JSON 形式が正しくありません。括弧や引用符を確認してください。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("奥行きレシピパックの形式が正しくありません。");
  }
  const pack = parsed as Record<string, unknown>;
  if (pack.schema !== DEPTH_CAMERA_PACK_SCHEMA) {
    return fail("奥行きレシピパック以外のデータです。");
  }
  if (pack.version !== DEPTH_CAMERA_PACK_VERSION) {
    return fail("未対応のバージョンです。最新のレシピパックを使用してください。");
  }
  if (!Array.isArray(pack.presets) || pack.presets.length === 0) {
    return fail("取り込める奥行きレシピが含まれていません。");
  }

  const next = existingPresets.map((p) => ({ ...p }));
  const existingNames = new Set(next.map((p) => p.name));
  const now = nowIso ?? new Date().toISOString();

  let addedCount = 0;
  let overwrittenCount = 0;
  let skippedCount = 0;
  let sanitizedCount = 0;

  for (const rawItem of pack.presets.slice(0, MAX_DEPTH_PRESETS)) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      skippedCount += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const rawName = typeof item.name === "string" ? item.name : "";
    const cleanName = sanitizePublicDepthText(rawName, MAX_DEPTH_NAME_LENGTH);
    if (!cleanName) {
      skippedCount += 1;
      continue;
    }
    if (cleanName !== rawName.trim()) sanitizedCount += 1;
    const rawNote = typeof item.note === "string" ? item.note : "";
    const cleanNote = sanitizePublicDepthText(rawNote, MAX_DEPTH_NOTE_LENGTH);
    if (cleanNote !== rawNote.trim()) sanitizedCount += 1;

    const zRes = sanitizeDepthNumber(item.depthZ, 0);
    const focusRes = sanitizeDepthNumber(item.focusDistance, zRes.value);
    const roleRes = sanitizeRole(item.role);
    if (zRes.sanitized || focusRes.sanitized || roleRes.sanitized) sanitizedCount += 1;

    const dupIdx = next.findIndex((p) => p.name === cleanName);
    const data = {
      note: cleanNote,
      category: sanitizeCategory(item.category),
      favorite: Boolean(item.favorite),
      updatedAt: now,
      enabled: Boolean(item.enabled),
      role: roleRes.value,
      depthZ: zRes.value,
      focusDistance: focusRes.value,
    };

    if (dupIdx >= 0) {
      const target = next[dupIdx];
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite" && !target.builtIn) {
        next[dupIdx] = { ...target, ...data };
        overwrittenCount += 1;
        continue;
      }
      const uniqueName = makeUniqueName(cleanName, existingNames);
      existingNames.add(uniqueName);
      next.push({
        id: `dc_import_${Date.now().toString(36)}_${addedCount}_${Math.random().toString(36).slice(2, 5)}`,
        name: uniqueName,
        builtIn: false,
        ...data,
      });
      addedCount += 1;
      continue;
    }

    existingNames.add(cleanName);
    next.push({
      id: `dc_import_${Date.now().toString(36)}_${addedCount}_${Math.random().toString(36).slice(2, 5)}`,
      name: cleanName,
      builtIn: false,
      ...data,
    });
    addedCount += 1;
  }

  const parts: string[] = [];
  if (addedCount > 0) parts.push(`追加 ${addedCount} 件`);
  if (overwrittenCount > 0) parts.push(`上書き ${overwrittenCount} 件`);
  if (skippedCount > 0) parts.push(`スキップ ${skippedCount} 件`);
  if (sanitizedCount > 0) parts.push(`補正 ${sanitizedCount} 件`);

  if (addedCount === 0 && overwrittenCount === 0 && skippedCount > 0) {
    return {
      ok: false,
      presets: next,
      addedCount,
      overwrittenCount,
      skippedCount,
      sanitizedCount,
      message: `取り込める有効なレシピがありませんでした（${parts.join("・")}）。`,
    };
  }

  return {
    ok: true,
    presets: next,
    addedCount,
    overwrittenCount,
    skippedCount,
    sanitizedCount,
    message: parts.length > 0 ? `取り込み完了: ${parts.join("・")}` : "取り込み完了",
  };
}
