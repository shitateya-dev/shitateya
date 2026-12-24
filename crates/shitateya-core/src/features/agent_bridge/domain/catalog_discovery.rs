//! Progressive discovery catalog metadata, search, describe, toolset filtering,
//! exposure-mode resolution, and zero-token CLI formatting for Shitateya's MCP tools.
//!
//! Pure domain module: zero filesystem, network, process, or environment I/O.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::error_hints::suggest_candidates;
use super::{
    accepted_tool_keys, validate_tool_arguments_against_schema, AgentBridgeError, McpToolDescriptor,
};

/// Hard wire-size budget (UTF-8 bytes of compact single-line JSON-RPC `tools/list` response)
/// for default `compact` progressive discovery mode.
pub const COMPACT_TOOLS_LIST_MAX_BYTES: usize = 12_000;

/// Default number of entries returned by `search_tools` when `limit` is omitted.
pub const DEFAULT_SEARCH_LIMIT: usize = 20;

/// Maximum number of characters allowed in each `search_tools` compact `summary`.
pub const MAX_SEARCH_SUMMARY_CHARS: usize = 120;

/// Maximum number of raw entries accepted in `describe_tool`'s `names` array.
pub const MAX_DESCRIBE_TOOLS_BATCH: usize = 10;

/// Maximum Unicode scalar characters emitted when echoing rejected user inputs in errors.
const MAX_ERROR_PREVIEW_CHARS: usize = 80;

/// Maximum Unicode scalar characters passed into fuzzy Levenshtein suggestion lookup.
const MAX_SUGGEST_INPUT_CHARS: usize = 128;

fn is_disallowed_identifier_char(ch: char) -> bool {
    ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}')
}

fn is_search_separator(ch: char) -> bool {
    ch.is_whitespace() || ch.is_control() || ch == '\u{feff}'
}

fn sanitize_error_preview(raw: &str) -> String {
    let mut out = String::new();
    let mut used_chars = 0usize;
    let mut truncated = false;

    for ch in raw.chars() {
        let chunk = if is_disallowed_identifier_char(ch) {
            format!("\\u{{{:x}}}", ch as u32)
        } else {
            ch.to_string()
        };
        let chunk_chars = chunk.chars().count();
        if used_chars + chunk_chars > MAX_ERROR_PREVIEW_CHARS {
            truncated = true;
            break;
        }
        out.push_str(&chunk);
        used_chars += chunk_chars;
    }

    if truncated {
        out.push('…');
    }
    out
}

fn sanitize_json_value_preview(value: &Value) -> String {
    match value {
        Value::String(s) => format!("\"{}\"", sanitize_error_preview(s)),
        other => sanitize_error_preview(&other.to_string()),
    }
}

fn reject_disallowed_identifier_chars(label: &str, raw: &str) -> Result<(), AgentBridgeError> {
    if raw.chars().any(is_disallowed_identifier_char) {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{label} に制御文字または不正な書式文字を含められません: '{}'",
            sanitize_error_preview(raw)
        )));
    }
    Ok(())
}

fn safe_suggest_candidates(input: &str, candidates: &[&str], max_n: usize) -> Vec<String> {
    if input.chars().count() > MAX_SUGGEST_INPUT_CHARS
        || input.chars().any(is_disallowed_identifier_char)
    {
        return Vec::new();
    }
    suggest_candidates(input, candidates, max_n)
}

fn validate_meta_unknown_keys(
    meta: &McpToolDescriptor,
    args: &Map<String, Value>,
) -> Result<(), AgentBridgeError> {
    let accepted = accepted_tool_keys(meta);
    let mut incoming: Vec<&str> = args.keys().map(String::as_str).collect();
    incoming.sort_unstable();
    for key in incoming {
        if !accepted.iter().any(|allowed| allowed == key) {
            let preview = sanitize_error_preview(key);
            if key.chars().any(is_disallowed_identifier_char)
                || key.chars().count() > MAX_SUGGEST_INPUT_CHARS
            {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "Unknown parameter '{preview}' for tool '{}' (accepted parameters: [{}])",
                    meta.name,
                    accepted.join(", ")
                )));
            }
            return validate_tool_arguments_against_schema(meta, args);
        }
    }
    Ok(())
}

/// The 3 resident progressive-discovery meta-tools (always included in `tools/list`).
pub const DISCOVERY_META_TOOL_NAMES: &[&str] = &["search_tools", "describe_tool", "call_tool"];

/// The 7 high-frequency core resident catalog tools (always included in `compact` `tools/list`).
pub const CORE_RESIDENT_TOOL_NAMES: &[&str] = &[
    "create_project",
    "inspect_project",
    "batch_edit",
    "render_timeline_frame",
    "export_video",
    "export_image",
    "get_editing_recipes",
];

/// Tool exposure policy for MCP `tools/list`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpToolExposure {
    /// Default compact progressive discovery (3 meta + 7 core = 10 resident tools).
    #[default]
    Compact,
    /// Full catalog exposure (3 meta + all catalog tools = 153 tools).
    Full,
}

impl McpToolExposure {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Compact => "compact",
            Self::Full => "full",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, AgentBridgeError> {
        reject_disallowed_identifier_chars("公開モード", raw)?;
        match raw.trim().to_ascii_lowercase().as_str() {
            "compact" => Ok(Self::Compact),
            "full" => Ok(Self::Full),
            other => Err(AgentBridgeError::InvalidRequest(format!(
                "不正な公開モード '{}' です。'compact' または 'full' を指定してください。",
                sanitize_error_preview(other)
            ))),
        }
    }
}

/// Complete MCP `tools/list` exposure configuration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpToolExposureConfig {
    pub exposure: McpToolExposure,
    pub toolsets: Option<Vec<String>>,
}

impl Default for McpToolExposureConfig {
    fn default() -> Self {
        Self::compact()
    }
}

impl McpToolExposureConfig {
    pub fn compact() -> Self {
        Self {
            exposure: McpToolExposure::Compact,
            toolsets: None,
        }
    }

    pub fn full() -> Self {
        Self {
            exposure: McpToolExposure::Full,
            toolsets: None,
        }
    }

    pub fn with_toolsets(raw_csv: &str) -> Result<Self, AgentBridgeError> {
        let toolsets = parse_toolset_csv(raw_csv)?;
        Ok(Self {
            exposure: McpToolExposure::Compact,
            toolsets: Some(toolsets),
        })
    }

