//! Timeline video editing MCP tools: tracks, clips, placement, split/trim/move,
//! transform, color adjustment, blend modes, keyframes, effects, transitions,
//! speed ramps, adjustment clips, markers, fit mode, and frame preview rendering.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Map, Value};
use shitateya_core::app::{
    AppendMediaClipRequest, AppendMediaClipsOptions, ClipTrimPatch, CoreError,
};
use shitateya_core::features::agent_bridge::domain::{
    format_missing_id_hint, format_out_of_range_hint, suggest_candidates, AgentBridgeError,
};
use shitateya_core::features::timeline::application::flows::TrackStatePatch;
use shitateya_core::features::timeline::domain::{
    AdjustmentClip, ClipColorAdjustment, ClipFitMode, ClipPlacementMode, ClipTransform, EasingKind,
    EffectKind, EffectSpec, KeyframePatch, KeyframeProperty, KeyframeSpec, SpeedKeyframe,
    SpeedRampSegment, SpeedRampSpec, StyledTransitionSpec, TimelineBlendMode, TimelineClip,
    TimelineError, TimelineMarker, TimelineMarkerKind, TimelineSequence, TrackKind, TransitionKind,
    TransitionSpec, TransitionStyle, MAX_AUDIO_GAIN_DB, MIN_AUDIO_GAIN_DB,
};

use super::args::{
    json_type_name, opt_array, opt_bool, opt_f64, opt_object, opt_str, opt_string_vec, opt_u32,
    project_bundle_response, required_f64, required_str, required_u32, strict_unsigned,
    validate_f64_range, validate_object_keys,
};
use super::ShitateyaMcpExecutor;

static TEMP_FRAME_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_EXCLUSIVE_TMP_ATTEMPTS: usize = 1024;

struct TempFrameGuard {
    path: PathBuf,
    armed: bool,
}

impl Drop for TempFrameGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn write_frame_png_atomically(target: &Path, bytes: &[u8]) -> Result<(), AgentBridgeError> {
    let parent = match target.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let file_name = target
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("frame.png");
    let ext = target
        .extension()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("png");
    let pid = std::process::id();

