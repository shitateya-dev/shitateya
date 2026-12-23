//! Headless CLI / MCP studio parity tools for Chroma/Luma Keying (#445),
//! Motion Tracking & Manual Override (#450, #487), and Camera Stabilization (Issue #658):
//! - `get_clip_keyer_tracking_state`
//! - `set_clip_keyer`
//! - `set_clip_motion_tracking`
//! - `analyze_clip_motion_track`
//! - `analyze_clip_stabilization`

use std::collections::BTreeSet;
use std::path::Path;

use serde_json::{json, Map, Value};
use shitateya_core::app::CoreError;
use shitateya_core::features::agent_bridge::domain::{
    format_missing_id_hint, suggest_candidates, AgentBridgeError,
};
use shitateya_core::features::timeline::domain::{
    is_compound_source_path, CameraMotionSampleSpec, ClipKeyerSpec, ClipMotionTrackSpec,
    ClipMotionTrackingSpec, ClipStabilizationSpec, KeyerMode, LumaKeyMode,
    MotionTrackAnalysisOptions, MotionTrackAttachmentSpec, MotionTrackManualOverrideSpec,
    MotionTrackOverrideKeyframeSpec, MotionTrackOverrideMode, MotionTrackPinSpec,
    StabilizationAnalysisOptions, StabilizationMode, StabilizationSmoothingKernel, TimelineClip,
    TimelineError, TimelineSequence, TrackKind, TrackPointSpec, TrackingFollowTargetKind,
    TrackingRegionSpec,
};

use super::args::project_bundle_response;
use super::ShitateyaMcpExecutor;

const ALLOWED_KEYER_MODES: &[&str] = &["chroma", "luma"];
const ALLOWED_LUMA_MODES: &[&str] = &["black", "white", "band"];
const ALLOWED_STAB_MODES: &[&str] = &["perspective", "translation", "camera_lock"];
const ALLOWED_STAB_KERNELS: &[&str] = &["gaussian", "moving_average"];
const ALLOWED_FOLLOW_TARGETS: &[&str] = &["caption", "mosaic_blur", "sticker_image"];
const ALLOWED_OVERRIDE_MODES: &[&str] = &["relative_offset", "absolute_offset"];

const KEYER_SETTING_KEYS: &[&str] = &[
    "enabled",
    "mode",
    "key_color_hex",
    "similarity",
    "smoothness",
    "spill_suppression",
    "luma_mode",
    "luma_min",
    "luma_max",
    "luma_softness",
    "invert",
    "edge_choke",
    "edge_feather",
    "bypassed",
];

const MOTION_TRACK_KEYS: &[&str] = &[
    "enabled",
    "bypassed",
    "region",
    "ref_width",
    "ref_height",
    "points",
    "attachment",
    "manual_overrides",
];

const STABILIZATION_KEYS: &[&str] = &[
    "enabled",
    "bypassed",
    "mode",
    "smoothing_kernel",
    "strength",
    "camera_lock",
    "auto_crop",
    "max_zoom",
    "ref_width",
    "ref_height",
    "samples",
];

const PIN_KEYS: &[&str] = &["source_clip_id", "offset_x", "offset_y", "lock_x", "lock_y"];

const REGION_KEYS: &[&str] = &["x", "y", "width", "height"];

const ATTACHMENT_KEYS: &[&str] = &[
    "target_kind",
    "target_clip_id",
    "offset_x",
    "offset_y",
    "scale_multiplier",
    "blur_radius_px",
    "mosaic_block_px",
    "lock_x",
    "lock_y",
];

const OVERRIDE_KEYS: &[&str] = &[
    "id",
    "start_ms",
    "end_ms",
    "offset_x",
    "offset_y",
    "mode",
    "keyframes",
    "feather_ms",
    "enabled",
    "label",
];

const OVERRIDE_KEYFRAME_KEYS: &[&str] = &["time_ms", "offset_x", "offset_y"];

const TRACK_POINT_KEYS: &[&str] = &[
    "frame_index",
    "time_ms",
    "x",
    "y",
    "center_x",
    "center_y",
    "dx",
    "dy",
    "confidence",
    "lost",
];

