import type { DeliverPresetId } from "./renderQueueEngine";
import type { RenderQueueStatusFilter } from "./renderQueueExchangeEngine";

export const QUEUE_POLICY_PACK_SCHEMA = "shitateya.render-queue-policy-pack" as const;
export const QUEUE_POLICY_PACK_VERSION = 1 as const;
export const MAX_POLICY_NAME_LENGTH = 48;
export const MAX_POLICY_MEMO_LENGTH = 160;
export const MAX_NAMING_TEMPLATE_LENGTH = 80;
export const MAX_CUSTOM_QUEUE_POLICIES = 100;
export const DEFAULT_QUEUE_POLICY_STORAGE_KEY = "shitateya.topbar.renderQueuePolicies.v1";

export type QueuePolicyDuplicatePolicy = "skip" | "overwrite" | "rename";

export const ALLOWED_QUEUE_STATUS_FILTERS: readonly RenderQueueStatusFilter[] = [
  "all",
  "queued",
  "completed",
  "failed",
];

export const QUEUE_STATUS_FILTER_LABELS: Readonly<Record<RenderQueueStatusFilter, string>> = {
  all: "すべて",
  queued: "待機中",
  completed: "完了",
  failed: "失敗",
};

export const ALLOWED_DELIVER_PRESET_IDS: readonly DeliverPresetId[] = [
  "youtube_1080p",
  "youtube_4k",
  "tiktok_shorts_9x16",
  "client_review_light",
  "thumbnail_png",
  "podcast_audio_only",
];

export const DELIVER_PRESET_SHORT_LABELS: Readonly<Record<DeliverPresetId, string>> = {
  youtube_1080p: "YouTube 1080p",
  youtube_4k: "YouTube 4K",
  tiktok_shorts_9x16: "縦型ショート",
  client_review_light: "軽量確認用",
  thumbnail_png: "サムネPNG",
  podcast_audio_only: "音声のみ",
};

export interface RenderQueuePolicyConfig {
  readonly namingTemplate: string;
  readonly statusFilter: RenderQueueStatusFilter;
  readonly presetIds: readonly DeliverPresetId[];
}

export interface RenderQueuePolicy {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly builtin: boolean;
  readonly config: RenderQueuePolicyConfig;
  readonly updatedAt: string;
}

export interface RenderQueueCompareSlot {
  readonly config: RenderQueuePolicyConfig;
  readonly jobCount: number;
  readonly estimatedBytes: number;
  readonly capturedAt: string;
}

export interface RenderQueueDiffItem {
  readonly key: string;
  readonly label: string;
  readonly valueA: string;
  readonly valueB: string;
  readonly changed: boolean;
}

export interface QueuePolicyPackEntry {
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly config: RenderQueuePolicyConfig;
}

export interface QueuePolicyPackV1 {
  readonly schema: typeof QUEUE_POLICY_PACK_SCHEMA;
  readonly version: typeof QUEUE_POLICY_PACK_VERSION;
  readonly exportedAt: string;
  readonly policies: readonly QueuePolicyPackEntry[];
}