    /// Resolves exposure configuration from optional CLI flags and optional env value.
    ///
    /// Rules:
    /// - CLI `--tool-exposure` takes precedence over `SHITATEYA_MCP_TOOL_EXPOSURE`
    ///   (even if the env var holds an invalid value).
    /// - Empty/whitespace-only env var is treated as unset (`compact`).
    /// - Explicit CLI `--tool-exposure full` combined with `--toolset` is rejected as contradictory.
    /// - `--toolset` combined with `--tool-exposure compact` or env `full` selects `3 meta + toolsets`.
    pub fn from_cli_and_env(
        cli_exposure: Option<&str>,
        cli_toolset: Option<&str>,
        env_exposure: Option<&str>,
    ) -> Result<Self, AgentBridgeError> {
        let explicit_cli_exposure = match cli_exposure {
            Some(raw) => Some(McpToolExposure::parse(raw)?),
            None => None,
        };

        let resolved_exposure = match explicit_cli_exposure {
            Some(mode) => mode,
            None => match env_exposure.filter(|s| {
                !s.chars().all(|ch| {
                    matches!(
                        ch,
                        ' ' | '\u{3000}' | '\t' | '\n' | '\r' | '\u{2028}' | '\u{2029}'
                    )
                })
            }) {
                Some(raw) => McpToolExposure::parse(raw)?,
                None => McpToolExposure::Compact,
            },
        };

        let parsed_toolsets = match cli_toolset {
            Some(raw) => {
                if explicit_cli_exposure == Some(McpToolExposure::Full) {
                    return Err(AgentBridgeError::InvalidRequest(
                        "--tool-exposure full と --toolset は同時に指定できません。どちらか一方を指定してください。"
                            .to_string(),
                    ));
                }
                Some(parse_toolset_csv(raw)?)
            }
            None => None,
        };

        Ok(Self {
            exposure: if parsed_toolsets.is_some() {
                McpToolExposure::Compact
            } else {
                resolved_exposure
            },
            toolsets: parsed_toolsets,
        })
    }
}

/// Canonical 14 domain categories covering all 150 Shitateya catalog tools.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpToolCategory {
    Project,
    Photo,
    Timeline,
    Color,
    Audio,
    Subtitles,
    Mograph,
    Scene3d,
    KeyingTracking,
    Presets,
    Library,
    Timesheet,
    Bible,
    Transactions,
}

impl McpToolCategory {
    pub const ALL: &'static [Self] = &[
        Self::Project,
        Self::Photo,
        Self::Timeline,
        Self::Color,
        Self::Audio,
        Self::Subtitles,
        Self::Mograph,
        Self::Scene3d,
        Self::KeyingTracking,
        Self::Presets,
        Self::Library,
        Self::Timesheet,
        Self::Bible,
        Self::Transactions,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Project => "project",
            Self::Photo => "photo",
            Self::Timeline => "timeline",
            Self::Color => "color",
            Self::Audio => "audio",
            Self::Subtitles => "subtitles",
            Self::Mograph => "mograph",
            Self::Scene3d => "scene3d",
            Self::KeyingTracking => "keying_tracking",
            Self::Presets => "presets",
            Self::Library => "library",
            Self::Timesheet => "timesheet",
            Self::Bible => "bible",
            Self::Transactions => "transactions",
        }
    }

    pub const fn label_ja(self) -> &'static str {
        match self {
            Self::Project => "プロジェクト・書き出し・素材管理",
            Self::Photo => "Photo レイヤー・合成・レタッチ",
            Self::Timeline => "タイムライン・クリップ・演出",
            Self::Color => "色調補正・カーブ・ホイール・LUT",
            Self::Audio => "マルチトラック音声・整音・ビート",
            Self::Subtitles => "字幕・SRT・強調字幕",
            Self::Mograph => "モーショングラフィックス・奥行き・連番",
            Self::Scene3d => "3D モデル合成・モーション",
            Self::KeyingTracking => "背景透過・被写体追尾・手ぶれ補正",
            Self::Presets => "プリセット・マクロ・シーン構成",
            Self::Library => "共有素材ライブラリー",
            Self::Timesheet => "作画セルタイムシート（XDTS）",
            Self::Bible => "設定資料・変更提案・外部連携",
            Self::Transactions => "バッチ編集・レシピ・トランザクション",
        }
    }

    pub const fn description_ja(self) -> &'static str {
        match self {
            Self::Project => "作成・検査・Undo/Redo・素材登録/再リンク・事前点検・画像/PSD/動画書き出し",
            Self::Photo => "画像/文字/図形レイヤー・変形・効果・マスク・ブラシ・ヒストグラム・PSD読込",
            Self::Timeline => "トラック/クリップ配置・変形・合成・トランジション・キーフレーム・複合クリップ・リフレーム",
            Self::Color => "トーンカーブ・カラーホイール・調整クリップ・カスタムLUT・高度色調補正",
            Self::Audio => "トラック/クリップ音量・EQ・リバーブ・ダッキング・J/Lカット・声の整音・ビート検出",
            Self::Subtitles => "日本語字幕キュー・SRT入出力・既定字幕・強調字幕/カラオケ",
            Self::Mograph => "奥行きカメラ・粒子演出・親子連動/支点・描き進む線・透過連番PNG",
            Self::Scene3d => "GLB/OBJのPhoto配置・タイムライン透過3Dオーバーレイ・カメラ/回転更新",
            Self::KeyingTracking => "クロマ/ルマキーヤー・被写体追尾・手動補正・自動追尾/手ぶれ解析",
            Self::Presets => "組み込み/独自プリセット・マクロ・シーン構成プリセットの作成と展開",
            Self::Library => "作品横断の共有素材ライブラリーへの保管・検索・レシピ取得・取り込み",
            Self::Timesheet => "作画セルタイムシートの取得・更新・東映XDTS形式入出力",
            Self::Bible => "作品設定資料の取得・変更提案・採否決定・外部送信プレビュー",
            Self::Transactions => "標準レシピ取得・一括バッチ編集・重複防止トランザクション管理",
        }
    }

    const fn search_terms_ja(self) -> &'static str {
        match self {
            Self::Project => "プロジェクト 作成 検査 メディア 素材 書き出し エクスポート プレビュー 取り消し やり直し 事前点検 再リンク 収集 欠損",
            Self::Photo => "写真 画像 レイヤー テキスト 文字 図形 シェイプ 変形 効果 ブラー マスク 反転 ブラシ 選択 切り抜き クロップ スポイト ヒストグラム psd 複製 削除 改名 ロック マッティング アルファマット トライマップ 色かぶり デコンタミネーション 髪の毛 半透明 境界 抽出 matte matting trimap decontaminate",
            Self::Timeline => "タイムライン 動画 トラック クリップ 配置 移動 トリム 分割 削除 回転 ズーム パン 合成 ブレンド トランジション キーフレーム 速度 マーカー 複合クリップ 型抜き リフレーム 縦長 画角 フィット EDL FCPXML 往復 交換 DaVinci Resolve Premiere",
            Self::Color => "色調 カラー グレーディング 補正 カーブ トーンカーブ ホイール カラーホイール 調整クリップ lut ルック フィルム hsl クオリファイア パワーウィンドウ カラーマッチ 色味 転写 最適輸送 cielab cube 3d 四面体 transfer optimal transport tetrahedral reinhard",
            Self::Audio => "音声 オーディオ 音 音量 ミュート 消音 ダッキング bgm ナレーション eq リバーブ エコー 雑音 ノイズ 整音 ピッチ ピッチシフト タイムストレッチ ストレッチ 伸縮 尺 速度 テンポ pitch shift time stretch wsola phase vocoder クロスフェード ビート bpm ステム 分離 納品 wav lufs dbtp チェックシート M&E stem stems export broadcast ハム 電源ハム 歯擦音 吹かれ音 ポップ デプロッシブ ディエッサー スペクトル 音声修復 hum de-esser de-plosive restore voice denoise",
            Self::Subtitles => "字幕 テロップ srt カラオケ 強調 歌詞",
            Self::Mograph => "モーション 奥行き カメラ 被写界深度 パーティクル 粒子 雨 紙吹雪 親子 支点 アンカー トリムパス 描き進む 線 連番 png 透過連番",
            Self::Scene3d => "3d 立体 モデル glb obj カメラ 照明 回転",
            Self::KeyingTracking => "背景透過 クロマキー ルマキー キーヤー グリーンバック 追尾 トラッキング モザイク 手ぶれ スタビライズ",
            Self::Presets => "プリセット マクロ テンプレート シーン構成 既定",
            Self::Library => "ライブラリー 共有 素材 再利用 レシピ",
            Self::Timesheet => "タイムシート 作画 セル xdts コマ打ち",
            Self::Bible => "設定資料 バイブル 提案 外部送信 承認",
            Self::Transactions => "バッチ 一括 レシピ トランザクション 冪等 やり直し 取り消し ロールバック",
        }
    }

    pub fn parse_canonical(raw: &str) -> Option<Self> {
        let normalized = raw.trim().to_ascii_lowercase();
        Self::ALL.iter().copied().find(|c| c.as_str() == normalized)
    }

    pub fn canonical_list_csv() -> String {
        Self::ALL
            .iter()
            .map(|c| c.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    }
}