const CAMERA_SAMPLE_KEYS: &[&str] = &["frame_index", "time_ms", "x", "y", "rotation_deg"];

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "get_clip_keyer_tracking_state" => {
            executor.tool_get_clip_keyer_tracking_state(project_path, args)
        }
        "set_clip_keyer" => executor.tool_set_clip_keyer(project_path, args),
        "set_clip_motion_tracking" => executor.tool_set_clip_motion_tracking(project_path, args),
        "analyze_clip_motion_track" => executor.tool_analyze_clip_motion_track(project_path, args),
        "analyze_clip_stabilization" => {
            executor.tool_analyze_clip_stabilization(project_path, args)
        }
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_get_clip_keyer_tracking_state(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_kt_core_error(&project_id, self, err, "キーヤー／追尾状態の取得"))?;

        let clip_id_arg = opt_non_empty_ja(args, "clip_id", "get_clip_keyer_tracking_state")?;
        if let Some(clip_id) = clip_id_arg {
            require_video_clip_ja(&timeline, &clip_id, "キーヤー／追尾状態の取得")?;
            let keyer = timeline.clip_keyer(&clip_id).cloned();
            let motion_tracking = timeline.clip_motion_tracking(&clip_id).cloned();
            let has_active_keyer = keyer.as_ref().is_some_and(ClipKeyerSpec::is_active);
            let has_active_stabilization = motion_tracking
                .as_ref()
                .is_some_and(ClipMotionTrackingSpec::has_active_stabilization);
            let has_active_motion_track = motion_tracking
                .as_ref()
                .and_then(|mt| mt.motion_track.as_ref())
                .is_some_and(ClipMotionTrackSpec::is_active);
            let has_active_mosaic_blur = motion_tracking
                .as_ref()
                .is_some_and(ClipMotionTrackingSpec::has_active_mosaic_blur);
            let has_pin = motion_tracking.as_ref().is_some_and(|mt| mt.pin.is_some());
            let manual_override_count = motion_tracking
                .as_ref()
                .and_then(|mt| mt.motion_track.as_ref())
                .map_or(0, |tr| tr.manual_overrides.len());
            let point_count = motion_tracking
                .as_ref()
                .and_then(|mt| mt.motion_track.as_ref())
                .map_or(0, |tr| tr.points.len());
            let stabilization_sample_count = motion_tracking
                .as_ref()
                .and_then(|mt| mt.stabilization.as_ref())
                .map_or(0, |st| st.samples.len());
            let resolved_pin = timeline.resolve_track_pin_for_clip(&clip_id);

            return Ok(json!({
                "project_path": project_path,
                "project_id": project_id,
                "clip_id": clip_id,
                "keyer": keyer,
                "motion_tracking": motion_tracking,
                "has_active_keyer": has_active_keyer,
                "has_active_stabilization": has_active_stabilization,
                "has_active_motion_track": has_active_motion_track,
                "has_active_mosaic_blur": has_active_mosaic_blur,
                "has_pin": has_pin,
                "point_count": point_count,
                "manual_override_count": manual_override_count,
                "stabilization_sample_count": stabilization_sample_count,
                "resolved_pin": resolved_pin,
            }));
        }

        let video_clip_ids = collect_video_clip_ids(&timeline);
        let active_keyer_clip_ids: Vec<&str> = timeline
            .clip_keyers
            .iter()
            .filter(|(_, spec)| spec.is_active())
            .map(|(id, _)| id.as_str())
            .collect();
        let active_stabilization_clip_ids: Vec<&str> = timeline
            .clip_motion_tracking
            .iter()
            .filter(|(_, spec)| spec.has_active_stabilization())
            .map(|(id, _)| id.as_str())
            .collect();
        let active_motion_track_clip_ids: Vec<&str> = timeline
            .clip_motion_tracking
            .iter()
            .filter(|(_, spec)| {
                spec.motion_track
                    .as_ref()
                    .is_some_and(ClipMotionTrackSpec::is_active)
            })
            .map(|(id, _)| id.as_str())
            .collect();
        let pinned_clip_ids: Vec<&str> = timeline
            .clip_motion_tracking
            .iter()
            .filter(|(_, spec)| spec.pin.is_some())
            .map(|(id, _)| id.as_str())
            .collect();

        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "video_clip_ids": video_clip_ids,
            "clip_keyers": timeline.clip_keyers,
            "clip_motion_tracking": timeline.clip_motion_tracking,
            "active_keyer_clip_ids": active_keyer_clip_ids,
            "active_stabilization_clip_ids": active_stabilization_clip_ids,
            "active_motion_track_clip_ids": active_motion_track_clip_ids,
            "pinned_clip_ids": pinned_clip_ids,
        }))
    }

    fn tool_set_clip_keyer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_kt_core_error(&project_id, self, err, "キーヤー設定"))?;
        let clip_id = required_non_empty_ja(args, "clip_id")?;
        require_video_clip_ja(&timeline, clip_id, "キーヤー設定")?;

        let existing = timeline.clip_keyer(clip_id);
        let clear = opt_bool_ja(args, "clear", "set_clip_keyer")?.unwrap_or(false);
        if clear {
            reject_conflicting_args_ja(args, KEYER_SETTING_KEYS, "clear=true")?;
            if existing.is_none() {
                let snapshot = self
                    .app
                    .get_project(&project_id)
                    .map_err(|err| map_kt_core_error(&project_id, self, err, "キーヤー設定"))?;
                return Ok(with_keyer_fields(
                    project_bundle_response(project_path, &snapshot, &timeline),
                    clip_id,
                    None,
                    false,
                ));
            }
            self.app
                .set_clip_keyer(&project_id, clip_id, None, &self.source)
                .map_err(|err| map_kt_core_error(&project_id, self, err, "キーヤー解除"))?;
            let (snapshot, updated, saved_path) =
                self.persist_session(project_path, &project_id)?;
            return Ok(with_keyer_fields(
                project_bundle_response(&saved_path, &snapshot, &updated),
                clip_id,
                None,
                true,
            ));
        }

        let has_any_update = KEYER_SETTING_KEYS
            .iter()
            .any(|k| args.get(*k).is_some_and(|v| !v.is_null()));
        if !has_any_update {
            return Err(AgentBridgeError::InvalidRequest(
                "キーヤーを更新する項目（enabled / mode / key_color_hex / similarity / smoothness / spill_suppression / luma_mode / luma_min / luma_max / luma_softness / invert / edge_choke / edge_feather / bypassed）または clear: true を指定してください"
                    .to_string(),
            ));
        }

        let mut next = existing.cloned().unwrap_or_else(|| ClipKeyerSpec {
            enabled: true,
            ..ClipKeyerSpec::default()
        });

        if let Some(enabled) = opt_bool_ja(args, "enabled", "set_clip_keyer")? {
            next.enabled = enabled;
        }
        if let Some(mode_str) = opt_non_empty_ja(args, "mode", "set_clip_keyer")? {
            next.mode = parse_keyer_mode_ja(&mode_str)?;
        }
        if let Some(hex_val) = args.get("key_color_hex").filter(|v| !v.is_null()) {
            let hex_raw = hex_val.as_str().ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!(
                    "set_clip_keyer の 'key_color_hex' は文字列で指定してください（受け取った値: {hex_val}）"
                ))
            })?;
            next.key_color = parse_strict_rgb_hex_ja("key_color_hex", hex_raw)?;
        }
        if let Some(v) = opt_f64_ja(args, "similarity", "set_clip_keyer")? {
            check_range_ja("similarity", v, 0.0, 1.0, "")?;
            next.similarity = v;
        }
        if let Some(v) = opt_f64_ja(args, "smoothness", "set_clip_keyer")? {
            check_range_ja("smoothness", v, 0.0, 1.0, "")?;
            next.smoothness = v;
        }
        if let Some(v) = opt_f64_ja(args, "spill_suppression", "set_clip_keyer")? {
            check_range_ja("spill_suppression", v, 0.0, 1.0, "")?;
            next.spill_suppression = v;
        }
        if let Some(lm_str) = opt_non_empty_ja(args, "luma_mode", "set_clip_keyer")? {
            next.luma_mode = parse_luma_mode_ja(&lm_str)?;
        }
        if let Some(v) = opt_f64_ja(args, "luma_min", "set_clip_keyer")? {
            check_range_ja("luma_min", v, 0.0, 1.0, "")?;
            next.luma_min = v;
        }
        if let Some(v) = opt_f64_ja(args, "luma_max", "set_clip_keyer")? {
            check_range_ja("luma_max", v, 0.0, 1.0, "")?;
            next.luma_max = v;
        }
        if let Some(v) = opt_f64_ja(args, "luma_softness", "set_clip_keyer")? {
            check_range_ja("luma_softness", v, 0.0, 1.0, "")?;
            next.luma_softness = v;
        }
        if let Some(invert) = opt_bool_ja(args, "invert", "set_clip_keyer")? {
            next.invert = invert;
        }
        if let Some(v) = opt_f64_ja(args, "edge_choke", "set_clip_keyer")? {
            check_range_ja("edge_choke", v, -1.0, 1.0, "")?;
            next.edge_choke = v;
        }
        if let Some(v) = opt_f64_ja(args, "edge_feather", "set_clip_keyer")? {
            check_range_ja("edge_feather", v, 0.0, 1.0, "")?;
            next.edge_feather = v;
        }
        if let Some(bypassed) = opt_bool_ja(args, "bypassed", "set_clip_keyer")? {
            next.bypassed = bypassed;
        }

        if next.mode == KeyerMode::Luma
            && next.luma_mode == LumaKeyMode::Band
            && next.luma_min > next.luma_max
        {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "ルマキーの 'band' モードでは 'luma_min'（{}）を 'luma_max'（{}）以下で指定してください",
                next.luma_min, next.luma_max
            )));
        }

        let effective = (!next.is_default()).then_some(&next);
        if keyer_opt_eq(existing, effective) {
            let snapshot = self
                .app
                .get_project(&project_id)
                .map_err(|err| map_kt_core_error(&project_id, self, err, "キーヤー設定"))?;
            return Ok(with_keyer_fields(
                project_bundle_response(project_path, &snapshot, &timeline),
                clip_id,
                existing.cloned(),
                false,
            ));
        }

        let to_store = effective.cloned();
        self.app
            .set_clip_keyer(&project_id, clip_id, to_store.clone(), &self.source)
            .map_err(|err| map_kt_core_error(&project_id, self, err, "キーヤー設定"))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        let stored = updated.clip_keyer(clip_id).cloned();
        Ok(with_keyer_fields(
            project_bundle_response(&saved_path, &snapshot, &updated),
            clip_id,
            stored,
            true,
        ))
    }

    fn tool_set_clip_motion_tracking(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_kt_core_error(&project_id, self, err, "追尾／手ぶれ補正設定"))?;
        let clip_id = required_non_empty_ja(args, "clip_id")?;
        require_video_clip_ja(&timeline, clip_id, "追尾／手ぶれ補正設定")?;

        let existing = timeline.clip_motion_tracking(clip_id);
        let clear = opt_bool_ja(args, "clear", "set_clip_motion_tracking")?.unwrap_or(false);
        let clear_mt =
            opt_bool_ja(args, "clear_motion_track", "set_clip_motion_tracking")?.unwrap_or(false);
        let clear_stab =
            opt_bool_ja(args, "clear_stabilization", "set_clip_motion_tracking")?.unwrap_or(false);
        let clear_pin =
            opt_bool_ja(args, "clear_pin", "set_clip_motion_tracking")?.unwrap_or(false);

        if clear {
            reject_conflicting_args_ja(
                args,
                &[
                    "clear_motion_track",
                    "clear_stabilization",
                    "clear_pin",
                    "motion_track",
                    "manual_overrides",
                    "stabilization",
                    "pin",
                ],
                "clear=true",
            )?;
            if existing.is_none() {
                let snapshot = self.app.get_project(&project_id).map_err(|err| {
                    map_kt_core_error(&project_id, self, err, "追尾／手ぶれ補正解除")
                })?;
                return Ok(with_tracking_fields(
                    project_bundle_response(project_path, &snapshot, &timeline),
                    clip_id,
                    None,
                    false,
                ));
            }
            self.app
                .set_clip_motion_tracking(&project_id, clip_id, None, &self.source)
                .map_err(|err| map_kt_core_error(&project_id, self, err, "追尾／手ぶれ補正解除"))?;
            let (snapshot, updated, saved_path) =
                self.persist_session(project_path, &project_id)?;
            return Ok(with_tracking_fields(
                project_bundle_response(&saved_path, &snapshot, &updated),
                clip_id,
                None,
                true,
            ));
        }

        let mt_obj = opt_object_ja(args, "motion_track", "set_clip_motion_tracking")?;
        let top_overrides_val = args.get("manual_overrides").filter(|v| !v.is_null());
        let stab_obj = opt_object_ja(args, "stabilization", "set_clip_motion_tracking")?;
        let pin_obj = opt_object_ja(args, "pin", "set_clip_motion_tracking")?;

        if clear_mt {
            reject_conflicting_args_ja(
                args,
                &["motion_track", "manual_overrides"],
                "clear_motion_track=true",
            )?;
        }
        if clear_stab {
            reject_conflicting_args_ja(args, &["stabilization"], "clear_stabilization=true")?;
        }
        if clear_pin {
            reject_conflicting_args_ja(args, &["pin"], "clear_pin=true")?;
        }

        let has_any_action = clear_mt
            || clear_stab
            || clear_pin
            || mt_obj.is_some()
            || top_overrides_val.is_some()
            || stab_obj.is_some()
            || pin_obj.is_some();
        if !has_any_action {
            return Err(AgentBridgeError::InvalidRequest(
                "更新する項目（motion_track / manual_overrides / stabilization / pin）または解除指定（clear / clear_motion_track / clear_stabilization / clear_pin）を少なくとも 1 つ指定してください"
                    .to_string(),
            ));
        }

        let mut next = existing.cloned().unwrap_or_default();

        if clear_mt {
            next.motion_track = None;
        }
        if let Some(obj) = mt_obj {
            if top_overrides_val.is_some()
                && obj.get("manual_overrides").is_some_and(|v| !v.is_null())
            {
                return Err(AgentBridgeError::InvalidRequest(
                    "トップレベルの 'manual_overrides' と 'motion_track.manual_overrides' は同時に指定できません"
                        .to_string(),
                ));
            }
            let base = next
                .motion_track
                .clone()
                .unwrap_or_else(|| ClipMotionTrackSpec {
                    enabled: true,
                    ref_width: timeline.width.max(16),
                    ref_height: timeline.height.max(16),
                    ..ClipMotionTrackSpec::default()
                });
            let merged = merge_motion_track_ja(&timeline, clip_id, &base, obj)?;
            next.motion_track = Some(merged);
        }
        if let Some(raw_ov) = top_overrides_val {
            let parsed = parse_manual_overrides_ja("manual_overrides", raw_ov)?;
            match next.motion_track.as_mut() {
                Some(mt) => {
                    mt.manual_overrides = parsed;
                }
                None => {
                    if parsed.is_empty() {
                        // Nothing to clear on an unanalyzed clip — stays None (idempotent).
                    } else {
                        return Err(AgentBridgeError::InvalidRequest(format!(
                            "クリップ '{clip_id}' にはまだ追尾データがありません。先に analyze_clip_motion_track を実行するか 'motion_track' を同時に指定してください"
                        )));
                    }
                }
            }
        }

        if clear_stab {
            next.stabilization = None;
        }
        if let Some(obj) = stab_obj {
            let base = next
                .stabilization
                .clone()
                .unwrap_or_else(|| ClipStabilizationSpec {
                    enabled: true,
                    ref_width: timeline.width.max(16),
                    ref_height: timeline.height.max(16),
                    ..ClipStabilizationSpec::default()
                });
            let mut merged = merge_stabilization_ja(&base, obj)?;
            merged.recompute_zoom_metrics();
            next.stabilization = Some(merged);
        }

        if clear_pin {
            next.pin = None;
        }
        if let Some(obj) = pin_obj {
            let parsed_pin = parse_pin_ja(&timeline, clip_id, obj)?;
            next.pin = Some(parsed_pin);
        }

        let effective = (!next.is_empty()).then_some(&next);
        if existing == effective {
            let snapshot = self
                .app
                .get_project(&project_id)
                .map_err(|err| map_kt_core_error(&project_id, self, err, "追尾／手ぶれ補正設定"))?;
            return Ok(with_tracking_fields(
                project_bundle_response(project_path, &snapshot, &timeline),
                clip_id,
                existing.cloned(),
                false,
            ));
        }

        let to_store = effective.cloned();
        self.app
            .set_clip_motion_tracking(&project_id, clip_id, to_store, &self.source)
            .map_err(|err| map_kt_core_error(&project_id, self, err, "追尾／手ぶれ補正設定"))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        let stored = updated.clip_motion_tracking(clip_id).cloned();
        Ok(with_tracking_fields(
            project_bundle_response(&saved_path, &snapshot, &updated),
            clip_id,
            stored,
            true,
        ))
    }

    fn tool_analyze_clip_motion_track(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_kt_core_error(&project_id, self, err, "追尾解析"))?;
        let clip_id = required_non_empty_ja(args, "clip_id")?;
        let clip = require_video_clip_ja(&timeline, clip_id, "追尾解析")?;
        require_analyzable_video_source_ja(clip, "追尾解析")?;

        let region = match opt_object_ja(args, "region", "analyze_clip_motion_track")? {
            Some(obj) => merge_region_ja(&TrackingRegionSpec::default(), obj)?,
            None => TrackingRegionSpec::default(),
        };
        let ref_width = opt_u32_ja(args, "ref_width", "analyze_clip_motion_track")?
            .unwrap_or_else(|| timeline.width.max(16));
        if !(16..=16384).contains(&ref_width) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "'ref_width'（{ref_width}）は 16〜16384 の範囲で指定してください"
            )));
        }
        let ref_height = opt_u32_ja(args, "ref_height", "analyze_clip_motion_track")?
            .unwrap_or_else(|| timeline.height.max(16));
        if !(16..=16384).contains(&ref_height) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "'ref_height'（{ref_height}）は 16〜16384 の範囲で指定してください"
            )));
        }
        let search_radius =
            opt_u32_ja(args, "search_radius", "analyze_clip_motion_track")?.unwrap_or(32);
        if !(8..=128).contains(&search_radius) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "'search_radius'（{search_radius}）は 8〜128 の範囲で指定してください"
            )));
        }
        let attachment = match opt_object_ja(args, "attachment", "analyze_clip_motion_track")? {
            Some(obj) => Some(merge_attachment_ja(
                &timeline,
                clip_id,
                &MotionTrackAttachmentSpec::default(),
                obj,
            )?),
            None => None,
        };

        let options = MotionTrackAnalysisOptions {
            region,
            ref_width,
            ref_height,
            search_radius,
            attachment,
        };
        let (_, motion_track) = self
            .app
            .analyze_clip_motion_track(&project_id, clip_id, &options, &self.source)
            .map_err(|err| map_kt_core_error(&project_id, self, err, "追尾解析"))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        let point_count = motion_track.points.len();
        let lost_point_count = motion_track.points.iter().filter(|p| p.lost).count();
        let motion_tracking = updated.clip_motion_tracking(clip_id).cloned();

        let mut resp = project_bundle_response(&saved_path, &snapshot, &updated);
        if let Some(obj) = resp.as_object_mut() {
            obj.insert("clip_id".to_string(), json!(clip_id));
            obj.insert(
                "motion_track".to_string(),
                serde_json::to_value(&motion_track).unwrap_or(Value::Null),
            );
            obj.insert(
                "motion_tracking".to_string(),
                serde_json::to_value(&motion_tracking).unwrap_or(Value::Null),
            );
            obj.insert("point_count".to_string(), json!(point_count));
            obj.insert("lost_point_count".to_string(), json!(lost_point_count));
        }
        Ok(resp)
    }

    fn tool_analyze_clip_stabilization(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_kt_core_error(&project_id, self, err, "手ぶれ解析"))?;
        let clip_id = required_non_empty_ja(args, "clip_id")?;
        let clip = require_video_clip_ja(&timeline, clip_id, "手ぶれ解析")?;
        require_analyzable_video_source_ja(clip, "手ぶれ解析")?;

        let defaults = StabilizationAnalysisOptions::default();
        let mode = match opt_non_empty_ja(args, "mode", "analyze_clip_stabilization")? {
            Some(s) => parse_stab_mode_ja(&s)?,
            None => defaults.mode,
        };
        let smoothing_kernel =
            match opt_non_empty_ja(args, "smoothing_kernel", "analyze_clip_stabilization")? {
                Some(s) => parse_stab_kernel_ja(&s)?,
                None => defaults.smoothing_kernel,
            };
        let strength = opt_f64_ja(args, "strength", "analyze_clip_stabilization")?
            .unwrap_or(defaults.strength);
        check_range_ja("strength", strength, 0.0, 100.0, "")?;
        let camera_lock = opt_bool_ja(args, "camera_lock", "analyze_clip_stabilization")?
            .unwrap_or(defaults.camera_lock);
        let auto_crop = opt_bool_ja(args, "auto_crop", "analyze_clip_stabilization")?
            .unwrap_or(defaults.auto_crop);
        let max_zoom = opt_f64_ja(args, "max_zoom", "analyze_clip_stabilization")?
            .unwrap_or(defaults.max_zoom);
        check_range_ja("max_zoom", max_zoom, 1.0, 2.5, "")?;

        let options = StabilizationAnalysisOptions {
            mode,
            smoothing_kernel,
            strength,
            camera_lock,
            auto_crop,
            max_zoom,
        };
        let (_, stabilization) = self
            .app
            .analyze_clip_stabilization(&project_id, clip_id, &options, &self.source)
            .map_err(|err| map_kt_core_error(&project_id, self, err, "手ぶれ解析"))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        let sample_count = stabilization.samples.len();
        let required_zoom = stabilization.required_zoom;
        let applied_zoom = stabilization.applied_zoom;
        let motion_tracking = updated.clip_motion_tracking(clip_id).cloned();

        let mut resp = project_bundle_response(&saved_path, &snapshot, &updated);
        if let Some(obj) = resp.as_object_mut() {
            obj.insert("clip_id".to_string(), json!(clip_id));
            obj.insert(
                "stabilization".to_string(),
                serde_json::to_value(&stabilization).unwrap_or(Value::Null),
            );
            obj.insert(
                "motion_tracking".to_string(),
                serde_json::to_value(&motion_tracking).unwrap_or(Value::Null),
            );
            obj.insert("sample_count".to_string(), json!(sample_count));
            obj.insert("required_zoom".to_string(), json!(required_zoom));
            obj.insert("applied_zoom".to_string(), json!(applied_zoom));
        }
        Ok(resp)
    }
}

