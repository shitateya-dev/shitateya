//! Pure-domain Japanese/English kinsoku (禁則処理) subtitle line wrapper and line-width estimator.
//!
//! Guarantees:
//! - Line-start prohibition (行頭禁則): closing punctuation, closing brackets, prolonged marks,
//!   and small kana never start a wrapped line unless authored at the start of a paragraph.
//! - Line-end prohibition (行末禁則): opening brackets and currency prefixes are never left
//!   orphaned at the end of a wrapped line.
//! - English / ASCII word integrity: words and numbers (`HAPPY`, `SHITATEYA`, `DaVinci`, `3.14`)
//!   are never split mid-word unless a single token exceeds the entire line width.
//! - Letter-spacing awareness: horizontal tracking is included in width estimation so wrapped
//!   lines and background boxes stay synchronized.

/// Characters prohibited at the beginning of a wrapped line (行頭禁則文字).
pub fn is_line_start_prohibited(ch: char) -> bool {
    matches!(
        ch,
        '、' | '。'
            | '，'
            | '．'
            | '・'
            | '：'
            | '；'
            | '？'
            | '！'
            | '）'
            | '」'
            | '』'
            | '】'
            | '〕'
            | '〉'
            | '》'
            | '｝'
            | '］'
            | 'ゝ'
            | 'ゞ'
            | 'ヽ'
            | 'ヾ'
            | 'ー'
            | '〜'
            | '～'
            | '…'
            | '‥'
            | '゛'
            | '゜'
            | 'ぁ'
            | 'ぃ'
            | 'ぅ'
            | 'ぇ'
            | 'ぉ'
            | 'っ'
            | 'ゃ'
            | 'ゅ'
            | 'ょ'
            | 'ゎ'
            | 'ゕ'
            | 'ゖ'
            | 'ァ'
            | 'ィ'
            | 'ゥ'
            | 'ェ'
            | 'ォ'
            | 'ッ'
            | 'ャ'
            | 'ュ'
            | 'ョ'
            | 'ヮ'
            | 'ヵ'
            | 'ヶ'
            | '.'
            | ','
            | '!'
            | '?'
            | ';'
            | ':'
            | ')'
            | ']'
            | '}'
            | '%'
            | '”'
            | '’'
    )
}

/// Characters prohibited at the end of a wrapped line (行末禁則文字).
pub fn is_line_end_prohibited(ch: char) -> bool {
    matches!(
        ch,
        '（' | '「'
            | '『'
            | '【'
            | '〔'
            | '〈'
            | '《'
            | '｛'
            | '［'
            | '('
            | '['
            | '{'
            | '“'
            | '‘'
            | '￥'
            | '¥'
            | '$'
    )
}