/// Maps every Shitateya catalog tool name to its single canonical domain category.
pub fn categorize_mcp_tool(tool_name: &str) -> Option<McpToolCategory> {
    use McpToolCategory::*;
    Some(match tool_name {
        // Project (17)
        "create_project"
        | "inspect_project"
        | "add_media_assets"
        | "remove_media_asset"
        | "undo_project"
        | "redo_project"
        | "list_missing_assets"
        | "collect_project_assets"
        | "bundle_projects"
        | "extract_bundle_project"
        | "relink_missing_assets"
        | "preflight_project"
        | "render_timeline_frame"
        | "export_image"
        | "compare_image_export_candidates"
        | "export_psd"
        | "export_video" => Project,

        // Photo (26)
        "add_layer"
        | "add_text_layer"
        | "add_shape_layer"
        | "update_text_layer"
        | "update_shape_layer"
        | "duplicate_layer"
        | "remove_layer"
        | "rename_layer"
        | "set_layer_locked"
        | "set_layer_transform"
        | "add_layer_effect"
        | "remove_layer_effect"
        | "get_photo_histogram"
        | "import_psd"
        | "update_layer"
        | "apply_adjustment"
        | "apply_crop"
        | "set_selection"
        | "clear_selection"
        | "append_layer_brush_stroke"
        | "clear_layer_brush_strokes"
        | "sample_photo_pixel"
        | "content_aware_fill_image"
        | "shitateya_restore_photo"
        | "photo_alpha_matting"
        | "set_layer_mask_options" => Photo,

        // Timeline (33)
        "add_timeline_track"
        | "set_track_state"
        | "add_timeline_clip"
        | "append_media_clips"
        | "move_timeline_clip"
        | "trim_timeline_clip"
        | "split_timeline_clip"
        | "remove_timeline_clip"
        | "update_clip_transform"
        | "update_clip_adjustment"
        | "set_clip_transition"
        | "upsert_clip_keyframe"
        | "update_clip_keyframe"
        | "set_clip_blend_mode"
        | "remove_clip_keyframe"
        | "add_clip_effect"
        | "remove_clip_effect"
        | "set_clip_speed_ramp"
        | "remove_clip_speed_ramp"
        | "set_styled_transition"
        | "remove_styled_transition"
        | "add_timeline_marker"
        | "remove_timeline_marker"
        | "snap_to_nearest_marker"
        | "set_clip_fit_mode"
        | "set_clip_track_matte"
        | "create_compound_clip"
        | "place_compound_clip_reference"
        | "update_compound_nested_clip"
        | "manage_compound_clip"
        | "apply_aspect_reframe"
        | "export_timeline_interchange"
        | "import_timeline_interchange" => Timeline,

        // Color (9)
        "set_tone_curve"
        | "set_color_wheels"
        | "upsert_adjustment_clip"
        | "remove_adjustment_clip"
        | "upsert_custom_lut"
        | "delete_custom_lut"
        | "get_clip_advanced_color"
        | "set_clip_advanced_color"
        | "shitateya_color_transfer_lut" => Color,

        // Audio (11)
        "upsert_ducking_rule"
        | "set_audio_mix_preset"
        | "set_track_audio_mix"
        | "set_clip_audio_mix"
        | "set_audio_split_edit"
        | "remove_audio_split_edit"
        | "detect_audio_beats_to_markers"
        | "set_track_voice_cleanup"
        | "export_audio_stems"
        | "restore_voice_audio"
        | "audio_pitch_time_stretch" => Audio,

        // Subtitles (6)
        "upsert_subtitle_cue"
        | "remove_subtitle_cue"
        | "import_subtitles_srt"
        | "export_subtitles_srt"
        | "apply_subtitle_default_preset"
        | "set_subtitle_karaoke" => Subtitles,

        // Mograph (12)
        "get_compositing_state"
        | "set_depth_camera"
        | "set_clip_depth_plane"
        | "upsert_particle_layer"
        | "remove_particle_layer"
        | "get_mograph_state"
        | "set_clip_parent_anchor"
        | "upsert_trim_path"
        | "remove_trim_path"
        | "import_image_sequence"
        | "update_image_sequence"
        | "export_timeline_png_sequence" => Mograph,

        // Scene3D (3)
        "add_3d_layer" | "add_3d_timeline_clip" | "update_3d_clip_motion" => Scene3d,

        // Keying & Tracking (5)
        "get_clip_keyer_tracking_state"
        | "set_clip_keyer"
        | "set_clip_motion_tracking"
        | "analyze_clip_motion_track"
        | "analyze_clip_stabilization" => KeyingTracking,

        // Presets (12)
        "list_presets"
        | "tune_preset"
        | "save_custom_macro"
        | "duplicate_preset"
        | "delete_preset"
        | "export_preset_json"
        | "import_preset_json"
        | "apply_preset_to_clip"
        | "list_scene_composition_presets"
        | "save_scene_composition_preset"
        | "capture_timeline_range_as_scene_preset"
        | "apply_scene_composition_preset" => Presets,

        // Library (4)
        "save_to_asset_library"
        | "search_asset_library"
        | "get_asset_library_recipe"
        | "import_from_asset_library" => Library,

        // Timesheet (2)
        "get_cel_timesheet" | "set_cel_timesheet" => Timesheet,

        // Bible (5)
        "get_bible_context"
        | "propose_bible_change"
        | "list_bible_proposals"
        | "decide_bible_proposal"
        | "preview_bible_external_send" => Bible,

        // Transactions (5)
        "batch_edit"
        | "get_editing_recipes"
        | "execute_idempotent_transaction"
        | "list_edit_transactions"
        | "undo_edit_transaction" => Transactions,

        _ => return None,
    })
}

