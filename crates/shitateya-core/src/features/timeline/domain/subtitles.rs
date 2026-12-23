use serde::{Deserialize, Serialize};

use super::karaoke::{has_visible_karaoke_text, KaraokeSubtitleSpec};
use super::subtitle_wrap::{estimate_line_width_px, wrap_subtitle_lines};
use super::TimelineError;

pub const DEFAULT_SUBTITLE_FONT_WEIGHT: u16 = 700;
pub const MIN_SUBTITLE_FONT_WEIGHT: u16 = 100;
pub const MAX_SUBTITLE_FONT_WEIGHT: u16 = 900;
pub const MIN_SUBTITLE_LETTER_SPACING: f64 = -10.0;
pub const MAX_SUBTITLE_LETTER_SPACING: f64 = 50.0;
pub const DEFAULT_TYPEWRITER_REVEAL_RATIO: f64 = 0.6;

fn default_subtitle_font_weight() -> u16 {
    DEFAULT_SUBTITLE_FONT_WEIGHT
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubtitlePosition {
    Top,
    Center,
    #[default]
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubtitleAnimation {
    #[default]
    None,
    Fade,
    SlideUp,
    Pop,
    Typewriter,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubtitleStyle {
    pub font_family: String,
    pub font_size: u32,
    #[serde(default = "default_subtitle_font_weight")]
    pub font_weight: u16,
    pub color_hex: String,
    pub outline_color_hex: String,
    pub outline_width: f64,
    pub background_hex: String,
    pub background_opacity: f64,
    pub position: SubtitlePosition,
    pub offset_x: f64,
    pub offset_y: f64,
    #[serde(default)]
    pub letter_spacing: f64,
    pub animation: SubtitleAnimation,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub typewriter_reveal_ms: Option<u32>,
}

impl Default for SubtitleStyle {
    fn default() -> Self {
        Self {
            font_family: "Sans".to_string(),
            font_size: 42,
            font_weight: DEFAULT_SUBTITLE_FONT_WEIGHT,
            color_hex: "#ffffff".to_string(),
            outline_color_hex: "#000000".to_string(),
            outline_width: 2.0,
            background_hex: "#000000".to_string(),
            background_opacity: 0.45,
            position: SubtitlePosition::Bottom,
            offset_x: 0.0,
            offset_y: 0.0,
            letter_spacing: 0.0,
            animation: SubtitleAnimation::None,
            typewriter_reveal_ms: None,
        }
    }
}

fn is_forbidden_single_line_char(ch: char) -> bool {
    ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}')
}

fn is_forbidden_multiline_char(ch: char) -> bool {
    (ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
        || matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}')
}

fn has_visible_subtitle_text(text: &str) -> bool {
    text.chars()
        .any(|ch| !ch.is_whitespace() && !is_forbidden_single_line_char(ch))
}

fn validate_single_line_text(label: &str, value: &str) -> Result<(), TimelineError> {
    if value.chars().any(is_forbidden_single_line_char) {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} must not contain control, line-separator, or BOM characters"
        )));
    }
    if value.trim().is_empty() {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} must not be empty"
        )));
    }
    Ok(())
}

fn validate_subtitle_hex_color(label: &str, raw: &str) -> Result<(), TimelineError> {
    if raw
        .chars()
        .any(|ch| is_forbidden_single_line_char(ch) || (ch.is_whitespace() && ch != ' '))
    {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} must not contain control, line-separator, BOM, or non-ASCII whitespace characters"
        )));
    }
    let trimmed = raw.trim_matches(' ');
    let hex = if let Some(rest) = trimmed.strip_prefix('#') {
        rest
    } else if let Some(rest) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        rest
    } else {
        trimmed
    };
    let valid_len = hex.len() == 3 || hex.len() == 6;
    if !valid_len || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} must be a valid 3- or 6-digit hex color (got '{trimmed}')"
        )));
    }
    Ok(())
}

#[inline]
fn normalize_zero(value: f64) -> f64 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

#[inline]
fn normalize_rounded_zero(value: f64, eps: f64) -> f64 {
    if value.abs() < eps {
        0.0
    } else {
        normalize_zero(value)
    }
}

