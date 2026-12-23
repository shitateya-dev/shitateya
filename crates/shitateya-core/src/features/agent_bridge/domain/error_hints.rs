use std::collections::HashSet;

/// Computes the Unicode character-level Levenshtein edit distance between two strings.
pub fn levenshtein_distance(a: &str, b: &str) -> usize {
    let a_chars: Vec<char> = a.chars().collect();
    let b_chars: Vec<char> = b.chars().collect();

    if a_chars.is_empty() {
        return b_chars.len();
    }
    if b_chars.is_empty() {
        return a_chars.len();
    }

    let (short, long) = if a_chars.len() <= b_chars.len() {
        (&a_chars, &b_chars)
    } else {
        (&b_chars, &a_chars)
    };

    let mut prev: Vec<usize> = (0..=short.len()).collect();
    let mut curr = vec![0usize; short.len() + 1];

    for (i, &l_ch) in long.iter().enumerate() {
        curr[0] = i + 1;
        for (j, &s_ch) in short.iter().enumerate() {
            let cost = usize::from(l_ch != s_ch);
            let deletion = prev[j + 1] + 1;
            let insertion = curr[j] + 1;
            let substitution = prev[j] + cost;
            curr[j + 1] = deletion.min(insertion).min(substitution);
        }
        std::mem::swap(&mut prev, &mut curr);
    }

    prev[short.len()]
}

fn is_ordered_subsequence(needle: &str, haystack: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let mut needle_chars = needle.chars();
    let mut current = match needle_chars.next() {
        Some(ch) => ch,
        None => return false,
    };
    for ch in haystack.chars() {
        if ch == current {
            match needle_chars.next() {
                Some(next_ch) => current = next_ch,
                None => return true,
            }
        }
    }
    false
}

/// Suggests up to `max_n` closest existing candidates for `input` by combining
/// exact/prefix/substring/subsequence matching with Levenshtein edit distance.
pub fn suggest_candidates<S: AsRef<str>>(
    input: &str,
    candidates: &[S],
    max_n: usize,
) -> Vec<String> {
    if max_n == 0 || candidates.is_empty() {
        return Vec::new();
    }

    let mut unique: Vec<String> = Vec::with_capacity(candidates.len());
    let mut seen = HashSet::with_capacity(candidates.len());
    for candidate in candidates {
        let trimmed = candidate.as_ref().trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            unique.push(trimmed.to_string());
        }
    }

    if unique.is_empty() {
        return Vec::new();
    }

    let query = input.trim().to_lowercase();
    if query.is_empty() {
        return unique.into_iter().take(max_n).collect();
    }

    let query_len = query.chars().count();
    let mut scored: Vec<(u8, usize, usize, String)> = Vec::new();

    for cand in unique {
        let cand_low = cand.to_lowercase();
        let cand_len = cand_low.chars().count();
        let dist = levenshtein_distance(&query, &cand_low);
        let max_len = query_len.max(cand_len);
        let max_allowed_dist = (max_len / 2).max(2);

        let tier = if cand_low == query {
            Some(0u8)
        } else if cand_low.starts_with(&query) || query.starts_with(&cand_low) {
            Some(1u8)
        } else if cand_low.contains(&query) || query.contains(&cand_low) {
            Some(2u8)
        } else if dist <= max_allowed_dist
            && (is_ordered_subsequence(&cand_low, &query)
                || is_ordered_subsequence(&query, &cand_low))
        {
            Some(3u8)
        } else if dist <= max_allowed_dist {
            Some(4u8)
        } else {
            None
        };

        if let Some(rank_tier) = tier {
            let len_diff = query_len.abs_diff(cand_len);
            scored.push((rank_tier, dist, len_diff, cand));
        }
    }

    scored.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.cmp(&b.2))
            .then_with(|| a.3.cmp(&b.3))
    });

    scored
        .into_iter()
        .take(max_n)
        .map(|(_, _, _, cand)| cand)
        .collect()
}

