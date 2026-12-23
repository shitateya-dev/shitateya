//! Pure-domain non-destructive multi-aspect video reframe planner (Issue #459).
//!
//! Converts any authored `TimelineSequence` (e.g. a `1920×1080` 16:9 YouTube master)
//! into a standalone reframed clone for arbitrary delivery aspect ratios (`16:9`, `9:16`,
//! `1:1`, `4:5`, etc.) without ever mutating the user's open `.sht` project.
//!
//! Guarantees:
//! - 100% pure domain logic (zero filesystem, process, image, FFmpeg, or UI dependencies).
//! - Even H.264-compatible output dimensions (`16..=7680`).
//! - Three deterministic framing strategies:
//!   - `CoverCrop`: full-bleed `ClipFitMode::Cover` preserving focal/pan/crop with 0 black bars.
//!   - `BlurFill`: synthetic muted `Cover` blurred-darkened background track beneath `V1` +
//!     sharp `Contain` foreground on top (0 black bars across mismatched aspect ratios, zero
//!     audio duplication, identical across Preview and FFmpeg Export).
//!   - `ContainLetterbox`: explicit `ClipFitMode::Contain` preserving entire frame uncropped.
//! - Automatic Japanese/English kinsoku-aware subtitle safe-margin reflow keeping rendered
//!   subtitles strictly inside the horizontal safe zone (`target_w * 0.86`).

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use super::karaoke::{reflow_karaoke_cue_for_safe_margin, KaraokeSubtitleSpec};
use super::subtitle_wrap::wrap_subtitle_lines;
use super::subtitles::{
    subtitle_scale, SubtitlePosition, MAX_SUBTITLE_LETTER_SPACING, MIN_SUBTITLE_LETTER_SPACING,
};
use super::visibility::{is_subtitle_track_renderable, is_visual_track_renderable};
use super::{
    is_model3d_path, ClipFitMode, ClipTransform, EffectKind, EffectSpec, TimelineError,
    TimelineSequence, TimelineTrack, TrackKind,
};

/// Synthetic track identifier inserted beneath the primary video track for `BlurFill`.
pub const BLUR_FILL_TRACK_ID: &str = "__reframe_blur_bg";
/// Gaussian blur sigma applied to the full-bleed ambient backdrop in `BlurFill` mode.
pub const BLUR_FILL_SIGMA: f64 = 22.0;
/// Subtle exposure darkening applied to the `BlurFill` backdrop so foreground footage pops
/// while keeping the top/bottom/side fill visibly rich (never crushed to black).
pub const BLUR_FILL_EXPOSURE_DELTA: f64 = -1.1;
/// Slight zoom overscan on the `BlurFill` backdrop to prevent Gaussian blur edge bleed.
pub const BLUR_FILL_OVERSCAN_ZOOM: f64 = 1.04;
/// Upper zoom bound applied to the `BlurFill` backdrop (matching `ClipTransform::validate`).
const MAX_BLUR_FILL_ZOOM: f64 = 10.0;
/// Horizontal safe-margin fraction for automatic subtitle reflow (`86%` of frame width).
pub const SUBTITLE_SAFE_WIDTH_RATIO: f64 = 0.86;
/// Maximum allowed character length for variant target ID / label metadata.
const MAX_VARIANT_TEXT_CHARS: usize = 128;
/// Maximum allowed character length per generated output filename component.
const MAX_FILENAME_COMPONENT_CHARS: usize = 120;
/// Maximum raw key characters rendered into diagnostic error strings.
const MAX_DIAGNOSTIC_KEY_CHARS: usize = 64;

#[inline]
fn finite_or(value: f64, fallback: f64) -> f64 {
    let out = if value.is_finite() { value } else { fallback };
    if out == 0.0 {
        0.0
    } else {
        out
    }
}

#[inline]
fn is_unsafe_meta_char(ch: char) -> bool {
    ch.is_control()
        || matches!(
            ch,
            '\u{2028}'
                | '\u{2029}'
                | '\u{FEFF}'
                | '\u{200B}'..='\u{200F}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2066}'..='\u{2069}'
        )
}

