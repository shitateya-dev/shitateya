//! Composition-root bridge translating a project's `TimelineSequence` into
//! a pure-Rust `audio_dsp` stem batch export request and executing it safely.
//!
//! Keeps `features/audio_dsp` and `features/timeline` strictly decoupled.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::features::audio_dsp::adapters::FsStemExportPort;
use crate::features::audio_dsp::application::flows::{
    StemBatchExportOutcome, StemBatchExportRequest, StemExportFlow, StemExportIoPort,
};
use crate::features::audio_dsp::domain::{
    classify_track_role, is_track_active, resolve_and_validate_filenames,
    validate_stem_export_config, AudioDspError, StemBitDepth, StemCheckSheetFormat, StemClipInput,
    StemDuckingMode, StemDuckingWindow, StemExportConfig, StemPresetId, StemRole, StemSoloPolicy,
    StemTrackInput, StereoPcmBuffer, DEFAULT_FADER_CUTOFF_DB,
};
use crate::features::timeline::adapters::decode_audio_file_pcm_optional;
use crate::features::timeline::domain::{
    is_model3d_path, is_still_image_path, is_visual_track_renderable, TimelineClip,
    TimelineSequence, TimelineTrack, TrackKind, AUDIO_SAMPLE_RATE,
};

use super::{CoreError, ShitateyaApp};

const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// High-level stem batch export options accepted from CLI, MCP, and Tauri IPC.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ProjectStemExportOptions {
    pub output_dir: PathBuf,
    pub preset: Option<StemPresetId>,
    pub roles: Option<Vec<StemRole>>,
    pub bit_depth: Option<StemBitDepth>,
    pub sample_rate_hz: Option<u32>,
    pub solo_policy: Option<StemSoloPolicy>,
    pub ducking_mode: Option<StemDuckingMode>,
    pub keep_ducking_when_dialogue_excluded: Option<bool>,
    pub normalize_enabled: Option<bool>,
    pub target_lufs: Option<f64>,
    pub lufs_tolerance_db: Option<f64>,
    pub limiter_enabled: Option<bool>,
    pub ceiling_dbtp: Option<f64>,
    pub filename_template: Option<String>,
    pub checksheet_base_name: Option<String>,
    pub checksheet_formats: Option<Vec<StemCheckSheetFormat>>,
    #[serde(default)]
    pub role_overrides: BTreeMap<String, StemRole>,
}

/// Parses a preset slug accepting both short CLI aliases and canonical Part 2 slugs.
pub fn parse_stem_preset_strict(raw: &str) -> Result<StemPresetId, AudioDspError> {
    match raw.trim() {
        "broadcast" | "broadcast_cm" => Ok(StemPresetId::BroadcastCm),
        "program" => Ok(StemPresetId::Program),
        "web" | "web_streaming" => Ok(StemPresetId::WebStreaming),
        "me_international" => Ok(StemPresetId::MeInternational),
        other => Err(AudioDspError::PresetNotFound(format!(
            "unknown stem delivery preset '{other}' (expected broadcast|broadcast_cm|program|web|web_streaming|me_international)"
        ))),
    }
}

/// Parses a stem role slug strictly.
pub fn parse_stem_role_strict(raw: &str) -> Result<StemRole, AudioDspError> {
    match raw.trim() {
        "dialogue" => Ok(StemRole::Dialogue),
        "bgm" => Ok(StemRole::Bgm),
        "sfx" => Ok(StemRole::Sfx),
        "ambience" => Ok(StemRole::Ambience),
        "full_mix" => Ok(StemRole::FullMix),
        "me_mix" => Ok(StemRole::MeMix),
        other => Err(AudioDspError::InvalidConfig(format!(
            "unknown stem role '{other}' (expected dialogue|bgm|sfx|ambience|full_mix|me_mix)"
        ))),
    }
}

