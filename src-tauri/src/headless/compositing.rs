//! R5 motion graphics & compositing MCP/CLI tools (Issue #621):
//! - 2.5D Depth Camera & per-clip depth plane (#496): `set_depth_camera`, `set_clip_depth_plane`
//! - Track Matte alpha/luma masking (#497): `set_clip_track_matte`
//! - Deterministic Rain/Confetti particles (#499): `upsert_particle_layer`, `remove_particle_layer`
//! - Read-only state inspection: `get_compositing_state`

use std::collections::BTreeSet;

use serde_json::{json, Map, Value};
use shitateya_core::features::agent_bridge::domain::{
    format_missing_id_hint, suggest_candidates, AgentBridgeError,
};
use shitateya_core::features::timeline::domain::{
    validate_sequence_track_matte, DepthCameraKeyframe, DepthCameraSpec, DepthFocusKeyframe,
    DepthFocusMode, EasingKind, ParticleDensityOverride, ParticleKind, ParticleLayer,
    ParticleLayerDepth, TimelineError, TimelineSequence, TrackKind, TrackMatteMode,
    MAX_BLUR_RADIUS, MAX_DEPTH_Z, MAX_FOCUS_DISTANCE, MAX_FOCUS_RANGE, MAX_FOV_Y_DEG,
    MAX_PARTICLE_ANGLE_DEG, MAX_PARTICLE_DENSITY, MAX_PARTICLE_SIZE_PX, MAX_PARTICLE_SPEED,
    MAX_PARTICLE_WIND_SPEED, MAX_PLANE_OFFSET, MAX_PLANE_ROLL_DEG, MAX_PLANE_SCALE,
    MAX_PLANE_TILT_DEG, MAX_TRACK_MATTE_FEATHER_PX, MIN_BLUR_RADIUS, MIN_DEPTH_Z,
    MIN_FOCUS_DISTANCE, MIN_FOCUS_RANGE, MIN_FOV_Y_DEG, MIN_PARTICLE_ANGLE_DEG,
    MIN_PARTICLE_SIZE_PX, MIN_PARTICLE_SPEED, MIN_PARTICLE_WIND_SPEED, MIN_PLANE_OFFSET,
    MIN_PLANE_ROLL_DEG, MIN_PLANE_SCALE, MIN_PLANE_TILT_DEG,
};

const MIN_CUBIC_BEZIER_Y: f64 = -2.5;
const MAX_CUBIC_BEZIER_Y: f64 = 3.5;

use super::args::{
    opt_array, opt_bool, opt_f64, opt_str, opt_u32, project_bundle_response, required_str,
};
use super::ShitateyaMcpExecutor;