    let (mut tmp_guard, mut file) = (|| {
        for _ in 0..MAX_EXCLUSIVE_TMP_ATTEMPTS {
            let seq = TEMP_FRAME_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
            let candidate = parent.join(format!(".{file_name}.shitateya-tmp-{pid}-{seq}.{ext}"));
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&candidate)
            {
                Ok(file) => {
                    return Ok((
                        TempFrameGuard {
                            path: candidate,
                            armed: true,
                        },
                        file,
                    ));
                }
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(err) => {
                    return Err(AgentBridgeError::SyncFailure(format!(
                        "Failed to reserve temp timeline frame PNG: {err}"
                    )));
                }
            }
        }
        Err(AgentBridgeError::SyncFailure(format!(
            "Exhausted attempts to reserve temp timeline frame PNG for '{}'",
            target.display()
        )))
    })()?;

    file.write_all(bytes)
        .and_then(|()| file.flush())
        .map_err(|err| {
            AgentBridgeError::SyncFailure(format!("Failed to write timeline frame PNG: {err}"))
        })?;
    drop(file);

    fs::rename(&tmp_guard.path, target).map_err(|err| {
        AgentBridgeError::SyncFailure(format!("Failed to finalize timeline frame PNG: {err}"))
    })?;
    tmp_guard.armed = false;
    Ok(())
}

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "add_timeline_track" => executor.tool_add_timeline_track(project_path, args),
        "set_track_state" => executor.tool_set_track_state(project_path, args),
        "add_timeline_clip" => executor.tool_add_timeline_clip(project_path, args),
        "append_media_clips" => executor.tool_append_media_clips(project_path, args),
        "move_timeline_clip" => executor.tool_move_timeline_clip(project_path, args),
        "trim_timeline_clip" => executor.tool_trim_timeline_clip(project_path, args),
        "split_timeline_clip" => executor.tool_split_timeline_clip(project_path, args),
        "remove_timeline_clip" => executor.tool_remove_timeline_clip(project_path, args),
        "update_clip_transform" => executor.tool_update_clip_transform(project_path, args),
        "update_clip_adjustment" => executor.tool_update_clip_adjustment(project_path, args),
        "set_clip_transition" => executor.tool_set_clip_transition(project_path, args),
        "upsert_clip_keyframe" => executor.tool_upsert_clip_keyframe(project_path, args),
        "update_clip_keyframe" => executor.tool_update_clip_keyframe(project_path, args),
        "remove_clip_keyframe" => executor.tool_remove_clip_keyframe(project_path, args),
        "set_clip_blend_mode" => executor.tool_set_clip_blend_mode(project_path, args),
        "add_clip_effect" => executor.tool_add_clip_effect(project_path, args),
        "remove_clip_effect" => executor.tool_remove_clip_effect(project_path, args),
        "render_timeline_frame" => executor.tool_render_timeline_frame(project_path, args),
        "upsert_adjustment_clip" => executor.tool_upsert_adjustment_clip(project_path, args),
        "remove_adjustment_clip" => executor.tool_remove_adjustment_clip(project_path, args),
        "set_clip_speed_ramp" => executor.tool_set_clip_speed_ramp(project_path, args),
        "remove_clip_speed_ramp" => executor.tool_remove_clip_speed_ramp(project_path, args),
        "set_styled_transition" => executor.tool_set_styled_transition(project_path, args),
        "remove_styled_transition" => executor.tool_remove_styled_transition(project_path, args),
        "add_timeline_marker" => executor.tool_add_timeline_marker(project_path, args),
        "remove_timeline_marker" => executor.tool_remove_timeline_marker(project_path, args),
        "snap_to_nearest_marker" => executor.tool_snap_to_nearest_marker(project_path, args),
        "set_clip_fit_mode" => executor.tool_set_clip_fit_mode(project_path, args),
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_add_timeline_track(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let id = required_str(args, "id")?.to_string();
        let name = required_str(args, "name")?.to_string();
        let kind = parse_track_kind(required_str(args, "kind")?)?;

        self.app
            .add_timeline_track(&project_id, id, name, kind, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_track_state(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let default_fit_mode = optional_fit_choice(args, "default_fit_mode")?;
        let volume_db = opt_f64(args, "volume_db")?;
        if let Some(db) = volume_db {
            validate_f64_range(
                "volume_db",
                db,
                MIN_AUDIO_GAIN_DB,
                MAX_AUDIO_GAIN_DB,
                Some("dB"),
            )?;
        }
        let patch = TrackStatePatch {
            muted: opt_bool(args, "muted")?,
            solo: opt_bool(args, "solo")?,
            visible: opt_bool(args, "visible")?,
            volume_db,
        };
        let project_id = self.ensure_loaded(project_path)?;
        let changes_state = ["muted", "solo", "visible", "volume_db"]
            .iter()
            .any(|key| args.contains_key(*key));
        if changes_state || default_fit_mode.is_none() {
            self.app
                .set_track_state(&project_id, track_id, patch, &self.source)
                .map_err(|err| self.map_core_error(&project_id, err))?;
        }
        if let Some(fit_mode) = default_fit_mode {
            self.app
                .set_track_default_fit_mode(&project_id, track_id, fit_mode, &self.source)
                .map_err(|err| self.map_core_error(&project_id, err))?;
        }
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_add_timeline_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let placement_mode = match opt_str(args, "placement_mode")? {
            Some(key) => parse_placement_mode(key)?,
            None => ClipPlacementMode::Append,
        };
        let nested_clip = opt_object(args, "clip")?;
        if let Some(obj) = nested_clip {
            validate_object_keys(
                "parameter 'clip'",
                obj,
                &[
                    "adjustment",
                    "audio_gain_db",
                    "duration_frames",
                    "duration_ms",
                    "fade_in_ms",
                    "fade_out_ms",
                    "fit_mode",
                    "id",
                    "muted",
                    "name",
                    "source_in_frame",
                    "source_in_ms",
                    "source_path",
                    "start_frame",
                    "start_ms",
                    "transform",
                    "transition_in",
                    "volume_db",
                ],
            )?;
        }
        let clip_map = nested_clip.unwrap_or(args);

        let transform = match opt_object(clip_map, "transform")? {
            Some(obj) => merge_clip_transform(&ClipTransform::default(), obj, true)?,
            None => ClipTransform::default(),
        };
        let adjustment = match opt_object(clip_map, "adjustment")? {
            Some(obj) => merge_clip_adjustment(&ClipColorAdjustment::default(), obj, true)?,
            None => ClipColorAdjustment::default(),
        };
        let transition_in = match opt_object(clip_map, "transition_in")? {
            Some(obj) => Some(parse_transition_spec(obj, true)?),
            None => None,
        };

        validate_clip_transform_args(&transform)?;
        validate_clip_adjustment_args(&adjustment)?;
        let volume_db = opt_f64(clip_map, "volume_db")?.unwrap_or(0.0);
        validate_f64_range(
            "volume_db",
            volume_db,
            MIN_AUDIO_GAIN_DB,
            MAX_AUDIO_GAIN_DB,
            Some("dB"),
        )?;
        let audio_gain_db = opt_f64(clip_map, "audio_gain_db")?.unwrap_or(0.0);
        validate_f64_range(
            "audio_gain_db",
            audio_gain_db,
            MIN_AUDIO_GAIN_DB,
            MAX_AUDIO_GAIN_DB,
            Some("dB"),
        )?;
        let start_frame = strict_unsigned(clip_map, "start_frame")?;
        let duration_frames = strict_unsigned(clip_map, "duration_frames")?;
        let source_in_frame = strict_unsigned(clip_map, "source_in_frame")?;
        if duration_frames == Some(0) {
            return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
                "duration_frames",
                0.0,
                1.0,
                f64::from(u32::MAX),
                Some("frames"),
            )));
        }
        let duration_ms = match opt_u32(clip_map, "duration_ms")? {
            Some(0) => {
                return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
                    "duration_ms",
                    0.0,
                    1.0,
                    f64::from(u32::MAX),
                    Some("ms"),
                )));
            }
            Some(ms) => ms,
            None if duration_frames.is_some() => 1,
            None => required_u32(clip_map, "duration_ms")?,
        };

        let clip = TimelineClip {
            id: required_str(clip_map, "id")?.to_string(),
            name: required_str(clip_map, "name")?.to_string(),
            source_path: required_str(clip_map, "source_path")?.to_string(),
            start_ms: opt_u32(clip_map, "start_ms")?.unwrap_or(0),
            duration_ms,
            source_in_ms: opt_u32(clip_map, "source_in_ms")?.unwrap_or(0),
            transform,
            adjustment,
            transition_in,
            keyframes: Vec::new(),
            effects: Vec::new(),
            volume_db,
            audio_gain_db,
            fade_in_ms: opt_u32(clip_map, "fade_in_ms")?.unwrap_or(0),
            fade_out_ms: opt_u32(clip_map, "fade_out_ms")?.unwrap_or(0),
            muted: opt_bool(clip_map, "muted")?.unwrap_or(false),
            fit_mode: optional_fit_choice(clip_map, "fit_mode")?.flatten(),
            start_frame,
            duration_frames,
            source_in_frame,
        };

        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .add_timeline_clip(&project_id, track_id, clip, placement_mode, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_append_media_clips(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = opt_str(args, "track_id")?;
        let placement_mode = match opt_str(args, "placement_mode")? {
            Some(key) => parse_placement_mode(key)?,
            None => ClipPlacementMode::Append,
        };
        let start_ms = opt_u32(args, "start_ms")?;
        let default_image_duration_ms = opt_u32(args, "default_image_duration_ms")?;

        let mut items = Vec::new();
        if let Some(arr) = opt_array(args, "items")? {
            for (idx, entry) in arr.iter().enumerate() {
                let obj = entry.as_object().ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "parameter 'items[{idx}]' must be a JSON object, got {} {entry}",
                        json_type_name(entry)
                    ))
                })?;
                validate_object_keys(
                    &format!("parameter 'items[{idx}]'"),
                    obj,
                    &["asset_id", "duration_ms", "name", "source_path"],
                )?;
                items.push(AppendMediaClipRequest {
                    asset_id: opt_str(obj, "asset_id")?.map(str::to_string),
                    source_path: opt_str(obj, "source_path")?.map(str::to_string),
                    name: opt_str(obj, "name")?.map(str::to_string),
                    duration_ms: opt_u32(obj, "duration_ms")?,
                });
            }
        }
        for aid in opt_string_vec(args, "asset_ids")? {
            items.push(AppendMediaClipRequest {
                asset_id: Some(aid),
                source_path: None,
                name: None,
                duration_ms: None,
            });
        }
        for sp in opt_string_vec(args, "source_paths")? {
            items.push(AppendMediaClipRequest {
                asset_id: None,
                source_path: Some(sp),
                name: None,
                duration_ms: None,
            });
        }

        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .append_media_clips(
                &project_id,
                &items,
                AppendMediaClipsOptions {
                    track_id: track_id.map(str::to_string),
                    placement_mode,
                    start_ms,
                    default_image_duration_ms,
                },
                &self.source,
            )
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_move_timeline_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let from_track_id = required_str(args, "from_track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let to_track_id = opt_str(args, "to_track_id")?.unwrap_or(from_track_id);
        let target_start_frame = strict_unsigned(args, "target_start_frame")?;
        let target_start_ms = match opt_u32(args, "target_start_ms")? {
            Some(ms) => ms,
            None if target_start_frame.is_some() => 0,
            None => required_u32(args, "target_start_ms")?,
        };
        let project_id = self.ensure_loaded(project_path)?;

        self.app
            .move_timeline_clip_with_frame(
                &project_id,
                from_track_id,
                clip_id,
                to_track_id,
                target_start_ms,
                target_start_frame,
                &self.source,
            )
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_trim_timeline_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let duration_ms = opt_u32(args, "duration_ms")?;
        if duration_ms == Some(0) {
            return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
                "duration_ms",
                0.0,
                1.0,
                f64::from(u32::MAX),
                Some("ms"),
            )));
        }
        let duration_frames = strict_unsigned(args, "duration_frames")?;
        if duration_frames == Some(0) {
            return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
                "duration_frames",
                0.0,
                1.0,
                f64::from(u32::MAX),
                Some("frames"),
            )));
        }
        let patch = ClipTrimPatch {
            start_ms: opt_u32(args, "start_ms")?,
            duration_ms,
            source_in_ms: opt_u32(args, "source_in_ms")?,
            start_frame: strict_unsigned(args, "start_frame")?,
            duration_frames,
            source_in_frame: strict_unsigned(args, "source_in_frame")?,
        };
        let project_id = self.ensure_loaded(project_path)?;

        self.app
            .trim_timeline_clip(&project_id, track_id, clip_id, patch, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_split_timeline_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let split_at_ms = required_u32(args, "split_at_ms")?;
        let right_clip_id = opt_str(args, "right_clip_id")?.map(str::to_string);
        let project_id = self.ensure_loaded(project_path)?;

        let (_, created_right_id) = self
            .app
            .split_timeline_clip(
                &project_id,
                track_id,
                clip_id,
                split_at_ms,
                right_clip_id,
                &self.source,
            )
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("right_clip_id".to_string(), Value::String(created_right_id));
        }
        Ok(resp)
    }

    fn tool_remove_timeline_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        self.app
            .remove_timeline_clip(&project_id, track_id, clip_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_update_clip_transform(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let nested_transform = opt_object(args, "transform")?;
        let source_map = nested_transform.unwrap_or(args);
        let project_id = self.ensure_loaded(project_path)?;
        let current_seq = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let existing_clip = find_clip(&current_seq, track_id, clip_id)?;
        let merged = merge_clip_transform(
            &existing_clip.transform,
            source_map,
            nested_transform.is_some(),
        )?;
        validate_clip_transform_args(&merged)?;

        self.app
            .update_clip_transform(&project_id, track_id, clip_id, merged, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_update_clip_adjustment(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let nested_adj = opt_object(args, "adjustment")?;
        let source_map = nested_adj.unwrap_or(args);
        let project_id = self.ensure_loaded(project_path)?;
        let current_seq = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let existing_clip = find_clip(&current_seq, track_id, clip_id)?;
        let merged =
            merge_clip_adjustment(&existing_clip.adjustment, source_map, nested_adj.is_some())?;
        validate_clip_adjustment_args(&merged)?;

        self.app
            .update_clip_adjustment(&project_id, track_id, clip_id, merged, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_clip_transition(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let clear = opt_bool(args, "clear")?.unwrap_or(false);
        let transition = if clear {
            None
        } else {
            let nested_transition = opt_object(args, "transition")?;
            let source_map = nested_transition.unwrap_or(args);
            let spec = parse_transition_spec(source_map, nested_transition.is_some())?;
            validate_f64_range(
                "duration_ms",
                f64::from(spec.duration_ms),
                1.0,
                10_000.0,
                Some("ms"),
            )?;
            Some(spec)
        };
        let project_id = self.ensure_loaded(project_path)?;

        self.app
            .set_clip_transition(&project_id, track_id, clip_id, transition, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_upsert_clip_keyframe(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let nested_kf = opt_object(args, "keyframe")?;
        if let Some(obj) = nested_kf {
            validate_object_keys(
                "parameter 'keyframe'",
                obj,
                &["bezier", "easing", "id", "property", "time_ms", "value"],
            )?;
        }
        let source_map = nested_kf.unwrap_or(args);
        let easing = parse_opt_keyframe_easing(source_map)?.unwrap_or(EasingKind::Linear);
        let keyframe = KeyframeSpec {
            id: required_str(source_map, "id")?.to_string(),
            property: parse_keyframe_property(required_str(source_map, "property")?)?,
            time_ms: required_u32(source_map, "time_ms")?,
            value: required_f64(source_map, "value")?,
            easing,
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .upsert_clip_keyframe(&project_id, track_id, clip_id, keyframe, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_update_clip_keyframe(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        // Parse & type-validate every declared parameter first so wrong-type calls always report the exact field.
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let keyframe_id = opt_str(args, "keyframe_id")?;
        let property = match opt_str(args, "property")? {
            Some(key) => Some(parse_keyframe_property(key)?),
            None => None,
        };
        let old_offset_ms = opt_u32(args, "old_offset_ms")?;
        let new_offset_ms = opt_u32(args, "new_offset_ms")?;
        let time_ms_alias = opt_u32(args, "time_ms")?;
        let value = opt_f64(args, "value")?;
        let easing = parse_opt_keyframe_easing(args)?;

        let resolved_new_time_ms = match (new_offset_ms, time_ms_alias) {
            (Some(a), Some(b)) if a != b => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "Conflicting timestamps: 'new_offset_ms' ({a}) and 'time_ms' ({b}) must match when both are provided"
                )));
            }
            (Some(ms), _) | (None, Some(ms)) => Some(ms),
            (None, None) => None,
        };

        if resolved_new_time_ms.is_none() && value.is_none() && easing.is_none() {
            return Err(AgentBridgeError::InvalidRequest(
                "update_clip_keyframe requires at least one of 'new_offset_ms' (or 'time_ms'), 'value', 'easing', or 'bezier'".to_string(),
            ));
        }

        let project_id = self.ensure_loaded(project_path)?;
        let resolved_kf_id = match keyframe_id {
            Some(id) => {
                if id.trim().is_empty() {
                    return Err(AgentBridgeError::InvalidRequest(
                        "parameter 'keyframe_id' must be a non-empty string".to_string(),
                    ));
                }
                if property.is_some() || old_offset_ms.is_some() {
                    let seq = self
                        .app
                        .get_timeline(&project_id)
                        .map_err(|err| self.map_core_error(&project_id, err))?;
                    let track = seq
                        .tracks
                        .iter()
                        .find(|t| t.id == track_id)
                        .ok_or_else(|| {
                            self.map_core_error(
                                &project_id,
                                CoreError::Timeline(TimelineError::TrackNotFound(
                                    track_id.to_string(),
                                )),
                            )
                        })?;
                    let clip = track
                        .clips
                        .iter()
                        .find(|c| c.id == clip_id)
                        .ok_or_else(|| {
                            self.map_core_error(
                                &project_id,
                                CoreError::Timeline(TimelineError::ClipNotFound(
                                    clip_id.to_string(),
                                )),
                            )
                        })?;
                    let kf = clip.keyframes.iter().find(|k| k.id == id).ok_or_else(|| {
                        self.map_core_error(
                            &project_id,
                            CoreError::Timeline(TimelineError::KeyframeNotFound(id.to_string())),
                        )
                    })?;
                    if let Some(expected_prop) = property {
                        if kf.property != expected_prop {
                            return Err(AgentBridgeError::InvalidRequest(format!(
                                "Keyframe '{id}' belongs to property {:?}, not {:?}",
                                kf.property, expected_prop
                            )));
                        }
                    }
                    if let Some(expected_ms) = old_offset_ms {
                        if kf.time_ms != expected_ms {
                            return Err(AgentBridgeError::InvalidRequest(format!(
                                "Keyframe '{id}' is at {}ms, not old_offset_ms={}ms",
                                kf.time_ms, expected_ms
                            )));
                        }
                    }
                }
                id.to_string()
            }
            None => {
                let target_prop = property.ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(
                        "Provide either 'keyframe_id' or both 'property' and 'old_offset_ms' to identify the keyframe".to_string(),
                    )
                })?;
                let target_ms = old_offset_ms.ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(
                        "Missing required unsigned integer 'old_offset_ms' (required alongside 'property' when 'keyframe_id' is omitted)".to_string(),
                    )
                })?;
                let seq = self
                    .app
                    .get_timeline(&project_id)
                    .map_err(|err| self.map_core_error(&project_id, err))?;
                let track = seq
                    .tracks
                    .iter()
                    .find(|t| t.id == track_id)
                    .ok_or_else(|| {
                        self.map_core_error(
                            &project_id,
                            CoreError::Timeline(TimelineError::TrackNotFound(track_id.to_string())),
                        )
                    })?;
                let clip = track
                    .clips
                    .iter()
                    .find(|c| c.id == clip_id)
                    .ok_or_else(|| {
                        self.map_core_error(
                            &project_id,
                            CoreError::Timeline(TimelineError::ClipNotFound(clip_id.to_string())),
                        )
                    })?;
                match clip
                    .keyframes
                    .iter()
                    .find(|kf| kf.property == target_prop && kf.time_ms == target_ms)
                {
                    Some(kf) => kf.id.clone(),
                    None => {
                        let available: Vec<String> = clip
                            .keyframes
                            .iter()
                            .filter(|kf| kf.property == target_prop)
                            .map(|kf| format!("{}ms (id={})", kf.time_ms, kf.id))
                            .collect();
                        let hint = if available.is_empty() {
                            format!(
                                "clip '{clip_id}' has no keyframes for property '{target_prop:?}'"
                            )
                        } else {
                            format!(
                                "available offsets for '{target_prop:?}': [{}]",
                                available.join(", ")
                            )
                        };
                        return Err(AgentBridgeError::InvalidRequest(format!(
                            "Keyframe not found on clip '{clip_id}' for property '{target_prop:?}' at old_offset_ms={target_ms}ms ({hint})"
                        )));
                    }
                }
            }
        };

        let patch = KeyframePatch {
            time_ms: resolved_new_time_ms,
            value,
            easing,
        };
        self.app
            .update_clip_keyframe(
                &project_id,
                track_id,
                clip_id,
                &resolved_kf_id,
                patch,
                &self.source,
            )
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_clip_blend_mode(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = opt_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let blend_mode = parse_timeline_blend_mode(required_str(args, "blend_mode")?)?;
        let project_id = self.ensure_loaded(project_path)?;
        if let Some(tid) = track_id {
            if tid.trim().is_empty() {
                return Err(AgentBridgeError::InvalidRequest(
                    "parameter 'track_id' must be a non-empty string".to_string(),
                ));
            }
            let seq = self
                .app
                .get_timeline(&project_id)
                .map_err(|err| self.map_core_error(&project_id, err))?;
            let track = seq.tracks.iter().find(|t| t.id == tid).ok_or_else(|| {
                self.map_core_error(
                    &project_id,
                    CoreError::Timeline(TimelineError::TrackNotFound(tid.to_string())),
                )
            })?;
            if !track.clips.iter().any(|c| c.id == clip_id) {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "Clip '{clip_id}' does not exist on track '{tid}'"
                )));
            }
        }
        self.app
            .set_clip_blend_mode(&project_id, clip_id, blend_mode, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_clip_keyframe(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let keyframe_id = required_str(args, "keyframe_id")?;
        self.app
            .remove_clip_keyframe(&project_id, track_id, clip_id, keyframe_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_add_clip_effect(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let nested_effect = opt_object(args, "effect")?;
        if let Some(obj) = nested_effect {
            validate_object_keys(
                "parameter 'effect'",
                obj,
                &[
                    "color_hex",
                    "enabled",
                    "id",
                    "intensity",
                    "kind",
                    "secondary",
                ],
            )?;
        }
        let source_map = nested_effect.unwrap_or(args);
        let effect = EffectSpec {
            id: required_str(source_map, "id")?.to_string(),
            kind: parse_effect_kind(required_str(source_map, "kind")?)?,
            enabled: opt_bool(source_map, "enabled")?.unwrap_or(true),
            intensity: required_f64(source_map, "intensity")?,
            color_hex: opt_str(source_map, "color_hex")?.map(str::to_string),
            secondary: opt_f64(source_map, "secondary")?,
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .add_clip_effect(&project_id, track_id, clip_id, effect, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_clip_effect(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = required_str(args, "track_id")?;
        let clip_id = required_str(args, "clip_id")?;
        let effect_id = required_str(args, "effect_id")?;
        self.app
            .remove_clip_effect(&project_id, track_id, clip_id, effect_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_render_timeline_frame(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let frame_index = strict_unsigned(args, "frame_index")?;
        let time_ms = match opt_u32(args, "time_ms")? {
            Some(ms) => Some(ms),
            None if frame_index.is_some() => None,
            None => Some(required_u32(args, "time_ms")?),
        };
        let output_path = required_str(args, "output_path")?;
        if output_path.trim().is_empty() {
            return Err(AgentBridgeError::InvalidRequest(
                "output_path must not be empty".to_string(),
            ));
        }
        let target = Path::new(output_path);
        if target.is_dir() {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "output_path '{}' is a directory",
                target.display()
            )));
        }
        let max_width = opt_u32(args, "max_width")?;
        let project_id = self.ensure_loaded(project_path)?;

        let frame = match frame_index {
            Some(idx) => self
                .app
                .render_timeline_frame_at_index(&project_id, idx, max_width)
                .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?,
            None => self
                .app
                .render_timeline_frame(&project_id, time_ms.unwrap_or(0), max_width)
                .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?,
        };

        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|err| {
                    AgentBridgeError::SyncFailure(format!(
                        "Failed to create frame output directory: {err}"
                    ))
                })?;
            }
        }
        write_frame_png_atomically(target, &frame.bytes)?;

        Ok(json!({
            "output_path": output_path,
            "project_id": frame.project_id,
            "revision": frame.revision,
            "time_ms": frame.time_ms,
            "frame_index": frame.frame_index,
            "width": frame.width,
            "height": frame.height,
            "byte_size": frame.bytes.len(),
            "active_clip_ids": frame.active_clip_ids,
        }))
    }

    fn tool_upsert_adjustment_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let nested_adj = opt_object(args, "adjustment")?;
        if let Some(obj) = nested_adj {
            validate_object_keys(
                "parameter 'adjustment'",
                obj,
                &[
                    "apply_below_track_id",
                    "color_adjustment",
                    "duration_ms",
                    "enabled",
                    "flash_color_hex",
                    "flash_intensity",
                    "gaussian_blur_sigma",
                    "id",
                    "light_leak_color_hex",
                    "light_leak_intensity",
                    "name",
                    "rgb_glitch_px",
                    "start_ms",
                    "target_track_ids",
                    "transition_style",
                    "vignette_intensity",
                    "zoom",
                ],
            )?;
        }
        let src = nested_adj.unwrap_or(args);
        let color_adjustment = match opt_object(src, "color_adjustment")? {
            Some(obj) => merge_clip_adjustment(&ClipColorAdjustment::default(), obj, true)?,
            None => ClipColorAdjustment::default(),
        };
        validate_clip_adjustment_args(&color_adjustment)?;
        let transition_style = match opt_str(src, "transition_style")? {
            Some(key) if !key.trim().is_empty() => Some(parse_transition_style(key)?),
            _ => None,
        };
        let target_track_ids = opt_string_vec(src, "target_track_ids")?;
        let apply_below_track_id = opt_str(src, "apply_below_track_id")?
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let adjustment = AdjustmentClip {
            id: required_str(src, "id")?.to_string(),
            name: required_str(src, "name")?.to_string(),
            start_ms: required_u32(src, "start_ms")?,
            duration_ms: required_u32(src, "duration_ms")?,
            enabled: opt_bool(src, "enabled")?.unwrap_or(true),
            color_adjustment,
            zoom: opt_f64(src, "zoom")?.unwrap_or(1.0),
            gaussian_blur_sigma: opt_f64(src, "gaussian_blur_sigma")?.unwrap_or(0.0),
            light_leak_intensity: opt_f64(src, "light_leak_intensity")?.unwrap_or(0.0),
            light_leak_color_hex: opt_str(src, "light_leak_color_hex")?.map(str::to_string),
            rgb_glitch_px: opt_f64(src, "rgb_glitch_px")?.unwrap_or(0.0),
            vignette_intensity: opt_f64(src, "vignette_intensity")?.unwrap_or(0.0),
            flash_intensity: opt_f64(src, "flash_intensity")?.unwrap_or(0.0),
            flash_color_hex: opt_str(src, "flash_color_hex")?.map(str::to_string),
            transition_style,
            target_track_ids,
            apply_below_track_id,
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .upsert_adjustment_clip(&project_id, adjustment, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_adjustment_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let adjustment_id = required_str(args, "adjustment_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .remove_adjustment_clip(&project_id, adjustment_id, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_clip_speed_ramp(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let nested_ramp = opt_object(args, "ramp")?;
        if let Some(obj) = nested_ramp {
            validate_object_keys(
                "parameter 'ramp'",
                obj,
                &["clip_id", "keyframes", "segments", "steps_per_span"],
            )?;
        }
        let src = nested_ramp.unwrap_or(args);
        let clip_id = required_str(src, "clip_id")?.to_string();
        let ramp = if let Some(seg_val) = src.get("segments") {
            SpeedRampSpec::new(clip_id, parse_speed_ramp_segments(seg_val)?)
        } else if let Some(kf_val) = src.get("keyframes") {
            let keyframes = parse_speed_keyframes(kf_val)?;
            let steps = opt_u32(src, "steps_per_span")?.unwrap_or(4) as usize;
            SpeedRampSpec::from_keyframes(clip_id, &keyframes, steps)
                .map_err(|err| AgentBridgeError::InvalidRequest(err.to_string()))?
        } else {
            return Err(AgentBridgeError::InvalidRequest(
                "Missing required array argument 'segments' or 'keyframes'".to_string(),
            ));
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .set_clip_speed_ramp(&project_id, ramp, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_clip_speed_ramp(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clip_id = required_str(args, "clip_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .remove_clip_speed_ramp(&project_id, clip_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_set_styled_transition(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let nested_transition = opt_object(args, "transition")?;
        if let Some(obj) = nested_transition {
            validate_object_keys(
                "parameter 'transition'",
                obj,
                &[
                    "angle_deg",
                    "clip_id",
                    "color_hex",
                    "duration_ms",
                    "intensity",
                    "style",
                ],
            )?;
        }
        let src = nested_transition.unwrap_or(args);
        let spec = StyledTransitionSpec {
            clip_id: required_str(src, "clip_id")?.to_string(),
            style: parse_transition_style(required_str(src, "style")?)?,
            duration_ms: required_u32(src, "duration_ms")?,
            intensity: opt_f64(src, "intensity")?.unwrap_or(1.0),
            color_hex: opt_str(src, "color_hex")?.map(str::to_string),
            angle_deg: opt_f64(src, "angle_deg")?,
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .set_styled_transition(&project_id, spec, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_styled_transition(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clip_id = required_str(args, "clip_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .remove_styled_transition(&project_id, clip_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_add_timeline_marker(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let nested_marker = opt_object(args, "marker")?;
        if let Some(obj) = nested_marker {
            validate_object_keys(
                "parameter 'marker'",
                obj,
                &[
                    "bar_number",
                    "beat_in_bar",
                    "color_hex",
                    "id",
                    "kind",
                    "label",
                    "time_ms",
                ],
            )?;
        }
        let src = nested_marker.unwrap_or(args);
        let kind = match opt_str(src, "kind")? {
            Some(key) => parse_marker_kind(key)?,
            None => TimelineMarkerKind::Manual,
        };
        let beat_in_bar = opt_u32(src, "beat_in_bar")?.and_then(|v| u8::try_from(v).ok());
        let bar_number = opt_u32(src, "bar_number")?;
        let marker = TimelineMarker {
            id: required_str(src, "id")?.to_string(),
            time_ms: required_u32(src, "time_ms")?,
            label: opt_str(src, "label")?.unwrap_or_default().to_string(),
            color_hex: opt_str(src, "color_hex")?.unwrap_or("#4b8df8").to_string(),
            kind,
            beat_in_bar,
            bar_number,
        };
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .add_timeline_marker(&project_id, marker, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_remove_timeline_marker(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let marker_id = required_str(args, "marker_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .remove_timeline_marker(&project_id, marker_id, &self.source)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_snap_to_nearest_marker(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let time_ms = required_u32(args, "time_ms")?;
        let tolerance_ms = opt_u32(args, "tolerance_ms")?.unwrap_or(100);
        let project_id = self.ensure_loaded(project_path)?;
        let snapped_time_ms = self
            .app
            .snap_to_nearest_marker(&project_id, time_ms, tolerance_ms)
            .map_err(|err| AgentBridgeError::SyncFailure(err.to_string()))?;
        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "time_ms": time_ms,
            "tolerance_ms": tolerance_ms,
            "snapped_time_ms": snapped_time_ms,
        }))
    }

    /// Chooses cover / contain / auto (= defer to the track and automatic rules) for one clip.
    fn tool_set_clip_fit_mode(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clip_id = required_str(args, "clip_id")?;
        let fit_mode = optional_fit_choice(args, "fit_mode")?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(
                "Missing required string argument 'fit_mode' (cover, contain, auto)".to_string(),
            )
        })?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .set_clip_fit_mode(&project_id, clip_id, fit_mode, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }
}

/// Reads an optional fit choice: absent → `None`, `"auto"` → `Some(None)`,
/// `"cover"`/`"contain"` → `Some(Some(mode))`; anything else is rejected before any edit.
fn optional_fit_choice(
    args: &Map<String, Value>,
    key: &str,
) -> Result<Option<Option<ClipFitMode>>, AgentBridgeError> {
    opt_str(args, key)?
        .map(|raw| {
            ClipFitMode::parse_choice(raw)
                .map_err(|err| AgentBridgeError::InvalidRequest(format!("{key}: {err}")))
        })
        .transpose()
}

fn find_clip<'a>(
    seq: &'a TimelineSequence,
    track_id: &str,
    clip_id: &str,
) -> Result<&'a TimelineClip, AgentBridgeError> {
    let track = seq
        .tracks
        .iter()
        .find(|t| t.id == track_id)
        .ok_or_else(|| {
            let track_ids: Vec<&str> = seq.tracks.iter().map(|t| t.id.as_str()).collect();
            AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "トラック",
                track_id,
                &track_ids,
                3,
            ))
        })?;
    track.clips.iter().find(|c| c.id == clip_id).ok_or_else(|| {
        let mut clip_ids: Vec<&str> = track.clips.iter().map(|c| c.id.as_str()).collect();
        for other_track in &seq.tracks {
            if other_track.id != track_id {
                clip_ids.extend(other_track.clips.iter().map(|c| c.id.as_str()));
            }
        }
        AgentBridgeError::InvalidRequest(format_missing_id_hint("クリップ", clip_id, &clip_ids, 3))
    })
}

fn validate_clip_transform_args(transform: &ClipTransform) -> Result<(), AgentBridgeError> {
    validate_f64_range("crop_x", transform.crop_x, 0.0, 1.0, None)?;
    validate_f64_range("crop_y", transform.crop_y, 0.0, 1.0, None)?;
    validate_f64_range("crop_width", transform.crop_width, 0.01, 1.0, None)?;
    validate_f64_range("crop_height", transform.crop_height, 0.01, 1.0, None)?;
    validate_f64_range("zoom", transform.zoom, 0.1, 10.0, None)?;
    validate_f64_range(
        "rotation_deg",
        transform.rotation_deg,
        -3600.0,
        3600.0,
        Some("deg"),
    )?;
    validate_f64_range("opacity", transform.opacity, 0.0, 1.0, None)?;
    Ok(())
}

fn validate_clip_adjustment_args(adj: &ClipColorAdjustment) -> Result<(), AgentBridgeError> {
    for (name, value, min, max) in [
        ("exposure", adj.exposure, -5.0, 5.0),
        ("contrast", adj.contrast, -1.0, 1.0),
        ("highlights", adj.highlights, -1.0, 1.0),
        ("shadows", adj.shadows, -1.0, 1.0),
        ("saturation", adj.saturation, -1.0, 1.0),
        ("temperature", adj.temperature, -1.0, 1.0),
        ("tint", adj.tint, -1.0, 1.0),
    ] {
        validate_f64_range(name, value, min, max, None)?;
    }
    Ok(())
}

fn parse_track_kind(key: &str) -> Result<TrackKind, AgentBridgeError> {
    match key {
        "video" => Ok(TrackKind::Video),
        "audio_bgm" => Ok(TrackKind::AudioBgm),
        "audio_ambient" => Ok(TrackKind::AudioAmbient),
        "audio_sfx" => Ok(TrackKind::AudioSfx),
        "subtitle" => Ok(TrackKind::Subtitle),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid track kind '{other}'"
        ))),
    }
}

fn parse_placement_mode(key: &str) -> Result<ClipPlacementMode, AgentBridgeError> {
    match key {
        "append" => Ok(ClipPlacementMode::Append),
        "overlay" => Ok(ClipPlacementMode::Overlay),
        "exact" => Ok(ClipPlacementMode::Exact),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid placement_mode '{other}'"
        ))),
    }
}

fn parse_transition_spec(
    map: &Map<String, Value>,
    validate_keys: bool,
) -> Result<TransitionSpec, AgentBridgeError> {
    if validate_keys {
        validate_object_keys("parameter 'transition'", map, &["duration_ms", "kind"])?;
    }
    let kind = match required_str(map, "kind")? {
        "cross_dissolve" => TransitionKind::CrossDissolve,
        "fade" | "light_leak" => TransitionKind::Fade,
        "dip_to_black" => TransitionKind::DipToBlack,
        "slide" => TransitionKind::Slide,
        other => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "Invalid transition kind '{other}'"
            )));
        }
    };
    let duration_ms = opt_u32(map, "duration_ms")?.unwrap_or(500);
    Ok(TransitionSpec { kind, duration_ms })
}

