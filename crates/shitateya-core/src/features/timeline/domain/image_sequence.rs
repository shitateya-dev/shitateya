//! Pure-domain transparent PNG image sequence model (Issue #489).
//!
//! Zero I/O, zero `image` / `ffmpeg` / `tauri` dependencies.
//! Provides natural numeric filename parsing (both zero-padded `cell_0001.png`
//! and unpadded `cel_1.png, cel_2.png, cel_10.png`), missing frame detection,
//! explicit gap handling policies (`LeaveBlank`, `HoldPrevious`, `SubstitutePath`),
//! single-frame replacement without shifting sibling frames, and a single
//! authoritative frame resolver shared across preview PNG rendering, real FFmpeg
//! MP4 export, and transparent PNG sequence export.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{TimelineError, TimelineSequence};

/// Maximum supported frame span (`end_number - start_number + 1`) for a single image sequence.
pub const MAX_IMAGE_SEQUENCE_SLOTS: u64 = 1_000_000;

fn default_true() -> bool {
    true
}

fn default_export_prefix() -> String {
    "frame_".to_string()
}

fn default_export_start_number() -> u64 {
    1
}

fn default_export_pad_width() -> usize {
    4
}

/// Explicit user policy for handling missing frame numbers within an image sequence.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GapPolicy {
    /// Keep missing slots completely transparent without collapsing total duration.
    #[default]
    LeaveBlank,
    /// Hold the nearest preceding existing frame (transparent if no earlier frame exists).
    HoldPrevious,
    /// Fill missing slots with an explicitly chosen replacement image file.
    SubstitutePath,
}

impl GapPolicy {
    pub fn parse_key(raw: &str) -> Result<Self, TimelineError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "leave_blank" | "blank" | "transparent" => Ok(Self::LeaveBlank),
            "hold_previous" | "hold" => Ok(Self::HoldPrevious),
            "substitute_path" | "substitute" | "image" => Ok(Self::SubstitutePath),
            other => Err(TimelineError::InvalidSpec(format!(
                "Invalid image sequence gap policy '{other}' (expected leave_blank, hold_previous, or substitute_path)"
            ))),
        }
    }
}

/// Parsed components of a numbered PNG sequence filename.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSequenceFilename {
    pub prefix: String,
    pub number: u64,
    pub pad_width: usize,
    pub suffix: String,
    pub extension: String,
}

/// Returns `true` when `path_or_name` has a non-empty stem and `.png` extension (case-insensitive).
pub fn is_png_filename(path_or_name: &str) -> bool {
    let name = extract_filename(path_or_name);
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return false;
    };
    !stem.is_empty() && ext.eq_ignore_ascii_case("png")
}

/// Parses the trailing numeric sequence index from a PNG filename or full path.
///
/// Supports both unpadded (`cel_1.png`, `cel_2.png`, `cel_10.png`) and zero-padded
/// (`cell_0001.png`, `shot01_frame_0012.png`, `0003.png`) naming conventions.
pub fn parse_sequence_filename(path_or_name: &str) -> Option<ParsedSequenceFilename> {
    let name = extract_filename(path_or_name);
    let (stem, ext) = name.rsplit_once('.')?;
    if !ext.eq_ignore_ascii_case("png") || stem.is_empty() {
        return None;
    }

    let bytes = stem.as_bytes();
    let mut end = bytes.len();
    while end > 0 && !bytes[end - 1].is_ascii_digit() {
        end -= 1;
    }
    if end == 0 {
        return None;
    }
    let mut start = end;
    while start > 0 && bytes[start - 1].is_ascii_digit() {
        start -= 1;
    }

    let digits = &stem[start..end];
    let number = digits.parse::<u64>().ok()?;
    let pad_width = if digits.len() > 1 && digits.starts_with('0') {
        digits.len()
    } else {
        0
    };

    Some(ParsedSequenceFilename {
        prefix: stem[..start].to_string(),
        number,
        pad_width,
        suffix: stem[end..].to_string(),
        extension: ext.to_ascii_lowercase(),
    })
}

/// Formats an exported PNG sequence filename with optional zero-padding.
pub fn format_sequence_filename(prefix: &str, number: u64, pad_width: usize) -> String {
    let safe_prefix = if prefix.trim().is_empty() {
        "frame_"
    } else {
        prefix
    };
    if pad_width > 0 {
        format!("{safe_prefix}{number:0width$}.png", width = pad_width)
    } else {
        format!("{safe_prefix}{number}.png")
    }
}

/// Single authoritative frame lookup result shared by Preview PNG, FFmpeg MP4 export,
/// and Transparent PNG Sequence export.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResolvedSequenceFrame<'a> {
    /// Render the PNG image at this path using the clip's transform and effects.
    ImagePath(&'a str),
    /// Render an empty, fully transparent frame (`alpha == 0`) without shifting timing.
    Blank,
}