const ALLOWED_FOCUS_MODES: &[&str] = &["manual", "follow_target", "follow_clip"];
const ALLOWED_TRACK_MATTE_MODES: &[&str] = &["alpha", "alpha_inverted", "luma", "luma_inverted"];
const ALLOWED_PARTICLE_KINDS: &[&str] = &["rain", "confetti"];
const ALLOWED_PARTICLE_DEPTHS: &[&str] = &["behind", "front"];
const ALLOWED_EASINGS: &[&str] = &[
    "linear",
    "ease_in",
    "ease_out",
    "ease_in_out",
    "hold",
    "cubic_bezier",
];

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "get_compositing_state" => executor.tool_get_compositing_state(project_path),
        "set_depth_camera" => executor.tool_set_depth_camera(project_path, args),
        "set_clip_depth_plane" => executor.tool_set_clip_depth_plane(project_path, args),
        "set_clip_track_matte" => executor.tool_set_clip_track_matte(project_path, args),
        "upsert_particle_layer" => executor.tool_upsert_particle_layer(project_path, args),
        "remove_particle_layer" => executor.tool_remove_particle_layer(project_path, args),
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_get_compositing_state(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "depth_camera": timeline.depth_camera,
            "clip_depth_planes": timeline.clip_depth_planes,
            "clip_track_mattes": timeline.clip_track_mattes,
            "particle_layers": timeline.particle_layers,
            "has_active_depth_camera": timeline.has_active_depth_camera(),
        }))
    }

    fn tool_set_depth_camera(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;

        let clear = opt_bool(args, "clear")?.unwrap_or(false);
        if clear {
            reject_conflicting_clear_args(args, &["project_path", "clear"], "set_depth_camera")?;
            if timeline.depth_camera.is_none() {
                let snapshot = self
                    .app
                    .get_project(&project_id)
                    .map_err(|err| self.map_core_error(&project_id, err))?;
                return Ok(project_bundle_response(project_path, &snapshot, &timeline));
            }
            self.app
                .set_depth_camera(&project_id, None, &self.source)
                .map_err(|err| self.map_core_error(&project_id, err))?;
            let (snapshot, updated, saved_path) =
                self.persist_session(project_path, &project_id)?;
            return Ok(project_bundle_response(&saved_path, &snapshot, &updated));
        }

        let mut spec = timeline
            .depth_camera
            .clone()
            .unwrap_or_else(|| DepthCameraSpec {
                enabled: true,
                ..DepthCameraSpec::default()
            });

        if let Some(enabled) = opt_bool(args, "enabled")? {
            spec.enabled = enabled;
        }
        if let Some(pos) = parse_opt_vec3(args, "camera_position")? {
            spec.camera_position = pos;
        }
        if let Some(target) = parse_opt_vec3(args, "camera_target")? {
            spec.camera_target = target;
        }
        validate_camera_separation_ja(
            spec.camera_position,
            spec.camera_target,
            "camera_position",
            "camera_target",
        )?;

        if let Some(fov) = opt_f64(args, "camera_fov_y_deg")? {
            check_range_ja("camera_fov_y_deg", fov, MIN_FOV_Y_DEG, MAX_FOV_Y_DEG, "度")?;
            spec.camera_fov_y_deg = fov;
        }
        if let Some(roll) = opt_f64(args, "camera_roll_deg")? {
            spec.camera_roll_deg = roll;
        }
        if let Some(dof_enabled) = opt_bool(args, "dof_enabled")? {
            spec.dof_enabled = dof_enabled;
        }
        if let Some(dist) = opt_f64(args, "dof_focus_distance")? {
            check_range_ja(
                "dof_focus_distance",
                dist,
                MIN_FOCUS_DISTANCE,
                MAX_FOCUS_DISTANCE,
                "",
            )?;
            spec.dof_focus_distance = dist;
        }
        if let Some(range) = opt_f64(args, "dof_focus_range")? {
            check_range_ja(
                "dof_focus_range",
                range,
                MIN_FOCUS_RANGE,
                MAX_FOCUS_RANGE,
                "",
            )?;
            spec.dof_focus_range = range;
        }
        if let Some(blur) = opt_f64(args, "dof_blur_radius")? {
            check_range_ja(
                "dof_blur_radius",
                blur,
                MIN_BLUR_RADIUS,
                MAX_BLUR_RADIUS,
                "px",
            )?;
            spec.dof_blur_radius = blur;
        }
        if let Some(mode_raw) = opt_str(args, "dof_focus_mode")? {
            spec.dof_focus_mode = parse_focus_mode_ja(mode_raw)?;
        }
        if let Some(val) = args.get("dof_focus_target_clip_id") {
            spec.dof_focus_target_clip_id =
                parse_nullable_video_clip_id(&timeline, val, "dof_focus_target_clip_id")?;
        }
        if spec.dof_focus_mode == DepthFocusMode::FollowClip
            && spec.dof_focus_target_clip_id.is_none()
        {
            return Err(AgentBridgeError::InvalidRequest(
                "dof_focus_mode が 'follow_clip' のときは有効な映像クリップの 'dof_focus_target_clip_id' を指定してください"
                    .to_string(),
            ));
        }

        if let Some(kf_values) = opt_array(args, "camera_keyframes")? {
            spec.camera_keyframes = parse_camera_keyframes(kf_values)?;
        }
        if let Some(fkf_values) = opt_array(args, "focus_keyframes")? {
            spec.focus_keyframes = parse_focus_keyframes(&timeline, fkf_values)?;
        }

        self.app
            .set_depth_camera(&project_id, Some(spec), &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &updated))
    }

    fn tool_set_clip_depth_plane(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let clip_id = required_non_empty_ja(args, "clip_id")?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        ensure_video_clip_ja(&timeline, clip_id, "clip_id", "奥行き面")?;

        let clear = opt_bool(args, "clear")?.unwrap_or(false);
        if clear {
            reject_conflicting_clear_args(
                args,
                &["project_path", "clip_id", "clear"],
                "set_clip_depth_plane",
            )?;
            if timeline.clip_depth_plane(clip_id).is_none() {
                let snapshot = self
                    .app
                    .get_project(&project_id)
                    .map_err(|err| self.map_core_error(&project_id, err))?;
                return Ok(project_bundle_response(project_path, &snapshot, &timeline));
            }
            self.app
                .set_clip_depth_plane(&project_id, clip_id, None, &self.source)
                .map_err(|err| self.map_core_error(&project_id, err))?;
            let (snapshot, updated, saved_path) =
                self.persist_session(project_path, &project_id)?;
            return Ok(project_bundle_response(&saved_path, &snapshot, &updated));
        }

        let mut spec = timeline
            .clip_depth_plane(clip_id)
            .cloned()
            .unwrap_or_default();

        if let Some(enabled) = opt_bool(args, "enabled")? {
            spec.enabled = enabled;
        }
        if let Some(depth_z) = opt_f64(args, "depth_z")? {
            check_range_ja("depth_z", depth_z, MIN_DEPTH_Z, MAX_DEPTH_Z, "")?;
            spec.depth_z = depth_z;
        }
        if let Some(offset_x) = opt_f64(args, "offset_x")? {
            check_range_ja("offset_x", offset_x, MIN_PLANE_OFFSET, MAX_PLANE_OFFSET, "")?;
            spec.offset_x = offset_x;
        }
        if let Some(offset_y) = opt_f64(args, "offset_y")? {
            check_range_ja("offset_y", offset_y, MIN_PLANE_OFFSET, MAX_PLANE_OFFSET, "")?;
            spec.offset_y = offset_y;
        }
        if let Some(scale) = opt_f64(args, "scale")? {
            check_range_ja("scale", scale, MIN_PLANE_SCALE, MAX_PLANE_SCALE, "")?;
            spec.scale = scale;
        }
        if let Some(rx) = opt_f64(args, "rotation_x_deg")? {
            check_range_ja(
                "rotation_x_deg",
                rx,
                MIN_PLANE_TILT_DEG,
                MAX_PLANE_TILT_DEG,
                "度",
            )?;
            spec.rotation_x_deg = rx;
        }
        if let Some(ry) = opt_f64(args, "rotation_y_deg")? {
            check_range_ja(
                "rotation_y_deg",
                ry,
                MIN_PLANE_TILT_DEG,
                MAX_PLANE_TILT_DEG,
                "度",
            )?;
            spec.rotation_y_deg = ry;
        }
        if let Some(rz) = opt_f64(args, "rotation_z_deg")? {
            check_range_ja(
                "rotation_z_deg",
                rz,
                MIN_PLANE_ROLL_DEG,
                MAX_PLANE_ROLL_DEG,
                "度",
            )?;
            spec.rotation_z_deg = rz;
        }
        if let Some(auto_scale) = opt_bool(args, "auto_scale_for_depth")? {
            spec.auto_scale_for_depth = auto_scale;
        }

        self.app
            .set_clip_depth_plane(&project_id, clip_id, Some(spec), &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &updated))
    }

    fn tool_set_clip_track_matte(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let clip_id = required_non_empty_ja(args, "clip_id")?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        ensure_video_clip_ja(&timeline, clip_id, "clip_id", "トラックマット")?;

        let clear = opt_bool(args, "clear")?.unwrap_or(false);
        if clear {
            reject_conflicting_clear_args(
                args,
                &["project_path", "clip_id", "clear"],
                "set_clip_track_matte",
            )?;
            if timeline.clip_track_matte(clip_id).is_none() {
                let snapshot = self
                    .app
                    .get_project(&project_id)
                    .map_err(|err| self.map_core_error(&project_id, err))?;
                return Ok(project_bundle_response(project_path, &snapshot, &timeline));
            }
            self.app
                .set_clip_track_matte(&project_id, clip_id, None, &self.source)
                .map_err(|err| self.map_core_error(&project_id, err))?;
            let (snapshot, updated, saved_path) =
                self.persist_session(project_path, &project_id)?;
            return Ok(project_bundle_response(&saved_path, &snapshot, &updated));
        }

        let mut spec = timeline
            .clip_track_matte(clip_id)
            .cloned()
            .unwrap_or_default();

        if let Some(matte_id) = opt_str(args, "matte_clip_id")? {
            if matte_id.trim().is_empty() {
                return Err(AgentBridgeError::InvalidRequest(
                    "matte_clip_id は空にできません。型にする映像クリップの識別子を指定してください"
                        .to_string(),
                ));
            }
            spec.matte_clip_id = matte_id.trim().to_string();
        } else if spec.matte_clip_id.trim().is_empty() {
            return Err(AgentBridgeError::InvalidRequest(
                "新規にトラックマットを設定する場合は 'matte_clip_id' を指定してください"
                    .to_string(),
            ));
        }

        if let Some(mode_raw) = opt_str(args, "mode")? {
            spec.mode = parse_track_matte_mode_ja(mode_raw)?;
        }
        if let Some(hide_src) = opt_bool(args, "hide_matte_source")? {
            spec.hide_matte_source = hide_src;
        }
        if let Some(feather_px) = opt_f64(args, "feather_px")? {
            check_range_ja(
                "feather_px",
                feather_px,
                0.0,
                MAX_TRACK_MATTE_FEATHER_PX,
                "px",
            )?;
            spec.feather_px = feather_px;
        }
        if let Some(enabled) = opt_bool(args, "enabled")? {
            spec.enabled = enabled;
        }

        ensure_video_clip_ja(
            &timeline,
            spec.matte_clip_id.trim(),
            "matte_clip_id",
            "トラックマットの型",
        )?;
        validate_sequence_track_matte(&timeline, clip_id, &spec).map_err(|err| match err {
            TimelineError::InvalidSpec(msg) => AgentBridgeError::InvalidRequest(msg),
            TimelineError::ClipNotFound(missing) => AgentBridgeError::InvalidRequest(format!(
                "クリップ '{missing}' がタイムラインに見つかりません"
            )),
            other => {
                AgentBridgeError::InvalidRequest(format!("トラックマット設定が無効です: {other}"))
            }
        })?;

        self.app
            .set_clip_track_matte(&project_id, clip_id, Some(spec), &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &updated))
    }

    fn tool_upsert_particle_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let id = required_non_empty_ja(args, "id")?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;

        let existing = timeline.particle_layers.iter().find(|item| item.id == id);
        let mut layer = match existing {
            Some(current) => current.clone(),
            None => {
                let name = opt_str(args, "name")?
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(
                            "新規パーティクル作成時は空でない 'name' を指定してください"
                                .to_string(),
                        )
                    })?
                    .to_string();
                let start_ms = opt_u32(args, "start_ms")?.ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(
                        "新規パーティクル作成時は 'start_ms' を指定してください".to_string(),
                    )
                })?;
                let duration_ms = opt_u32(args, "duration_ms")?.ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(
                        "新規パーティクル作成時は 'duration_ms' を指定してください".to_string(),
                    )
                })?;
                ParticleLayer {
                    id: id.to_string(),
                    name,
                    enabled: true,
                    kind: ParticleKind::Rain,
                    depth: ParticleLayerDepth::Front,
                    start_ms,
                    duration_ms,
                    seed: 42,
                    density: 60,
                    angle_deg: 12.0,
                    wind_speed: 0.0,
                    size_px: 12.0,
                    speed: 1.15,
                    opacity: 0.85,
                    color_hex: "#bfe8ff".to_string(),
                    density_overrides: Vec::new(),
                }
            }
        };

        if let Some(name) = opt_str(args, "name")? {
            if name.trim().is_empty() {
                return Err(AgentBridgeError::InvalidRequest(
                    "パーティクル演出の 'name' は空にできません".to_string(),
                ));
            }
            layer.name = name.to_string();
        }
        if let Some(enabled) = opt_bool(args, "enabled")? {
            layer.enabled = enabled;
        }
        if let Some(kind_raw) = opt_str(args, "kind")? {
            layer.kind = parse_particle_kind_ja(kind_raw)?;
        }
        if let Some(depth_raw) = opt_str(args, "depth")? {
            layer.depth = parse_particle_depth_ja(depth_raw)?;
        }
        if let Some(start_ms) = opt_u32(args, "start_ms")? {
            layer.start_ms = start_ms;
        }
        if let Some(duration_ms) = opt_u32(args, "duration_ms")? {
            layer.duration_ms = duration_ms;
        }
        if layer.duration_ms == 0 {
            return Err(AgentBridgeError::InvalidRequest(
                "duration_ms は 1ms 以上で指定してください".to_string(),
            ));
        }
        if let Some(seed) = opt_u32(args, "seed")? {
            layer.seed = seed;
        }
        if let Some(density) = opt_u32(args, "density")? {
            if density > MAX_PARTICLE_DENSITY {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "density（{density}）は 0〜{MAX_PARTICLE_DENSITY} の範囲で指定してください"
                )));
            }
            layer.density = density;
        }
        if let Some(angle_deg) = opt_f64(args, "angle_deg")? {
            check_range_ja(
                "angle_deg",
                angle_deg,
                MIN_PARTICLE_ANGLE_DEG,
                MAX_PARTICLE_ANGLE_DEG,
                "度",
            )?;
            layer.angle_deg = angle_deg;
        }
        if let Some(wind_speed) = opt_f64(args, "wind_speed")? {
            check_range_ja(
                "wind_speed",
                wind_speed,
                MIN_PARTICLE_WIND_SPEED,
                MAX_PARTICLE_WIND_SPEED,
                "",
            )?;
            layer.wind_speed = wind_speed;
        }
        if let Some(size_px) = opt_f64(args, "size_px")? {
            check_range_ja(
                "size_px",
                size_px,
                MIN_PARTICLE_SIZE_PX,
                MAX_PARTICLE_SIZE_PX,
                "px",
            )?;
            layer.size_px = size_px;
        }
        if let Some(speed) = opt_f64(args, "speed")? {
            check_range_ja("speed", speed, MIN_PARTICLE_SPEED, MAX_PARTICLE_SPEED, "")?;
            layer.speed = speed;
        }
        if let Some(opacity) = opt_f64(args, "opacity")? {
            check_range_ja("opacity", opacity, 0.0, 1.0, "")?;
            layer.opacity = opacity;
        }
        if let Some(color_hex) = opt_str(args, "color_hex")? {
            validate_strict_hex_color_ja("color_hex", color_hex)?;
            layer.color_hex = color_hex.trim().to_string();
        }
        if let Some(ov_values) = opt_array(args, "density_overrides")? {
            layer.density_overrides = parse_density_overrides(ov_values)?;
        }

        self.app
            .upsert_particle_layer(&project_id, layer, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &updated))
    }

    fn tool_remove_particle_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let particle_layer_id = required_non_empty_ja(args, "particle_layer_id")?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        if !timeline
            .particle_layers
            .iter()
            .any(|item| item.id == particle_layer_id)
        {
            let existing_ids: Vec<String> = timeline
                .particle_layers
                .iter()
                .map(|item| item.id.clone())
                .collect();
            return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "パーティクルレイヤー",
                particle_layer_id,
                &existing_ids,
                3,
            )));
        }
        self.app
            .remove_particle_layer(&project_id, particle_layer_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &updated))
    }
}