/// Relative horizontal advance factor of `ch` in units of `font_size`.
pub fn char_width_factor(ch: char) -> f64 {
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

/// Estimates the rendered pixel width of a single subtitle line, including `letter_spacing`
/// applied between adjacent characters (matching SVG/CSS `letter-spacing` semantics).
pub fn estimate_line_width_px(line: &str, font_size: f64, letter_spacing: f64) -> f64 {
    if !font_size.is_finite() || font_size <= 0.0 {
        return 0.0;
    }
    let mut char_count = 0usize;
    let mut width = 0.0_f64;
    for ch in line.chars() {
        width += char_width_factor(ch) * font_size;
        char_count += 1;
    }
    if char_count == 0 {
        return 0.0;
    }
    let spacing = if letter_spacing.is_finite() {
        letter_spacing
    } else {
        0.0
    };
    let total = width + ((char_count.saturating_sub(1)) as f64) * spacing;
    if total.is_finite() {
        total.max(font_size * 0.25)
    } else {
        0.0
    }
}

#[derive(Debug, Clone)]
struct WrapUnit {
    text: String,
    is_space: bool,
    is_word: bool,
}

fn is_ascii_word_prefix(ch: char, next: Option<char>) -> bool {
    matches!(ch, '@' | '#') && next.is_some_and(|n| n.is_ascii_alphanumeric())
}

fn is_internal_word_connector(ch: char, prev: Option<char>, next: Option<char>) -> bool {
    let prev_alnum = prev.is_some_and(|p| p.is_ascii_alphanumeric());
    let next_alnum = next.is_some_and(|n| n.is_ascii_alphanumeric());
    if !prev_alnum || !next_alnum {
        return false;
    }
    if matches!(ch, '\'' | '’' | '-' | '_' | '/') {
        return true;
    }
    matches!(ch, '.' | ',')
        && prev.is_some_and(|p| p.is_ascii_digit())
        && next.is_some_and(|n| n.is_ascii_digit())
}

/// Tokenizes one paragraph line into base tokens (ASCII/Latin words, whitespace runs, or
/// single non-ASCII / punctuation characters) and then merges line-end and line-start
/// kinsoku characters into unbreakable units.
fn build_kinsoku_units(line: &str) -> Vec<WrapUnit> {
    let chars: Vec<char> = line.chars().collect();
    let mut base: Vec<WrapUnit> = Vec::new();
    let mut i = 0usize;

    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() {
            let start = i;
            while i < chars.len() && chars[i].is_whitespace() {
                i += 1;
            }
            let text: String = chars[start..i].iter().collect();
            base.push(WrapUnit {
                text,
                is_space: true,
                is_word: false,
            });
            continue;
        }

        if ch.is_ascii_alphanumeric() || is_ascii_word_prefix(ch, chars.get(i + 1).copied()) {
            let start = i;
            i += 1;
            while i < chars.len() {
                let c = chars[i];
                if c.is_ascii_alphanumeric()
                    || is_internal_word_connector(
                        c,
                        chars.get(i.wrapping_sub(1)).copied(),
                        chars.get(i + 1).copied(),
                    )
                {
                    i += 1;
                } else {
                    break;
                }
            }
            let text: String = chars[start..i].iter().collect();
            base.push(WrapUnit {
                text,
                is_space: false,
                is_word: true,
            });
            continue;
        }

        base.push(WrapUnit {
            text: ch.to_string(),
            is_space: false,
            is_word: false,
        });
        i += 1;
    }

    // Pass 1 — Line-end prohibition (行末禁則): attach opening brackets onto the following token.
    let mut after_end_kinsoku: Vec<WrapUnit> = Vec::with_capacity(base.len());
    let mut pending_prefix = String::new();
    for token in base {
        if !token.is_space && !token.is_word && token.text.chars().all(is_line_end_prohibited) {
            pending_prefix.push_str(&token.text);
            continue;
        }
        if token.is_space {
            if !pending_prefix.is_empty() {
                pending_prefix.push_str(&token.text);
            } else {
                after_end_kinsoku.push(token);
            }
            continue;
        }
        if !pending_prefix.is_empty() {
            let mut merged = std::mem::take(&mut pending_prefix);
            merged.push_str(&token.text);
            after_end_kinsoku.push(WrapUnit {
                text: merged,
                is_space: false,
                is_word: token.is_word,
            });
        } else {
            after_end_kinsoku.push(token);
        }
    }
    if !pending_prefix.is_empty() {
        after_end_kinsoku.push(WrapUnit {
            text: pending_prefix,
            is_space: false,
            is_word: false,
        });
    }

    // Pass 2 — Line-start prohibition (行頭禁則): attach closing punctuation / small kana onto
    // the immediately preceding non-space unit (absorbing any space between them if needed).
    let mut units: Vec<WrapUnit> = Vec::with_capacity(after_end_kinsoku.len());
    for token in after_end_kinsoku {
        let starts_prohibited = !token.is_space
            && !token.is_word
            && token
                .text
                .chars()
                .next()
                .is_some_and(is_line_start_prohibited);
        if starts_prohibited {
            if let Some(last_non_space_idx) = units.iter().rposition(|u| !u.is_space) {
                let trailing_spaces: String = units
                    .drain((last_non_space_idx + 1)..)
                    .map(|u| u.text)
                    .collect();
                units[last_non_space_idx].text.push_str(&trailing_spaces);
                units[last_non_space_idx].text.push_str(&token.text);
                continue;
            }
        }
        units.push(token);
    }

    units
}