/// Parses an individual stem role slug (excluding derived mixes).
pub fn parse_individual_stem_role_strict(raw: &str) -> Result<StemRole, AudioDspError> {
    let role = parse_stem_role_strict(raw)?;
    if !role.is_individual() {
        return Err(AudioDspError::InvalidConfig(format!(
            "role override must be an individual stem role (dialogue|bgm|sfx|ambience), got '{}'",
            role.slug()
        )));
    }
    Ok(role)
}

/// Parses a solo policy accepting short CLI aliases and canonical Part 2 slugs.
pub fn parse_stem_solo_policy_strict(raw: &str) -> Result<StemSoloPolicy, AudioDspError> {
    match raw.trim() {
        "ignore" | "ignore_solo" => Ok(StemSoloPolicy::IgnoreSolo),
        "respect" | "respect_solo" => Ok(StemSoloPolicy::RespectSolo),
        other => Err(AudioDspError::InvalidConfig(format!(
            "unknown solo_policy '{other}' (expected ignore|ignore_solo|respect|respect_solo)"
        ))),
    }
}

/// Parses a ducking mode accepting short CLI aliases and canonical Part 2 slugs.
pub fn parse_stem_ducking_mode_strict(raw: &str) -> Result<StemDuckingMode, AudioDspError> {
    match raw.trim() {
        "post" | "post_ducking" => Ok(StemDuckingMode::PostDucking),
        "pre" | "pre_ducking" => Ok(StemDuckingMode::PreDucking),
        other => Err(AudioDspError::InvalidConfig(format!(
            "unknown ducking_mode '{other}' (expected post|post_ducking|pre|pre_ducking)"
        ))),
    }
}

/// Parses a check-sheet format slug strictly.
pub fn parse_checksheet_format_strict(raw: &str) -> Result<StemCheckSheetFormat, AudioDspError> {
    match raw.trim() {
        "json" => Ok(StemCheckSheetFormat::Json),
        "markdown" | "md" => Ok(StemCheckSheetFormat::Markdown),
        "csv" => Ok(StemCheckSheetFormat::Csv),
        other => Err(AudioDspError::InvalidConfig(format!(
            "unknown checksheet format '{other}' (expected json|markdown|csv)"
        ))),
    }
}

/// Sanitizes a project name for use in default filenames only.
/// Falls back to `"project"` if empty, `.`, `..`, or a Windows reserved device name.
fn sanitize_default_project_filename(raw_name: &str) -> String {
    let mut sanitized: String = raw_name
        .chars()
        .map(|ch| {
            if matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || ch.is_control()
            {
                '_'
            } else {
                ch
            }
        })
        .collect();
    // Collapse ".." traversal tokens so validate_safe_filename accepts default names.
    while sanitized.contains("..") {
        sanitized = sanitized.replace("..", "_");
    }
    let trimmed = sanitized.trim().trim_end_matches('.').trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return "project".to_string();
    }
    let stem_upper = trimmed
        .split('.')
        .next()
        .unwrap_or(trimmed)
        .trim()
        .to_ascii_uppercase();
    if WINDOWS_RESERVED_NAMES.contains(&stem_upper.as_str()) {
        return "project".to_string();
    }
    trimmed.to_string()
}

fn is_wav_path(path: &str) -> bool {
    Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("wav"))
}