fn required_non_empty_ja<'a>(
    map: &'a Map<String, Value>,
    key: &str,
) -> Result<&'a str, AgentBridgeError> {
    let val = required_str(map, key).map_err(|_| {
        AgentBridgeError::InvalidRequest(format!("'{key}' に空でない文字列を指定してください"))
    })?;
    Ok(val.trim())
}

fn reject_conflicting_clear_args(
    args: &Map<String, Value>,
    allowed: &[&str],
    tool_name: &str,
) -> Result<(), AgentBridgeError> {
    let mut keys: Vec<&str> = args.keys().map(String::as_str).collect();
    keys.sort_unstable();
    for key in keys {
        if !allowed.contains(&key) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "{tool_name} で clear: true を指定するときは他の項目 '{key}' を同時に指定できません"
            )));
        }
    }
    Ok(())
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

fn ensure_video_clip_ja(
    timeline: &TimelineSequence,
    clip_id: &str,
    field: &str,
    feature_label: &str,
) -> Result<(), AgentBridgeError> {
    let Some((track, _)) = timeline.find_clip(clip_id) else {
        let clip_ids: Vec<String> = timeline
            .tracks
            .iter()
            .flat_map(|t| t.clips.iter().map(|c| c.id.clone()))
            .collect();
        return Err(AgentBridgeError::InvalidRequest(format!(
            "'{field}' の{}",
            format_missing_id_hint("クリップ", clip_id, &clip_ids, 3)
        )));
    };
    if track.kind != TrackKind::Video {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{feature_label}は映像・画像トラックのクリップにのみ設定できます（'{field}': '{clip_id}' は映像トラックではありません）"
        )));
    }
    Ok(())
}