pub fn is_discovery_meta_tool(name: &str) -> bool {
    DISCOVERY_META_TOOL_NAMES.contains(&name)
}

pub fn is_core_resident_tool(name: &str) -> bool {
    CORE_RESIDENT_TOOL_NAMES.contains(&name)
}

/// Returns the valid names accepted by `--toolset <csv>`.
pub fn valid_toolset_names() -> Vec<&'static str> {
    let mut names = Vec::with_capacity(McpToolCategory::ALL.len() + 2);
    names.push("core");
    names.push("video");
    for category in McpToolCategory::ALL {
        names.push(category.as_str());
    }
    names
}

/// Parses and validates a comma-separated `--toolset` list.
/// Rejects empty strings, trailing/empty segments, and unknown toolset names.
pub fn parse_toolset_csv(raw: &str) -> Result<Vec<String>, AgentBridgeError> {
    reject_disallowed_identifier_chars("--toolset", raw)?;
    let valid = valid_toolset_names();
    if raw.trim().is_empty() {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "--toolset が空です。指定可能な値: {}",
            valid.join(", ")
        )));
    }
    let mut selected = Vec::new();
    for segment in raw.split(',') {
        let trimmed = segment.trim().to_ascii_lowercase();
        if trimmed.is_empty() {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "--toolset '{}' に空の要素が含まれています。指定可能な値: {}",
                sanitize_error_preview(raw),
                valid.join(", ")
            )));
        }
        if !valid.contains(&trimmed.as_str()) {
            let suggestions = safe_suggest_candidates(&trimmed, &valid, 3);
            let hint = if suggestions.is_empty() {
                String::new()
            } else {
                format!("（近い候補: {}）", suggestions.join(", "))
            };
            return Err(AgentBridgeError::InvalidRequest(format!(
                "不明な toolset '{}' が指定されました{hint}。指定可能な値: {}",
                sanitize_error_preview(&trimmed),
                valid.join(", ")
            )));
        }
        if !selected
            .iter()
            .any(|existing: &String| existing == &trimmed)
        {
            selected.push(trimmed);
        }
    }
    Ok(selected)
}

/// Returns the 3 progressive-discovery meta-tool descriptors with compact schemas.
pub fn discovery_meta_tools() -> Vec<McpToolDescriptor> {
    vec![
        McpToolDescriptor {
            name: "search_tools".to_string(),
            description: "Search all 150 Shitateya tools by JA/EN keyword or category. Call with {} for category overview.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "JA/EN keywords (space-separated AND)" },
                    "category": { "type": "string", "description": "Canonical category id" },
                    "limit": { "type": "integer", "default": 20, "minimum": 1, "maximum": 150 }
                }
            }),
        },
        McpToolDescriptor {
            name: "describe_tool".to_string(),
            description: "Return full strict inputSchema, accepted_keys, and notes for 1-10 tool(s).".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "Single tool name" },
                    "names": { "type": "array", "items": { "type": "string" }, "description": "Up to 10 tool names" }
                }
            }),
        },
        McpToolDescriptor {
            name: "call_tool".to_string(),
            description: "Execute any of the 150 catalog tools with identical validation and persistence. Rejects meta-tools.".to_string(),
            input_schema: json!({
                "type": "object",
                "required": ["name"],
                "properties": {
                    "name": { "type": "string", "description": "Catalog tool name" },
                    "arguments": { "type": "object", "description": "Tool arguments object" }
                }
            }),
        },
    ]
}

fn find_meta_tool(name: &str) -> Option<McpToolDescriptor> {
    discovery_meta_tools()
        .into_iter()
        .find(|tool| tool.name == name)
}