fn sanitize_srt_text(raw: &str) -> String {
    let normalized = raw
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace(['\u{2028}', '\u{2029}'], "\n");
    let cleaned: String = normalized
        .chars()
        .filter(|&ch| !is_forbidden_multiline_char(ch))
        .collect();
    cleaned
        .split('\n')
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

impl SubtitleStyle {
    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_single_line_text("Subtitle font_family", &self.font_family)?;
        if !(8..=240).contains(&self.font_size) {
            return Err(TimelineError::InvalidSpec(
                "Subtitle font_size must be between 8 and 240".to_string(),
            ));
        }
        if !(MIN_SUBTITLE_FONT_WEIGHT..=MAX_SUBTITLE_FONT_WEIGHT).contains(&self.font_weight) {
            return Err(TimelineError::InvalidSpec(format!(
                "Subtitle font_weight must be between {MIN_SUBTITLE_FONT_WEIGHT} and {MAX_SUBTITLE_FONT_WEIGHT}"
            )));
        }
        validate_subtitle_hex_color("Subtitle color_hex", &self.color_hex)?;
        validate_subtitle_hex_color("Subtitle outline_color_hex", &self.outline_color_hex)?;
        validate_subtitle_hex_color("Subtitle background_hex", &self.background_hex)?;
        if !self.outline_width.is_finite() || !(0.0..=24.0).contains(&self.outline_width) {
            return Err(TimelineError::InvalidSpec(
                "Subtitle outline_width must be between 0.0 and 24.0".to_string(),
            ));
        }
        if !self.background_opacity.is_finite() || !(0.0..=1.0).contains(&self.background_opacity) {
            return Err(TimelineError::InvalidSpec(
                "Subtitle background_opacity must be between 0.0 and 1.0".to_string(),
            ));
        }
        if !self.offset_x.is_finite()
            || !(-1.0..=1.0).contains(&self.offset_x)
            || !self.offset_y.is_finite()
            || !(-1.0..=1.0).contains(&self.offset_y)
        {
            return Err(TimelineError::InvalidSpec(
                "Subtitle offset_x and offset_y must be within [-1.0, 1.0]".to_string(),
            ));
        }
        if !self.letter_spacing.is_finite()
            || !(MIN_SUBTITLE_LETTER_SPACING..=MAX_SUBTITLE_LETTER_SPACING)
                .contains(&self.letter_spacing)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "Subtitle letter_spacing must be between {MIN_SUBTITLE_LETTER_SPACING} and {MAX_SUBTITLE_LETTER_SPACING}"
            )));
        }
        if let Some(reveal_ms) = self.typewriter_reveal_ms {
            if reveal_ms == 0 {
                return Err(TimelineError::InvalidSpec(
                    "タイプライターの文字送り完了時間は 1ms 以上を指定してください".to_string(),
                ));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubtitleCue {
    pub id: String,
    pub start_ms: u32,
    pub end_ms: u32,
    pub text: String,
    #[serde(default)]
    pub style: SubtitleStyle,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub karaoke: Option<KaraokeSubtitleSpec>,
}

impl SubtitleCue {
    pub fn has_animated_karaoke(&self) -> bool {
        self.karaoke
            .as_ref()
            .is_some_and(KaraokeSubtitleSpec::is_animated)
            && has_visible_karaoke_text(&self.text)
    }

    pub fn has_animated_typewriter(&self) -> bool {
        self.style.animation == SubtitleAnimation::Typewriter
            && has_visible_subtitle_text(&self.text)
            && !self.has_animated_karaoke()
    }

    pub fn has_animated_frames(&self) -> bool {
        self.has_animated_karaoke() || self.has_animated_typewriter()
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_single_line_text("Subtitle cue id", &self.id)?;
        if self.end_ms <= self.start_ms {
            return Err(TimelineError::InvalidSpec(
                "Subtitle cue end_ms must be greater than start_ms".to_string(),
            ));
        }
        if self.text.chars().any(is_forbidden_multiline_char) {
            return Err(TimelineError::InvalidSpec(
                "Subtitle cue text must not contain disallowed control, line-separator, or BOM characters".to_string(),
            ));
        }
        if self.text.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Subtitle cue text must not be empty".to_string(),
            ));
        }
        self.style.validate()?;
        if self.style.animation == SubtitleAnimation::Typewriter {
            let cue_duration_ms = self.end_ms.saturating_sub(self.start_ms);
            if let Some(reveal_ms) = self.style.typewriter_reveal_ms {
                if reveal_ms > cue_duration_ms {
                    return Err(TimelineError::InvalidSpec(format!(
                        "タイプライターの文字送り完了時間（{reveal_ms}ms）が字幕の表示時間（{cue_duration_ms}ms）を超えています"
                    )));
                }
            }
            if self.has_animated_karaoke() {
                return Err(TimelineError::InvalidSpec(
                    "タイプライター演出とカラオケ字幕アニメーションは同時に指定できません"
                        .to_string(),
                ));
            }
        }
        Ok(())
    }
}

fn is_grapheme_extender(ch: char) -> bool {
    let cp = ch as u32;
    matches!(
        cp,
        0x0300..=0x036F
            | 0x1AB0..=0x1AFF
            | 0x1DC0..=0x1DFF
            | 0x20D0..=0x20FF
            | 0x3099..=0x309A
            | 0xFE00..=0xFE0F
            | 0xFE20..=0xFE2F
            | 0x1F3FB..=0x1F3FF
            | 0xE0100..=0xE01EF
    )
}

fn is_regional_indicator(ch: char) -> bool {
    (0x1F1E6..=0x1F1FF).contains(&(ch as u32))
}

/// Splits text into user-perceived character clusters so Japanese characters, combining dakuten,
/// variation selectors, regional indicator flag pairs, and ZWJ sequences reveal atomically one
/// character at a time.
pub fn split_typewriter_graphemes(text: &str) -> Vec<&str> {
    let mut clusters = Vec::new();
    let mut iter = text.char_indices().peekable();
    while let Some((start, ch)) = iter.next() {
        let mut end = start + ch.len_utf8();
        let mut after_zwj = ch == '\u{200D}';
        if is_regional_indicator(ch) {
            if let Some(&(next_idx, next_ch)) = iter.peek() {
                if is_regional_indicator(next_ch) {
                    end = next_idx + next_ch.len_utf8();
                    iter.next();
                }
            }
        }
        while let Some(&(next_idx, next_ch)) = iter.peek() {
            if next_ch == '\u{200D}' {
                end = next_idx + next_ch.len_utf8();
                iter.next();
                after_zwj = true;
                continue;
            }
            if after_zwj || is_grapheme_extender(next_ch) {
                end = next_idx + next_ch.len_utf8();
                iter.next();
                after_zwj = false;
                continue;
            }
            break;
        }
        clusters.push(&text[start..end]);
    }
    clusters
}

