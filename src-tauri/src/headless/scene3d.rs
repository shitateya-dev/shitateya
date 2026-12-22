//! 3D model composition & keyframed motion MCP tools:
//! `add_3d_layer`, `add_3d_timeline_clip`, and `update_3d_clip_motion`.

use serde_json::{Map, Value};
use shitateya_core::app::CoreError;
use shitateya_core::features::agent_bridge::domain::{
    format_missing_id_hint, format_out_of_range_hint, AgentBridgeError,
};
use shitateya_core::features::project::application::flows::LayerPatch;
use shitateya_core::features::project::domain::{
    BlendMode, Model3dLayerEnvironmentPreset, Model3dLayerSpec, ProjectError,
};
use shitateya_core::features::timeline::domain::{
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, EasingKind, Model3dCameraKeyframeSpec,
    Model3dClipMotionPatch, Model3dClipSpec, Model3dEnvironmentPreset,
    Model3dTransformKeyframeSpec, TimelineClip, TimelineError,
};

use super::args::{
    json_type_name, opt_array, opt_bool, opt_f64, opt_object, opt_str, opt_u32,
    project_bundle_response, required_str, required_u32, validate_f64_range, validate_object_keys,
};
use super::ShitateyaMcpExecutor;

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "add_3d_layer" => executor.tool_add_3d_layer(project_path, args),
        "add_3d_timeline_clip" => executor.tool_add_3d_timeline_clip(project_path, args),
        "update_3d_clip_motion" => executor.tool_update_3d_clip_motion(project_path, args),
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_add_3d_layer(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let name = required_str(args, "name")?.to_string();
        let asset_id = opt_str(args, "asset_id")?
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let explicit_source = opt_str(args, "source_path")?
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if asset_id.is_none() && explicit_source.is_none() {
            return Err(AgentBridgeError::InvalidRequest(
                "add_3d_layer requires either 'asset_id' or 'source_path' (.glb, .gltf, .obj, or .stl)"
                    .to_string(),
            ));
        }

        let mut spec = Model3dLayerSpec::default();
        if let Some(pos) = opt_vec3(args, "position")? {
            spec.position = pos;
        }
        if let Some(rot) = opt_vec3(args, "rotation_deg")? {
            spec.rotation_deg = rot;
        }
        if let Some(scale) = opt_scale_vec3(args, "scale")? {
            spec.scale = scale;
        }
        if let Some(cam) = opt_object(args, "camera")? {
            validate_object_keys(
                "parameter 'camera'",
                cam,
                &["fov_y_deg", "position", "roll_deg", "target"],
            )?;
            if let Some(pos) = opt_vec3(cam, "position")? {
                spec.camera_position = pos;
            }
            if let Some(target) = opt_vec3(cam, "target")? {
                spec.camera_target = target;
            }
            if let Some(fov) = opt_f64(cam, "fov_y_deg")? {
                validate_f64_range("camera.fov_y_deg", fov, 1.0, 175.0, Some("deg"))?;
                spec.camera_fov_y_deg = fov;
            }
            if let Some(roll) = opt_f64(cam, "roll_deg")? {
                spec.camera_roll_deg = roll;
            }
        }
        if let Some(lighting) = opt_object(args, "lighting")? {
            validate_object_keys(
                "parameter 'lighting'",
                lighting,
                &[
                    "ambient_intensity",
                    "environment_intensity",
                    "environment_preset",
                    "ground_shadow_enabled",
                    "ground_shadow_opacity",
                    "ground_shadow_softness",
                    "key_light_color_hex",
                    "key_light_direction",
                    "key_light_intensity",
                    "rim_light_intensity",
                ],
            )?;
            if let Some(ambient) = opt_f64(lighting, "ambient_intensity")? {
                validate_f64_range("lighting.ambient_intensity", ambient, 0.0, 10.0, None)?;
                spec.ambient_intensity = ambient;
            }
            if let Some(dir) = opt_vec3(lighting, "key_light_direction")? {
                spec.key_light_direction = dir;
            }
            if let Some(intensity) = opt_f64(lighting, "key_light_intensity")? {
                validate_f64_range("lighting.key_light_intensity", intensity, 0.0, 10.0, None)?;
                spec.key_light_intensity = intensity;
            }
            if let Some(color) = opt_str(lighting, "key_light_color_hex")? {
                spec.key_light_color_hex = color.to_string();
            }
            if let Some(env_key) = opt_str(lighting, "environment_preset")? {
                spec.environment_preset = parse_layer_environment_preset(env_key)?;
            }
            if let Some(env_intensity) = opt_f64(lighting, "environment_intensity")? {
                validate_f64_range(
                    "lighting.environment_intensity",
                    env_intensity,
                    0.0,
                    2.0,
                    None,
                )?;
                spec.environment_intensity = env_intensity;
            }
            if let Some(rim_intensity) = opt_f64(lighting, "rim_light_intensity")? {
                validate_f64_range(
                    "lighting.rim_light_intensity",
                    rim_intensity,
                    0.0,
                    2.0,
                    None,
                )?;
                spec.rim_light_intensity = rim_intensity;
            }
            if let Some(gs_enabled) = opt_bool(lighting, "ground_shadow_enabled")? {
                spec.ground_shadow_enabled = gs_enabled;
            }
            if let Some(gs_opacity) = opt_f64(lighting, "ground_shadow_opacity")? {
                validate_f64_range("lighting.ground_shadow_opacity", gs_opacity, 0.0, 1.0, None)?;
                spec.ground_shadow_opacity = gs_opacity;
            }
            if let Some(gs_softness) = opt_f64(lighting, "ground_shadow_softness")? {
                validate_f64_range(
                    "lighting.ground_shadow_softness",
                    gs_softness,
                    0.0,
                    1.0,
                    None,
                )?;
                spec.ground_shadow_softness = gs_softness;
            }
        }
        if let Some(material) = opt_object(args, "material")? {
            validate_object_keys(
                "parameter 'material'",
                material,
                &["base_color_hex", "metallic", "roughness"],
            )?;
            if let Some(color) = opt_str(material, "base_color_hex")? {
                spec.base_color_hex = color.to_string();
            }
            if let Some(metallic) = opt_f64(material, "metallic")? {
                validate_f64_range("material.metallic", metallic, 0.0, 1.0, None)?;
                spec.metallic = metallic;
            }
            if let Some(roughness) = opt_f64(material, "roughness")? {
                validate_f64_range("material.roughness", roughness, 0.0, 1.0, None)?;
                spec.roughness = roughness;
            }
        }
        if let Some(ss) = opt_u32(args, "supersample")? {
            spec.supersample = parse_supersample(ss)?;
        }

        let opacity = opt_f64(args, "opacity")?;
        if let Some(op) = opacity {
            validate_f64_range("opacity", op, 0.0, 1.0, None)?;
        }
        let blend_mode = match opt_str(args, "blend_mode")? {
            Some(key) => Some(parse_photo_blend_mode(key)?),
            None => None,
        };

        spec.validate().map_err(map_project_spec_error)?;

        let project_id = self.ensure_loaded(project_path)?;
        let source_path =
            self.resolve_model3d_source_path(&project_id, asset_id, explicit_source)?;

        let updated = self
            .app
            .add_model3d_layer(&project_id, name, source_path, spec, &self.source)
            .map_err(|err| map_core_invalid_or(self, &project_id, err))?;
        let added_layer_id = updated
            .document
            .layers
            .last()
            .map(|layer| layer.id.clone())
            .unwrap_or_default();

        if opacity.is_some() || blend_mode.is_some() {
            let patch = LayerPatch {
                name: None,
                visible: None,
                opacity,
                blend_mode,
                adjustment: None,
                locked: None,
            };
            self.app
                .update_layer(&project_id, &added_layer_id, patch, &self.source)
                .map_err(|err| map_core_invalid_or(self, &project_id, err))?;
        }

        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("added_layer_id".to_string(), Value::String(added_layer_id));
        }
        Ok(resp)
    }

    fn tool_add_3d_timeline_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clip_id = required_str(args, "id")?.to_string();
        let name = required_str(args, "name")?.to_string();
        let duration_ms = required_u32(args, "duration_ms")?;
        if duration_ms == 0 {
            return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
                "duration_ms",
                0.0,
                1.0,
                f64::from(u32::MAX),
                Some("ms"),
            )));
        }
        let start_ms = opt_u32(args, "start_ms")?.unwrap_or(0);
        let track_id = opt_str(args, "track_id")?.unwrap_or("v2").to_string();
        let placement_mode = match opt_str(args, "placement_mode")? {
            Some(key) => parse_placement_mode(key)?,
            None => ClipPlacementMode::Overlay,
        };
        let asset_id = opt_str(args, "asset_id")?
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let explicit_source = opt_str(args, "source_path")?
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if asset_id.is_none() && explicit_source.is_none() {
            return Err(AgentBridgeError::InvalidRequest(
                "add_3d_timeline_clip requires either 'asset_id' or 'source_path' (.glb, .gltf, .obj, or .stl)"
                    .to_string(),
            ));
        }

        let patch = parse_model3d_motion_patch(args)?;
        let spec = patch
            .apply_to(&Model3dClipSpec::default(), duration_ms)
            .map_err(map_timeline_spec_error)?;

        let project_id = self.ensure_loaded(project_path)?;
        let source_path =
            self.resolve_model3d_source_path(&project_id, asset_id, explicit_source)?;

        let clip = TimelineClip {
            id: clip_id.clone(),
            name,
            source_path,
            start_ms,
            duration_ms,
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
            muted: true,
            fit_mode: None,
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
        };

        self.app
            .add_model3d_timeline_clip(
                &project_id,
                &track_id,
                clip,
                placement_mode,
                spec,
                &self.source,
            )
            .map_err(|err| map_core_invalid_or(self, &project_id, err))?;

        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("added_clip_id".to_string(), Value::String(clip_id));
        }
        Ok(resp)
    }

    fn tool_update_3d_clip_motion(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let clip_id = required_str(args, "clip_id")?.to_string();
        let patch = parse_model3d_motion_patch(args)?;

        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .update_clip_model3d_motion(&project_id, &clip_id, patch, &self.source)
            .map_err(|err| map_core_invalid_or(self, &project_id, err))?;

        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("updated_clip_id".to_string(), Value::String(clip_id));
        }
        Ok(resp)
    }

    fn resolve_model3d_source_path(
        &self,
        project_id: &str,
        asset_id: Option<&str>,
        explicit_source: Option<&str>,
    ) -> Result<String, AgentBridgeError> {
        if let Some(aid) = asset_id {
            let snap = self
                .app
                .get_project(project_id)
                .map_err(|err| self.map_core_error(project_id, err))?;
            if let Some(asset) = snap.document.media_pool.iter().find(|a| a.id == aid) {
                return Ok(asset.path.clone());
            }
            let ids: Vec<String> = snap
                .document
                .media_pool
                .iter()
                .map(|a| a.id.clone())
                .collect();
            return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "メディア素材",
                aid,
                &ids,
                3,
            )));
        }
        Ok(explicit_source.unwrap_or_default().to_string())
    }
}