/// Computes the exact `tools/list` slice for the requested exposure config.
pub fn exposed_tools_for_config(
    catalog: &[McpToolDescriptor],
    config: &McpToolExposureConfig,
) -> Vec<McpToolDescriptor> {
    let mut exposed = discovery_meta_tools();

    if let Some(toolsets) = &config.toolsets {
        let mut seen: HashSet<&str> = DISCOVERY_META_TOOL_NAMES.iter().copied().collect();
        let include_core = toolsets.iter().any(|ts| ts == "core");
        let requested_categories: HashSet<McpToolCategory> = toolsets
            .iter()
            .filter_map(|ts| match ts.as_str() {
                "core" => None,
                "video" => Some(McpToolCategory::Timeline),
                other => McpToolCategory::parse_canonical(other),
            })
            .collect();

        for tool in catalog {
            let matches_core = include_core && is_core_resident_tool(&tool.name);
            let matches_category =
                categorize_mcp_tool(&tool.name).is_some_and(|c| requested_categories.contains(&c));
            if (matches_core || matches_category) && seen.insert(tool.name.as_str()) {
                exposed.push(tool.clone());
            }
        }
        return exposed;
    }

    match config.exposure {
        McpToolExposure::Compact => {
            let mut seen: HashSet<&str> = DISCOVERY_META_TOOL_NAMES.iter().copied().collect();
            for core_name in CORE_RESIDENT_TOOL_NAMES {
                if let Some(tool) = catalog.iter().find(|t| t.name == *core_name) {
                    if seen.insert(tool.name.as_str()) {
                        exposed.push(tool.clone());
                    }
                }
            }
        }
        McpToolExposure::Full => {
            let mut seen: HashSet<&str> = DISCOVERY_META_TOOL_NAMES.iter().copied().collect();
            for tool in catalog {
                if seen.insert(tool.name.as_str()) {
                    exposed.push(tool.clone());
                }
            }
        }
    }

    exposed
}

/// Returns concise usage guidance in Japanese for a tool or meta-tool.
fn usage_note_ja(name: &str, category: Option<McpToolCategory>, is_meta: bool) -> String {
    if is_meta {
        return match name {
            "search_tools" => {
                "引数なしで14カテゴリの概要を取得できます。query はスペース区切り AND・日英両対応です。"
                    .to_string()
            }
            "describe_tool" => {
                "name または names（最大10件・同時指定不可）で厳密スキーマを取得できます。"
                    .to_string()
            }
            "call_tool" => {
                "通常カタログ150件を直接呼び出しと同等に実行します。メタツール自身の再帰呼び出しは拒否されます。"
                    .to_string()
            }
            _ => "段階的発見用のメタツールです。".to_string(),
        };
    }
    if name == "set_clip_audio_mix" {
        return "映像を残して動画クリップ1本の音だけを消す場合は muted: true を使います。"
            .to_string();
    }
    if name == "batch_edit" {
        return "dry_run: true で事前検証でき、stop_on_error: true で途中失敗時に自動ロールバックします。メタツールの入れ子は不可です。"
            .to_string();
    }
    match category {
        Some(cat) => format!(
            "{}カテゴリの操作です。call_tool または直接 tools/call で実行できます。",
            cat.label_ja()
        ),
        None => "call_tool または直接 tools/call で実行できます。".to_string(),
    }
}

fn truncate_summary(description: &str) -> String {
    let single_line = description
        .split(is_search_separator)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let first_sentence = single_line
        .split(". ")
        .next()
        .unwrap_or(single_line.as_str())
        .trim_end_matches('.');
    let chars: Vec<char> = first_sentence.chars().collect();
    if chars.len() <= MAX_SEARCH_SUMMARY_CHARS {
        first_sentence.to_string()
    } else {
        let truncated: String = chars
            .into_iter()
            .take(MAX_SEARCH_SUMMARY_CHARS - 1)
            .collect();
        format!("{truncated}…")
    }
}