#[inline]
fn trim_whitespace_and_bom(raw: &str) -> &str {
    raw.trim_matches(|c: char| c.is_whitespace() || c == '\u{FEFF}')
}

#[inline]
fn trim_horizontal_whitespace_and_bom(raw: &str) -> &str {
    raw.trim_matches(|c: char| matches!(c, ' ' | '\t' | '\u{3000}' | '\u{00A0}' | '\u{FEFF}'))
}

fn sanitize_key_for_error(raw: &str) -> String {
    let mut out = String::new();
    let mut out_len = 0usize;
    for ch in raw.chars() {
        let piece = if is_unsafe_meta_char(ch) {
            format!("\\u{{{:04X}}}", ch as u32)
        } else {
            ch.to_string()
        };
        let piece_len = piece.chars().count();
        if out_len + piece_len > MAX_DIAGNOSTIC_KEY_CHARS {
            out.push('…');
            break;
        }
        out.push_str(&piece);
        out_len += piece_len;
    }
    out
}

fn validate_variant_text(raw: &str, field_name: &str) -> Result<(), TimelineError> {
    let trimmed = trim_horizontal_whitespace_and_bom(raw);
    if trimmed.is_empty() {
        return Err(TimelineError::InvalidSpec(format!(
            "Video variant target {field_name} must not be empty"
        )));
    }
    if trimmed.chars().count() > MAX_VARIANT_TEXT_CHARS {
        return Err(TimelineError::InvalidSpec(format!(
            "Video variant target {field_name} must not exceed {MAX_VARIANT_TEXT_CHARS} characters"
        )));
    }
    if trimmed.chars().any(is_unsafe_meta_char) {
        return Err(TimelineError::InvalidSpec(format!(
            "Video variant target {field_name} contains unsafe control or invisible characters"
        )));
    }
    Ok(())
}

#[inline]
fn finite_nonzero_default(value: f64, default: f64) -> f64 {
    if !value.is_finite() || (value == 0.0 && value.is_sign_negative()) {
        default
    } else {
        value
    }
}

fn sanitize_clip_transform(tr: &mut ClipTransform) {
    tr.crop_x = finite_or(tr.crop_x, 0.0);
    tr.crop_y = finite_or(tr.crop_y, 0.0);
    tr.crop_width = finite_nonzero_default(tr.crop_width, 1.0);
    tr.crop_height = finite_nonzero_default(tr.crop_height, 1.0);
    tr.zoom = finite_nonzero_default(tr.zoom, 1.0);
    tr.pan_x = finite_or(tr.pan_x, 0.0);
    tr.pan_y = finite_or(tr.pan_y, 0.0);
    tr.rotation_deg = finite_or(tr.rotation_deg, 0.0);
    tr.opacity = finite_nonzero_default(tr.opacity, 1.0);
}

fn normalize_subtitle_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push('\n');
            }
            '\n' | '\u{2028}' | '\u{2029}' | '\u{0085}' => out.push('\n'),
            '\t' => out.push(' '),
            c if is_unsafe_meta_char(c) => {}
            c => out.push(c),
        }
    }
    out
}

fn strip_known_video_extension(input: &str) -> &str {
    for ext in [".mp4", ".webm", ".mov"] {
        if input.len() >= ext.len() {
            let split = input.len() - ext.len();
            if input.is_char_boundary(split) && input[split..].eq_ignore_ascii_case(ext) {
                return &input[..split];
            }
        }
    }
    input
}

fn remove_existing_blur_fill_tracks(sequence: &mut TimelineSequence) {
    let mut removed_ids: BTreeSet<String> = BTreeSet::new();
    sequence.tracks.retain(|track| {
        if track.id == BLUR_FILL_TRACK_ID {
            for clip in &track.clips {
                removed_ids.insert(clip.id.clone());
            }
            false
        } else {
            true
        }
    });
    if !removed_ids.is_empty() {
        sequence
            .speed_ramps
            .retain(|ramp| !removed_ids.contains(&ramp.clip_id));
        sequence
            .clip_image_sequences
            .retain(|id, _| !removed_ids.contains(id));
        sequence
            .clip_source_fps
            .retain(|id, _| !removed_ids.contains(id));
    }
}