fn push_oversized_unit(
    result: &mut Vec<String>,
    unit: &str,
    font_size: f64,
    letter_spacing: f64,
    max_width: f64,
) {
    let mut chunk = String::new();
    for ch in unit.chars() {
        if !chunk.is_empty() {
            let mut candidate = chunk.clone();
            candidate.push(ch);
            if estimate_line_width_px(&candidate, font_size, letter_spacing) > max_width {
                result.push(chunk.trim_end().to_string());
                chunk.clear();
                if ch.is_whitespace() {
                    continue;
                }
            }
        }
        chunk.push(ch);
    }
    let trimmed = chunk.trim();
    if !trimmed.is_empty() {
        result.push(trimmed.to_string());
    }
}

/// Wraps subtitle `text` into display lines honoring explicit `\n` newlines, Japanese
/// line-start/line-end kinsoku rules, ASCII/English word boundaries, and `letter_spacing`.
pub fn wrap_subtitle_lines(
    text: &str,
    font_size: f64,
    letter_spacing: f64,
    max_width: f64,
) -> Vec<String> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    if !font_size.is_finite() || font_size <= 0.0 || !max_width.is_finite() || max_width < 0.0 {
        let mut lines: Vec<String> = normalized
            .trim()
            .split('\n')
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(ToOwned::to_owned)
            .collect();
        if lines.is_empty() {
            lines.push(normalized.trim().to_string());
        }
        return lines;
    }
    let effective_max = max_width.max(font_size * 1.5);
    let mut result = Vec::new();

    for raw_line in normalized.trim().split('\n') {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if estimate_line_width_px(trimmed, font_size, letter_spacing) <= effective_max {
            result.push(trimmed.to_string());
            continue;
        }

        let units = build_kinsoku_units(trimmed);
        let mut current = String::new();
        let mut pending_space = String::new();

        for unit in units {
            if unit.is_space {
                if !current.is_empty() {
                    pending_space.push_str(&unit.text);
                }
                continue;
            }

            if current.is_empty() {
                if estimate_line_width_px(&unit.text, font_size, letter_spacing) <= effective_max {
                    current.push_str(&unit.text);
                } else {
                    push_oversized_unit(
                        &mut result,
                        &unit.text,
                        font_size,
                        letter_spacing,
                        effective_max,
                    );
                }
                pending_space.clear();
                continue;
            }

            let mut candidate =
                String::with_capacity(current.len() + pending_space.len() + unit.text.len());
            candidate.push_str(&current);
            candidate.push_str(&pending_space);
            candidate.push_str(&unit.text);

            if estimate_line_width_px(&candidate, font_size, letter_spacing) <= effective_max {
                current = candidate;
                pending_space.clear();
            } else {
                let flushed = current.trim_end().to_string();
                if !flushed.is_empty() {
                    result.push(flushed);
                }
                current.clear();
                pending_space.clear();

                if estimate_line_width_px(&unit.text, font_size, letter_spacing) <= effective_max {
                    current.push_str(&unit.text);
                } else {
                    push_oversized_unit(
                        &mut result,
                        &unit.text,
                        font_size,
                        letter_spacing,
                        effective_max,
                    );
                }
            }
        }

        let tail = current.trim();
        if !tail.is_empty() {
            result.push(tail.to_string());
        }
    }

    if result.is_empty() {
        result.push(normalized.trim().to_string());
    }
    result
}