fn extract_required_and_optional_keys(
    descriptor: &McpToolDescriptor,
) -> (Vec<String>, Vec<String>) {
    let mut required: Vec<String> = descriptor
        .input_schema
        .get("required")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    required.sort();
    required.dedup();

    let mut optional: Vec<String> = descriptor
        .input_schema
        .get("properties")
        .and_then(Value::as_object)
        .map(|props| {
            props
                .keys()
                .filter(|k| !required.iter().any(|r| r == *k))
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    optional.sort();

    (required, optional)
}

fn expand_query_token(token: &str) -> Vec<String> {
    let lowered = token.to_lowercase();
    let mut terms = vec![lowered.clone()];
    let synonym_groups: &[&[&str]] = &[
        &[
            "クロマキー",
            "ルマキー",
            "背景透過",
            "キーヤー",
            "グリーンバック",
            "chroma",
            "keyer",
            "keying",
        ],
        &[
            "グレーディング",
            "色調",
            "カラー",
            "lut",
            "color",
            "grading",
            "curve",
            "wheel",
        ],
        &[
            "字幕",
            "テロップ",
            "カラオケ",
            "subtitle",
            "srt",
            "karaoke",
            "caption",
        ],
        &["タイムシート", "作画", "セル", "xdts", "timesheet", "cel"],
        &[
            "追尾",
            "トラッキング",
            "tracking",
            "stabilize",
            "stabilization",
            "手ぶれ",
        ],
        &[
            "ダッキング",
            "ducking",
            "bgm",
            "audio",
            "音声",
            "整音",
            "リバーブ",
            "reverb",
        ],
        &["連番", "sequence", "png"],
        &["粒子", "パーティクル", "particle"],
        &["リフレーム", "縦長", "画角", "reframe", "aspect"],
        &["複合", "compound", "ネスト"],
        &["プリセット", "preset", "マクロ", "macro"],
        &["設定資料", "バイブル", "bible"],
        &["3d", "立体", "glb", "obj", "scene3d"],
    ];
    for group in synonym_groups {
        let matched = group.iter().any(|&term| {
            if term.is_ascii() {
                lowered == term
            } else {
                term.chars().count() >= 2 && lowered.contains(term)
            }
        });
        if matched {
            for &peer in *group {
                let peer_lower = peer.to_lowercase();
                if !terms.contains(&peer_lower) {
                    terms.push(peer_lower);
                }
            }
        }
    }
    terms
}

fn build_tool_search_haystack(descriptor: &McpToolDescriptor, category: McpToolCategory) -> String {
    let mut parts = vec![
        descriptor.name.to_lowercase(),
        category.as_str().to_string(),
        category.label_ja().to_lowercase(),
        category.description_ja().to_lowercase(),
        category.search_terms_ja().to_lowercase(),
        descriptor.description.to_lowercase(),
    ];
    if let Some(props) = descriptor
        .input_schema
        .get("properties")
        .and_then(Value::as_object)
    {
        for key in props.keys() {
            parts.push(key.to_lowercase());
        }
    }
    parts.join(" ")
}

fn deduplicated_categorized_catalog(
    catalog: &[McpToolDescriptor],
) -> Vec<(&McpToolDescriptor, McpToolCategory)> {
    let mut seen: HashSet<&str> = HashSet::with_capacity(catalog.len());
    let mut unique = Vec::with_capacity(catalog.len());
    for descriptor in catalog {
        let Some(cat) = categorize_mcp_tool(&descriptor.name) else {
            continue;
        };
        if seen.insert(descriptor.name.as_str()) {
            unique.push((descriptor, cat));
        }
    }
    unique
}

fn category_overview_json(unique_catalog: &[(&McpToolDescriptor, McpToolCategory)]) -> Vec<Value> {
    McpToolCategory::ALL
        .iter()
        .map(|&cat| {
            let count = unique_catalog
                .iter()
                .filter(|(_, tool_cat)| *tool_cat == cat)
                .count();
            json!({
                "id": cat.as_str(),
                "label_ja": cat.label_ja(),
                "count": count,
                "description_ja": cat.description_ja(),
            })
        })
        .collect()
}

/// Core shared search logic used by both MCP `search_tools` and CLI `list-ops`.
/// When `limit` is `None`, all matching tools are returned without truncation.
pub fn search_catalog_tools(
    catalog: &[McpToolDescriptor],
    query: Option<&str>,
    category_filter: Option<&str>,
    limit: Option<usize>,
) -> Result<Value, AgentBridgeError> {
    let selected_category = match category_filter {
        Some(raw) => {
            reject_disallowed_identifier_chars("カテゴリ", raw)?;
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "カテゴリが空です。指定可能な14カテゴリ: {}",
                    McpToolCategory::canonical_list_csv()
                )));
            }
            Some(McpToolCategory::parse_canonical(trimmed).ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!(
                    "不明なカテゴリ '{}' です。指定可能な14カテゴリ: {}",
                    sanitize_error_preview(trimmed),
                    McpToolCategory::canonical_list_csv()
                ))
            })?)
        }
        None => None,
    };

    let unique_catalog = deduplicated_categorized_catalog(catalog);

    let mut seen_tokens: HashSet<String> = HashSet::new();
    let expanded_tokens: Vec<(String, Vec<String>)> = query
        .map(|q| {
            q.split(is_search_separator)
                .filter(|t| !t.is_empty())
                .filter_map(|t| {
                    let lower = t.to_lowercase();
                    seen_tokens
                        .insert(lower.clone())
                        .then(|| (lower, expand_query_token(t)))
                })
                .collect()
        })
        .unwrap_or_default();

    let mut scored_matches: Vec<(u32, &str, Value)> = Vec::new();
    for &(descriptor, cat) in &unique_catalog {
        if let Some(req_cat) = selected_category {
            if cat != req_cat {
                continue;
            }
        }
        let mut score = 0u32;
        if !expanded_tokens.is_empty() {
            let name_lower = descriptor.name.to_lowercase();
            let desc_lower = descriptor.description.to_lowercase();
            let cat_lower = cat.as_str();
            let cat_label_lower = cat.label_ja().to_lowercase();
            let haystack = build_tool_search_haystack(descriptor, cat);
            let mut all_match = true;
            for (token_lower, expanded) in &expanded_tokens {
                if !expanded.iter().any(|term| haystack.contains(term.as_str())) {
                    all_match = false;
                    break;
                }
                if name_lower == *token_lower {
                    score = score.saturating_add(100);
                } else if name_lower.contains(token_lower.as_str()) {
                    score = score.saturating_add(40);
                } else if expanded.iter().any(|t| name_lower.contains(t.as_str())) {
                    score = score.saturating_add(25);
                }
                if cat_lower == token_lower.as_str()
                    || cat_label_lower.contains(token_lower.as_str())
                {
                    score = score.saturating_add(15);
                } else if expanded
                    .iter()
                    .any(|t| cat_lower == t.as_str() || cat_label_lower.contains(t.as_str()))
                {
                    score = score.saturating_add(10);
                }
                if desc_lower.contains(token_lower.as_str()) {
                    score = score.saturating_add(12);
                } else if expanded.iter().any(|t| desc_lower.contains(t.as_str())) {
                    score = score.saturating_add(6);
                }
            }
            if !all_match {
                continue;
            }
        }
        let (required_keys, optional_keys) = extract_required_and_optional_keys(descriptor);
        scored_matches.push((
            score,
            descriptor.name.as_str(),
            json!({
                "name": descriptor.name,
                "category": cat.as_str(),
                "summary": truncate_summary(&descriptor.description),
                "required_keys": required_keys,
                "optional_keys": optional_keys,
            }),
        ));
    }

    scored_matches.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(b.1)));
    let mut matched: Vec<Value> = scored_matches.into_iter().map(|(_, _, val)| val).collect();

    let total_matches = matched.len();
    let truncated = limit.is_some_and(|cap| total_matches > cap);
    if let Some(cap) = limit {
        matched.truncate(cap);
    }
    let returned_count = matched.len();

    let mut payload = Map::new();
    payload.insert(
        "total_catalog_count".to_string(),
        json!(unique_catalog.len()),
    );
    payload.insert("total_matches".to_string(), json!(total_matches));
    payload.insert("returned_count".to_string(), json!(returned_count));
    payload.insert("truncated".to_string(), json!(truncated));
    if expanded_tokens.is_empty() && selected_category.is_none() {
        payload.insert(
            "categories".to_string(),
            Value::Array(category_overview_json(&unique_catalog)),
        );
    }
    if total_matches == 0 {
        payload.insert(
            "hint_ja".to_string(),
            json!(
                "条件に一致する操作が見つかりませんでした。短い日本語・英語のキーワード、または引数なしで全カテゴリ一覧を確認してください。"
            ),
        );
    }
    payload.insert("tools".to_string(), Value::Array(matched));
    Ok(Value::Object(payload))
}

/// Validates and executes MCP `search_tools`.
pub fn execute_search_tools(
    catalog: &[McpToolDescriptor],
    arguments: &Value,
) -> Result<Value, AgentBridgeError> {
    let args = arguments.as_object().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(
            "search_tools の引数は JSON オブジェクトで指定してください。".to_string(),
        )
    })?;
    let meta = find_meta_tool("search_tools").expect("search_tools meta descriptor exists");
    validate_meta_unknown_keys(&meta, args)?;

    let query = match args.get("query") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.as_str()),
        Some(other) => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "parameter 'query' は文字列で指定してください（指定値: {}）。",
                sanitize_json_value_preview(other)
            )));
        }
    };
    let category = match args.get("category") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.as_str()),
        Some(other) => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "parameter 'category' は文字列で指定してください（指定値: {}）。",
                sanitize_json_value_preview(other)
            )));
        }
    };
    let unique_count = deduplicated_categorized_catalog(catalog).len();
    let max_limit = unique_count.max(1);
    let limit = match args.get("limit") {
        None | Some(Value::Null) => DEFAULT_SEARCH_LIMIT.min(max_limit),
        Some(val) => {
            let n = val.as_u64().ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!(
                    "parameter 'limit' は 1 以上の整数で指定してください（指定値: {}）。",
                    sanitize_json_value_preview(val)
                ))
            })?;
            let parsed = usize::try_from(n).unwrap_or(usize::MAX);
            if parsed == 0 || parsed > max_limit {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'limit' は 1..={max_limit} の範囲で指定してください（指定値: {n}）。"
                )));
            }
            parsed
        }
    };

    validate_tool_arguments_against_schema(&meta, args)?;
    search_catalog_tools(catalog, query, category, Some(limit))
}