export const BUILTIN_QUEUE_POLICIES: readonly RenderQueuePolicy[] = [
  {
    id: "rq-builtin-ad-full",
    name: "広告フル納品",
    memo: "YouTube 1080p・縦型ショート・サムネ PNG を一括展開",
    favorite: false,
    builtin: true,
    config: {
      namingTemplate: "{project}_{preset}_{date}_{seq}",
      statusFilter: "all",
      presetIds: ["youtube_1080p", "tiktok_shorts_9x16", "thumbnail_png"],
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rq-builtin-review-light",
    name: "軽量確認共有",
    memo: "クライアント確認用の軽量書き出しと待機絞込",
    favorite: false,
    builtin: true,
    config: {
      namingTemplate: "{project}_review_{date}_{seq}",
      statusFilter: "queued",
      presetIds: ["client_review_light"],
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rq-builtin-audio-only",
    name: "音声のみ納品",
    memo: "ポッドキャスト・整音確認用の音声専用構成",
    favorite: false,
    builtin: true,
    config: {
      namingTemplate: "{project}_audio_{seq}",
      statusFilter: "all",
      presetIds: ["podcast_audio_only"],
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

const BUILTIN_IDS = new Set(BUILTIN_QUEUE_POLICIES.map((p) => p.id));
const INTERNAL_ID_PATTERN =
  /\b(?:job|rq|cut|ver|ann|wb|scene|proj|preset|track|clip|node|layer|builtin|macro)_[A-Za-z0-9_-]+\b/gi;
const LOCAL_PATH_PATTERN =
  /(?:\/(?:home|Users|tmp|var|etc|opt|mnt|Volumes)\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+)/g;

function getStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit;
  if (typeof globalThis === "undefined") return null;
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += raw[i];
    else if (code === 0x09 || code === 0x0a || code === 0x0d) out += " ";
  }
  return out;
}

export function sanitizePolicyText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = stripControlChars(raw)
    .replace(LOCAL_PATH_PATTERN, "")
    .replace(INTERNAL_ID_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength).trim() : cleaned;
}

export function hasPolicyLeak(text: string): boolean {
  INTERNAL_ID_PATTERN.lastIndex = 0;
  LOCAL_PATH_PATTERN.lastIndex = 0;
  return INTERNAL_ID_PATTERN.test(text) || LOCAL_PATH_PATTERN.test(text);
}

export function sanitizePolicyConfig(raw: unknown): RenderQueuePolicyConfig {
  if (!raw || typeof raw !== "object") {
    return {
      namingTemplate: "{project}_{preset}_{seq}",
      statusFilter: "all",
      presetIds: ["youtube_1080p"],
    };
  }
  const obj = raw as Record<string, unknown>;
  const namingTemplate =
    sanitizePolicyText(obj.namingTemplate, MAX_NAMING_TEMPLATE_LENGTH) ||
    "{project}_{preset}_{seq}";
  const statusFilter: RenderQueueStatusFilter = ALLOWED_QUEUE_STATUS_FILTERS.includes(
    obj.statusFilter as RenderQueueStatusFilter,
  )
    ? (obj.statusFilter as RenderQueueStatusFilter)
    : "all";
  const presetIds: DeliverPresetId[] = [];
  if (Array.isArray(obj.presetIds)) {
    for (const id of obj.presetIds) {
      if (
        typeof id === "string" &&
        ALLOWED_DELIVER_PRESET_IDS.includes(id as DeliverPresetId) &&
        !presetIds.includes(id as DeliverPresetId)
      ) {
        presetIds.push(id as DeliverPresetId);
      }
    }
  }
  return {
    namingTemplate,
    statusFilter,
    presetIds: presetIds.length > 0 ? presetIds : ["youtube_1080p"],
  };
}

function mergeBuiltinsAndCustom(
  customList: readonly RenderQueuePolicy[],
  favoriteIds: ReadonlySet<string>,
): RenderQueuePolicy[] {
  const builtins = BUILTIN_QUEUE_POLICIES.map((p) => ({
    ...p,
    config: { ...p.config, presetIds: [...p.config.presetIds] },
    favorite: favoriteIds.has(p.id),
    builtin: true,
  }));
  const seen = new Set<string>(BUILTIN_IDS);
  const custom: RenderQueuePolicy[] = [];
  for (const item of customList) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    custom.push({
      ...item,
      config: sanitizePolicyConfig(item.config),
      favorite: favoriteIds.has(item.id) || item.favorite,
      builtin: false,
    });
  }
  return [...builtins, ...custom];
}

function generateId(usedIds: ReadonlySet<string>): string {
  let seq = 1;
  while (usedIds.has(`rqp-${Date.now().toString(36)}-${seq}`)) seq += 1;
  return `rqp-${Date.now().toString(36)}-${seq}`;
}

export function loadQueuePolicies(
  storageKey = DEFAULT_QUEUE_POLICY_STORAGE_KEY,
  explicitStorage?: Storage | null,
): RenderQueuePolicy[] {
  const storage = getStorage(explicitStorage);
  if (!storage) return mergeBuiltinsAndCustom([], new Set());
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return mergeBuiltinsAndCustom([], new Set());
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return mergeBuiltinsAndCustom([], new Set());
    const obj = parsed as Record<string, unknown>;
    const favoriteIds = new Set<string>();
    if (Array.isArray(obj.favoriteIds)) {
      for (const id of obj.favoriteIds) {
        if (typeof id === "string" && id.trim().length > 0 && id.length <= 80) {
          favoriteIds.add(id.trim());
        }
      }
    }
    const custom: RenderQueuePolicy[] = [];
    if (Array.isArray(obj.custom)) {
      for (const entry of obj.custom) {
        if (custom.length >= MAX_CUSTOM_QUEUE_POLICIES) break;
        if (!entry || typeof entry !== "object") continue;
        const rec = entry as Record<string, unknown>;
        const id = typeof rec.id === "string" ? rec.id.trim() : "";
        if (!id || BUILTIN_IDS.has(id) || id.length > 80) continue;
        const name = sanitizePolicyText(rec.name, MAX_POLICY_NAME_LENGTH);
        if (!name) continue;
        custom.push({
          id,
          name,
          memo: sanitizePolicyText(rec.memo, MAX_POLICY_MEMO_LENGTH),
          favorite: Boolean(rec.favorite) || favoriteIds.has(id),
          builtin: false,
          config: sanitizePolicyConfig(rec.config),
          updatedAt:
            typeof rec.updatedAt === "string" && rec.updatedAt.trim()
              ? rec.updatedAt.trim()
              : new Date(0).toISOString(),
        });
      }
    }
    return mergeBuiltinsAndCustom(custom, favoriteIds);
  } catch {
    return mergeBuiltinsAndCustom([], new Set());
  }
}