/// Minimum aspect-ratio divergence (0.5%) required before inserting a `BlurFill` backdrop track.
const ASPECT_MATCH_EPSILON: f64 = 0.005;

/// Framing strategy used when reframing a master sequence to a different output aspect ratio.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VideoAspectReframeMode {
    /// Automatically fills the target canvas (`ClipFitMode::Cover`) with zero black bars,
    /// preserving each clip's focal/pan framing.
    CoverCrop,
    /// Renders a full-bleed Gaussian-blurred, gently darkened backdrop behind the crisp
    /// `ClipFitMode::Contain` foreground so mismatched ratios have cinema fill instead of black bars.
    #[default]
    BlurFill,
    /// Preserves the entire source picture uncropped inside the target frame (`ClipFitMode::Contain`).
    ContainLetterbox,
}

impl VideoAspectReframeMode {
    pub fn parse_key(key: &str) -> Result<Self, TimelineError> {
        let trimmed = trim_whitespace_and_bom(key);
        if trimmed.is_empty() || trimmed.chars().any(is_unsafe_meta_char) {
            return Err(TimelineError::InvalidSpec(format!(
                "Unsupported video reframe mode '{}' (expected cover_crop, blur_fill, or contain_letterbox)",
                sanitize_key_for_error(trimmed)
            )));
        }
        match trimmed.to_ascii_lowercase().as_str() {
            "cover_crop" | "cover" => Ok(Self::CoverCrop),
            "blur_fill" | "blur" => Ok(Self::BlurFill),
            "contain_letterbox" | "contain" => Ok(Self::ContainLetterbox),
            _ => Err(TimelineError::InvalidSpec(format!(
                "Unsupported video reframe mode '{}' (expected cover_crop, blur_fill, or contain_letterbox)",
                sanitize_key_for_error(trimmed)
            ))),
        }
    }

    pub fn as_key(self) -> &'static str {
        match self {
            Self::CoverCrop => "cover_crop",
            Self::BlurFill => "blur_fill",
            Self::ContainLetterbox => "contain_letterbox",
        }
    }
}

/// Target delivery specification for one variant in a multi-aspect batch video export.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoVariantTargetSpec {
    pub id: String,
    pub label: String,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub reframe_mode: VideoAspectReframeMode,
    pub output_suffix: String,
    #[serde(default = "default_subtitle_safe_reflow")]
    pub subtitle_safe_reflow: bool,
}

fn default_subtitle_safe_reflow() -> bool {
    true
}

impl VideoVariantTargetSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_variant_text(&self.id, "id")?;
        validate_variant_text(&self.label, "label")?;
        if self.width < 16 || self.height < 16 || self.width > 7680 || self.height > 7680 {
            return Err(TimelineError::InvalidSpec(format!(
                "Video variant '{}' dimensions ({}x{}) must be within 16..=7680",
                sanitize_key_for_error(trim_whitespace_and_bom(&self.id)),
                self.width,
                self.height
            )));
        }
        Ok(())
    }

    pub fn normalized_dimensions(&self) -> (u32, u32) {
        (
            normalize_even_video_dimension(self.width),
            normalize_even_video_dimension(self.height),
        )
    }
}

/// Export outcome for one variant produced by a multi-aspect batch export.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExportedVideoVariantResult {
    pub variant_id: String,
    pub label: String,
    pub width: u32,
    pub height: u32,
    pub output_path: String,
    pub duration_ms: u32,
    pub file_size_bytes: u64,
}

/// Clamps `dim` to `[16, 7680]` and rounds odd dimensions up to the nearest even pixel
/// required by H.264 `yuv420p` encoders.
pub fn normalize_even_video_dimension(dim: u32) -> u32 {
    let clamped = dim.clamp(16, 7680);
    if clamped.is_multiple_of(2) {
        clamped
    } else {
        (clamped + 1).min(7680)
    }
}

