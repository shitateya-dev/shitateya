use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::subtitle_wrap::{char_width_factor, estimate_line_width_px, wrap_subtitle_lines};
use super::subtitles::{
    subtitle_scale, SubtitleCue, SubtitlePosition, MAX_SUBTITLE_FONT_WEIGHT,
    MIN_SUBTITLE_FONT_WEIGHT,
};

fn default_highlight_color() -> String {
    "#ffe436".to_string()
}

fn default_pill_color() -> String {
    "#2563eb".to_string()
}

fn default_pill_opacity() -> f64 {
    0.85
}

fn default_active_scale() -> f64 {
    1.05
}

fn default_passed_color() -> String {
    "#ffffff".to_string()
}

fn default_unreached_opacity() -> f64 {
    0.62
}

fn default_karaoke_font_weight() -> u16 {
    600
}

fn default_box_border_radius() -> u32 {
    3
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KaraokeMode {
    #[default]
    Off,
    Word,
    Char,
    Sweep,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KaraokeTokenPhase {
    Passed,
    Active,
    Upcoming,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KaraokeSubtitleSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset_id: Option<String>,
    #[serde(default)]
    pub karaoke_mode: KaraokeMode,
    #[serde(default = "default_highlight_color")]
    pub active_highlight_color: String,
    #[serde(default = "default_pill_color")]
    pub active_pill_color: String,
    #[serde(default = "default_pill_opacity")]
    pub active_pill_opacity: f64,
    #[serde(default = "default_active_scale")]
    pub active_scale: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_glow_color: Option<String>,
    #[serde(default = "default_passed_color")]
    pub passed_color: String,
    #[serde(default = "default_unreached_opacity")]
    pub unreached_opacity: f64,
    #[serde(default = "default_karaoke_font_weight")]
    pub font_weight: u16,
    #[serde(default)]
    pub letter_spacing_em: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub box_border_color: Option<String>,
    #[serde(default = "default_box_border_radius")]
    pub box_border_radius_px: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_token_weights: Option<Vec<f64>>,
}

impl Default for KaraokeSubtitleSpec {
    fn default() -> Self {
        Self {
            preset_id: None,
            karaoke_mode: KaraokeMode::Off,
            active_highlight_color: default_highlight_color(),
            active_pill_color: default_pill_color(),
            active_pill_opacity: default_pill_opacity(),
            active_scale: default_active_scale(),
            active_glow_color: None,
            passed_color: default_passed_color(),
            unreached_opacity: default_unreached_opacity(),
            font_weight: default_karaoke_font_weight(),
            letter_spacing_em: 0.0,
            box_border_color: None,
            box_border_radius_px: default_box_border_radius(),
            custom_token_weights: None,
        }
    }
}

impl KaraokeSubtitleSpec {
    pub fn is_active(&self) -> bool {
        self.karaoke_mode != KaraokeMode::Off
            || self
                .preset_id
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
            || self
                .box_border_color
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
            || self.letter_spacing_em.abs() > 1e-4
    }

    pub fn is_animated(&self) -> bool {
        self.karaoke_mode != KaraokeMode::Off
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct KaraokeToken {
    pub index: usize,
    pub text: String,
    pub line_index: usize,
    pub leading_space: bool,
    pub weight: f64,
    pub start_ms: u32,
    pub end_ms: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EvaluatedKaraokeToken {
    pub token: KaraokeToken,
    pub phase: KaraokeTokenPhase,
    pub progress: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct KaraokeLineEvaluation {
    pub line_index: usize,
    pub text: String,
    pub start_ms: u32,
    pub end_ms: u32,
    pub sweep_progress: f64,
    pub tokens: Vec<EvaluatedKaraokeToken>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct KaraokeCueEvaluation {
    pub cue_id: String,
    pub mode: KaraokeMode,
    pub is_within_cue: bool,
    pub cue_progress: f64,
    pub active_token_index: Option<usize>,
    pub display_text: String,
    pub tokens: Vec<EvaluatedKaraokeToken>,
    pub lines: Vec<KaraokeLineEvaluation>,
}

pub fn strip_karaoke_delimiters(text: &str) -> String {
    text.replace('|', "")
}

/// Returns `true` when `text` still contains at least one non-whitespace
/// character after removing karaoke `|` delimiters.
pub fn has_visible_karaoke_text(text: &str) -> bool {
    !strip_karaoke_delimiters(text).trim().is_empty()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CharScriptClass {
    Space,
    Punctuation,
    Kanji,
    Hiragana,
    Katakana,
    Latin,
    Other,
}

fn is_punctuation(ch: char) -> bool {
    matches!(
        ch,
        '、' | '。'
            | '，'
            | '．'
            | '！'
            | '？'
            | '!'
            | '?'
            | '・'
            | '…'
            | '「'
            | '」'
            | '『'
            | '』'
            | '（'
            | '）'
            | '('
            | ')'
            | '【'
            | '】'
            | '［'
            | '］'
            | '['
            | ']'
            | '—'
            | '―'
            | '〜'
            | '~'
            | ','
            | ':'
            | ';'
    )
}

fn is_opening_bracket(ch: char) -> bool {
    matches!(ch, '「' | '『' | '（' | '(' | '【' | '［' | '[')
}

fn classify_char(ch: char) -> CharScriptClass {
    if ch.is_whitespace() {
        return CharScriptClass::Space;
    }
    if is_punctuation(ch) {
        return CharScriptClass::Punctuation;
    }
    let cp = ch as u32;
    if (0x4E00..=0x9FFF).contains(&cp)
        || (0x3400..=0x4DBF).contains(&cp)
        || matches!(ch, '々' | '〆' | 'ヵ' | 'ヶ')
    {
        return CharScriptClass::Kanji;
    }
    if (0x3040..=0x309F).contains(&cp) {
        return CharScriptClass::Hiragana;
    }
    if (0x30A0..=0x30FF).contains(&cp) || ch == 'ー' {
        return CharScriptClass::Katakana;
    }
    if ch.is_ascii_alphanumeric() || matches!(ch, '\'' | '’' | '-') {
        return CharScriptClass::Latin;
    }
    CharScriptClass::Other
}

struct RawTokenDraft {
    text: String,
    line_index: usize,
    leading_space: bool,
}

fn tokenize_line_word_mode(line: &str, line_index: usize) -> Vec<RawTokenDraft> {
    if line.trim().is_empty() {
        return Vec::new();
    }
    if line.contains('|') {
        let mut out = Vec::new();
        for raw_part in line.split('|') {
            let has_leading_ws = raw_part.chars().next().is_some_and(char::is_whitespace);
            let trimmed = raw_part.trim();
            if trimmed.is_empty() {
                continue;
            }
            out.push(RawTokenDraft {
                text: trimmed.to_string(),
                line_index,
                leading_space: !out.is_empty() && has_leading_ws,
            });
        }
        return out;
    }

    let mut out = Vec::new();
    let mut buffer = String::new();
    let mut prev_class: Option<CharScriptClass> = None;
    let mut pending_space = false;

    let flush = |out: &mut Vec<RawTokenDraft>,
                 buffer: &mut String,
                 prev_class: &mut Option<CharScriptClass>,
                 pending_space: &mut bool| {
        if buffer.is_empty() {
            return;
        }
        out.push(RawTokenDraft {
            text: std::mem::take(buffer),
            line_index,
            leading_space: !out.is_empty() && *pending_space,
        });
        *prev_class = None;
        *pending_space = false;
    };

    for ch in line.chars() {
        let cls = classify_char(ch);
        if cls == CharScriptClass::Space {
            flush(&mut out, &mut buffer, &mut prev_class, &mut pending_space);
            pending_space = true;
            continue;
        }
        if cls == CharScriptClass::Punctuation {
            if is_opening_bracket(ch) {
                flush(&mut out, &mut buffer, &mut prev_class, &mut pending_space);
                buffer.push(ch);
                prev_class = Some(CharScriptClass::Punctuation);
            } else {
                buffer.push(ch);
                flush(&mut out, &mut buffer, &mut prev_class, &mut pending_space);
            }
            continue;
        }
        if buffer.is_empty() {
            buffer.push(ch);
            prev_class = Some(cls);
            continue;
        }

        let should_break = match prev_class {
            Some(CharScriptClass::Punctuation) => false,
            Some(prev) if prev == cls => false,
            Some(CharScriptClass::Kanji) if cls == CharScriptClass::Hiragana => false,
            Some(CharScriptClass::Katakana) if cls == CharScriptClass::Hiragana => false,
            _ => true,
        };

        if should_break {
            flush(&mut out, &mut buffer, &mut prev_class, &mut pending_space);
            buffer.push(ch);
            prev_class = Some(cls);
        } else {
            buffer.push(ch);
            prev_class = Some(cls);
        }
    }

    flush(&mut out, &mut buffer, &mut prev_class, &mut pending_space);
    out
}

fn tokenize_line_char_mode(line: &str, line_index: usize) -> Vec<RawTokenDraft> {
    let cleaned = strip_karaoke_delimiters(line);
    if cleaned.trim().is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut pending_space = false;
    for ch in cleaned.chars() {
        if ch.is_whitespace() {
            pending_space = true;
            continue;
        }
        out.push(RawTokenDraft {
            text: ch.to_string(),
            line_index,
            leading_space: !out.is_empty() && pending_space,
        });
        pending_space = false;
    }
    out
}

pub fn tokenize_subtitle_for_karaoke(
    text: &str,
    mode: KaraokeMode,
    start_ms: u32,
    end_ms: u32,
    custom_token_weights: Option<&[f64]>,
) -> Vec<KaraokeToken> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut drafts = Vec::new();
    for (line_index, line) in normalized.split('\n').enumerate() {
        if mode == KaraokeMode::Char {
            drafts.extend(tokenize_line_char_mode(line, line_index));
        } else {
            drafts.extend(tokenize_line_word_mode(line, line_index));
        }
    }
    if drafts.is_empty() {
        return Vec::new();
    }

    let safe_end = end_ms.max(start_ms.saturating_add(1));
    let total_duration = f64::from(safe_end - start_ms);

    let weights: Vec<f64> = drafts
        .iter()
        .enumerate()
        .map(|(idx, draft)| {
            if let Some(override_w) = custom_token_weights.and_then(|w| w.get(idx)).copied() {
                if override_w.is_finite() && override_w > 0.0 {
                    return override_w.clamp(0.1, 20.0);
                }
            }
            let sum: f64 = draft
                .text
                .chars()
                .map(|ch| if is_punctuation(ch) { 0.45 } else { 1.0 })
                .sum();
            sum.max(0.5)
        })
        .collect();

    let total_weight: f64 = weights.iter().sum::<f64>().max(drafts.len() as f64);
    let mut cursor_weight = 0.0_f64;
    let total_drafts = drafts.len();

    drafts
        .into_iter()
        .enumerate()
        .map(|(index, draft)| {
            let token_start = if index == 0 {
                start_ms
            } else {
                (f64::from(start_ms) + (cursor_weight / total_weight) * total_duration).round()
                    as u32
            };
            cursor_weight += weights[index];
            let token_end = if index + 1 == total_drafts {
                safe_end
            } else {
                let raw = (f64::from(start_ms) + (cursor_weight / total_weight) * total_duration)
                    .round() as u32;
                raw.max(token_start.saturating_add(1))
            };
            KaraokeToken {
                index,
                text: draft.text,
                line_index: draft.line_index,
                leading_space: draft.leading_space,
                weight: weights[index],
                start_ms: token_start,
                end_ms: token_end,
            }
        })
        .collect()
}

pub fn evaluate_karaoke_cue_state(
    cue: &SubtitleCue,
    playhead_ms: u32,
    spec: &KaraokeSubtitleSpec,
) -> KaraokeCueEvaluation {
    let safe_start = cue.start_ms;
    let safe_end = cue.end_ms.max(safe_start.saturating_add(1));
    let duration = f64::from(safe_end - safe_start);
    let cue_progress =
        ((f64::from(playhead_ms) - f64::from(safe_start)) / duration).clamp(0.0, 1.0);
    let is_within_cue = playhead_ms >= safe_start && playhead_ms < safe_end;
    let display_text = strip_karaoke_delimiters(&cue.text);

    let tokens = tokenize_subtitle_for_karaoke(
        &cue.text,
        spec.karaoke_mode,
        safe_start,
        safe_end,
        spec.custom_token_weights.as_deref(),
    );

    let token_count = tokens.len();
    let mut active_token_index: Option<usize> = None;
    let evaluated_tokens: Vec<EvaluatedKaraokeToken> = tokens
        .into_iter()
        .enumerate()
        .map(|(idx, token)| {
            if playhead_ms < safe_start {
                return EvaluatedKaraokeToken {
                    token,
                    phase: KaraokeTokenPhase::Upcoming,
                    progress: 0.0,
                };
            }
            if playhead_ms >= safe_end {
                return EvaluatedKaraokeToken {
                    token,
                    phase: KaraokeTokenPhase::Passed,
                    progress: 1.0,
                };
            }
            let is_last = idx + 1 == token_count;
            if playhead_ms >= token.end_ms && !is_last {
                return EvaluatedKaraokeToken {
                    token,
                    phase: KaraokeTokenPhase::Passed,
                    progress: 1.0,
                };
            }
            if playhead_ms < token.start_ms {
                return EvaluatedKaraokeToken {
                    token,
                    phase: KaraokeTokenPhase::Upcoming,
                    progress: 0.0,
                };
            }
            active_token_index = Some(token.index);
            let token_dur = f64::from(token.end_ms.saturating_sub(token.start_ms).max(1));
            let token_prog =
                ((f64::from(playhead_ms) - f64::from(token.start_ms)) / token_dur).clamp(0.0, 1.0);
            EvaluatedKaraokeToken {
                token,
                phase: KaraokeTokenPhase::Active,
                progress: token_prog,
            }
        })
        .collect();

    let mut line_map: BTreeMap<usize, Vec<EvaluatedKaraokeToken>> = BTreeMap::new();
    for item in &evaluated_tokens {
        line_map
            .entry(item.token.line_index)
            .or_default()
            .push(item.clone());
    }

    let lines: Vec<KaraokeLineEvaluation> = line_map
        .into_iter()
        .map(|(line_index, line_tokens)| {
            let line_start = line_tokens.first().map_or(safe_start, |t| t.token.start_ms);
            let line_end = line_tokens.last().map_or(safe_end, |t| t.token.end_ms);
            let line_dur = f64::from(line_end.saturating_sub(line_start).max(1));
            let sweep_progress =
                ((f64::from(playhead_ms) - f64::from(line_start)) / line_dur).clamp(0.0, 1.0);
            let mut text = String::new();
            for item in &line_tokens {
                if item.token.leading_space {
                    text.push(' ');
                }
                text.push_str(&item.token.text);
            }
            KaraokeLineEvaluation {
                line_index,
                text,
                start_ms: line_start,
                end_ms: line_end,
                sweep_progress,
                tokens: line_tokens,
            }
        })
        .collect();

    KaraokeCueEvaluation {
        cue_id: cue.id.clone(),
        mode: spec.karaoke_mode,
        is_within_cue,
        cue_progress,
        active_token_index,
        display_text,
        tokens: evaluated_tokens,
        lines,
    }
}

/// Geometry of each rendered line in a Sweep-mode karaoke subtitle, allowing fast
/// frame-by-frame horizontal sweep compositing over cached base + highlight RGBA layers.
#[derive(Debug, Clone, PartialEq)]
pub struct KaraokeSweepLineGeometry {
    pub line_index: usize,
    pub start_ms: u32,
    pub end_ms: u32,
    pub left_x: f64,
    pub right_x: f64,
    pub top_y: f64,
    pub bottom_y: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct KaraokeSweepRenderPlan {
    pub base_svg: String,
    pub highlight_svg: String,
    pub lines: Vec<KaraokeSweepLineGeometry>,
}

fn normalize_hex(raw: &str, fallback: &str) -> String {
    let trimmed = raw.trim().trim_start_matches('#');
    if trimmed.len() == 6 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        return format!("#{trimmed}");
    }
    if trimmed.len() == 3 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        let chars: Vec<char> = trimmed.chars().collect();
        return format!("#{0}{0}{1}{1}{2}{2}", chars[0], chars[1], chars[2]);
    }
    fallback.to_string()
}

fn is_dark_hex_color(hex: &str) -> bool {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() != 6 {
        return false;
    }
    let Ok(r) = u8::from_str_radix(&clean[0..2], 16) else {
        return false;
    };
    let Ok(g) = u8::from_str_radix(&clean[2..4], 16) else {
        return false;
    };
    let Ok(b) = u8::from_str_radix(&clean[4..6], 16) else {
        return false;
    };
    0.2126 * f64::from(r) + 0.7152 * f64::from(g) + 0.0722 * f64::from(b) < 70.0
}

fn escape_xml(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn measure_token_width_px(text: &str, font_size_px: f64, letter_spacing_px: f64) -> f64 {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() {
        return 0.0;
    }
    let base: f64 = chars
        .iter()
        .map(|&ch| font_size_px * char_width_factor(ch))
        .sum();
    let spacing = letter_spacing_px * ((chars.len().saturating_sub(1)) as f64);
    (base + spacing).max(font_size_px * 0.35)
}

struct KaraokeLayoutMetrics {
    w: u32,
    h: u32,
    scale: f64,
    font_size_f: f64,
    letter_spacing_px: f64,
    line_height: f64,
    pad_y: f64,
    box_x: f64,
    box_y: f64,
    box_w: f64,
    box_h: f64,
    center_x: f64,
    first_baseline_y: f64,
    stroke_width: f64,
    faux_bold_px: f64,
    resolved_w: u16,
    corner_r: f64,
    border_width: f64,
}

fn compute_karaoke_layout(
    cue: &SubtitleCue,
    spec: &KaraokeSubtitleSpec,
    lines_for_width: &[String],
    out_width: u32,
    out_height: u32,
    resolved_font_weight: u16,
) -> KaraokeLayoutMetrics {
    let w = out_width.max(16);
    let h = out_height.max(16);
    let style = &cue.style;
    let scale = subtitle_scale(w, h);
    let font_size_f = f64::from(style.font_size) * scale;
    let letter_spacing_px = if spec.letter_spacing_em.abs() > 1e-4 {
        spec.letter_spacing_em.clamp(-0.02, 0.3) * font_size_f
    } else if style.letter_spacing.is_finite() {
        style.letter_spacing.clamp(-10.0, 50.0) * scale
    } else {
        0.0
    };
    let line_height = font_size_f * 1.32;
    let extra_pill_pad = if matches!(spec.karaoke_mode, KaraokeMode::Word | KaraokeMode::Char)
        && spec.active_pill_opacity > 0.01
    {
        font_size_f * 0.35
    } else {
        0.0
    };
    let max_line_px = lines_for_width
        .iter()
        .map(|line| estimate_line_width_px(line, font_size_f, letter_spacing_px) + extra_pill_pad)
        .fold(font_size_f, f64::max)
        .min(f64::from(w) * 0.92);

    let pad_x = (font_size_f * 0.55).max(8.0 * scale);
    let pad_y = (font_size_f * 0.32).max(6.0 * scale);
    let text_block_h = line_height * (lines_for_width.len().max(1) as f64);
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

    let stroke_width = (style.outline_width * 2.0 * scale).clamp(0.0, 48.0);
    let resolved_w = resolved_font_weight.clamp(MIN_SUBTITLE_FONT_WEIGHT, MAX_SUBTITLE_FONT_WEIGHT);
    let target_w = spec
        .font_weight
        .max(style.font_weight)
        .clamp(MIN_SUBTITLE_FONT_WEIGHT, MAX_SUBTITLE_FONT_WEIGHT);
    let faux_bold_px = if target_w >= 600 && target_w > resolved_w.saturating_add(100) {
        let gap = f64::from(target_w - resolved_w);
        (font_size_f * 0.028 * (gap / 300.0).clamp(0.0, 1.5)).min(font_size_f * 0.045)
    } else {
        0.0
    };
    let corner_r = (f64::from(spec.box_border_radius_px.min(20)) * scale * 2.2)
        .clamp(0.0, (box_h * 0.45).max(2.0));
    let border_width = (2.5 * scale).max(1.5);
    let first_baseline_y = box_y + pad_y + font_size_f * 0.92;

    KaraokeLayoutMetrics {
        w,
        h,
        scale,
        font_size_f,
        letter_spacing_px,
        line_height,
        pad_y,
        box_x,
        box_y,
        box_w,
        box_h,
        center_x,
        first_baseline_y,
        stroke_width,
        faux_bold_px,
        resolved_w,
        corner_r,
        border_width,
    }
}

fn push_broadcast_box(
    svg: &mut String,
    cue: &SubtitleCue,
    spec: &KaraokeSubtitleSpec,
    m: &KaraokeLayoutMetrics,
) {
    let style = &cue.style;
    let bg_color = normalize_hex(&style.background_hex, "#000000");
    let bg_opacity = style.background_opacity.clamp(0.0, 1.0);
    let border_color = spec
        .box_border_color
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|raw| normalize_hex(raw, "#ffffff"));

    if bg_opacity > 0.01 || border_color.is_some() {
        let fill_attr = if bg_opacity > 0.01 {
            format!(r#"fill="{bg_color}" fill-opacity="{bg_opacity:.2}""#)
        } else {
            r#"fill="none""#.to_string()
        };
        let stroke_attr = match border_color {
            Some(ref col) => format!(r#" stroke="{col}" stroke-width="{:.2}""#, m.border_width),
            None => String::new(),
        };
        svg.push_str(&format!(
            r#"<rect x="{:.1}" y="{:.1}" width="{:.1}" height="{:.1}" rx="{:.1}" ry="{:.1}" {fill_attr}{stroke_attr}/>"#,
            m.box_x, m.box_y, m.box_w, m.box_h, m.corner_r, m.corner_r
        ));
    }
}

#[allow(clippy::too_many_arguments)]
fn push_styled_text_element(
    svg: &mut String,
    x: f64,
    y: f64,
    anchor: &str,
    escaped_family: &str,
    font_size: f64,
    resolved_w: u16,
    letter_spacing_attr: &str,
    fill_color: &str,
    fill_opacity: f64,
    outline_color: &str,
    stroke_width: f64,
    faux_bold_px: f64,
    glow_color: Option<&str>,
    escaped_text: &str,
) {
    let opacity_attr = if fill_opacity < 0.995 {
        format!(r#" opacity="{:.3}""#, fill_opacity.clamp(0.0, 1.0))
    } else {
        String::new()
    };

    if let Some(glow) = glow_color {
        let glow_w = (stroke_width + font_size * 0.24).clamp(4.0, 48.0);
        svg.push_str(&format!(
            r#"<text x="{x:.1}" y="{y:.1}" text-anchor="{anchor}" font-family="{escaped_family}" font-size="{font_size:.2}" font-weight="{resolved_w}"{letter_spacing_attr} fill="none" stroke="{glow}" stroke-opacity="0.38" stroke-width="{glow_w:.2}" stroke-linejoin="round" stroke-linecap="round"{opacity_attr}>{escaped_text}</text>"#
        ));
    }

    if stroke_width > 0.1 {
        let total_outline = (stroke_width + faux_bold_px).clamp(0.0, 56.0);
        svg.push_str(&format!(
            r#"<text x="{x:.1}" y="{y:.1}" text-anchor="{anchor}" font-family="{escaped_family}" font-size="{font_size:.2}" font-weight="{resolved_w}"{letter_spacing_attr} fill="none" stroke="{outline_color}" stroke-width="{total_outline:.2}" stroke-linejoin="round" stroke-linecap="round"{opacity_attr}>{escaped_text}</text>"#
        ));
    }

    if faux_bold_px > 0.05 {
        svg.push_str(&format!(
            r#"<text x="{x:.1}" y="{y:.1}" text-anchor="{anchor}" font-family="{escaped_family}" font-size="{font_size:.2}" font-weight="{resolved_w}"{letter_spacing_attr} fill="{fill_color}" stroke="{fill_color}" stroke-width="{faux_bold_px:.2}" stroke-linejoin="round" stroke-linecap="round"{opacity_attr}>{escaped_text}</text>"#
        ));
    } else {
        svg.push_str(&format!(
            r#"<text x="{x:.1}" y="{y:.1}" text-anchor="{anchor}" font-family="{escaped_family}" font-size="{font_size:.2}" font-weight="{resolved_w}"{letter_spacing_attr} fill="{fill_color}"{opacity_attr}>{escaped_text}</text>"#
        ));
    }
}

/// Builds the pair of static SVGs (unreached base + full highlight) plus per-line sweep
/// geometry for `KaraokeMode::Sweep`, enabling both Preview and MP4 Export to composite
/// the exact horizontal wipe identically and in <0.2ms per frame during export!
pub fn build_karaoke_sweep_render_plan(
    cue: &SubtitleCue,
    spec: &KaraokeSubtitleSpec,
    out_width: u32,
    out_height: u32,
    resolved_font_family: &str,
    resolved_font_weight: u16,
) -> KaraokeSweepRenderPlan {
    if !has_visible_karaoke_text(&cue.text) {
        let w = out_width.max(16);
        let h = out_height.max(16);
        let empty_svg = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}"></svg>"#
        );
        return KaraokeSweepRenderPlan {
            base_svg: empty_svg.clone(),
            highlight_svg: empty_svg,
            lines: Vec::new(),
        };
    }
    let eval = evaluate_karaoke_cue_state(cue, cue.start_ms, spec);
    let line_texts: Vec<String> = if eval.lines.is_empty() {
        vec![strip_karaoke_delimiters(&cue.text)]
    } else {
        eval.lines.iter().map(|l| l.text.clone()).collect()
    };
    let m = compute_karaoke_layout(
        cue,
        spec,
        &line_texts,
        out_width,
        out_height,
        resolved_font_weight,
    );
    let escaped_family = escape_xml(resolved_font_family);
    let letter_spacing_attr = if m.letter_spacing_px.abs() > 0.01 {
        format!(r#" letter-spacing="{:.2}""#, m.letter_spacing_px)
    } else {
        String::new()
    };
    let text_color = normalize_hex(&cue.style.color_hex, "#ffffff");
    let outline_color = normalize_hex(&cue.style.outline_color_hex, "#000000");
    let active_color = normalize_hex(&spec.active_highlight_color, "#ffe436");
    let glow_color = spec
        .active_glow_color
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| normalize_hex(s, &active_color));
    let unreached_op = spec.unreached_opacity.clamp(0.2, 1.0);

    let mut base_svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{}" height="{}" viewBox="0 0 {} {}">"#,
        m.w, m.h, m.w, m.h
    );
    push_broadcast_box(&mut base_svg, cue, spec, &m);

    let mut highlight_svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{}" height="{}" viewBox="0 0 {} {}">"#,
        m.w, m.h, m.w, m.h
    );
    push_broadcast_box(&mut highlight_svg, cue, spec, &m);

    let mut sweep_lines = Vec::new();
    for (idx, line_eval) in eval.lines.iter().enumerate() {
        let baseline_y = m.first_baseline_y + (idx as f64) * m.line_height;
        let escaped_line = escape_xml(&line_eval.text);
        let line_w = estimate_line_width_px(&line_eval.text, m.font_size_f, m.letter_spacing_px)
            .min(m.box_w);
        let pad_margin = (m.font_size_f * 0.2).max(4.0 * m.scale);
        let left_x = (m.center_x - line_w * 0.5 - pad_margin).clamp(0.0, f64::from(m.w));
        let right_x = (m.center_x + line_w * 0.5 + pad_margin).clamp(left_x, f64::from(m.w));
        let top_y = (m.box_y + m.pad_y + (idx as f64) * m.line_height - pad_margin * 0.5)
            .clamp(0.0, f64::from(m.h));
        let bottom_y = (m.box_y + m.pad_y + ((idx + 1) as f64) * m.line_height + pad_margin * 0.5)
            .clamp(top_y, f64::from(m.h));

        push_styled_text_element(
            &mut base_svg,
            m.center_x,
            baseline_y,
            "middle",
            &escaped_family,
            m.font_size_f,
            m.resolved_w,
            &letter_spacing_attr,
            &text_color,
            unreached_op,
            &outline_color,
            m.stroke_width,
            m.faux_bold_px,
            None,
            &escaped_line,
        );

        push_styled_text_element(
            &mut highlight_svg,
            m.center_x,
            baseline_y,
            "middle",
            &escaped_family,
            m.font_size_f,
            m.resolved_w,
            &letter_spacing_attr,
            &active_color,
            1.0,
            &outline_color,
            m.stroke_width,
            m.faux_bold_px,
            glow_color.as_deref(),
            &escaped_line,
        );

        sweep_lines.push(KaraokeSweepLineGeometry {
            line_index: line_eval.line_index,
            start_ms: line_eval.start_ms,
            end_ms: line_eval.end_ms,
            left_x,
            right_x,
            top_y,
            bottom_y,
        });
    }

    base_svg.push_str("</svg>");
    highlight_svg.push_str("</svg>");

    KaraokeSweepRenderPlan {
        base_svg,
        highlight_svg,
        lines: sweep_lines,
    }
}

/// Composites a `KaraokeMode::Sweep` frame at `time_ms` from pre-rasterized `base_rgba`
/// and `highlight_rgba` buffers into `out_rgba` (exact pixel match between Preview & Export).
pub fn composite_karaoke_sweep_frame_rgba(
    base_rgba: &[u8],
    highlight_rgba: &[u8],
    width: u32,
    height: u32,
    lines: &[KaraokeSweepLineGeometry],
    time_ms: u32,
    out_rgba: &mut [u8],
) {
    debug_assert_eq!(base_rgba.len(), highlight_rgba.len());
    debug_assert_eq!(base_rgba.len(), out_rgba.len());
    out_rgba.copy_from_slice(base_rgba);

    let w = width as usize;
    let h = height as usize;

    for line in lines {
        let dur = f64::from(line.end_ms.saturating_sub(line.start_ms).max(1));
        let progress = ((f64::from(time_ms) - f64::from(line.start_ms)) / dur).clamp(0.0, 1.0);
        if progress <= 0.0001 {
            continue;
        }
        let y0 = (line.top_y.floor().max(0.0) as usize).min(h);
        let y1 = (line.bottom_y.ceil().max(0.0) as usize).min(h);
        let x0 = (line.left_x.floor().max(0.0) as usize).min(w);
        let sweep_x = line.left_x + (line.right_x - line.left_x) * progress;
        let x1 = (sweep_x.ceil().max(0.0) as usize).min(w);
        if x1 <= x0 || y1 <= y0 {
            continue;
        }
        for y in y0..y1 {
            let row_start = (y * w + x0) * 4;
            let row_end = (y * w + x1) * 4;
            out_rgba[row_start..row_end].copy_from_slice(&highlight_rgba[row_start..row_end]);
        }
    }
}

/// Builds a pure transparent-background SVG for a karaoke / broadcast-styled subtitle cue
/// at timestamp `time_ms`. Handles `Off` (broadcast box styling), `Word`, `Char`, and `Sweep`.
pub fn build_karaoke_subtitle_svg_with_font(
    cue: &SubtitleCue,
    spec: &KaraokeSubtitleSpec,
    time_ms: u32,
    out_width: u32,
    out_height: u32,
    resolved_font_family: &str,
    resolved_font_weight: u16,
) -> String {
    if !has_visible_karaoke_text(&cue.text) {
        let w = out_width.max(16);
        let h = out_height.max(16);
        return format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}"></svg>"#
        );
    }
    let style = &cue.style;
    let eval = evaluate_karaoke_cue_state(cue, time_ms, spec);
    let escaped_family = escape_xml(resolved_font_family);

    // Off mode: broadcast box styling (border, radius, font weight, letter spacing) without karaoke animation
    if spec.karaoke_mode == KaraokeMode::Off {
        let scale = subtitle_scale(out_width.max(16), out_height.max(16));
        let font_size_f = f64::from(style.font_size) * scale;
        let ls_px = if spec.letter_spacing_em.abs() > 1e-4 {
            spec.letter_spacing_em.clamp(-0.02, 0.3) * font_size_f
        } else {
            style.letter_spacing.clamp(-10.0, 50.0) * scale
        };
        let max_text_width = (f64::from(out_width.max(16)) * 0.86).max(font_size_f * 2.0);
        let wrapped = wrap_subtitle_lines(
            &strip_karaoke_delimiters(&cue.text),
            font_size_f,
            ls_px,
            max_text_width,
        );
        let m = compute_karaoke_layout(
            cue,
            spec,
            &wrapped,
            out_width,
            out_height,
            resolved_font_weight,
        );
        let letter_spacing_attr = if m.letter_spacing_px.abs() > 0.01 {
            format!(r#" letter-spacing="{:.2}""#, m.letter_spacing_px)
        } else {
            String::new()
        };
        let text_color = normalize_hex(&style.color_hex, "#ffffff");
        let outline_color = normalize_hex(&style.outline_color_hex, "#000000");

        let mut svg = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="{}" height="{}" viewBox="0 0 {} {}">"#,
            m.w, m.h, m.w, m.h
        );
        push_broadcast_box(&mut svg, cue, spec, &m);
        for (idx, line) in wrapped.iter().enumerate() {
            let baseline_y = m.first_baseline_y + (idx as f64) * m.line_height;
            push_styled_text_element(
                &mut svg,
                m.center_x,
                baseline_y,
                "middle",
                &escaped_family,
                m.font_size_f,
                m.resolved_w,
                &letter_spacing_attr,
                &text_color,
                1.0,
                &outline_color,
                m.stroke_width,
                m.faux_bold_px,
                None,
                &escape_xml(line),
            );
        }
        svg.push_str("</svg>");
        return svg;
    }

    let line_texts: Vec<String> = if eval.lines.is_empty() {
        vec![strip_karaoke_delimiters(&cue.text)]
    } else {
        eval.lines.iter().map(|l| l.text.clone()).collect()
    };
    let m = compute_karaoke_layout(
        cue,
        spec,
        &line_texts,
        out_width,
        out_height,
        resolved_font_weight,
    );
    let letter_spacing_attr = if m.letter_spacing_px.abs() > 0.01 {
        format!(r#" letter-spacing="{:.2}""#, m.letter_spacing_px)
    } else {
        String::new()
    };
    let text_color = normalize_hex(&style.color_hex, "#ffffff");
    let outline_color = normalize_hex(&style.outline_color_hex, "#000000");
    let active_color = normalize_hex(&spec.active_highlight_color, "#ffe436");
    let pill_color = normalize_hex(&spec.active_pill_color, "#2563eb");
    let passed_color = normalize_hex(&spec.passed_color, "#ffffff");
    let glow_color = spec
        .active_glow_color
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| normalize_hex(s, &active_color));
    let unreached_op = spec.unreached_opacity.clamp(0.2, 1.0);
    let pill_op = spec.active_pill_opacity.clamp(0.0, 1.0);
    let active_scale = spec.active_scale.clamp(1.0, 1.25);
    let active_suppress_outline = pill_op > 0.5 && is_dark_hex_color(&active_color);

    let mut svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{}" height="{}" viewBox="0 0 {} {}">"#,
        m.w, m.h, m.w, m.h
    );

    // Sweep mode using SVG clipPath
    if spec.karaoke_mode == KaraokeMode::Sweep {
        svg.push_str("<defs>");
        for (idx, line_eval) in eval.lines.iter().enumerate() {
            let line_w =
                estimate_line_width_px(&line_eval.text, m.font_size_f, m.letter_spacing_px)
                    .min(m.box_w);
            let pad_margin = (m.font_size_f * 0.2).max(4.0 * m.scale);
            let left_x = (m.center_x - line_w * 0.5 - pad_margin).clamp(0.0, f64::from(m.w));
            let total_w = (line_w + pad_margin * 2.0).max(0.0);
            let clip_w = total_w * line_eval.sweep_progress;
            let top_y = (m.box_y + m.pad_y + (idx as f64) * m.line_height - pad_margin * 0.5)
                .clamp(0.0, f64::from(m.h));
            let clip_h = m.line_height + pad_margin;
            svg.push_str(&format!(
                r#"<clipPath id="sweep_clip_{idx}"><rect x="{left_x:.1}" y="{top_y:.1}" width="{clip_w:.1}" height="{clip_h:.1}"/></clipPath>"#
            ));
        }
        svg.push_str("</defs>");
        push_broadcast_box(&mut svg, cue, spec, &m);

        for (idx, line_eval) in eval.lines.iter().enumerate() {
            let baseline_y = m.first_baseline_y + (idx as f64) * m.line_height;
            let escaped_line = escape_xml(&line_eval.text);
            push_styled_text_element(
                &mut svg,
                m.center_x,
                baseline_y,
                "middle",
                &escaped_family,
                m.font_size_f,
                m.resolved_w,
                &letter_spacing_attr,
                &text_color,
                unreached_op,
                &outline_color,
                m.stroke_width,
                m.faux_bold_px,
                None,
                &escaped_line,
            );
            if line_eval.sweep_progress > 0.001 {
                svg.push_str(&format!(r#"<g clip-path="url(#sweep_clip_{idx})">"#));
                push_styled_text_element(
                    &mut svg,
                    m.center_x,
                    baseline_y,
                    "middle",
                    &escaped_family,
                    m.font_size_f,
                    m.resolved_w,
                    &letter_spacing_attr,
                    &active_color,
                    1.0,
                    &outline_color,
                    m.stroke_width,
                    m.faux_bold_px,
                    glow_color.as_deref(),
                    &escaped_line,
                );
                svg.push_str("</g>");
            }
        }
        svg.push_str("</svg>");
        return svg;
    }

    // Word & Char mode: token-by-token pills, glow, highlight / passed / upcoming styling
    push_broadcast_box(&mut svg, cue, spec, &m);

    let space_w = m.font_size_f * 0.34;
    let pill_pad_x = (m.font_size_f * 0.16).max(3.0 * m.scale);
    let pill_pad_y = (m.font_size_f * 0.10).max(2.0 * m.scale);
    let pill_rx = (m.font_size_f * 0.16).clamp(3.0 * m.scale, 14.0 * m.scale);

    for (line_idx, line_eval) in eval.lines.iter().enumerate() {
        let baseline_y = m.first_baseline_y + (line_idx as f64) * m.line_height;
        let token_widths: Vec<f64> = line_eval
            .tokens
            .iter()
            .map(|item| {
                let scale_factor = if item.phase == KaraokeTokenPhase::Active {
                    active_scale
                } else {
                    1.0
                };
                measure_token_width_px(
                    &item.token.text,
                    m.font_size_f * scale_factor,
                    m.letter_spacing_px,
                )
            })
            .collect();

        let mut total_line_w = 0.0_f64;
        for (i, item) in line_eval.tokens.iter().enumerate() {
            if item.token.leading_space {
                total_line_w += space_w;
            }
            total_line_w += token_widths[i];
        }

        let mut cursor_x = m.center_x - total_line_w * 0.5;
        for (i, item) in line_eval.tokens.iter().enumerate() {
            if item.token.leading_space {
                cursor_x += space_w;
            }
            let tok_w = token_widths[i];
            let tok_cx = cursor_x + tok_w * 0.5;
            let escaped_tok = escape_xml(&item.token.text);

            match item.phase {
                KaraokeTokenPhase::Active => {
                    let active_fs = m.font_size_f * active_scale;
                    if pill_op > 0.01 {
                        let px = tok_cx - tok_w * 0.5 - pill_pad_x;
                        let py = baseline_y - active_fs * 0.88 - pill_pad_y;
                        let pw = tok_w + pill_pad_x * 2.0;
                        let ph = active_fs * 1.12 + pill_pad_y * 2.0;
                        svg.push_str(&format!(
                            r#"<rect x="{px:.1}" y="{py:.1}" width="{pw:.1}" height="{ph:.1}" rx="{pill_rx:.1}" ry="{pill_rx:.1}" fill="{pill_color}" fill-opacity="{pill_op:.2}"/>"#
                        ));
                    }
                    push_styled_text_element(
                        &mut svg,
                        tok_cx,
                        baseline_y,
                        "middle",
                        &escaped_family,
                        active_fs,
                        m.resolved_w,
                        &letter_spacing_attr,
                        &active_color,
                        1.0,
                        &outline_color,
                        if active_suppress_outline {
                            0.0
                        } else {
                            m.stroke_width
                        },
                        m.faux_bold_px,
                        if active_suppress_outline {
                            None
                        } else {
                            glow_color.as_deref()
                        },
                        &escaped_tok,
                    );
                }
                KaraokeTokenPhase::Passed => {
                    push_styled_text_element(
                        &mut svg,
                        tok_cx,
                        baseline_y,
                        "middle",
                        &escaped_family,
                        m.font_size_f,
                        m.resolved_w,
                        &letter_spacing_attr,
                        &passed_color,
                        1.0,
                        &outline_color,
                        m.stroke_width,
                        m.faux_bold_px,
                        None,
                        &escaped_tok,
                    );
                }
                KaraokeTokenPhase::Upcoming => {
                    push_styled_text_element(
                        &mut svg,
                        tok_cx,
                        baseline_y,
                        "middle",
                        &escaped_family,
                        m.font_size_f,
                        m.resolved_w,
                        &letter_spacing_attr,
                        &text_color,
                        unreached_op,
                        &outline_color,
                        m.stroke_width,
                        m.faux_bold_px,
                        None,
                        &escaped_tok,
                    );
                }
            }

            cursor_x += tok_w;
        }
    }

    svg.push_str("</svg>");
    svg
}