/// Authoritative specification for a transparent PNG image sequence clip persisted in `.sht`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageSequenceClipSpec {
    /// Detected common filename prefix (e.g. `"cel_"` or `"cell_"`).
    #[serde(default)]
    pub prefix: String,
    /// Detected zero-padding width (`0` for unpadded like `cel_1.png`, `4` for `cell_0001.png`).
    #[serde(default)]
    pub pad_width: usize,
    /// First sequence number (inclusive), e.g. `1`.
    pub start_number: u64,
    /// Last sequence number (inclusive), e.g. `10`.
    pub end_number: u64,
    /// Numerically ordered map from sequence number -> PNG file path.
    pub frames: BTreeMap<u64, String>,
    /// Ascending list of missing sequence numbers within `[start_number, end_number]`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub missing_indices: Vec<u64>,
    /// Explicit policy describing how missing frame numbers are rendered.
    #[serde(default)]
    pub gap_policy: GapPolicy,
    /// Optional replacement image path used when `gap_policy == GapPolicy::SubstitutePath`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub substitute_path: Option<String>,
}

impl ImageSequenceClipSpec {
    /// Builds a numerically sorted image sequence specification from an arbitrary list of PNG paths.
    ///
    /// Never sorts lexicographically (`1, 10, 2`); always orders by parsed integer frame number
    /// (`1, 2, ..., 10`), detects all missing numbers in `[min, max]`, and preserves the full span
    /// without silently collapsing gaps.
    pub fn from_paths(
        paths: &[String],
        gap_policy: GapPolicy,
        substitute_path: Option<String>,
    ) -> Result<Self, TimelineError> {
        if paths.is_empty() {
            return Err(TimelineError::InvalidSpec(
                "連番PNGの読み込みには1枚以上の透過PNGファイルが必要です".to_string(),
            ));
        }

        let mut frames = BTreeMap::new();
        let mut detected_prefix: Option<String> = None;
        let mut detected_pad_width = 0_usize;

        for raw_path in paths {
            let trimmed = raw_path.trim();
            if trimmed.is_empty() {
                return Err(TimelineError::InvalidSpec(
                    "連番PNGのファイルパスが空です".to_string(),
                ));
            }
            let parsed = parse_sequence_filename(trimmed).ok_or_else(|| {
                TimelineError::InvalidSpec(format!(
                    "番号付きのPNGファイル名として解析できません: {trimmed}"
                ))
            })?;
            if frames.contains_key(&parsed.number) {
                return Err(TimelineError::InvalidSpec(format!(
                    "連番番号 {} が重複しています: {trimmed}",
                    parsed.number
                )));
            }
            if detected_prefix.is_none() {
                detected_prefix = Some(parsed.prefix);
            }
            if parsed.pad_width > detected_pad_width {
                detected_pad_width = parsed.pad_width;
            }
            frames.insert(parsed.number, trimmed.to_string());
        }

        let start_number = *frames
            .keys()
            .next()
            .ok_or_else(|| TimelineError::InvalidSpec("連番PNGが空です".to_string()))?;
        let end_number = *frames
            .keys()
            .next_back()
            .ok_or_else(|| TimelineError::InvalidSpec("連番PNGが空です".to_string()))?;

        let normalized_sub = substitute_path
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty());

