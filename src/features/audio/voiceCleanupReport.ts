import type { VoiceCleanupSpec } from "./voiceCleanupEngine";
import type { VoiceCleanupCustomPreset } from "./voiceCleanupPresetStore";

export type VoiceCleanupShareFormat = "json" | "markdown" | "csv";

const INTERNAL_ID_OR_PATH_PATTERN =
  /\b(?:wb|cut|char|track|clip|proj|preset|node|asset|trk|bus|vc)_[a-zA-Z0-9_-]+|\/home\/[^\s"'`]+|\/Users\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+|file:\/\/[^\s"'`]+/g;

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    out += (code >= 0 && code <= 31) || code === 127 ? " " : raw[i];
  }
  return out;
}

export function sanitizeVoiceReportText(raw: unknown, maxLen = 120): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw)
    .replace(INTERNAL_ID_OR_PATH_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function hasVoiceReportInternalLeak(text: string): boolean {
  INTERNAL_ID_OR_PATH_PATTERN.lastIndex = 0;
  return INTERNAL_ID_OR_PATH_PATTERN.test(text);
}

function escapeCsvCell(raw: string): string {
  const cleaned = stripControlChars(raw).replace(INTERNAL_ID_OR_PATH_PATTERN, "");
  const safe = /^[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function formatHumModeJa(mode: VoiceCleanupSpec["humRemovalMode"]): string {
  switch (mode) {
    case "50hz_east_jp":
      return "50Hz（東日本）";
    case "60hz_west_jp":
      return "60Hz（西日本）";
    default:
      return "切";
  }
}

function formatDb(value: number): string {
  if (!Number.isFinite(value)) return "0.0 dB";
  const clamped = Math.max(-60, value);
  if (clamped <= -40) return "-40.0+ dB";
  return `${clamped >= 0 ? "+" : ""}${clamped.toFixed(1)} dB`;
}

export interface VoiceCleanupReportInput {
  presetLabel: string;
  spec: VoiceCleanupSpec;
  bypassCompare: boolean;
  readouts: {
    humHz: number;
    rumbleDb: number;
    humDb: number;
    voice1kDb: number;
    deEsserDb: number;
  };
  customPresets: readonly VoiceCleanupCustomPreset[];
}

export function buildVoiceCleanupMarkdownReport(input: VoiceCleanupReportInput): string {
  const { spec, readouts } = input;
  const presetName = sanitizeVoiceReportText(input.presetLabel, 60) || "カスタム調整";
  const statusJa = input.bypassCompare
    ? "原音比較中（処理バイパス）"
    : spec.enabled
      ? "有効"
      : "切（待機中）";
  const lines: string[] = [
    "# 音声クリア化・ノイズ除去 整音検品報告書",
    "",
    `- 適用プリセット: ${presetName}`,
    `- 動作状態: ${statusJa}`,
    `- 話し声強調: ${Math.round(spec.voiceIsolationPct)}%`,
    `- 風切り音カット: ${spec.rumbleCutHz === 0 ? "切" : `${spec.rumbleCutHz} Hz`}`,
    `- 電源ハム除去: ${formatHumModeJa(spec.humRemovalMode)}`,
    `- 歯擦音低減: -${spec.deEsserReductionDb.toFixed(1)} dB（対象帯域 ${(spec.deEsserFreqHz / 1000).toFixed(1)} kHz）`,
    `- 明瞭度: +${spec.clarityBoostDb.toFixed(1)} dB`,
    "",
    "## 主要周波数応答（実測値）",
    "",
    `- 低域 35Hz: ${formatDb(readouts.rumbleDb)}`,
    `- ハム ${readouts.humHz}Hz: ${formatDb(readouts.humDb)}`,
    `- 声 1kHz: ${formatDb(readouts.voice1kDb)}`,
    `- 歯擦音 ${(spec.deEsserFreqHz / 1000).toFixed(1)}kHz: ${formatDb(readouts.deEsserDb)}`,
  ];

  if (input.customPresets.length > 0) {
    lines.push("", "## 自作整音設定一覧", "");
    for (const preset of input.customPresets) {
      const name = sanitizeVoiceReportText(preset.name, 60) || "名称未設定";
      const note = sanitizeVoiceReportText(preset.note, 120);
      const p = preset.params;
      lines.push(
        `- ${preset.favorite ? "★ " : ""}${name}（強調 ${p.voiceIsolationPct}% / 低域 ${p.rumbleCutHz === 0 ? "切" : `${p.rumbleCutHz}Hz`} / ハム ${formatHumModeJa(p.humRemovalMode)} / 歯擦音 -${p.deEsserReductionDb.toFixed(1)}dB@${(p.deEsserFreqHz / 1000).toFixed(1)}kHz / 明瞭 +${p.clarityBoostDb.toFixed(1)}dB）${note ? ` — ${note}` : ""}`,
      );
    }
  }
  return lines.join("\n").replace(INTERNAL_ID_OR_PATH_PATTERN, "");
}

export function buildVoiceCleanupCsvReport(input: VoiceCleanupReportInput): string {
  const { spec, readouts } = input;
  const rows: string[] = [
    ["種別", "名称", "話し声強調", "風切り音", "電源ハム", "歯擦音低減", "明瞭度", "備考"]
      .map(escapeCsvCell)
      .join(","),
    [
      "現在の設定",
      sanitizeVoiceReportText(input.presetLabel, 60) || "カスタム調整",
      `${Math.round(spec.voiceIsolationPct)}%`,
      spec.rumbleCutHz === 0 ? "切" : `${spec.rumbleCutHz}Hz`,
      formatHumModeJa(spec.humRemovalMode),
      `-${spec.deEsserReductionDb.toFixed(1)}dB (${(spec.deEsserFreqHz / 1000).toFixed(1)}kHz)`,
      `+${spec.clarityBoostDb.toFixed(1)}dB`,
      `35Hz:${formatDb(readouts.rumbleDb)} / ${readouts.humHz}Hz:${formatDb(readouts.humDb)} / 1kHz:${formatDb(readouts.voice1kDb)}`,
    ]
      .map(escapeCsvCell)
      .join(","),
  ];

  for (const preset of input.customPresets) {
    const p = preset.params;
    rows.push(
      [
        preset.favorite ? "自作設定(★)" : "自作設定",
        sanitizeVoiceReportText(preset.name, 60) || "名称未設定",
        `${Math.round(p.voiceIsolationPct)}%`,
        p.rumbleCutHz === 0 ? "切" : `${p.rumbleCutHz}Hz`,
        formatHumModeJa(p.humRemovalMode),
        `-${p.deEsserReductionDb.toFixed(1)}dB (${(p.deEsserFreqHz / 1000).toFixed(1)}kHz)`,
        `+${p.clarityBoostDb.toFixed(1)}dB`,
        sanitizeVoiceReportText(preset.note, 120),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${rows.join("\r\n")}`;
}