fn parse_model3d_motion_patch(
    args: &Map<String, Value>,
) -> Result<Model3dClipMotionPatch, AgentBridgeError> {
    let mut patch = Model3dClipMotionPatch {
        position: opt_vec3(args, "position")?,
        rotation_deg: opt_vec3(args, "rotation_deg")?,
        scale: opt_scale_vec3(args, "scale")?,
        rotation_start_deg: opt_vec3(args, "rotation_start_deg")?,
        rotation_end_deg: opt_vec3(args, "rotation_end_deg")?,
        yaw_start_deg: opt_f64(args, "yaw_start_deg")?,
        yaw_end_deg: opt_f64(args, "yaw_end_deg")?,
        add_yaw_deg: opt_f64(args, "add_yaw_deg")?,
        stop_facing_front: opt_bool(args, "stop_facing_front")?,
        scale_start: opt_scale_vec3(args, "scale_start")?,
        scale_end: opt_scale_vec3(args, "scale_end")?,
        easing: match opt_str(args, "easing")? {
            Some(key) => Some(parse_easing(key)?),
            None => None,
        },
        supersample: match opt_u32(args, "supersample")? {
            Some(ss) => Some(parse_supersample(ss)?),
            None => None,
        },
        dof_enabled: opt_bool(args, "dof_enabled")?,
        dof_focus_distance: match opt_f64(args, "dof_focus_distance")? {
            Some(v) => {
                validate_f64_range("dof_focus_distance", v, 0.1, 500.0, None)?;
                Some(v)
            }
            None => None,
        },
        dof_focus_range: match opt_f64(args, "dof_focus_range")? {
            Some(v) => {
                validate_f64_range("dof_focus_range", v, 0.05, 200.0, None)?;
                Some(v)
            }
            None => None,
        },
        dof_blur_radius: match opt_f64(args, "dof_blur_radius")? {
            Some(v) => {
                validate_f64_range("dof_blur_radius", v, 0.0, 24.0, Some("px"))?;
                Some(v)
            }
            None => None,
        },
        dof_auto_focus_subject: opt_bool(args, "dof_auto_focus_subject")?,
        ..Model3dClipMotionPatch::default()
    };

    if let Some(extra_turns) = opt_f64(args, "extra_turns")? {
        let added = extra_turns * 360.0;
        patch.add_yaw_deg = Some(patch.add_yaw_deg.unwrap_or(0.0) + added);
    }

    if let Some(cam) = opt_object(args, "camera")? {
        validate_object_keys(
            "parameter 'camera'",
            cam,
            &[
                "end_fov_y_deg",
                "end_position",
                "end_target",
                "fov_y_deg",
                "position",
                "roll_deg",
                "target",
            ],
        )?;
        patch.camera_position = opt_vec3(cam, "position")?;
        patch.camera_end_position = opt_vec3(cam, "end_position")?;
        patch.camera_target = opt_vec3(cam, "target")?;
        patch.camera_end_target = opt_vec3(cam, "end_target")?;
        if let Some(fov) = opt_f64(cam, "fov_y_deg")? {
            validate_f64_range("camera.fov_y_deg", fov, 1.0, 175.0, Some("deg"))?;
            patch.camera_fov_y_deg = Some(fov);
        }
        if let Some(end_fov) = opt_f64(cam, "end_fov_y_deg")? {
            validate_f64_range("camera.end_fov_y_deg", end_fov, 1.0, 175.0, Some("deg"))?;
            patch.camera_end_fov_y_deg = Some(end_fov);
        }
        patch.camera_roll_deg = opt_f64(cam, "roll_deg")?;
    }

    if let Some(dof) = opt_object(args, "dof")? {
        validate_object_keys(
            "parameter 'dof'",
            dof,
            &[
                "auto_focus_subject",
                "blur_radius",
                "enabled",
                "focus_distance",
                "focus_range",
            ],
        )?;
        if let Some(enabled) = opt_bool(dof, "enabled")? {
            patch.dof_enabled = Some(enabled);
        }
        if let Some(focus_dist) = opt_f64(dof, "focus_distance")? {
            validate_f64_range("dof.focus_distance", focus_dist, 0.1, 500.0, None)?;
            patch.dof_focus_distance = Some(focus_dist);
        }
        if let Some(focus_range) = opt_f64(dof, "focus_range")? {
            validate_f64_range("dof.focus_range", focus_range, 0.05, 200.0, None)?;
            patch.dof_focus_range = Some(focus_range);
        }
        if let Some(blur_radius) = opt_f64(dof, "blur_radius")? {
            validate_f64_range("dof.blur_radius", blur_radius, 0.0, 24.0, Some("px"))?;
            patch.dof_blur_radius = Some(blur_radius);
        }
        if let Some(auto_focus) = opt_bool(dof, "auto_focus_subject")? {
            patch.dof_auto_focus_subject = Some(auto_focus);
        }
    }

    if let Some(lighting) = opt_object(args, "lighting")? {
        validate_object_keys(
            "parameter 'lighting'",
            lighting,
            &[
                "ambient_intensity",
                "environment_intensity",
                "environment_preset",
                "ground_shadow_enabled",
                "ground_shadow_opacity",
                "ground_shadow_softness",
                "key_light_color_hex",
                "key_light_direction",
                "key_light_intensity",
                "rim_light_intensity",
            ],
        )?;
        if let Some(ambient) = opt_f64(lighting, "ambient_intensity")? {
            validate_f64_range("lighting.ambient_intensity", ambient, 0.0, 10.0, None)?;
            patch.ambient_intensity = Some(ambient);
        }
        patch.key_light_direction = opt_vec3(lighting, "key_light_direction")?;
        if let Some(intensity) = opt_f64(lighting, "key_light_intensity")? {
            validate_f64_range("lighting.key_light_intensity", intensity, 0.0, 10.0, None)?;
            patch.key_light_intensity = Some(intensity);
        }
        patch.key_light_color_hex = opt_str(lighting, "key_light_color_hex")?.map(str::to_string);
        if let Some(env_key) = opt_str(lighting, "environment_preset")? {
            patch.environment_preset = Some(parse_timeline_environment_preset(env_key)?);
        }
        if let Some(env_intensity) = opt_f64(lighting, "environment_intensity")? {
            validate_f64_range(
                "lighting.environment_intensity",
                env_intensity,
                0.0,
                2.0,
                None,
            )?;
            patch.environment_intensity = Some(env_intensity);
        }
        if let Some(rim_intensity) = opt_f64(lighting, "rim_light_intensity")? {
            validate_f64_range(
                "lighting.rim_light_intensity",
                rim_intensity,
                0.0,
                2.0,
                None,
            )?;
            patch.rim_light_intensity = Some(rim_intensity);
        }
        patch.ground_shadow_enabled = opt_bool(lighting, "ground_shadow_enabled")?;
        if let Some(gs_opacity) = opt_f64(lighting, "ground_shadow_opacity")? {
            validate_f64_range("lighting.ground_shadow_opacity", gs_opacity, 0.0, 1.0, None)?;
            patch.ground_shadow_opacity = Some(gs_opacity);
        }
        if let Some(gs_softness) = opt_f64(lighting, "ground_shadow_softness")? {
            validate_f64_range(
                "lighting.ground_shadow_softness",
                gs_softness,
                0.0,
                1.0,
                None,
            )?;
            patch.ground_shadow_softness = Some(gs_softness);
        }
    }

    if let Some(material) = opt_object(args, "material")? {
        validate_object_keys(
            "parameter 'material'",
            material,
            &["base_color_hex", "metallic", "roughness"],
        )?;
        patch.base_color_hex = opt_str(material, "base_color_hex")?.map(str::to_string);
        if let Some(metallic) = opt_f64(material, "metallic")? {
            validate_f64_range("material.metallic", metallic, 0.0, 1.0, None)?;
            patch.metallic = Some(metallic);
        }
        if let Some(roughness) = opt_f64(material, "roughness")? {
            validate_f64_range("material.roughness", roughness, 0.0, 1.0, None)?;
            patch.roughness = Some(roughness);
        }
    }

    if let Some(raw_kfs) = opt_array(args, "transform_keyframes")? {
        let mut parsed = Vec::with_capacity(raw_kfs.len());
        for (idx, item) in raw_kfs.iter().enumerate() {
            let obj = item.as_object().ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!(
                    "transform_keyframes[{idx}] must be an object, got {}",
                    json_type_name(item)
                ))
            })?;
            validate_object_keys(
                &format!("transform_keyframes[{idx}]"),
                obj,
                &["easing", "position", "rotation_deg", "scale", "time_ms"],
            )?;
            let time_ms = required_u32(obj, "time_ms")?;
            let position = opt_vec3(obj, "position")?.unwrap_or([0.0, 0.0, 0.0]);
            let rotation_deg = opt_vec3(obj, "rotation_deg")?.unwrap_or([0.0, 0.0, 0.0]);
            let scale = opt_scale_vec3(obj, "scale")?.unwrap_or([1.0, 1.0, 1.0]);
            let easing = match opt_str(obj, "easing")? {
                Some(key) => parse_easing(key)?,
                None => EasingKind::Linear,
            };
            parsed.push(Model3dTransformKeyframeSpec {
                time_ms,
                position,
                rotation_deg,
                scale,
                easing,
            });
        }
        patch.transform_keyframes = Some(parsed);
    }

    if let Some(raw_kfs) = opt_array(args, "camera_keyframes")? {
        let mut parsed = Vec::with_capacity(raw_kfs.len());
        for (idx, item) in raw_kfs.iter().enumerate() {
            let obj = item.as_object().ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!(
                    "camera_keyframes[{idx}] must be an object, got {}",
                    json_type_name(item)
                ))
            })?;
            validate_object_keys(
                &format!("camera_keyframes[{idx}]"),
                obj,
                &[
                    "easing",
                    "fov_y_deg",
                    "hold",
                    "position",
                    "roll_deg",
                    "target",
                    "time_ms",
                ],
            )?;
            let time_ms = required_u32(obj, "time_ms")?;
            let position = opt_vec3(obj, "position")?.unwrap_or([0.0, 0.6, 5.0]);
            let target = opt_vec3(obj, "target")?.unwrap_or([0.0, 0.0, 0.0]);
            let fov_y_deg = opt_f64(obj, "fov_y_deg")?.unwrap_or(45.0);
            validate_f64_range(
                "camera_keyframes.fov_y_deg",
                fov_y_deg,
                1.0,
                175.0,
                Some("deg"),
            )?;
            let roll_deg = opt_f64(obj, "roll_deg")?.unwrap_or(0.0);
            let easing = match opt_str(obj, "easing")? {
                Some(key) => parse_easing(key)?,
                None => EasingKind::Linear,
            };
            let hold = opt_bool(obj, "hold")?.unwrap_or(false);
            parsed.push(Model3dCameraKeyframeSpec {
                time_ms,
                position,
                target,
                fov_y_deg,
                roll_deg,
                easing,
                hold,
            });
        }
        patch.camera_keyframes = Some(parsed);
    }

    Ok(patch)
}