fn with_keyer_fields(
    mut resp: Value,
    clip_id: &str,
    keyer: Option<ClipKeyerSpec>,
    changed: bool,
) -> Value {
    if let Some(obj) = resp.as_object_mut() {
        obj.insert("clip_id".to_string(), json!(clip_id));
        obj.insert(
            "keyer".to_string(),
            serde_json::to_value(&keyer).unwrap_or(Value::Null),
        );
        obj.insert("changed".to_string(), json!(changed));
    }
    resp
}

fn with_tracking_fields(
    mut resp: Value,
    clip_id: &str,
    motion_tracking: Option<ClipMotionTrackingSpec>,
    changed: bool,
) -> Value {
    if let Some(obj) = resp.as_object_mut() {
        obj.insert("clip_id".to_string(), json!(clip_id));
        obj.insert(
            "motion_tracking".to_string(),
            serde_json::to_value(&motion_tracking).unwrap_or(Value::Null),
        );
        obj.insert("changed".to_string(), json!(changed));
    }
    resp
}

fn collect_video_clip_ids(timeline: &TimelineSequence) -> Vec<String> {
    timeline
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Video)
        .flat_map(|t| t.clips.iter().map(|c| c.id.clone()))
        .collect()
}

fn require_video_clip_ja<'a>(
    timeline: &'a TimelineSequence,
    clip_id: &str,
    context: &str,
) -> Result<&'a TimelineClip, AgentBridgeError> {
    let trimmed = clip_id.trim();
    if trimmed.is_empty() {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{context} の 'clip_id' に空でない文字列を指定してください"
        )));
    }
    let video_clip_ids = collect_video_clip_ids(timeline);
    let Some((track, clip)) = timeline.find_clip(trimmed) else {
        let is_nested = timeline
            .compound_definitions
            .values()
            .any(|def| def.find_clip(trimmed).is_some());
        if is_nested {
            let hint = if video_clip_ids.is_empty() {
                "親タイムライン上に利用可能な映像クリップがありません".to_string()
            } else {
                format!(
                    "親タイムライン上の映像クリップを指定してください（候補: {}）",
                    video_clip_ids.join(", ")
                )
            };
            return Err(AgentBridgeError::InvalidRequest(format!(
                "複合クリップ内部のクリップ '{trimmed}' には{context}を直接適用できません。{hint}"
            )));
        }
        return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
            "映像クリップ",
            trimmed,
            &video_clip_ids,
            3,
        )));
    };
    if track.kind != TrackKind::Video {
        let hint = if video_clip_ids.is_empty() {
            "映像トラック上に利用可能なクリップがありません".to_string()
        } else {
            format!("映像クリップの候補: {}", video_clip_ids.join(", "))
        };
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{context}は映像トラック上のクリップにのみ適用できます（'{trimmed}' は映像トラックではありません）。{hint}"
        )));
    }
    Ok(clip)
}

