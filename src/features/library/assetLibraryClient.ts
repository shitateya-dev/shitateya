import { isTauriRuntime } from "../../app/studioClient";
import {
  type AssetGeometrySpecsDto,
  type AssetLibraryEntryDto_Serialize,
  type AssetLibraryKindDto,
  type AssetLibraryQueryDto_Deserialize,
  commands,
  type ProjectSnapshotDto_Serialize,
  type SaveAssetToLibraryRequestDto_Deserialize,
  type UpdateAssetLibraryEntryRequestDto_Deserialize,
} from "../../generated/bindings";

export type AssetLibraryKindFilter = "all" | AssetLibraryKindDto;

export type AssetLibrarySortBy = "updated_desc" | "rating_desc" | "usage_desc" | "title_asc";

export interface AssetLibraryFilterOptions {
  text: string;
  kind: AssetLibraryKindFilter;
  tag: string | null;
  minRating: number;
  sortBy: AssetLibrarySortBy;
}

export interface ImportLibraryAssetActionResult {
  entry: AssetLibraryEntryDto_Serialize;
  importedPath: string;
  mediaAssetId: string;
  snapshot: ProjectSnapshotDto_Serialize | null;
}

export interface AssetLibraryClient {
  readonly mode: "tauri" | "browser";
  listEntries(
    query?: AssetLibraryQueryDto_Deserialize | null,
  ): Promise<AssetLibraryEntryDto_Serialize[]>;
  getEntry(entryId: string): Promise<AssetLibraryEntryDto_Serialize>;
  saveAsset(
    request: SaveAssetToLibraryRequestDto_Deserialize,
  ): Promise<AssetLibraryEntryDto_Serialize>;
  updateEntry(
    request: UpdateAssetLibraryEntryRequestDto_Deserialize,
  ): Promise<AssetLibraryEntryDto_Serialize>;
  deleteEntry(entryId: string): Promise<void>;
  restoreEntry?(entry: AssetLibraryEntryDto_Serialize): Promise<AssetLibraryEntryDto_Serialize>;
  importToProject(params: {
    projectId: string;
    projectName?: string | null;
    entryId: string;
  }): Promise<ImportLibraryAssetActionResult>;
  resolveThumbnailUrl(entry: AssetLibraryEntryDto_Serialize): string;
}

export const ASSET_LIBRARY_STORAGE_KEY = "shitateya.shared_asset_library.v1";

export const ASSET_KIND_META: Record<
  AssetLibraryKindDto,
  {
    labelJa: string;
    shortLabelJa: string;
    badgeBg: string;
    badgeBorder: string;
    badgeText: string;
    accentHex: string;
  }
> = {
  model3d: {
    labelJa: "3Dモデル",
    shortLabelJa: "3D",
    badgeBg: "var(--tone-amber-bg)",
    badgeBorder: "var(--tone-amber-border)",
    badgeText: "var(--tone-amber-fg)",
    accentHex: "#f59e0b",
  },
  image: {
    labelJa: "画像",
    shortLabelJa: "画像",
    badgeBg: "var(--tone-purple-bg)",
    badgeBorder: "var(--tone-purple-border)",
    badgeText: "var(--tone-purple-fg)",
    accentHex: "#8a63c6",
  },
  video: {
    labelJa: "動画",
    shortLabelJa: "動画",
    badgeBg: "var(--tone-blue-bg)",
    badgeBorder: "var(--tone-blue-border)",
    badgeText: "var(--tone-blue-fg)",
    accentHex: "#3b82c4",
  },
  audio: {
    labelJa: "音声",
    shortLabelJa: "音声",
    badgeBg: "var(--tone-emerald-bg)",
    badgeBorder: "var(--tone-emerald-border)",
    badgeText: "var(--tone-emerald-fg)",
    accentHex: "#3da072",
  },
};

function clampRating(rating: number | null | undefined): number {
  if (typeof rating !== "number" || !Number.isFinite(rating)) return 4;
  return Math.max(1, Math.min(5, Math.round(rating)));
}

