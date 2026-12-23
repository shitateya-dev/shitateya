//! CMX 3600 EDL および FCPXML 1.11 の純粋 Rust 往復書き出し・読み込みモジュール（Issue #1222）。
//!
//! 外部クレートを一切追加せず、標準ライブラリと既存 `RationalFps` / `format_timecode_for_frame` のみで
//! DaVinci Resolve・Final Cut Pro・Premiere Pro 互換の編集リスト交換を実装する。
//!
//! - 入力上限: 4 MiB、XML 深さ 64、XML ノード 100,000、1 要素属性 64、テキスト 4,096 文字、
//!   イベント／クリップ 10,000 件、マーカー 10,000 件。
//! - セキュリティ: DTD / ENTITY（XXE / Billion Laughs）拒否、自己出力に `<!DOCTYPE>` 不使用、
//!   制御文字 / `U+2028` / `U+2029` / `U+FEFF` 拒否、`file://` ローカル URI の厳格検証、
//!   `u128` 有理演算・オーバーフロー・ゼロ除算・非有限値防御。

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::markers::{TimelineMarker, TimelineMarkerKind};
use super::pro_edits::{
    SpeedRampSegment, SpeedRampSpec, MAX_SPEED_MULTIPLIER, MAX_TRANSITION_DURATION_MS,
    MIN_SPEED_MULTIPLIER,
};
use super::rational_time::{format_timecode_for_frame, RationalFps, TimecodeDisplayMode};
use super::{
    ClipColorAdjustment, ClipTransform, EffectKind, EffectSpec, TimelineClip, TimelineError,
    TimelineSequence, TimelineTrack, TrackKind, TransitionKind, TransitionSpec,
};

pub const MAX_INTERCHANGE_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_XML_DEPTH: usize = 64;
pub const MAX_XML_NODES: usize = 100_000;
pub const MAX_XML_ATTRS_PER_ELEMENT: usize = 64;
pub const MAX_INTERCHANGE_TEXT_CHARS: usize = 4_096;
pub const MAX_INTERCHANGE_EVENTS: usize = 10_000;
pub const MAX_INTERCHANGE_MARKERS: usize = 10_000;
pub const SUPPORTED_FCPXML_VERSION: &str = "1.11";

const DEFAULT_REEL_NAME: &str = "AX";
const DEFAULT_MARKER_COLOR_HEX: &str = "#38bdf8";

/// タイムライン交換フォーマット種別。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimelineInterchangeFormat {
    Edl,
    Fcpxml,
}

impl TimelineInterchangeFormat {
    pub fn parse_strict(raw: &str) -> Result<Self, TimelineError> {
        match raw {
            "edl" => Ok(Self::Edl),
            "fcpxml" => Ok(Self::Fcpxml),
            _ => Err(TimelineError::InvalidSpec(format!(
                "未対応の交換形式です: '{raw}'（小文字の 'edl' または 'fcpxml' を指定してください）"
            ))),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Edl => "edl",
            Self::Fcpxml => "fcpxml",
        }
    }
}

/// 書き出しオプション。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InterchangeExportOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default = "default_true")]
    pub include_audio: bool,
    #[serde(default = "default_true")]
    pub include_markers: bool,
    #[serde(default)]
    pub start_timecode_frame: u64,
}

impl Default for InterchangeExportOptions {
    fn default() -> Self {
        Self {
            title: None,
            include_audio: true,
            include_markers: true,
            start_timecode_frame: 0,
        }
    }
}

/// 読み込みオプション。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct InterchangeImportOptions {
    /// 既定は `false`（既存保護・追記）。`true` を明示したときのみ全置換する。
    #[serde(default)]
    pub replace_existing: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_fps: Option<RationalFps>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drop_frame: Option<bool>,
}

/// 書き出し・読み込みの統計サマリー。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InterchangeSummary {
    pub format: TimelineInterchangeFormat,
    pub title: String,
    pub fps: RationalFps,
    pub drop_frame: bool,
    pub video_track_count: usize,
    pub audio_track_count: usize,
    pub clip_count: usize,
    pub marker_count: usize,
    pub transition_count: usize,
    pub speed_modified_count: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

/// 書き出し結果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InterchangeExportResult {
    pub content: String,
    pub summary: InterchangeSummary,
}

/// 読み込み結果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InterchangeImportResult {
    pub sequence: TimelineSequence,
    pub summary: InterchangeSummary,
}

fn default_true() -> bool {
    true
}

// ============================================================================
// 文字・入力検証 & 有理数タイムコード変換
// ============================================================================

fn is_forbidden_text_char(ch: char) -> bool {
    ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}')
}

fn validate_raw_document(raw: &str, label: &str) -> Result<(), TimelineError> {
    if raw.len() > MAX_INTERCHANGE_BYTES {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} のサイズ ({} bytes) が上限 ({MAX_INTERCHANGE_BYTES} bytes) を超えています",
            raw.len()
        )));
    }
    if raw.chars().any(|ch| {
        matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}')
            || (ch.is_control() && !matches!(ch, '\t' | '\r' | '\n'))
    }) {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} に禁止された制御文字または不可視文字が含まれています"
        )));
    }
    Ok(())
}

fn validate_field_text(value: &str, label: &str, allow_empty: bool) -> Result<(), TimelineError> {
    if value.chars().count() > MAX_INTERCHANGE_TEXT_CHARS {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} の長さが上限 ({MAX_INTERCHANGE_TEXT_CHARS} 文字) を超えています"
        )));
    }
    if value.chars().any(is_forbidden_text_char) {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} に制御文字または不可視文字は使用できません"
        )));
    }
    if !allow_empty && value.trim().is_empty() {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} を空にすることはできません"
        )));
    }
    Ok(())
}

fn validate_speed(speed: f64, label: &str) -> Result<f64, TimelineError> {
    if !speed.is_finite() || !(MIN_SPEED_MULTIPLIER..=MAX_SPEED_MULTIPLIER).contains(&speed) {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} の再生速度 ({speed}) は {MIN_SPEED_MULTIPLIER}..={MAX_SPEED_MULTIPLIER} の有限値でなければなりません"
        )));
    }
    Ok(speed)
}

fn is_unit_speed(speed: f64) -> bool {
    (speed - 1.0).abs() <= 1e-6
}

fn gcd_u128(mut a: u128, mut b: u128) -> u128 {
    while b != 0 {
        let t = b;
        b = a % b;
        a = t;
    }
    a.max(1)
}

fn resolve_display_mode(
    rate: RationalFps,
    drop_frame: bool,
) -> Result<TimecodeDisplayMode, TimelineError> {
    if drop_frame && !rate.supports_drop_frame() {
        return Err(TimelineError::InvalidSpec(format!(
            "フレームレート {} はドロップフレーム（DF）に対応していません",
            rate.display_label()
        )));
    }
    Ok(if drop_frame {
        TimecodeDisplayMode::DropFrame
    } else {
        TimecodeDisplayMode::NonDropFrame
    })
}

/// SMPTE タイムコード文字列（`HH:MM:SS:FF` / ドロップフレーム `HH:MM:SS;FF`）を
/// 0 始まりフレーム番号へ厳密に逆変換する。
pub fn parse_timecode_to_frame(
    tc: &str,
    rate: RationalFps,
    expected_mode: TimecodeDisplayMode,
) -> Result<u64, TimelineError> {
    validate_field_text(tc, "タイムコード", false)?;
    let trimmed = tc.trim();
    if trimmed.len() != 11 {
        return Err(TimelineError::InvalidSpec(format!(
            "不正なタイムコード形式です: '{trimmed}'（HH:MM:SS:FF または HH:MM:SS;FF が必要）"
        )));
    }
    let bytes = trimmed.as_bytes();
    let sep1 = bytes[2] as char;
    let sep2 = bytes[5] as char;
    let sep3 = bytes[8] as char;
    let is_df_sep = match (sep1, sep2, sep3) {
        (':', ':', ':') => false,
        (';', ';', ';') | (':', ':', ';') => true,
        _ => {
            return Err(TimelineError::InvalidSpec(format!(
                "不正なタイムコード区切り文字です: '{trimmed}'"
            )));
        }
    };

    if is_df_sep && !rate.supports_drop_frame() {
        return Err(TimelineError::InvalidSpec(format!(
            "フレームレート {} ではドロップフレーム表記 ';' は使用できません: '{trimmed}'",
            rate.display_label()
        )));
    }
    match (expected_mode, is_df_sep) {
        (TimecodeDisplayMode::DropFrame, false) => {
            return Err(TimelineError::InvalidSpec(format!(
                "FCM: DROP FRAME とノンドロップ表記 ':' が矛盾しています: '{trimmed}'"
            )));
        }
        (TimecodeDisplayMode::NonDropFrame, true) => {
            return Err(TimelineError::InvalidSpec(format!(
                "FCM: NON-DROP FRAME とドロップ表記 ';' が矛盾しています: '{trimmed}'"
            )));
        }
        _ => {}
    }

    let parse_2digits = |s: &str, field: &str| -> Result<u64, TimelineError> {
        if !s.bytes().all(|b| b.is_ascii_digit()) {
            return Err(TimelineError::InvalidSpec(format!(
                "タイムコードの {field} が数字ではありません: '{trimmed}'"
            )));
        }
        s.parse::<u64>().map_err(|_| {
            TimelineError::InvalidSpec(format!(
                "タイムコードの {field} を解析できません: '{trimmed}'"
            ))
        })
    };

    let hh = parse_2digits(&trimmed[0..2], "時")?;
    let mm = parse_2digits(&trimmed[3..5], "分")?;
    let ss = parse_2digits(&trimmed[6..8], "秒")?;
    let ff = parse_2digits(&trimmed[9..11], "フレーム")?;

    let nominal = u64::from(rate.nominal_int_fps().max(1));
    if mm >= 60 {
        return Err(TimelineError::InvalidSpec(format!(
            "タイムコードの分 ({mm}) が 0..59 の範囲外です: '{trimmed}'"
        )));
    }
    if ss >= 60 {
        return Err(TimelineError::InvalidSpec(format!(
            "タイムコードの秒 ({ss}) が 0..59 の範囲外です: '{trimmed}'"
        )));
    }
    if ff >= nominal {
        return Err(TimelineError::InvalidSpec(format!(
            "タイムコードのフレーム ({ff}) が名目 fps ({nominal}) の範囲外です: '{trimmed}'"
        )));
    }

    let total_minutes = hh
        .checked_mul(60)
        .and_then(|v| v.checked_add(mm))
        .ok_or_else(|| {
            TimelineError::InvalidSpec("タイムコードがオーバーフローしました".to_string())
        })?;
    let total_seconds = total_minutes
        .checked_mul(60)
        .and_then(|v| v.checked_add(ss))
        .ok_or_else(|| {
            TimelineError::InvalidSpec("タイムコードがオーバーフローしました".to_string())
        })?;

    if is_df_sep {
        let drop_frames: u64 = if nominal >= 60 { 4 } else { 2 };
        if ss == 0 && total_minutes % 10 != 0 && ff < drop_frames {
            return Err(TimelineError::InvalidSpec(format!(
                "ドロップフレームの欠番タイムコードは使用できません: '{trimmed}'"
            )));
        }
        let non_ten_minutes = total_minutes.saturating_sub(total_minutes / 10);
        let dropped = non_ten_minutes.checked_mul(drop_frames).ok_or_else(|| {
            TimelineError::InvalidSpec("ドロップフレーム計算がオーバーフローしました".to_string())
        })?;
        let raw_frames = total_seconds
            .checked_mul(nominal)
            .and_then(|v| v.checked_add(ff))
            .ok_or_else(|| {
                TimelineError::InvalidSpec("タイムコードがオーバーフローしました".to_string())
            })?;
        raw_frames.checked_sub(dropped).ok_or_else(|| {
            TimelineError::InvalidSpec(format!("不正なドロップフレーム時刻です: '{trimmed}'"))
        })
    } else {
        total_seconds
            .checked_mul(nominal)
            .and_then(|v| v.checked_add(ff))
            .ok_or_else(|| {
                TimelineError::InvalidSpec("タイムコードがオーバーフローしました".to_string())
            })
    }
}

fn parse_rational_fps_pair(raw: &str) -> Result<RationalFps, TimelineError> {
    let trimmed = raw.trim();
    if let Some((n_str, d_str)) = trimmed.split_once('/') {
        let n = n_str.trim().parse::<u32>().map_err(|_| {
            TimelineError::InvalidSpec(format!("不正なフレームレート分子です: '{trimmed}'"))
        })?;
        let d = d_str.trim().parse::<u32>().map_err(|_| {
            TimelineError::InvalidSpec(format!("不正なフレームレート分母です: '{trimmed}'"))
        })?;
        RationalFps::new(n, d)
    } else {
        let n = trimmed.parse::<u32>().map_err(|_| {
            TimelineError::InvalidSpec(format!("不正なフレームレート表記です: '{trimmed}'"))
        })?;
        RationalFps::new(n, 1)
    }
}

// ============================================================================
// パーセントエスケープ（EDL 構造化コメント・file:// URI）
// ============================================================================

fn escape_meta_token(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '%' => out.push_str("%25"),
            '|' => out.push_str("%7C"),
            ';' => out.push_str("%3B"),
            '\r' => out.push_str("%0D"),
            '\n' => out.push_str("%0A"),
            other => out.push(other),
        }
    }
    out
}

fn unescape_meta_token(raw: &str) -> Result<String, TimelineError> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(TimelineError::InvalidSpec(
                    "メタデータのパーセントエスケープが途中で切れています".to_string(),
                ));
            }
            let hi = hex_nibble(bytes[i + 1])?;
            let lo = hex_nibble(bytes[i + 2])?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    let decoded = String::from_utf8(out).map_err(|_| {
        TimelineError::InvalidSpec("メタデータに不正な UTF-8 バイト列が含まれています".to_string())
    })?;
    validate_field_text(&decoded, "メタデータ項目", true)?;
    Ok(decoded)
}

fn hex_nibble(b: u8) -> Result<u8, TimelineError> {
    match b {
        b'0'..=b'9' => Ok(b - b'0'),
        b'a'..=b'f' => Ok(b - b'a' + 10),
        b'A'..=b'F' => Ok(b - b'A' + 10),
        _ => Err(TimelineError::InvalidSpec(format!(
            "不正な 16 進エスケープ文字です: '{}'",
            b as char
        ))),
    }
}

fn encode_uri_path_bytes_with_colon(path: &str, keep_colon: bool) -> String {
    let mut out = String::with_capacity(path.len() + 16);
    for &b in path.as_bytes() {
        let safe = b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'_' | b'.' | b'~' | b'/')
            || (keep_colon && b == b':');
        if safe {
            out.push(b as char);
        } else {
            out.push('%');
            out.push(upper_hex_digit(b >> 4));
            out.push(upper_hex_digit(b & 0x0f));
        }
    }
    out
}

fn encode_uri_path_bytes(path: &str) -> String {
    encode_uri_path_bytes_with_colon(path, true)
}

fn upper_hex_digit(v: u8) -> char {
    match v {
        0..=9 => (b'0' + v) as char,
        _ => (b'A' + (v - 10)) as char,
    }
}

fn source_path_to_fcpxml_src(path: &str) -> Result<String, TimelineError> {
    validate_field_text(path, "素材パス", false)?;
    if path.starts_with("shitateya://") {
        return Ok(path.to_string());
    }
    if path.contains("://") && !path.starts_with("file://") {
        return Err(TimelineError::InvalidSpec(format!(
            "未対応の素材 URI スキームです: '{path}'"
        )));
    }
    if path.starts_with("file://") {
        return fcpxml_src_to_source_path(path).map(|p| {
            if p.starts_with('/') {
                format!("file://{}", encode_uri_path_bytes(&p))
            } else {
                format!("file:///{}", encode_uri_path_bytes(&p))
            }
        });
    }
    if path.starts_with('/') {
        Ok(format!("file://{}", encode_uri_path_bytes(path)))
    } else if path.len() >= 3
        && path.as_bytes()[0].is_ascii_alphabetic()
        && path.as_bytes()[1] == b':'
    {
        let slash = path.replace('\\', "/");
        Ok(format!("file:///{}", encode_uri_path_bytes(&slash)))
    } else {
        // Encode ':' inside bare relative paths so scheme detection on import won't misclassify them.
        Ok(encode_uri_path_bytes_with_colon(path, false))
    }
}

fn fcpxml_src_to_source_path(src: &str) -> Result<String, TimelineError> {
    validate_field_text(src, "asset src", false)?;
    if src.starts_with("shitateya://") {
        return Ok(src.to_string());
    }
    let decoded_raw = if let Some(rest) = src.strip_prefix("file://") {
        let path_part = if let Some(stripped) = rest.strip_prefix("localhost/") {
            format!("/{stripped}")
        } else if rest.starts_with('/') {
            rest.to_string()
        } else {
            return Err(TimelineError::InvalidSpec(format!(
                "リモートホストまたは不正な file:// URI は許可されていません: '{src}'"
            )));
        };
        unescape_meta_token(&path_part)?
    } else if let Some(scheme_pos) = src.find("://") {
        let scheme = &src[..scheme_pos];
        return Err(TimelineError::InvalidSpec(format!(
            "未対応の asset URI スキームです: '{scheme}'"
        )));
    } else if let Some(colon_pos) = src.find(':') {
        let prefix = &src[..colon_pos];
        let is_windows_drive = prefix.len() == 1 && prefix.as_bytes()[0].is_ascii_alphabetic();
        if !is_windows_drive
            && prefix
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
        {
            return Err(TimelineError::InvalidSpec(format!(
                "未対応の asset URI スキームです: '{prefix}'"
            )));
        }
        unescape_meta_token(src)?
    } else {
        unescape_meta_token(src)?
    };
    validate_field_text(&decoded_raw, "デコード後 asset src", false)?;
    // Normalize Windows `/C:/...` back to `C:/...` if needed
    let bytes = decoded_raw.as_bytes();
    if bytes.len() >= 4
        && bytes[0] == b'/'
        && bytes[1].is_ascii_alphabetic()
        && bytes[2] == b':'
        && bytes[3] == b'/'
    {
        Ok(decoded_raw[1..].to_string())
    } else {
        Ok(decoded_raw)
    }
}