fn build_stem_export_config(
    raw_project_name: &str,
    options: &ProjectStemExportOptions,
) -> Result<StemExportConfig, AudioDspError> {
    if options.normalize_enabled == Some(false) && options.target_lufs.is_some() {
        return Err(AudioDspError::InvalidConfig(
            "cannot combine normalize_enabled=false with target_lufs".to_string(),
        ));
    }
    if options.limiter_enabled == Some(false) && options.ceiling_dbtp.is_some() {
        return Err(AudioDspError::InvalidConfig(
            "cannot combine limiter_enabled=false with ceiling_dbtp".to_string(),
        ));
    }

    let safe_project_name = sanitize_default_project_filename(raw_project_name);
    let mut cfg = match options.preset {
        Some(preset_id) => StemExportConfig::from_preset(safe_project_name, preset_id),
        None => StemExportConfig {
            project_name: safe_project_name,
            ..StemExportConfig::default()
        },
    };

    if let Some(ref roles) = options.roles {
        cfg.roles = roles.clone();
    }
    if let Some(bit_depth) = options.bit_depth {
        cfg.bit_depth = bit_depth;
    }
    if let Some(sample_rate_hz) = options.sample_rate_hz {
        cfg.sample_rate_hz = sample_rate_hz;
    }
    if let Some(solo_policy) = options.solo_policy {
        cfg.solo_policy = solo_policy;
    }
    if let Some(ducking_mode) = options.ducking_mode {
        cfg.ducking_mode = ducking_mode;
    }
    if let Some(keep) = options.keep_ducking_when_dialogue_excluded {
        cfg.keep_ducking_when_dialogue_excluded = keep;
    }
    if let Some(target_lufs) = options.target_lufs {
        cfg.target_lufs = target_lufs;
        if options.normalize_enabled.is_none() {
            cfg.normalize_enabled = true;
        }
    }
    if let Some(normalize_enabled) = options.normalize_enabled {
        cfg.normalize_enabled = normalize_enabled;
    }
    if let Some(lufs_tolerance_db) = options.lufs_tolerance_db {
        cfg.lufs_tolerance_db = lufs_tolerance_db;
    }
    if let Some(ceiling_dbtp) = options.ceiling_dbtp {
        cfg.ceiling_dbtp = ceiling_dbtp;
        if options.limiter_enabled.is_none() {
            cfg.limiter_enabled = true;
        }
    }
    if let Some(limiter_enabled) = options.limiter_enabled {
        cfg.limiter_enabled = limiter_enabled;
    }
    if let Some(ref template) = options.filename_template {
        cfg.filename_template = template.clone();
    }
    if let Some(ref base_name) = options.checksheet_base_name {
        cfg.checksheet_base_name = base_name.clone();
    }
    if let Some(ref formats) = options.checksheet_formats {
        cfg.checksheet_formats = formats.clone();
    }

    Ok(cfg)
}

fn check_clip_unsupported_features(
    sequence: &TimelineSequence,
    clip: &TimelineClip,
) -> Result<(), AudioDspError> {
    let dsp = sequence.clip_audio_dsp(&clip.id);
    let dsp_active = dsp.has_stateful_dsp()
        || dsp.has_pitch_shift()
        || !dsp.volume_keyframes.is_empty()
        || !dsp.pan_keyframes.is_empty()
        || dsp.crossfade_in_ms > 0
        || dsp.crossfade_out_ms > 0;
    if dsp_active {
        return Err(AudioDspError::InvalidConfig(format!(
            "clip '{}' has active ClipAudioDspSpec (EQ/compressor/NR/reverb/echo/pitch/keyframes/crossfade); pure-Rust stem export rejects active clip DSP instead of silently bypassing it",
            clip.id
        )));
    }
    let speed = clip.effective_speed();
    if !speed.is_finite() || (speed - 1.0).abs() > 1e-4 {
        return Err(AudioDspError::InvalidConfig(format!(
            "clip '{}' has non-unity playback speed ({speed:.3}); pure-Rust stem export rejects speed changes instead of silently bypassing them",
            clip.id
        )));
    }
    if let Some(ramp) = sequence.speed_ramp_for_clip(&clip.id) {
        if !ramp.segments.is_empty() {
            return Err(AudioDspError::InvalidConfig(format!(
                "clip '{}' has an active speed_ramp; pure-Rust stem export rejects speed ramps instead of silently bypassing them",
                clip.id
            )));
        }
    }
    Ok(())
}

fn timeline_track_kind_hint(kind: TrackKind) -> Option<String> {
    match kind {
        TrackKind::AudioBgm => Some("bgm".to_string()),
        TrackKind::AudioSfx => Some("sfx".to_string()),
        // AudioAmbient serves both narration/dialogue and ambience in Shitateya;
        // defer to Part 2's fail-closed name classifier to prevent M&E leaks.
        TrackKind::AudioAmbient => None,
        TrackKind::Video => Some("dialogue".to_string()),
        TrackKind::Subtitle => None,
    }
}