        let mut spec = Self {
            prefix: detected_prefix.unwrap_or_default(),
            pad_width: detected_pad_width,
            start_number,
            end_number,
            frames,
            missing_indices: Vec::new(),
            gap_policy,
            substitute_path: normalized_sub,
        };
        spec.recompute_missing_indices()?;
        spec.validate()?;
        Ok(spec)
    }

    /// Total timeline slot count (`end_number - start_number + 1`), always preserving gaps.
    pub fn total_slots(&self) -> u64 {
        if self.end_number < self.start_number {
            0
        } else {
            self.end_number
                .saturating_sub(self.start_number)
                .saturating_add(1)
        }
    }

    /// Returns the first existing frame path in numeric order (used as representative `clip.source_path`).
    pub fn first_present_path(&self) -> Option<&str> {
        self.frames.values().next().map(String::as_str)
    }

    /// Recomputes `missing_indices` strictly from `[start_number, end_number]` and `frames`.
    pub fn recompute_missing_indices(&mut self) -> Result<(), TimelineError> {
        let slots = self.total_slots();
        if slots == 0 || slots > MAX_IMAGE_SEQUENCE_SLOTS {
            return Err(TimelineError::InvalidSpec(format!(
                "連番PNGの番号範囲が不正です ({}..={}, 最大 {} コマ)",
                self.start_number, self.end_number, MAX_IMAGE_SEQUENCE_SLOTS
            )));
        }
        self.missing_indices = (self.start_number..=self.end_number)
            .filter(|num| !self.frames.contains_key(num))
            .collect();
        Ok(())
    }

    /// Validates all domain invariants for this image sequence clip.
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.frames.is_empty() {
            return Err(TimelineError::InvalidSpec(
                "連番PNGには少なくとも1枚のフレームが必要です".to_string(),
            ));
        }
        let slots = self.total_slots();
        if slots == 0 || slots > MAX_IMAGE_SEQUENCE_SLOTS {
            return Err(TimelineError::InvalidSpec(format!(
                "連番PNGの番号範囲が不正です ({}..={}, 最大 {} コマ)",
                self.start_number, self.end_number, MAX_IMAGE_SEQUENCE_SLOTS
            )));
        }
        for (&num, path) in &self.frames {
            if num < self.start_number || num > self.end_number {
                return Err(TimelineError::InvalidSpec(format!(
                    "フレーム番号 {num} が連番範囲 {}..={} の外にあります",
                    self.start_number, self.end_number
                )));
            }
            if path.trim().is_empty() {
                return Err(TimelineError::InvalidSpec(format!(
                    "フレーム番号 {num} のファイルパスが空です"
                )));
            }
        }
        if self.gap_policy == GapPolicy::SubstitutePath
            && (self.frames.len() as u64) < slots
            && self
                .substitute_path
                .as_deref()
                .is_none_or(|p| p.trim().is_empty())
        {
            return Err(TimelineError::InvalidSpec(
                "欠番を「指定画像で補う」にする場合は差し替え用PNG画像を指定してください"
                    .to_string(),
            ));
        }
        Ok(())
    }

    /// Replaces (or fills) a single frame slot `frame_number` without moving or modifying any other slot.
    pub fn replace_frame(
        &mut self,
        frame_number: u64,
        new_path: String,
    ) -> Result<(), TimelineError> {
        if frame_number < self.start_number || frame_number > self.end_number {
            return Err(TimelineError::InvalidSpec(format!(
                "差し替え対象の番号 {frame_number} は連番範囲 {}..={} の外です",
                self.start_number, self.end_number
            )));
        }
        let trimmed = new_path.trim().to_string();
        if trimmed.is_empty() {
            return Err(TimelineError::InvalidSpec(
                "差し替え用フレームのファイルパスが空です".to_string(),
            ));
        }
        self.frames.insert(frame_number, trimmed);
        self.recompute_missing_indices()?;
        self.validate()
    }

    /// Updates the gap handling policy and optional substitute image path.
    pub fn set_gap_policy(
        &mut self,
        gap_policy: GapPolicy,
        substitute_path: Option<String>,
    ) -> Result<(), TimelineError> {
        let normalized_sub = substitute_path
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty());
        let candidate = Self {
            gap_policy,
            substitute_path: normalized_sub.or_else(|| self.substitute_path.clone()),
            ..self.clone()
        };
        candidate.validate()?;
        self.gap_policy = candidate.gap_policy;
        self.substitute_path = candidate.substitute_path;
        Ok(())
    }

    /// Single authoritative slot resolver for 0-based `slot_offset` relative to `start_number`.
    pub fn resolve_slot(&self, slot_offset: u64) -> ResolvedSequenceFrame<'_> {
        let Some(seq_num) = self.start_number.checked_add(slot_offset) else {
            return ResolvedSequenceFrame::Blank;
        };
        if seq_num > self.end_number {
            return match self.gap_policy {
                GapPolicy::HoldPrevious => self
                    .frames
                    .values()
                    .next_back()
                    .map_or(ResolvedSequenceFrame::Blank, |p| {
                        ResolvedSequenceFrame::ImagePath(p.as_str())
                    }),
                GapPolicy::LeaveBlank | GapPolicy::SubstitutePath => ResolvedSequenceFrame::Blank,
            };
        }
        if let Some(path) = self.frames.get(&seq_num) {
            return ResolvedSequenceFrame::ImagePath(path.as_str());
        }
        match self.gap_policy {
            GapPolicy::LeaveBlank => ResolvedSequenceFrame::Blank,
            GapPolicy::HoldPrevious => self
                .frames
                .range(..seq_num)
                .next_back()
                .map_or(ResolvedSequenceFrame::Blank, |(_, p)| {
                    ResolvedSequenceFrame::ImagePath(p.as_str())
                }),
            GapPolicy::SubstitutePath => self
                .substitute_path
                .as_deref()
                .filter(|p| !p.trim().is_empty())
                .map_or(
                    ResolvedSequenceFrame::Blank,
                    ResolvedSequenceFrame::ImagePath,
                ),
        }
    }

    /// Resolves the active frame for a clip-local timeline frame offset, accounting for
    /// `source_in_frame` / `source_in_ms` and playback `speed`.
    pub fn resolve_at_timeline_frame(
        &self,
        local_frame_offset: u64,
        source_in_frame: Option<u64>,
        source_in_ms: u32,
        fps: u32,
        speed: f64,
    ) -> ResolvedSequenceFrame<'_> {
        let in_slots = source_in_frame
            .unwrap_or_else(|| TimelineSequence::frame_index_for_time_ms(source_in_ms, fps));
        let advance = if (speed - 1.0).abs() <= 1e-6 || !speed.is_finite() {
            local_frame_offset
        } else {
            let product = (local_frame_offset as f64) * speed.max(0.01);
            let nearest = product.round();
            let tol = 1e-12 * product.abs().max(1.0);
            let raw = if (nearest - product).abs() <= tol {
                nearest
            } else {
                product.floor()
            };
            raw.max(0.0) as u64
        };
        self.resolve_slot(in_slots.saturating_add(advance))
    }

    /// Returns all unique file paths referenced by this sequence (every present frame plus
    /// `substitute_path` when configured), in deterministic order.
    pub fn all_referenced_paths(&self) -> Vec<&str> {
        let mut out: Vec<&str> = Vec::with_capacity(self.frames.len() + 1);
        for path in self.frames.values() {
            if !path.trim().is_empty() && !out.contains(&path.as_str()) {
                out.push(path.as_str());
            }
        }
        if let Some(ref sub) = self.substitute_path {
            if !sub.trim().is_empty() && !out.contains(&sub.as_str()) {
                out.push(sub.as_str());
            }
        }
        out
    }

    /// Returns only the file paths that must exist on disk to render/export this sequence.
    pub fn required_render_paths(&self) -> Vec<&str> {
        let mut out: Vec<&str> = Vec::with_capacity(self.frames.len() + 1);
        for path in self.frames.values() {
            if !path.trim().is_empty() && !out.contains(&path.as_str()) {
                out.push(path.as_str());
            }
        }
        if self.gap_policy == GapPolicy::SubstitutePath && !self.missing_indices.is_empty() {
            if let Some(ref sub) = self.substitute_path {
                if !sub.trim().is_empty() && !out.contains(&sub.as_str()) {
                    out.push(sub.as_str());
                }
            }
        }
        out
    }

    /// Remaps all frame paths and `substitute_path` according to `remap`, returning the count updated.
    pub fn remap_paths(&mut self, remap: &BTreeMap<String, String>) -> usize {
        let mut changed = 0_usize;
        for path in self.frames.values_mut() {
            if let Some(next) = remap.get(path) {
                *path = next.clone();
                changed += 1;
            }
        }
        if let Some(next) = self
            .substitute_path
            .as_ref()
            .and_then(|existing| remap.get(existing))
        {
            self.substitute_path = Some(next.clone());
            changed += 1;
        }
        changed
    }
}