// ============================================================================
// トラック種別・トランジション・マーカー・速度の共通変換規則
// ============================================================================

fn track_kind_key(kind: TrackKind) -> &'static str {
    match kind {
        TrackKind::Video => "video",
        TrackKind::AudioBgm => "audio_bgm",
        TrackKind::AudioAmbient => "audio_ambient",
        TrackKind::AudioSfx => "audio_sfx",
        TrackKind::Subtitle => "subtitle",
    }
}

fn parse_track_kind(raw: &str) -> Result<TrackKind, TimelineError> {
    match raw {
        "video" => Ok(TrackKind::Video),
        "audio_bgm" | "music" => Ok(TrackKind::AudioBgm),
        "audio_ambient" | "dialogue" | "audio" => Ok(TrackKind::AudioAmbient),
        "audio_sfx" | "effects" => Ok(TrackKind::AudioSfx),
        _ => Err(TimelineError::InvalidSpec(format!(
            "未対応のトラック種別です: '{raw}'"
        ))),
    }
}

fn marker_kind_key(kind: TimelineMarkerKind) -> &'static str {
    match kind {
        TimelineMarkerKind::Manual => "manual",
        TimelineMarkerKind::Beat => "beat",
        TimelineMarkerKind::Section => "section",
    }
}

fn parse_marker_kind(raw: &str) -> Result<TimelineMarkerKind, TimelineError> {
    match raw {
        "manual" => Ok(TimelineMarkerKind::Manual),
        "beat" => Ok(TimelineMarkerKind::Beat),
        "section" => Ok(TimelineMarkerKind::Section),
        _ => Err(TimelineError::InvalidSpec(format!(
            "未対応のマーカー種別です: '{raw}'"
        ))),
    }
}

fn transition_kind_key(kind: TransitionKind) -> &'static str {
    match kind {
        TransitionKind::CrossDissolve => "cross_dissolve",
        TransitionKind::Fade => "fade",
        TransitionKind::DipToBlack => "dip_to_black",
        TransitionKind::Slide => "slide",
    }
}

fn transition_display_name(kind: TransitionKind) -> &'static str {
    match kind {
        TransitionKind::CrossDissolve => "Cross Dissolve",
        TransitionKind::Fade => "Fade",
        TransitionKind::DipToBlack => "Dip to Black",
        TransitionKind::Slide => "Slide",
    }
}

fn parse_transition_kind(raw: &str) -> Result<TransitionKind, TimelineError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "cross_dissolve" | "cross dissolve" | "dissolve" => Ok(TransitionKind::CrossDissolve),
        "fade" => Ok(TransitionKind::Fade),
        "dip_to_black" | "dip to black" | "dip to color" => Ok(TransitionKind::DipToBlack),
        "slide" | "push" | "wipe" => Ok(TransitionKind::Slide),
        other => Err(TimelineError::InvalidSpec(format!(
            "未対応のトランジション種別です: '{other}'"
        ))),
    }
}

fn edl_loc_color_to_hex(color: &str) -> &'static str {
    match color.trim().to_ascii_uppercase().as_str() {
        "LOC_RED" | "RED" => "#ef4444",
        "LOC_GREEN" | "GREEN" => "#22c55e",
        "LOC_BLUE" | "BLUE" => "#3b82f6",
        "LOC_CYAN" | "CYAN" => "#38bdf8",
        "LOC_YELLOW" | "YELLOW" => "#f59e0b",
        "LOC_MAGENTA" | "MAGENTA" => "#ec4899",
        "LOC_WHITE" | "WHITE" => "#f8fafc",
        _ => DEFAULT_MARKER_COLOR_HEX,
    }
}

fn hex_to_edl_loc_color(hex: &str) -> &'static str {
    match hex.trim().to_ascii_lowercase().as_str() {
        "#ef4444" => "RED",
        "#22c55e" => "GREEN",
        "#3b82f6" => "BLUE",
        "#f59e0b" => "YELLOW",
        "#ec4899" => "MAGENTA",
        "#f8fafc" => "WHITE",
        _ => "CYAN",
    }
}

fn format_fcpxml_format_name(height: u32, rate: RationalFps) -> String {
    let tag = match (rate.num, rate.den) {
        (24_000, 1_001) => "2398".to_string(),
        (30_000, 1_001) => "2997".to_string(),
        (60_000, 1_001) => "5994".to_string(),
        (n, 1) => n.to_string(),
        _ => format!("{}", rate.nominal_int_fps()),
    };
    format!("FFVideoFormat{height}p{tag}")
}

fn make_default_clip(
    id: String,
    name: String,
    source_path: String,
    start_frame: u64,
    duration_frames: u64,
    source_in_frame: u64,
    rate: RationalFps,
) -> Result<TimelineClip, TimelineError> {
    if duration_frames == 0 {
        return Err(TimelineError::InvalidSpec(format!(
            "クリップ '{name}' の尺は 1 フレーム以上必要です"
        )));
    }
    let start_ms_u128 = (u128::from(start_frame) * u128::from(rate.den) * 1_000
        + u128::from(rate.num) / 2)
        / u128::from(rate.num);
    let end_frame = start_frame.checked_add(duration_frames).ok_or_else(|| {
        TimelineError::InvalidSpec("クリップ終了フレームがオーバーフローしました".to_string())
    })?;
    let end_ms_u128 = (u128::from(end_frame) * u128::from(rate.den) * 1_000
        + u128::from(rate.num) / 2)
        / u128::from(rate.num);
    let src_in_ms_u128 = (u128::from(source_in_frame) * u128::from(rate.den) * 1_000
        + u128::from(rate.num) / 2)
        / u128::from(rate.num);
    if start_ms_u128 > u128::from(u32::MAX)
        || end_ms_u128 > u128::from(u32::MAX)
        || src_in_ms_u128 > u128::from(u32::MAX)
    {
        return Err(TimelineError::InvalidSpec(format!(
            "クリップ '{name}' の時刻が u32 ミリ秒の上限を超えています"
        )));
    }
    let start_ms = start_ms_u128 as u32;
    let end_ms = end_ms_u128 as u32;
    let duration_ms = end_ms.saturating_sub(start_ms).max(1);
    let source_in_ms = src_in_ms_u128 as u32;
    if start_ms.checked_add(duration_ms).is_none() {
        return Err(TimelineError::InvalidSpec(
            "クリップ start_ms + duration_ms が u32 範囲を超えています".to_string(),
        ));
    }
    Ok(TimelineClip {
        id,
        name,
        source_path,
        start_ms,
        duration_ms,
        source_in_ms,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode: None,
        start_frame: Some(start_frame),
        duration_frames: Some(duration_frames),
        source_in_frame: Some(source_in_frame),
    })
}

fn new_track_with(id: String, name: String, kind: TrackKind) -> TimelineTrack {
    TimelineTrack {
        id,
        name,
        kind,
        muted: false,
        solo: false,
        visible: true,
        volume_db: 0.0,
        gain_db: 0.0,
        pan: 0.0,
        clips: Vec::new(),
        subtitle_cues: Vec::new(),
        default_fit_mode: None,
        default_subtitle_style: None,
    }
}

fn sanitize_reel_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if cleaned.is_empty() {
        DEFAULT_REEL_NAME.to_string()
    } else {
        cleaned
    }
}

#[derive(Debug, Clone)]
struct ExportableClip<'a> {
    track_order: usize,
    track_id: &'a str,
    track_name: &'a str,
    track_kind: TrackKind,
    track_is_audio: bool,
    clip: &'a TimelineClip,
    start_frame: u64,
    duration_frames: u64,
    source_in_frame: u64,
    speed: f64,
    speed_ramp: Option<&'a SpeedRampSpec>,
}

fn collect_exportable_clips<'a>(
    sequence: &'a TimelineSequence,
    options: &InterchangeExportOptions,
    warnings: &mut Vec<String>,
) -> Result<Vec<ExportableClip<'a>>, TimelineError> {
    let rate = sequence.rational_fps();
    let mut video_idx = 0usize;
    let mut audio_idx = 0usize;
    let mut items = Vec::new();

    for track in &sequence.tracks {
        if track.kind == TrackKind::Subtitle {
            continue;
        }
        if track.kind.is_audio() && !options.include_audio {
            continue;
        }
        let is_audio = track.kind.is_audio();
        let order = if is_audio {
            let i = audio_idx;
            audio_idx += 1;
            i
        } else {
            let i = video_idx;
            video_idx += 1;
            i
        };
        for clip in &track.clips {
            validate_field_text(&clip.id, "クリップ ID", false)?;
            validate_field_text(&clip.name, "クリップ名", false)?;
            validate_field_text(&clip.source_path, "素材パス", false)?;
            if clip.duration_ms == 0 && clip.duration_frames.is_none_or(|d| d == 0) {
                return Err(TimelineError::InvalidSpec(format!(
                    "クリップ '{}' の尺が 0 です",
                    clip.name
                )));
            }
            let (start_frame, duration_frames, source_in_frame) = if let Some((sf, ef)) =
                clip.effective_frame_range_rational(rate)
            {
                let df = ef.saturating_sub(sf);
                let sif = clip
                    .source_in_frame
                    .unwrap_or_else(|| rate.time_ms_to_frame(clip.source_in_ms));
                (sf, df, sif)
            } else {
                let sf = rate.time_ms_to_frame(clip.start_ms);
                let raw_df = rate.time_ms_to_frame(clip.duration_ms);
                let df = if raw_df == 0 {
                    warnings.push(format!(
                            "クリップ '{}' の尺 ({}ms) が 1 フレーム未満のため 1 フレームへ切り上げました",
                            clip.name, clip.duration_ms
                        ));
                    1
                } else {
                    raw_df
                };
                let sif = rate.time_ms_to_frame(clip.source_in_ms);
                (sf, df, sif)
            };
            if duration_frames == 0 {
                return Err(TimelineError::InvalidSpec(format!(
                    "クリップ '{}' のフレーム尺が 0 です",
                    clip.name
                )));
            }
            if let Some(ref tr) = clip.transition_in {
                tr.validate()?;
            }
            let ramp = sequence.speed_ramp_for_clip(&clip.id);
            let speed = if let Some(r) = ramp {
                r.validate()?;
                let total_out: f64 = r
                    .segments
                    .iter()
                    .map(|s| f64::from(s.output_duration_ms()))
                    .sum();
                let total_src: f64 = r
                    .segments
                    .iter()
                    .map(|s| f64::from(s.output_duration_ms()) * s.speed)
                    .sum();
                if total_out > 0.0 {
                    validate_speed(total_src / total_out, &clip.name)?
                } else {
                    1.0
                }
            } else {
                validate_speed(clip.effective_speed(), &clip.name)?
            };
            items.push(ExportableClip {
                track_order: order,
                track_id: &track.id,
                track_name: &track.name,
                track_kind: track.kind,
                track_is_audio: is_audio,
                clip,
                start_frame,
                duration_frames,
                source_in_frame,
                speed,
                speed_ramp: ramp,
            });
        }
    }

    if items.len() > MAX_INTERCHANGE_EVENTS {
        return Err(TimelineError::InvalidSpec(format!(
            "イベント数が上限 ({MAX_INTERCHANGE_EVENTS}) を超えています"
        )));
    }

    items.sort_by(|a, b| {
        a.track_is_audio
            .cmp(&b.track_is_audio)
            .then_with(|| a.track_order.cmp(&b.track_order))
            .then_with(|| a.start_frame.cmp(&b.start_frame))
            .then_with(|| a.clip.id.cmp(&b.clip.id))
    });

    Ok(items)
}

fn validate_export_markers(
    sequence: &TimelineSequence,
    options: &InterchangeExportOptions,
) -> Result<Vec<TimelineMarker>, TimelineError> {
    if !options.include_markers {
        return Ok(Vec::new());
    }
    if sequence.markers.len() > MAX_INTERCHANGE_MARKERS {
        return Err(TimelineError::InvalidSpec(format!(
            "マーカー数が上限 ({MAX_INTERCHANGE_MARKERS}) を超えています"
        )));
    }
    let mut markers = sequence.markers.clone();
    for m in &markers {
        m.validate()?;
        validate_field_text(&m.label, "マーカーラベル", true)?;
    }
    markers.sort_by(|a, b| a.time_ms.cmp(&b.time_ms).then_with(|| a.id.cmp(&b.id)));
    Ok(markers)
}

fn source_duration_frames_for_speed(rec_dur_frames: u64, speed: f64) -> Result<u64, TimelineError> {
    let valid_speed = validate_speed(speed, "M2/timeMap")?;
    let raw = (rec_dur_frames as f64) * valid_speed;
    if !raw.is_finite() || raw > u64::MAX as f64 {
        return Err(TimelineError::InvalidSpec(
            "速度換算後の素材尺がオーバーフローしました".to_string(),
        ));
    }
    Ok(raw.round().max(1.0) as u64)
}

fn speed_effect_for(clip_id: &str, speed: f64) -> EffectSpec {
    EffectSpec {
        id: format!("fx_speed_{clip_id}"),
        kind: EffectKind::Speed,
        enabled: true,
        intensity: speed,
        color_hex: None,
        secondary: None,
    }
}

fn count_tracks(sequence: &TimelineSequence, include_audio: bool) -> (usize, usize) {
    let v = sequence
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Video)
        .count();
    let a = if include_audio {
        sequence.tracks.iter().filter(|t| t.kind.is_audio()).count()
    } else {
        0
    };
    (v, a)
}

// ============================================================================
// CMX 3600 EDL 書き出し
// ============================================================================