fn parse_nullable_video_clip_id(
    timeline: &TimelineSequence,
    value: &Value,
    field: &str,
) -> Result<Option<String>, AgentBridgeError> {
    match value {
        Value::Null => Ok(None),
        Value::String(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "'{field}' は空にできません（解除する場合は null を指定してください）"
                )));
            }
            ensure_video_clip_ja(timeline, trimmed, field, "ピント追従対象")?;
            Ok(Some(trimmed.to_string()))
        }
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "'{field}' は文字列または null で指定してください（受け取った値: {other}）"
        ))),
    }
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

fn opt_f64_ja(
    map: &Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<Option<f64>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(val) => match val.as_f64().filter(|n| n.is_finite()) {
            Some(n) => Ok(Some(n)),
            None => Err(AgentBridgeError::InvalidRequest(format!(
                "{context} の '{key}' は有限の数値で指定してください（受け取った値: {val}）"
            ))),
        },
    }
}

fn opt_array_ja<'a>(
    map: &'a Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<Option<&'a Vec<Value>>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(arr)) => Ok(Some(arr)),
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "{context} の '{key}' は配列で指定してください（受け取った値: {other}）"
        ))),
    }
}

fn parse_opt_vec3_ja(
    args: &Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<Option<[f64; 3]>, AgentBridgeError> {
    let Some(arr) = opt_array_ja(args, key, context)? else {
        return Ok(None);
    };
    if arr.len() != 3 {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{context} の '{key}' は [x, y, z] の 3 要素配列で指定してください（受け取った要素数: {}）",
            arr.len()
        )));
    }
    let mut out = [0.0f64; 3];
    for (idx, item) in arr.iter().enumerate() {
        let Some(num) = item.as_f64().filter(|n| n.is_finite()) else {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "{context} の '{key}[{idx}]' は有限の数値で指定してください（受け取った値: {item}）"
            )));
        };
        out[idx] = num;
    }
    Ok(Some(out))
}