fn parse_keyframe_property(key: &str) -> Result<KeyframeProperty, AgentBridgeError> {
    match key {
        "pan_x" => Ok(KeyframeProperty::PanX),
        "pan_y" => Ok(KeyframeProperty::PanY),
        "zoom" => Ok(KeyframeProperty::Zoom),
        "rotation" => Ok(KeyframeProperty::Rotation),
        "opacity" => Ok(KeyframeProperty::Opacity),
        "crop_x" => Ok(KeyframeProperty::CropX),
        "crop_y" => Ok(KeyframeProperty::CropY),
        "crop_width" => Ok(KeyframeProperty::CropWidth),
        "crop_height" => Ok(KeyframeProperty::CropHeight),
        "blur_radius" => Ok(KeyframeProperty::BlurRadius),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid keyframe property '{other}'"
        ))),
    }
}

fn parse_timeline_blend_mode(key: &str) -> Result<TimelineBlendMode, AgentBridgeError> {
    const ALLOWED: &[&str] = &[
        "normal", "screen", "add", "multiply", "overlay", "darken", "lighten",
    ];
    let normalized = key.trim().to_ascii_lowercase();
    TimelineBlendMode::parse_key(&normalized).map_err(|_| {
        let suggestions = suggest_candidates(&normalized, ALLOWED, 3);
        let did_you_mean = if suggestions.is_empty() {
            String::new()
        } else {
            format!("; did you mean: {}?", suggestions.join(", "))
        };
        AgentBridgeError::InvalidRequest(format!(
            "Invalid blend_mode '{key}'{did_you_mean} (expected one of: [{}])",
            ALLOWED.join(", ")
        ))
    })
}