/// `TimelineSequence` を CMX 3600 EDL 形式へ決定的に書き出す。
pub fn export_timeline_to_edl(
    sequence: &TimelineSequence,
    options: &InterchangeExportOptions,
) -> Result<InterchangeExportResult, TimelineError> {
    let rate = sequence.rational_fps();
    let mode = resolve_display_mode(rate, sequence.drop_frame_timecode)?;
    let title = options
        .title
        .as_deref()
        .unwrap_or(&sequence.project_id)
        .to_string();
    validate_field_text(&title, "EDL タイトル", false)?;

    let mut warnings = Vec::new();
    let items = collect_exportable_clips(sequence, options, &mut warnings)?;
    let markers = validate_export_markers(sequence, options)?;

    let mut out = String::new();
    out.push_str(&format!("TITLE: {title}\n"));
    out.push_str(&format!(
        "FCM: {}\n",
        if mode == TimecodeDisplayMode::DropFrame {
            "DROP FRAME"
        } else {
            "NON-DROP FRAME"
        }
    ));
    out.push_str(&format!("* SHITATEYA_FPS: {}/{}\n", rate.num, rate.den));
    out.push_str(&format!(
        "* SHITATEYA_SIZE: {}x{}\n",
        sequence.width, sequence.height
    ));
    if options.start_timecode_frame > 0 {
        out.push_str(&format!(
            "* SHITATEYA_START_FRAME: {}\n",
            options.start_timecode_frame
        ));
    }

    // Preserve track metadata for empty tracks too
    let mut active_tracks: Vec<&TimelineTrack> = Vec::new();
    for track in &sequence.tracks {
        if track.kind == TrackKind::Subtitle {
            continue;
        }
        if track.kind.is_audio() && !options.include_audio {
            continue;
        }
        validate_field_text(&track.id, "トラック ID", false)?;
        validate_field_text(&track.name, "トラック名", false)?;
        active_tracks.push(track);
    }
    for track in &active_tracks {
        out.push_str(&format!(
            "* SHITATEYA_TRACK: {}|{}|{}\n",
            escape_meta_token(&track.id),
            escape_meta_token(&track.name),
            track_kind_key(track.kind)
        ));
    }
    out.push('\n');

    let mut transition_count = 0usize;
    let mut speed_modified_count = 0usize;

    for (idx, item) in items.iter().enumerate() {
        let event_num = idx + 1;
        let reel = sanitize_reel_name(item.clip.name.as_str());
        let channel = if item.track_is_audio {
            if item.track_order == 0 {
                "A".to_string()
            } else {
                format!("A{}", item.track_order + 1)
            }
        } else if item.track_order == 0 {
            "V".to_string()
        } else {
            format!("V{}", item.track_order + 1)
        };

        let (edit_col, transition_meta) = if let Some(ref tr) = item.clip.transition_in {
            transition_count += 1;
            let tr_frames = rate.duration_ms_to_frame_count(tr.duration_ms).min(999);
            (
                format!("D    {tr_frames:03}"),
                Some(format!(
                    "{}|{}",
                    transition_kind_key(tr.kind),
                    tr.duration_ms
                )),
            )
        } else {
            ("C       ".to_string(), None)
        };

        let rec_in_frame = options
            .start_timecode_frame
            .checked_add(item.start_frame)
            .ok_or_else(|| {
                TimelineError::InvalidSpec("EDL rec_in がオーバーフローしました".to_string())
            })?;
        let rec_out_frame = rec_in_frame
            .checked_add(item.duration_frames)
            .ok_or_else(|| {
                TimelineError::InvalidSpec("EDL rec_out がオーバーフローしました".to_string())
            })?;
        let src_dur_frames = source_duration_frames_for_speed(item.duration_frames, item.speed)?;
        let src_out_frame = item
            .source_in_frame
            .checked_add(src_dur_frames)
            .ok_or_else(|| {
                TimelineError::InvalidSpec("EDL src_out がオーバーフローしました".to_string())
            })?;

        let src_in_tc = format_timecode_for_frame(item.source_in_frame, rate, mode);
        let src_out_tc = format_timecode_for_frame(src_out_frame, rate, mode);
        let rec_in_tc = format_timecode_for_frame(rec_in_frame, rate, mode);
        let rec_out_tc = format_timecode_for_frame(rec_out_frame, rate, mode);

        out.push_str(&format!(
            "{event_num:03}  {reel:<8} {channel:<5} {edit_col} {src_in_tc} {src_out_tc} {rec_in_tc} {rec_out_tc}\n"
        ));
        if item.speed_ramp.is_some() || !is_unit_speed(item.speed) {
            speed_modified_count += 1;
        }
        if !is_unit_speed(item.speed) {
            let m2_fps = rate.as_f64() * item.speed;
            out.push_str(&format!(
                "M2   {reel:<8} {m2_fps:07.3}                {src_in_tc}\n"
            ));
        }
        out.push_str(&format!("* FROM CLIP NAME: {}\n", item.clip.name));
        out.push_str(&format!("* SOURCE FILE: {}\n", item.clip.source_path));
        out.push_str(&format!(
            "* SHITATEYA_CLIP: {}|{}|{}|{}|{}|{}\n",
            escape_meta_token(&item.clip.id),
            escape_meta_token(item.track_id),
            item.start_frame,
            item.duration_frames,
            item.source_in_frame,
            item.speed
        ));
        if let Some(ramp) = item.speed_ramp {
            let segs: Vec<String> = ramp
                .segments
                .iter()
                .map(|s| format!("{}:{}:{}", s.start_ms, s.end_ms, s.speed))
                .collect();
            out.push_str(&format!("* SHITATEYA_SPEED_RAMP: {}\n", segs.join(",")));
        }
        if let Some(meta) = transition_meta {
            out.push_str(&format!("* SHITATEYA_TRANSITION: {meta}\n"));
        }
    }

    for marker in &markers {
        let marker_frame = options
            .start_timecode_frame
            .saturating_add(rate.time_ms_to_frame(marker.time_ms));
        let tc = format_timecode_for_frame(marker_frame, rate, mode);
        let loc_color = hex_to_edl_loc_color(&marker.color_hex);
        out.push_str(&format!("* COMMENT: {}\n", marker.label));
        out.push_str(&format!("* LOC: {tc} {loc_color} {}\n", marker.label));
        out.push_str(&format!(
            "* SHITATEYA_MARKER: {}|{}|{}|{}|{}|{}|{}\n",
            marker.time_ms,
            marker_kind_key(marker.kind),
            escape_meta_token(&marker.color_hex),
            escape_meta_token(&marker.id),
            escape_meta_token(&marker.label),
            marker.beat_in_bar.map_or(String::new(), |v| v.to_string()),
            marker.bar_number.map_or(String::new(), |v| v.to_string())
        ));
    }

    let (video_track_count, audio_track_count) = count_tracks(sequence, options.include_audio);
    Ok(InterchangeExportResult {
        content: out,
        summary: InterchangeSummary {
            format: TimelineInterchangeFormat::Edl,
            title,
            fps: rate,
            drop_frame: mode == TimecodeDisplayMode::DropFrame,
            video_track_count,
            audio_track_count,
            clip_count: items.len(),
            marker_count: markers.len(),
            transition_count,
            speed_modified_count,
            warnings,
        },
    })
}

// ============================================================================
// CMX 3600 EDL 読み込み
// ============================================================================

#[derive(Debug)]
struct PendingEdlEvent {
    channel: String,
    edit_type: String,
    dissolve_frames: Option<u64>,
    is_black_source: bool,
    src_in_tc: String,
    src_out_tc: String,
    rec_in_tc: String,
    rec_out_tc: String,
    clip_name: Option<String>,
    source_path: Option<String>,
    clip_id_override: Option<String>,
    track_id_override: Option<String>,
    start_frame_override: Option<u64>,
    duration_frame_override: Option<u64>,
    source_in_frame_override: Option<u64>,
    speed_override: Option<f64>,
    speed_ramp: Option<Vec<SpeedRampSegment>>,
    m2_fps: Option<f64>,
    transition_override: Option<(TransitionKind, u32)>,
}

/// CMX 3600 EDL テキストを検証・解析して `TimelineSequence` を構築する。
pub fn import_edl_to_timeline(
    edl: &str,
    target_project_id: &str,
    width: u32,
    height: u32,
    options: &InterchangeImportOptions,
) -> Result<InterchangeImportResult, TimelineError> {
    validate_raw_document(edl, "EDL")?;
    if edl.trim().is_empty() {
        return Err(TimelineError::InvalidSpec(
            "EDL テキストが空です".to_string(),
        ));
    }

    let mut title: Option<String> = None;
    let mut header_fcm_df: Option<bool> = None;
    let mut header_fps: Option<RationalFps> = None;
    let mut header_size: Option<(u32, u32)> = None;
    let mut start_frame_offset: u64 = 0;
    let mut declared_tracks: Vec<(String, String, TrackKind)> = Vec::new();
    let mut events: Vec<PendingEdlEvent> = Vec::new();
    let mut pending_bl_dissolve = false;
    let mut raw_markers: Vec<TimelineMarker> = Vec::new();
    let mut loc_lines: Vec<(String, String, String)> = Vec::new();
    let mut has_shitateya_markers = false;
    let mut warnings = Vec::new();

    for (line_idx, raw_line) in edl.lines().enumerate() {
        let line_no = line_idx + 1;
        let line = raw_line.trim_end_matches('\r').trim();
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("TITLE:") {
            let t = rest.trim();
            validate_field_text(t, "EDL TITLE", false)?;
            title = Some(t.to_string());
            continue;
        }
        if let Some(rest) = line.strip_prefix("FCM:") {
            match rest.trim().to_ascii_uppercase().as_str() {
                "DROP FRAME" => header_fcm_df = Some(true),
                "NON-DROP FRAME" => header_fcm_df = Some(false),
                other => {
                    return Err(TimelineError::InvalidSpec(format!(
                        "EDL {line_no} 行目: 不正な FCM 指定です: '{other}'"
                    )));
                }
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("M2") {
            let parts: Vec<&str> = rest.split_whitespace().collect();
            if parts.len() < 2 {
                return Err(TimelineError::InvalidSpec(format!(
                    "EDL {line_no} 行目: 不正な M2 速度行です"
                )));
            }
            let event = events.last_mut().ok_or_else(|| {
                TimelineError::InvalidSpec(format!(
                    "EDL {line_no} 行目: 対応するイベントのない孤立 M2 行です"
                ))
            })?;
            let m2_fps = parts[1].parse::<f64>().map_err(|_| {
                TimelineError::InvalidSpec(format!(
                    "EDL {line_no} 行目: M2 速度数値を解析できません: '{}'",
                    parts[1]
                ))
            })?;
            if !m2_fps.is_finite() || m2_fps <= 0.0 {
                return Err(TimelineError::InvalidSpec(format!(
                    "EDL {line_no} 行目: M2 速度 ({m2_fps}) は正の有限値でなければなりません"
                )));
            }
            event.m2_fps = Some(m2_fps);
            continue;
        }
        if let Some(comment) = line.strip_prefix('*') {
            let c = comment.trim();
            if let Some(v) = c.strip_prefix("SHITATEYA_FPS:") {
                header_fps = Some(parse_rational_fps_pair(v)?);
            } else if let Some(v) = c.strip_prefix("SHITATEYA_SIZE:") {
                if let Some((w_s, h_s)) = v.trim().split_once('x') {
                    if let (Ok(w), Ok(h)) = (w_s.trim().parse::<u32>(), h_s.trim().parse::<u32>()) {
                        if w > 0 && h > 0 {
                            header_size = Some((w, h));
                        }
                    }
                }
            } else if let Some(v) = c.strip_prefix("SHITATEYA_START_FRAME:") {
                start_frame_offset = v.trim().parse::<u64>().map_err(|_| {
                    TimelineError::InvalidSpec(format!(
                        "EDL {line_no} 行目: 不正な SHITATEYA_START_FRAME です"
                    ))
                })?;
            } else if let Some(v) = c.strip_prefix("SHITATEYA_TRACK:") {
                let parts: Vec<&str> = v.trim().split('|').collect();
                if parts.len() != 3 {
                    return Err(TimelineError::InvalidSpec(format!(
                        "EDL {line_no} 行目: 不正な SHITATEYA_TRACK 形式です"
                    )));
                }
                let tid = unescape_meta_token(parts[0])?;
                let tname = unescape_meta_token(parts[1])?;
                let tkind = parse_track_kind(parts[2])?;
                validate_field_text(&tid, "トラック ID", false)?;
                validate_field_text(&tname, "トラック名", false)?;
                declared_tracks.push((tid, tname, tkind));
            } else if let Some(v) = c.strip_prefix("FROM CLIP NAME:") {
                let name = v.trim();
                validate_field_text(name, "FROM CLIP NAME", false)?;
                if let Some(ev) = events.last_mut() {
                    ev.clip_name = Some(name.to_string());
                }
            } else if let Some(v) = c.strip_prefix("SOURCE FILE:") {
                let path = v.trim();
                validate_field_text(path, "SOURCE FILE", false)?;
                if let Some(ev) = events.last_mut() {
                    ev.source_path = Some(path.to_string());
                }
            } else if let Some(v) = c.strip_prefix("SHITATEYA_CLIP:") {
                let parts: Vec<&str> = v.trim().split('|').collect();
                if parts.len() != 6 {
                    return Err(TimelineError::InvalidSpec(format!(
                        "EDL {line_no} 行目: 不正な SHITATEYA_CLIP 形式です"
                    )));
                }
                if let Some(ev) = events.last_mut() {
                    let cid = unescape_meta_token(parts[0])?;
                    let tid = unescape_meta_token(parts[1])?;
                    validate_field_text(&cid, "クリップ ID", false)?;
                    validate_field_text(&tid, "トラック ID", false)?;
                    ev.clip_id_override = Some(cid);
                    ev.track_id_override = Some(tid);
                    ev.start_frame_override = Some(parts[2].parse::<u64>().map_err(|_| {
                        TimelineError::InvalidSpec(format!(
                            "EDL {line_no} 行目: 不正な start_frame です"
                        ))
                    })?);
                    ev.duration_frame_override = Some(parts[3].parse::<u64>().map_err(|_| {
                        TimelineError::InvalidSpec(format!(
                            "EDL {line_no} 行目: 不正な duration_frames です"
                        ))
                    })?);
                    ev.source_in_frame_override = Some(parts[4].parse::<u64>().map_err(|_| {
                        TimelineError::InvalidSpec(format!(
                            "EDL {line_no} 行目: 不正な source_in_frame です"
                        ))
                    })?);
                    let sp = parts[5].parse::<f64>().map_err(|_| {
                        TimelineError::InvalidSpec(format!("EDL {line_no} 行目: 不正な speed です"))
                    })?;
                    ev.speed_override = Some(validate_speed(sp, "SHITATEYA_CLIP speed")?);
                }
            } else if let Some(v) = c.strip_prefix("SHITATEYA_SPEED_RAMP:") {
                let mut segs = Vec::new();
                for token in v.trim().split(',') {
                    if token.trim().is_empty() {
                        continue;
                    }
                    let cols: Vec<&str> = token.split(':').collect();
                    if cols.len() != 3 {
                        return Err(TimelineError::InvalidSpec(format!(
                            "EDL {line_no} 行目: 不正な SHITATEYA_SPEED_RAMP 形式です"
                        )));
                    }
                    let start_ms = cols[0].parse::<u32>().map_err(|_| {
                        TimelineError::InvalidSpec("SpeedRamp start_ms が不正です".to_string())
                    })?;
                    let end_ms = cols[1].parse::<u32>().map_err(|_| {
                        TimelineError::InvalidSpec("SpeedRamp end_ms が不正です".to_string())
                    })?;
                    let speed = cols[2].parse::<f64>().map_err(|_| {
                        TimelineError::InvalidSpec("SpeedRamp speed が不正です".to_string())
                    })?;
                    let seg = SpeedRampSegment {
                        start_ms,
                        end_ms,
                        speed,
                    };
                    seg.validate()?;
                    segs.push(seg);
                }
                if let Some(ev) = events.last_mut() {
                    ev.speed_ramp = Some(segs);
                }
            } else if let Some(v) = c.strip_prefix("SHITATEYA_TRANSITION:") {
                let parts: Vec<&str> = v.trim().split('|').collect();
                if parts.len() != 2 {
                    return Err(TimelineError::InvalidSpec(format!(
                        "EDL {line_no} 行目: 不正な SHITATEYA_TRANSITION 形式です"
                    )));
                }
                let kind = parse_transition_kind(parts[0])?;
                let dur = parts[1].parse::<u32>().map_err(|_| {
                    TimelineError::InvalidSpec(format!(
                        "EDL {line_no} 行目: 不正なトランジション尺です"
                    ))
                })?;
                TransitionSpec {
                    kind,
                    duration_ms: dur,
                }
                .validate()?;
                if let Some(ev) = events.last_mut() {
                    ev.transition_override = Some((kind, dur));
                }
            } else if let Some(v) = c.strip_prefix("SHITATEYA_MARKER:") {
                has_shitateya_markers = true;
                let parts: Vec<&str> = v.trim().split('|').collect();
                if parts.len() != 7 {
                    return Err(TimelineError::InvalidSpec(format!(
                        "EDL {line_no} 行目: 不正な SHITATEYA_MARKER 形式です"
                    )));
                }
                let time_ms = parts[0].parse::<u32>().map_err(|_| {
                    TimelineError::InvalidSpec(format!(
                        "EDL {line_no} 行目: 不正なマーカー時刻です"
                    ))
                })?;
                let kind = parse_marker_kind(parts[1])?;
                let color_hex = unescape_meta_token(parts[2])?;
                let id = unescape_meta_token(parts[3])?;
                let label = unescape_meta_token(parts[4])?;
                let beat_in_bar = if parts[5].is_empty() {
                    None
                } else {
                    Some(parts[5].parse::<u8>().map_err(|_| {
                        TimelineError::InvalidSpec(format!(
                            "EDL {line_no} 行目: 不正な beat_in_bar です"
                        ))
                    })?)
                };
                let bar_number = if parts[6].is_empty() {
                    None
                } else {
                    Some(parts[6].parse::<u32>().map_err(|_| {
                        TimelineError::InvalidSpec(format!(
                            "EDL {line_no} 行目: 不正な bar_number です"
                        ))
                    })?)
                };
                let marker = TimelineMarker {
                    id,
                    time_ms,
                    label,
                    color_hex,
                    kind,
                    beat_in_bar,
                    bar_number,
                };
                marker.validate()?;
                if raw_markers.len() >= MAX_INTERCHANGE_MARKERS {
                    return Err(TimelineError::InvalidSpec(format!(
                        "マーカー数が上限 ({MAX_INTERCHANGE_MARKERS}) を超えています"
                    )));
                }
                raw_markers.push(marker);
            } else if let Some(v) = c.strip_prefix("LOC:") {
                let mut rest = v.trim_start();
                let tc_end = rest.find(char::is_whitespace).unwrap_or(rest.len());
                let tc = &rest[..tc_end];
                if tc.is_empty() {
                    return Err(TimelineError::InvalidSpec(format!(
                        "EDL {line_no} 行目: LOC タイムコードがありません"
                    )));
                }
                rest = rest[tc_end..].trim_start();
                let color_end = rest.find(char::is_whitespace).unwrap_or(rest.len());
                let color = if color_end == 0 {
                    "CYAN"
                } else {
                    &rest[..color_end]
                };
                let label = if color_end < rest.len() {
                    rest[color_end..].trim().to_string()
                } else {
                    String::new()
                };
                validate_field_text(&label, "LOC ラベル", true)?;
                loc_lines.push((tc.to_string(), color.to_string(), label));
            }
            continue;
        }

        // Standard CMX 3600 event line
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.is_empty() || !parts[0].bytes().all(|b| b.is_ascii_digit()) {
            return Err(TimelineError::InvalidSpec(format!(
                "EDL {line_no} 行目: 解析できない行です: '{line}'"
            )));
        }
        if parts.len() < 8 {
            return Err(TimelineError::InvalidSpec(format!(
                "EDL {line_no} 行目: イベント行の列数が不足しています"
            )));
        }
        let reel = parts[1];
        let channel = parts[2].to_ascii_uppercase();
        let edit_type = parts[3].to_ascii_uppercase();
        let (dissolve_frames, tc_idx) = match edit_type.as_str() {
            "C" => (None, 4usize),
            "D" | "W" => {
                if parts.len() < 9 {
                    return Err(TimelineError::InvalidSpec(format!(
                        "EDL {line_no} 行目: ディゾルブ長が不足しています"
                    )));
                }
                let d_frames = parts[4].parse::<u64>().map_err(|_| {
                    TimelineError::InvalidSpec(format!(
                        "EDL {line_no} 行目: 不正なディゾルブ長です: '{}'",
                        parts[4]
                    ))
                })?;
                if d_frames == 0 {
                    return Err(TimelineError::InvalidSpec(format!(
                        "EDL {line_no} 行目: ディゾルブ長は 1 フレーム以上必要です"
                    )));
                }
                (Some(d_frames), 5usize)
            }
            other => {
                return Err(TimelineError::InvalidSpec(format!(
                    "EDL {line_no} 行目: 未対応の編集種別です: '{other}'"
                )));
            }
        };
        if parts.len() < tc_idx + 4 {
            return Err(TimelineError::InvalidSpec(format!(
                "EDL {line_no} 行目: タイムコード列が不足しています"
            )));
        }
        // Standard CMX 3600 black A-side line preceding a fade-in dissolve
        if reel.eq_ignore_ascii_case("BL") && edit_type == "C" && dissolve_frames.is_none() {
            let src_in = parts[tc_idx];
            let src_out = parts[tc_idx + 1];
            let rec_in = parts[tc_idx + 2];
            let rec_out = parts[tc_idx + 3];
            if src_in == src_out && rec_in == rec_out {
                pending_bl_dissolve = true;
                continue;
            }
        }
        if events.len() >= MAX_INTERCHANGE_EVENTS {
            return Err(TimelineError::InvalidSpec(format!(
                "EDL イベント数が上限 ({MAX_INTERCHANGE_EVENTS}) を超えています"
            )));
        }
        let is_black_source = pending_bl_dissolve && edit_type == "D";
        pending_bl_dissolve = false;

        events.push(PendingEdlEvent {
            channel,
            edit_type,
            dissolve_frames,
            is_black_source,
            src_in_tc: parts[tc_idx].to_string(),
            src_out_tc: parts[tc_idx + 1].to_string(),
            rec_in_tc: parts[tc_idx + 2].to_string(),
            rec_out_tc: parts[tc_idx + 3].to_string(),
            clip_name: None,
            source_path: None,
            clip_id_override: None,
            track_id_override: None,
            start_frame_override: None,
            duration_frame_override: None,
            source_in_frame_override: None,
            speed_override: None,
            speed_ramp: None,
            m2_fps: None,
            transition_override: None,
        });
    }

    let rate = header_fps
        .or(options.fallback_fps)
        .unwrap_or(RationalFps::FPS_30);
    let drop_frame = options.drop_frame.or(header_fcm_df).unwrap_or(false);
    if let (Some(opt_df), Some(hdr_df)) = (options.drop_frame, header_fcm_df) {
        if opt_df != hdr_df {
            warnings
                .push("指定された drop_frame 設定で EDL ヘッダの FCM を上書きしました".to_string());
        }
    }
    let mode = resolve_display_mode(rate, drop_frame)?;
    let (seq_w, seq_h) = if width > 0 && height > 0 {
        (width, height)
    } else {
        header_size.unwrap_or((1920, 1080))
    };

    let mut sequence = TimelineSequence::default_studio_layout(
        target_project_id.to_string(),
        seq_w,
        seq_h,
        rate.nominal_int_fps(),
    );
    sequence.set_rational_fps(rate, mode == TimecodeDisplayMode::DropFrame)?;
    sequence.tracks.clear();

    // Pre-create declared tracks deterministically
    let mut track_indices: BTreeMap<String, usize> = BTreeMap::new();
    for (tid, tname, tkind) in declared_tracks {
        if !track_indices.contains_key(&tid) {
            track_indices.insert(tid.clone(), sequence.tracks.len());
            sequence.tracks.push(new_track_with(tid, tname, tkind));
        }
    }

    let mut transition_count = 0usize;
    let mut speed_modified_count = 0usize;
    let mut seen_clip_ids: BTreeSet<String> = BTreeSet::new();
    let mut audio_track_default_idx = 0usize;

    for (idx, ev) in events.into_iter().enumerate() {
        let src_in = parse_timecode_to_frame(&ev.src_in_tc, rate, mode)?;
        let src_out = parse_timecode_to_frame(&ev.src_out_tc, rate, mode)?;
        let rec_in = parse_timecode_to_frame(&ev.rec_in_tc, rate, mode)?;
        let rec_out = parse_timecode_to_frame(&ev.rec_out_tc, rate, mode)?;

        if rec_out <= rec_in {
            return Err(TimelineError::InvalidSpec(format!(
                "EDL イベント {:03}: rec_out ({}) は rec_in ({}) より後でなければなりません",
                idx + 1,
                ev.rec_out_tc,
                ev.rec_in_tc
            )));
        }
        if src_out <= src_in {
            return Err(TimelineError::InvalidSpec(format!(
                "EDL イベント {:03}: src_out ({}) は src_in ({}) より後でなければなりません",
                idx + 1,
                ev.src_out_tc,
                ev.src_in_tc
            )));
        }

        let start_frame = if let Some(sf) = ev.start_frame_override {
            sf
        } else {
            rec_in.checked_sub(start_frame_offset).ok_or_else(|| {
                TimelineError::InvalidSpec(format!(
                    "EDL イベント {:03}: rec_in が開始タイムコードより前（負時刻）です",
                    idx + 1
                ))
            })?
        };
        let duration_frames = ev.duration_frame_override.unwrap_or(rec_out - rec_in);
        let source_in_frame = ev.source_in_frame_override.unwrap_or(src_in);

        let is_audio = ev.channel.starts_with('A');
        let fallback_track_id = if is_audio {
            match ev.channel.as_str() {
                "A" | "A1" | "AA" => "a_ambient".to_string(),
                "A2" => "a_sfx".to_string(),
                other => other.to_ascii_lowercase(),
            }
        } else {
            ev.channel.to_ascii_lowercase()
        };
        let track_id = ev.track_id_override.unwrap_or(fallback_track_id);
        let track_idx = if let Some(&existing) = track_indices.get(&track_id) {
            existing
        } else {
            let kind = if is_audio {
                let k = if audio_track_default_idx == 0 {
                    TrackKind::AudioAmbient
                } else {
                    TrackKind::AudioSfx
                };
                audio_track_default_idx += 1;
                k
            } else {
                TrackKind::Video
            };
            let tname = if is_audio {
                format!("Audio {}", ev.channel)
            } else {
                format!("Video {}", ev.channel)
            };
            let new_idx = sequence.tracks.len();
            track_indices.insert(track_id.clone(), new_idx);
            sequence
                .tracks
                .push(new_track_with(track_id.clone(), tname, kind));
            new_idx
        };

        let clip_name = ev
            .clip_name
            .unwrap_or_else(|| format!("Clip {:03}", idx + 1));
        let source_path = ev.source_path.unwrap_or_else(|| format!("{clip_name}.mp4"));
        let raw_id = ev
            .clip_id_override
            .unwrap_or_else(|| format!("edl_clip_{:03}", idx + 1));
        if !seen_clip_ids.insert(raw_id.clone()) {
            return Err(TimelineError::InvalidSpec(format!(
                "EDL 内に重複するクリップ ID があります: '{raw_id}'"
            )));
        }

        let mut clip = make_default_clip(
            raw_id.clone(),
            clip_name,
            source_path,
            start_frame,
            duration_frames,
            source_in_frame,
            rate,
        )?;

        if let Some((kind, dur_ms)) = ev.transition_override {
            let tr = TransitionSpec {
                kind,
                duration_ms: dur_ms,
            };
            tr.validate()?;
            clip.transition_in = Some(tr);
            transition_count += 1;
        } else if let Some(d_frames) = ev.dissolve_frames {
            let kind = if ev.edit_type == "W" {
                TransitionKind::Slide
            } else if ev.is_black_source {
                TransitionKind::DipToBlack
            } else {
                TransitionKind::CrossDissolve
            };
            let dur_ms = rate.frame_to_time_ms(d_frames).max(1);
            let tr = TransitionSpec {
                kind,
                duration_ms: dur_ms,
            };
            tr.validate()?;
            clip.transition_in = Some(tr);
            transition_count += 1;
        }

        let effective_speed = if let Some(sp) = ev.speed_override {
            Some(validate_speed(sp, &clip.name)?)
        } else if let Some(m2_fps) = ev.m2_fps {
            // Divide by exact RationalFps::as_f64(), never nominal integer fps
            Some(validate_speed(m2_fps / rate.as_f64(), &clip.name)?)
        } else {
            None
        };

        if let Some(segs) = ev.speed_ramp {
            let ramp = SpeedRampSpec::new(raw_id.clone(), segs);
            ramp.validate()?;
            sequence.speed_ramps.push(ramp);
            speed_modified_count += 1;
        } else if let Some(speed) = effective_speed {
            if !is_unit_speed(speed) {
                clip.effects.push(speed_effect_for(&raw_id, speed));
                speed_modified_count += 1;
            }
        }

        sequence.tracks[track_idx].clips.push(clip);
    }

    // Resolve markers
    if has_shitateya_markers {
        let mut seen_marker_ids = BTreeSet::new();
        for mut m in raw_markers {
            if !seen_marker_ids.insert(m.id.clone()) {
                let mut n = 2usize;
                loop {
                    let cand = format!("{}_{n}", m.id);
                    if seen_marker_ids.insert(cand.clone()) {
                        m.id = cand;
                        break;
                    }
                    n += 1;
                }
            }
            sequence.markers.push(m);
        }
    } else if !loc_lines.is_empty() {
        let mut seen_marker_ids = BTreeSet::new();
        for (i, (tc, color, label)) in loc_lines.into_iter().enumerate() {
            let abs_frame = parse_timecode_to_frame(&tc, rate, mode)?;
            let rel_frame = abs_frame.checked_sub(start_frame_offset).ok_or_else(|| {
                TimelineError::InvalidSpec(format!(
                    "EDL LOC マーカー '{tc}' が開始タイムコードより前（負時刻）です"
                ))
            })?;
            let time_ms = rate.frame_to_time_ms(rel_frame);
            let mut id = format!("edl_loc_{:03}", i + 1);
            let mut n = 2usize;
            while !seen_marker_ids.insert(id.clone()) {
                id = format!("edl_loc_{:03}_{n}", i + 1);
                n += 1;
            }
            let marker = TimelineMarker::new(
                id,
                time_ms,
                label,
                edl_loc_color_to_hex(&color),
                TimelineMarkerKind::Manual,
            );
            marker.validate()?;
            sequence.markers.push(marker);
        }
    }

    for track in &mut sequence.tracks {
        track.sort_clips();
    }
    // Preserve EDL track declaration order (and video-before-audio order for undeclared channels)
    // without scrambling non-lexical track IDs such as v_main/v_bg or v1/v10.
    sequence.tracks.sort_by_key(|t| t.kind.is_audio());
    sequence
        .markers
        .sort_by(|a, b| a.time_ms.cmp(&b.time_ms).then_with(|| a.id.cmp(&b.id)));
    if sequence.tracks.is_empty() {
        warnings.push("取り込み対象のクリップ／トラックが 0 件でした".to_string());
    }

    let (video_track_count, audio_track_count) = count_tracks(&sequence, true);
    let clip_count: usize = sequence.tracks.iter().map(|t| t.clips.len()).sum();
    let marker_count = sequence.markers.len();

    Ok(InterchangeImportResult {
        sequence,
        summary: InterchangeSummary {
            format: TimelineInterchangeFormat::Edl,
            title: title.unwrap_or_else(|| target_project_id.to_string()),
            fps: rate,
            drop_frame: mode == TimecodeDisplayMode::DropFrame,
            video_track_count,
            audio_track_count,
            clip_count,
            marker_count,
            transition_count,
            speed_modified_count,
            warnings,
        },
    })
}

// ============================================================================
// FCPXML 1.11 書き出し
// ============================================================================

fn xml_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            other => out.push(other),
        }
    }
    out
}