export function saveQueuePolicies(
  policies: readonly RenderQueuePolicy[],
  storageKey = DEFAULT_QUEUE_POLICY_STORAGE_KEY,
  explicitStorage?: Storage | null,
): void {
  const storage = getStorage(explicitStorage);
  if (!storage) return;
  const payload = {
    version: 1,
    favoriteIds: policies.filter((p) => p.favorite).map((p) => p.id),
    custom: policies
      .filter((p) => !p.builtin && !BUILTIN_IDS.has(p.id))
      .slice(0, MAX_CUSTOM_QUEUE_POLICIES)
      .map((p) => ({
        ...p,
        name: sanitizePolicyText(p.name, MAX_POLICY_NAME_LENGTH),
        memo: sanitizePolicyText(p.memo, MAX_POLICY_MEMO_LENGTH),
        config: sanitizePolicyConfig(p.config),
        builtin: false,
      })),
  };
  try {
    storage.setItem(storageKey, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode errors safely.
  }
}

export function saveCustomQueuePolicy(
  policies: readonly RenderQueuePolicy[],
  input: { name: string; memo?: string; favorite?: boolean; config: RenderQueuePolicyConfig },
): { policies: RenderQueuePolicy[]; saved: RenderQueuePolicy | null; error?: string } {
  const name = sanitizePolicyText(input.name, MAX_POLICY_NAME_LENGTH);
  if (!name) {
    return { policies: [...policies], saved: null, error: "運用方針名を入力してください" };
  }
  const memo = sanitizePolicyText(input.memo ?? "", MAX_POLICY_MEMO_LENGTH);
  const config = sanitizePolicyConfig(input.config);
  const now = new Date().toISOString();

  const existing = policies.find((p) => !p.builtin && p.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    const updated: RenderQueuePolicy = {
      ...existing,
      name,
      memo,
      favorite: input.favorite ?? existing.favorite,
      config,
      updatedAt: now,
    };
    return { policies: policies.map((p) => (p.id === existing.id ? updated : p)), saved: updated };
  }

  if (policies.filter((p) => !p.builtin).length >= MAX_CUSTOM_QUEUE_POLICIES) {
    return {
      policies: [...policies],
      saved: null,
      error: `独自方針は最大 ${MAX_CUSTOM_QUEUE_POLICIES} 件まで保存できます`,
    };
  }
  const created: RenderQueuePolicy = {
    id: generateId(new Set(policies.map((p) => p.id))),
    name,
    memo,
    favorite: Boolean(input.favorite),
    builtin: false,
    config,
    updatedAt: now,
  };
  return { policies: [...policies, created], saved: created };
}

export function deleteCustomQueuePolicy(
  policies: readonly RenderQueuePolicy[],
  id: string,
): { policies: RenderQueuePolicy[]; deleted: boolean; error?: string } {
  const target = policies.find((p) => p.id === id);
  if (!target) {
    return { policies: [...policies], deleted: false, error: "対象の運用方針が見つかりません" };
  }
  if (target.builtin || BUILTIN_IDS.has(target.id)) {
    return {
      policies: [...policies],
      deleted: false,
      error: "既定の運用方針は削除保護されています",
    };
  }
  return { policies: policies.filter((p) => p.id !== id), deleted: true };
}

export function toggleQueuePolicyFavorite(
  policies: readonly RenderQueuePolicy[],
  id: string,
): RenderQueuePolicy[] {
  return policies.map((p) => (p.id === id ? { ...p, favorite: !p.favorite } : p));
}

export function filterAndSortQueuePolicies(
  policies: readonly RenderQueuePolicy[],
  query: string,
): RenderQueuePolicy[] {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? policies.filter((p) => p.name.toLowerCase().includes(q) || p.memo.toLowerCase().includes(q))
    : [...policies];
  return filtered.sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
    if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
    return a.name.localeCompare(b.name, "ja");
  });
}

function formatMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.0 MB";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function compareQueueSlots(
  slotA: RenderQueueCompareSlot,
  slotB: RenderQueueCompareSlot,
): { diffCount: number; items: RenderQueueDiffItem[] } {
  const presetSigA = [...slotA.config.presetIds].sort().join(",");
  const presetSigB = [...slotB.config.presetIds].sort().join(",");
  const items: RenderQueueDiffItem[] = [
    {
      key: "jobCount",
      label: "ジョブ件数",
      valueA: `${slotA.jobCount}件`,
      valueB: `${slotB.jobCount}件`,
      changed: slotA.jobCount !== slotB.jobCount,
    },
    {
      key: "estimatedBytes",
      label: "見積もり容量",
      valueA: formatMb(slotA.estimatedBytes),
      valueB: formatMb(slotB.estimatedBytes),
      changed: Math.round(slotA.estimatedBytes) !== Math.round(slotB.estimatedBytes),
    },
    {
      key: "namingTemplate",
      label: "命名規則",
      valueA: slotA.config.namingTemplate,
      valueB: slotB.config.namingTemplate,
      changed: slotA.config.namingTemplate !== slotB.config.namingTemplate,
    },
    {
      key: "statusFilter",
      label: "状態絞込",
      valueA: QUEUE_STATUS_FILTER_LABELS[slotA.config.statusFilter],
      valueB: QUEUE_STATUS_FILTER_LABELS[slotB.config.statusFilter],
      changed: slotA.config.statusFilter !== slotB.config.statusFilter,
    },
    {
      key: "presetIds",
      label: "対象構成",
      valueA: `${slotA.config.presetIds.length}種`,
      valueB: `${slotB.config.presetIds.length}種`,
      changed: presetSigA !== presetSigB,
    },
  ];
  return { diffCount: items.filter((i) => i.changed).length, items };
}

export function exportQueuePolicyPackJson(policies: readonly RenderQueuePolicy[]): {
  json: string;
  customCount: number;
  warning: string | null;
} {
  const entries: QueuePolicyPackEntry[] = policies
    .filter((p) => !p.builtin && !BUILTIN_IDS.has(p.id))
    .map((p) => ({
      name: sanitizePolicyText(p.name, MAX_POLICY_NAME_LENGTH),
      memo: sanitizePolicyText(p.memo, MAX_POLICY_MEMO_LENGTH),
      favorite: Boolean(p.favorite),
      config: sanitizePolicyConfig(p.config),
    }))
    .filter((e) => e.name.length > 0);
  const pack: QueuePolicyPackV1 = {
    schema: QUEUE_POLICY_PACK_SCHEMA,
    version: QUEUE_POLICY_PACK_VERSION,
    exportedAt: new Date().toISOString(),
    policies: entries,
  };
  return {
    json: JSON.stringify(pack, null, 2),
    customCount: entries.length,
    warning:
      entries.length === 0
        ? "独自運用方針が 0 件のため空のパックになります。先に方針を保存してください。"
        : null,
  };
}

function makeRenamedName(base: string, usedLower: ReadonlySet<string>): string {
  for (let i = 2; i <= 999; i += 1) {
    const suffix = ` (${i})`;
    const candidate = `${base.slice(0, Math.max(1, MAX_POLICY_NAME_LENGTH - suffix.length))}${suffix}`;
    if (!usedLower.has(candidate.toLowerCase())) return candidate;
  }
  return `${base.slice(0, MAX_POLICY_NAME_LENGTH - 4)} (取込)`;
}