fn describe_single_descriptor(descriptor: &McpToolDescriptor, is_meta: bool) -> Value {
    let category = if is_meta {
        None
    } else {
        categorize_mcp_tool(&descriptor.name)
    };
    let (required_keys, _) = extract_required_and_optional_keys(descriptor);
    let accepted_keys = accepted_tool_keys(descriptor);
    let is_resident = is_meta || is_core_resident_tool(&descriptor.name);
    let category_id = category.map_or("meta", McpToolCategory::as_str);
    let category_label = category.map_or("段階的発見メタツール", McpToolCategory::label_ja);

    json!({
        "name": descriptor.name,
        "category": category_id,
        "category_label_ja": category_label,
        "is_resident": is_resident,
        "description": descriptor.description,
        "required_keys": required_keys,
        "accepted_keys": accepted_keys,
        "inputSchema": descriptor.input_schema,
        "usage_note_ja": usage_note_ja(&descriptor.name, category, is_meta),
    })
}

fn unknown_tool_error_ja(
    unknown: &str,
    catalog: &[McpToolDescriptor],
    include_meta: bool,
) -> AgentBridgeError {
    let preview = sanitize_error_preview(unknown);
    let mut known: Vec<&str> = catalog.iter().map(|t| t.name.as_str()).collect();
    if include_meta {
        known.extend(DISCOVERY_META_TOOL_NAMES.iter().copied());
    }
    let suggestions = safe_suggest_candidates(unknown, &known, 3);
    if suggestions.is_empty() {
        AgentBridgeError::InvalidRequest(format!("不明なツール名です: '{preview}'"))
    } else {
        AgentBridgeError::InvalidRequest(format!(
            "不明なツール名です: '{preview}'（近い候補: {}）",
            suggestions.join(", ")
        ))
    }
}

/// Describes a single catalog operation for zero-token CLI `describe-op` (excludes meta-tools).
pub fn describe_catalog_op(
    catalog: &[McpToolDescriptor],
    name: &str,
) -> Result<Value, AgentBridgeError> {
    reject_disallowed_identifier_chars("操作名", name)?;
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AgentBridgeError::InvalidRequest(
            "操作名を指定してください。".to_string(),
        ));
    }
    let Some(descriptor) = catalog.iter().find(|t| t.name == trimmed) else {
        return Err(unknown_tool_error_ja(trimmed, catalog, false));
    };
    Ok(describe_single_descriptor(descriptor, false))
}

/// Validates and executes MCP `describe_tool` (supports 1..=10 names, meta-tools allowed).
pub fn execute_describe_tool(
    catalog: &[McpToolDescriptor],
    arguments: &Value,
) -> Result<Value, AgentBridgeError> {
    let args = arguments.as_object().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(
            "describe_tool の引数は JSON オブジェクトで指定してください。".to_string(),
        )
    })?;
    let meta = find_meta_tool("describe_tool").expect("describe_tool meta descriptor exists");
    validate_meta_unknown_keys(&meta, args)?;

    let single = match args.get("name") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.as_str()),
        Some(other) => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "parameter 'name' は文字列で指定してください（指定値: {}）。",
                sanitize_json_value_preview(other)
            )));
        }
    };
    let batch = match args.get("names") {
        None | Some(Value::Null) => None,
        Some(Value::Array(arr)) => Some(arr),
        Some(other) => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "parameter 'names' は配列で指定してください（指定値: {}）。",
                sanitize_json_value_preview(other)
            )));
        }
    };

    validate_tool_arguments_against_schema(&meta, args)?;

    if single.is_some() && batch.is_some() {
        return Err(AgentBridgeError::InvalidRequest(
            "'name' と 'names' は同時に指定できません。どちらか一方を指定してください。"
                .to_string(),
        ));
    }

    let raw_names: Vec<String> = match (single, batch) {
        (Some(name), None) => {
            reject_disallowed_identifier_chars("parameter 'name'", name)?;
            let trimmed = name.trim();
            if trimmed.is_empty() {
                return Err(AgentBridgeError::InvalidRequest(
                    "parameter 'name' は空でない文字列で指定してください。".to_string(),
                ));
            }
            vec![trimmed.to_string()]
        }
        (None, Some(arr)) => {
            if arr.is_empty() {
                return Err(AgentBridgeError::InvalidRequest(
                    "parameter 'names' は 1 件以上のツール名を指定してください。".to_string(),
                ));
            }
            if arr.len() > MAX_DESCRIBE_TOOLS_BATCH {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'names' は最大 {MAX_DESCRIBE_TOOLS_BATCH} 件まで指定できます（指定件数: {}）。",
                    arr.len()
                )));
            }
            let mut collected = Vec::with_capacity(arr.len());
            for (idx, item) in arr.iter().enumerate() {
                let Some(text) = item.as_str() else {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "parameter 'names[{idx}]' は文字列で指定してください（指定値: {}）。",
                        sanitize_json_value_preview(item)
                    )));
                };
                reject_disallowed_identifier_chars(&format!("parameter 'names[{idx}]'"), text)?;
                let trimmed = text.trim();
                if trimmed.is_empty() {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "parameter 'names[{idx}]' は空でない文字列で指定してください。"
                    )));
                }
                collected.push(trimmed.to_string());
            }
            collected
        }
        (None, None) => {
            return Err(AgentBridgeError::InvalidRequest(
                "'name' または 'names' のいずれかを指定してください。".to_string(),
            ));
        }
        (Some(_), Some(_)) => unreachable!("rejected above"),
    };

    // Deduplicate while preserving first-seen order
    let mut unique_names: Vec<String> = Vec::with_capacity(raw_names.len());
    for name in raw_names {
        if !unique_names.iter().any(|existing| existing == &name) {
            unique_names.push(name);
        }
    }

    // Resolve ALL requested names strictly; reject entire request if any is unknown.
    let mut described = Vec::with_capacity(unique_names.len());
    let mut missing = Vec::new();
    for name in &unique_names {
        if let Some(desc) = catalog.iter().find(|t| t.name == *name) {
            described.push(describe_single_descriptor(desc, false));
        } else if let Some(meta_desc) = find_meta_tool(name) {
            described.push(describe_single_descriptor(&meta_desc, true));
        } else {
            missing.push(name.as_str());
        }
    }

    if !missing.is_empty() {
        let mut known: Vec<&str> = catalog.iter().map(|t| t.name.as_str()).collect();
        known.extend(DISCOVERY_META_TOOL_NAMES.iter().copied());
        let details: Vec<String> = missing
            .iter()
            .map(|unknown| {
                let preview = sanitize_error_preview(unknown);
                let suggestions = safe_suggest_candidates(unknown, &known, 3);
                if suggestions.is_empty() {
                    format!("'{preview}'")
                } else {
                    format!("'{preview}'（近い候補: {}）", suggestions.join(", "))
                }
            })
            .collect();
        return Err(AgentBridgeError::InvalidRequest(format!(
            "不明なツール名が含まれています: {}",
            details.join(", ")
        )));
    }

    if single.is_some() {
        Ok(described.into_iter().next().expect("single item resolved"))
    } else {
        Ok(json!({
            "count": described.len(),
            "tools": described,
        }))
    }
}

