use serde::{Deserialize, Serialize};

use super::karaoke::{has_visible_karaoke_text, KaraokeSubtitleSpec};
use super::subtitle_wrap::{estimate_line_width_px, wrap_subtitle_lines};
use super::TimelineError;

pub const DEFAULT_SUBTITLE_FONT_WEIGHT: u16 = 700;
pub const MIN_SUBTITLE_FONT_WEIGHT: u16 = 100;
pub const MAX_SUBTITLE_FONT_WEIGHT: u16 = 900;
pub const MIN_SUBTITLE_LETTER_SPACING: f64 = -10.0;
pub const MAX_SUBTITLE_LETTER_SPACING: f64 = 50.0;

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
        }
    }
}

impl SubtitleStyle {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.font_family.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Subtitle font_family must not be empty".to_string(),
            ));
        }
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

    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.id.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Subtitle cue id must not be empty".to_string(),
            ));
        }
        if self.end_ms <= self.start_ms {
            return Err(TimelineError::InvalidSpec(
                "Subtitle cue end_ms must be greater than start_ms".to_string(),
            ));
        }
        if self.text.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Subtitle cue text must not be empty".to_string(),
            ));
        }
        self.style.validate()
    }
}

/// Pure domain SRT exporter: formats subtitle cues sorted chronologically.
pub fn export_cues_to_srt(cues: &[SubtitleCue]) -> String {
    let mut sorted: Vec<&SubtitleCue> = cues.iter().collect();
    sorted.sort_by_key(|cue| (cue.start_ms, cue.end_ms));

    let mut out = String::new();
    for (index, cue) in sorted.iter().enumerate() {
        out.push_str(&format!(
            "{}\n{} --> {}\n{}\n\n",
            index + 1,
            format_srt_timestamp(cue.start_ms),
            format_srt_timestamp(cue.end_ms),
            cue.text.trim()
        ));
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

    for block in normalized.split("\n\n") {
        let lines: Vec<&str> = block
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .collect();
        if lines.is_empty() {
            continue;
        }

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

impl SubtitleMotion {
    /// Vertical placement in whole pixels, rounded the way FFmpeg's `overlay`
    /// places a picture on a 4:2:0 frame (truncate, then to an even row).
    pub fn overlay_offset_y(&self) -> i64 {
        (self.offset_y_px.trunc() as i64) & !1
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
            SubtitleAnimation::None => (0.0, 0.0, SubtitleShift::Still),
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
        let elapsed = (f64::from(time_ms) / 1_000.0 - self.start_sec).clamp(0.0, self.duration_sec);
        let mut opacity = 1.0_f64;
        if self.fade_in_sec > 0.0 {
            opacity *= (elapsed / self.fade_in_sec).clamp(0.0, 1.0);
        }
        if self.fade_out_sec > 0.0 {
            opacity *= ((self.duration_sec - elapsed) / self.fade_out_sec).clamp(0.0, 1.0);
        }
        let offset_y_px = match self.shift {
            SubtitleShift::Still => 0.0,
            SubtitleShift::SlideUp {
                distance_px,
                duration_sec,
            } => (1.0 - elapsed / duration_sec).max(0.0) * distance_px,
            SubtitleShift::Pop {
                height_px,
                duration_sec,
            } => {
                -((elapsed / duration_sec).clamp(0.0, 1.0) * std::f64::consts::PI).sin() * height_px
            }
        };
        SubtitleMotion {
            offset_y_px,
            opacity,
        }
    }

    /// FFmpeg `overlay` y expression (in timeline seconds `t`) equivalent to
    /// [`SubtitleMotionPlan::at`]'s vertical offset.
    pub fn ffmpeg_offset_y_expr(&self) -> String {
        let start = self.start_sec;
        match self.shift {
            SubtitleShift::Still => "0".to_string(),
            SubtitleShift::SlideUp {
                distance_px,
                duration_sec,
            } => format!("max(0,1-(t-{start:.3})/{duration_sec:.3})*{distance_px:.4}"),
            SubtitleShift::Pop {
                height_px,
                duration_sec,
            } => format!("-sin(min(1,max(0,(t-{start:.3})/{duration_sec:.3}))*PI)*{height_px:.4}"),
        }
    }

    /// FFmpeg filters that fade the overlay picture's alpha, for a stream whose
    /// timestamps start at 0 when the cue starts.
    pub fn ffmpeg_alpha_filters(&self) -> Vec<String> {
        let mut filters = Vec::new();
        if self.fade_in_sec > 0.0 {
            filters.push(format!("fade=t=in:st=0:d={:.3}:alpha=1", self.fade_in_sec));
        }
        if self.fade_out_sec > 0.0 {
            filters.push(format!(
                "fade=t=out:st={:.3}:d={:.3}:alpha=1",
                (self.duration_sec - self.fade_out_sec).max(0.0),
                self.fade_out_sec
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

    let center_x = (f64::from(w) * (0.5 + style.offset_x))
        .clamp(box_w * 0.5, (f64::from(w) - box_w * 0.5).max(0.0));
    let box_x = (center_x - box_w * 0.5).clamp(0.0, (f64::from(w) - box_w).max(0.0));

    let raw_box_y = match style.position {
        SubtitlePosition::Top => f64::from(h) * (0.08 + style.offset_y),
        SubtitlePosition::Center => f64::from(h) * (0.5 + style.offset_y) - box_h * 0.5,
        SubtitlePosition::Bottom => f64::from(h) * (0.92 + style.offset_y) - box_h,
    };
    let box_y = raw_box_y.clamp(0.0, (f64::from(h) - box_h).max(0.0));

    let text_color = normalize_svg_hex(&style.color_hex, "#ffffff");
    let outline_color = normalize_svg_hex(&style.outline_color_hex, "#000000");
    let bg_color = normalize_svg_hex(&style.background_hex, "#000000");
    let stroke_width = (style.outline_width * 2.0 * scale).clamp(0.0, 48.0);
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

    let mut svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">"#
    );

    if style.background_opacity > 0.01 {
        svg.push_str(&format!(
            r#"<rect x="{box_x:.1}" y="{box_y:.1}" width="{box_w:.1}" height="{box_h:.1}" rx="{corner_r:.1}" ry="{corner_r:.1}" fill="{bg_color}" fill-opacity="{:.2}"/>"#,
            style.background_opacity.clamp(0.0, 1.0)
        ));
    }

    let first_baseline_y = box_y + pad_y + font_size_f * 0.92;
    let escaped_family = escape_xml(resolved_font_family);
    for (idx, line) in lines.iter().enumerate() {
        let baseline_y = first_baseline_y + (idx as f64) * line_height;
        let escaped_line = escape_xml(line);
        // Stroke first, then fill, so the outline never eats into the glyphs.
        if stroke_width > 0.1 {
            let total_outline = (stroke_width + faux_bold_px).clamp(0.0, 56.0);
            svg.push_str(&format!(
                r#"<text x="{center_x:.1}" y="{baseline_y:.1}" text-anchor="middle" font-family="{escaped_family}" font-size="{font_size_f:.2}" font-weight="{resolved_w}"{letter_spacing_attr} fill="none" stroke="{outline_color}" stroke-width="{total_outline:.2}" stroke-linejoin="round" stroke-linecap="round">{escaped_line}</text>"#
            ));
        }
        if faux_bold_px > 0.05 {
            svg.push_str(&format!(
                r#"<text x="{center_x:.1}" y="{baseline_y:.1}" text-anchor="middle" font-family="{escaped_family}" font-size="{font_size_f:.2}" font-weight="{resolved_w}"{letter_spacing_attr} fill="{text_color}" stroke="{text_color}" stroke-width="{faux_bold_px:.2}" stroke-linejoin="round" stroke-linecap="round">{escaped_line}</text>"#
            ));
        } else {
            svg.push_str(&format!(
                r#"<text x="{center_x:.1}" y="{baseline_y:.1}" text-anchor="middle" font-family="{escaped_family}" font-size="{font_size_f:.2}" font-weight="{resolved_w}"{letter_spacing_attr} fill="{text_color}">{escaped_line}</text>"#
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
    let hours: u32 = parts[0]
        .parse()
        .map_err(|_| TimelineError::InvalidSpec(format!("Invalid SRT hours in '{raw}'")))?;
    let minutes: u32 = parts[1]
        .parse()
        .map_err(|_| TimelineError::InvalidSpec(format!("Invalid SRT minutes in '{raw}'")))?;
    let seconds: u32 = parts[2]
        .parse()
        .map_err(|_| TimelineError::InvalidSpec(format!("Invalid SRT seconds in '{raw}'")))?;
    let millis: u32 = ms_str
        .parse()
        .map_err(|_| TimelineError::InvalidSpec(format!("Invalid SRT millis in '{raw}'")))?;
    if minutes >= 60 || seconds >= 60 || millis >= 1_000 {
        return Err(TimelineError::InvalidSpec(format!(
            "Out-of-range SRT timestamp: '{raw}'"
        )));
    }
    Ok(hours
        .saturating_mul(3_600_000)
        .saturating_add(minutes.saturating_mul(60_000))
        .saturating_add(seconds.saturating_mul(1_000))
        .saturating_add(millis))
}

fn normalize_svg_hex(raw: &str, fallback: &str) -> String {
    let hex = raw.trim().trim_start_matches('#').trim_start_matches("0x");
    if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        format!("#{hex}")
    } else {
        fallback.to_string()
    }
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
    let trimmed = requested.trim();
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
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}