fn parse_opt_vec3(
    args: &Map<String, Value>,
    key: &str,
) -> Result<Option<[f64; 3]>, AgentBridgeError> {
    parse_opt_vec3_ja(args, key, "指定項目")
}

fn validate_camera_separation_ja(
    position: [f64; 3],
    target: [f64; 3],
    pos_field: &str,
    target_field: &str,
) -> Result<(), AgentBridgeError> {
    let dx = target[0] - position[0];
    let dy = target[1] - position[1];
    let dz = target[2] - position[2];
    if (dx * dx + dy * dy + dz * dz).sqrt() <= 1e-6 {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "'{pos_field}' と '{target_field}' は同じ座標にできません"
        )));
    }
    Ok(())
}

fn parse_focus_mode_ja(raw: &str) -> Result<DepthFocusMode, AgentBridgeError> {
    match raw {
        "manual" => Ok(DepthFocusMode::Manual),
        "follow_target" => Ok(DepthFocusMode::FollowTarget),
        "follow_clip" => Ok(DepthFocusMode::FollowClip),
        other => Err(invalid_choice_ja(
            "dof_focus_mode",
            other,
            ALLOWED_FOCUS_MODES,
        )),
    }
}

fn parse_track_matte_mode_ja(raw: &str) -> Result<TrackMatteMode, AgentBridgeError> {
    match raw {
        "alpha" => Ok(TrackMatteMode::Alpha),
        "alpha_inverted" => Ok(TrackMatteMode::AlphaInverted),
        "luma" => Ok(TrackMatteMode::Luma),
        "luma_inverted" => Ok(TrackMatteMode::LumaInverted),
        other => Err(invalid_choice_ja("mode", other, ALLOWED_TRACK_MATTE_MODES)),
    }
}