/// Resolves the effective typewriter reveal completion duration (in ms from cue start).
/// When omitted, defaults to 60% of the cue duration so the full headline holds cleanly afterward.
pub fn resolve_typewriter_reveal_duration_ms(
    cue_duration_ms: u32,
    configured_reveal_ms: Option<u32>,
) -> u32 {
    let safe_cue_ms = cue_duration_ms.max(1);
    match configured_reveal_ms {
        Some(ms) if ms > 0 => ms.min(safe_cue_ms),
        _ => ((f64::from(safe_cue_ms) * DEFAULT_TYPEWRITER_REVEAL_RATIO).round() as u32)
            .clamp(1, safe_cue_ms),
    }
}

/// Pure single-source-of-truth calculation of how many character clusters are visible at
/// `elapsed_ms` for a headline with `total_graphemes` characters.
///
/// The first character appears at `elapsed_ms == 0`, subsequent characters appear at equal
/// integer intervals, and the final character completes strictly at `elapsed_ms >= reveal_ms`.
pub fn resolve_typewriter_visible_count_for_total(
    total_graphemes: usize,
    elapsed_ms: u32,
    cue_duration_ms: u32,
    reveal_duration_ms: Option<u32>,
) -> usize {
    if total_graphemes == 0 {
        return 0;
    }
    if total_graphemes == 1 {
        return 1;
    }
    let effective_reveal_ms =
        resolve_typewriter_reveal_duration_ms(cue_duration_ms, reveal_duration_ms);
    if elapsed_ms >= effective_reveal_ms {
        return total_graphemes;
    }
    let intervals = (total_graphemes - 1) as u128;
    let revealed_extra = (u128::from(elapsed_ms) * intervals) / u128::from(effective_reveal_ms);
    1 + (revealed_extra.min(intervals) as usize)
}

/// Pure single-source-of-truth calculation of visible character count for raw subtitle `text`.
pub fn resolve_typewriter_visible_graphemes(
    text: &str,
    elapsed_ms: u32,
    cue_duration_ms: u32,
    reveal_duration_ms: Option<u32>,
) -> usize {
    let total: usize = text
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .trim()
        .split('\n')
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(|line| split_typewriter_graphemes(line).len())
        .sum();
    resolve_typewriter_visible_count_for_total(
        total,
        elapsed_ms,
        cue_duration_ms,
        reveal_duration_ms,
    )
}

/// Computes the wrapped-line-aligned visible character count for `cue` at timeline `time_ms`.
pub fn evaluate_typewriter_cue_visible_count(
    cue: &SubtitleCue,
    time_ms: u32,
    out_width: u32,
    out_height: u32,
) -> usize {
    let w = out_width.max(16);
    let h = out_height.max(16);
    let scale = subtitle_scale(w, h);
    let font_size_f = f64::from(cue.style.font_size) * scale;
    let letter_spacing_px = if cue.style.letter_spacing.is_finite() {
        cue.style
            .letter_spacing
            .clamp(MIN_SUBTITLE_LETTER_SPACING, MAX_SUBTITLE_LETTER_SPACING)
            * scale
    } else {
        0.0
    };
    let max_text_width = (f64::from(w) * 0.86).max(font_size_f * 2.0);
    let lines = wrap_subtitle_lines(&cue.text, font_size_f, letter_spacing_px, max_text_width);
    let total_graphemes: usize = lines
        .iter()
        .map(|line| split_typewriter_graphemes(line).len())
        .sum();
    let elapsed_ms = time_ms.saturating_sub(cue.start_ms);
    let cue_duration_ms = cue.end_ms.saturating_sub(cue.start_ms).max(1);
    resolve_typewriter_visible_count_for_total(
        total_graphemes,
        elapsed_ms,
        cue_duration_ms,
        cue.style.typewriter_reveal_ms,
    )
}

/// Pure domain SRT exporter: formats subtitle cues sorted chronologically.
pub fn export_cues_to_srt(cues: &[SubtitleCue]) -> String {
    let mut sorted: Vec<&SubtitleCue> = cues.iter().collect();
    sorted.sort_by_key(|cue| (cue.start_ms, cue.end_ms));

    let mut out = String::new();
    let mut seq_num = 1usize;
    for cue in sorted {
        let normalized_text = sanitize_srt_text(&cue.text);
        if normalized_text.is_empty() {
            continue;
        }
        out.push_str(&format!(
            "{seq_num}\n{} --> {}\n{normalized_text}\n\n",
            format_srt_timestamp(cue.start_ms),
            format_srt_timestamp(cue.end_ms),
        ));
        seq_num += 1;
    }
    out
}