/// Sanitizes a filename stem or suffix segment so generated variant filenames never contain
/// path separators or control characters.
pub fn sanitize_variant_filename_component(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|ch| match ch {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if is_unsafe_meta_char(c) => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c: char| matches!(c, '.' | '_') || c.is_whitespace());
    let truncated: String = trimmed.chars().take(MAX_FILENAME_COMPONENT_CHARS).collect();
    truncated
        .trim_matches(|c: char| matches!(c, '.' | '_') || c.is_whitespace())
        .to_string()
}

/// Builds the deterministic MP4 filename for a multi-aspect variant
/// (e.g. `("my-video.mp4", "9x16")` -> `"my-video_9x16.mp4"`).
pub fn build_variant_output_filename(base_name: &str, suffix: &str) -> String {
    let trimmed = base_name.trim();
    let without_ext = strip_known_video_extension(trimmed);
    let safe_base = sanitize_variant_filename_component(without_ext);
    let safe_base = if safe_base.is_empty() {
        "shitateya_export".to_string()
    } else {
        safe_base
    };
    let safe_suffix = sanitize_variant_filename_component(suffix);
    if safe_suffix.is_empty() {
        format!("{safe_base}.mp4")
    } else {
        format!("{safe_base}_{safe_suffix}.mp4")
    }
}

/// Non-destructively clones `source` and adapts its canvas dimensions, primary visual track
/// framing, optional `BlurFill` ambient backdrop track, and subtitle safe-margin layout for
/// `target`.
///
/// The original `source` sequence is never mutated.
pub fn build_reframed_sequence_for_variant(
    source: &TimelineSequence,
    target: &VideoVariantTargetSpec,
) -> TimelineSequence {
    // Expand 1-level compound clips before reframing so primary video clips, BlurFill backdrops,
    // overlay tracks, and nested subtitle cues are all reframed cleanly without mutating `source`.
    let mut reframed = source.expanded_for_evaluation().into_owned();
    let src_w = source.width.max(16);
    let src_h = source.height.max(16);
    let (target_w, target_h) = target.normalized_dimensions();

    reframed.width = target_w;
    reframed.height = target_h;

    // 再変換時の二重背景・入れ子 ID・対応表重複を防ぐため既存の背景ぼかし層を先に除去する。
    remove_existing_blur_fill_tracks(&mut reframed);

    apply_reframe_mode_to_tracks(
        &mut reframed,
        src_w,
        src_h,
        target_w,
        target_h,
        target.reframe_mode,
    );

    if target.subtitle_safe_reflow {
        reflow_subtitles_for_safe_margin(&mut reframed, src_w, src_h, target_w, target_h);
    } else {
        sanitize_subtitle_styles_only(&mut reframed);
    }

    reframed
}

