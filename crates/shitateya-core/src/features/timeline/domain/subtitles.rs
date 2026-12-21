use serde::{Deserialize, Serialize};

use super::TimelineError;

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
    pub color_hex: String,
    pub outline_color_hex: String,
    pub outline_width: f64,
    pub background_hex: String,
    pub background_opacity: f64,
    pub position: SubtitlePosition,
    pub offset_x: f64,
    pub offset_y: f64,
    pub animation: SubtitleAnimation,
}

impl Default for SubtitleStyle {
    fn default() -> Self {
        Self {
            font_family: "Sans".to_string(),
            font_size: 42,
            color_hex: "#ffffff".to_string(),
            outline_color_hex: "#000000".to_string(),
            outline_width: 2.0,
            background_hex: "#000000".to_string(),
            background_opacity: 0.45,
            position: SubtitlePosition::Bottom,
            offset_x: 0.0,
            offset_y: 0.0,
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
}

impl SubtitleCue {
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

/// Builds an FFmpeg `drawtext` filter expression honoring `SubtitleStyle` and cue timing.
pub fn build_drawtext_filter(cue: &SubtitleCue, out_height: u32) -> String {
    build_drawtext_filter_with_font(cue, out_height, None)
}

/// Builds an FFmpeg `drawtext` filter expression with an optional explicit `fontfile`
/// path so CJK/Japanese glyphs render without tofu (`□□□`).
pub fn build_drawtext_filter_with_font(
    cue: &SubtitleCue,
    out_height: u32,
    fontfile: Option<&str>,
) -> String {
    let start_sec = f64::from(cue.start_ms) / 1_000.0;
    let end_sec = f64::from(cue.end_ms) / 1_000.0;
    let style = &cue.style;

    let escaped_text = escape_drawtext(&cue.text);
    let color = normalize_ffmpeg_hex(&style.color_hex, "0xffffff");
    let border_color = normalize_ffmpeg_hex(&style.outline_color_hex, "0x000000");
    let box_color = normalize_ffmpeg_hex(&style.background_hex, "0x000000");

    let x_expr = format!("(w-text_w)/2+({:.4}*w)", style.offset_x);
    let base_y = match style.position {
        SubtitlePosition::Top => format!("h*0.08+({:.4}*h)", style.offset_y),
        SubtitlePosition::Center => format!("(h-text_h)/2+({:.4}*h)", style.offset_y),
        SubtitlePosition::Bottom => format!("h-text_h-h*0.08+({:.4}*h)", style.offset_y),
    };

    let scaled_font_size = ((f64::from(style.font_size) * f64::from(out_height) / 1080.0)
        .round()
        .clamp(12.0, 240.0)) as u32;

    let (y_expr, alpha_expr) = match style.animation {
        SubtitleAnimation::None => (base_y, "1".to_string()),
        SubtitleAnimation::Fade => (
            base_y,
            format!("min(1,max(0,(t-{start_sec:.3})/0.25))*min(1,max(0,({end_sec:.3}-t)/0.25))"),
        ),
        SubtitleAnimation::SlideUp => (
            format!("({base_y})+max(0,(1-(t-{start_sec:.3})/0.30))*24"),
            format!("min(1,max(0,(t-{start_sec:.3})/0.20))"),
        ),
        SubtitleAnimation::Pop => (
            format!("({base_y})-sin(min(1,max(0,(t-{start_sec:.3})/0.22))*3.14159)*8"),
            format!("min(1,max(0,(t-{start_sec:.3})/0.15))"),
        ),
    };

    let font_clause = fontfile
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(|path| format!("fontfile='{}':", escape_drawtext_path(path)))
        .unwrap_or_default();

    let mut filter = format!(
        "drawtext={font_clause}text='{escaped_text}':fontsize={scaled_font_size}:fontcolor={color}:borderw={:.1}:bordercolor={border_color}:x='{x_expr}':y='{y_expr}':alpha='{alpha_expr}':enable='between(t,{start_sec:.3},{end_sec:.3})'",
        style.outline_width
    );
    if style.background_opacity > 0.01 {
        filter.push_str(&format!(
            ":box=1:boxcolor={box_color}@{:.2}:boxborderw=10",
            style.background_opacity
        ));
    }
    filter
}

/// Returns `true` when the cue contains non-ASCII characters (such as Japanese/CJK)
/// that require a CJK-capable font to avoid tofu (`□□□`).
pub fn cue_requires_cjk_font(cue: &SubtitleCue) -> bool {
    !cue.text.is_ascii()
}

/// Renders a pure transparent-background SVG document for `cue` at `(out_width, out_height)`
/// honoring `SubtitleStyle` (position, offsets, Japanese-safe font stack, color, outline,
/// semi-transparent rounded background box, and multi-line wrapping).
pub fn build_subtitle_overlay_svg(cue: &SubtitleCue, out_width: u32, out_height: u32) -> String {
    let w = out_width.max(16);
    let h = out_height.max(16);
    let style = &cue.style;

    let font_size = ((f64::from(style.font_size) * f64::from(h) / 1080.0)
        .round()
        .clamp(12.0, 240.0)) as u32;
    let font_size_f = f64::from(font_size);
    let line_height = (font_size_f * 1.32).round();
    let max_text_width = (f64::from(w) * 0.86).max(font_size_f * 2.0);
    let lines = wrap_subtitle_lines(&cue.text, font_size_f, max_text_width);

    let max_line_px = lines
        .iter()
        .map(|line| estimate_line_width_px(line, font_size_f))
        .fold(font_size_f, f64::max)
        .min(f64::from(w) * 0.92);

    let pad_x = (font_size_f * 0.55).max(8.0);
    let pad_y = (font_size_f * 0.32).max(6.0);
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
    let stroke_width =
        (style.outline_width * 2.0 * (f64::from(h) / 1080.0).clamp(0.45, 2.0)).clamp(0.0, 24.0);
    let font_stack = build_svg_font_stack(&style.font_family);
    let corner_r = (font_size_f * 0.24).clamp(4.0, 24.0);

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
    let escaped_family = escape_xml(&font_stack);
    for (idx, line) in lines.iter().enumerate() {
        let baseline_y = first_baseline_y + (idx as f64) * line_height;
        let escaped_line = escape_xml(line);
        // Two-pass stroke then fill ensures crisp outline across all librsvg/SVG versions.
        if stroke_width > 0.1 {
            svg.push_str(&format!(
                r#"<text x="{center_x:.1}" y="{baseline_y:.1}" text-anchor="middle" font-family="{escaped_family}" font-size="{font_size}" font-weight="700" fill="none" stroke="{outline_color}" stroke-width="{stroke_width:.2}" stroke-linejoin="round" stroke-linecap="round">{escaped_line}</text>"#
            ));
        }
        svg.push_str(&format!(
            r#"<text x="{center_x:.1}" y="{baseline_y:.1}" text-anchor="middle" font-family="{escaped_family}" font-size="{font_size}" font-weight="700" fill="{text_color}">{escaped_line}</text>"#
        ));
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

fn escape_drawtext(raw: &str) -> String {
    raw.trim()
        .replace('\\', "\\\\")
        .replace('\'', "\\'")
        .replace(':', "\\:")
        .replace('%', "\\%")
        .replace('\n', "\\n")
}

fn escape_drawtext_path(raw: &str) -> String {
    raw.trim()
        .replace('\\', "\\\\")
        .replace('\'', "\\'")
        .replace(':', "\\:")
}

fn normalize_ffmpeg_hex(raw: &str, fallback: &str) -> String {
    let hex = raw.trim().trim_start_matches('#').trim_start_matches("0x");
    if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        format!("0x{hex}")
    } else {
        fallback.to_string()
    }
}

fn normalize_svg_hex(raw: &str, fallback: &str) -> String {
    let hex = raw.trim().trim_start_matches('#').trim_start_matches("0x");
    if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        format!("#{hex}")
    } else {
        fallback.to_string()
    }
}

fn build_svg_font_stack(requested: &str) -> String {
    let fallback = "Hiragino Sans, Hiragino Kaku Gothic ProN, Noto Sans CJK JP, Noto Sans JP, YuGothic, Meiryo, sans-serif";
    let trimmed = requested.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("sans")
        || trimmed.eq_ignore_ascii_case("sans-serif")
    {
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

fn char_width_factor(ch: char) -> f64 {
    if ch.is_ascii() {
        if ch.is_ascii_whitespace() {
            0.34
        } else if ch.is_ascii_uppercase() || ch == 'W' || ch == 'M' {
            0.66
        } else {
            0.56
        }
    } else {
        1.02
    }
}

fn estimate_line_width_px(line: &str, font_size: f64) -> f64 {
    line.chars()
        .map(|ch| char_width_factor(ch) * font_size)
        .sum::<f64>()
}

fn wrap_subtitle_lines(text: &str, font_size: f64, max_width: f64) -> Vec<String> {
    let mut result = Vec::new();
    for raw_line in text.trim().lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if estimate_line_width_px(trimmed, font_size) <= max_width {
            result.push(trimmed.to_string());
            continue;
        }
        let mut current = String::new();
        let mut current_w = 0.0_f64;
        for ch in trimmed.chars() {
            let cw = char_width_factor(ch) * font_size;
            if !current.is_empty() && current_w + cw > max_width {
                result.push(current.trim_end().to_string());
                current.clear();
                current_w = 0.0;
                if ch.is_ascii_whitespace() {
                    continue;
                }
            }
            current.push(ch);
            current_w += cw;
        }
        if !current.trim().is_empty() {
            result.push(current.trim().to_string());
        }
    }
    if result.is_empty() {
        result.push(text.trim().to_string());
    }
    result
}