fn opt_vec3(map: &Map<String, Value>, key: &str) -> Result<Option<[f64; 3]>, AgentBridgeError> {
    let Some(val) = map.get(key) else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    let arr = val.as_array().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "parameter '{key}' must be a 3-element number array [x, y, z], got {} {val}",
            json_type_name(val)
        ))
    })?;
    if arr.len() != 3 {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "parameter '{key}' must have exactly 3 numbers [x, y, z], got {} elements",
            arr.len()
        )));
    }
    let mut out = [0.0; 3];
    for (idx, item) in arr.iter().enumerate() {
        let Some(num) = item.as_f64().filter(|v| v.is_finite()) else {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "parameter '{key}[{idx}]' must be a finite number, got {} {item}",
                json_type_name(item)
            )));
        };
        out[idx] = num;
    }
    Ok(Some(out))
}

fn opt_scale_vec3(
    map: &Map<String, Value>,
    key: &str,
) -> Result<Option<[f64; 3]>, AgentBridgeError> {
    let Some(val) = map.get(key) else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    if let Some(uniform) = val.as_f64().filter(|v| v.is_finite()) {
        if uniform <= 0.0 || uniform > 1_000.0 {
            return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
                key, uniform, 0.001, 1_000.0, None,
            )));
        }
        return Ok(Some([uniform, uniform, uniform]));
    }
    let Some(vec) = opt_vec3(map, key)? else {
        return Ok(None);
    };
    for (idx, &v) in vec.iter().enumerate() {
        if v <= 0.0 || v > 1_000.0 {
            return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
                &format!("{key}[{idx}]"),
                v,
                0.001,
                1_000.0,
                None,
            )));
        }
    }
    Ok(Some(vec))
}