fn apply_reframe_mode_to_tracks(
    sequence: &mut TimelineSequence,
    src_w: u32,
    src_h: u32,
    target_w: u32,
    target_h: u32,
    mode: VideoAspectReframeMode,
) {
    let Some(primary_idx) = sequence
        .tracks
        .iter()
        .position(|t| t.id != BLUR_FILL_TRACK_ID && is_visual_track_renderable(t))
    else {
        return;
    };

    let model3d_clip_ids: Vec<String> = sequence.clip_model3d.keys().cloned().collect();
    let is_3d_clip = |clip_id: &str, source_path: &str| {
        is_model3d_path(source_path) || model3d_clip_ids.iter().any(|id| id == clip_id)
    };

    match mode {
        VideoAspectReframeMode::CoverCrop => {
            let track = &mut sequence.tracks[primary_idx];
            track.default_fit_mode = Some(ClipFitMode::Cover);
            for clip in &mut track.clips {
                if !is_3d_clip(&clip.id, &clip.source_path) {
                    sanitize_clip_transform(&mut clip.transform);
                    clip.fit_mode = Some(ClipFitMode::Cover);
                }
            }
        }
        VideoAspectReframeMode::ContainLetterbox => {
            let track = &mut sequence.tracks[primary_idx];
            track.default_fit_mode = Some(ClipFitMode::Contain);
            for clip in &mut track.clips {
                if !is_3d_clip(&clip.id, &clip.source_path) {
                    sanitize_clip_transform(&mut clip.transform);
                    clip.fit_mode = Some(ClipFitMode::Contain);
                }
            }
        }
        VideoAspectReframeMode::BlurFill => {
            let src_ar = f64::from(src_w) / f64::from(src_h.max(1));
            let dst_ar = f64::from(target_w) / f64::from(target_h.max(1));
            let aspect_diff = (src_ar - dst_ar).abs() / src_ar.max(dst_ar).max(1e-6);

            let primary_track_id = sequence.tracks[primary_idx].id.clone();
            let mut bg_clips = Vec::new();
            let mut used_bg_ids: BTreeSet<String> = BTreeSet::new();
            let mut mirrored_ramps = Vec::new();
            let mut mirrored_image_sequences = Vec::new();
            let mut mirrored_source_fps = Vec::new();

            {
                let speed_ramps = &sequence.speed_ramps;
                let image_sequences = &sequence.clip_image_sequences;
                let source_fps_map = &sequence.clip_source_fps;
                let track = &mut sequence.tracks[primary_idx];
                track.default_fit_mode = Some(ClipFitMode::Contain);
                for clip in &mut track.clips {
                    if is_3d_clip(&clip.id, &clip.source_path) {
                        continue;
                    }
                    sanitize_clip_transform(&mut clip.transform);
                    clip.fit_mode = Some(ClipFitMode::Contain);

                    if aspect_diff >= ASPECT_MATCH_EPSILON
                        && clip.duration_ms > 0
                        && !clip.source_path.trim().is_empty()
                    {
                        let mut bg_clip = clip.clone();
                        let base_bg_id =
                            format!("{BLUR_FILL_TRACK_ID}_{primary_track_id}_{}", clip.id);
                        let bg_id = if used_bg_ids.insert(base_bg_id.clone()) {
                            base_bg_id
                        } else {
                            let mut seq = 2usize;
                            loop {
                                let candidate = format!("{base_bg_id}_{seq}");
                                if used_bg_ids.insert(candidate.clone()) {
                                    break candidate;
                                }
                                seq += 1;
                            }
                        };
                        bg_clip.id = bg_id.clone();
                        bg_clip.name = format!("{} (ぼかし背景)", clip.name);
                        // CRITICAL: never duplicate embedded audio from the backdrop layer.
                        bg_clip.muted = true;
                        bg_clip.fit_mode = Some(ClipFitMode::Cover);
                        let base_zoom =
                            if bg_clip.transform.zoom.is_finite() && bg_clip.transform.zoom > 0.0 {
                                bg_clip.transform.zoom
                            } else {
                                1.0
                            };
                        bg_clip.transform.zoom =
                            base_zoom.clamp(BLUR_FILL_OVERSCAN_ZOOM, MAX_BLUR_FILL_ZOOM);
                        bg_clip.transform.pan_x = 0.0;
                        bg_clip.transform.pan_y = 0.0;
                        bg_clip.transform.opacity = 1.0;
                        bg_clip.keyframes.clear();
                        let base_exposure = finite_or(bg_clip.adjustment.exposure, 0.0);
                        bg_clip.adjustment.exposure = finite_or(
                            (base_exposure + BLUR_FILL_EXPOSURE_DELTA).clamp(-5.0, 5.0),
                            0.0,
                        );
                        // Retain timing-affecting Speed effects only; strip decorative frame/key
                        // effects and apply a cinema Gaussian blur.
                        bg_clip
                            .effects
                            .retain(|eff| eff.enabled && eff.kind == EffectKind::Speed);
                        bg_clip.effects.push(EffectSpec {
                            id: format!("{bg_id}_gblur"),
                            kind: EffectKind::GaussianBlur,
                            enabled: true,
                            intensity: BLUR_FILL_SIGMA,
                            color_hex: None,
                            secondary: None,
                        });
                        if let Some(ramp) = speed_ramps.iter().find(|r| r.clip_id == clip.id) {
                            let mut bg_ramp = ramp.clone();
                            bg_ramp.clip_id = bg_id.clone();
                            mirrored_ramps.push(bg_ramp);
                        }
                        if let Some(seq_spec) = image_sequences.get(&clip.id) {
                            mirrored_image_sequences.push((bg_id.clone(), seq_spec.clone()));
                        }
                        if let Some(&src_fps) = source_fps_map.get(&clip.id) {
                            mirrored_source_fps.push((bg_id.clone(), src_fps));
                        }
                        bg_clips.push(bg_clip);
                    }
                }
            }

            if !bg_clips.is_empty() {
                sequence.speed_ramps.extend(mirrored_ramps);
                for (bg_id, seq_spec) in mirrored_image_sequences {
                    sequence.clip_image_sequences.insert(bg_id, seq_spec);
                }
                for (bg_id, src_fps) in mirrored_source_fps {
                    sequence.clip_source_fps.insert(bg_id, src_fps);
                }
                let bg_track = TimelineTrack {
                    id: BLUR_FILL_TRACK_ID.to_string(),
                    name: "Reframe Blur Backdrop".to_string(),
                    kind: TrackKind::Video,
                    muted: false,
                    solo: false,
                    visible: true,
                    volume_db: -60.0,
                    gain_db: 0.0,
                    pan: 0.0,
                    clips: bg_clips,
                    subtitle_cues: Vec::new(),
                    default_fit_mode: Some(ClipFitMode::Cover),
                    default_subtitle_style: None,
                };
                sequence.tracks.insert(0, bg_track);
            }
        }
    }
}