fn parse_opt_bezier_array(
    map: &Map<String, Value>,
    key: &str,
) -> Result<Option<[f64; 4]>, AgentBridgeError> {
    let Some(arr) = opt_array(map, key)? else {
        return Ok(None);
    };
    if arr.len() != 4 {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "parameter '{key}' must be an array of 4 numbers [x1, y1, x2, y2], got {} element(s)",
            arr.len()
        )));
    }
    let mut pts = [0.0_f64; 4];
    for (idx, item) in arr.iter().enumerate() {
        let num = item.as_f64().filter(|v| v.is_finite()).ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!(
                "parameter '{key}[{idx}]' must be a finite number, got {} {item}",
                json_type_name(item)
            ))
        })?;
        pts[idx] = num;
    }
    validate_cubic_bezier_points(pts[0], pts[1], pts[2], pts[3])?;
    Ok(Some(pts))
}

fn validate_cubic_bezier_points(
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
) -> Result<EasingKind, AgentBridgeError> {
    if !(0.0..=1.0).contains(&x1) {
        return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
            "bezier.x1",
            x1,
            0.0,
            1.0,
            None,
        )));
    }
    if !(0.0..=1.0).contains(&x2) {
        return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
            "bezier.x2",
            x2,
            0.0,
            1.0,
            None,
        )));
    }
    if !(-2.5..=3.5).contains(&y1) {
        return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
            "bezier.y1",
            y1,
            -2.5,
            3.5,
            None,
        )));
    }
    if !(-2.5..=3.5).contains(&y2) {
        return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
            "bezier.y2",
            y2,
            -2.5,
            3.5,
            None,
        )));
    }
    Ok(EasingKind::CubicBezier { x1, y1, x2, y2 })
}