fn is_timeline_track_active_for_stems(
    track: &TimelineTrack,
    any_solo: bool,
    solo_policy: StemSoloPolicy,
) -> bool {
    let muted = match track.kind {
        TrackKind::Video => !is_visual_track_renderable(track),
        TrackKind::AudioBgm | TrackKind::AudioAmbient | TrackKind::AudioSfx => track.muted,
        TrackKind::Subtitle => return false,
    };
    if muted {
        return false;
    }
    if track.effective_gain_db() <= DEFAULT_FADER_CUTOFF_DB {
        return false;
    }
    if any_solo && solo_policy == StemSoloPolicy::RespectSolo && !track.solo {
        return false;
    }
    true
}

fn timeline_ducking_trigger_intervals(
    sequence: &TimelineSequence,
    track: &TimelineTrack,
    any_solo: bool,
    solo_policy: StemSoloPolicy,
) -> Vec<(u32, u32)> {
    if track.kind == TrackKind::Subtitle {
        return Vec::new();
    }
    let track_gain = track.effective_gain_db();
    if track_gain <= DEFAULT_FADER_CUTOFF_DB {
        return Vec::new();
    }
    if any_solo && solo_policy == StemSoloPolicy::RespectSolo && !track.solo {
        return Vec::new();
    }
    let mut intervals = Vec::new();
    if track.kind.is_audio() {
        if track.muted {
            return Vec::new();
        }
        for clip in track.clips.iter().filter(|c| !c.muted && c.duration_ms > 0) {
            if clip.effective_audio_gain_db() > DEFAULT_FADER_CUTOFF_DB {
                intervals.push((clip.start_ms, clip.end_ms()));
            }
        }
    } else if track.kind == TrackKind::Video {
        let video_renderable = is_visual_track_renderable(track);
        for clip in track.clips.iter().filter(|c| !c.muted && c.duration_ms > 0) {
            if let Some(edit) = sequence.audio_split_edit_for_clip(&clip.id) {
                if edit.muted {
                    continue;
                }
                if !edit.detached && !video_renderable {
                    continue;
                }
                let source_path = edit
                    .audio_source_path
                    .as_deref()
                    .unwrap_or(&clip.source_path);
                if is_still_image_path(source_path) || is_model3d_path(source_path) {
                    continue;
                }
                if clip.effective_audio_gain_db() + edit.audio_gain_db > DEFAULT_FADER_CUTOFF_DB {
                    let window = edit.resolve_audio_window(clip);
                    if window.duration_ms > 0 {
                        intervals.push((
                            window.start_ms,
                            window.start_ms.saturating_add(window.duration_ms),
                        ));
                    }
                }
            } else if video_renderable
                && !is_still_image_path(&clip.source_path)
                && !is_model3d_path(&clip.source_path)
                && sequence.clip_model3d(&clip.id).is_none()
                && sequence.clip_image_sequence(&clip.id).is_none()
                && clip.effective_audio_gain_db() > DEFAULT_FADER_CUTOFF_DB
            {
                intervals.push((clip.start_ms, clip.end_ms()));
            }
        }
    }
    intervals.sort_by_key(|&(start, end)| (start, end));
    intervals
}