fn format_reduced_rational_s(numer: u128, denom: u128) -> String {
    if numer == 0 {
        return "0s".to_string();
    }
    let g = gcd_u128(numer, denom);
    let n = numer / g;
    let d = denom / g;
    if d == 1 {
        format!("{n}s")
    } else {
        format!("{n}/{d}s")
    }
}

fn format_fcpxml_frames_s(frames: u64, rate: RationalFps) -> String {
    format_reduced_rational_s(
        u128::from(frames) * u128::from(rate.den),
        u128::from(rate.num),
    )
}

fn format_fcpxml_ms_s(ms: u32) -> String {
    format_reduced_rational_s(u128::from(ms), 1_000)
}

fn write_fcpxml_timemap(
    out: &mut String,
    indent: &str,
    item: &ExportableClip<'_>,
    rate: RationalFps,
) -> Result<(), TimelineError> {
    if let Some(ramp) = item.speed_ramp {
        let resolved = ramp.resolved_segments();
        if resolved.is_empty() {
            return Ok(());
        }
        out.push_str(&format!("{indent}<timeMap>\n"));
        let mut src_acc_num: u128 = 0;
        out.push_str(&format!(
            "{indent}  <timept time=\"0s\" value=\"0s\" interp=\"linear\"/>\n"
        ));
        for seg in &resolved {
            seg.validate()?;
            let dur_ms = seg.output_duration_ms();
            let delta_src = (f64::from(dur_ms) * 1_000.0 * seg.speed).round() as u128; // microseconds
            src_acc_num = src_acc_num.saturating_add(delta_src);
            out.push_str(&format!(
                "{indent}  <timept time=\"{}\" value=\"{}\" interp=\"linear\"/>\n",
                format_fcpxml_ms_s(seg.end_ms),
                format_reduced_rational_s(src_acc_num, 1_000_000)
            ));
        }
        out.push_str(&format!("{indent}</timeMap>\n"));
    } else if !is_unit_speed(item.speed) {
        let valid_speed = validate_speed(item.speed, "timeMap")?;
        let out_us_n = u128::from(item.duration_frames)
            .checked_mul(u128::from(rate.den))
            .and_then(|v| v.checked_mul(1_000_000))
            .ok_or_else(|| {
                TimelineError::InvalidSpec("timeMap 出力尺がオーバーフローしました".to_string())
            })?;
        let r_num = u128::from(rate.num);
        let out_us = (out_us_n / r_num) + u128::from((out_us_n % r_num) >= r_num.div_ceil(2));
        let src_us_f = (out_us as f64) * valid_speed;
        if !src_us_f.is_finite() || src_us_f > u128::MAX as f64 {
            return Err(TimelineError::InvalidSpec(
                "timeMap 素材尺がオーバーフローしました".to_string(),
            ));
        }
        let src_us = (src_us_f.round() as u128).max(1);
        let out_dur = format_reduced_rational_s(out_us, 1_000_000);
        let src_dur = format_reduced_rational_s(src_us, 1_000_000);
        out.push_str(&format!("{indent}<timeMap>\n"));
        out.push_str(&format!(
            "{indent}  <timept time=\"0s\" value=\"0s\" interp=\"linear\"/>\n"
        ));
        out.push_str(&format!(
            "{indent}  <timept time=\"{out_dur}\" value=\"{src_dur}\" interp=\"linear\"/>\n"
        ));
        out.push_str(&format!("{indent}</timeMap>\n"));
    }
    Ok(())
}

fn write_fcpxml_clip_note(item: &ExportableClip<'_>) -> String {
    format!(
        "shitateya_clip:{}|{}|{}|{}|{}|{}|{}",
        escape_meta_token(&item.clip.id),
        escape_meta_token(item.track_id),
        escape_meta_token(item.track_name),
        track_kind_key(item.track_kind),
        item.start_frame,
        item.duration_frames,
        item.source_in_frame
    )
}

fn write_fcpxml_marker(out: &mut String, indent: &str, marker: &TimelineMarker, rate: RationalFps) {
    let start_s = format_fcpxml_ms_s(marker.time_ms);
    let dur_s = format_fcpxml_frames_s(1, rate);
    let note = format!(
        "shitateya_marker:{}|{}|{}|{}|{}|{}",
        marker.time_ms,
        marker_kind_key(marker.kind),
        escape_meta_token(&marker.color_hex),
        escape_meta_token(&marker.id),
        marker.beat_in_bar.map_or(String::new(), |v| v.to_string()),
        marker.bar_number.map_or(String::new(), |v| v.to_string())
    );
    out.push_str(&format!(
        "{indent}<marker start=\"{start_s}\" duration=\"{dur_s}\" value=\"{}\" note=\"{}\"/>\n",
        xml_escape(&marker.label),
        xml_escape(&note)
    ));
}