/// Pure domain SRT parser: parses standard SubRip blocks into `SubtitleCue` items.
pub fn import_cues_from_srt(raw_srt: &str) -> Result<Vec<SubtitleCue>, TimelineError> {
    let normalized = raw_srt
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");

    let mut cues = Vec::new();
    let mut seq_num = 1usize;

    // Split on any blank or whitespace-only line (including spaces, tabs, full-width spaces)
    // so cues separated by non-empty blank lines never merge into one subtitle.
    // Validate raw lines before trim() so line/paragraph separators, BOM, and control characters
    // cannot slip through by being stripped as whitespace.
    let mut blocks: Vec<Vec<&str>> = Vec::new();
    let mut current: Vec<&str> = Vec::new();
    for raw_line in normalized.split('\n') {
        if raw_line.chars().any(is_forbidden_multiline_char) {
            return Err(TimelineError::InvalidSpec(
                "SRT input contains disallowed control, line-separator, or BOM characters"
                    .to_string(),
            ));
        }
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            if !current.is_empty() {
                blocks.push(std::mem::take(&mut current));
            }
        } else {
            current.push(trimmed);
        }
    }
    if !current.is_empty() {
        blocks.push(current);
    }

    for lines in blocks {
        let (time_line_idx, time_line) = if lines[0].contains("-->") {
            (0usize, lines[0])
        } else if lines.len() >= 2 && lines[1].contains("-->") {
            (1usize, lines[1])
        } else {
            return Err(TimelineError::InvalidSpec(format!(
                "Invalid SRT block missing timestamp arrow: '{}'",
                lines[0]
            )));
        };

        let Some((start_raw, end_raw)) = time_line.split_once("-->") else {
            return Err(TimelineError::InvalidSpec(format!(
                "Invalid SRT timestamp line: '{time_line}'"
            )));
        };
        let start_ms = parse_srt_timestamp(start_raw.trim())?;
        let end_token = end_raw.split_whitespace().next().unwrap_or("").trim();
        let end_ms = parse_srt_timestamp(end_token)?;

        let text = lines[time_line_idx + 1..].join("\n").trim().to_string();
        if text.is_empty() {
            continue;
        }

        let cue = SubtitleCue {
            id: format!("sub_srt_{seq_num:04}"),
            start_ms,
            end_ms,
            text,
            style: SubtitleStyle::default(),
            karaoke: None,
        };
        cue.validate()?;
        cues.push(cue);
        seq_num += 1;
    }

    if cues.is_empty() {
        return Err(TimelineError::InvalidSpec(
            "SRT input did not contain any valid subtitle cues".to_string(),
        ));
    }

    cues.sort_by_key(|cue| (cue.start_ms, cue.end_ms));
    Ok(cues)
}

/// Subtitle sizes (`font_size`, `outline_width`, motion distances) are authored
/// against a 1080px short side, so a 1080x1920 portrait frame and a 1920x1080
/// landscape frame show a cue at the same physical size and 4K doubles it.
pub fn subtitle_scale(out_width: u32, out_height: u32) -> f64 {
    f64::from(out_width.min(out_height).max(1)) / 1_080.0
}

const FADE_SEC: f64 = 0.25;
const SLIDE_UP_SEC: f64 = 0.30;
const SLIDE_UP_FADE_IN_SEC: f64 = 0.20;
const SLIDE_UP_DISTANCE_PX: f64 = 24.0;
const POP_SEC: f64 = 0.22;
const POP_FADE_IN_SEC: f64 = 0.15;
const POP_HEIGHT_PX: f64 = 8.0;
/// A fade never takes more than this share of a short cue, so the cue still
/// reaches full opacity in the middle.
const MAX_FADE_SHARE: f64 = 0.45;

/// How a whole subtitle (box and text together) moves vertically while it plays.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SubtitleShift {
    Still,
    /// Starts `distance_px` below its resting place and rises linearly.
    SlideUp {
        distance_px: f64,
        duration_sec: f64,
    },
    /// Bounces up by `height_px` along half a sine wave, then rests.
    Pop {
        height_px: f64,
        duration_sec: f64,
    },
}

/// The single definition of a cue's animation, shared by the still-frame
/// preview (evaluated per frame with [`SubtitleMotionPlan::at`]) and the
/// exported video (turned into FFmpeg expressions), so both move identically.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SubtitleMotionPlan {
    pub start_sec: f64,
    pub duration_sec: f64,
    pub fade_in_sec: f64,
    pub fade_out_sec: f64,
    pub shift: SubtitleShift,
}

/// The state of a cue at one moment: how far it is moved and how opaque it is.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SubtitleMotion {
    pub offset_y_px: f64,
    pub opacity: f64,
}

fn finite_or(value: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        fallback
    }
}

impl SubtitleMotion {
    /// Vertical placement in whole pixels, rounded the way FFmpeg's `overlay`
    /// places a picture on a 4:2:0 frame (truncate, then to an even row).
    pub fn overlay_offset_y(&self) -> i64 {
        (finite_or(self.offset_y_px, 0.0).trunc() as i64) & !1
    }
}

impl SubtitleMotionPlan {
    pub fn for_cue(cue: &SubtitleCue, out_width: u32, out_height: u32) -> Self {
        let start_sec = f64::from(cue.start_ms) / 1_000.0;
        let duration_sec =
            (f64::from(cue.end_ms.saturating_sub(cue.start_ms)) / 1_000.0).max(0.001);
        let capped = |sec: f64| sec.min(duration_sec * MAX_FADE_SHARE);
        let scale = subtitle_scale(out_width, out_height);
        let (fade_in_sec, fade_out_sec, shift) = match cue.style.animation {
            SubtitleAnimation::None | SubtitleAnimation::Typewriter => {
                (0.0, 0.0, SubtitleShift::Still)
            }
            SubtitleAnimation::Fade => (capped(FADE_SEC), capped(FADE_SEC), SubtitleShift::Still),
            SubtitleAnimation::SlideUp => (
                capped(SLIDE_UP_FADE_IN_SEC),
                0.0,
                SubtitleShift::SlideUp {
                    distance_px: SLIDE_UP_DISTANCE_PX * scale,
                    duration_sec: SLIDE_UP_SEC,
                },
            ),
            SubtitleAnimation::Pop => (
                capped(POP_FADE_IN_SEC),
                0.0,
                SubtitleShift::Pop {
                    height_px: POP_HEIGHT_PX * scale,
                    duration_sec: POP_SEC,
                },
            ),
        };
        Self {
            start_sec,
            duration_sec,
            fade_in_sec,
            fade_out_sec,
            shift,
        }
    }