fn parse_layer_environment_preset(
    key: &str,
) -> Result<Model3dLayerEnvironmentPreset, AgentBridgeError> {
    Model3dLayerEnvironmentPreset::from_str_key(key).ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "Invalid lighting.environment_preset '{key}' (expected one of: none, studio_softbox, warm_sunset, cyber_neon, natural_daylight)"
        ))
    })
}

fn parse_timeline_environment_preset(
    key: &str,
) -> Result<Model3dEnvironmentPreset, AgentBridgeError> {
    Model3dEnvironmentPreset::from_str_key(key).ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!(
            "Invalid lighting.environment_preset '{key}' (expected one of: none, studio_softbox, warm_sunset, cyber_neon, natural_daylight)"
        ))
    })
}

fn parse_supersample(val: u32) -> Result<u8, AgentBridgeError> {
    match val {
        1 => Ok(1),
        2 => Ok(2),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "parameter 'supersample' must be 1 or 2 (got {other})"
        ))),
    }
}

fn parse_easing(key: &str) -> Result<EasingKind, AgentBridgeError> {
    match key {
        "linear" => Ok(EasingKind::Linear),
        "ease_in" => Ok(EasingKind::EaseIn),
        "ease_out" => Ok(EasingKind::EaseOut),
        "ease_in_out" => Ok(EasingKind::EaseInOut),
        "hold" => Ok(EasingKind::Hold),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid easing '{other}' (expected one of: linear, ease_in, ease_out, ease_in_out, hold)"
        ))),
    }
}