fn require_target_video_clip_ja(
    timeline: &TimelineSequence,
    owner_clip_id: &str,
    target_clip_id: &str,
    field_label: &str,
) -> Result<String, AgentBridgeError> {
    let trimmed = target_clip_id.trim();
    if trimmed.is_empty() {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "'{field_label}' に空でない映像クリップ ID を指定してください"
        )));
    }
    if trimmed == owner_clip_id {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "'{field_label}' に自身（'{owner_clip_id}'）は指定できません"
        )));
    }
    require_video_clip_ja(timeline, trimmed, field_label)?;
    Ok(trimmed.to_string())
}

fn require_analyzable_video_source_ja(
    clip: &TimelineClip,
    context: &str,
) -> Result<(), AgentBridgeError> {
    let sp = clip.source_path.trim();
    if sp.is_empty() {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{context}: クリップ '{}' の素材パスが空のため解析できません",
            clip.id
        )));
    }
    if is_compound_source_path(sp) {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{context}: 複合クリップ '{}' は直接解析できません。通常の映像ファイルクリップを指定してください",
            clip.id
        )));
    }
    if sp.starts_with("model3d://") {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{context}: 3D モデルクリップ '{}' は直接解析できません。通常の映像ファイルクリップを指定してください",
            clip.id
        )));
    }
    if !Path::new(sp).is_file() {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{context}: クリップ '{}' の素材ファイルが見つかりません（パス: {sp}）",
            clip.id
        )));
    }
    Ok(())
}