fn parse_particle_kind_ja(raw: &str) -> Result<ParticleKind, AgentBridgeError> {
    match raw {
        "rain" => Ok(ParticleKind::Rain),
        "confetti" => Ok(ParticleKind::Confetti),
        other => Err(invalid_choice_ja("kind", other, ALLOWED_PARTICLE_KINDS)),
    }
}

fn parse_particle_depth_ja(raw: &str) -> Result<ParticleLayerDepth, AgentBridgeError> {
    match raw {
        "behind" => Ok(ParticleLayerDepth::Behind),
        "front" => Ok(ParticleLayerDepth::Front),
        other => Err(invalid_choice_ja("depth", other, ALLOWED_PARTICLE_DEPTHS)),
    }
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

fn parse_easing_ja(
    map: &Map<String, Value>,
    context: &str,
) -> Result<EasingKind, AgentBridgeError> {
    let Some(val) = map.get("easing") else {
        if map.contains_key("bezier") && !matches!(map.get("bezier"), Some(Value::Null)) {
            return parse_bezier_field_ja(map, context);
        }
        return Ok(EasingKind::Linear);
    };
    if val.is_null() {
        if map.contains_key("bezier") && !matches!(map.get("bezier"), Some(Value::Null)) {
            return parse_bezier_field_ja(map, context);
        }
        return Ok(EasingKind::Linear);
    }
    let Some(raw) = val.as_str() else {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{context} の 'easing' は文字列で指定してください"
        )));
    };
    if raw == "cubic_bezier" {
        return parse_bezier_field_ja(map, context);
    }
    if map.contains_key("bezier") {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{context} の 'bezier' は easing が 'cubic_bezier' のときのみ指定できます"
        )));
    }
    match raw {
        "linear" => Ok(EasingKind::Linear),
        "ease_in" => Ok(EasingKind::EaseIn),
        "ease_out" => Ok(EasingKind::EaseOut),
        "ease_in_out" => Ok(EasingKind::EaseInOut),
        "hold" => Ok(EasingKind::Hold),
        other => Err(invalid_choice_ja(
            &format!("{context}.easing"),
            other,
            ALLOWED_EASINGS,
        )),
    }
}