    /// Evaluates the motion `time_ms` into the timeline.
    pub fn at(&self, time_ms: u32) -> SubtitleMotion {
        let start_sec = finite_or(self.start_sec, 0.0).max(0.0);
        let duration_sec = finite_or(self.duration_sec, 0.0).max(0.0);
        let fade_in_sec = finite_or(self.fade_in_sec, 0.0).max(0.0);
        let fade_out_sec = finite_or(self.fade_out_sec, 0.0).max(0.0);
        let elapsed =
            finite_or(f64::from(time_ms) / 1_000.0 - start_sec, 0.0).clamp(0.0, duration_sec);
        let mut opacity = 1.0_f64;
        if fade_in_sec > 0.0 {
            opacity *= finite_or(elapsed / fade_in_sec, 1.0).clamp(0.0, 1.0);
        }
        if fade_out_sec > 0.0 {
            opacity *= finite_or((duration_sec - elapsed) / fade_out_sec, 1.0).clamp(0.0, 1.0);
        }
        let offset_y_px = match self.shift {
            SubtitleShift::Still => 0.0,
            SubtitleShift::SlideUp {
                distance_px,
                duration_sec: shift_dur,
            } => {
                if distance_px.is_finite() && shift_dur.is_finite() && shift_dur > 0.0 {
                    finite_or((1.0 - elapsed / shift_dur).max(0.0) * distance_px, 0.0)
                } else {
                    0.0
                }
            }
            SubtitleShift::Pop {
                height_px,
                duration_sec: shift_dur,
            } => {
                if height_px.is_finite() && shift_dur.is_finite() && shift_dur > 0.0 {
                    finite_or(
                        -((elapsed / shift_dur).clamp(0.0, 1.0) * std::f64::consts::PI).sin()
                            * height_px,
                        0.0,
                    )
                } else {
                    0.0
                }
            }
        };
        SubtitleMotion {
            offset_y_px: finite_or(offset_y_px, 0.0),
            opacity: finite_or(opacity, 1.0).clamp(0.0, 1.0),
        }
    }

    /// FFmpeg `overlay` y expression (in timeline seconds `t`) equivalent to
    /// [`SubtitleMotionPlan::at`]'s vertical offset.
    pub fn ffmpeg_offset_y_expr(&self) -> String {
        if !self.start_sec.is_finite() {
            return "0".to_string();
        }
        let start = normalize_rounded_zero(self.start_sec.max(0.0), 0.0005);
        match self.shift {
            SubtitleShift::Still => "0".to_string(),
            SubtitleShift::SlideUp {
                distance_px,
                duration_sec,
            } => {
                // Require duration_sec >= 0.0005 so {:.3} never formats as /0.000.
                if distance_px.is_finite() && duration_sec.is_finite() && duration_sec >= 0.0005 {
                    let dist = normalize_rounded_zero(distance_px, 0.00005);
                    format!("max(0,1-(t-{start:.3})/{duration_sec:.3})*{dist:.4}")
                } else {
                    "0".to_string()
                }
            }
            SubtitleShift::Pop {
                height_px,
                duration_sec,
            } => {
                if height_px.is_finite() && duration_sec.is_finite() && duration_sec >= 0.0005 {
                    let height = normalize_rounded_zero(height_px, 0.00005);
                    format!("-sin(min(1,max(0,(t-{start:.3})/{duration_sec:.3}))*PI)*{height:.4}")
                } else {
                    "0".to_string()
                }
            }
        }
    }

    /// FFmpeg filters that fade the overlay picture's alpha, for a stream whose
    /// timestamps start at 0 when the cue starts.
    pub fn ffmpeg_alpha_filters(&self) -> Vec<String> {
        let mut filters = Vec::new();
        let duration_sec = finite_or(self.duration_sec, 0.0).max(0.0);
        let fade_in_sec = finite_or(self.fade_in_sec, 0.0).max(0.0);
        let fade_out_sec = finite_or(self.fade_out_sec, 0.0).max(0.0);
        if fade_in_sec >= 0.0005 {
            filters.push(format!("fade=t=in:st=0:d={fade_in_sec:.3}:alpha=1"));
        }
        if fade_out_sec >= 0.0005 {
            let start_out = normalize_rounded_zero((duration_sec - fade_out_sec).max(0.0), 0.0005);
            filters.push(format!(
                "fade=t=out:st={start_out:.3}:d={fade_out_sec:.3}:alpha=1"
            ));
        }
        filters
    }
}

/// Renders a pure transparent-background SVG document for `cue` at `(out_width, out_height)`
/// honoring `SubtitleStyle` (position, offsets, Japanese-safe font stack, color, outline,
/// semi-transparent rounded background box, and multi-line wrapping).
///
/// This is the only description of a subtitle's look: the preview frame and
/// the exported video both rasterize this document, at rest, and then apply
/// [`SubtitleMotionPlan`].
pub fn build_subtitle_overlay_svg(cue: &SubtitleCue, out_width: u32, out_height: u32) -> String {
    let font_stack = build_svg_font_stack(&cue.style.font_family);
    build_subtitle_overlay_svg_with_font(
        cue,
        out_width,
        out_height,
        &font_stack,
        cue.style.font_weight,
    )
}