fn parse_cubic_bezier_object(
    obj: &Map<String, Value>,
    context: &str,
) -> Result<EasingKind, AgentBridgeError> {
    validate_object_keys(context, obj, &["x1", "x2", "y1", "y2"])?;
    let x1 = required_f64(obj, "x1")?;
    let y1 = required_f64(obj, "y1")?;
    let x2 = required_f64(obj, "x2")?;
    let y2 = required_f64(obj, "y2")?;
    validate_cubic_bezier_points(x1, y1, x2, y2)
}

fn parse_opt_keyframe_easing(
    map: &Map<String, Value>,
) -> Result<Option<EasingKind>, AgentBridgeError> {
    const ALLOWED_EASINGS: &[&str] = &[
        "linear",
        "ease_in",
        "ease_out",
        "ease_in_out",
        "hold",
        "cubic_bezier",
    ];
    let bezier = parse_opt_bezier_array(map, "bezier")?;
    match map.get("easing") {
        None | Some(Value::Null) => {
            Ok(bezier.map(|[x1, y1, x2, y2]| EasingKind::CubicBezier { x1, y1, x2, y2 }))
        }
        Some(Value::String(key)) => {
            let trimmed = key.trim();
            if trimmed == "cubic_bezier" {
                let [x1, y1, x2, y2] = bezier.ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(
                        "easing 'cubic_bezier' requires parameter 'bezier' as [x1, y1, x2, y2]"
                            .to_string(),
                    )
                })?;
                Ok(Some(EasingKind::CubicBezier { x1, y1, x2, y2 }))
            } else {
                if bezier.is_some() {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "parameter 'bezier' is only valid when 'easing' is 'cubic_bezier' (or omitted), got easing='{trimmed}'"
                    )));
                }
                match trimmed {
                    "linear" => Ok(Some(EasingKind::Linear)),
                    "ease_in" => Ok(Some(EasingKind::EaseIn)),
                    "ease_out" => Ok(Some(EasingKind::EaseOut)),
                    "ease_in_out" => Ok(Some(EasingKind::EaseInOut)),
                    "hold" => Ok(Some(EasingKind::Hold)),
                    other => {
                        let suggestions = suggest_candidates(other, ALLOWED_EASINGS, 3);
                        let did_you_mean = if suggestions.is_empty() {
                            String::new()
                        } else {
                            format!("; did you mean: {}?", suggestions.join(", "))
                        };
                        Err(AgentBridgeError::InvalidRequest(format!(
                            "Invalid easing kind '{other}'{did_you_mean} (expected one of: [{}])",
                            ALLOWED_EASINGS.join(", ")
                        )))
                    }
                }
            }
        }
        Some(Value::Object(obj)) => {
            if bezier.is_some() {
                return Err(AgentBridgeError::InvalidRequest(
                    "Do not pass both structured object 'easing' and separate 'bezier' array"
                        .to_string(),
                ));
            }
            if let Some(inner) = obj.get("cubic_bezier") {
                validate_object_keys("parameter 'easing'", obj, &["cubic_bezier"])?;
                let inner_obj = inner.as_object().ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "parameter 'easing.cubic_bezier' must be an object with x1, y1, x2, y2, got {} {inner}",
                        json_type_name(inner)
                    ))
                })?;
                return parse_cubic_bezier_object(inner_obj, "parameter 'easing.cubic_bezier'")
                    .map(Some);
            }
            if obj.contains_key("kind") || obj.contains_key("type") {
                validate_object_keys(
                    "parameter 'easing'",
                    obj,
                    &["bezier", "kind", "type", "x1", "x2", "y1", "y2"],
                )?;
                let kind_val =
                    opt_str(obj, "kind")?
                        .or(opt_str(obj, "type")?)
                        .ok_or_else(|| {
                            AgentBridgeError::InvalidRequest(
                                "parameter 'easing' object requires 'kind' or 'type'".to_string(),
                            )
                        })?;
                if kind_val != "cubic_bezier" {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "parameter 'easing' object only supports 'cubic_bezier', got '{kind_val}'"
                    )));
                }
                if let Some([x1, y1, x2, y2]) = parse_opt_bezier_array(obj, "bezier")? {
                    return Ok(Some(EasingKind::CubicBezier { x1, y1, x2, y2 }));
                }
                let x1 = required_f64(obj, "x1")?;
                let y1 = required_f64(obj, "y1")?;
                let x2 = required_f64(obj, "x2")?;
                let y2 = required_f64(obj, "y2")?;
                return validate_cubic_bezier_points(x1, y1, x2, y2).map(Some);
            }
            parse_cubic_bezier_object(obj, "parameter 'easing'").map(Some)
        }
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "parameter 'easing' must be a string or cubic_bezier object, got {} {other}",
            json_type_name(other)
        ))),
    }
}