/// Validates a `call_tool` envelope and returns `(target_tool_name, target_arguments)`.
/// Explicitly rejects recursive calls to discovery meta-tools and non-object `arguments`.
pub fn validate_call_tool_arguments(
    catalog: &[McpToolDescriptor],
    arguments: &Value,
) -> Result<(String, Value), AgentBridgeError> {
    let args = arguments.as_object().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(
            "call_tool の引数は JSON オブジェクトで指定してください。".to_string(),
        )
    })?;
    let meta = find_meta_tool("call_tool").expect("call_tool meta descriptor exists");
    validate_meta_unknown_keys(&meta, args)?;

    let target_arguments = match args.get("arguments") {
        None => json!({}),
        Some(val) if val.is_object() => val.clone(),
        Some(other) => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "call_tool の 'arguments' は JSON オブジェクトで指定してください（指定値: {}）。",
                sanitize_json_value_preview(other)
            )));
        }
    };

    let name_untrimmed = match args.get("name") {
        Some(Value::String(s)) => s.as_str(),
        Some(other) => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "call_tool の必須パラメータ 'name' は文字列で指定してください（指定値: {}）。",
                sanitize_json_value_preview(other)
            )));
        }
        None => {
            return Err(AgentBridgeError::InvalidRequest(
                "call_tool の必須パラメータ 'name' を空でない文字列で指定してください。"
                    .to_string(),
            ));
        }
    };

    validate_tool_arguments_against_schema(&meta, args)?;
    reject_disallowed_identifier_chars("call_tool の 'name'", name_untrimmed)?;

    let name_raw = name_untrimmed.trim();
    if name_raw.is_empty() {
        return Err(AgentBridgeError::InvalidRequest(
            "call_tool の必須パラメータ 'name' を空でない文字列で指定してください。".to_string(),
        ));
    }
    if is_discovery_meta_tool(name_raw) {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "再帰的なメタツール呼び出しは許可されていません: '{name_raw}'"
        )));
    }
    if !catalog.iter().any(|t| t.name == name_raw) {
        return Err(unknown_tool_error_ja(name_raw, catalog, false));
    }

    Ok((name_raw.to_string(), target_arguments))
}

/// Formats `search_catalog_tools` JSON payload as human-readable text for CLI `list-ops`.
pub fn format_cli_ops_text(result: &Value) -> String {
    let total_catalog = result["total_catalog_count"].as_u64().unwrap_or(0);
    let total_matches = result["total_matches"].as_u64().unwrap_or(0);
    let truncated = result["truncated"].as_bool().unwrap_or(false);
    let Some(tools) = result["tools"].as_array() else {
        return String::new();
    };
    if tools.is_empty() {
        if truncated && total_matches > 0 {
            return format!(
                "条件に一致する操作は {total_matches} 件ありますが、上限により表示は 0 件です（全 {total_catalog} 操作中）。"
            );
        }
        return format!(
            "該当する操作は 0 件です（全 {total_catalog} 操作中）。キーワードを短くするか --category を外して再確認してください。"
        );
    }

    let mut lines = Vec::with_capacity(tools.len() + 1);
    if truncated {
        lines.push(format!(
            "Shitateya 操作一覧（{total_matches} / {total_catalog} 件中・先頭 {} 件を表示）:",
            tools.len()
        ));
    } else {
        lines.push(format!(
            "Shitateya 操作一覧（{total_matches} / {total_catalog} 件）:"
        ));
    }
    for entry in tools {
        let name = entry["name"].as_str().unwrap_or("");
        let cat = entry["category"].as_str().unwrap_or("");
        let summary = entry["summary"].as_str().unwrap_or("");
        lines.push(format!("  [{cat}] {name} — {summary}"));
    }
    lines.join("\n")
}

/// Formats `describe_catalog_op` JSON payload as human-readable text for CLI `describe-op`.
pub fn format_cli_describe_op_text(result: &Value) -> String {
    let name = result["name"].as_str().unwrap_or("");
    let category = result["category"].as_str().unwrap_or("");
    let label = result["category_label_ja"].as_str().unwrap_or("");
    let description = result["description"].as_str().unwrap_or("");
    let usage = result["usage_note_ja"].as_str().unwrap_or("");
    let required: Vec<&str> = result["required_keys"]
        .as_array()
        .map(|arr| arr.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let accepted: Vec<&str> = result["accepted_keys"]
        .as_array()
        .map(|arr| arr.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let schema_pretty = serde_json::to_string_pretty(&result["inputSchema"]).unwrap_or_default();

    format!(
        "操作名: {name}\nカテゴリ: {category} ({label})\n概要: {description}\n必須キー: {}\n受理キー: {}\n補足: {usage}\ninputSchema:\n{schema_pretty}",
        if required.is_empty() {
            "なし".to_string()
        } else {
            required.join(", ")
        },
        if accepted.is_empty() {
            "なし".to_string()
        } else {
            accepted.join(", ")
        }
    )
}