/// Renders a pure transparent-background SVG document for `cue` at `(out_width, out_height)`
/// pinned to a concrete `resolved_font_family` and `resolved_font_weight` selected by the shared
/// font catalog.
pub fn build_subtitle_overlay_svg_with_font(
    cue: &SubtitleCue,
    out_width: u32,
    out_height: u32,
    resolved_font_family: &str,
    resolved_font_weight: u16,
) -> String {
    build_subtitle_overlay_svg_with_visibility(
        cue,
        None,
        out_width,
        out_height,
        resolved_font_family,
        resolved_font_weight,
    )
}

/// Renders a pure transparent-background SVG document for `cue` at timeline `time_ms`.
/// When `cue.style.animation == SubtitleAnimation::Typewriter`, only the revealed prefix of
/// characters is painted while unrevealed characters remain transparent placeholders so full-text
/// centering and character X-coordinates stay locked from first frame to completion.
pub fn build_subtitle_overlay_svg_at_ms_with_font(
    cue: &SubtitleCue,
    time_ms: u32,
    out_width: u32,
    out_height: u32,
    resolved_font_family: &str,
    resolved_font_weight: u16,
) -> String {
    let reveal_time = (cue.style.animation == SubtitleAnimation::Typewriter).then_some(time_ms);
    build_subtitle_overlay_svg_with_visibility(
        cue,
        reveal_time,
        out_width,
        out_height,
        resolved_font_family,
        resolved_font_weight,
    )
}

fn format_svg_line_for_typewriter(line: &str, visible_limit: Option<usize>) -> Option<String> {
    let Some(limit) = visible_limit else {
        return Some(escape_xml(line));
    };
    let clusters = split_typewriter_graphemes(line);
    let shown = limit.min(clusters.len());
    if shown == 0 {
        return None;
    }
    if shown >= clusters.len() {
        return Some(escape_xml(line));
    }
    let visible_part: String = clusters[..shown].concat();
    let hidden_part: String = clusters[shown..].concat();
    Some(format!(
        r#"<tspan>{}</tspan><tspan fill-opacity="0" stroke-opacity="0">{}</tspan>"#,
        escape_xml(&visible_part),
        escape_xml(&hidden_part)
    ))
}