fn parse_bezier_field_ja(
    map: &Map<String, Value>,
    context: &str,
) -> Result<EasingKind, AgentBridgeError> {
    let Some(arr) = opt_array_ja(map, "bezier", context)? else {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{context} で easing='cubic_bezier' のときは 'bezier' に [x1, y1, x2, y2] を指定してください"
        )));
    };
    if arr.len() != 4 {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{context} の 'bezier' は [x1, y1, x2, y2] の 4 要素配列で指定してください"
        )));
    }
    let mut pts = [0.0f64; 4];
    for (idx, item) in arr.iter().enumerate() {
        let Some(v) = item.as_f64().filter(|n| n.is_finite()) else {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "{context} の 'bezier[{idx}]' は有限の数値で指定してください"
            )));
        };
        pts[idx] = v;
    }
    check_range_ja(&format!("{context}.bezier[0]"), pts[0], 0.0, 1.0, "")?;
    check_range_ja(
        &format!("{context}.bezier[1]"),
        pts[1],
        MIN_CUBIC_BEZIER_Y,
        MAX_CUBIC_BEZIER_Y,
        "",
    )?;
    check_range_ja(&format!("{context}.bezier[2]"), pts[2], 0.0, 1.0, "")?;
    check_range_ja(
        &format!("{context}.bezier[3]"),
        pts[3],
        MIN_CUBIC_BEZIER_Y,
        MAX_CUBIC_BEZIER_Y,
        "",
    )?;
    Ok(EasingKind::CubicBezier {
        x1: pts[0],
        y1: pts[1],
        x2: pts[2],
        y2: pts[3],
    })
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

fn parse_camera_keyframes(values: &[Value]) -> Result<Vec<DepthCameraKeyframe>, AgentBridgeError> {
    let mut out = Vec::with_capacity(values.len());
    let mut seen_times = BTreeSet::new();
    for (idx, item) in values.iter().enumerate() {
        let ctx = format!("camera_keyframes[{idx}]");
        let obj = item.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} はオブジェクトで指定してください"))
        })?;
        validate_object_keys_ja(
            &ctx,
            obj,
            &[
                "time_ms",
                "position",
                "target",
                "fov_y_deg",
                "roll_deg",
                "easing",
                "bezier",
            ],
        )?;
        let time_ms = opt_u32_ja(obj, "time_ms", &ctx)?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} には 'time_ms' が必須です"))
        })?;
        if !seen_times.insert(time_ms) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "camera_keyframes の時刻 {time_ms}ms が重複しています（各キーフレームの時刻は一意にしてください）"
            )));
        }
        let position = parse_opt_vec3_ja(obj, "position", &ctx)?.unwrap_or([0.0, 0.0, 5.0]);
        let target = parse_opt_vec3_ja(obj, "target", &ctx)?.unwrap_or([0.0, 0.0, 0.0]);
        validate_camera_separation_ja(
            position,
            target,
            &format!("{ctx}.position"),
            &format!("{ctx}.target"),
        )?;
        let fov_y_deg = opt_f64_ja(obj, "fov_y_deg", &ctx)?.unwrap_or(45.0);
        check_range_ja(
            &format!("{ctx}.fov_y_deg"),
            fov_y_deg,
            MIN_FOV_Y_DEG,
            MAX_FOV_Y_DEG,
            "度",
        )?;
        let roll_deg = opt_f64_ja(obj, "roll_deg", &ctx)?.unwrap_or(0.0);
        let easing = parse_easing_ja(obj, &ctx)?;
        out.push(DepthCameraKeyframe {
            time_ms,
            position,
            target,
            fov_y_deg,
            roll_deg,
            easing,
        });
    }
    Ok(out)
}

