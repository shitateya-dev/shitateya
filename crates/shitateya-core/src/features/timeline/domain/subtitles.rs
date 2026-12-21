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

    let mut filter = format!(
        "drawtext=text='{escaped_text}':fontsize={scaled_font_size}:fontcolor={color}:borderw={:.1}:bordercolor={border_color}:x='{x_expr}':y='{y_expr}':alpha='{alpha_expr}':enable='between(t,{start_sec:.3},{end_sec:.3})'",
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

fn normalize_ffmpeg_hex(raw: &str, fallback: &str) -> String {
    let hex = raw.trim().trim_start_matches('#').trim_start_matches("0x");
    if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        format!("0x{hex}")
    } else {
        fallback.to_string()
    }
}