fn build_subtitle_overlay_svg_with_visibility(
    cue: &SubtitleCue,
    typewriter_time_ms: Option<u32>,
    out_width: u32,
    out_height: u32,
    resolved_font_family: &str,
    resolved_font_weight: u16,
) -> String {
    let w = out_width.max(16);
    let h = out_height.max(16);
    let style = &cue.style;
    let scale = subtitle_scale(w, h);

    let font_size_f = f64::from(style.font_size) * scale;
    let letter_spacing_px = if style.letter_spacing.is_finite() {
        style
            .letter_spacing
            .clamp(MIN_SUBTITLE_LETTER_SPACING, MAX_SUBTITLE_LETTER_SPACING)
            * scale
    } else {
        0.0
    };
    let line_height = font_size_f * 1.32;
    let max_text_width = (f64::from(w) * 0.86).max(font_size_f * 2.0);
    let lines = wrap_subtitle_lines(&cue.text, font_size_f, letter_spacing_px, max_text_width);

    let max_line_px = lines
        .iter()
        .map(|line| estimate_line_width_px(line, font_size_f, letter_spacing_px))
        .fold(font_size_f, f64::max)
        .min(f64::from(w) * 0.92);

    let pad_x = (font_size_f * 0.55).max(8.0 * scale);
    let pad_y = (font_size_f * 0.32).max(6.0 * scale);
    let text_block_h = line_height * (lines.len().max(1) as f64);
    let box_w = (max_line_px + pad_x * 2.0).min(f64::from(w) * 0.96);
    let box_h = (text_block_h + pad_y * 2.0).min(f64::from(h) * 0.92);

    let offset_x = normalize_zero(sanitize_f64(style.offset_x, 0.0, -1.0, 1.0));
    let offset_y = normalize_zero(sanitize_f64(style.offset_y, 0.0, -1.0, 1.0));
    let outline_width = normalize_zero(sanitize_f64(style.outline_width, 0.0, 0.0, 24.0));
    let bg_opacity =
        normalize_rounded_zero(sanitize_f64(style.background_opacity, 0.0, 0.0, 1.0), 0.005);

    let center_x = normalize_rounded_zero(
        (f64::from(w) * (0.5 + offset_x)).clamp(box_w * 0.5, (f64::from(w) - box_w * 0.5).max(0.0)),
        0.05,
    );
    let box_x = normalize_rounded_zero(
        (center_x - box_w * 0.5).clamp(0.0, (f64::from(w) - box_w).max(0.0)),
        0.05,
    );

    let raw_box_y = match style.position {
        SubtitlePosition::Top => f64::from(h) * (0.08 + offset_y),
        SubtitlePosition::Center => f64::from(h) * (0.5 + offset_y) - box_h * 0.5,
        SubtitlePosition::Bottom => f64::from(h) * (0.92 + offset_y) - box_h,
    };
    let box_y = normalize_rounded_zero(raw_box_y.clamp(0.0, (f64::from(h) - box_h).max(0.0)), 0.05);

    let text_color = normalize_svg_hex(&style.color_hex, "#ffffff");
    let outline_color = normalize_svg_hex(&style.outline_color_hex, "#000000");
    let bg_color = normalize_svg_hex(&style.background_hex, "#000000");
    let stroke_width = (outline_width * 2.0 * scale).clamp(0.0, 48.0);
    let corner_r = (font_size_f * 0.24).clamp(4.0 * scale, 24.0 * scale);
    let resolved_w = resolved_font_weight.clamp(MIN_SUBTITLE_FONT_WEIGHT, MAX_SUBTITLE_FONT_WEIGHT);
    let target_w = style
        .font_weight
        .clamp(MIN_SUBTITLE_FONT_WEIGHT, MAX_SUBTITLE_FONT_WEIGHT);
    // When the installed font family lacks a sufficiently heavy face for the requested weight
    // (e.g. a single-weight Regular 400 font asked to render 800), apply a subtle synthetic bold
    // fill stroke so weight changes remain clearly visible across every OS and font family.
    let faux_bold_px = if target_w >= 600 && target_w > resolved_w.saturating_add(100) {
        let gap = f64::from(target_w - resolved_w);
        (font_size_f * 0.028 * (gap / 300.0).clamp(0.0, 1.5)).min(font_size_f * 0.045)
    } else {
        0.0
    };
    let letter_spacing_attr = if letter_spacing_px.abs() > 0.01 {
        format!(r#" letter-spacing="{letter_spacing_px:.2}""#)
    } else {
        String::new()
    };

    let mut remaining_visible: Option<usize> = typewriter_time_ms.map(|time_ms| {
        let total_graphemes: usize = lines
            .iter()
            .map(|line| split_typewriter_graphemes(line).len())
            .sum();
        let elapsed_ms = time_ms.saturating_sub(cue.start_ms);
        let cue_duration_ms = cue.end_ms.saturating_sub(cue.start_ms).max(1);
        resolve_typewriter_visible_count_for_total(
            total_graphemes,
            elapsed_ms,
            cue_duration_ms,
            style.typewriter_reveal_ms,
        )
    });

    let mut svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">"#
    );

    if bg_opacity > 0.01 {
        svg.push_str(&format!(
            r#"<rect x="{box_x:.1}" y="{box_y:.1}" width="{box_w:.1}" height="{box_h:.1}" rx="{corner_r:.1}" ry="{corner_r:.1}" fill="{bg_color}" fill-opacity="{bg_opacity:.2}"/>"#
        ));
    }

    let first_baseline_y = box_y + pad_y + font_size_f * 0.92;
    let escaped_family = escape_xml(resolved_font_family);
    for (idx, line) in lines.iter().enumerate() {
        let line_limit = remaining_visible.map(|rem| {
            let line_len = split_typewriter_graphemes(line).len();
            let take = rem.min(line_len);
            remaining_visible = Some(rem.saturating_sub(line_len));
            take
        });
        let Some(line_svg_content) = format_svg_line_for_typewriter(line, line_limit) else {
            continue;
        };
        let baseline_y = first_baseline_y + (idx as f64) * line_height;
        // Stroke first, then fill, so the outline never eats into the glyphs.
        if stroke_width > 0.1 {
            let total_outline = (stroke_width + faux_bold_px).clamp(0.0, 56.0);
            svg.push_str(&format!(
                r#"<text x="{center_x:.1}" y="{baseline_y:.1}" text-anchor="middle" font-family="{escaped_family}" font-size="{font_size_f:.2}" font-weight="{resolved_w}"{letter_spacing_attr} fill="none" stroke="{outline_color}" stroke-width="{total_outline:.2}" stroke-linejoin="round" stroke-linecap="round">{line_svg_content}</text>"#
            ));
        }
        if faux_bold_px > 0.05 {
            svg.push_str(&format!(
                r#"<text x="{center_x:.1}" y="{baseline_y:.1}" text-anchor="middle" font-family="{escaped_family}" font-size="{font_size_f:.2}" font-weight="{resolved_w}"{letter_spacing_attr} fill="{text_color}" stroke="{text_color}" stroke-width="{faux_bold_px:.2}" stroke-linejoin="round" stroke-linecap="round">{line_svg_content}</text>"#
            ));
        } else {
            svg.push_str(&format!(
                r#"<text x="{center_x:.1}" y="{baseline_y:.1}" text-anchor="middle" font-family="{escaped_family}" font-size="{font_size_f:.2}" font-weight="{resolved_w}"{letter_spacing_attr} fill="{text_color}">{line_svg_content}</text>"#
            ));
        }
    }

    svg.push_str("</svg>");
    svg
}

pub fn format_srt_timestamp(ms: u32) -> String {
    let hours = ms / 3_600_000;
    let minutes = (ms % 3_600_000) / 60_000;
    let seconds = (ms % 60_000) / 1_000;
    let millis = ms % 1_000;
    format!("{hours:02}:{minutes:02}:{seconds:02},{millis:03}")
}

fn sanitize_f64(value: f64, fallback: f64, min: f64, max: f64) -> f64 {
    if value.is_finite() {
        value.clamp(min, max)
    } else {
        fallback
    }
}

fn parse_ascii_u32_field(part: &str, label: &str, raw: &str) -> Result<u32, TimelineError> {
    if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
        return Err(TimelineError::InvalidSpec(format!(
            "Invalid SRT {label} in '{raw}'"
        )));
    }
    part.parse()
        .map_err(|_| TimelineError::InvalidSpec(format!("Invalid SRT {label} in '{raw}'")))
}