fn parse_effect_kind(key: &str) -> Result<EffectKind, AgentBridgeError> {
    match key {
        "gaussian_blur" => Ok(EffectKind::GaussianBlur),
        "glow" => Ok(EffectKind::Glow),
        "drop_shadow" => Ok(EffectKind::DropShadow),
        "border" => Ok(EffectKind::Border),
        "vignette" => Ok(EffectKind::Vignette),
        "speed" => Ok(EffectKind::Speed),
        "chroma_key" => Ok(EffectKind::ChromaKey),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid effect kind '{other}'"
        ))),
    }
}

fn merge_clip_transform(
    base: &ClipTransform,
    patch: &Map<String, Value>,
    validate_keys: bool,
) -> Result<ClipTransform, AgentBridgeError> {
    if validate_keys {
        validate_object_keys(
            "parameter 'transform'",
            patch,
            &[
                "crop_height",
                "crop_width",
                "crop_x",
                "crop_y",
                "opacity",
                "pan_x",
                "pan_y",
                "rotation_deg",
                "zoom",
            ],
        )?;
    }
    Ok(ClipTransform {
        crop_x: opt_f64(patch, "crop_x")?.unwrap_or(base.crop_x),
        crop_y: opt_f64(patch, "crop_y")?.unwrap_or(base.crop_y),
        crop_width: opt_f64(patch, "crop_width")?.unwrap_or(base.crop_width),
        crop_height: opt_f64(patch, "crop_height")?.unwrap_or(base.crop_height),
        zoom: opt_f64(patch, "zoom")?.unwrap_or(base.zoom),
        pan_x: opt_f64(patch, "pan_x")?.unwrap_or(base.pan_x),
        pan_y: opt_f64(patch, "pan_y")?.unwrap_or(base.pan_y),
        rotation_deg: opt_f64(patch, "rotation_deg")?.unwrap_or(base.rotation_deg),
        opacity: opt_f64(patch, "opacity")?.unwrap_or(base.opacity),
    })
}