/// `TimelineSequence` を FCPXML 1.11 形式（`<!DOCTYPE>` なし）へ決定的に書き出す。
pub fn export_timeline_to_fcpxml(
    sequence: &TimelineSequence,
    options: &InterchangeExportOptions,
) -> Result<InterchangeExportResult, TimelineError> {
    let rate = sequence.rational_fps();
    let mode = resolve_display_mode(rate, sequence.drop_frame_timecode)?;
    let title = options
        .title
        .as_deref()
        .unwrap_or(&sequence.project_id)
        .to_string();
    validate_field_text(&title, "FCPXML タイトル", false)?;

    let mut warnings = Vec::new();
    let items = collect_exportable_clips(sequence, options, &mut warnings)?;
    let markers = validate_export_markers(sequence, options)?;

    // Build deduplicated asset table
    let mut asset_ids: BTreeMap<String, String> = BTreeMap::new();
    let mut asset_meta: Vec<(String, String, String, bool, bool)> = Vec::new();
    for item in &items {
        let src_uri = source_path_to_fcpxml_src(&item.clip.source_path)?;
        if let Some(entry) = asset_meta.iter_mut().find(|(_, _, u, _, _)| u == &src_uri) {
            asset_ids.insert(item.clip.source_path.clone(), entry.0.clone());
            if item.track_is_audio {
                entry.4 = true;
            } else {
                entry.3 = true;
            }
        } else {
            let aid = format!("r{}", asset_meta.len() + 2);
            asset_ids.insert(item.clip.source_path.clone(), aid.clone());
            asset_meta.push((
                aid,
                item.clip.name.clone(),
                src_uri,
                !item.track_is_audio,
                item.track_is_audio,
            ));
        }
    }

    let mut primary_clips: Vec<&ExportableClip<'_>> = Vec::new();
    let mut connected_clips: Vec<&ExportableClip<'_>> = Vec::new();
    for item in &items {
        if !item.track_is_audio && item.track_order == 0 {
            primary_clips.push(item);
        } else {
            connected_clips.push(item);
        }
    }
    primary_clips.sort_by(|a, b| {
        a.start_frame
            .cmp(&b.start_frame)
            .then_with(|| a.clip.id.cmp(&b.clip.id))
    });
    let max_end_frame = items
        .iter()
        .map(|i| i.start_frame.saturating_add(i.duration_frames))
        .max()
        .unwrap_or(0);
    let total_marker_end_frame = markers
        .iter()
        .map(|m| rate.time_ms_to_frame(m.time_ms).saturating_add(1))
        .max()
        .unwrap_or(0);
    let seq_end_frame = max_end_frame.max(total_marker_end_frame);

    let mut transition_count = 0usize;
    let mut speed_modified_count = 0usize;

    let mut out = String::new();
    out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    out.push_str(&format!(
        "<fcpxml version=\"{SUPPORTED_FCPXML_VERSION}\">\n"
    ));
    out.push_str("  <resources>\n");
    out.push_str(&format!(
        "    <format id=\"r1\" name=\"{}\" frameDuration=\"{}\" width=\"{}\" height=\"{}\"/>\n",
        xml_escape(&format_fcpxml_format_name(sequence.height, rate)),
        format_reduced_rational_s(u128::from(rate.den), u128::from(rate.num)),
        sequence.width,
        sequence.height
    ));
    for (aid, name, src_uri, has_video, has_audio) in &asset_meta {
        out.push_str(&format!(
            "    <asset id=\"{aid}\" name=\"{}\" src=\"{}\" hasVideo=\"{}\" hasAudio=\"{}\" format=\"r1\"/>\n",
            xml_escape(name),
            xml_escape(src_uri),
            if *has_video { "1" } else { "0" },
            if *has_audio { "1" } else { "0" }
        ));
    }
    out.push_str("  </resources>\n");
    out.push_str("  <library>\n");
    out.push_str(&format!("    <event name=\"{}\">\n", xml_escape(&title)));
    out.push_str(&format!(
        "      <project name=\"{}\">\n",
        xml_escape(&title)
    ));
    out.push_str(&format!(
        "        <sequence format=\"r1\" duration=\"{}\" tcStart=\"{}\" tcFormat=\"{}\">\n",
        format_fcpxml_frames_s(seq_end_frame, rate),
        format_fcpxml_frames_s(options.start_timecode_frame, rate),
        if mode == TimecodeDisplayMode::DropFrame {
            "DF"
        } else {
            "NDF"
        }
    ));
    out.push_str("          <spine>\n");

    let mut attached_connected = false;
    let mut attached_markers = false;
    let mut cursor_frame = 0u64;

    // Emit gaps + primary V1 clips; attach connected clips and markers to the first spine element
    for item in &primary_clips {
        if item.start_frame > cursor_frame {
            let gap_dur = item.start_frame - cursor_frame;
            let gap_offset = options.start_timecode_frame.saturating_add(cursor_frame);
            if !attached_connected && !connected_clips.is_empty()
                || !attached_markers && !markers.is_empty()
            {
                out.push_str(&format!(
                    "            <gap name=\"Gap\" offset=\"{}\" duration=\"{}\" start=\"0s\">\n",
                    format_fcpxml_frames_s(gap_offset, rate),
                    format_fcpxml_frames_s(gap_dur, rate)
                ));
                if !attached_connected {
                    for c in &connected_clips {
                        write_connected_clip(
                            &mut out,
                            "              ",
                            c,
                            &asset_ids,
                            rate,
                            0,
                            cursor_frame,
                            &mut transition_count,
                            &mut speed_modified_count,
                        )?;
                    }
                    attached_connected = true;
                }
                if !attached_markers {
                    for m in &markers {
                        write_fcpxml_marker(&mut out, "              ", m, rate);
                    }
                    attached_markers = true;
                }
                out.push_str("            </gap>\n");
            } else {
                out.push_str(&format!(
                    "            <gap name=\"Gap\" offset=\"{}\" duration=\"{}\" start=\"0s\"/>\n",
                    format_fcpxml_frames_s(gap_offset, rate),
                    format_fcpxml_frames_s(gap_dur, rate)
                ));
            }
            cursor_frame = item.start_frame;
        }

        if let Some(ref tr) = item.clip.transition_in {
            transition_count += 1;
            let tr_frames = rate.duration_ms_to_frame_count(tr.duration_ms);
            let tr_offset = options
                .start_timecode_frame
                .saturating_add(item.start_frame);
            out.push_str(&format!(
                "            <transition name=\"{}\" offset=\"{}\" duration=\"{}\">\n",
                xml_escape(transition_display_name(tr.kind)),
                format_fcpxml_frames_s(tr_offset, rate),
                format_fcpxml_frames_s(tr_frames, rate)
            ));
            out.push_str(&format!(
                "              <note>shitateya_transition:{}|{}</note>\n",
                transition_kind_key(tr.kind),
                tr.duration_ms
            ));
            out.push_str("            </transition>\n");
        }

        let aid = &asset_ids[&item.clip.source_path];
        let clip_offset = options
            .start_timecode_frame
            .saturating_add(item.start_frame);
        let needs_children = item.speed_ramp.is_some()
            || !is_unit_speed(item.speed)
            || !attached_connected && !connected_clips.is_empty()
            || !attached_markers && !markers.is_empty();
        if !is_unit_speed(item.speed) || item.speed_ramp.is_some() {
            speed_modified_count += 1;
        }
        let role = format!("{}.{}", track_kind_key(item.track_kind), item.track_id);
        let note = write_fcpxml_clip_note(item);
        let head = format!(
            "            <asset-clip ref=\"{aid}\" name=\"{}\" offset=\"{}\" start=\"{}\" duration=\"{}\" role=\"{}\"",
            xml_escape(&item.clip.name),
            format_fcpxml_frames_s(clip_offset, rate),
            format_fcpxml_frames_s(item.source_in_frame, rate),
            format_fcpxml_frames_s(item.duration_frames, rate),
            xml_escape(&role)
        );
        if needs_children {
            out.push_str(&format!("{head}>\n"));
            out.push_str(&format!(
                "              <note>{}</note>\n",
                xml_escape(&note)
            ));
            write_fcpxml_timemap(&mut out, "              ", item, rate)?;
            if !attached_connected {
                for c in &connected_clips {
                    write_connected_clip(
                        &mut out,
                        "              ",
                        c,
                        &asset_ids,
                        rate,
                        item.source_in_frame,
                        item.start_frame,
                        &mut transition_count,
                        &mut speed_modified_count,
                    )?;
                }
                attached_connected = true;
            }
            if !attached_markers {
                for m in &markers {
                    write_fcpxml_marker(&mut out, "              ", m, rate);
                }
                attached_markers = true;
            }
            out.push_str("            </asset-clip>\n");
        } else {
            out.push_str(&format!("{head}>\n"));
            out.push_str(&format!(
                "              <note>{}</note>\n",
                xml_escape(&note)
            ));
            out.push_str("            </asset-clip>\n");
        }
        cursor_frame = cursor_frame.max(item.start_frame.saturating_add(item.duration_frames));
    }

    // If no primary V1 clips exist, anchor connected clips and markers on a spine <gap>
    if !attached_connected && !connected_clips.is_empty()
        || !attached_markers && !markers.is_empty()
    {
        let gap_dur = seq_end_frame.max(1);
        out.push_str(&format!(
            "            <gap name=\"Gap\" offset=\"{}\" duration=\"{}\" start=\"0s\">\n",
            format_fcpxml_frames_s(options.start_timecode_frame, rate),
            format_fcpxml_frames_s(gap_dur, rate)
        ));
        if !attached_connected {
            for c in &connected_clips {
                write_connected_clip(
                    &mut out,
                    "              ",
                    c,
                    &asset_ids,
                    rate,
                    0,
                    0,
                    &mut transition_count,
                    &mut speed_modified_count,
                )?;
            }
        }
        if !attached_markers {
            for m in &markers {
                write_fcpxml_marker(&mut out, "              ", m, rate);
            }
        }
        out.push_str("            </gap>\n");
    }

    out.push_str("          </spine>\n");
    out.push_str("        </sequence>\n");
    out.push_str("      </project>\n");
    out.push_str("    </event>\n");
    out.push_str("  </library>\n");
    out.push_str("</fcpxml>\n");

    let (video_track_count, audio_track_count) = count_tracks(sequence, options.include_audio);
    Ok(InterchangeExportResult {
        content: out,
        summary: InterchangeSummary {
            format: TimelineInterchangeFormat::Fcpxml,
            title,
            fps: rate,
            drop_frame: mode == TimecodeDisplayMode::DropFrame,
            video_track_count,
            audio_track_count,
            clip_count: items.len(),
            marker_count: markers.len(),
            transition_count,
            speed_modified_count,
            warnings,
        },
    })
}

#[allow(clippy::too_many_arguments)]
fn write_connected_clip(
    out: &mut String,
    indent: &str,
    item: &ExportableClip<'_>,
    asset_ids: &BTreeMap<String, String>,
    rate: RationalFps,
    anchor_start_frame: u64,
    anchor_abs_start_frame: u64,
    transition_count: &mut usize,
    speed_modified_count: &mut usize,
) -> Result<(), TimelineError> {
    let lane: i64 = if item.track_is_audio {
        -(item.track_order as i64 + 1)
    } else {
        item.track_order as i64
    };
    let aid = &asset_ids[&item.clip.source_path];
    // FCPXML rule: child offset = anchor.start + (child_abs_start - anchor_abs_start)
    let rel_num = i128::from(anchor_start_frame) + i128::from(item.start_frame)
        - i128::from(anchor_abs_start_frame);
    let offset_s = if rel_num >= 0 {
        format_fcpxml_frames_s(rel_num as u64, rate)
    } else {
        format!("-{}", format_fcpxml_frames_s((-rel_num) as u64, rate))
    };
    let role = format!("{}.{}", track_kind_key(item.track_kind), item.track_id);
    let mut note = write_fcpxml_clip_note(item);
    if let Some(ref tr) = item.clip.transition_in {
        *transition_count += 1;
        note.push_str(&format!(
            ";tr:{}|{}",
            transition_kind_key(tr.kind),
            tr.duration_ms
        ));
    }
    if !is_unit_speed(item.speed) || item.speed_ramp.is_some() {
        *speed_modified_count += 1;
    }
    out.push_str(&format!(
        "{indent}<asset-clip ref=\"{aid}\" lane=\"{lane}\" name=\"{}\" offset=\"{offset_s}\" start=\"{}\" duration=\"{}\" role=\"{}\">\n",
        xml_escape(&item.clip.name),
        format_fcpxml_frames_s(item.source_in_frame, rate),
        format_fcpxml_frames_s(item.duration_frames, rate),
        xml_escape(&role)
    ));
    out.push_str(&format!("{indent}  <note>{}</note>\n", xml_escape(&note)));
    write_fcpxml_timemap(out, &format!("{indent}  "), item, rate)?;
    out.push_str(&format!("{indent}</asset-clip>\n"));
    Ok(())
}

// ============================================================================
// 純粋 Rust 厳格 XML パーサー（DTD/ENTITY 拒否・深さ/ノード/属性数上限）
// ============================================================================

#[derive(Debug, Clone)]
struct XmlElement {
    name: String,
    attrs: Vec<(String, String)>,
    children: Vec<XmlElement>,
    text: String,
}

impl XmlElement {
    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }

    fn first_child(&self, name: &str) -> Option<&XmlElement> {
        self.children.iter().find(|c| c.name == name)
    }

    fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a XmlElement> {
        self.children.iter().filter(move |c| c.name == name)
    }
}

struct XmlParser<'a> {
    src: &'a str,
    pos: usize,
    node_count: usize,
}

impl<'a> XmlParser<'a> {
    fn new(src: &'a str) -> Self {
        Self {
            src,
            pos: 0,
            node_count: 0,
        }
    }