fn parse_srt_timestamp(raw: &str) -> Result<u32, TimelineError> {
    let normalized = raw.replace('.', ",");
    let Some((hms, ms_str)) = normalized.split_once(',') else {
        return Err(TimelineError::InvalidSpec(format!(
            "Invalid SRT timestamp (missing milliseconds): '{raw}'"
        )));
    };
    let parts: Vec<&str> = hms.split(':').collect();
    if parts.len() != 3 {
        return Err(TimelineError::InvalidSpec(format!(
            "Invalid SRT timestamp (expected HH:MM:SS,mmm): '{raw}'"
        )));
    }
    let hours = parse_ascii_u32_field(parts[0], "hours", raw)?;
    let minutes = parse_ascii_u32_field(parts[1], "minutes", raw)?;
    let seconds = parse_ascii_u32_field(parts[2], "seconds", raw)?;
    if ms_str.is_empty() || ms_str.len() > 3 || !ms_str.bytes().all(|b| b.is_ascii_digit()) {
        return Err(TimelineError::InvalidSpec(format!(
            "Invalid SRT millis in '{raw}'"
        )));
    }
    let millis_raw: u32 = ms_str
        .parse()
        .map_err(|_| TimelineError::InvalidSpec(format!("Invalid SRT millis in '{raw}'")))?;
    let millis = match ms_str.len() {
        1 => millis_raw * 100,
        2 => millis_raw * 10,
        _ => millis_raw,
    };
    if minutes >= 60 || seconds >= 60 || millis >= 1_000 {
        return Err(TimelineError::InvalidSpec(format!(
            "Out-of-range SRT timestamp: '{raw}'"
        )));
    }
    let h_ms = hours
        .checked_mul(3_600_000)
        .ok_or_else(|| TimelineError::InvalidSpec(format!("SRT timestamp overflow: '{raw}'")))?;
    let m_ms = minutes
        .checked_mul(60_000)
        .ok_or_else(|| TimelineError::InvalidSpec(format!("SRT timestamp overflow: '{raw}'")))?;
    let s_ms = seconds
        .checked_mul(1_000)
        .ok_or_else(|| TimelineError::InvalidSpec(format!("SRT timestamp overflow: '{raw}'")))?;
    h_ms.checked_add(m_ms)
        .and_then(|v| v.checked_add(s_ms))
        .and_then(|v| v.checked_add(millis))
        .ok_or_else(|| TimelineError::InvalidSpec(format!("SRT timestamp overflow: '{raw}'")))
}

fn normalize_svg_hex(raw: &str, fallback: &str) -> String {
    if raw
        .chars()
        .any(|ch| is_forbidden_single_line_char(ch) || (ch.is_whitespace() && ch != ' '))
    {
        return fallback.to_string();
    }
    let trimmed = raw.trim_matches(' ');
    let hex = if let Some(rest) = trimmed.strip_prefix('#') {
        rest
    } else if let Some(rest) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        rest
    } else {
        trimmed
    };
    if hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return format!("#{hex}");
    }
    if hex.len() == 3 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        let mut chars = hex.chars();
        if let (Some(r), Some(g), Some(b)) = (chars.next(), chars.next(), chars.next()) {
            return format!("#{r}{r}{g}{g}{b}{b}");
        }
    }
    fallback.to_string()
}

const SANS_FALLBACK_STACK: &str = "Noto Sans CJK JP, Noto Sans JP, Source Han Sans JP, IPAexGothic, IPAGothic, TakaoGothic, VL Gothic, Hiragino Sans, Hiragino Kaku Gothic ProN, Yu Gothic, YuGothic, Meiryo, DejaVu Sans, Liberation Sans, Noto Sans, sans-serif";
const SERIF_FALLBACK_STACK: &str =
    "Noto Serif CJK JP, Noto Serif JP, Source Han Serif JP, IPAexMincho, IPAMincho, TakaoMincho, Hiragino Mincho ProN, Yu Mincho, YuMincho, DejaVu Serif, Liberation Serif, Noto Serif, serif";
const MONO_FALLBACK_STACK: &str =
    "Noto Sans Mono CJK JP, DejaVu Sans Mono, Liberation Mono, Noto Sans Mono, Menlo, Courier New, monospace";

/// The requested family first, then Japanese-capable faces of the same kind
/// (mincho for serif requests, mono for monospace, gothic otherwise), so a missing font degrades
/// to a similar look instead of tofu.
fn build_svg_font_stack(requested: &str) -> String {
    let cleaned: String = requested
        .chars()
        .filter(|&ch| !is_forbidden_single_line_char(ch))
        .collect();
    let trimmed = cleaned.trim();
    let lower = trimmed.to_ascii_lowercase();
    let wants_serif = (lower.contains("serif") && !lower.contains("sans"))
        || lower.contains("mincho")
        || trimmed.contains("明朝");
    let wants_mono = lower.contains("mono") || lower.contains("courier") || lower.contains("menlo");
    let fallback = if wants_serif {
        SERIF_FALLBACK_STACK
    } else if wants_mono {
        MONO_FALLBACK_STACK
    } else {
        SANS_FALLBACK_STACK
    };
    let is_generic = trimmed.is_empty()
        || [
            "sans",
            "sans-serif",
            "sans serif",
            "serif",
            "gothic",
            "mincho",
            "mono",
            "monospace",
        ]
        .contains(&lower.as_str())
        || matches!(trimmed, "ゴシック" | "明朝");
    if is_generic {
        fallback.to_string()
    } else {
        format!("{trimmed}, {fallback}")
    }
}

fn escape_xml(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if is_forbidden_multiline_char(ch) {
            continue;
        }
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}