fn sanitize_subtitle_styles_only(sequence: &mut TimelineSequence) {
    for track in &mut sequence.tracks {
        if !is_subtitle_track_renderable(track) {
            continue;
        }
        for cue in &mut track.subtitle_cues {
            cue.style.outline_width = finite_or(cue.style.outline_width, 0.0).clamp(0.0, 24.0);
            cue.style.letter_spacing = finite_or(cue.style.letter_spacing, 0.0)
                .clamp(MIN_SUBTITLE_LETTER_SPACING, MAX_SUBTITLE_LETTER_SPACING);
            cue.style.offset_x = finite_or(cue.style.offset_x, 0.0).clamp(-1.0, 1.0);
            cue.style.offset_y = finite_or(cue.style.offset_y, 0.0).clamp(-1.0, 1.0);
        }
    }
}

fn reflow_subtitles_for_safe_margin(
    sequence: &mut TimelineSequence,
    src_w: u32,
    src_h: u32,
    target_w: u32,
    target_h: u32,
) {
    let width_ratio = finite_or(f64::from(target_w) / f64::from(src_w), 1.0);
    let height_ratio = finite_or(f64::from(target_h) / f64::from(src_h), 1.0);
    let dim_ratio = width_ratio.min(height_ratio);

    let src_sub_scale = subtitle_scale(src_w, src_h);
    let dst_sub_scale = subtitle_scale(target_w, target_h);
    // Compensate for `subtitle_scale(w, h) = min(w, h) / 1080` so shrinking a landscape master
    // to portrait/square gently scales typography (sqrt damping preserves mobile legibility while
    // wrapping long lines cleanly inside the 86% horizontal safe margin).
    let raw_style_scale = if dst_sub_scale > 1e-6 {
        finite_or(dim_ratio * (src_sub_scale / dst_sub_scale), dim_ratio)
    } else {
        dim_ratio
    };
    let style_scale = if raw_style_scale < 1.0 {
        raw_style_scale.max(0.25).sqrt()
    } else {
        raw_style_scale.min(1.5)
    };
    let landscape_to_portrait = target_h > target_w && src_h <= src_w;

    for track in &mut sequence.tracks {
        if !is_subtitle_track_renderable(track) {
            continue;
        }
        for cue in &mut track.subtitle_cues {
            let orig_font = cue.style.font_size.max(8);
            let min_readable = orig_font.clamp(8, 20);
            let scaled_font =
                ((f64::from(orig_font) * style_scale).round() as u32).clamp(min_readable, 240);
            let applied_ratio = f64::from(scaled_font) / f64::from(orig_font);

            cue.style.font_size = scaled_font;
            cue.style.outline_width =
                finite_or(finite_or(cue.style.outline_width, 0.0) * applied_ratio, 0.0)
                    .clamp(0.0, 24.0);
            cue.style.letter_spacing = finite_or(
                finite_or(cue.style.letter_spacing, 0.0) * applied_ratio,
                0.0,
            )
            .clamp(MIN_SUBTITLE_LETTER_SPACING, MAX_SUBTITLE_LETTER_SPACING);
            cue.style.offset_x = finite_or(
                finite_or(cue.style.offset_x, 0.0) * width_ratio.min(1.0),
                0.0,
            )
            .clamp(-0.30, 0.30);

            let base_offset_y = finite_or(cue.style.offset_y, 0.0).clamp(-1.0, 1.0);
            if landscape_to_portrait && cue.style.position == SubtitlePosition::Bottom {
                // Keep bottom subtitles comfortably above vertical platform UI overlays.
                cue.style.offset_y = finite_or((base_offset_y - 0.05).clamp(-0.35, 0.0), 0.0);
            } else {
                cue.style.offset_y = base_offset_y;
            }

            if cue
                .karaoke
                .as_ref()
                .is_some_and(KaraokeSubtitleSpec::is_active)
            {
                reflow_karaoke_cue_for_safe_margin(
                    cue,
                    min_readable,
                    target_w,
                    dst_sub_scale,
                    SUBTITLE_SAFE_WIDTH_RATIO,
                );
            } else {
                let clean_text = normalize_subtitle_text(&cue.text);
                if clean_text.is_empty() {
                    cue.text = String::new();
                    continue;
                }
                let rendered_font_px = f64::from(cue.style.font_size) * dst_sub_scale;
                let rendered_spacing_px = cue.style.letter_spacing * dst_sub_scale;
                let pad_x = (rendered_font_px * 0.55).max(8.0 * dst_sub_scale);
                let safe_text_width = (f64::from(target_w) * SUBTITLE_SAFE_WIDTH_RATIO
                    - pad_x * 2.0)
                    .max(rendered_font_px * 2.0);
                let wrapped = wrap_subtitle_lines(
                    &clean_text,
                    rendered_font_px,
                    rendered_spacing_px,
                    safe_text_width,
                );
                cue.text = if wrapped.is_empty() {
                    clean_text
                } else {
                    wrapped.join("\n")
                };
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::features::timeline::domain::{
        subtitle_wrap::estimate_line_width_px, ClipColorAdjustment, ClipTransform, SubtitleCue,
        SubtitleStyle, TimelineClip,
    };

    fn sample_landscape_sequence() -> TimelineSequence {
        let mut seq = TimelineSequence::default_studio_layout(
            "proj_reframe_unit".to_string(),
            1920,
            1080,
            30,
        );
        seq.tracks[0].clips.push(TimelineClip {
            id: "clip_main".to_string(),
            name: "Main 16:9".to_string(),
            source_path: "/tmp/sample.mp4".to_string(),
            start_ms: 0,
            duration_ms: 2000,
            source_in_ms: 0,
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
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
        });
        seq.tracks[2].subtitle_cues.push(SubtitleCue {
            id: "sub_long".to_string(),
            start_ms: 0,
            end_ms: 2000,
            text: "横長マスタから縦長ショート動画へ自動リフレーム書き出し".to_string(),
            style: SubtitleStyle {
                font_size: 56,
                outline_width: 3.0,
                ..SubtitleStyle::default()
            },
            karaoke: None,
        });
        seq
    }

    #[test]
    fn blur_fill_inserts_muted_backdrop_and_keeps_source_untouched() {
        let source = sample_landscape_sequence();
        let target = VideoVariantTargetSpec {
            id: "shorts_9_16".to_string(),
            label: "ショート 9:16".to_string(),
            width: 1080,
            height: 1920,
            reframe_mode: VideoAspectReframeMode::BlurFill,
            output_suffix: "9x16".to_string(),
            subtitle_safe_reflow: true,
        };

        let reframed = build_reframed_sequence_for_variant(&source, &target);

        assert_eq!(source.width, 1920);
        assert_eq!(source.height, 1080);
        assert_eq!(source.tracks[0].id, "v1");
        assert_eq!(source.tracks[2].subtitle_cues[0].style.font_size, 56);

        assert_eq!(reframed.width, 1080);
        assert_eq!(reframed.height, 1920);
        assert_eq!(reframed.tracks[0].id, BLUR_FILL_TRACK_ID);
        assert_eq!(reframed.tracks[0].clips.len(), 1);
        assert!(reframed.tracks[0].clips[0].muted);
        assert_eq!(
            reframed.tracks[0].clips[0].fit_mode,
            Some(ClipFitMode::Cover)
        );
        assert!(reframed.tracks[0].clips[0]
            .effects
            .iter()
            .any(|e| e.kind == EffectKind::GaussianBlur && e.intensity >= 20.0));
        assert_eq!(reframed.tracks[1].id, "v1");
        assert_eq!(
            reframed.tracks[1].clips[0].fit_mode,
            Some(ClipFitMode::Contain)
        );

        let sub_track = reframed
            .tracks
            .iter()
            .find(|t| t.kind == TrackKind::Subtitle)
            .expect("subtitle track");
        let cue = &sub_track.subtitle_cues[0];
        assert!(cue.style.font_size < 56);
        assert!(cue.style.font_size >= 24);
        assert!(
            cue.text.contains('\n'),
            "long Japanese cue must wrap on 9:16"
        );
        let scale = subtitle_scale(1080, 1920);
        for line in cue.text.lines() {
            let line_w = estimate_line_width_px(
                line,
                f64::from(cue.style.font_size) * scale,
                cue.style.letter_spacing * scale,
            );
            assert!(
                line_w <= 1080.0 * SUBTITLE_SAFE_WIDTH_RATIO,
                "line '{line}' width {line_w:.1}px exceeded 9:16 safe width"
            );
        }
    }

    #[test]
    fn cover_crop_and_contain_set_explicit_fit_modes_without_backdrop_track() {
        let source = sample_landscape_sequence();
        let cover_target = VideoVariantTargetSpec {
            id: "square".to_string(),
            label: "正方形 1:1".to_string(),
            width: 1080,
            height: 1080,
            reframe_mode: VideoAspectReframeMode::CoverCrop,
            output_suffix: "1x1".to_string(),
            subtitle_safe_reflow: true,
        };
        let covered = build_reframed_sequence_for_variant(&source, &cover_target);
        assert_eq!(covered.tracks[0].id, "v1");
        assert_eq!(
            covered.tracks[0].clips[0].fit_mode,
            Some(ClipFitMode::Cover)
        );

        let contain_target = VideoVariantTargetSpec {
            id: "vertical_contain".to_string(),
            label: "縦長余白 9:16".to_string(),
            width: 1080,
            height: 1920,
            reframe_mode: VideoAspectReframeMode::ContainLetterbox,
            output_suffix: "9x16_fit".to_string(),
            subtitle_safe_reflow: false,
        };
        let contained = build_reframed_sequence_for_variant(&source, &contain_target);
        assert_eq!(contained.tracks[0].id, "v1");
        assert_eq!(
            contained.tracks[0].clips[0].fit_mode,
            Some(ClipFitMode::Contain)
        );
        assert_eq!(contained.tracks[2].subtitle_cues[0].style.font_size, 56);
    }

    #[test]
    fn filename_builder_strips_extension_and_sanitizes_suffix() {
        assert_eq!(
            build_variant_output_filename("my-video.mp4", "9x16"),
            "my-video_9x16.mp4"
        );
        assert_eq!(
            build_variant_output_filename("製品紹介", "1x1"),
            "製品紹介_1x1.mp4"
        );
        assert_eq!(normalize_even_video_dimension(1081), 1082);
    }
}