fn keyer_opt_eq(a: Option<&ClipKeyerSpec>, b: Option<&ClipKeyerSpec>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => {
            x.enabled == y.enabled
                && x.mode == y.mode
                && x.key_color == y.key_color
                && (x.similarity - y.similarity).abs() <= 1e-9
                && (x.smoothness - y.smoothness).abs() <= 1e-9
                && (x.spill_suppression - y.spill_suppression).abs() <= 1e-9
                && x.luma_mode == y.luma_mode
                && (x.luma_min - y.luma_min).abs() <= 1e-9
                && (x.luma_max - y.luma_max).abs() <= 1e-9
                && (x.luma_softness - y.luma_softness).abs() <= 1e-9
                && x.invert == y.invert
                && (x.edge_choke - y.edge_choke).abs() <= 1e-9
                && (x.edge_feather - y.edge_feather).abs() <= 1e-9
                && x.bypassed == y.bypassed
        }
        _ => false,
    }
}

fn parse_strict_rgb_hex_ja(field: &str, raw: &str) -> Result<[u8; 3], AgentBridgeError> {
    if raw.len() != 7 || !raw.starts_with('#') || !raw[1..].bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "'{field}' は厳密な #RRGGBB 形式で指定してください（例: '#00b140'、受け取った値: '{raw}'）"
        )));
    }
    let r = u8::from_str_radix(&raw[1..3], 16).map_err(|_| {
        AgentBridgeError::InvalidRequest(format!(
            "'{field}' の赤成分が不正です（受け取った値: '{raw}'）"
        ))
    })?;
    let g = u8::from_str_radix(&raw[3..5], 16).map_err(|_| {
        AgentBridgeError::InvalidRequest(format!(
            "'{field}' の緑成分が不正です（受け取った値: '{raw}'）"
        ))
    })?;
    let b = u8::from_str_radix(&raw[5..7], 16).map_err(|_| {
        AgentBridgeError::InvalidRequest(format!(
            "'{field}' の青成分が不正です（受け取った値: '{raw}'）"
        ))
    })?;
    Ok([r, g, b])
}

fn parse_keyer_mode_ja(value: &str) -> Result<KeyerMode, AgentBridgeError> {
    match value {
        "chroma" => Ok(KeyerMode::Chroma),
        "luma" => Ok(KeyerMode::Luma),
        other => Err(invalid_choice_ja("mode", other, ALLOWED_KEYER_MODES)),
    }
}

fn parse_luma_mode_ja(value: &str) -> Result<LumaKeyMode, AgentBridgeError> {
    match value {
        "black" => Ok(LumaKeyMode::Black),
        "white" => Ok(LumaKeyMode::White),
        "band" => Ok(LumaKeyMode::Band),
        other => Err(invalid_choice_ja("luma_mode", other, ALLOWED_LUMA_MODES)),
    }
}

fn parse_stab_mode_ja(value: &str) -> Result<StabilizationMode, AgentBridgeError> {
    match value {
        "perspective" => Ok(StabilizationMode::Perspective),
        "translation" => Ok(StabilizationMode::Translation),
        "camera_lock" => Ok(StabilizationMode::CameraLock),
        other => Err(invalid_choice_ja("mode", other, ALLOWED_STAB_MODES)),
    }
}

fn parse_stab_kernel_ja(value: &str) -> Result<StabilizationSmoothingKernel, AgentBridgeError> {
    match value {
        "gaussian" => Ok(StabilizationSmoothingKernel::Gaussian),
        "moving_average" => Ok(StabilizationSmoothingKernel::MovingAverage),
        other => Err(invalid_choice_ja(
            "smoothing_kernel",
            other,
            ALLOWED_STAB_KERNELS,
        )),
    }
}

fn parse_follow_target_kind_ja(value: &str) -> Result<TrackingFollowTargetKind, AgentBridgeError> {
    match value {
        "caption" => Ok(TrackingFollowTargetKind::Caption),
        "mosaic_blur" => Ok(TrackingFollowTargetKind::MosaicBlur),
        "sticker_image" => Ok(TrackingFollowTargetKind::StickerImage),
        other => Err(invalid_choice_ja(
            "target_kind",
            other,
            ALLOWED_FOLLOW_TARGETS,
        )),
    }
}

fn parse_override_mode_ja(value: &str) -> Result<MotionTrackOverrideMode, AgentBridgeError> {
    match value {
        "relative_offset" => Ok(MotionTrackOverrideMode::RelativeOffset),
        "absolute_offset" => Ok(MotionTrackOverrideMode::AbsoluteOffset),
        other => Err(invalid_choice_ja("mode", other, ALLOWED_OVERRIDE_MODES)),
    }
}