fn parse_focus_keyframes(
    timeline: &TimelineSequence,
    values: &[Value],
) -> Result<Vec<DepthFocusKeyframe>, AgentBridgeError> {
    let mut out = Vec::with_capacity(values.len());
    let mut seen_times = BTreeSet::new();
    for (idx, item) in values.iter().enumerate() {
        let ctx = format!("focus_keyframes[{idx}]");
        let obj = item.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} はオブジェクトで指定してください"))
        })?;
        validate_object_keys_ja(
            &ctx,
            obj,
            &[
                "time_ms",
                "focus_distance",
                "focus_range",
                "blur_radius",
                "focus_target_clip_id",
                "easing",
                "bezier",
            ],
        )?;
        let time_ms = opt_u32_ja(obj, "time_ms", &ctx)?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} には 'time_ms' が必須です"))
        })?;
        if !seen_times.insert(time_ms) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "focus_keyframes の時刻 {time_ms}ms が重複しています（各キーフレームの時刻は一意にしてください）"
            )));
        }
        let focus_distance = opt_f64_ja(obj, "focus_distance", &ctx)?.unwrap_or(5.0);
        check_range_ja(
            &format!("{ctx}.focus_distance"),
            focus_distance,
            MIN_FOCUS_DISTANCE,
            MAX_FOCUS_DISTANCE,
            "",
        )?;
        let focus_range = opt_f64_ja(obj, "focus_range", &ctx)?.unwrap_or(1.0);
        check_range_ja(
            &format!("{ctx}.focus_range"),
            focus_range,
            MIN_FOCUS_RANGE,
            MAX_FOCUS_RANGE,
            "",
        )?;
        let blur_radius = opt_f64_ja(obj, "blur_radius", &ctx)?.unwrap_or(6.0);
        check_range_ja(
            &format!("{ctx}.blur_radius"),
            blur_radius,
            MIN_BLUR_RADIUS,
            MAX_BLUR_RADIUS,
            "px",
        )?;
        let focus_target_clip_id = match obj.get("focus_target_clip_id") {
            None => None,
            Some(v) => {
                parse_nullable_video_clip_id(timeline, v, &format!("{ctx}.focus_target_clip_id"))?
            }
        };
        let easing = parse_easing_ja(obj, &ctx)?;
        out.push(DepthFocusKeyframe {
            time_ms,
            focus_distance,
            focus_range,
            blur_radius,
            focus_target_clip_id,
            easing,
        });
    }
    Ok(out)
}

fn validate_strict_hex_color_ja(field: &str, raw: &str) -> Result<(), AgentBridgeError> {
    let trimmed = raw.trim();
    let Some(digits) = trimmed.strip_prefix('#') else {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "'{field}'（'{raw}'）は '#' で始まる #RGB / #RRGGBB / #RRGGBBAA 形式で指定してください"
        )));
    };
    if !matches!(digits.len(), 3 | 6 | 8) || !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "'{field}'（'{raw}'）は #RGB / #RRGGBB / #RRGGBBAA 形式で指定してください"
        )));
    }
    Ok(())
}

fn parse_density_overrides(
    values: &[Value],
) -> Result<Vec<ParticleDensityOverride>, AgentBridgeError> {
    let mut out = Vec::with_capacity(values.len());
    for (idx, item) in values.iter().enumerate() {
        let ctx = format!("density_overrides[{idx}]");
        let obj = item.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} はオブジェクトで指定してください"))
        })?;
        validate_object_keys_ja(&ctx, obj, &["id", "start_ms", "end_ms", "density"])?;
        let id = required_non_empty_ja(obj, "id")?.to_string();
        let start_ms = opt_u32_ja(obj, "start_ms", &ctx)?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} には 'start_ms' が必須です"))
        })?;
        let end_ms = opt_u32_ja(obj, "end_ms", &ctx)?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} には 'end_ms' が必須です"))
        })?;
        let density = opt_u32_ja(obj, "density", &ctx)?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} には 'density' が必須です"))
        })?;
        if end_ms <= start_ms {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "{ctx} の終了時刻（{end_ms}ms）は開始時刻（{start_ms}ms）より後にしてください"
            )));
        }
        if density > MAX_PARTICLE_DENSITY {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "{ctx} の density（{density}）は 0〜{MAX_PARTICLE_DENSITY} の範囲で指定してください"
            )));
        }
        out.push(ParticleDensityOverride {
            id,
            start_ms,
            end_ms,
            density,
        });
    }
    Ok(out)
}