function normalizeTags(tags: readonly string[] | null | undefined): string[] {
  if (!tags) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function inferAssetKindFromPath(pathOrFilename: string): AssetLibraryKindDto {
  const lower = pathOrFilename.trim().toLowerCase();
  if (/\.(glb|gltf|obj|stl|fbx|usdz)$/.test(lower)) return "model3d";
  if (/\.(mp4|mov|mkv|webm|m4v|avi)$/.test(lower)) return "video";
  if (/\.(wav|mp3|m4a|aac|flac|ogg|opus)$/.test(lower)) return "audio";
  return "image";
}

export function formatFileSizeLabel(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

export function formatGeometryBounds(
  bounds: readonly [number | null, number | null, number | null] | null | undefined,
): string {
  if (!bounds) return "—";
  const parts = bounds.map((v) =>
    typeof v === "number" && Number.isFinite(v) ? v.toFixed(2) : "—",
  );
  return `${parts[0]} × ${parts[1]} × ${parts[2]}`;
}

export function formatCompactGeometryBadge(
  geometry: AssetGeometrySpecsDto | null | undefined,
): string | null {
  if (!geometry) return null;
  const fmt = geometry.format.trim().toUpperCase() || "3D";
  const tris = Number.isFinite(geometry.triangleCount)
    ? geometry.triangleCount.toLocaleString("ja-JP")
    : "0";
  return `${fmt} · ${tris}三角`;
}

function escapeXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function encodeSvgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Generates crisp zero-network 256×256 studio SVG preview thumbnails for browser preview
 * and fallback rendering when a native thumbnail file has not yet been generated.
 */
export function buildAssetThumbnailDataUri(entry: {
  id: string;
  title: string;
  kind: AssetLibraryKindDto;
  originalFilename?: string;
  geometry?: AssetGeometrySpecsDto | null;
}): string {
  const safeTitle = escapeXml(entry.title.slice(0, 14));
  const ext = escapeXml(
    (
      entry.geometry?.format ||
      entry.originalFilename?.split(".").pop() ||
      entry.kind
    ).toUpperCase(),
  );

  if (entry.id === "lib_bt_speaker_01") {
    return encodeSvgDataUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg1" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#191d25"/>
      <stop offset="100%" stop-color="#101319"/>
    </linearGradient>
    <linearGradient id="body1" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#3c4352"/>
      <stop offset="50%" stop-color="#262b35"/>
      <stop offset="100%" stop-color="#191c23"/>
    </linearGradient>
    <radialGradient id="led1" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#fde68a"/>
      <stop offset="55%" stop-color="#f59e0b"/>
      <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="256" height="256" fill="url(#bg1)"/>
  <g stroke="#2a313f" stroke-width="1" opacity="0.65">
    <path d="M16 196 L128 232 L240 196 L128 160 Z" fill="#151922"/>
    <line x1="72" y1="178" x2="184" y2="214"/>
    <line x1="184" y1="178" x2="72" y2="214"/>
  </g>
  <ellipse cx="128" cy="182" rx="84" ry="18" fill="#07090d" opacity="0.72"/>
  <rect x="42" y="88" width="172" height="86" rx="18" fill="url(#body1)" stroke="#626d82" stroke-width="2"/>
  <rect x="52" y="98" width="152" height="66" rx="11" fill="#151820" stroke="#394151" stroke-width="1.5"/>
  <g fill="#465066">
    <circle cx="72" cy="116" r="2.6"/><circle cx="84" cy="116" r="2.6"/><circle cx="96" cy="116" r="2.6"/><circle cx="108" cy="116" r="2.6"/><circle cx="120" cy="116" r="2.6"/><circle cx="132" cy="116" r="2.6"/><circle cx="144" cy="116" r="2.6"/><circle cx="156" cy="116" r="2.6"/><circle cx="168" cy="116" r="2.6"/><circle cx="180" cy="116" r="2.6"/>
    <circle cx="72" cy="130" r="2.6"/><circle cx="84" cy="130" r="2.6"/><circle cx="96" cy="130" r="2.6"/><circle cx="108" cy="130" r="2.6"/><circle cx="120" cy="130" r="2.6"/><circle cx="132" cy="130" r="2.6"/><circle cx="144" cy="130" r="2.6"/><circle cx="156" cy="130" r="2.6"/><circle cx="168" cy="130" r="2.6"/><circle cx="180" cy="130" r="2.6"/>
    <circle cx="72" cy="144" r="2.6"/><circle cx="84" cy="144" r="2.6"/><circle cx="96" cy="144" r="2.6"/><circle cx="108" cy="144" r="2.6"/><circle cx="120" cy="144" r="2.6"/><circle cx="132" cy="144" r="2.6"/><circle cx="144" cy="144" r="2.6"/><circle cx="156" cy="144" r="2.6"/><circle cx="168" cy="144" r="2.6"/><circle cx="180" cy="144" r="2.6"/>
  </g>
  <rect x="86" y="79" width="22" height="7" rx="3.5" fill="#4f586b"/>
  <rect x="116" y="79" width="24" height="7" rx="3.5" fill="#4f586b"/>
  <rect x="148" y="79" width="22" height="7" rx="3.5" fill="#4f586b"/>
  <circle cx="195" cy="108" r="11" fill="url(#led1)"/>
  <circle cx="195" cy="108" r="3.5" fill="#fef3c7"/>
  <text x="20" y="240" fill="#9aa0ad" font-family="system-ui,sans-serif" font-size="11" font-weight="600">GLB · PBR ALUMINUM</text>
</svg>`);
  }

  if (entry.id === "lib_desk_lamp_02") {
    return encodeSvgDataUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg2" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#1d1a16"/>
      <stop offset="100%" stop-color="#111318"/>
    </linearGradient>
    <radialGradient id="warm2" cx="50%" cy="46%" r="48%">
      <stop offset="0%" stop-color="#fef3c7" stop-opacity="0.95"/>
      <stop offset="40%" stop-color="#f59e0b" stop-opacity="0.45"/>
      <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="brass" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#8c6a2b"/>
      <stop offset="45%" stop-color="#e3be6c"/>
      <stop offset="100%" stop-color="#7c5d22"/>
    </linearGradient>
  </defs>
  <rect width="256" height="256" fill="url(#bg2)"/>
  <circle cx="136" cy="114" r="96" fill="url(#warm2)"/>
  <ellipse cx="116" cy="204" rx="56" ry="13" fill="#090a0d" opacity="0.72"/>
  <ellipse cx="116" cy="197" rx="44" ry="11" fill="url(#brass)" stroke="#f3d68b" stroke-width="1.2"/>
  <path d="M112 194 L112 118 Q112 68 148 68 Q166 68 166 84" fill="none" stroke="url(#brass)" stroke-width="8" stroke-linecap="round"/>
  <path d="M126 116 C126 84 198 84 198 116 L190 132 L134 132 Z" fill="#fef3c7" fill-opacity="0.82" stroke="#fde68a" stroke-width="2"/>
  <ellipse cx="162" cy="132" rx="28" ry="6" fill="#fffbeb"/>
  <text x="20" y="240" fill="#d9b978" font-family="system-ui,sans-serif" font-size="11" font-weight="600">GLTF · 3000K GLASS</text>
</svg>`);
  }

  if (entry.id === "lib_neon_city_03") {
    return encodeSvgDataUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="sky3" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0b1524"/>
      <stop offset="55%" stop-color="#15263d"/>
      <stop offset="100%" stop-color="#0d111a"/>
    </linearGradient>
    <radialGradient id="tealGlow" cx="28%" cy="44%" r="36%">
      <stop offset="0%" stop-color="#2dd4bf" stop-opacity="0.7"/>
      <stop offset="100%" stop-color="#2dd4bf" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="amberGlow" cx="76%" cy="48%" r="36%">
      <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.72"/>
      <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="256" height="256" fill="url(#sky3)"/>
  <rect width="256" height="256" fill="url(#tealGlow)"/>
  <rect width="256" height="256" fill="url(#amberGlow)"/>
  <rect x="18" y="66" width="44" height="114" fill="#101a28"/>
  <rect x="68" y="42" width="48" height="138" fill="#132133"/>
  <rect x="148" y="54" width="46" height="126" fill="#151d2e"/>
  <rect x="198" y="76" width="42" height="104" fill="#111827"/>
  <rect x="28" y="84" width="22" height="58" rx="3" fill="#14b8a6" opacity="0.88"/>
  <rect x="160" y="74" width="24" height="62" rx="3" fill="#f59e0b" opacity="0.9"/>
  <circle cx="94" cy="112" r="14" fill="#5eead4" opacity="0.34"/>
  <circle cx="132" cy="96" r="10" fill="#fbbf24" opacity="0.3"/>
  <rect x="0" y="176" width="256" height="80" fill="#090e17"/>
  <rect x="30" y="182" width="20" height="44" fill="#14b8a6" opacity="0.32"/>
  <rect x="162" y="182" width="22" height="44" fill="#f59e0b" opacity="0.34"/>
  <text x="20" y="242" fill="#94a3b8" font-family="system-ui,sans-serif" font-size="11" font-weight="600">PNG · 3840×2160 BOKEH</text>
</svg>`);
  }

  if (entry.id === "lib_cinematic_bgm_04") {
    return encodeSvgDataUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg4" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#12211c"/>
      <stop offset="100%" stop-color="#11151b"/>
    </linearGradient>
    <linearGradient id="wave4" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#6ee7b7"/>
      <stop offset="100%" stop-color="#10b981"/>
    </linearGradient>
  </defs>
  <rect width="256" height="256" fill="url(#bg4)"/>
  <line x1="20" y1="128" x2="236" y2="128" stroke="#244237" stroke-width="1.5"/>
  <g fill="url(#wave4)">
    <rect x="26" y="114" width="6" height="28" rx="3"/>
    <rect x="38" y="96" width="6" height="64" rx="3"/>
    <rect x="50" y="82" width="6" height="92" rx="3"/>
    <rect x="62" y="102" width="6" height="52" rx="3"/>
    <rect x="74" y="68" width="6" height="120" rx="3"/>
    <rect x="86" y="54" width="6" height="148" rx="3"/>
    <rect x="98" y="84" width="6" height="88" rx="3"/>
    <rect x="110" y="98" width="6" height="60" rx="3"/>
    <rect x="122" y="64" width="6" height="128" rx="3"/>
    <rect x="134" y="48" width="6" height="160" rx="3"/>
    <rect x="146" y="76" width="6" height="104" rx="3"/>
    <rect x="158" y="92" width="6" height="72" rx="3"/>
    <rect x="170" y="66" width="6" height="124" rx="3"/>
    <rect x="182" y="88" width="6" height="80" rx="3"/>
    <rect x="194" y="104" width="6" height="48" rx="3"/>
    <rect x="206" y="94" width="6" height="68" rx="3"/>
    <rect x="218" y="112" width="6" height="32" rx="3"/>
  </g>
  <text x="20" y="240" fill="#6ee7b7" font-family="system-ui,sans-serif" font-size="11" font-weight="600">WAV · 48kHz -16 LUFS</text>
</svg>`);
  }

  const meta = ASSET_KIND_META[entry.kind];
  const glyph =
    entry.kind === "model3d"
      ? `<polygon points="128,54 190,88 190,156 128,190 66,156 66,88" fill="${meta.accentHex}" fill-opacity="0.18" stroke="${meta.accentHex}" stroke-width="3"/>
         <polyline points="66,88 128,122 190,88" fill="none" stroke="${meta.accentHex}" stroke-width="2.5"/>
         <line x1="128" y1="122" x2="128" y2="190" stroke="${meta.accentHex}" stroke-width="2.5"/>`
      : entry.kind === "audio"
        ? `<g fill="${meta.accentHex}">
             <rect x="64" y="102" width="10" height="52" rx="4"/>
             <rect x="84" y="74" width="10" height="108" rx="4"/>
             <rect x="104" y="90" width="10" height="76" rx="4"/>
             <rect x="124" y="60" width="10" height="136" rx="4"/>
             <rect x="144" y="84" width="10" height="88" rx="4"/>
             <rect x="164" y="70" width="10" height="116" rx="4"/>
             <rect x="184" y="104" width="10" height="48" rx="4"/>
           </g>`
        : entry.kind === "video"
          ? `<rect x="52" y="72" width="152" height="106" rx="10" fill="${meta.accentHex}" fill-opacity="0.16" stroke="${meta.accentHex}" stroke-width="2.5"/>
             <polygon points="114,102 154,125 114,148" fill="${meta.accentHex}"/>`
          : `<rect x="54" y="68" width="148" height="114" rx="10" fill="${meta.accentHex}" fill-opacity="0.16" stroke="${meta.accentHex}" stroke-width="2.5"/>
             <circle cx="96" cy="104" r="14" fill="${meta.accentHex}" opacity="0.8"/>
             <path d="M64 166 L108 126 L138 152 L162 132 L192 166 Z" fill="${meta.accentHex}" opacity="0.65"/>`;

  return encodeSvgDataUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <rect width="256" height="256" fill="#171a21"/>
  <rect x="12" y="12" width="232" height="232" rx="12" fill="#1d212b" stroke="#2d3340" stroke-width="1.5"/>
  ${glyph}
  <text x="24" y="226" fill="#d0d5df" font-family="system-ui,sans-serif" font-size="12" font-weight="600">${safeTitle}</text>
  <text x="24" y="241" fill="${meta.badgeText}" font-family="system-ui,sans-serif" font-size="10" font-weight="600">${ext} · SHARED ASSET</text>
</svg>`);
}

const SPEAKER_TRIMESH_SCRIPT = `import numpy as np
import trimesh

# 精密Bluetoothスピーカー (CM向け工業デザイン基準)
scene = trimesh.Scene()

# 1. 陽極酸化マットアルミ筐体 (W=180mm, H=85mm, D=72mm)
chassis = trimesh.creation.box(extents=[0.180, 0.085, 0.072])
chassis.visual.material = trimesh.visual.material.PBRMaterial(
    baseColorFactor=[44, 48, 56, 255],
    metallicFactor=0.82,
    roughnessFactor=0.34,
)
scene.add_geometry(chassis, node_name="aluminum_chassis")

# 2. パンチングスピーカーグリル + 暖色LEDインジケーター
grille = trimesh.creation.box(extents=[0.156, 0.064, 0.004])
grille.apply_translation([0.0, 0.0, 0.036])
scene.add_geometry(grille, node_name="perforated_grille")

led = trimesh.creation.cylinder(radius=0.003, height=0.002, sections=24)
led.apply_translation([0.076, 0.028, 0.037])
scene.add_geometry(led, node_name="amber_led")

scene.export("bluetooth_speaker.glb")`;

const LAMP_TRIMESH_SCRIPT = `import trimesh

# スタジオ卓上ランプ (真鍮ベース + 3000K フロストガラスシェード)
scene = trimesh.Scene()

base = trimesh.creation.cylinder(radius=0.075, height=0.018, sections=48)
base.visual.material = trimesh.visual.material.PBRMaterial(
    baseColorFactor=[216, 178, 98, 255],
    metallicFactor=0.92,
    roughnessFactor=0.24,
)
scene.add_geometry(base, node_name="brass_base")

shade = trimesh.creation.icosphere(subdivisions=3, radius=0.095)
shade.apply_translation([0.04, 0.29, 0.0])
shade.visual.material = trimesh.visual.material.PBRMaterial(
    baseColorFactor=[255, 245, 224, 210],
    metallicFactor=0.0,
    roughnessFactor=0.28,
)
scene.add_geometry(shade, node_name="frosted_glass_shade")

scene.export("studio_desk_lamp.gltf")`;

export function createSeedLibraryEntries(): AssetLibraryEntryDto_Serialize[] {
  const entries: AssetLibraryEntryDto_Serialize[] = [
    {
      id: "lib_bt_speaker_01",
      title: "精密Bluetoothスピーカー (GLB)",
      kind: "model3d",
      originalFilename: "bluetooth_speaker.glb",
      storedRelPath: "entries/lib_bt_speaker_01/bluetooth_speaker.glb",
      companionRelPaths: [],
      thumbnailRelPath: "entries/lib_bt_speaker_01/thumb.png",
      thumbnailUri: null,
      fileSizeBytes: 1_842_600,
      geometry: {
        format: "glb",
        vertexCount: 8420,
        triangleCount: 12480,
        materialCount: 4,
        boundsSize: [0.18, 0.085, 0.072],
        hasTextures: true,
      },
      recipe: {
        language: "python",
        script: SPEAKER_TRIMESH_SCRIPT,
        prompt:
          "ミニマル工業デザインのポータブルBluetoothスピーカーをGLBで生成。アルマイト黒アルミ筐体、規則配列パンチンググリル、凹み加工の操作ボタン、右端に淡いアンバーLED。",
        qualityNotes:
          "エッジのハイライトが飛ばないよう金属粗さ 0.34・面取り分割数 4 以上を維持。正面パンチング穴は 1.4mm ピッチでモアレ防止。底面シリコン足は 1.5mm 高さで接地影を自然に出す。",
        styleSummary:
          "プロダクトCM向けミニマル工業デザイン。陽極酸化マットアルミ筐体＋穿孔グリル＋暖色LED。",
        tags: ["3Dモデル", "ガジェット", "プロダクト", "金属質感", "CM品質"],
        rating: 5,
      },
      createdAtIso: "2026-12-18T10:15:00.000Z",
      updatedAtIso: "2026-12-21T16:40:00.000Z",
      usedInProjects: ["ガジェット紹介ショート動画_2026Q4", "春の新製品サムネイル"],
    },
    {
      id: "lib_desk_lamp_02",
      title: "スタジオ卓上ランプ (GLTF)",
      kind: "model3d",
      originalFilename: "studio_desk_lamp.gltf",
      storedRelPath: "entries/lib_desk_lamp_02/studio_desk_lamp.gltf",
      companionRelPaths: ["entries/lib_desk_lamp_02/studio_desk_lamp.bin"],
      thumbnailRelPath: "entries/lib_desk_lamp_02/thumb.png",
      thumbnailUri: null,
      fileSizeBytes: 1_264_000,
      geometry: {
        format: "gltf",
        vertexCount: 6190,
        triangleCount: 9640,
        materialCount: 3,
        boundsSize: [0.24, 0.42, 0.24],
        hasTextures: false,
      },
      recipe: {
        language: "python",
        script: LAMP_TRIMESH_SCRIPT,
        prompt:
          "真鍮ベースとフロストガラスシェードを組み合わせたスタジオ卓上ランプをGLTFで作成。3000K暖色発光コアと48分割の滑らかな曲率シェード。",
        qualityNotes:
          "フロストガラスは透過率 0.72・粗さ 0.28 で内側の芯が柔らかく滲む設定。真鍮アームは金属度 0.92・粗さ 0.24 で暖色反射を確保。回転体は 48 セグメント以上を厳守。",
        styleSummary:
          "建築照明テイストの真鍮×フロストガラス卓上ランプ。3000K 間接光で背景ボケでも立体感を維持。",
        tags: ["3Dモデル", "照明", "ガラス", "真鍮", "インテリア"],
        rating: 5,
      },
      createdAtIso: "2026-12-16T08:30:00.000Z",
      updatedAtIso: "2026-12-20T14:20:00.000Z",
      usedInProjects: ["書斎モーショングラフィックス"],
    },
    {
      id: "lib_neon_city_03",
      title: "ネオン都市背景 (PNG)",
      kind: "image",
      originalFilename: "neon_tokyo_alley_4k.png",
      storedRelPath: "entries/lib_neon_city_03/neon_tokyo_alley_4k.png",
      companionRelPaths: [],
      thumbnailRelPath: "entries/lib_neon_city_03/thumb.png",
      thumbnailUri: null,
      fileSizeBytes: 6_420_000,
      geometry: null,
      recipe: {
        language: "prompt",
        script: undefined,
        prompt:
          "Rain-slicked Tokyo back-alley at dusk, shallow depth of field bokeh, subtle teal and warm amber neon reflections on wet asphalt, clean dark negative space in center for product compositing, 3840x2160.",
        qualityNotes:
          "4K（3840×2160）高階調を維持。中央被写体配置エリアは輝度 18〜32% に抑え、テロップ・3D商品合成時の視認性を最優先。",
        styleSummary:
          "雨上がりのサイバー路地裏。ティール＆アンバー補色設計で手前被写体の輪郭を浮かび上がらせる浅ボケ背景。",
        tags: ["背景", "ネオン", "サイバー", "4K", "合成用"],
        rating: 4,
      },
      createdAtIso: "2026-12-14T19:00:00.000Z",
      updatedAtIso: "2026-12-19T11:05:00.000Z",
      usedInProjects: ["ナイトレビューOP", "ガジェット紹介ショート動画_2026Q4"],
    },
    {
      id: "lib_cinematic_bgm_04",
      title: "シネマティックBGM (WAV)",
      kind: "audio",
      originalFilename: "felt_piano_underscore_96bpm.wav",
      storedRelPath: "entries/lib_cinematic_bgm_04/felt_piano_underscore_96bpm.wav",
      companionRelPaths: [],
      thumbnailRelPath: "entries/lib_cinematic_bgm_04/thumb.png",
      thumbnailUri: null,
      fileSizeBytes: 18_240_000,
      geometry: null,
      recipe: {
        language: "prompt",
        script: undefined,
        prompt:
          "Minimal felt piano and warm analog pad underscore at 96 BPM, subtle sub pulse, spacious midrange pocket for voiceover narration, clean 8-bar loop structure, mastered to -16 LUFS.",
        qualityNotes:
          "48kHz / 24bit 非圧縮 WAV、統合ラウドネス -16.0 LUFS・トゥルーピーク -1.5 dBTP。ナレーション被り帯域（250Hz〜3kHz）に 2dB のポケットを確保済み。",
        styleSummary:
          "96 BPM の抑制されたアナログシンセ＋フェルトピアノ。解説ナレーションを邪魔しないプロダクト紹介向けアンダースコア。",
        tags: ["BGM", "シネマティック", "解説向け", "48kHz", "ピアノ"],
        rating: 5,
      },
      createdAtIso: "2026-12-12T12:00:00.000Z",
      updatedAtIso: "2026-12-18T21:10:00.000Z",
      usedInProjects: ["ガジェット紹介ショート動画_2026Q4", "製品ローンチティザー"],
    },
  ];
  return entries.map((entry) => ({
    ...entry,
    thumbnailUri: buildAssetThumbnailDataUri(entry),
  }));
}

export function filterAssetLibraryEntries(
  entries: readonly AssetLibraryEntryDto_Serialize[],
  options: AssetLibraryFilterOptions,
): AssetLibraryEntryDto_Serialize[] {
  const tokens = options.text
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  const tagLower = options.tag?.trim().toLowerCase() || null;
  const minRating = Math.max(0, Math.min(5, Math.floor(options.minRating || 0)));

  const filtered = entries.filter((entry) => {
    if (options.kind !== "all" && entry.kind !== options.kind) {
      return false;
    }
    if (minRating > 0 && entry.recipe.rating < minRating) {
      return false;
    }
    if (tagLower) {
      const hasTag = entry.recipe.tags.some((t) => t.trim().toLowerCase() === tagLower);
      if (!hasTag) return false;
    }
    if (tokens.length > 0) {
      const haystack = [
        entry.title,
        entry.originalFilename,
        entry.kind,
        ASSET_KIND_META[entry.kind].labelJa,
        entry.recipe.styleSummary,
        entry.recipe.qualityNotes,
        entry.recipe.prompt ?? "",
        entry.recipe.script ?? "",
        entry.recipe.language ?? "",
        ...entry.recipe.tags,
        ...entry.usedInProjects,
        entry.geometry?.format ?? "",
      ]
        .join("\n")
        .toLowerCase();
      for (const token of tokens) {
        if (!haystack.includes(token)) {
          return false;
        }
      }
    }
    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (options.sortBy) {
      case "rating_desc":
        if (b.recipe.rating !== a.recipe.rating) return b.recipe.rating - a.recipe.rating;
        return b.updatedAtIso.localeCompare(a.updatedAtIso);
      case "usage_desc":
        if (b.usedInProjects.length !== a.usedInProjects.length) {
          return b.usedInProjects.length - a.usedInProjects.length;
        }
        return b.updatedAtIso.localeCompare(a.updatedAtIso);
      case "title_asc":
        return a.title.localeCompare(b.title, "ja");
      default:
        return b.updatedAtIso.localeCompare(a.updatedAtIso);
    }
  });
  return sorted;
}

export function extractLibraryTagCounts(
  entries: readonly AssetLibraryEntryDto_Serialize[],
): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    for (const tag of entry.recipe.tags) {
      const trimmed = tag.trim();
      if (!trimmed) continue;
      counts.set(trimmed, (counts.get(trimmed) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "ja"));
}

/**
 * Formats a structured Japanese AI handoff prompt containing style summary, quality standards,
 * 3D geometry specs, prompt, and exact generator script verbatim so creators can paste it
 * straight to Codex / Antigravity / Claude.
 */
export function buildAiReferenceHandoffText(entry: AssetLibraryEntryDto_Serialize): string {
  const kindLabel = ASSET_KIND_META[entry.kind].labelJa;
  const lines: string[] = [
    "【Shitateya 共有素材ライブラリー参照レシピ】",
    "以下の既存素材と同じ品質水準・テイスト・造形設計に合わせて、新しい素材（または派生バリエーション）を作成してください。",
    "",
    `- 素材タイトル: ${entry.title}`,
    `- 種別: ${kindLabel} (${entry.originalFilename})`,
    `- 品質評価: ★${entry.recipe.rating}/5`,
  ];

  if (entry.recipe.tags.length > 0) {
    lines.push(`- タグ: ${entry.recipe.tags.join(", ")}`);
  }

  if (entry.geometry) {
    lines.push(
      "",
      "### 3D ジオメトリ仕様",
      `- 形式: ${entry.geometry.format.toUpperCase()}`,
      `- 頂点数 / 三角形数: ${entry.geometry.vertexCount.toLocaleString("ja-JP")} 頂点 / ${entry.geometry.triangleCount.toLocaleString("ja-JP")} 三角形`,
      `- マテリアル数: ${entry.geometry.materialCount}`,
      `- 寸法 (W×H×D): ${formatGeometryBounds(entry.geometry.boundsSize)}`,
      `- テクスチャ: ${entry.geometry.hasTextures ? "あり" : "なし"}`,
    );
  }

  if (entry.recipe.styleSummary.trim()) {
    lines.push("", "### テイスト要約", entry.recipe.styleSummary.trim());
  }

  if (entry.recipe.qualityNotes.trim()) {
    lines.push("", "### 品質メモ・制作基準", entry.recipe.qualityNotes.trim());
  }

  if (entry.recipe.prompt?.trim()) {
    lines.push("", "### AI プロンプト控え", entry.recipe.prompt.trim());
  }

  if (entry.recipe.script?.trim()) {
    const lang = entry.recipe.language?.trim() || "python";
    lines.push("", "### 生成スクリプト控え", `\`\`\`${lang}`, entry.recipe.script, "```");
  }

  return lines.join("\n");
}