fn merge_region_ja(
    base: &TrackingRegionSpec,
    obj: &Map<String, Value>,
) -> Result<TrackingRegionSpec, AgentBridgeError> {
    validate_object_keys_ja("region", obj, REGION_KEYS)?;
    let region = TrackingRegionSpec {
        x: opt_f64_ja(obj, "x", "region")?.unwrap_or(base.x),
        y: opt_f64_ja(obj, "y", "region")?.unwrap_or(base.y),
        width: opt_f64_ja(obj, "width", "region")?.unwrap_or(base.width),
        height: opt_f64_ja(obj, "height", "region")?.unwrap_or(base.height),
    };
    if region.width < 2.0 || region.height < 2.0 {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "region の 'width'（{}）と 'height'（{}）は 2.0 以上で指定してください",
            region.width, region.height
        )));
    }
    Ok(region)
}

fn merge_attachment_ja(
    timeline: &TimelineSequence,
    owner_clip_id: &str,
    base: &MotionTrackAttachmentSpec,
    obj: &Map<String, Value>,
) -> Result<MotionTrackAttachmentSpec, AgentBridgeError> {
    validate_object_keys_ja("attachment", obj, ATTACHMENT_KEYS)?;
    let mut att = base.clone();
    if let Some(kind_str) = opt_non_empty_ja(obj, "target_kind", "attachment")? {
        att.target_kind = parse_follow_target_kind_ja(&kind_str)?;
    }
    if obj.contains_key("target_clip_id") {
        match obj.get("target_clip_id") {
            Some(Value::Null) => att.target_clip_id = None,
            Some(Value::String(s)) => {
                let checked = require_target_video_clip_ja(
                    timeline,
                    owner_clip_id,
                    s,
                    "attachment.target_clip_id",
                )?;
                att.target_clip_id = Some(checked);
            }
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "attachment の 'target_clip_id' は文字列または null で指定してください（受け取った値: {other}）"
                )));
            }
            None => {}
        }
    }
    if let Some(v) = opt_f64_ja(obj, "offset_x", "attachment")? {
        att.offset_x = v;
    }
    if let Some(v) = opt_f64_ja(obj, "offset_y", "attachment")? {
        att.offset_y = v;
    }
    if let Some(v) = opt_f64_ja(obj, "scale_multiplier", "attachment")? {
        check_range_ja("attachment.scale_multiplier", v, 0.2, 4.0, "")?;
        att.scale_multiplier = v;
    }
    if let Some(v) = opt_f64_ja(obj, "blur_radius_px", "attachment")? {
        check_range_ja("attachment.blur_radius_px", v, 0.0, 80.0, "px")?;
        att.blur_radius_px = v;
    }
    if let Some(v) = opt_u32_ja(obj, "mosaic_block_px", "attachment")? {
        if !(2..=64).contains(&v) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "'attachment.mosaic_block_px'（{v}px）は 2〜64px の範囲で指定してください"
            )));
        }
        att.mosaic_block_px = v;
    }
    if let Some(v) = opt_bool_ja(obj, "lock_x", "attachment")? {
        att.lock_x = v;
    }
    if let Some(v) = opt_bool_ja(obj, "lock_y", "attachment")? {
        att.lock_y = v;
    }
    Ok(att)
}

fn parse_track_points_ja(raw: &Value) -> Result<Vec<TrackPointSpec>, AgentBridgeError> {
    let arr = raw.as_array().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(
            "motion_track の 'points' は配列で指定してください".to_string(),
        )
    })?;
    let mut out = Vec::with_capacity(arr.len());
    for (i, item) in arr.iter().enumerate() {
        let ctx = format!("motion_track.points[{i}]");
        let obj = item.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} はオブジェクトで指定してください"))
        })?;
        validate_object_keys_ja(&ctx, obj, TRACK_POINT_KEYS)?;
        let frame_index = required_u32_ja(obj, "frame_index", &ctx)?;
        let time_ms = required_f64_ja(obj, "time_ms", &ctx)?;
        if time_ms < 0.0 {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "{ctx} の 'time_ms'（{time_ms}）は 0 以上で指定してください"
            )));
        }
        let x = required_f64_ja(obj, "x", &ctx)?;
        let y = required_f64_ja(obj, "y", &ctx)?;
        let center_x = required_f64_ja(obj, "center_x", &ctx)?;
        let center_y = required_f64_ja(obj, "center_y", &ctx)?;
        let dx = required_f64_ja(obj, "dx", &ctx)?;
        let dy = required_f64_ja(obj, "dy", &ctx)?;
        let confidence = opt_f64_ja(obj, "confidence", &ctx)?.unwrap_or(1.0);
        let lost = opt_bool_ja(obj, "lost", &ctx)?.unwrap_or(false);
        out.push(TrackPointSpec {
            frame_index,
            time_ms,
            x,
            y,
            center_x,
            center_y,
            dx,
            dy,
            confidence,
            lost,
        });
    }
    Ok(out)
}

fn parse_camera_samples_ja(raw: &Value) -> Result<Vec<CameraMotionSampleSpec>, AgentBridgeError> {
    let arr = raw.as_array().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(
            "stabilization の 'samples' は配列で指定してください".to_string(),
        )
    })?;
    let mut out = Vec::with_capacity(arr.len());
    for (i, item) in arr.iter().enumerate() {
        let ctx = format!("stabilization.samples[{i}]");
        let obj = item.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} はオブジェクトで指定してください"))
        })?;
        validate_object_keys_ja(&ctx, obj, CAMERA_SAMPLE_KEYS)?;
        let frame_index = required_u32_ja(obj, "frame_index", &ctx)?;
        let time_ms = required_f64_ja(obj, "time_ms", &ctx)?;
        if time_ms < 0.0 {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "{ctx} の 'time_ms'（{time_ms}）は 0 以上で指定してください"
            )));
        }
        let x = required_f64_ja(obj, "x", &ctx)?;
        let y = required_f64_ja(obj, "y", &ctx)?;
        let rotation_deg = opt_f64_ja(obj, "rotation_deg", &ctx)?.unwrap_or(0.0);
        out.push(CameraMotionSampleSpec {
            frame_index,
            time_ms,
            x,
            y,
            rotation_deg,
        });
    }
    Ok(out)
}