impl ShitateyaApp {
    /// Exports separated stereo WAV stems and QC check sheets (JSON/MD/CSV)
    /// directly from a loaded project's `TimelineSequence` without mutating the project.
    pub fn export_audio_stems(
        &self,
        project_id: &str,
        options: &ProjectStemExportOptions,
    ) -> Result<StemBatchExportOutcome, CoreError> {
        let project = self.project_flows().get_project(project_id)?;
        let raw_sequence = self.timeline_flows().get_timeline(project_id)?;
        let expanded = raw_sequence.expanded_for_evaluation();
        let sequence: &TimelineSequence = &expanded;

        let mut cfg = build_stem_export_config(&project.document.name, options)?;

        // Validate role_overrides keys and values strictly before touching media or filesystem.
        let known_track_ids: HashSet<&str> =
            sequence.tracks.iter().map(|t| t.id.as_str()).collect();
        for (track_id, &role) in &options.role_overrides {
            if !known_track_ids.contains(track_id.as_str()) {
                return Err(AudioDspError::InvalidConfig(format!(
                    "role_overrides references unknown track_id '{track_id}'"
                ))
                .into());
            }
            if !role.is_individual() {
                return Err(AudioDspError::InvalidConfig(format!(
                    "role_overrides['{track_id}'] must be an individual stem role (dialogue/bgm/sfx/ambience), got '{}'",
                    role.slug()
                ))
                .into());
            }
        }

        let any_solo = sequence
            .tracks
            .iter()
            .any(|t| (t.kind.is_audio() || t.kind == TrackKind::Video) && t.solo);

        // Reject master VoiceCleanupSpec if active.
        if let Some(master_vc) = sequence.track_voice_cleanup("master") {
            if master_vc.is_effective() {
                return Err(AudioDspError::InvalidConfig(
                    "timeline has active master VoiceCleanupSpec; pure-Rust stem export rejects active voice cleanup instead of silently bypassing it".to_string(),
                )
                .into());
            }
        }

        let mut stem_tracks: Vec<StemTrackInput> = Vec::new();
        let mut all_input_paths: Vec<PathBuf> = Vec::new();
        let mut pending_non_wav_decode: Vec<(String, String, bool)> = Vec::new();
        let mut extra_warnings: Vec<String> = Vec::new();
        let mut split_clips: Vec<StemClipInput> = Vec::new();
        let mut split_track_has_solo = false;

        // Track metadata for ducking rule validation.
        let mut track_role_map: HashMap<String, StemRole> = HashMap::new();
        let mut active_bgm_track_ids: HashSet<String> = HashSet::new();
        let mut active_dialogue_exists = false;

        // 1. Convert audio tracks and embedded video audio tracks (excluding muted clips and
        //    non-audio visual clips). Do NOT invoke FFmpeg yet; validate everything first.
        for track in &sequence.tracks {
            if track.kind == TrackKind::Subtitle {
                continue;
            }
            let track_active = is_timeline_track_active_for_stems(track, any_solo, cfg.solo_policy);
            if track_active {
                if let Some(vc) = sequence.track_voice_cleanup(&track.id) {
                    if vc.is_effective() {
                        return Err(AudioDspError::InvalidConfig(format!(
                            "track '{}' has active VoiceCleanupSpec; pure-Rust stem export rejects active voice cleanup instead of silently bypassing it",
                            track.id
                        ))
                        .into());
                    }
                }
            }

            let mut clips: Vec<StemClipInput> = Vec::new();
            for clip in &track.clips {
                if clip.muted || clip.duration_ms == 0 {
                    continue;
                }
                if track.kind == TrackKind::Video
                    && (is_still_image_path(&clip.source_path)
                        || is_model3d_path(&clip.source_path)
                        || sequence.clip_model3d(&clip.id).is_some()
                        || sequence.clip_image_sequence(&clip.id).is_some()
                        || sequence.audio_split_edit_for_clip(&clip.id).is_some())
                {
                    continue;
                }
                if track_active {
                    check_clip_unsupported_features(sequence, clip)?;
                }
                let src = clip.source_path.trim();
                if src.is_empty() {
                    if track_active {
                        return Err(AudioDspError::InvalidConfig(format!(
                            "clip '{}' has an empty source_path",
                            clip.id
                        ))
                        .into());
                    }
                    continue;
                }
                all_input_paths.push(PathBuf::from(src));
                // Keep inactive track clips out of StemExportFlow's read/total_frames loop
                // so muted/hidden/non-solo non-WAV or missing assets never abort export.
                if !track_active {
                    continue;
                }
                let optional_audio = track.kind == TrackKind::Video;
                if !is_wav_path(src) {
                    pending_non_wav_decode.push((clip.id.clone(), src.to_string(), optional_audio));
                }
                clips.push(StemClipInput {
                    clip_id: clip.id.clone(),
                    label: clip.name.clone(),
                    source_path: Some(src.to_string()),
                    source_in_ms: u64::from(clip.source_in_ms),
                    start_ms: u64::from(clip.start_ms),
                    duration_ms: Some(u64::from(clip.duration_ms)),
                    gain_db: clip.effective_audio_gain_db(),
                    pan: 0.0,
                    fade_in_ms: u64::from(clip.fade_in_ms),
                    fade_out_ms: u64::from(clip.fade_out_ms),
                });
            }

            if clips.is_empty() && !track.solo {
                continue;
            }

            let stem_track = StemTrackInput {
                track_id: track.id.clone(),
                name: track.name.clone(),
                track_kind: timeline_track_kind_hint(track.kind),
                role_override: options.role_overrides.get(&track.id).copied(),
                muted: match track.kind {
                    TrackKind::Video => !is_visual_track_renderable(track),
                    _ => track.muted,
                },
                sub_bus_muted: false,
                solo: track.solo,
                gain_db: track.effective_gain_db(),
                pan: track.pan,
                dsp_chain: None,
                clips,
            };

            let cls = classify_track_role(&stem_track)?;
            track_role_map.insert(track.id.clone(), cls.role);
            if track_active {
                if cls.role == StemRole::Bgm {
                    active_bgm_track_ids.insert(track.id.clone());
                } else if cls.role == StemRole::Dialogue {
                    active_dialogue_exists = true;
                }
            }
            stem_tracks.push(stem_track);
        }

        // 2. Include J/L cut and detached AudioSplitEdits (matching collect_audio_tracks).
        for edit in &sequence.audio_split_edits {
            if edit.muted {
                continue;
            }
            let Some((track, clip)) = sequence.find_clip(&edit.clip_id) else {
                continue;
            };
            if track.kind != TrackKind::Video || clip.muted {
                continue;
            }
            let source_path = edit
                .audio_source_path
                .as_deref()
                .unwrap_or(&clip.source_path)
                .trim();
            if source_path.is_empty()
                || is_still_image_path(source_path)
                || is_model3d_path(source_path)
            {
                continue;
            }
            all_input_paths.push(PathBuf::from(source_path));
            let excluded_by_solo =
                any_solo && cfg.solo_policy == StemSoloPolicy::RespectSolo && !track.solo;
            let excluded_by_video_state = !edit.detached && !is_visual_track_renderable(track);
            let split_active = !excluded_by_solo && !excluded_by_video_state;
            if !split_active {
                continue;
            }
            check_clip_unsupported_features(sequence, clip)?;
            let combined_gain_db = clip.effective_audio_gain_db() + edit.audio_gain_db;
            if !combined_gain_db.is_finite() || combined_gain_db > 48.0 {
                return Err(AudioDspError::InvalidConfig(format!(
                    "AudioSplitEdit for clip '{}' has combined gain_db ({combined_gain_db:.2}) exceeding +48.0 dB limit",
                    clip.id
                ))
                .into());
            }
            let window = edit.resolve_audio_window(clip);
            if window.duration_ms == 0 {
                continue;
            }
            let split_clip_id = format!("{}_split_audio", clip.id);
            if !is_wav_path(source_path) {
                pending_non_wav_decode.push((
                    split_clip_id.clone(),
                    source_path.to_string(),
                    false,
                ));
            }
            if track.solo {
                split_track_has_solo = true;
            }
            active_dialogue_exists = true;
            split_clips.push(StemClipInput {
                clip_id: split_clip_id,
                label: clip.name.clone(),
                source_path: Some(source_path.to_string()),
                source_in_ms: u64::from(window.source_in_ms),
                start_ms: u64::from(window.start_ms),
                duration_ms: Some(u64::from(window.duration_ms)),
                gain_db: combined_gain_db,
                pan: 0.0,
                fade_in_ms: u64::from(if edit.fade_in_ms > 0 {
                    edit.fade_in_ms
                } else {
                    clip.fade_in_ms
                }),
                fade_out_ms: u64::from(if edit.fade_out_ms > 0 {
                    edit.fade_out_ms
                } else {
                    clip.fade_out_ms
                }),
            });
        }
        if !split_clips.is_empty() {
            split_clips.sort_by_key(|c| (c.start_ms, c.clip_id.clone()));
            stem_tracks.push(StemTrackInput {
                track_id: "a_split_edits".to_string(),
                name: "Split Audio (Dialogue)".to_string(),
                track_kind: Some("dialogue".to_string()),
                role_override: Some(StemRole::Dialogue),
                muted: false,
                sub_bus_muted: false,
                solo: split_track_has_solo,
                gain_db: 0.0,
                pan: 0.0,
                dsp_chain: None,
                clips: split_clips,
            });
        }

        if stem_tracks.is_empty() {
            return Err(AudioDspError::InvalidConfig(
                "project contains no audible audio clips to export as stems".to_string(),
            )
            .into());
        }

        // 3. Evaluate DuckingRules directly against solo_policy, muted, visible, and fader cutoff.
        let mut targeted_bgm_ids: HashSet<String> = HashSet::new();
        let mut non_dialogue_trigger_active = false;
        let mut ducking_windows: Vec<StemDuckingWindow> = Vec::new();
        for rule in &sequence.ducking_rules {
            if !rule.enabled {
                continue;
            }
            let Some(trigger_track) = sequence
                .tracks
                .iter()
                .find(|t| t.id == rule.trigger_track_id)
            else {
                continue;
            };
            let Some(target_track) = sequence
                .tracks
                .iter()
                .find(|t| t.id == rule.target_track_id)
            else {
                continue;
            };
            if !is_timeline_track_active_for_stems(target_track, any_solo, cfg.solo_policy) {
                continue;
            }
            let intervals = timeline_ducking_trigger_intervals(
                sequence,
                trigger_track,
                any_solo,
                cfg.solo_policy,
            );
            if intervals.is_empty() {
                continue;
            }
            let target_role = track_role_map
                .get(&target_track.id)
                .copied()
                .unwrap_or_else(|| {
                    classify_track_role(&StemTrackInput {
                        track_id: target_track.id.clone(),
                        name: target_track.name.clone(),
                        track_kind: timeline_track_kind_hint(target_track.kind),
                        role_override: options.role_overrides.get(&target_track.id).copied(),
                        ..StemTrackInput::default()
                    })
                    .map(|c| c.role)
                    .unwrap_or(StemRole::Dialogue)
                });
            if target_role != StemRole::Bgm {
                return Err(AudioDspError::InvalidConfig(format!(
                    "ducking rule '{}' targets track '{}' (role '{}'); pure-Rust stem export supports ducking only on BGM tracks",
                    rule.id,
                    target_track.id,
                    target_role.slug()
                ))
                .into());
            }
            targeted_bgm_ids.insert(target_track.id.clone());

            let trigger_role = track_role_map
                .get(&trigger_track.id)
                .copied()
                .unwrap_or(StemRole::Dialogue);
            if trigger_role != StemRole::Dialogue {
                non_dialogue_trigger_active = true;
            }
            for (start_ms, end_ms) in intervals {
                ducking_windows.push(StemDuckingWindow {
                    start_ms: u64::from(start_ms),
                    end_ms: u64::from(end_ms),
                    attack_ms: u64::from(rule.attack_ms),
                    release_ms: u64::from(rule.release_ms),
                    attenuation_db: rule.attenuation_db,
                });
            }
        }
        if !ducking_windows.is_empty()
            && active_bgm_track_ids.len() > 1
            && targeted_bgm_ids.len() < active_bgm_track_ids.len()
        {
            extra_warnings.push(
                "ducking_bus_wide: multiple active BGM tracks exist; ducking windows apply across the BGM stem bus".to_string(),
            );
        }
        if non_dialogue_trigger_active && !active_dialogue_exists {
            extra_warnings.push(
                "non_dialogue_ducking_trigger: active ducking rule uses a non-dialogue trigger while no dialogue track is active".to_string(),
            );
        }
        ducking_windows.sort_by_key(|w| (w.start_ms, w.end_ms));
        cfg.ducking_windows = ducking_windows;

        // 4. Validate config, filenames, AND output directory safety BEFORE invoking FFmpeg.
        validate_stem_export_config(&cfg, &stem_tracks)?;
        let resolved_files = resolve_and_validate_filenames(&cfg)?;
        let mut all_target_names = Vec::with_capacity(
            resolved_files.stem_files.len() + resolved_files.checksheet_files.len(),
        );
        for (_, name) in &resolved_files.stem_files {
            all_target_names.push(name.clone());
        }
        for (_, name) in &resolved_files.checksheet_files {
            all_target_names.push(name.clone());
        }
        let port = FsStemExportPort;
        port.validate_output_targets(&options.output_dir, &all_input_paths, &all_target_names)?;

        // 5. Ensure at least one active track exists before invoking FFmpeg.
        if !stem_tracks
            .iter()
            .any(|t| is_track_active(t, any_solo, cfg.solo_policy) && !t.clips.is_empty())
        {
            return Err(AudioDspError::InvalidConfig(
                "all tracks are excluded by mute, fader cutoff, or solo policy".to_string(),
            )
            .into());
        }

        // 6. Decode non-WAV audio / video-embedded audio via FFmpeg (skipped completely for WAV-only projects).
        let mut inline_pcm_by_clip_id: HashMap<String, StereoPcmBuffer> = HashMap::new();
        let mut skipped_silent_video_clips: HashSet<String> = HashSet::new();
        for (clip_id, src_path, optional_audio) in pending_non_wav_decode {
            let decoded = if optional_audio {
                decode_audio_file_pcm_optional(&src_path)?
            } else {
                Some(crate::features::timeline::adapters::decode_audio_file_pcm(
                    &src_path,
                )?)
            };
            match decoded {
                Some(pcm) => {
                    inline_pcm_by_clip_id.insert(
                        clip_id,
                        StereoPcmBuffer {
                            sample_rate_hz: AUDIO_SAMPLE_RATE,
                            samples: pcm.samples,
                        },
                    );
                }
                None => {
                    extra_warnings.push(format!(
                        "video_without_audio_skipped: clip '{clip_id}' has no audio stream and was skipped"
                    ));
                    skipped_silent_video_clips.insert(clip_id);
                }
            }
        }

        if !skipped_silent_video_clips.is_empty() {
            for track in &mut stem_tracks {
                track
                    .clips
                    .retain(|c| !skipped_silent_video_clips.contains(&c.clip_id));
            }
            // Retain solo tracks even when empty so RespectSolo never revives non-solo tracks.
            stem_tracks.retain(|t| !t.clips.is_empty() || t.solo);
            if !stem_tracks.iter().any(|t| !t.clips.is_empty()) {
                return Err(AudioDspError::InvalidConfig(
                    "no clips with audio streams remain after skipping silent video clips"
                        .to_string(),
                )
                .into());
            }
            if !stem_tracks
                .iter()
                .any(|t| is_track_active(t, any_solo, cfg.solo_policy) && !t.clips.is_empty())
            {
                return Err(AudioDspError::InvalidConfig(
                    "no active tracks with audio streams remain after skipping silent video clips"
                        .to_string(),
                )
                .into());
            }
        }

        let request = StemBatchExportRequest {
            config: cfg,
            tracks: stem_tracks,
            output_dir: options.output_dir.clone(),
            inline_pcm_by_clip_id,
        };
        let flow = StemExportFlow::new(&port);
        Ok(flow.export_batch_with_warnings(&request, &extra_warnings)?)
    }
}