    fn rest(&self) -> &'a str {
        &self.src[self.pos..]
    }

    fn skip_ws(&mut self) {
        while let Some(ch) = self.rest().chars().next() {
            if ch.is_ascii_whitespace() {
                self.pos += ch.len_utf8();
            } else {
                break;
            }
        }
    }

    fn skip_prolog_misc(&mut self) -> Result<(), TimelineError> {
        loop {
            self.skip_ws();
            if self.rest().starts_with("<!--") {
                self.consume_comment()?;
            } else if self.rest().starts_with("<?") {
                let end = self.rest().find("?>").ok_or_else(|| {
                    TimelineError::InvalidSpec("XML 宣言/処理命令が閉じられていません".to_string())
                })?;
                self.pos += end + 2;
            } else if self.rest().starts_with("<!") {
                return Err(TimelineError::InvalidSpec(
                    "セキュリティ上の理由で DTD / ENTITY / 宣言構文を含む XML は拒否されます"
                        .to_string(),
                ));
            } else {
                break;
            }
        }
        Ok(())
    }

    fn consume_comment(&mut self) -> Result<(), TimelineError> {
        let rest = self.rest();
        if !rest.starts_with("<!--") || rest.len() < 7 {
            return Err(TimelineError::InvalidSpec(
                "XML コメントが閉じられていません".to_string(),
            ));
        }
        let end = rest[4..].find("-->").ok_or_else(|| {
            TimelineError::InvalidSpec("XML コメントが閉じられていません".to_string())
        })?;
        self.pos += 4 + end + 3;
        Ok(())
    }

    fn parse_document(&mut self) -> Result<XmlElement, TimelineError> {
        self.skip_prolog_misc()?;
        if !self.rest().starts_with('<') {
            return Err(TimelineError::InvalidSpec(
                "XML ルート要素が見つかりません".to_string(),
            ));
        }
        let root = self.parse_element(1)?;
        self.skip_prolog_misc()?;
        if !self.rest().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "XML ルート要素の後ろに余分なデータがあります".to_string(),
            ));
        }
        Ok(root)
    }

    fn parse_name(&mut self) -> Result<String, TimelineError> {
        let start = self.pos;
        for (idx, ch) in self.rest().char_indices() {
            let valid = if idx == 0 {
                ch.is_ascii_alphabetic() || ch == '_' || ch == ':'
            } else {
                ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.' | ':')
            };
            if !valid {
                break;
            }
            self.pos = start + idx + ch.len_utf8();
        }
        if self.pos == start {
            return Err(TimelineError::InvalidSpec(
                "XML タグ名または属性名が不正です".to_string(),
            ));
        }
        Ok(self.src[start..self.pos].to_string())
    }

    fn parse_attr_value(&mut self) -> Result<String, TimelineError> {
        let quote = self.rest().chars().next().ok_or_else(|| {
            TimelineError::InvalidSpec("XML 属性値が開始されていません".to_string())
        })?;
        if quote != '"' && quote != '\'' {
            return Err(TimelineError::InvalidSpec(
                "XML 属性値は引用符で囲む必要があります".to_string(),
            ));
        }
        self.pos += 1;
        let mut out = String::new();
        while let Some(ch) = self.rest().chars().next() {
            if ch == quote {
                self.pos += 1;
                validate_field_text(&out, "XML 属性値", true)?;
                return Ok(out);
            }
            if ch == '&' {
                out.push(self.parse_entity()?);
            } else if ch == '<' {
                return Err(TimelineError::InvalidSpec(
                    "XML 属性値内にエスケープされていない '<' は使用できません".to_string(),
                ));
            } else {
                if is_forbidden_text_char(ch) {
                    return Err(TimelineError::InvalidSpec(
                        "XML 属性値内に制御文字は使用できません".to_string(),
                    ));
                }
                out.push(ch);
                self.pos += ch.len_utf8();
            }
            if out.chars().count() > MAX_INTERCHANGE_TEXT_CHARS {
                return Err(TimelineError::InvalidSpec(format!(
                    "XML 属性値が上限 ({MAX_INTERCHANGE_TEXT_CHARS} 文字) を超えています"
                )));
            }
        }
        Err(TimelineError::InvalidSpec(
            "XML 属性値が閉じられていません".to_string(),
        ))
    }

    fn parse_entity(&mut self) -> Result<char, TimelineError> {
        debug_assert!(self.rest().starts_with('&'));
        self.pos += 1;
        let end = self.rest().find(';').ok_or_else(|| {
            TimelineError::InvalidSpec("XML 実体参照が ';' で閉じられていません".to_string())
        })?;
        let body = &self.rest()[..end];
        self.pos += end + 1;
        match body {
            "amp" => Ok('&'),
            "lt" => Ok('<'),
            "gt" => Ok('>'),
            "quot" => Ok('"'),
            "apos" => Ok('\''),
            num if num.starts_with('#') => {
                let code = if let Some(hex) =
                    num.strip_prefix("#x").or_else(|| num.strip_prefix("#X"))
                {
                    u32::from_str_radix(hex, 16)
                } else {
                    num[1..].parse::<u32>()
                }
                .map_err(|_| {
                    TimelineError::InvalidSpec(format!("不正な XML 数値実体参照です: '&{body};'"))
                })?;
                if code == 0 {
                    return Err(TimelineError::InvalidSpec(
                        "XML 数値実体参照 U+0000 は禁止されています".to_string(),
                    ));
                }
                let ch = char::from_u32(code).ok_or_else(|| {
                    TimelineError::InvalidSpec(format!(
                        "不正な Unicode コードポイントです: '&{body};'"
                    ))
                })?;
                if is_forbidden_text_char(ch) {
                    return Err(TimelineError::InvalidSpec(format!(
                        "XML 数値実体参照に制御文字/不可視文字は使用できません: '&{body};'"
                    )));
                }
                Ok(ch)
            }
            other => Err(TimelineError::InvalidSpec(format!(
                "未定義または禁止された XML 実体参照です: '&{other};'"
            ))),
        }
    }

    fn parse_element(&mut self, depth: usize) -> Result<XmlElement, TimelineError> {
        if depth > MAX_XML_DEPTH {
            return Err(TimelineError::InvalidSpec(format!(
                "XML ネスト深さが上限 ({MAX_XML_DEPTH}) を超えています"
            )));
        }
        self.node_count += 1;
        if self.node_count > MAX_XML_NODES {
            return Err(TimelineError::InvalidSpec(format!(
                "XML ノード総数が上限 ({MAX_XML_NODES}) を超えています"
            )));
        }
        if !self.rest().starts_with('<') {
            return Err(TimelineError::InvalidSpec(
                "XML 要素開始 '<' が必要です".to_string(),
            ));
        }
        if self.rest().starts_with("<!") {
            return Err(TimelineError::InvalidSpec(
                "セキュリティ上の理由で DTD / ENTITY / 宣言構文を含む XML は拒否されます"
                    .to_string(),
            ));
        }
        self.pos += 1;
        let name = self.parse_name()?;
        let mut attrs = Vec::new();
        let mut attr_names = BTreeSet::new();
        loop {
            self.skip_ws();
            if self.rest().starts_with("/>") {
                self.pos += 2;
                return Ok(XmlElement {
                    name,
                    attrs,
                    children: Vec::new(),
                    text: String::new(),
                });
            }
            if self.rest().starts_with('>') {
                self.pos += 1;
                break;
            }
            if attrs.len() >= MAX_XML_ATTRS_PER_ELEMENT {
                return Err(TimelineError::InvalidSpec(format!(
                    "XML 要素 '<{name}>' の属性数が上限 ({MAX_XML_ATTRS_PER_ELEMENT}) を超えています"
                )));
            }
            let attr_name = self.parse_name()?;
            if !attr_names.insert(attr_name.clone()) {
                return Err(TimelineError::InvalidSpec(format!(
                    "XML 要素 '<{name}>' に重複属性 '{attr_name}' があります"
                )));
            }
            self.skip_ws();
            if !self.rest().starts_with('=') {
                return Err(TimelineError::InvalidSpec(format!(
                    "XML 属性 '{attr_name}' の後ろに '=' が必要です"
                )));
            }
            self.pos += 1;
            self.skip_ws();
            let attr_val = self.parse_attr_value()?;
            attrs.push((attr_name, attr_val));
        }

        let mut children = Vec::new();
        let mut text = String::new();
        let mut text_chars = 0usize;
        let mut pending_text = String::new();
        let mut pending_chars = 0usize;
        let mut pending_has_non_ws = false;
        while !self.rest().is_empty() {
            if self.rest().starts_with("</") {
                if pending_has_non_ws {
                    if text_chars + pending_chars > MAX_INTERCHANGE_TEXT_CHARS {
                        return Err(TimelineError::InvalidSpec(format!(
                            "XML テキスト長が上限 ({MAX_INTERCHANGE_TEXT_CHARS} 文字) を超えています"
                        )));
                    }
                    text.push_str(&pending_text);
                }
                self.pos += 2;
                let close_name = self.parse_name()?;
                self.skip_ws();
                if !self.rest().starts_with('>') {
                    return Err(TimelineError::InvalidSpec(format!(
                        "XML 閉じタグ '</{close_name}' に '>' がありません"
                    )));
                }
                self.pos += 1;
                if close_name != name {
                    return Err(TimelineError::InvalidSpec(format!(
                        "XML タグが不一致です: '<{name}>' に対して '</{close_name}>'"
                    )));
                }
                return Ok(XmlElement {
                    name,
                    attrs,
                    children,
                    text,
                });
            } else if self.rest().starts_with("<!--") {
                if pending_has_non_ws {
                    if text_chars + pending_chars > MAX_INTERCHANGE_TEXT_CHARS {
                        return Err(TimelineError::InvalidSpec(format!(
                            "XML テキスト長が上限 ({MAX_INTERCHANGE_TEXT_CHARS} 文字) を超えています"
                        )));
                    }
                    text.push_str(&pending_text);
                    text_chars += pending_chars;
                }
                pending_text.clear();
                pending_chars = 0;
                pending_has_non_ws = false;
                self.consume_comment()?;
            } else if self.rest().starts_with("<!") {
                return Err(TimelineError::InvalidSpec(
                    "セキュリティ上の理由で DTD / ENTITY / 宣言構文を含む XML は拒否されます"
                        .to_string(),
                ));
            } else if self.rest().starts_with('<') {
                // Drop whitespace-only inter-element formatting text so large FCPXML files
                // don't exhaust MAX_INTERCHANGE_TEXT_CHARS on indentation alone.
                if pending_has_non_ws {
                    if text_chars + pending_chars > MAX_INTERCHANGE_TEXT_CHARS {
                        return Err(TimelineError::InvalidSpec(format!(
                            "XML テキスト長が上限 ({MAX_INTERCHANGE_TEXT_CHARS} 文字) を超えています"
                        )));
                    }
                    text.push_str(&pending_text);
                    text_chars += pending_chars;
                }
                pending_text.clear();
                pending_chars = 0;
                pending_has_non_ws = false;
                children.push(self.parse_element(depth + 1)?);
            } else {
                let ch = self.rest().chars().next().unwrap();
                let emitted = if ch == '&' {
                    self.parse_entity()?
                } else {
                    if ch.is_control() && !matches!(ch, '\t' | '\r' | '\n') {
                        return Err(TimelineError::InvalidSpec(
                            "XML テキスト内に禁止された制御文字があります".to_string(),
                        ));
                    }
                    self.pos += ch.len_utf8();
                    ch
                };
                if !emitted.is_ascii_whitespace() {
                    pending_has_non_ws = true;
                }
                if pending_has_non_ws || !pending_text.is_empty() {
                    pending_text.push(emitted);
                    pending_chars += 1;
                    if pending_has_non_ws && text_chars + pending_chars > MAX_INTERCHANGE_TEXT_CHARS
                    {
                        return Err(TimelineError::InvalidSpec(format!(
                            "XML テキスト長が上限 ({MAX_INTERCHANGE_TEXT_CHARS} 文字) を超えています"
                        )));
                    }
                }
            }
        }
        Err(TimelineError::InvalidSpec(format!(
            "XML 要素 '<{name}>' が閉じられていません"
        )))
    }
}

// ============================================================================
// FCPXML 時刻文字列の厳密有理数パース
// ============================================================================

/// 符号付き有理数（秒）`num / den`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct RationalSec {
    num: i128,
    den: u128,
}

impl RationalSec {
    fn from_pair(num: i128, den: u128) -> Result<Self, TimelineError> {
        if den == 0 {
            return Err(TimelineError::InvalidSpec(
                "FCPXML の時刻分母が 0 です（ゼロ除算防御）".to_string(),
            ));
        }
        if num == 0 {
            return Ok(Self { num: 0, den: 1 });
        }
        let neg = num < 0;
        let g = gcd_u128(num.unsigned_abs(), den);
        let abs_num = num.unsigned_abs() / g;
        let red_den = den / g;
        let signed_num = if neg {
            if abs_num == (i128::MAX as u128) + 1 {
                i128::MIN
            } else {
                let pos = i128::try_from(abs_num).map_err(|_| {
                    TimelineError::InvalidSpec(
                        "FCPXML 時刻分子がオーバーフローしました".to_string(),
                    )
                })?;
                pos.checked_neg().ok_or_else(|| {
                    TimelineError::InvalidSpec(
                        "FCPXML 時刻分子がオーバーフローしました".to_string(),
                    )
                })?
            }
        } else {
            i128::try_from(abs_num).map_err(|_| {
                TimelineError::InvalidSpec("FCPXML 時刻分子がオーバーフローしました".to_string())
            })?
        };
        Ok(Self {
            num: signed_num,
            den: red_den,
        })
    }

    fn add(self, other: Self) -> Result<Self, TimelineError> {
        let g = gcd_u128(self.den, other.den);
        let lhs_scale = i128::try_from(other.den / g).map_err(|_| {
            TimelineError::InvalidSpec("FCPXML 時刻加算の係数がオーバーフローしました".to_string())
        })?;
        let rhs_scale = i128::try_from(self.den / g).map_err(|_| {
            TimelineError::InvalidSpec("FCPXML 時刻加算の係数がオーバーフローしました".to_string())
        })?;
        let n1 = self.num.checked_mul(lhs_scale).ok_or_else(|| {
            TimelineError::InvalidSpec("FCPXML 時刻加算がオーバーフローしました".to_string())
        })?;
        let n2 = other.num.checked_mul(rhs_scale).ok_or_else(|| {
            TimelineError::InvalidSpec("FCPXML 時刻加算がオーバーフローしました".to_string())
        })?;
        let num = n1.checked_add(n2).ok_or_else(|| {
            TimelineError::InvalidSpec("FCPXML 時刻加算がオーバーフローしました".to_string())
        })?;
        let den = (self.den / g).checked_mul(other.den).ok_or_else(|| {
            TimelineError::InvalidSpec("FCPXML 時刻分母がオーバーフローしました".to_string())
        })?;
        Self::from_pair(num, den)
    }

    fn sub(self, other: Self) -> Result<Self, TimelineError> {
        let neg_num = other.num.checked_neg().ok_or_else(|| {
            TimelineError::InvalidSpec("FCPXML 時刻減算がオーバーフローしました".to_string())
        })?;
        self.add(Self {
            num: neg_num,
            den: other.den,
        })
    }

    fn to_frames_non_neg(self, rate: RationalFps, label: &str) -> Result<u64, TimelineError> {
        if self.num < 0 {
            return Err(TimelineError::InvalidSpec(format!(
                "{label} が負の時刻になっています"
            )));
        }
        let n = (self.num as u128)
            .checked_mul(u128::from(rate.num))
            .ok_or_else(|| {
                TimelineError::InvalidSpec(format!(
                    "{label} のフレーム換算がオーバーフローしました"
                ))
            })?;
        let d = self.den.checked_mul(u128::from(rate.den)).ok_or_else(|| {
            TimelineError::InvalidSpec(format!(
                "{label} のフレーム換算分母がオーバーフローしました"
            ))
        })?;
        let frames = (n / d) + u128::from((n % d) >= d.div_ceil(2));
        u64::try_from(frames).map_err(|_| {
            TimelineError::InvalidSpec(format!("{label} のフレーム番号が u64 範囲を超えています"))
        })
    }

    fn to_ms_non_neg(self, label: &str) -> Result<u32, TimelineError> {
        if self.num < 0 {
            return Err(TimelineError::InvalidSpec(format!(
                "{label} が負の時刻になっています"
            )));
        }
        let n = (self.num as u128).checked_mul(1_000).ok_or_else(|| {
            TimelineError::InvalidSpec(format!("{label} のミリ秒換算がオーバーフローしました"))
        })?;
        let ms = (n / self.den) + u128::from((n % self.den) >= self.den.div_ceil(2));
        u32::try_from(ms).map_err(|_| {
            TimelineError::InvalidSpec(format!("{label} のミリ秒が u32 範囲を超えています"))
        })
    }

    fn as_f64(self) -> f64 {
        (self.num as f64) / (self.den as f64)
    }
}

fn parse_fcpxml_time(raw: &str, label: &str) -> Result<RationalSec, TimelineError> {
    let trimmed = raw.trim();
    let body = trimmed.strip_suffix('s').ok_or_else(|| {
        TimelineError::InvalidSpec(format!("{label} は末尾に 's' が必要です: '{trimmed}'"))
    })?;
    if let Some((n_str, d_str)) = body.split_once('/') {
        let num = n_str.trim().parse::<i128>().map_err(|_| {
            TimelineError::InvalidSpec(format!("{label} の分子が不正です: '{trimmed}'"))
        })?;
        let den = d_str.trim().parse::<u128>().map_err(|_| {
            TimelineError::InvalidSpec(format!("{label} の分母が不正です: '{trimmed}'"))
        })?;
        RationalSec::from_pair(num, den)
    } else if let Some((int_s, frac_s)) = body.split_once('.') {
        let neg = int_s.starts_with('-');
        let int_clean = int_s
            .strip_prefix('-')
            .or_else(|| int_s.strip_prefix('+'))
            .unwrap_or(int_s);
        if frac_s.is_empty() || !frac_s.bytes().all(|b| b.is_ascii_digit()) {
            return Err(TimelineError::InvalidSpec(format!(
                "{label} の小数部が不正です: '{trimmed}'"
            )));
        }
        let frac_trunc = if frac_s.len() > 12 {
            &frac_s[..12]
        } else {
            frac_s
        };
        let scale = 10u128.pow(frac_trunc.len() as u32);
        let int_part = if int_clean.is_empty() {
            0u128
        } else {
            int_clean.parse::<u128>().map_err(|_| {
                TimelineError::InvalidSpec(format!("{label} の整数部が不正です: '{trimmed}'"))
            })?
        };
        let frac_part = frac_trunc.parse::<u128>().map_err(|_| {
            TimelineError::InvalidSpec(format!("{label} の小数部が不正です: '{trimmed}'"))
        })?;
        let abs_num = int_part
            .checked_mul(scale)
            .and_then(|v| v.checked_add(frac_part))
            .ok_or_else(|| {
                TimelineError::InvalidSpec(format!("{label} がオーバーフローしました"))
            })?;
        let signed = i128::try_from(abs_num)
            .map_err(|_| TimelineError::InvalidSpec(format!("{label} がオーバーフローしました")))?;
        RationalSec::from_pair(if neg { -signed } else { signed }, scale)
    } else {
        let num = body.parse::<i128>().map_err(|_| {
            TimelineError::InvalidSpec(format!("{label} の整数秒が不正です: '{trimmed}'"))
        })?;
        RationalSec::from_pair(num, 1)
    }
}

fn parse_fcpxml_timemap(
    el: &XmlElement,
    clip_name: &str,
) -> Result<(Option<f64>, Option<Vec<SpeedRampSegment>>), TimelineError> {
    let mut pts: Vec<(RationalSec, RationalSec)> = Vec::new();
    for pt in el.children_named("timept") {
        let t_raw = pt.attr("time").ok_or_else(|| {
            TimelineError::InvalidSpec(format!(
                "クリップ '{clip_name}' の timept に time がありません"
            ))
        })?;
        let v_raw = pt.attr("value").ok_or_else(|| {
            TimelineError::InvalidSpec(format!(
                "クリップ '{clip_name}' の timept に value がありません"
            ))
        })?;
        let t = parse_fcpxml_time(t_raw, "timept/@time")?;
        let v = parse_fcpxml_time(v_raw, "timept/@value")?;
        if t.num < 0 || v.num < 0 {
            return Err(TimelineError::InvalidSpec(format!(
                "クリップ '{clip_name}' の timept に負の時刻は使用できません"
            )));
        }
        pts.push((t, v));
    }
    if pts.is_empty() {
        return Ok((None, None));
    }
    if pts.len() < 2 {
        return Err(TimelineError::InvalidSpec(format!(
            "クリップ '{clip_name}' の timeMap には 2 点以上の timept が必要です"
        )));
    }
    let mut segs = Vec::with_capacity(pts.len() - 1);
    for w in pts.windows(2) {
        let dt = w[1].0.sub(w[0].0)?;
        let dv = w[1].1.sub(w[0].1)?;
        if dt.num <= 0 {
            return Err(TimelineError::InvalidSpec(format!(
                "クリップ '{clip_name}' の timeMap timept time が単調増加ではありません"
            )));
        }
        if dv.num <= 0 {
            return Err(TimelineError::InvalidSpec(format!(
                "クリップ '{clip_name}' の timeMap value が単調増加ではありません（逆再生・停止非対応）"
            )));
        }
        let speed = validate_speed(dv.as_f64() / dt.as_f64(), clip_name)?;
        let start_ms = w[0].0.to_ms_non_neg("timept/@time")?;
        let end_ms = w[1].0.to_ms_non_neg("timept/@time")?;
        if end_ms <= start_ms {
            return Err(TimelineError::InvalidSpec(format!(
                "クリップ '{clip_name}' の SpeedRamp 区間尺が 0 です"
            )));
        }
        segs.push(SpeedRampSegment {
            start_ms,
            end_ms,
            speed,
        });
    }
    if segs.len() == 1 {
        Ok((Some(segs[0].speed), None))
    } else {
        Ok((None, Some(segs)))
    }
}