fn parse_manual_overrides_ja(
    ctx_name: &str,
    raw: &Value,
) -> Result<Vec<MotionTrackManualOverrideSpec>, AgentBridgeError> {
    let arr = raw.as_array().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!("'{ctx_name}' は配列で指定してください"))
    })?;
    let mut seen_ids = BTreeSet::new();
    let mut out = Vec::with_capacity(arr.len());
    for (i, item) in arr.iter().enumerate() {
        let ctx = format!("{ctx_name}[{i}]");
        let obj = item.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} はオブジェクトで指定してください"))
        })?;
        validate_object_keys_ja(&ctx, obj, OVERRIDE_KEYS)?;
        let id = required_non_empty_ja(obj, "id")?.to_string();
        if !seen_ids.insert(id.clone()) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "{ctx_name} に重複した ID '{id}' が含まれています。各手動補正には一意の ID を指定してください"
            )));
        }
        let start_ms = required_f64_ja(obj, "start_ms", &ctx)?;
        let end_ms = required_f64_ja(obj, "end_ms", &ctx)?;
        if start_ms < 0.0 || end_ms < start_ms {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "{ctx} の区間は 0 <= start_ms <= end_ms で指定してください（受け取った値: [{start_ms}, {end_ms}]）"
            )));
        }
        let offset_x = opt_f64_ja(obj, "offset_x", &ctx)?.unwrap_or(0.0);
        let offset_y = opt_f64_ja(obj, "offset_y", &ctx)?.unwrap_or(0.0);
        let mode = match opt_non_empty_ja(obj, "mode", &ctx)? {
            Some(s) => parse_override_mode_ja(&s)?,
            None => MotionTrackOverrideMode::RelativeOffset,
        };
        let feather_ms = opt_f64_ja(obj, "feather_ms", &ctx)?.unwrap_or(0.0);
        if feather_ms < 0.0 {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "{ctx} の 'feather_ms'（{feather_ms}）は 0 以上で指定してください"
            )));
        }
        let enabled = opt_bool_ja(obj, "enabled", &ctx)?.unwrap_or(true);
        let label = match obj.get("label") {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) => s.clone(),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "{ctx} の 'label' は文字列で指定してください（受け取った値: {other}）"
                )));
            }
        };
        let keyframes = match obj.get("keyframes") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(kf_arr)) => {
                let mut kfs = Vec::with_capacity(kf_arr.len());
                for (ki, kf_val) in kf_arr.iter().enumerate() {
                    let kctx = format!("{ctx}.keyframes[{ki}]");
                    let kobj = kf_val.as_object().ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(format!(
                            "{kctx} はオブジェクトで指定してください"
                        ))
                    })?;
                    validate_object_keys_ja(&kctx, kobj, OVERRIDE_KEYFRAME_KEYS)?;
                    let time_ms = required_f64_ja(kobj, "time_ms", &kctx)?;
                    if time_ms < start_ms - 1e-6 || time_ms > end_ms + 1e-6 {
                        return Err(AgentBridgeError::InvalidRequest(format!(
                            "{kctx} の 'time_ms'（{time_ms}）は [{start_ms}, {end_ms}] の範囲内で指定してください"
                        )));
                    }
                    let kox = required_f64_ja(kobj, "offset_x", &kctx)?;
                    let koy = required_f64_ja(kobj, "offset_y", &kctx)?;
                    kfs.push(MotionTrackOverrideKeyframeSpec {
                        time_ms,
                        offset_x: kox,
                        offset_y: koy,
                    });
                }
                kfs
            }
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "{ctx} の 'keyframes' は配列で指定してください（受け取った値: {other}）"
                )));
            }
        };
        out.push(MotionTrackManualOverrideSpec {
            id,
            start_ms,
            end_ms,
            offset_x,
            offset_y,
            mode,
            keyframes,
            feather_ms,
            enabled,
            label,
        });
    }
    Ok(sort_manual_overrides(out))
}

fn sort_manual_overrides(
    mut overrides: Vec<MotionTrackManualOverrideSpec>,
) -> Vec<MotionTrackManualOverrideSpec> {
    overrides.sort_by(|a, b| {
        a.start_ms
            .total_cmp(&b.start_ms)
            .then_with(|| a.end_ms.total_cmp(&b.end_ms))
            .then_with(|| a.id.cmp(&b.id))
    });
    overrides
}

fn merge_motion_track_ja(
    timeline: &TimelineSequence,
    owner_clip_id: &str,
    base: &ClipMotionTrackSpec,
    obj: &Map<String, Value>,
) -> Result<ClipMotionTrackSpec, AgentBridgeError> {
    validate_object_keys_ja("motion_track", obj, MOTION_TRACK_KEYS)?;
    let mut mt = base.clone();
    if let Some(enabled) = opt_bool_ja(obj, "enabled", "motion_track")? {
        mt.enabled = enabled;
    }
    if let Some(bypassed) = opt_bool_ja(obj, "bypassed", "motion_track")? {
        mt.bypassed = bypassed;
    }
    if let Some(region_obj) = opt_object_ja(obj, "region", "motion_track")? {
        mt.region = merge_region_ja(&mt.region, region_obj)?;
    }
    if let Some(rw) = opt_u32_ja(obj, "ref_width", "motion_track")? {
        if !(16..=16384).contains(&rw) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "motion_track の 'ref_width'（{rw}）は 16〜16384 の範囲で指定してください"
            )));
        }
        mt.ref_width = rw;
    }
    if let Some(rh) = opt_u32_ja(obj, "ref_height", "motion_track")? {
        if !(16..=16384).contains(&rh) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "motion_track の 'ref_height'（{rh}）は 16〜16384 の範囲で指定してください"
            )));
        }
        mt.ref_height = rh;
    }
    if let Some(raw_points) = obj.get("points").filter(|v| !v.is_null()) {
        mt.points = parse_track_points_ja(raw_points)?;
    }
    if let Some(att_obj) = opt_object_ja(obj, "attachment", "motion_track")? {
        mt.attachment = merge_attachment_ja(timeline, owner_clip_id, &mt.attachment, att_obj)?;
    }
    if let Some(raw_ov) = obj.get("manual_overrides").filter(|v| !v.is_null()) {
        mt.manual_overrides = parse_manual_overrides_ja("motion_track.manual_overrides", raw_ov)?;
    }
    Ok(mt)
}

fn merge_stabilization_ja(
    base: &ClipStabilizationSpec,
    obj: &Map<String, Value>,
) -> Result<ClipStabilizationSpec, AgentBridgeError> {
    validate_object_keys_ja("stabilization", obj, STABILIZATION_KEYS)?;
    let mut stab = base.clone();
    if let Some(enabled) = opt_bool_ja(obj, "enabled", "stabilization")? {
        stab.enabled = enabled;
    }
    if let Some(bypassed) = opt_bool_ja(obj, "bypassed", "stabilization")? {
        stab.bypassed = bypassed;
    }
    if let Some(mode_str) = opt_non_empty_ja(obj, "mode", "stabilization")? {
        stab.mode = parse_stab_mode_ja(&mode_str)?;
    }
    if let Some(kernel_str) = opt_non_empty_ja(obj, "smoothing_kernel", "stabilization")? {
        stab.smoothing_kernel = parse_stab_kernel_ja(&kernel_str)?;
    }
    if let Some(strength) = opt_f64_ja(obj, "strength", "stabilization")? {
        check_range_ja("stabilization.strength", strength, 0.0, 100.0, "")?;
        stab.strength = strength;
    }
    if let Some(camera_lock) = opt_bool_ja(obj, "camera_lock", "stabilization")? {
        stab.camera_lock = camera_lock;
    }
    if let Some(auto_crop) = opt_bool_ja(obj, "auto_crop", "stabilization")? {
        stab.auto_crop = auto_crop;
    }
    if let Some(max_zoom) = opt_f64_ja(obj, "max_zoom", "stabilization")? {
        check_range_ja("stabilization.max_zoom", max_zoom, 1.0, 2.5, "")?;
        stab.max_zoom = max_zoom;
    }
    if let Some(rw) = opt_u32_ja(obj, "ref_width", "stabilization")? {
        if !(16..=16384).contains(&rw) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "stabilization の 'ref_width'（{rw}）は 16〜16384 の範囲で指定してください"
            )));
        }
        stab.ref_width = rw;
    }
    if let Some(rh) = opt_u32_ja(obj, "ref_height", "stabilization")? {
        if !(16..=16384).contains(&rh) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "stabilization の 'ref_height'（{rh}）は 16〜16384 の範囲で指定してください"
            )));
        }
        stab.ref_height = rh;
    }
    if let Some(raw_samples) = obj.get("samples").filter(|v| !v.is_null()) {
        stab.samples = parse_camera_samples_ja(raw_samples)?;
    }
    Ok(stab)
}

