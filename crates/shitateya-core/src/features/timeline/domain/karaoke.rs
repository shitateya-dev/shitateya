use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::subtitle_wrap::{
    char_width_factor, estimate_line_width_px, is_line_end_prohibited, is_line_start_prohibited,
    wrap_subtitle_lines,
};
use super::subtitles::{
    split_typewriter_graphemes, subtitle_scale, SubtitleCue, SubtitlePosition, SubtitleStyle,
    MAX_SUBTITLE_FONT_WEIGHT, MAX_SUBTITLE_LETTER_SPACING, MIN_SUBTITLE_FONT_WEIGHT,
    MIN_SUBTITLE_LETTER_SPACING,
};

fn sanitize_f64(value: f64, fallback: f64, min: f64, max: f64) -> f64 {
    let out = if value.is_finite() {
        value.clamp(min, max)
    } else {
        fallback
    };
    if out == 0.0 {
        0.0
    } else {
        out
    }
}

#[inline]
fn normalize_zero_f64(value: f64) -> f64 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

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
            || (self.letter_spacing_em.is_finite() && self.letter_spacing_em.abs() > 1e-4)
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

#[derive(Debug, Clone, PartialEq, Eq)]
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
                let only_open_brackets =
                    !buffer.is_empty() && buffer.chars().all(is_opening_bracket);
                if !only_open_brackets {
                    flush(&mut out, &mut buffer, &mut prev_class, &mut pending_space);
                }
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
    for cluster in split_typewriter_graphemes(&cleaned) {
        if cluster.chars().all(char::is_whitespace) {
            pending_space = true;
            continue;
        }
        out.push(RawTokenDraft {
            text: cluster.to_string(),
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

    // Every weight is already clamped to a positive range, so the plain sum is the exact
    // denominator: flooring it at the token count would starve earlier tokens whenever the
    // total weight is below the token count (punctuation-heavy lines or small custom weights).
    let total_weight: f64 = weights.iter().sum::<f64>().max(f64::EPSILON);
    let mut cursor_weight = 0.0_f64;
    let total_drafts = drafts.len();
    let mut prev_end = start_ms;

    drafts
        .into_iter()
        .enumerate()
        .map(|(index, draft)| {
            let token_start = if index == 0 {
                start_ms
            } else {
                let raw_start = (f64::from(start_ms)
                    + (cursor_weight / total_weight) * total_duration)
                    .round() as u32;
                raw_start.clamp(prev_end, safe_end)
            };
            cursor_weight += weights[index];
            let token_end = if index + 1 == total_drafts {
                safe_end
            } else {
                let raw_end = (f64::from(start_ms)
                    + (cursor_weight / total_weight) * total_duration)
                    .round() as u32;
                raw_end
                    .max(token_start.saturating_add(1))
                    .clamp(token_start, safe_end)
            };
            prev_end = token_end;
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
    let duration = f64::from((safe_end - safe_start).max(1));
    let cue_progress = if playhead_ms >= safe_end {
        1.0
    } else {
        ((f64::from(playhead_ms) - f64::from(safe_start)) / duration).clamp(0.0, 1.0)
    };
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
            let sweep_progress = if playhead_ms >= line_end {
                1.0
            } else {
                ((f64::from(playhead_ms) - f64::from(line_start)) / line_dur).clamp(0.0, 1.0)
            };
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
    let trimmed = raw.trim();
    let hex = trimmed.strip_prefix('#').unwrap_or(trimmed);
    if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return format!("#{hex}");
    }
    if hex.len() == 3 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        let chars: Vec<char> = hex.chars().collect();
        return format!("#{0}{0}{1}{1}{2}{2}", chars[0], chars[1], chars[2]);
    }
    fallback.to_string()
}

fn is_dark_hex_color(hex: &str) -> bool {
    let clean = hex.trim().trim_start_matches('#');
    if !clean.is_ascii() || clean.len() != 6 {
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

fn is_xml10_valid_char(ch: char) -> bool {
    let cp = ch as u32;
    !matches!(cp, 0x00..=0x08 | 0x0B | 0x0C | 0x0E..=0x1F)
}

fn escape_xml(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if !is_xml10_valid_char(ch) {
            continue;
        }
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

pub(crate) fn effective_karaoke_letter_spacing_px(
    style: &SubtitleStyle,
    spec: &KaraokeSubtitleSpec,
    font_size_f: f64,
    scale: f64,
) -> f64 {
    let raw = if spec.letter_spacing_em.is_finite() && spec.letter_spacing_em.abs() > 1e-4 {
        spec.letter_spacing_em.clamp(-0.02, 0.3) * font_size_f
    } else if style.letter_spacing.is_finite() {
        style
            .letter_spacing
            .clamp(MIN_SUBTITLE_LETTER_SPACING, MAX_SUBTITLE_LETTER_SPACING)
            * scale
    } else {
        0.0
    };
    normalize_zero_f64(raw)
}

fn karaoke_pill_pad_x(spec: &KaraokeSubtitleSpec, font_size_f: f64, scale: f64) -> f64 {
    if matches!(spec.karaoke_mode, KaraokeMode::Word | KaraokeMode::Char)
        && sanitize_f64(spec.active_pill_opacity, 0.0, 0.0, 1.0) > 0.01
    {
        (font_size_f * 0.16).max(3.0 * scale)
    } else {
        0.0
    }
}

/// Estimates the worst-case horizontal pixel width of a karaoke line across all playback
/// timestamps, including `active_scale` expansion on the widest token and active pill padding.
fn estimate_karaoke_line_width_px(
    tokens: &[(&str, bool)],
    font_size_f: f64,
    letter_spacing_px: f64,
    spec: &KaraokeSubtitleSpec,
    scale: f64,
) -> f64 {
    if tokens.is_empty() {
        return 0.0;
    }
    let mut joined = String::new();
    for (idx, &(text, leading_space)) in tokens.iter().enumerate() {
        if idx > 0 && leading_space {
            joined.push(' ');
        }
        joined.push_str(text);
    }
    let plain_w = estimate_line_width_px(&joined, font_size_f, letter_spacing_px);
    if !matches!(spec.karaoke_mode, KaraokeMode::Word | KaraokeMode::Char) {
        return plain_w;
    }
    let space_w = font_size_f * 0.34;
    let active_scale = sanitize_f64(spec.active_scale, 1.0, 1.0, 1.25);
    let pill_pad_x = karaoke_pill_pad_x(spec, font_size_f, scale);

    let mut base_sum = 0.0_f64;
    let mut max_active_delta = 0.0_f64;
    for (idx, &(text, leading_space)) in tokens.iter().enumerate() {
        if idx > 0 && leading_space {
            base_sum += space_w;
        }
        let base_w = measure_token_width_px(text, font_size_f, letter_spacing_px);
        let active_w = measure_token_width_px(text, font_size_f * active_scale, letter_spacing_px);
        base_sum += base_w;
        max_active_delta = max_active_delta.max((active_w - base_w).max(0.0));
    }
    base_sum.max(plain_w) + max_active_delta + pill_pad_x * 2.0
}

fn compute_karaoke_safe_text_width(
    style: &SubtitleStyle,
    spec: &KaraokeSubtitleSpec,
    font_size_f: f64,
    scale: f64,
    target_w: u32,
    safe_width_ratio: f64,
) -> f64 {
    let pad_x = (font_size_f * 0.55).max(8.0 * scale);
    let border_w = if spec
        .box_border_color
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
    {
        (2.5 * scale).max(1.5)
    } else {
        0.0
    };
    let stroke_w =
        (sanitize_f64(style.outline_width, 0.0, 0.0, 24.0) * 2.0 * scale).clamp(0.0, 48.0);
    let glow_w = if spec.karaoke_mode != KaraokeMode::Off
        && spec
            .active_glow_color
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
    {
        (stroke_w + font_size_f * 0.24).clamp(4.0, 48.0)
    } else {
        0.0
    };
    let edge_overhang = ((stroke_w.max(glow_w) * 0.5) - pad_x).max(0.0) * 2.0 + border_w;
    (f64::from(target_w) * safe_width_ratio - pad_x * 2.0 - edge_overhang).max(font_size_f * 2.0)
}

fn is_char_mode_ascii_word_token(text: &str) -> bool {
    let mut chars = text.chars();
    let Some(ch) = chars.next() else {
        return false;
    };
    chars.next().is_none() && (ch.is_ascii_alphanumeric() || matches!(ch, '\'' | '’' | '-' | '_'))
}

/// Groups consecutive token indices into kinsoku-respecting clusters so line-end prohibited
/// opening brackets stay attached to the following token, line-start prohibited punctuation/small
/// kana stay attached to the preceding token, and `Char`-mode ASCII words stay intact.
fn build_karaoke_kinsoku_clusters(tokens: &[(&str, bool)], is_char_mode: bool) -> Vec<Vec<usize>> {
    let mut base: Vec<Vec<usize>> = Vec::with_capacity(tokens.len());
    if is_char_mode {
        for (idx, &(text, leading_space)) in tokens.iter().enumerate() {
            let can_join_ascii_word = !leading_space
                && is_char_mode_ascii_word_token(text)
                && base
                    .last()
                    .and_then(|c| c.last())
                    .is_some_and(|&prev_i| is_char_mode_ascii_word_token(tokens[prev_i].0));
            if can_join_ascii_word {
                base.last_mut().expect("non-empty").push(idx);
            } else {
                base.push(vec![idx]);
            }
        }
    } else {
        for idx in 0..tokens.len() {
            base.push(vec![idx]);
        }
    }

    // Pass 1: Line-end prohibition (attach pure opening-bracket clusters to the following cluster)
    let mut after_end: Vec<Vec<usize>> = Vec::with_capacity(base.len());
    let mut pending_prefix: Vec<usize> = Vec::new();
    for cluster in base {
        let is_end_prohibited = cluster.iter().all(|&i| {
            let t = tokens[i].0;
            !t.is_empty() && t.chars().all(is_line_end_prohibited)
        });
        if is_end_prohibited {
            pending_prefix.extend(cluster);
            continue;
        }
        if !pending_prefix.is_empty() {
            let mut merged = std::mem::take(&mut pending_prefix);
            merged.extend(cluster);
            after_end.push(merged);
        } else {
            after_end.push(cluster);
        }
    }
    if !pending_prefix.is_empty() {
        if let Some(last) = after_end.last_mut() {
            last.extend(pending_prefix);
        } else {
            after_end.push(pending_prefix);
        }
    }

    // Pass 2: Line-start prohibition (attach clusters starting with closing punct / small kana
    // onto the immediately preceding cluster)
    let mut clusters: Vec<Vec<usize>> = Vec::with_capacity(after_end.len());
    for cluster in after_end {
        let starts_prohibited = cluster
            .first()
            .and_then(|&i| tokens[i].0.chars().next())
            .is_some_and(is_line_start_prohibited);
        if starts_prohibited {
            if let Some(prev) = clusters.last_mut() {
                prev.extend(cluster);
                continue;
            }
        }
        clusters.push(cluster);
    }
    clusters
}

fn measure_indexed_line_width(
    tokens: &[(&str, bool)],
    indices: &[usize],
    font_size_f: f64,
    letter_spacing_px: f64,
    spec: &KaraokeSubtitleSpec,
    scale: f64,
) -> f64 {
    let refs: Vec<(&str, bool)> = indices
        .iter()
        .enumerate()
        .map(|(pos, &tok_idx)| {
            let (t, sp) = tokens[tok_idx];
            (t, pos > 0 && sp)
        })
        .collect();
    estimate_karaoke_line_width_px(&refs, font_size_f, letter_spacing_px, spec, scale)
}

fn pack_karaoke_tokens_into_lines(
    tokens: &[(&str, bool)],
    font_size_f: f64,
    letter_spacing_px: f64,
    spec: &KaraokeSubtitleSpec,
    scale: f64,
    max_line_width: f64,
) -> Vec<Vec<usize>> {
    if tokens.is_empty() {
        return Vec::new();
    }
    if estimate_karaoke_line_width_px(tokens, font_size_f, letter_spacing_px, spec, scale)
        <= max_line_width
    {
        return vec![(0..tokens.len()).collect()];
    }

    let is_char_mode = spec.karaoke_mode == KaraokeMode::Char;
    let clusters = build_karaoke_kinsoku_clusters(tokens, is_char_mode);
    let mut lines: Vec<Vec<usize>> = Vec::new();
    let mut current: Vec<usize> = Vec::new();

    for cluster in clusters {
        if current.is_empty() {
            if is_char_mode
                && cluster.len() > 1
                && measure_indexed_line_width(
                    tokens,
                    &cluster,
                    font_size_f,
                    letter_spacing_px,
                    spec,
                    scale,
                ) > max_line_width
            {
                for tok_idx in cluster {
                    if !current.is_empty() {
                        let mut cand = current.clone();
                        cand.push(tok_idx);
                        if measure_indexed_line_width(
                            tokens,
                            &cand,
                            font_size_f,
                            letter_spacing_px,
                            spec,
                            scale,
                        ) > max_line_width
                        {
                            lines.push(std::mem::take(&mut current));
                        }
                    }
                    current.push(tok_idx);
                }
            } else {
                current.extend(cluster);
            }
            continue;
        }

        let mut candidate = Vec::with_capacity(current.len() + cluster.len());
        candidate.extend_from_slice(&current);
        candidate.extend_from_slice(&cluster);
        if measure_indexed_line_width(
            tokens,
            &candidate,
            font_size_f,
            letter_spacing_px,
            spec,
            scale,
        ) <= max_line_width
        {
            current = candidate;
        } else {
            lines.push(std::mem::take(&mut current));
            if is_char_mode
                && cluster.len() > 1
                && measure_indexed_line_width(
                    tokens,
                    &cluster,
                    font_size_f,
                    letter_spacing_px,
                    spec,
                    scale,
                ) > max_line_width
            {
                for tok_idx in cluster {
                    if !current.is_empty() {
                        let mut cand = current.clone();
                        cand.push(tok_idx);
                        if measure_indexed_line_width(
                            tokens,
                            &cand,
                            font_size_f,
                            letter_spacing_px,
                            spec,
                            scale,
                        ) > max_line_width
                        {
                            lines.push(std::mem::take(&mut current));
                        }
                    }
                    current.push(tok_idx);
                }
            } else {
                current.extend(cluster);
            }
        }
    }
    if !current.is_empty() {
        lines.push(current);
    }
    lines
}

fn serialize_wrapped_karaoke_line(
    tokens: &[RawTokenDraft],
    source_had_delimiters: bool,
    mode: KaraokeMode,
) -> String {
    if tokens.is_empty() {
        return String::new();
    }
    let mut plain = String::new();
    for (idx, tok) in tokens.iter().enumerate() {
        if idx > 0 && tok.leading_space {
            plain.push(' ');
        }
        plain.push_str(&tok.text);
    }
    if mode == KaraokeMode::Char {
        return plain;
    }

    if !source_had_delimiters {
        let reparsed = tokenize_line_word_mode(&plain, 0);
        let matches = reparsed.len() == tokens.len()
            && reparsed
                .iter()
                .enumerate()
                .zip(tokens.iter().enumerate())
                .all(|((_, r), (idx, orig))| {
                    r.text == orig.text && r.leading_space == (idx > 0 && orig.leading_space)
                });
        if matches {
            return plain;
        }
    }

    if tokens.len() == 1 {
        return format!("|{}", tokens[0].text);
    }
    let mut out = String::new();
    for (idx, tok) in tokens.iter().enumerate() {
        if idx > 0 {
            out.push('|');
            if tok.leading_space {
                out.push(' ');
            }
        }
        out.push_str(&tok.text);
    }
    out
}

fn token_default_weight(text: &str) -> f64 {
    let sum: f64 = text
        .chars()
        .map(|ch| if is_punctuation(ch) { 0.45 } else { 1.0 })
        .sum();
    sum.max(0.5)
}

fn style_scaled_to_font(base: &SubtitleStyle, target_font: u32) -> SubtitleStyle {
    let mut scaled = base.clone();
    let orig = base.font_size.max(8);
    let ratio = f64::from(target_font) / f64::from(orig);
    scaled.font_size = target_font;
    scaled.outline_width = sanitize_f64(base.outline_width * ratio, 0.0, 0.0, 24.0);
    scaled.letter_spacing = sanitize_f64(
        base.letter_spacing * ratio,
        0.0,
        MIN_SUBTITLE_LETTER_SPACING,
        MAX_SUBTITLE_LETTER_SPACING,
    );
    scaled
}

struct WrappedParagraphPlan {
    lines: Vec<Vec<Vec<RawTokenDraft>>>,
    max_line_width: f64,
    safe_text_width: f64,
}

fn plan_wrapped_karaoke_paragraphs(
    paragraphs: &[(Vec<RawTokenDraft>, bool)],
    style: &SubtitleStyle,
    spec: &KaraokeSubtitleSpec,
    target_w: u32,
    dst_sub_scale: f64,
    safe_width_ratio: f64,
) -> WrappedParagraphPlan {
    let font_size_f = f64::from(style.font_size.clamp(8, 240)) * dst_sub_scale;
    let letter_spacing_px =
        effective_karaoke_letter_spacing_px(style, spec, font_size_f, dst_sub_scale);
    let safe_text_width = compute_karaoke_safe_text_width(
        style,
        spec,
        font_size_f,
        dst_sub_scale,
        target_w,
        safe_width_ratio,
    );

    let mut all_para_lines = Vec::with_capacity(paragraphs.len());
    let mut max_line_width = 0.0_f64;

    for (tokens, _) in paragraphs {
        let refs: Vec<(&str, bool)> = tokens
            .iter()
            .map(|t| (t.text.as_str(), t.leading_space))
            .collect();
        let packed = pack_karaoke_tokens_into_lines(
            &refs,
            font_size_f,
            letter_spacing_px,
            spec,
            dst_sub_scale,
            safe_text_width,
        );
        let mut para_lines = Vec::with_capacity(packed.len());
        for line_indices in packed {
            let line_w = measure_indexed_line_width(
                &refs,
                &line_indices,
                font_size_f,
                letter_spacing_px,
                spec,
                dst_sub_scale,
            );
            max_line_width = max_line_width.max(line_w);
            let mut line_tokens = Vec::with_capacity(line_indices.len());
            for (pos, idx) in line_indices.into_iter().enumerate() {
                let mut tok = tokens[idx].clone();
                if pos == 0 {
                    tok.leading_space = false;
                }
                line_tokens.push(tok);
            }
            para_lines.push(line_tokens);
        }
        all_para_lines.push(para_lines);
    }

    WrappedParagraphPlan {
        lines: all_para_lines,
        max_line_width,
        safe_text_width,
    }
}

/// Reflows a karaoke-enabled subtitle cue (`Off`, `Word`, `Char`, `Sweep`) so every rendered
/// line, active highlight pill, outline, and glow fits strictly inside `target_w * safe_width_ratio`
/// while preserving karaoke token boundaries, `|`/`|||` delimiters, and `custom_token_weights`.
///
/// Strategy:
/// 1. Prefer multi-line wrapping at natural token and Japanese/English kinsoku boundaries.
/// 2. If an indivisible token still exceeds the safe width, auto-fit `font_size` downward
///    (never below `min_readable_font`) before splitting any token.
/// 3. Only if a single token still overflows even at `min_readable_font`, split that oversized
///    token with kinsoku-aware wrapping and proportionally subdivide its `custom_token_weights`
///    entry so every token's timeline duration stays aligned.
pub(crate) fn reflow_karaoke_cue_for_safe_margin(
    cue: &mut SubtitleCue,
    min_readable_font: u32,
    target_w: u32,
    dst_sub_scale: f64,
    safe_width_ratio: f64,
) {
    let Some(spec) = cue.karaoke.clone() else {
        return;
    };
    if !spec.is_active() || !has_visible_karaoke_text(&cue.text) {
        return;
    }
    if !dst_sub_scale.is_finite() || dst_sub_scale <= 0.0 {
        return;
    }
    let safe_width_ratio = sanitize_f64(safe_width_ratio, 0.86, 0.1, 1.0);

    if spec.karaoke_mode == KaraokeMode::Off {
        cue.style.font_size = cue.style.font_size.clamp(8, 240);
        let rendered_font_px = f64::from(cue.style.font_size) * dst_sub_scale;
        let rendered_spacing_px =
            effective_karaoke_letter_spacing_px(&cue.style, &spec, rendered_font_px, dst_sub_scale);
        let safe_text_width = compute_karaoke_safe_text_width(
            &cue.style,
            &spec,
            rendered_font_px,
            dst_sub_scale,
            target_w,
            safe_width_ratio,
        );
        let wrapped = wrap_subtitle_lines(
            &strip_karaoke_delimiters(&cue.text),
            rendered_font_px,
            rendered_spacing_px,
            safe_text_width,
        );
        if !wrapped.is_empty() {
            cue.text = wrapped.join("\n");
        }
        return;
    }

    let normalized = cue.text.replace("\r\n", "\n").replace('\r', "\n");
    let mut paragraphs: Vec<(Vec<RawTokenDraft>, bool)> = Vec::new();
    for (line_index, raw_line) in normalized.split('\n').enumerate() {
        let tokens = if spec.karaoke_mode == KaraokeMode::Char {
            tokenize_line_char_mode(raw_line, line_index)
        } else {
            tokenize_line_word_mode(raw_line, line_index)
        };
        if !tokens.is_empty() {
            paragraphs.push((tokens, raw_line.contains('|')));
        }
    }
    if paragraphs.is_empty() {
        return;
    }

    let mut base_style = cue.style.clone();
    let initial_font = base_style.font_size.clamp(8, 240);
    base_style.font_size = initial_font;
    cue.style.font_size = initial_font;
    let min_font = min_readable_font.clamp(8, initial_font);

    let mut plan = plan_wrapped_karaoke_paragraphs(
        &paragraphs,
        &base_style,
        &spec,
        target_w,
        dst_sub_scale,
        safe_width_ratio,
    );

    // Step 2: If an indivisible token still overflows, auto-fit font size down to `min_font`
    // using binary search so we keep the largest readable font size without splitting any token.
    if plan.max_line_width > plan.safe_text_width && initial_font > min_font {
        let mut lo = min_font;
        let mut hi = initial_font - 1;
        let mut best_font = min_font;
        let mut best_plan: Option<WrappedParagraphPlan> = None;

        while lo <= hi {
            let mid = lo + (hi - lo) / 2;
            let cand_style = style_scaled_to_font(&base_style, mid);
            let cand_plan = plan_wrapped_karaoke_paragraphs(
                &paragraphs,
                &cand_style,
                &spec,
                target_w,
                dst_sub_scale,
                safe_width_ratio,
            );
            if cand_plan.max_line_width <= cand_plan.safe_text_width {
                best_font = mid;
                best_plan = Some(cand_plan);
                lo = mid.saturating_add(1);
            } else if mid == 0 {
                break;
            } else {
                hi = mid - 1;
            }
        }

        let fitted_style = style_scaled_to_font(&base_style, best_font);
        cue.style = fitted_style;
        plan = best_plan.unwrap_or_else(|| {
            plan_wrapped_karaoke_paragraphs(
                &paragraphs,
                &cue.style,
                &spec,
                target_w,
                dst_sub_scale,
                safe_width_ratio,
            )
        });
    }

    // Step 3: Ultimate fallback — only if a single indivisible Word/Sweep token still overflows
    // even at `min_font`, split that oversized token and subdivide its custom weight proportionally.
    if plan.max_line_width > plan.safe_text_width && spec.karaoke_mode != KaraokeMode::Char {
        let font_size_f = f64::from(cue.style.font_size.clamp(8, 240)) * dst_sub_scale;
        let letter_spacing_px =
            effective_karaoke_letter_spacing_px(&cue.style, &spec, font_size_f, dst_sub_scale);
        let active_scale = if spec.karaoke_mode == KaraokeMode::Word {
            sanitize_f64(spec.active_scale, 1.0, 1.0, 1.25)
        } else {
            1.0
        };
        let pill_pad_x = karaoke_pill_pad_x(&spec, font_size_f, dst_sub_scale);
        let max_single_token_w =
            ((plan.safe_text_width - pill_pad_x * 2.0) / active_scale).max(font_size_f * 1.5);

        let orig_weights = spec.custom_token_weights.as_deref();
        let mut new_weights: Option<Vec<f64>> = orig_weights.map(|_| Vec::new());
        let mut global_idx = 0usize;
        let mut any_split = false;

        for (tokens, had_delimiters) in &mut paragraphs {
            let mut rebuilt = Vec::with_capacity(tokens.len());
            for tok in tokens.drain(..) {
                let tok_w = estimate_karaoke_line_width_px(
                    &[(tok.text.as_str(), false)],
                    font_size_f,
                    letter_spacing_px,
                    &spec,
                    dst_sub_scale,
                );
                let orig_w = orig_weights.and_then(|w| w.get(global_idx)).copied();
                global_idx += 1;

                if tok_w > plan.safe_text_width {
                    let parts = wrap_subtitle_lines(
                        &tok.text,
                        font_size_f,
                        letter_spacing_px,
                        max_single_token_w,
                    );
                    if parts.len() > 1 {
                        any_split = true;
                        *had_delimiters = true;
                        let part_weights: Vec<f64> =
                            parts.iter().map(|p| token_default_weight(p)).collect();
                        let sum_part_w: f64 = part_weights.iter().sum::<f64>().max(0.5);
                        for (p_idx, part) in parts.into_iter().enumerate() {
                            if let Some(ref mut nw) = new_weights {
                                if let Some(w) = orig_w {
                                    let sanitized_w = if w.is_finite() && w > 0.0 {
                                        w.clamp(0.1, 20.0)
                                    } else {
                                        token_default_weight(&tok.text).clamp(0.1, 20.0)
                                    };
                                    nw.push(
                                        (sanitized_w * (part_weights[p_idx] / sum_part_w))
                                            .clamp(0.1, 20.0),
                                    );
                                } else {
                                    nw.push(part_weights[p_idx].clamp(0.1, 20.0));
                                }
                            }
                            rebuilt.push(RawTokenDraft {
                                text: part,
                                line_index: tok.line_index,
                                leading_space: p_idx == 0 && tok.leading_space,
                            });
                        }
                        continue;
                    }
                }
                if let Some(ref mut nw) = new_weights {
                    if let Some(w) = orig_w {
                        let sanitized_w = if w.is_finite() && w > 0.0 {
                            w.clamp(0.1, 20.0)
                        } else {
                            token_default_weight(&tok.text).clamp(0.1, 20.0)
                        };
                        nw.push(sanitized_w);
                    }
                }
                rebuilt.push(tok);
            }
            *tokens = rebuilt;
        }

        if any_split {
            if let (Some(k), Some(nw)) = (cue.karaoke.as_mut(), new_weights) {
                k.custom_token_weights = Some(nw);
            }
            let updated_spec = cue.karaoke.as_ref().unwrap_or(&spec);
            plan = plan_wrapped_karaoke_paragraphs(
                &paragraphs,
                &cue.style,
                updated_spec,
                target_w,
                dst_sub_scale,
                safe_width_ratio,
            );
        }
    }

    let mut serialized_lines = Vec::new();
    for (para_lines, &(_, had_delimiters)) in plan.lines.iter().zip(paragraphs.iter()) {
        for line_tokens in para_lines {
            let line_str =
                serialize_wrapped_karaoke_line(line_tokens, had_delimiters, spec.karaoke_mode);
            if !line_str.is_empty() {
                serialized_lines.push(line_str);
            }
        }
    }
    if !serialized_lines.is_empty() {
        cue.text = serialized_lines.join("\n");
    }
}

/// Safety-net visual line wrapper applied during rendering if any evaluated karaoke line still
/// exceeds the horizontal safe zone (e.g., direct 9:16 authoring without batch reframe).
/// Preserves every token's timing, phase, and index so FIFO frame caching and Preview/Export
/// parity remain 100% exact.
fn wrap_evaluated_karaoke_lines_for_width(
    mut eval: KaraokeCueEvaluation,
    cue: &SubtitleCue,
    spec: &KaraokeSubtitleSpec,
    playhead_ms: u32,
    out_width: u32,
    out_height: u32,
) -> KaraokeCueEvaluation {
    if eval.lines.is_empty() || spec.karaoke_mode == KaraokeMode::Off {
        return eval;
    }
    let w = out_width.max(16);
    let h = out_height.max(16);
    let scale = subtitle_scale(w, h);
    let font_size_f = f64::from(cue.style.font_size.clamp(8, 240)) * scale;
    let letter_spacing_px =
        effective_karaoke_letter_spacing_px(&cue.style, spec, font_size_f, scale);
    let safe_text_width =
        compute_karaoke_safe_text_width(&cue.style, spec, font_size_f, scale, w, 0.86);

    let needs_wrap = eval.lines.iter().any(|line| {
        let refs: Vec<(&str, bool)> = line
            .tokens
            .iter()
            .map(|item| (item.token.text.as_str(), item.token.leading_space))
            .collect();
        estimate_karaoke_line_width_px(&refs, font_size_f, letter_spacing_px, spec, scale)
            > safe_text_width + 1.0
    });
    if !needs_wrap {
        return eval;
    }

    let safe_start = cue.start_ms;
    let safe_end = cue.end_ms.max(safe_start.saturating_add(1));
    let mut wrapped_lines = Vec::new();
    let mut next_line_idx = 0usize;

    for line in eval.lines {
        let refs: Vec<(&str, bool)> = line
            .tokens
            .iter()
            .map(|item| (item.token.text.as_str(), item.token.leading_space))
            .collect();
        let packed = pack_karaoke_tokens_into_lines(
            &refs,
            font_size_f,
            letter_spacing_px,
            spec,
            scale,
            safe_text_width,
        );
        for sub_indices in packed {
            let mut sub_tokens = Vec::with_capacity(sub_indices.len());
            let mut text = String::new();
            for (pos, tok_idx) in sub_indices.into_iter().enumerate() {
                let mut item = line.tokens[tok_idx].clone();
                item.token.line_index = next_line_idx;
                if pos == 0 {
                    item.token.leading_space = false;
                } else if item.token.leading_space {
                    text.push(' ');
                }
                text.push_str(&item.token.text);
                sub_tokens.push(item);
            }
            let line_start = sub_tokens.first().map_or(safe_start, |t| t.token.start_ms);
            let line_end = sub_tokens.last().map_or(safe_end, |t| t.token.end_ms);
            let line_dur = f64::from(line_end.saturating_sub(line_start).max(1));
            let sweep_progress = if playhead_ms >= line_end {
                1.0
            } else {
                ((f64::from(playhead_ms) - f64::from(line_start)) / line_dur).clamp(0.0, 1.0)
            };
            wrapped_lines.push(KaraokeLineEvaluation {
                line_index: next_line_idx,
                text,
                start_ms: line_start,
                end_ms: line_end,
                sweep_progress,
                tokens: sub_tokens,
            });
            next_line_idx += 1;
        }
    }

    eval.lines = wrapped_lines;
    eval
}

fn compute_sweep_line_vertical_bounds(
    idx: usize,
    line_count: usize,
    m: &KaraokeLayoutMetrics,
    pad_margin: f64,
) -> (f64, f64) {
    let split_offset = m.font_size_f * 0.12;
    let raw_top = if idx == 0 {
        m.box_y + m.pad_y - pad_margin * 0.5
    } else {
        m.box_y + m.pad_y + (idx as f64) * m.line_height - split_offset
    };
    let raw_bottom = if idx + 1 >= line_count {
        m.box_y + m.pad_y + ((idx + 1) as f64) * m.line_height + pad_margin * 0.5
    } else {
        m.box_y + m.pad_y + ((idx + 1) as f64) * m.line_height - split_offset
    };
    let top_y = raw_top.clamp(0.0, f64::from(m.h));
    let bottom_y = raw_bottom.clamp(top_y, f64::from(m.h));
    (top_y, bottom_y)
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
    let font_size_f = f64::from(style.font_size.clamp(8, 240)) * scale;
    let letter_spacing_px = effective_karaoke_letter_spacing_px(style, spec, font_size_f, scale);
    let line_height = font_size_f * 1.32;
    let extra_pill_pad = if matches!(spec.karaoke_mode, KaraokeMode::Word | KaraokeMode::Char)
        && sanitize_f64(spec.active_pill_opacity, 0.0, 0.0, 1.0) > 0.01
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

    let offset_x = sanitize_f64(style.offset_x, 0.0, -1.0, 1.0);
    let offset_y = sanitize_f64(style.offset_y, 0.0, -1.0, 1.0);
    let outline_width = sanitize_f64(style.outline_width, 0.0, 0.0, 24.0);

    let center_x =
        (f64::from(w) * (0.5 + offset_x)).clamp(box_w * 0.5, (f64::from(w) - box_w * 0.5).max(0.0));
    let box_x = (center_x - box_w * 0.5).clamp(0.0, (f64::from(w) - box_w).max(0.0));

    let raw_box_y = match style.position {
        SubtitlePosition::Top => f64::from(h) * (0.08 + offset_y),
        SubtitlePosition::Center => f64::from(h) * (0.5 + offset_y) - box_h * 0.5,
        SubtitlePosition::Bottom => f64::from(h) * (0.92 + offset_y) - box_h,
    };
    let box_y = raw_box_y.clamp(0.0, (f64::from(h) - box_h).max(0.0));

    let stroke_width = (outline_width * 2.0 * scale).clamp(0.0, 48.0);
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
    let bg_opacity = sanitize_f64(style.background_opacity, 0.0, 0.0, 1.0);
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
    let fill_opacity = sanitize_f64(fill_opacity, 1.0, 0.0, 1.0);
    let stroke_width = sanitize_f64(stroke_width, 0.0, 0.0, 48.0);
    let faux_bold_px = sanitize_f64(faux_bold_px, 0.0, 0.0, 48.0);
    let font_size = if font_size.is_finite() {
        normalize_zero_f64(font_size.max(0.0))
    } else {
        0.0
    };
    let opacity_attr = if fill_opacity < 0.995 {
        format!(r#" opacity="{fill_opacity:.3}""#)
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
    let eval = wrap_evaluated_karaoke_lines_for_width(
        evaluate_karaoke_cue_state(cue, cue.start_ms, spec),
        cue,
        spec,
        cue.start_ms,
        out_width,
        out_height,
    );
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
    let unreached_op = sanitize_f64(spec.unreached_opacity, 0.62, 0.2, 1.0);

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
    let line_count = eval.lines.len();
    for (idx, line_eval) in eval.lines.iter().enumerate() {
        let baseline_y = m.first_baseline_y + (idx as f64) * m.line_height;
        let escaped_line = escape_xml(&line_eval.text);
        let line_w = estimate_line_width_px(&line_eval.text, m.font_size_f, m.letter_spacing_px)
            .min(m.box_w);
        let pad_margin = (m.font_size_f * 0.2).max(4.0 * m.scale);
        let left_x = (m.center_x - line_w * 0.5 - pad_margin).clamp(0.0, f64::from(m.w));
        let right_x = (m.center_x + line_w * 0.5 + pad_margin).clamp(left_x, f64::from(m.w));
        let (top_y, bottom_y) = compute_sweep_line_vertical_bounds(idx, line_count, &m, pad_margin);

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
    let w = width as usize;
    let h = height as usize;
    let Some(expected_len) = w.checked_mul(h).and_then(|pixels| pixels.checked_mul(4)) else {
        return;
    };
    if base_rgba.len() != expected_len
        || highlight_rgba.len() != expected_len
        || out_rgba.len() != expected_len
    {
        return;
    }
    out_rgba.copy_from_slice(base_rgba);

    for line in lines {
        if !line.left_x.is_finite()
            || !line.right_x.is_finite()
            || !line.top_y.is_finite()
            || !line.bottom_y.is_finite()
            || line.left_x >= line.right_x
            || line.top_y >= line.bottom_y
        {
            continue;
        }
        let dur = f64::from(line.end_ms.saturating_sub(line.start_ms).max(1));
        let progress = if line.start_ms > line.end_ms {
            0.0
        } else if time_ms >= line.end_ms {
            1.0
        } else {
            ((f64::from(time_ms) - f64::from(line.start_ms)) / dur).clamp(0.0, 1.0)
        };
        if progress <= 0.0001 {
            continue;
        }
        let y0 = (line.top_y.floor().max(0.0) as usize).min(h);
        let y1 = (line.bottom_y.ceil().max(0.0) as usize).min(h);
        let x0 = (line.left_x.floor().max(0.0) as usize).min(w);
        let sweep_x = line.left_x * (1.0 - progress) + line.right_x * progress;
        if !sweep_x.is_finite() {
            continue;
        }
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
    let eval = wrap_evaluated_karaoke_lines_for_width(
        evaluate_karaoke_cue_state(cue, time_ms, spec),
        cue,
        spec,
        time_ms,
        out_width,
        out_height,
    );
    let escaped_family = escape_xml(resolved_font_family);

    // Off mode: broadcast box styling (border, radius, font weight, letter spacing) without karaoke animation
    if spec.karaoke_mode == KaraokeMode::Off {
        let scale = subtitle_scale(out_width.max(16), out_height.max(16));
        let font_size_f = f64::from(style.font_size.clamp(8, 240)) * scale;
        let ls_px = effective_karaoke_letter_spacing_px(style, spec, font_size_f, scale);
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
    let unreached_op = sanitize_f64(spec.unreached_opacity, 0.62, 0.2, 1.0);
    let pill_op = sanitize_f64(spec.active_pill_opacity, 0.0, 0.0, 1.0);
    let active_scale = sanitize_f64(spec.active_scale, 1.0, 1.0, 1.25);
    let active_suppress_outline = pill_op > 0.5 && is_dark_hex_color(&active_color);

    let mut svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{}" height="{}" viewBox="0 0 {} {}">"#,
        m.w, m.h, m.w, m.h
    );

    // Sweep mode using SVG clipPath
    if spec.karaoke_mode == KaraokeMode::Sweep {
        let line_count = eval.lines.len();
        svg.push_str("<defs>");
        for (idx, line_eval) in eval.lines.iter().enumerate() {
            let line_w =
                estimate_line_width_px(&line_eval.text, m.font_size_f, m.letter_spacing_px)
                    .min(m.box_w);
            let pad_margin = (m.font_size_f * 0.2).max(4.0 * m.scale);
            let left_x = (m.center_x - line_w * 0.5 - pad_margin).clamp(0.0, f64::from(m.w));
            let total_w = (line_w + pad_margin * 2.0).max(0.0);
            let clip_w = total_w * line_eval.sweep_progress;
            let (top_y, bottom_y) =
                compute_sweep_line_vertical_bounds(idx, line_count, &m, pad_margin);
            let clip_h = (bottom_y - top_y).max(0.0);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_f64_letter_spacing_and_reflow_off_clamp_direct() {
        let s1 = sanitize_f64(-0.0, 0.5, 0.0, 1.0);
        let s2 = sanitize_f64(f64::NAN, -0.0, 0.0, 1.0);
        assert!(s1 == 0.0 && s1.is_sign_positive());
        assert!(s2 == 0.0 && s2.is_sign_positive());

        let mut style = SubtitleStyle {
            letter_spacing: -0.0,
            ..SubtitleStyle::default()
        };
        let spec_nz = KaraokeSubtitleSpec {
            letter_spacing_em: -0.0,
            ..KaraokeSubtitleSpec::default()
        };
        let ls = effective_karaoke_letter_spacing_px(&style, &spec_nz, 42.0, 1.0);
        assert!(ls == 0.0 && ls.is_sign_positive());

        style.letter_spacing = 0.0;
        let ls_em = effective_karaoke_letter_spacing_px(&style, &spec_nz, 42.0, 1.0);
        assert!(ls_em == 0.0 && ls_em.is_sign_positive());

        for (mode, raw_fs) in [
            (KaraokeMode::Off, 0_u32),
            (KaraokeMode::Off, u32::MAX),
            (KaraokeMode::Word, 0_u32),
            (KaraokeMode::Word, u32::MAX),
        ] {
            let mut cue = SubtitleCue {
                id: "direct_clamp".to_string(),
                start_ms: 0,
                end_ms: 2_000,
                text: "今日|も|晴れた".to_string(),
                style: SubtitleStyle {
                    font_size: raw_fs,
                    ..SubtitleStyle::default()
                },
                karaoke: Some(KaraokeSubtitleSpec {
                    karaoke_mode: mode,
                    box_border_color: Some("#ffffff".to_string()),
                    ..KaraokeSubtitleSpec::default()
                }),
            };
            reflow_karaoke_cue_for_safe_margin(&mut cue, 8, 1080, 1.0, 0.86);
            if mode == KaraokeMode::Off {
                let expected = if raw_fs == 0 { 8 } else { 240 };
                assert_eq!(cue.style.font_size, expected);
            } else {
                assert!(
                    (8..=240).contains(&cue.style.font_size),
                    "Word reflow font_size must be clamped within [8, 240], got {}",
                    cue.style.font_size
                );
            }
        }
    }
}