export function importQueuePolicyPackJson(
  rawJson: string,
  existingPolicies: readonly RenderQueuePolicy[],
  policy: QueuePolicyDuplicatePolicy,
): {
  ok: boolean;
  policies: RenderQueuePolicy[];
  imported: number;
  overwritten: number;
  renamed: number;
  skipped: number;
  error?: string;
} {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      policies: [...existingPolicies],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "取り込む JSON を入力してください",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      policies: [...existingPolicies],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "JSON の形式が正しくありません",
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      policies: [...existingPolicies],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "運用方針パックの構造が不正です",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== QUEUE_POLICY_PACK_SCHEMA) {
    return {
      ok: false,
      policies: [...existingPolicies],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "対応していない運用方針パック形式です",
    };
  }
  if (obj.version !== QUEUE_POLICY_PACK_VERSION) {
    return {
      ok: false,
      policies: [...existingPolicies],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "対応していないバージョンです",
    };
  }
  if (!Array.isArray(obj.policies)) {
    return {
      ok: false,
      policies: [...existingPolicies],
      imported: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      error: "運用方針一覧が不正です",
    };
  }

  let next = [...existingPolicies];
  const usedIds = new Set(next.map((p) => p.id));
  const usedLower = new Set(next.map((p) => p.name.toLowerCase()));
  let imported = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  const now = new Date().toISOString();

  for (const rawEntry of obj.policies) {
    if (!rawEntry || typeof rawEntry !== "object") {
      skipped += 1;
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const name = sanitizePolicyText(entry.name, MAX_POLICY_NAME_LENGTH);
    if (!name) {
      skipped += 1;
      continue;
    }
    const memo = sanitizePolicyText(entry.memo, MAX_POLICY_MEMO_LENGTH);
    const config = sanitizePolicyConfig(entry.config);
    const favorite = Boolean(entry.favorite);

    const idx = next.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
    if (idx >= 0) {
      const existing = next[idx];
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite" && !existing.builtin) {
        next[idx] = { ...existing, name, memo, favorite, config, updatedAt: now };
        overwritten += 1;
        continue;
      }
      if (next.filter((p) => !p.builtin).length >= MAX_CUSTOM_QUEUE_POLICIES) {
        skipped += 1;
        continue;
      }
      const newName = makeRenamedName(name, usedLower);
      const newId = generateId(usedIds);
      usedIds.add(newId);
      usedLower.add(newName.toLowerCase());
      next = [
        ...next,
        { id: newId, name: newName, memo, favorite, builtin: false, config, updatedAt: now },
      ];
      renamed += 1;
      continue;
    }

    if (next.filter((p) => !p.builtin).length >= MAX_CUSTOM_QUEUE_POLICIES) {
      skipped += 1;
      continue;
    }
    const newId = generateId(usedIds);
    usedIds.add(newId);
    usedLower.add(name.toLowerCase());
    next = [...next, { id: newId, name, memo, favorite, builtin: false, config, updatedAt: now }];
    imported += 1;
  }

  return { ok: true, policies: next, imported, overwritten, renamed, skipped };
}

export function sanitizeCsvFormulaCell(raw: string): string {
  if (/^[\t\r=+\-@]/.test(raw)) return `'${raw}`;
  return raw;
}

function escapeCsvField(raw: string): string {
  if (/[",\r\n]/.test(raw)) return `"${raw.replaceAll('"', '""')}"`;
  return raw;
}

function parseRfc4180Rows(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let i = 0;
  while (i < csv.length) {
    const ch = csv[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csv[i + 1] === '"') {
          cell += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        cell += ch;
        i += 1;
      }
    } else if (ch === '"') {
      inQuotes = true;
      i += 1;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
      i += 1;
    } else if (ch === "\r" && csv[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 2;
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 1;
    } else {
      cell += ch;
      i += 1;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function neutralizeQueueCsv(csv: string): string {
  const hasBom = csv.startsWith("\uFEFF");
  const body = hasBom ? csv.slice(1) : csv;
  const rows = parseRfc4180Rows(body);
  const safeBody = rows
    .map((row) => row.map((cell) => escapeCsvField(sanitizeCsvFormulaCell(cell))).join(","))
    .join("\r\n");
  return hasBom ? `\uFEFF${safeBody}` : safeBody;
}