/// Formats an actionable Japanese error hint when a referenced track/clip/layer/asset ID
/// does not exist, attaching nearby candidates (and available choices).
pub fn format_missing_id_hint<S: AsRef<str>>(
    entity_label_ja: &str,
    missing_id: &str,
    candidates: &[S],
    max_suggestions: usize,
) -> String {
    let mut unique_all: Vec<String> = Vec::with_capacity(candidates.len());
    let mut seen = HashSet::with_capacity(candidates.len());
    for candidate in candidates {
        let trimmed = candidate.as_ref().trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            unique_all.push(trimmed.to_string());
        }
    }

    if unique_all.is_empty() {
        return format!(
            "{entity_label_ja} '{missing_id}' が見つかりません。現在利用できる{entity_label_ja}はありません。先に作成してください。"
        );
    }

    let suggestions = suggest_candidates(missing_id, &unique_all, max_suggestions.max(1));
    let preview_limit = 8usize;
    let available_preview = if unique_all.len() > preview_limit {
        format!(
            "{} ほか計 {} 件",
            unique_all[..preview_limit].join(", "),
            unique_all.len()
        )
    } else {
        unique_all.join(", ")
    };

    if suggestions.is_empty() {
        format!(
            "{entity_label_ja} '{missing_id}' が見つかりません。現在選べる候補: [{available_preview}]"
        )
    } else {
        format!(
            "{entity_label_ja} '{missing_id}' が見つかりません。近い候補: [{}]（現在選べる一覧: [{available_preview}]）",
            suggestions.join(", ")
        )
    }
}

fn format_number(value: f64) -> String {
    let value = if value == 0.0 { 0.0 } else { value };
    if !value.is_finite() {
        return value.to_string();
    }
    let abs = value.abs();
    if abs > 0.0 && !(1e-4..1e15).contains(&abs) {
        return format!("{value:e}");
    }
    if value.fract() == 0.0 {
        format!("{value:.0}")
    } else {
        let formatted = format!("{value:.4}");
        let trimmed = formatted.trim_end_matches('0').trim_end_matches('.');
        if trimmed == "-0" {
            "0".to_string()
        } else {
            trimmed.to_string()
        }
    }
}

/// Formats an actionable Japanese error hint for an out-of-range numeric parameter,
/// including its accepted `[min, max]` range, optional unit, and clamped valid value.
pub fn format_out_of_range_hint(
    field_name: &str,
    actual: f64,
    min: f64,
    max: f64,
    unit: Option<&str>,
) -> String {
    let unit_suffix = unit
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(|u| format!(" {u}"))
        .unwrap_or_default();

    let (low, high) = if min.is_nan() || max.is_nan() || min <= max {
        (min, max)
    } else {
        (max, min)
    };
    let low_str = format_number(low);
    let high_str = format_number(high);

    if !actual.is_finite() {
        return format!(
            "パラメータ '{field_name}' に有限ではない数値（{actual}）が指定されました。許容範囲: [{low_str}, {high_str}]{unit_suffix}"
        );
    }

    let actual_str = format_number(actual);
    if !low.is_finite() || !high.is_finite() {
        return format!(
            "パラメータ '{field_name}' の値 {actual_str}{unit_suffix} は許容範囲外です。許容範囲: [{low_str}, {high_str}]{unit_suffix}（境界値に非有限値が含まれるため推奨補正値を算出できません）"
        );
    }

    let clamped = actual.clamp(low, high);
    let clamped_str = format_number(clamped);

    format!(
        "パラメータ '{field_name}' の値 {actual_str}{unit_suffix} は許容範囲外です。許容範囲: [{low_str}, {high_str}]{unit_suffix}（推奨補正値: {clamped_str}{unit_suffix}）"
    )
}

/// Formats an actionable error message when an unknown or misspelled parameter key
/// is passed to an MCP tool or nested parameter object, attaching fuzzy suggestions
/// and the sorted list of accepted keys.
pub fn format_unknown_parameter_hint<S: AsRef<str>>(
    context: &str,
    unknown_key: &str,
    accepted_keys: &[S],
) -> String {
    let mut sorted: Vec<String> = Vec::with_capacity(accepted_keys.len());
    let mut seen = HashSet::with_capacity(accepted_keys.len());
    for key in accepted_keys {
        let trimmed = key.as_ref().trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            sorted.push(trimmed.to_string());
        }
    }
    sorted.sort();

    if sorted.is_empty() {
        return format!(
            "Unknown parameter '{unknown_key}' for {context} (this object accepts no parameters)"
        );
    }

    let suggestions = suggest_candidates(unknown_key, &sorted, 3);
    let accepted_list = sorted.join(", ");
    if suggestions.is_empty() {
        format!(
            "Unknown parameter '{unknown_key}' for {context} (accepted parameters: [{accepted_list}])"
        )
    } else {
        format!(
            "Unknown parameter '{unknown_key}' for {context}; did you mean: {}? (accepted parameters: [{accepted_list}])",
            suggestions.join(", ")
        )
    }
}