function readStoredBrowserEntries(storageKey: string): AssetLibraryEntryDto_Serialize[] {
  if (typeof window === "undefined" || !window.localStorage) {
    return createSeedLibraryEntries();
  }
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) {
      const seeded = createSeedLibraryEntries();
      window.localStorage.setItem(storageKey, JSON.stringify(seeded));
      return seeded;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      const seeded = createSeedLibraryEntries();
      window.localStorage.setItem(storageKey, JSON.stringify(seeded));
      return seeded;
    }
    return parsed as AssetLibraryEntryDto_Serialize[];
  } catch {
    return createSeedLibraryEntries();
  }
}

function writeStoredBrowserEntries(
  storageKey: string,
  entries: readonly AssetLibraryEntryDto_Serialize[],
): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(entries));
  } catch {
    // Ignore storage quota / private mode failures in browser preview
  }
}

export function createBrowserAssetLibraryClient(options?: {
  storageKey?: string;
  initialEntries?: AssetLibraryEntryDto_Serialize[];
}): AssetLibraryClient {
  const storageKey = options?.storageKey ?? ASSET_LIBRARY_STORAGE_KEY;
  let memoryEntries: AssetLibraryEntryDto_Serialize[] = options?.initialEntries
    ? options.initialEntries.map((item) => structuredClone(item))
    : readStoredBrowserEntries(storageKey);
  let seqCounter = memoryEntries.length + 1;

  const persist = () => {
    if (!options?.initialEntries) {
      writeStoredBrowserEntries(storageKey, memoryEntries);
    }
  };

  return {
    mode: "browser",

    async listEntries(query) {
      const filter: AssetLibraryFilterOptions = {
        text: query?.text ?? "",
        kind: query?.kind ?? "all",
        tag: query?.tags && query.tags.length > 0 ? query.tags[0] : null,
        minRating: query?.minRating ?? 0,
        sortBy: "updated_desc",
      };
      const filtered = filterAssetLibraryEntries(memoryEntries, filter);
      const limited =
        typeof query?.limit === "number" && query.limit > 0
          ? filtered.slice(0, query.limit)
          : filtered;
      return limited.map((item) => structuredClone(item));
    },

    async getEntry(entryId) {
      const found = memoryEntries.find((item) => item.id === entryId);
      if (!found) {
        throw new Error(`共有素材ライブラリー項目が見つかりません: ${entryId}`);
      }
      return structuredClone(found);
    },

    async saveAsset(request) {
      const title = request.title.trim();
      const sourcePath = request.sourcePath.trim();
      if (!title) {
        throw new Error("素材タイトルを入力してください");
      }
      if (!sourcePath) {
        throw new Error("登録する素材のパスまたはプロジェクト素材を選択してください");
      }
      const filename = sourcePath.split(/[\\/]/).pop() || sourcePath;
      const kind = request.kind ?? inferAssetKindFromPath(filename);
      const now = new Date().toISOString();
      const id = `lib_user_${String(seqCounter++).padStart(3, "0")}_${Date.now().toString(36)}`;
      const ext = filename.includes(".")
        ? (filename.split(".").pop()?.toLowerCase() ?? "glb")
        : "glb";
      const geometry: AssetGeometrySpecsDto | null =
        kind === "model3d"
          ? {
              format: ext,
              vertexCount: 4860,
              triangleCount: 7420,
              materialCount: 3,
              boundsSize: [0.22, 0.14, 0.12],
              hasTextures: true,
            }
          : null;

      const entry: AssetLibraryEntryDto_Serialize = {
        id,
        title,
        kind,
        originalFilename: filename,
        storedRelPath: `entries/${id}/${filename}`,
        companionRelPaths: [],
        thumbnailRelPath: `entries/${id}/thumb.png`,
        thumbnailUri: null,
        fileSizeBytes: kind === "model3d" ? 980_000 : kind === "audio" ? 4_200_000 : 1_450_000,
        geometry,
        recipe: {
          language: request.language?.trim() || undefined,
          script: request.script?.trim() ? request.script : undefined,
          prompt: request.prompt?.trim() ? request.prompt.trim() : undefined,
          qualityNotes: request.qualityNotes?.trim() ?? "",
          styleSummary: request.styleSummary?.trim() ?? "",
          tags: normalizeTags(request.tags),
          rating: clampRating(request.rating),
        },
        createdAtIso: now,
        updatedAtIso: now,
        usedInProjects: request.sourceProject?.trim() ? [request.sourceProject.trim()] : [],
      };
      entry.thumbnailUri = buildAssetThumbnailDataUri(entry);
      memoryEntries = [entry, ...memoryEntries];
      persist();
      return structuredClone(entry);
    },

    async updateEntry(request) {
      const idx = memoryEntries.findIndex((item) => item.id === request.entryId);
      if (idx < 0) {
        throw new Error(`更新対象のライブラリー項目が見つかりません: ${request.entryId}`);
      }
      const prev = memoryEntries[idx];
      const next: AssetLibraryEntryDto_Serialize = {
        ...prev,
        title:
          request.title !== undefined && request.title !== null
            ? request.title.trim() || prev.title
            : prev.title,
        updatedAtIso: new Date().toISOString(),
        recipe: {
          ...prev.recipe,
          language:
            request.language !== undefined
              ? request.language?.trim() || undefined
              : prev.recipe.language,
          script:
            request.script !== undefined
              ? request.script?.trim()
                ? request.script
                : undefined
              : prev.recipe.script,
          prompt:
            request.prompt !== undefined ? request.prompt?.trim() || undefined : prev.recipe.prompt,
          qualityNotes:
            request.qualityNotes !== undefined && request.qualityNotes !== null
              ? request.qualityNotes.trim()
              : prev.recipe.qualityNotes,
          styleSummary:
            request.styleSummary !== undefined && request.styleSummary !== null
              ? request.styleSummary.trim()
              : prev.recipe.styleSummary,
          tags:
            request.tags !== undefined && request.tags !== null
              ? normalizeTags(request.tags)
              : prev.recipe.tags,
          rating:
            request.rating !== undefined && request.rating !== null
              ? clampRating(request.rating)
              : prev.recipe.rating,
        },
      };
      memoryEntries = memoryEntries.map((item, i) => (i === idx ? next : item));
      persist();
      return structuredClone(next);
    },

    async deleteEntry(entryId) {
      const exists = memoryEntries.some((item) => item.id === entryId);
      if (!exists) {
        throw new Error(`削除対象のライブラリー項目が見つかりません: ${entryId}`);
      }
      memoryEntries = memoryEntries.filter((item) => item.id !== entryId);
      persist();
    },

    async restoreEntry(entry) {
      const cloned = structuredClone(entry);
      const exists = memoryEntries.some((item) => item.id === cloned.id);
      memoryEntries = exists
        ? memoryEntries.map((item) => (item.id === cloned.id ? cloned : item))
        : [cloned, ...memoryEntries];
      persist();
      return structuredClone(cloned);
    },

    async importToProject({ projectId, projectName, entryId }) {
      const idx = memoryEntries.findIndex((item) => item.id === entryId);
      if (idx < 0) {
        throw new Error(`取り込み対象のライブラリー項目が見つかりません: ${entryId}`);
      }
      const prev = memoryEntries[idx];
      const usageLabel = projectName?.trim() || projectId;
      const nextUsed = prev.usedInProjects.includes(usageLabel)
        ? prev.usedInProjects
        : [...prev.usedInProjects, usageLabel];
      const updated: AssetLibraryEntryDto_Serialize = {
        ...prev,
        usedInProjects: nextUsed,
        updatedAtIso: new Date().toISOString(),
      };
      memoryEntries = memoryEntries.map((item, i) => (i === idx ? updated : item));
      persist();
      const importedPath = `library://${updated.id}/${updated.originalFilename}`;
      return {
        entry: structuredClone(updated),
        importedPath,
        mediaAssetId: `lib_media_${updated.id}`,
        snapshot: null,
      };
    },

    resolveThumbnailUrl(entry) {
      if (entry.thumbnailUri?.startsWith("data:image/")) {
        return entry.thumbnailUri;
      }
      return buildAssetThumbnailDataUri(entry);
    },
  };
}