fn parse_placement_mode(key: &str) -> Result<ClipPlacementMode, AgentBridgeError> {
    match key {
        "append" => Ok(ClipPlacementMode::Append),
        "overlay" => Ok(ClipPlacementMode::Overlay),
        "exact" => Ok(ClipPlacementMode::Exact),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid placement_mode '{other}' (expected one of: append, overlay, exact)"
        ))),
    }
}

fn parse_photo_blend_mode(key: &str) -> Result<BlendMode, AgentBridgeError> {
    match key.trim().to_ascii_lowercase().as_str() {
        "normal" => Ok(BlendMode::Normal),
        "multiply" => Ok(BlendMode::Multiply),
        "screen" => Ok(BlendMode::Screen),
        "overlay" => Ok(BlendMode::Overlay),
        "darken" => Ok(BlendMode::Darken),
        "lighten" => Ok(BlendMode::Lighten),
        "soft_light" => Ok(BlendMode::SoftLight),
        "hard_light" => Ok(BlendMode::HardLight),
        "color_dodge" => Ok(BlendMode::ColorDodge),
        "color_burn" => Ok(BlendMode::ColorBurn),
        "linear_dodge" | "add" => Ok(BlendMode::LinearDodge),
        "linear_burn" => Ok(BlendMode::LinearBurn),
        "difference" => Ok(BlendMode::Difference),
        "exclusion" => Ok(BlendMode::Exclusion),
        "hue" => Ok(BlendMode::Hue),
        "saturation" => Ok(BlendMode::Saturation),
        "color" => Ok(BlendMode::Color),
        "luminosity" => Ok(BlendMode::Luminosity),
        other => Err(AgentBridgeError::InvalidRequest(format!(
            "Invalid blend_mode '{other}'"
        ))),
    }
}

fn map_project_spec_error(err: ProjectError) -> AgentBridgeError {
    match err {
        ProjectError::InvalidSpec(msg) => AgentBridgeError::InvalidRequest(msg),
        other => AgentBridgeError::SyncFailure(other.to_string()),
    }
}

fn map_timeline_spec_error(err: TimelineError) -> AgentBridgeError {
    match err {
        TimelineError::InvalidSpec(msg) => AgentBridgeError::InvalidRequest(msg),
        other => AgentBridgeError::SyncFailure(other.to_string()),
    }
}

fn map_core_invalid_or(
    executor: &ShitateyaMcpExecutor<'_>,
    project_id: &str,
    err: CoreError,
) -> AgentBridgeError {
    match err {
        CoreError::Project(ProjectError::InvalidSpec(msg))
        | CoreError::Timeline(TimelineError::InvalidSpec(msg)) => {
            AgentBridgeError::InvalidRequest(msg)
        }
        other => executor.map_core_error(project_id, other),
    }
}