// ============================================================================
// FCPXML 1.11 読み込み
// ============================================================================

#[derive(Debug)]
struct FcpxmlParsedAsset {
    name: String,
    source_path: String,
    has_video: bool,
    has_audio: bool,
}

#[derive(Debug)]
struct FcpxmlNoteMeta {
    clip_id: String,
    track_id: String,
    track_name: String,
    track_kind: TrackKind,
    start_frame: u64,
    duration_frames: u64,
    source_in_frame: u64,
    transition: Option<(TransitionKind, u32)>,
}

fn parse_fcpxml_clip_note(raw: &str) -> Result<Option<FcpxmlNoteMeta>, TimelineError> {
    let trimmed = raw.trim();
    let Some(body) = trimmed.strip_prefix("shitateya_clip:") else {
        return Ok(None);
    };
    let (main_part, tr_part) = if let Some((m, t)) = body.split_once(";tr:") {
        (m, Some(t))
    } else {
        (body, None)
    };
    let cols: Vec<&str> = main_part.split('|').collect();
    if cols.len() != 7 {
        return Err(TimelineError::InvalidSpec(
            "FCPXML の shitateya_clip note 形式が不正です".to_string(),
        ));
    }
    let clip_id = unescape_meta_token(cols[0])?;
    let track_id = unescape_meta_token(cols[1])?;
    let track_name = unescape_meta_token(cols[2])?;
    validate_field_text(&clip_id, "クリップ ID", false)?;
    validate_field_text(&track_id, "トラック ID", false)?;
    validate_field_text(&track_name, "トラック名", false)?;
    let track_kind = parse_track_kind(cols[3])?;
    let start_frame = cols[4].parse::<u64>().map_err(|_| {
        TimelineError::InvalidSpec("FCPXML note start_frame が不正です".to_string())
    })?;
    let duration_frames = cols[5].parse::<u64>().map_err(|_| {
        TimelineError::InvalidSpec("FCPXML note duration_frames が不正です".to_string())
    })?;
    let source_in_frame = cols[6].parse::<u64>().map_err(|_| {
        TimelineError::InvalidSpec("FCPXML note source_in_frame が不正です".to_string())
    })?;
    let transition = if let Some(tp) = tr_part {
        let (k_s, d_s) = tp.split_once('|').ok_or_else(|| {
            TimelineError::InvalidSpec("FCPXML note トランジション形式が不正です".to_string())
        })?;
        let kind = parse_transition_kind(k_s)?;
        let dur = d_s.parse::<u32>().map_err(|_| {
            TimelineError::InvalidSpec("FCPXML note トランジション尺が不正です".to_string())
        })?;
        TransitionSpec {
            kind,
            duration_ms: dur,
        }
        .validate()?;
        Some((kind, dur))
    } else {
        None
    };
    Ok(Some(FcpxmlNoteMeta {
        clip_id,
        track_id,
        track_name,
        track_kind,
        start_frame,
        duration_frames,
        source_in_frame,
        transition,
    }))
}

fn parse_fcpxml_marker_el(
    el: &XmlElement,
    rate: RationalFps,
    idx: usize,
) -> Result<TimelineMarker, TimelineError> {
    let start_raw = el.attr("start").ok_or_else(|| {
        TimelineError::InvalidSpec("FCPXML marker に start 属性がありません".to_string())
    })?;
    let start_sec = parse_fcpxml_time(start_raw, "marker/@start")?;
    let label = el.attr("value").unwrap_or("").to_string();
    validate_field_text(&label, "FCPXML marker/@value", true)?;

    if let Some(note_raw) = el.attr("note") {
        if let Some(body) = note_raw.trim().strip_prefix("shitateya_marker:") {
            let cols: Vec<&str> = body.split('|').collect();
            if cols.len() != 6 {
                return Err(TimelineError::InvalidSpec(
                    "FCPXML の shitateya_marker note 形式が不正です".to_string(),
                ));
            }
            let time_ms = cols[0].parse::<u32>().map_err(|_| {
                TimelineError::InvalidSpec("FCPXML marker time_ms が不正です".to_string())
            })?;
            let kind = parse_marker_kind(cols[1])?;
            let color_hex = unescape_meta_token(cols[2])?;
            let id = unescape_meta_token(cols[3])?;
            let beat_in_bar = if cols[4].is_empty() {
                None
            } else {
                Some(cols[4].parse::<u8>().map_err(|_| {
                    TimelineError::InvalidSpec("FCPXML marker beat_in_bar が不正です".to_string())
                })?)
            };
            let bar_number = if cols[5].is_empty() {
                None
            } else {
                Some(cols[5].parse::<u32>().map_err(|_| {
                    TimelineError::InvalidSpec("FCPXML marker bar_number が不正です".to_string())
                })?)
            };
            let marker = TimelineMarker {
                id,
                time_ms,
                label,
                color_hex,
                kind,
                beat_in_bar,
                bar_number,
            };
            marker.validate()?;
            return Ok(marker);
        }
    }

    let time_ms = rate.frame_to_time_ms(start_sec.to_frames_non_neg(rate, "marker/@start")?);
    let marker = TimelineMarker::new(
        format!("fcpxml_marker_{:03}", idx + 1),
        time_ms,
        label,
        DEFAULT_MARKER_COLOR_HEX,
        TimelineMarkerKind::Manual,
    );
    marker.validate()?;
    Ok(marker)
}

/// FCPXML 1.11 テキストを検証・解析して `TimelineSequence` を構築する。
pub fn import_fcpxml_to_timeline(
    xml: &str,
    target_project_id: &str,
    width: u32,
    height: u32,
    options: &InterchangeImportOptions,
) -> Result<InterchangeImportResult, TimelineError> {
    validate_raw_document(xml, "FCPXML")?;
    if xml.trim().is_empty() {
        return Err(TimelineError::InvalidSpec(
            "FCPXML テキストが空です".to_string(),
        ));
    }
    let mut parser = XmlParser::new(xml);
    let root = parser.parse_document()?;
    if root.name != "fcpxml" {
        return Err(TimelineError::InvalidSpec(format!(
            "ルート要素が <fcpxml> ではありません: '<{}>'",
            root.name
        )));
    }
    let version = root.attr("version").ok_or_else(|| {
        TimelineError::InvalidSpec("<fcpxml> に version 属性がありません".to_string())
    })?;
    if version != SUPPORTED_FCPXML_VERSION {
        return Err(TimelineError::InvalidSpec(format!(
            "未対応の FCPXML バージョンです: '{version}'（{SUPPORTED_FCPXML_VERSION} のみ対応）"
        )));
    }

    let resources = root.first_child("resources").ok_or_else(|| {
        TimelineError::InvalidSpec("<resources> 要素が見つかりません".to_string())
    })?;
    let mut formats: BTreeMap<String, (RationalFps, u32, u32)> = BTreeMap::new();
    let mut assets: BTreeMap<String, FcpxmlParsedAsset> = BTreeMap::new();
    let mut seen_res_ids = BTreeSet::new();

    // Two-pass resource parsing so <asset format="r1"> declared before <format id="r1"> is accepted.
    for res in &resources.children {
        let rid = res.attr("id").ok_or_else(|| {
            TimelineError::InvalidSpec(format!(
                "<resources>/<{} > に id 属性がありません",
                res.name
            ))
        })?;
        validate_field_text(rid, "resource id", false)?;
        if !seen_res_ids.insert(rid.to_string()) {
            return Err(TimelineError::InvalidSpec(format!(
                "<resources> 内に重複 id '{rid}' があります"
            )));
        }
        if res.name == "format" {
            let fd_raw = res.attr("frameDuration").ok_or_else(|| {
                TimelineError::InvalidSpec(format!(
                    "<format id='{rid}'> に frameDuration がありません"
                ))
            })?;
            let fd = parse_fcpxml_time(fd_raw, "format/@frameDuration")?;
            if fd.num <= 0 {
                return Err(TimelineError::InvalidSpec(format!(
                    "<format id='{rid}'> の frameDuration は正の値でなければなりません"
                )));
            }
            let fps_num = u32::try_from(fd.den).map_err(|_| {
                TimelineError::InvalidSpec("frameDuration 分母が u32 範囲外です".to_string())
            })?;
            let fps_den = u32::try_from(fd.num as u128).map_err(|_| {
                TimelineError::InvalidSpec("frameDuration 分子が u32 範囲外です".to_string())
            })?;
            let rate = RationalFps::new(fps_num, fps_den)?;
            let w = res
                .attr("width")
                .and_then(|s| s.parse::<u32>().ok())
                .filter(|&v| v > 0)
                .unwrap_or(1920);
            let h = res
                .attr("height")
                .and_then(|s| s.parse::<u32>().ok())
                .filter(|&v| v > 0)
                .unwrap_or(1080);
            formats.insert(rid.to_string(), (rate, w, h));
        }
    }
    for res in &resources.children {
        if res.name != "asset" {
            continue;
        }
        let rid = res.attr("id").expect("validated in pass 1");
        let name = res.attr("name").unwrap_or(rid).to_string();
        validate_field_text(&name, "asset/@name", false)?;
        let src = if let Some(s) = res.attr("src") {
            fcpxml_src_to_source_path(s)?
        } else if let Some(rep) = res.first_child("media-rep") {
            let s = rep.attr("src").ok_or_else(|| {
                TimelineError::InvalidSpec(format!(
                    "<asset id='{rid}'>/media-rep に src がありません"
                ))
            })?;
            fcpxml_src_to_source_path(s)?
        } else {
            return Err(TimelineError::InvalidSpec(format!(
                "<asset id='{rid}'> に src 属性がありません"
            )));
        };
        if let Some(fref) = res.attr("format") {
            if !formats.contains_key(fref) {
                return Err(TimelineError::InvalidSpec(format!(
                    "<asset id='{rid}'> が未定義の format '{fref}' を参照しています"
                )));
            }
        }
        let has_video = res.attr("hasVideo").unwrap_or("1") != "0";
        let has_audio = res.attr("hasAudio").unwrap_or("0") != "0";
        assets.insert(
            rid.to_string(),
            FcpxmlParsedAsset {
                name,
                source_path: src,
                has_video,
                has_audio,
            },
        );
    }

    let library = root
        .first_child("library")
        .ok_or_else(|| TimelineError::InvalidSpec("<library> 要素が見つかりません".to_string()))?;
    let event = library
        .first_child("event")
        .ok_or_else(|| TimelineError::InvalidSpec("<event> 要素が見つかりません".to_string()))?;
    let project = event
        .first_child("project")
        .ok_or_else(|| TimelineError::InvalidSpec("<project> 要素が見つかりません".to_string()))?;
    let project_title = project
        .attr("name")
        .or_else(|| event.attr("name"))
        .unwrap_or(target_project_id)
        .to_string();
    let seq_el = project
        .first_child("sequence")
        .ok_or_else(|| TimelineError::InvalidSpec("<sequence> 要素が見つかりません".to_string()))?;
    let fmt_ref = seq_el.attr("format").ok_or_else(|| {
        TimelineError::InvalidSpec("<sequence> に format 属性がありません".to_string())
    })?;
    let &(fmt_rate, fmt_w, fmt_h) = formats.get(fmt_ref).ok_or_else(|| {
        TimelineError::InvalidSpec(format!(
            "<sequence> が未定義の format '{fmt_ref}' を参照しています"
        ))
    })?;
    // Authoritative <format frameDuration> must never be overridden by fallback_fps.
    let rate = fmt_rate;
    let tc_format_df = match seq_el.attr("tcFormat") {
        Some("DF") => true,
        Some("NDF") | None => false,
        Some(other) => {
            return Err(TimelineError::InvalidSpec(format!(
                "不正な tcFormat です: '{other}'"
            )));
        }
    };
    let drop_frame = options.drop_frame.unwrap_or(tc_format_df);
    let mode = resolve_display_mode(rate, drop_frame)?;
    let tc_start_sec = match seq_el.attr("tcStart") {
        Some(s) => parse_fcpxml_time(s, "sequence/@tcStart")?,
        None => RationalSec { num: 0, den: 1 },
    };
    let _seq_tc_start_frame = tc_start_sec.to_frames_non_neg(rate, "sequence/@tcStart")?;
    let (seq_w, seq_h) = if width > 0 && height > 0 {
        (width, height)
    } else {
        (fmt_w, fmt_h)
    };

    let spine = seq_el
        .first_child("spine")
        .ok_or_else(|| TimelineError::InvalidSpec("<spine> 要素が見つかりません".to_string()))?;

    let mut sequence = TimelineSequence::default_studio_layout(
        target_project_id.to_string(),
        seq_w,
        seq_h,
        rate.nominal_int_fps(),
    );
    sequence.set_rational_fps(rate, mode == TimecodeDisplayMode::DropFrame)?;
    sequence.tracks.clear();

    let mut track_indices: BTreeMap<String, (usize, i64)> = BTreeMap::new();
    let mut seen_clip_ids: BTreeSet<String> = BTreeSet::new();
    let mut seen_marker_ids: BTreeSet<String> = BTreeSet::new();
    let mut pending_transition: Option<(TransitionKind, u32)> = None;
    let mut clip_counter = 0usize;
    let mut marker_counter = 0usize;
    let mut transition_count = 0usize;
    let mut speed_modified_count = 0usize;
    let mut cursor_sec = tc_start_sec;
    let mut warnings = Vec::new();

    for m in spine.children_named("marker") {
        if sequence.markers.len() >= MAX_INTERCHANGE_MARKERS {
            return Err(TimelineError::InvalidSpec(format!(
                "マーカー数が上限 ({MAX_INTERCHANGE_MARKERS}) を超えています"
            )));
        }
        let mut marker = parse_fcpxml_marker_el(m, rate, marker_counter)?;
        marker_counter += 1;
        push_unique_marker(&mut sequence.markers, &mut seen_marker_ids, &mut marker);
    }

    for node in &spine.children {
        match node.name.as_str() {
            "transition" => {
                let tr_note = node
                    .first_child("note")
                    .map(|n| n.text.trim())
                    .and_then(|t| t.strip_prefix("shitateya_transition:"));
                if let Some(body) = tr_note {
                    let (k_s, d_s) = body.split_once('|').ok_or_else(|| {
                        TimelineError::InvalidSpec(
                            "FCPXML <transition> note 形式が不正です".to_string(),
                        )
                    })?;
                    let kind = parse_transition_kind(k_s)?;
                    let dur_ms = d_s.parse::<u32>().map_err(|_| {
                        TimelineError::InvalidSpec(
                            "FCPXML <transition> note 尺が不正です".to_string(),
                        )
                    })?;
                    TransitionSpec {
                        kind,
                        duration_ms: dur_ms,
                    }
                    .validate()?;
                    pending_transition = Some((kind, dur_ms));
                } else {
                    let kind = parse_transition_kind(node.attr("name").unwrap_or("Cross Dissolve"))
                        .unwrap_or(TransitionKind::CrossDissolve);
                    let dur_raw = node.attr("duration").ok_or_else(|| {
                        TimelineError::InvalidSpec(
                            "FCPXML <transition> に duration がありません".to_string(),
                        )
                    })?;
                    let dur_ms = parse_fcpxml_time(dur_raw, "transition/@duration")?
                        .to_ms_non_neg("transition/@duration")?;
                    if dur_ms == 0 || dur_ms > MAX_TRANSITION_DURATION_MS {
                        return Err(TimelineError::InvalidSpec(format!(
                            "トランジション尺 ({dur_ms}ms) は 1..={MAX_TRANSITION_DURATION_MS}ms の範囲でなければなりません"
                        )));
                    }
                    pending_transition = Some((kind, dur_ms));
                }
            }
            "gap" => {
                let offset_sec = match node.attr("offset") {
                    Some(s) => parse_fcpxml_time(s, "gap/@offset")?,
                    None => cursor_sec,
                };
                let start_sec = match node.attr("start") {
                    Some(s) => parse_fcpxml_time(s, "gap/@start")?,
                    None => RationalSec { num: 0, den: 1 },
                };
                let dur_raw = node.attr("duration").ok_or_else(|| {
                    TimelineError::InvalidSpec("<gap> に duration 属性がありません".to_string())
                })?;
                let dur_sec = parse_fcpxml_time(dur_raw, "gap/@duration")?;
                if dur_sec.num <= 0 {
                    return Err(TimelineError::InvalidSpec(
                        "<gap> の duration は正の値でなければなりません".to_string(),
                    ));
                }
                let anchor_abs_sec = offset_sec.sub(tc_start_sec)?;
                if anchor_abs_sec.num < 0 {
                    return Err(TimelineError::InvalidSpec(
                        "<gap> の配置時刻が負の値です".to_string(),
                    ));
                }
                import_fcpxml_children(
                    node,
                    start_sec,
                    anchor_abs_sec,
                    &assets,
                    rate,
                    &mut sequence,
                    &mut track_indices,
                    &mut seen_clip_ids,
                    &mut seen_marker_ids,
                    &mut clip_counter,
                    &mut marker_counter,
                    &mut transition_count,
                    &mut speed_modified_count,
                )?;
                cursor_sec = offset_sec.add(dur_sec)?;
            }
            "asset-clip" => {
                if clip_counter >= MAX_INTERCHANGE_EVENTS {
                    return Err(TimelineError::InvalidSpec(format!(
                        "クリップ数が上限 ({MAX_INTERCHANGE_EVENTS}) を超えています"
                    )));
                }
                let offset_sec = match node.attr("offset") {
                    Some(s) => parse_fcpxml_time(s, "asset-clip/@offset")?,
                    None => cursor_sec,
                };
                let abs_start_sec = offset_sec.sub(tc_start_sec)?;
                if abs_start_sec.num < 0 {
                    return Err(TimelineError::InvalidSpec(
                        "<asset-clip> の配置時刻が負の値です".to_string(),
                    ));
                }
                let clip_start_attr = match node.attr("start") {
                    Some(s) => parse_fcpxml_time(s, "asset-clip/@start")?,
                    None => RationalSec { num: 0, den: 1 },
                };
                if clip_start_attr.num < 0 {
                    return Err(TimelineError::InvalidSpec(
                        "<asset-clip> の start 属性が負の値です".to_string(),
                    ));
                }
                let dur_raw = node.attr("duration").ok_or_else(|| {
                    TimelineError::InvalidSpec(
                        "<asset-clip> に duration 属性がありません".to_string(),
                    )
                })?;
                let dur_sec = parse_fcpxml_time(dur_raw, "asset-clip/@duration")?;
                if dur_sec.num <= 0 {
                    return Err(TimelineError::InvalidSpec(
                        "<asset-clip> の duration は正の値でなければなりません".to_string(),
                    ));
                }

                let tr = pending_transition.take();
                import_single_fcpxml_clip(
                    node,
                    abs_start_sec,
                    clip_start_attr,
                    dur_sec,
                    0,
                    tr,
                    &assets,
                    rate,
                    &mut sequence,
                    &mut track_indices,
                    &mut seen_clip_ids,
                    &mut clip_counter,
                    &mut transition_count,
                    &mut speed_modified_count,
                )?;
                import_fcpxml_children(
                    node,
                    clip_start_attr,
                    abs_start_sec,
                    &assets,
                    rate,
                    &mut sequence,
                    &mut track_indices,
                    &mut seen_clip_ids,
                    &mut seen_marker_ids,
                    &mut clip_counter,
                    &mut marker_counter,
                    &mut transition_count,
                    &mut speed_modified_count,
                )?;
                cursor_sec = offset_sec.add(dur_sec)?;
            }
            _ => {}
        }
    }

    for track in &mut sequence.tracks {
        track.sort_clips();
    }
    // Preserve FCPXML lane order: video tracks ascending (0, +1, +2...), then audio tracks descending (-1, -2...).
    sequence.tracks.sort_by_key(|t| {
        let lane = track_indices.get(&t.id).map_or(0, |&(_, l)| l);
        if t.kind.is_audio() {
            (1u8, lane.unsigned_abs())
        } else {
            (0u8, lane.unsigned_abs())
        }
    });
    sequence
        .markers
        .sort_by(|a, b| a.time_ms.cmp(&b.time_ms).then_with(|| a.id.cmp(&b.id)));
    if sequence.tracks.is_empty() {
        warnings.push("取り込み対象のクリップ／トラックが 0 件でした".to_string());
    }

    let (video_track_count, audio_track_count) = count_tracks(&sequence, true);
    let clip_count: usize = sequence.tracks.iter().map(|t| t.clips.len()).sum();
    let marker_count = sequence.markers.len();

    Ok(InterchangeImportResult {
        sequence,
        summary: InterchangeSummary {
            format: TimelineInterchangeFormat::Fcpxml,
            title: project_title,
            fps: rate,
            drop_frame: mode == TimecodeDisplayMode::DropFrame,
            video_track_count,
            audio_track_count,
            clip_count,
            marker_count,
            transition_count,
            speed_modified_count,
            warnings,
        },
    })
}