export function createTauriAssetLibraryClient(): AssetLibraryClient {
  return {
    mode: "tauri",

    async listEntries(query) {
      return commands.listAssetLibraryEntries(query ?? null);
    },

    async getEntry(entryId) {
      return commands.getAssetLibraryEntry(entryId);
    },

    async saveAsset(request) {
      return commands.saveAssetToLibrary(request);
    },

    async updateEntry(request) {
      return commands.updateAssetLibraryEntry(request);
    },

    async deleteEntry(entryId) {
      await commands.deleteAssetLibraryEntry(entryId);
    },

    async importToProject({ projectId, entryId }) {
      const res = await commands.importLibraryAssetToProject(projectId, entryId);
      return {
        entry: res.entry,
        importedPath: res.importedPath,
        mediaAssetId: res.mediaAssetId,
        snapshot: res.snapshot,
      };
    },

    resolveThumbnailUrl(entry) {
      if (entry.thumbnailUri?.trim()) {
        return entry.thumbnailUri;
      }
      if (entry.thumbnailRelPath?.trim()) {
        return `shitateya-media://localhost/library-thumb/${entry.id}`;
      }
      return buildAssetThumbnailDataUri(entry);
    },
  };
}

export function createDefaultAssetLibraryClient(): AssetLibraryClient {
  return isTauriRuntime() ? createTauriAssetLibraryClient() : createBrowserAssetLibraryClient();
}