/// Declarative specification for exporting a timeline range as a transparent PNG sequence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PngSequenceExportSpec {
    pub output_dir: String,
    #[serde(default = "default_export_prefix")]
    pub prefix: String,
    #[serde(default = "default_export_start_number")]
    pub start_number: u64,
    #[serde(default = "default_export_pad_width")]
    pub pad_width: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_frame: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_frame: Option<u64>,
    #[serde(default = "default_true")]
    pub transparent_background: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_hex: Option<String>,
}

impl PngSequenceExportSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.output_dir.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "連番PNGの書き出し先フォルダを指定してください".to_string(),
            ));
        }
        if self.pad_width > 12 {
            return Err(TimelineError::InvalidSpec(
                "ゼロ埋め桁数は 0〜12 の範囲で指定してください".to_string(),
            ));
        }
        if let (Some(w), Some(h)) = (self.width, self.height) {
            if !(16..=7_680).contains(&w) || !(16..=7_680).contains(&h) {
                return Err(TimelineError::InvalidSpec(format!(
                    "書き出し解像度が範囲外です: {w}x{h}"
                )));
            }
        }
        if let (Some(sf), Some(ef)) = (self.start_frame, self.end_frame) {
            if ef <= sf {
                return Err(TimelineError::InvalidSpec(format!(
                    "書き出しフレーム範囲が不正です: {sf}..{ef}"
                )));
            }
        }
        Ok(())
    }
}

/// Summary returned after exporting a timeline as a numbered transparent PNG sequence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PngSequenceExportOutcome {
    pub output_dir: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub start_number: u64,
    pub frame_count: u64,
    pub exported_paths: Vec<String>,
}

fn extract_filename(path_or_name: &str) -> &str {
    path_or_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(path_or_name)
        .trim()
}