fn merge_clip_adjustment(
    base: &ClipColorAdjustment,
    patch: &Map<String, Value>,
    validate_keys: bool,
) -> Result<ClipColorAdjustment, AgentBridgeError> {
    if validate_keys {
        validate_object_keys(
            "parameter 'adjustment'",
            patch,
            &[
                "contrast",
                "exposure",
                "highlights",
                "saturation",
                "shadows",
                "temperature",
                "tint",
            ],
        )?;
    }
    Ok(ClipColorAdjustment {
        exposure: opt_f64(patch, "exposure")?.unwrap_or(base.exposure),
        contrast: opt_f64(patch, "contrast")?.unwrap_or(base.contrast),
        highlights: opt_f64(patch, "highlights")?.unwrap_or(base.highlights),
        shadows: opt_f64(patch, "shadows")?.unwrap_or(base.shadows),
        saturation: opt_f64(patch, "saturation")?.unwrap_or(base.saturation),
        temperature: opt_f64(patch, "temperature")?.unwrap_or(base.temperature),
        tint: opt_f64(patch, "tint")?.unwrap_or(base.tint),
    })
}

fn parse_transition_style(key: &str) -> Result<TransitionStyle, AgentBridgeError> {
    match key.trim().to_ascii_lowercase().as_str() {
        "cross_dissolve" => Ok(TransitionStyle::CrossDissolve),
        "dip_black" => Ok(TransitionStyle::DipBlack),
        "white_flash" => Ok(TransitionStyle::WhiteFlash),
        "whip_zoom_in" => Ok(TransitionStyle::WhipZoomIn),
        "whip_zoom_out" => Ok(TransitionStyle::WhipZoomOut),
        "spin" => Ok(TransitionStyle::Spin),
        "blur_dissolve" => Ok(TransitionStyle::BlurDissolve),
        "light_leak" => Ok(TransitionStyle::LightLeak),
        "glitch_rgb" => Ok(TransitionStyle::GlitchRgb),
        "film_burn" => Ok(TransitionStyle::FilmBurn),
        "angled_wipe" => Ok(TransitionStyle::AngledWipe),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid transition style '{other}'"
        ))),
    }
}