#[allow(clippy::too_many_arguments)]
fn import_fcpxml_children(
    parent: &XmlElement,
    parent_start_sec: RationalSec,
    parent_abs_start_sec: RationalSec,
    assets: &BTreeMap<String, FcpxmlParsedAsset>,
    rate: RationalFps,
    sequence: &mut TimelineSequence,
    track_indices: &mut BTreeMap<String, (usize, i64)>,
    seen_clip_ids: &mut BTreeSet<String>,
    seen_marker_ids: &mut BTreeSet<String>,
    clip_counter: &mut usize,
    marker_counter: &mut usize,
    transition_count: &mut usize,
    speed_modified_count: &mut usize,
) -> Result<(), TimelineError> {
    for child in &parent.children {
        match child.name.as_str() {
            "marker" => {
                if sequence.markers.len() >= MAX_INTERCHANGE_MARKERS {
                    return Err(TimelineError::InvalidSpec(format!(
                        "マーカー数が上限 ({MAX_INTERCHANGE_MARKERS}) を超えています"
                    )));
                }
                let mut marker = parse_fcpxml_marker_el(child, rate, *marker_counter)?;
                *marker_counter += 1;
                push_unique_marker(&mut sequence.markers, seen_marker_ids, &mut marker);
            }
            "asset-clip" => {
                if *clip_counter >= MAX_INTERCHANGE_EVENTS {
                    return Err(TimelineError::InvalidSpec(format!(
                        "クリップ数が上限 ({MAX_INTERCHANGE_EVENTS}) を超えています"
                    )));
                }
                let lane = child
                    .attr("lane")
                    .map(|s| {
                        s.parse::<i64>().map_err(|_| {
                            TimelineError::InvalidSpec(format!("不正な lane 属性です: '{s}'"))
                        })
                    })
                    .transpose()?
                    .unwrap_or(0);
                let child_offset = match child.attr("offset") {
                    Some(s) => parse_fcpxml_time(s, "connected asset-clip/@offset")?,
                    None => parent_start_sec,
                };
                // FCPXML 1.11 rule: abs_start = parent_abs_start + (child_offset - parent_start)
                let delta_from_parent = child_offset.sub(parent_start_sec)?;
                let child_abs_start = parent_abs_start_sec.add(delta_from_parent)?;
                if child_abs_start.num < 0 {
                    return Err(TimelineError::InvalidSpec(format!(
                        "connected clip '{}' の計算された開始時刻が負です（親 start 相対 offset の不整合）",
                        child.attr("name").unwrap_or("(unnamed)")
                    )));
                }
                let child_start_attr = match child.attr("start") {
                    Some(s) => parse_fcpxml_time(s, "connected asset-clip/@start")?,
                    None => RationalSec { num: 0, den: 1 },
                };
                if child_start_attr.num < 0 {
                    return Err(TimelineError::InvalidSpec(
                        "connected asset-clip の start 属性が負の値です".to_string(),
                    ));
                }
                let dur_raw = child.attr("duration").ok_or_else(|| {
                    TimelineError::InvalidSpec(
                        "connected asset-clip に duration 属性がありません".to_string(),
                    )
                })?;
                let dur_sec = parse_fcpxml_time(dur_raw, "connected asset-clip/@duration")?;
                if dur_sec.num <= 0 {
                    return Err(TimelineError::InvalidSpec(
                        "connected asset-clip の duration は正の値でなければなりません".to_string(),
                    ));
                }
                import_single_fcpxml_clip(
                    child,
                    child_abs_start,
                    child_start_attr,
                    dur_sec,
                    lane,
                    None,
                    assets,
                    rate,
                    sequence,
                    track_indices,
                    seen_clip_ids,
                    clip_counter,
                    transition_count,
                    speed_modified_count,
                )?;
            }
            _ => {}
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn import_single_fcpxml_clip(
    node: &XmlElement,
    abs_start_sec: RationalSec,
    clip_start_attr: RationalSec,
    dur_sec: RationalSec,
    lane: i64,
    incoming_transition: Option<(TransitionKind, u32)>,
    assets: &BTreeMap<String, FcpxmlParsedAsset>,
    rate: RationalFps,
    sequence: &mut TimelineSequence,
    track_indices: &mut BTreeMap<String, (usize, i64)>,
    seen_clip_ids: &mut BTreeSet<String>,
    clip_counter: &mut usize,
    transition_count: &mut usize,
    speed_modified_count: &mut usize,
) -> Result<(), TimelineError> {
    let asset_ref = node.attr("ref").ok_or_else(|| {
        TimelineError::InvalidSpec("<asset-clip> に ref 属性がありません".to_string())
    })?;
    let asset = assets.get(asset_ref).ok_or_else(|| {
        TimelineError::InvalidSpec(format!(
            "<asset-clip> が未定義の asset '{asset_ref}' を参照しています"
        ))
    })?;
    let note_meta = node
        .first_child("note")
        .map(|n| parse_fcpxml_clip_note(&n.text))
        .transpose()?
        .flatten();

    *clip_counter += 1;
    let idx = *clip_counter;

    let clip_name = node.attr("name").unwrap_or(&asset.name).to_string();
    validate_field_text(&clip_name, "クリップ名", false)?;

    let (
        track_id,
        track_name,
        track_kind,
        clip_id,
        start_frame,
        duration_frames,
        source_in_frame,
        note_tr,
    ) = if let Some(meta) = note_meta {
        (
            meta.track_id,
            meta.track_name,
            meta.track_kind,
            meta.clip_id,
            meta.start_frame,
            meta.duration_frames,
            meta.source_in_frame,
            meta.transition,
        )
    } else {
        let role = node.attr("role").unwrap_or("");
        let is_audio = lane < 0 || (!asset.has_video && asset.has_audio);
        let kind = if let Some((prefix, _)) = role.split_once('.') {
            parse_track_kind(prefix).unwrap_or(if is_audio {
                if lane == -1 {
                    TrackKind::AudioAmbient
                } else {
                    TrackKind::AudioSfx
                }
            } else {
                TrackKind::Video
            })
        } else if is_audio {
            if lane == -1 {
                TrackKind::AudioAmbient
            } else {
                TrackKind::AudioSfx
            }
        } else {
            TrackKind::Video
        };
        let tid = if let Some((_, id_part)) = role.split_once('.') {
            if !id_part.trim().is_empty() {
                id_part.to_string()
            } else if is_audio {
                format!("a{}", lane.unsigned_abs().max(1))
            } else {
                format!("v{}", lane.max(0) + 1)
            }
        } else if is_audio {
            if lane == -1 {
                "a_ambient".to_string()
            } else if lane == -2 {
                "a_sfx".to_string()
            } else {
                format!("a{}", lane.unsigned_abs().max(1))
            }
        } else {
            format!("v{}", lane.max(0) + 1)
        };
        let tname = if is_audio {
            format!("Audio {}", lane.unsigned_abs().max(1))
        } else {
            format!("Video {}", lane.max(0) + 1)
        };
        let sf = abs_start_sec.to_frames_non_neg(rate, "asset-clip/@offset")?;
        let df = dur_sec.to_frames_non_neg(rate, "asset-clip/@duration")?;
        let sif = clip_start_attr.to_frames_non_neg(rate, "asset-clip/@start")?;
        (
            tid,
            tname,
            kind,
            format!("fcpxml_clip_{idx:03}"),
            sf,
            df,
            sif,
            None,
        )
    };

    if !seen_clip_ids.insert(clip_id.clone()) {
        return Err(TimelineError::InvalidSpec(format!(
            "FCPXML 内に重複するクリップ ID があります: '{clip_id}'"
        )));
    }

    let mut clip = make_default_clip(
        clip_id.clone(),
        clip_name.clone(),
        asset.source_path.clone(),
        start_frame,
        duration_frames,
        source_in_frame,
        rate,
    )?;

    if let Some((kind, dur_ms)) = incoming_transition.or(note_tr) {
        let tr = TransitionSpec {
            kind,
            duration_ms: dur_ms,
        };
        tr.validate()?;
        clip.transition_in = Some(tr);
        *transition_count += 1;
    }

    if let Some(tm_el) = node.first_child("timeMap") {
        let (const_speed, ramp_segs) = parse_fcpxml_timemap(tm_el, &clip_name)?;
        if let Some(segs) = ramp_segs {
            let ramp = SpeedRampSpec::new(clip_id.clone(), segs);
            ramp.validate()?;
            sequence.speed_ramps.push(ramp);
            *speed_modified_count += 1;
        } else if let Some(speed) = const_speed {
            if !is_unit_speed(speed) {
                clip.effects.push(speed_effect_for(&clip_id, speed));
                *speed_modified_count += 1;
            }
        }
    }

    let t_idx = if let Some(&(existing, _)) = track_indices.get(&track_id) {
        existing
    } else {
        let i = sequence.tracks.len();
        track_indices.insert(track_id.clone(), (i, lane));
        sequence
            .tracks
            .push(new_track_with(track_id, track_name, track_kind));
        i
    };
    sequence.tracks[t_idx].clips.push(clip);
    Ok(())
}

fn push_unique_marker(
    markers: &mut Vec<TimelineMarker>,
    seen: &mut BTreeSet<String>,
    marker: &mut TimelineMarker,
) {
    if !seen.insert(marker.id.clone()) {
        let mut n = 2usize;
        loop {
            let cand = format!("{}_{n}", marker.id);
            if seen.insert(cand.clone()) {
                marker.id = cand;
                break;
            }
            n += 1;
        }
    }
    markers.push(marker.clone());
}

// ============================================================================
// フォーマット非依存の追記マージ（replace_existing: false）
// ============================================================================

/// 取り込んだ `incoming` を `target` へ非破壊追記する。
/// - fps / DF 不一致時はエラー拒否（黙って混在・変換しない）。
/// - クリップ ID 衝突時は新 ID へ付替し、同一バッチ内の `speed_ramps`・
///   `styled_transitions`・`audio_split_edits` の `clip_id` 参照も追従付替する。
pub fn merge_interchange_sequence(
    target: &mut TimelineSequence,
    incoming: InterchangeImportResult,
) -> Result<InterchangeSummary, TimelineError> {
    let target_rate = target.rational_fps();
    let incoming_rate = incoming.sequence.rational_fps();
    if target_rate != incoming_rate {
        return Err(TimelineError::InvalidSpec(format!(
            "追記先のフレームレート ({}) と取り込みデータ ({}) が一致しません（全置換には replace_existing: true を指定してください）",
            target_rate.display_label(),
            incoming_rate.display_label()
        )));
    }
    if target.drop_frame_timecode != incoming.sequence.drop_frame_timecode {
        return Err(TimelineError::InvalidSpec(
            "追記先のドロップフレーム設定と取り込みデータが一致しません（全置換には replace_existing: true を指定してください）"
                .to_string(),
        ));
    }

    // Pre-validate track kind compatibility before mutating `target` so errors are atomic.
    for inc_track in &incoming.sequence.tracks {
        if let Some(existing) = target.tracks.iter().find(|t| t.id == inc_track.id) {
            if existing.kind != inc_track.kind {
                return Err(TimelineError::InvalidSpec(format!(
                    "トラック ID '{}' の種別が既存タイムラインと一致しません",
                    inc_track.id
                )));
            }
        }
    }

    let mut used_clip_ids: BTreeSet<String> = target
        .tracks
        .iter()
        .flat_map(|t| t.clips.iter().map(|c| c.id.clone()))
        .collect();
    let mut remapped_clip_ids: BTreeMap<String, String> = BTreeMap::new();

    for inc_track in incoming.sequence.tracks {
        let dest_idx = if let Some(pos) = target.tracks.iter().position(|t| t.id == inc_track.id) {
            pos
        } else {
            let pos = target.tracks.len();
            target.tracks.push(new_track_with(
                inc_track.id.clone(),
                inc_track.name.clone(),
                inc_track.kind,
            ));
            pos
        };
        for mut clip in inc_track.clips {
            let old_id = clip.id.clone();
            if !used_clip_ids.insert(old_id.clone()) {
                let mut n = 2usize;
                loop {
                    let cand = format!("{old_id}_{n}");
                    if used_clip_ids.insert(cand.clone()) {
                        remapped_clip_ids.insert(old_id.clone(), cand.clone());
                        clip.id = cand;
                        break;
                    }
                    n += 1;
                }
            }
            target.tracks[dest_idx].clips.push(clip);
        }
        target.tracks[dest_idx].sort_clips();
    }

    // Cascade clip_id remaps to speed_ramps, styled_transitions, audio_split_edits
    for mut ramp in incoming.sequence.speed_ramps {
        if let Some(new_id) = remapped_clip_ids.get(&ramp.clip_id) {
            ramp.clip_id = new_id.clone();
        }
        target.speed_ramps.push(ramp);
    }
    for mut st in incoming.sequence.styled_transitions {
        if let Some(new_id) = remapped_clip_ids.get(&st.clip_id) {
            st.clip_id = new_id.clone();
        }
        target.styled_transitions.push(st);
    }
    for mut se in incoming.sequence.audio_split_edits {
        if let Some(new_id) = remapped_clip_ids.get(&se.clip_id) {
            se.clip_id = new_id.clone();
        }
        target.audio_split_edits.push(se);
    }

    let mut used_marker_ids: BTreeSet<String> =
        target.markers.iter().map(|m| m.id.clone()).collect();
    for mut m in incoming.sequence.markers {
        push_unique_marker(&mut target.markers, &mut used_marker_ids, &mut m);
    }
    target
        .markers
        .sort_by(|a, b| a.time_ms.cmp(&b.time_ms).then_with(|| a.id.cmp(&b.id)));

    Ok(incoming.summary)
}