fn parse_pin_ja(
    timeline: &TimelineSequence,
    owner_clip_id: &str,
    obj: &Map<String, Value>,
) -> Result<MotionTrackPinSpec, AgentBridgeError> {
    validate_object_keys_ja("pin", obj, PIN_KEYS)?;
    let raw_src = required_non_empty_ja(obj, "source_clip_id")?;
    let source_clip_id =
        require_target_video_clip_ja(timeline, owner_clip_id, raw_src, "pin.source_clip_id")?;
    let offset_x = opt_f64_ja(obj, "offset_x", "pin")?.unwrap_or(0.0);
    let offset_y = opt_f64_ja(obj, "offset_y", "pin")?.unwrap_or(0.0);
    let lock_x = opt_bool_ja(obj, "lock_x", "pin")?.unwrap_or(false);
    let lock_y = opt_bool_ja(obj, "lock_y", "pin")?.unwrap_or(false);
    Ok(MotionTrackPinSpec {
        source_clip_id,
        offset_x,
        offset_y,
        lock_x,
        lock_y,
    })
}

fn map_kt_core_error(
    project_id: &str,
    executor: &ShitateyaMcpExecutor<'_>,
    err: CoreError,
    context: &str,
) -> AgentBridgeError {
    match err {
        CoreError::Timeline(TimelineError::ClipNotFound(missing_id)) => {
            let ids = executor
                .app
                .get_timeline(project_id)
                .map(|s| collect_video_clip_ids(&s))
                .unwrap_or_default();
            AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "映像クリップ",
                &missing_id,
                &ids,
                3,
            ))
        }
        CoreError::Timeline(TimelineError::TrackNotFound(missing_id)) => {
            let ids: Vec<String> = executor
                .app
                .get_timeline(project_id)
                .map(|s| s.tracks.into_iter().map(|t| t.id).collect())
                .unwrap_or_default();
            AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "トラック",
                &missing_id,
                &ids,
                3,
            ))
        }
        CoreError::Timeline(TimelineError::InvalidSpec(_)) => AgentBridgeError::InvalidRequest(
            format!("{context}の指定が無効です。入力値を確認してください"),
        ),
        _ => AgentBridgeError::InvalidRequest(format!(
            "{context}の処理に失敗しました。素材ファイルと入力値を確認してください"
        )),
    }
}

fn required_non_empty_ja<'a>(
    map: &'a Map<String, Value>,
    key: &str,
) -> Result<&'a str, AgentBridgeError> {
    match map.get(key) {
        Some(Value::String(s)) if !s.trim().is_empty() => Ok(s.trim()),
        _ => Err(AgentBridgeError::InvalidRequest(format!(
            "'{key}' に空でない文字列を指定してください"
        ))),
    }
}

fn opt_non_empty_ja(
    map: &Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<Option<String>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "{context} の '{key}' に空文字列または空白のみは指定できません"
                )));
            }
            Ok(Some(trimmed.to_string()))
        }
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "{context} の '{key}' は文字列で指定してください（受け取った値: {other}）"
        ))),
    }
}

fn required_u32_ja(
    map: &Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<u32, AgentBridgeError> {
    opt_u32_ja(map, key, context)?.ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!("{context} には '{key}' が必須です"))
    })
}

fn opt_u32_ja(
    map: &Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<Option<u32>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(val) => match val.as_u64() {
            Some(n) => u32::try_from(n).map(Some).map_err(|_| {
                AgentBridgeError::InvalidRequest(format!(
                    "{context} の '{key}' は 0〜{} の整数で指定してください（受け取った値: {n}）",
                    u32::MAX
                ))
            }),
            None => Err(AgentBridgeError::InvalidRequest(format!(
                "{context} の '{key}' は 0 以上の整数で指定してください（受け取った値: {val}）"
            ))),
        },
    }
}

fn required_f64_ja(
    map: &Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<f64, AgentBridgeError> {
    opt_f64_ja(map, key, context)?.ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!("{context} には '{key}' が必須です"))
    })
}

fn opt_f64_ja(
    map: &Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<Option<f64>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(val) => val
            .as_f64()
            .filter(|n| n.is_finite())
            .map(Some)
            .ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!(
                    "{context} の '{key}' は有限の数値で指定してください（受け取った値: {val}）"
                ))
            }),
    }
}

fn opt_bool_ja(
    map: &Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<Option<bool>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(flag)) => Ok(Some(*flag)),
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "{context} の '{key}' は真偽値（true / false）で指定してください（受け取った値: {other}）"
        ))),
    }
}

fn opt_object_ja<'a>(
    map: &'a Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<Option<&'a Map<String, Value>>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Object(obj)) => Ok(Some(obj)),
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "{context} の '{key}' はオブジェクトで指定してください（受け取った値: {other}）"
        ))),
    }
}

fn check_range_ja(
    field: &str,
    value: f64,
    min: f64,
    max: f64,
    unit: &str,
) -> Result<(), AgentBridgeError> {
    if !value.is_finite() || value < min || value > max {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "'{field}'（{value}{unit}）は {min}〜{max}{unit} の範囲で指定してください"
        )));
    }
    Ok(())
}

fn invalid_choice_ja(field: &str, value: &str, allowed: &[&str]) -> AgentBridgeError {
    let hints = suggest_candidates(value, allowed, 3);
    let hint_text = if hints.is_empty() {
        String::new()
    } else {
        format!("（近い候補: {}）", hints.join(", "))
    };
    AgentBridgeError::InvalidRequest(format!(
        "'{field}' の値 '{value}' は無効です{hint_text}。指定可能: {}",
        allowed.join(", ")
    ))
}

fn reject_conflicting_args_ja(
    args: &Map<String, Value>,
    disallowed: &[&str],
    context: &str,
) -> Result<(), AgentBridgeError> {
    for key in disallowed {
        if let Some(val) = args.get(*key) {
            if !val.is_null() {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "{context} を指定するときは '{key}' を同時に指定できません"
                )));
            }
        }
    }
    Ok(())
}

fn validate_object_keys_ja(
    context: &str,
    map: &Map<String, Value>,
    accepted: &[&str],
) -> Result<(), AgentBridgeError> {
    let mut keys: Vec<&str> = map.keys().map(String::as_str).collect();
    keys.sort_unstable();
    for key in keys {
        if !accepted.contains(&key) {
            let hints = suggest_candidates(key, accepted, 3);
            let hint_text = if hints.is_empty() {
                String::new()
            } else {
                format!("（近い候補: {}）", hints.join(", "))
            };
            return Err(AgentBridgeError::InvalidRequest(format!(
                "{context} に未知の項目 '{key}' が含まれています{hint_text}。指定可能: {}",
                accepted.join(", ")
            )));
        }
    }
    Ok(())
}