fn parse_marker_kind(key: &str) -> Result<TimelineMarkerKind, AgentBridgeError> {
    match key.trim().to_ascii_lowercase().as_str() {
        "manual" => Ok(TimelineMarkerKind::Manual),
        "beat" => Ok(TimelineMarkerKind::Beat),
        "section" => Ok(TimelineMarkerKind::Section),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid timeline marker kind '{other}'"
        ))),
    }
}

fn parse_speed_ramp_segments(value: &Value) -> Result<Vec<SpeedRampSegment>, AgentBridgeError> {
    let arr = value.as_array().ok_or_else(|| {
        AgentBridgeError::InvalidRequest("Speed ramp 'segments' must be an array".to_string())
    })?;
    let mut out = Vec::with_capacity(arr.len());
    for (idx, entry) in arr.iter().enumerate() {
        let obj = entry.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(
                "Each speed ramp segment must be a JSON object".to_string(),
            )
        })?;
        validate_object_keys(
            &format!("parameter 'segments[{idx}]'"),
            obj,
            &["end_ms", "speed", "start_ms"],
        )?;
        out.push(SpeedRampSegment::new(
            required_u32(obj, "start_ms")?,
            required_u32(obj, "end_ms")?,
            required_f64(obj, "speed")?,
        ));
    }
    Ok(out)
}

fn parse_speed_keyframes(value: &Value) -> Result<Vec<SpeedKeyframe>, AgentBridgeError> {
    let arr = value.as_array().ok_or_else(|| {
        AgentBridgeError::InvalidRequest("Speed ramp 'keyframes' must be an array".to_string())
    })?;
    let mut out = Vec::with_capacity(arr.len());
    for (idx, entry) in arr.iter().enumerate() {
        let obj = entry.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(
                "Each speed keyframe must be a JSON object".to_string(),
            )
        })?;
        validate_object_keys(
            &format!("parameter 'keyframes[{idx}]'"),
            obj,
            &["speed", "time_ms"],
        )?;
        out.push(SpeedKeyframe {
            time_ms: required_u32(obj, "time_ms")?,
            speed: required_f64(obj, "speed")?,
        });
    }
    Ok(out)
}
