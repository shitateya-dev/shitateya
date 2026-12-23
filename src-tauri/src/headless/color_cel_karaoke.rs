//! Headless CLI / MCP studio parity tools (Issue #706):
//! - DaVinci-style advanced color grading (`ClipAdvancedColorSpec`):
//!   `get_clip_advanced_color`, `set_clip_advanced_color`
//! - CLIP STUDIO EX / Toei XDTS cel timesheet (`CelTimesheetSpec`):
//!   `get_cel_timesheet`, `set_cel_timesheet`
//! - Broadcast / karaoke sweep subtitles (`KaraokeSubtitleSpec`):
//!   `set_subtitle_karaoke`
//! - Multi-aspect video auto-reframe (`aspect_reframe`):
//!   `apply_aspect_reframe`

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Map, Value};
use shitateya_core::app::CoreError;
use shitateya_core::features::agent_bridge::domain::{
    format_missing_id_hint, suggest_candidates, AgentBridgeError,
};
use shitateya_core::features::timeline::domain::advanced_color::{
    MAX_BLOOM_RADIUS, MAX_COLOR_PIPELINE_NODES, MAX_HALATION_HUE_SHIFT, MAX_HALATION_SPREAD,
    MAX_HALATION_THRESHOLD, MAX_HSL_GRADE_EXPOSURE, MAX_HSL_GRADE_HUE_SHIFT_DEG,
    MAX_HSL_HUE_SOFTNESS_DEG, MAX_HSL_HUE_WIDTH_DEG, MAX_POWER_WINDOW_FEATHER,
    MAX_POWER_WINDOW_RADIUS, MAX_SHADOW_FADE, MIN_BLOOM_RADIUS, MIN_HALATION_HUE_SHIFT,
    MIN_HALATION_SPREAD, MIN_HALATION_THRESHOLD, MIN_HSL_GRADE_EXPOSURE,
    MIN_HSL_GRADE_HUE_SHIFT_DEG, MIN_HSL_HUE_SOFTNESS_DEG, MIN_HSL_HUE_WIDTH_DEG,
    MIN_POWER_WINDOW_FEATHER, MIN_POWER_WINDOW_RADIUS,
};
use shitateya_core::features::timeline::domain::cel_timesheet::{
    cel_timesheet_to_xdts_text, xdts_text_to_cel_timesheet, CelExposureRun, CelSheetLayer,
    CelTimesheetSpec, MAX_XDTS_DURATION,
};
use shitateya_core::features::timeline::domain::visibility::is_visual_track_renderable;
use shitateya_core::features::timeline::domain::{
    build_reframed_sequence_for_variant, builtin_studio_lut_by_id, is_model3d_path,
    normalize_even_video_dimension, ClipAdvancedColorSpec, ClipFitMode, ClipLutSpec,
    ColorCurvePoint, ColorCurvesSpec, ColorNodeGraphSpec, ColorNodeKind, ColorNodeTopology,
    ColorPipelineNode, FilmGrainSize, FilmLookSpec, HslQualifierGrade, HslQualifierSpec,
    KaraokeMode, KaraokeSubtitleSpec, PowerWindowGrade, PowerWindowShape, PowerWindowSpec,
    SerialCustomGradeDelta, TimelineError, TimelineSequence, TrackKind, VideoAspectReframeMode,
    VideoVariantTargetSpec, BLUR_FILL_TRACK_ID,
};

use super::args::project_bundle_response;
use super::ShitateyaMcpExecutor;

const ADVANCED_COLOR_CLEAR_KEYS: &[&str] = &[
    "clear_film_look",
    "clear_node_graph",
    "clear_hsl_qualifier",
    "clear_color_curves",
    "clear_power_window",
    "clear_lut",
];

const ADVANCED_COLOR_OBJECT_KEYS: &[&str] = &[
    "film_look",
    "node_graph",
    "hsl_qualifier",
    "color_curves",
    "power_window",
    "lut",
];

const FILM_LOOK_KEYS: &[&str] = &[
    "enabled",
    "preset_id",
    "halation_strength",
    "halation_threshold",
    "halation_spread",
    "halation_hue_shift",
    "bloom_strength",
    "bloom_radius",
    "grain_amount",
    "grain_size",
    "warmth",
    "shadow_fade",
    "vignette",
    "split_tone",
    "monochrome",
];

const NODE_GRAPH_KEYS: &[&str] = &[
    "version",
    "topology",
    "nodes",
    "selected_node_id",
    "active_template_id",
];

const NODE_KEYS: &[&str] = &[
    "id",
    "kind",
    "label",
    "bypassed",
    "removable",
    "grade_delta",
    "role_hint",
];

const GRADE_DELTA_KEYS: &[&str] = &["exposure", "contrast", "saturation", "temperature", "tint"];

const HSL_QUALIFIER_KEYS: &[&str] = &[
    "enabled",
    "hue_center_deg",
    "hue_width_deg",
    "hue_softness_deg",
    "sat_min",
    "sat_max",
    "sat_softness",
    "lum_min",
    "lum_max",
    "lum_softness",
    "invert",
    "show_matte_overlay",
    "grade",
];

const HSL_GRADE_KEYS: &[&str] = &["hue_shift_deg", "saturation", "exposure", "temperature"];

const COLOR_CURVES_KEYS: &[&str] = &[
    "enabled",
    "preset_id",
    "hue_vs_hue",
    "hue_vs_sat",
    "hue_vs_lum",
    "lum_vs_sat",
];

const POWER_WINDOW_KEYS: &[&str] = &[
    "enabled",
    "shape",
    "center_x",
    "center_y",
    "radius_x",
    "radius_y",
    "rotation_deg",
    "feather",
    "invert",
    "show_mask_overlay",
    "grade",
];

const POWER_WINDOW_GRADE_KEYS: &[&str] = &["exposure", "contrast", "saturation", "temperature"];

const LUT_KEYS: &[&str] = &["selected_lut_id", "intensity", "bypassed"];

const KARAOKE_KEYS: &[&str] = &[
    "preset_id",
    "karaoke_mode",
    "active_highlight_color",
    "active_pill_color",
    "active_pill_opacity",
    "active_scale",
    "active_glow_color",
    "passed_color",
    "unreached_opacity",
    "font_weight",
    "letter_spacing_em",
    "box_border_color",
    "box_border_radius_px",
    "custom_token_weights",
];

const ALLOWED_GRAIN_SIZES: &[&str] = &["35mm", "16mm", "8mm"];
const ALLOWED_TOPOLOGIES: &[&str] = &["serial", "parallel"];
const ALLOWED_NODE_KINDS: &[&str] = &[
    "primary",
    "hsl_qualifier",
    "power_window",
    "lut_film",
    "serial_custom",
];
const ALLOWED_PW_SHAPES: &[&str] = &["oval", "rectangle", "linear"];
const ALLOWED_KARAOKE_SCOPES: &[&str] = &["cue", "default"];
const ALLOWED_KARAOKE_MODES: &[&str] = &["off", "word", "char", "sweep"];
const ALLOWED_REFRAME_PRESETS: &[&str] = &["16:9", "9:16", "1:1", "4:5", "custom"];
const ALLOWED_REFRAME_MODES: &[&str] = &["cover_crop", "blur_fill", "contain_letterbox"];

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "get_clip_advanced_color" => executor.tool_get_clip_advanced_color(project_path, args),
        "set_clip_advanced_color" => executor.tool_set_clip_advanced_color(project_path, args),
        "get_cel_timesheet" => executor.tool_get_cel_timesheet(project_path, args),
        "set_cel_timesheet" => executor.tool_set_cel_timesheet(project_path, args),
        "set_subtitle_karaoke" => executor.tool_set_subtitle_karaoke(project_path, args),
        "apply_aspect_reframe" => executor.tool_apply_aspect_reframe(project_path, args),
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_get_clip_advanced_color(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_cck_core_error(&project_id, self, err, "高度な色調補正の取得"))?;

        if let Some(clip_id) = opt_non_empty_ja(args, "clip_id", "get_clip_advanced_color")? {
            require_video_clip_ja(&timeline, &clip_id, "高度な色調補正の取得")?;
            let spec = timeline.clip_advanced_color(&clip_id).cloned();
            let has_active_effect = spec.as_ref().is_some_and(ClipAdvancedColorSpec::is_active);
            let has_animated_grain = spec
                .as_ref()
                .is_some_and(ClipAdvancedColorSpec::has_animated_grain);
            let (lut_exists, lut_title) = resolve_lut_status(&timeline, spec.as_ref());

            return Ok(json!({
                "project_path": project_path,
                "project_id": project_id,
                "clip_id": clip_id,
                "advanced_color": spec,
                "has_active_effect": has_active_effect,
                "has_animated_grain": has_animated_grain,
                "lut_exists": lut_exists,
                "lut_title": lut_title,
            }));
        }

        let video_clip_ids = collect_video_clip_ids(&timeline);
        let active_clip_ids: Vec<&str> = timeline
            .clip_advanced_color
            .iter()
            .filter(|(_, spec)| spec.is_active())
            .map(|(id, _)| id.as_str())
            .collect();

        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "video_clip_ids": video_clip_ids,
            "clip_advanced_color": timeline.clip_advanced_color,
            "active_clip_ids": active_clip_ids,
        }))
    }

    fn tool_set_clip_advanced_color(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_cck_core_error(&project_id, self, err, "高度な色調補正の設定"))?;
        let clip_id = required_non_empty_ja(args, "clip_id")?;
        require_video_clip_ja(&timeline, clip_id, "高度な色調補正の設定")?;

        let existing = timeline.clip_advanced_color(clip_id);
        let clear_all = opt_bool_ja(args, "clear", "set_clip_advanced_color")?.unwrap_or(false);
        if clear_all {
            let mut disallowed = Vec::with_capacity(
                ADVANCED_COLOR_CLEAR_KEYS.len() + ADVANCED_COLOR_OBJECT_KEYS.len(),
            );
            disallowed.extend_from_slice(ADVANCED_COLOR_CLEAR_KEYS);
            disallowed.extend_from_slice(ADVANCED_COLOR_OBJECT_KEYS);
            reject_conflicting_args_ja(args, &disallowed, "clear=true")?;

            if existing.is_none() {
                let snapshot = self.app.get_project(&project_id).map_err(|err| {
                    map_cck_core_error(&project_id, self, err, "高度な色調補正の解除")
                })?;
                return Ok(with_advanced_color_fields(
                    project_bundle_response(project_path, &snapshot, &timeline),
                    clip_id,
                    None,
                    false,
                    &timeline,
                ));
            }
            self.app
                .set_clip_advanced_color(&project_id, clip_id, None, &self.source)
                .map_err(|err| {
                    map_cck_core_error(&project_id, self, err, "高度な色調補正の解除")
                })?;
            let (snapshot, updated, saved_path) =
                self.persist_session(project_path, &project_id)?;
            return Ok(with_advanced_color_fields(
                project_bundle_response(&saved_path, &snapshot, &updated),
                clip_id,
                None,
                true,
                &updated,
            ));
        }

        let clear_film =
            opt_bool_ja(args, "clear_film_look", "set_clip_advanced_color")?.unwrap_or(false);
        let clear_node =
            opt_bool_ja(args, "clear_node_graph", "set_clip_advanced_color")?.unwrap_or(false);
        let clear_hsl =
            opt_bool_ja(args, "clear_hsl_qualifier", "set_clip_advanced_color")?.unwrap_or(false);
        let clear_curves =
            opt_bool_ja(args, "clear_color_curves", "set_clip_advanced_color")?.unwrap_or(false);
        let clear_pw =
            opt_bool_ja(args, "clear_power_window", "set_clip_advanced_color")?.unwrap_or(false);
        let clear_lut = opt_bool_ja(args, "clear_lut", "set_clip_advanced_color")?.unwrap_or(false);

        if clear_film {
            reject_conflicting_args_ja(args, &["film_look"], "clear_film_look=true")?;
        }
        if clear_node {
            reject_conflicting_args_ja(args, &["node_graph"], "clear_node_graph=true")?;
        }
        if clear_hsl {
            reject_conflicting_args_ja(args, &["hsl_qualifier"], "clear_hsl_qualifier=true")?;
        }
        if clear_curves {
            reject_conflicting_args_ja(args, &["color_curves"], "clear_color_curves=true")?;
        }
        if clear_pw {
            reject_conflicting_args_ja(args, &["power_window"], "clear_power_window=true")?;
        }
        if clear_lut {
            reject_conflicting_args_ja(args, &["lut"], "clear_lut=true")?;
        }

        let film_obj = opt_object_ja(args, "film_look", "set_clip_advanced_color")?;
        let node_obj = opt_object_ja(args, "node_graph", "set_clip_advanced_color")?;
        let hsl_obj = opt_object_ja(args, "hsl_qualifier", "set_clip_advanced_color")?;
        let curves_obj = opt_object_ja(args, "color_curves", "set_clip_advanced_color")?;
        let pw_obj = opt_object_ja(args, "power_window", "set_clip_advanced_color")?;
        let lut_obj = opt_object_ja(args, "lut", "set_clip_advanced_color")?;

        let has_action = clear_film
            || clear_node
            || clear_hsl
            || clear_curves
            || clear_pw
            || clear_lut
            || film_obj.is_some()
            || node_obj.is_some()
            || hsl_obj.is_some()
            || curves_obj.is_some()
            || pw_obj.is_some()
            || lut_obj.is_some();
        if !has_action {
            return Err(AgentBridgeError::InvalidRequest(
                "更新する項目（film_look / node_graph / hsl_qualifier / color_curves / power_window / lut）または解除指定（clear / clear_*）を少なくとも 1 つ指定してください"
                    .to_string(),
            ));
        }

        let mut next = existing.cloned().unwrap_or_default();

        if clear_film {
            next.film_look = None;
        }
        if let Some(obj) = film_obj {
            let base = next.film_look.clone().unwrap_or_default();
            next.film_look = Some(merge_film_look_ja(&base, obj)?);
        }

        if clear_node {
            next.node_graph = None;
        }
        if let Some(obj) = node_obj {
            let base = next.node_graph.clone().unwrap_or_default();
            next.node_graph = Some(parse_node_graph_ja(&base, obj)?);
        }

        if clear_hsl {
            next.hsl_qualifier = None;
        }
        if let Some(obj) = hsl_obj {
            let base = next.hsl_qualifier.clone().unwrap_or_default();
            next.hsl_qualifier = Some(merge_hsl_qualifier_ja(&base, obj)?);
        }

        if clear_curves {
            next.color_curves = None;
        }
        if let Some(obj) = curves_obj {
            let base = next.color_curves.clone().unwrap_or_default();
            next.color_curves = Some(merge_color_curves_ja(&base, obj)?);
        }

        if clear_pw {
            next.power_window = None;
        }
        if let Some(obj) = pw_obj {
            let base = next.power_window.clone().unwrap_or_default();
            next.power_window = Some(merge_power_window_ja(&base, obj)?);
        }

        if clear_lut {
            next.lut = None;
        }
        if let Some(obj) = lut_obj {
            let base = next.lut.clone().unwrap_or_default();
            let merged_lut = merge_clip_lut_ja(&timeline, &base, obj)?;
            next.lut = if merged_lut
                .selected_lut_id
                .as_deref()
                .is_none_or(|id| id.trim().is_empty())
            {
                None
            } else {
                Some(merged_lut)
            };
        }

        // Prune dangling empty LUT struct (e.g. left behind after delete_custom_lut).
        if next.lut.as_ref().is_some_and(|l| {
            l.selected_lut_id
                .as_deref()
                .is_none_or(|s| s.trim().is_empty())
        }) {
            next.lut = None;
        }

        let effective = (!next.is_empty()).then_some(&next);
        if advanced_color_opt_eq(existing, effective) {
            let snapshot = self.app.get_project(&project_id).map_err(|err| {
                map_cck_core_error(&project_id, self, err, "高度な色調補正の設定")
            })?;
            return Ok(with_advanced_color_fields(
                project_bundle_response(project_path, &snapshot, &timeline),
                clip_id,
                existing.cloned(),
                false,
                &timeline,
            ));
        }

        self.app
            .set_clip_advanced_color(&project_id, clip_id, effective.cloned(), &self.source)
            .map_err(|err| map_cck_core_error(&project_id, self, err, "高度な色調補正の設定"))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        let stored = updated.clip_advanced_color(clip_id).cloned();
        Ok(with_advanced_color_fields(
            project_bundle_response(&saved_path, &snapshot, &updated),
            clip_id,
            stored,
            true,
            &updated,
        ))
    }

    fn tool_get_cel_timesheet(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_cck_core_error(&project_id, self, err, "作画タイムシートの取得"))?;

        let include_xdts = opt_bool_ja(args, "include_xdts", "get_cel_timesheet")?.unwrap_or(false);
        let eval_frame = opt_u32_ja(args, "evaluate_frame", "get_cel_timesheet")?;

        let (xdts_text, evaluated_hits) = match timeline.cel_timesheet.as_ref() {
            Some(sheet) => {
                let xdts = if include_xdts {
                    Some(cel_timesheet_to_xdts_text(sheet).map_err(|err| {
                        AgentBridgeError::InvalidRequest(format!(
                            "XDTS 書き出し変換に失敗しました: {}",
                            translate_cel_error_ja(&err)
                        ))
                    })?)
                } else {
                    None
                };
                let hits = if let Some(frame_idx) = eval_frame {
                    let evaluated = sheet.evaluate_frame(frame_idx).map_err(|err| {
                        AgentBridgeError::InvalidRequest(format!(
                            "コマ番号 {frame_idx} を評価できません: {}",
                            translate_cel_error_ja(&err)
                        ))
                    })?;
                    let items: Vec<Value> = evaluated
                        .into_iter()
                        .map(|h| {
                            json!({
                                "layer_id": h.layer_id,
                                "layer_name": h.layer_name,
                                "z_order": h.z_order,
                                "cell_key": h.cell_key,
                                "asset_path": h.asset_path,
                            })
                        })
                        .collect();
                    Some(items)
                } else {
                    None
                };
                (xdts, hits)
            }
            None => {
                if let Some(frame_idx) = eval_frame {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "作画タイムシートが未設定のためコマ番号 {frame_idx} を評価できません"
                    )));
                }
                (None, None)
            }
        };

        let layer_count = timeline
            .cel_timesheet
            .as_ref()
            .map_or(0, |sheet| sheet.layers.len());

        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "cel_timesheet": timeline.cel_timesheet,
            "layer_count": layer_count,
            "xdts_text": xdts_text,
            "evaluated_hits": evaluated_hits,
        }))
    }

    fn tool_set_cel_timesheet(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_cck_core_error(&project_id, self, err, "作画タイムシートの設定"))?;

        let clear = opt_bool_ja(args, "clear", "set_cel_timesheet")?.unwrap_or(false);
        let sheet_obj = opt_object_ja(args, "timesheet", "set_cel_timesheet")?;
        let xdts_text = opt_non_empty_ja(args, "xdts_text", "set_cel_timesheet")?;
        let cell_assets_obj = opt_object_ja(args, "cell_assets", "set_cel_timesheet")?;

        if clear {
            reject_conflicting_args_ja(
                args,
                &["timesheet", "xdts_text", "cell_assets"],
                "clear=true",
            )?;
            if timeline.cel_timesheet.is_none() {
                let snapshot = self.app.get_project(&project_id).map_err(|err| {
                    map_cck_core_error(&project_id, self, err, "作画タイムシートの解除")
                })?;
                return Ok(with_cel_fields(
                    project_bundle_response(project_path, &snapshot, &timeline),
                    None,
                    false,
                ));
            }
            self.app
                .set_cel_timesheet(&project_id, None, &self.source)
                .map_err(|err| {
                    map_cck_core_error(&project_id, self, err, "作画タイムシートの解除")
                })?;
            let (snapshot, updated, saved_path) =
                self.persist_session(project_path, &project_id)?;
            return Ok(with_cel_fields(
                project_bundle_response(&saved_path, &snapshot, &updated),
                None,
                true,
            ));
        }

        if sheet_obj.is_some() && xdts_text.is_some() {
            return Err(AgentBridgeError::InvalidRequest(
                "'timesheet' と 'xdts_text' は同時に指定できません。どちらか一方のみ指定してください"
                    .to_string(),
            ));
        }
        if sheet_obj.is_none() && xdts_text.is_none() {
            return Err(AgentBridgeError::InvalidRequest(
                "'timesheet'、'xdts_text'、または 'clear: true' のいずれかを指定してください"
                    .to_string(),
            ));
        }
        if cell_assets_obj.is_some() && xdts_text.is_none() {
            return Err(AgentBridgeError::InvalidRequest(
                "'cell_assets' は 'xdts_text' と一緒に指定してください".to_string(),
            ));
        }

        let next_sheet = if let Some(obj) = sheet_obj {
            parse_cel_timesheet_ja(obj)?
        } else {
            let raw = xdts_text.as_deref().unwrap_or_default();
            let assets_map = match cell_assets_obj {
                Some(obj) => Some(parse_cell_assets_map_ja(obj)?),
                None => None,
            };
            let parsed = xdts_text_to_cel_timesheet(raw, assets_map.as_ref()).map_err(|err| {
                AgentBridgeError::InvalidRequest(format!(
                    "XDTS の読み込みに失敗しました: {}",
                    translate_cel_error_ja(&err)
                ))
            })?;
            validate_cel_timesheet_strict_ja(&parsed)?;
            parsed
        };

        if timeline.cel_timesheet.as_ref() == Some(&next_sheet) {
            let snapshot = self.app.get_project(&project_id).map_err(|err| {
                map_cck_core_error(&project_id, self, err, "作画タイムシートの設定")
            })?;
            return Ok(with_cel_fields(
                project_bundle_response(project_path, &snapshot, &timeline),
                timeline.cel_timesheet.clone(),
                false,
            ));
        }

        self.app
            .set_cel_timesheet(&project_id, Some(next_sheet), &self.source)
            .map_err(|err| map_cck_core_error(&project_id, self, err, "作画タイムシートの設定"))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        let stored = updated.cel_timesheet.clone();
        Ok(with_cel_fields(
            project_bundle_response(&saved_path, &snapshot, &updated),
            stored,
            true,
        ))
    }

    fn tool_set_subtitle_karaoke(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_cck_core_error(&project_id, self, err, "強調字幕の設定"))?;

        let scope = required_non_empty_ja(args, "scope")?;
        if !ALLOWED_KARAOKE_SCOPES.contains(&scope) {
            return Err(invalid_choice_ja("scope", scope, ALLOWED_KARAOKE_SCOPES));
        }

        let clear = opt_bool_ja(args, "clear", "set_subtitle_karaoke")?.unwrap_or(false);
        let karaoke_obj = opt_object_ja(args, "karaoke", "set_subtitle_karaoke")?;
        if clear {
            reject_conflicting_args_ja(args, &["karaoke"], "clear=true")?;
        }
        if !clear && karaoke_obj.is_none() {
            return Err(AgentBridgeError::InvalidRequest(
                "強調字幕を更新する 'karaoke' オブジェクトまたは 'clear: true' を指定してください"
                    .to_string(),
            ));
        }

        if scope == "cue" {
            reject_conflicting_args_ja(args, &["apply_to_existing_cues"], "scope='cue'")?;
            let track_id = opt_non_empty_ja(args, "track_id", "set_subtitle_karaoke")?
                .unwrap_or_else(|| "sub_1".to_string());
            let cue_id = required_non_empty_ja(args, "cue_id")?;
            let existing = require_subtitle_cue_ja(&timeline, &track_id, cue_id)?;

            let next = if clear {
                None
            } else {
                let base = existing.clone().unwrap_or_default();
                Some(merge_karaoke_spec_ja(&base, karaoke_obj.unwrap())?)
            };

            if karaoke_opt_eq(existing.as_ref(), next.as_ref()) {
                let snapshot = self
                    .app
                    .get_project(&project_id)
                    .map_err(|err| map_cck_core_error(&project_id, self, err, "強調字幕の設定"))?;
                return Ok(with_karaoke_fields(
                    project_bundle_response(project_path, &snapshot, &timeline),
                    scope,
                    Some(&track_id),
                    Some(cue_id),
                    existing,
                    false,
                ));
            }

            self.app
                .set_subtitle_karaoke(&project_id, &track_id, cue_id, next.clone(), &self.source)
                .map_err(|err| map_cck_core_error(&project_id, self, err, "強調字幕の設定"))?;
            let (snapshot, updated, saved_path) =
                self.persist_session(project_path, &project_id)?;
            return Ok(with_karaoke_fields(
                project_bundle_response(&saved_path, &snapshot, &updated),
                scope,
                Some(&track_id),
                Some(cue_id),
                next,
                true,
            ));
        }

        // scope == "default"
        reject_conflicting_args_ja(args, &["track_id", "cue_id"], "scope='default'")?;
        let apply_existing =
            opt_bool_ja(args, "apply_to_existing_cues", "set_subtitle_karaoke")?.unwrap_or(false);
        let existing_default = timeline.default_karaoke_subtitle.clone();
        let next = if clear {
            None
        } else {
            let base = existing_default.clone().unwrap_or_default();
            Some(merge_karaoke_spec_ja(&base, karaoke_obj.unwrap())?)
        };

        let default_matches = karaoke_opt_eq(existing_default.as_ref(), next.as_ref());
        let all_cues_match = !apply_existing
            || timeline
                .tracks
                .iter()
                .filter(|t| t.kind == TrackKind::Subtitle)
                .flat_map(|t| t.subtitle_cues.iter())
                .all(|c| karaoke_opt_eq(c.karaoke.as_ref(), next.as_ref()));

        if default_matches && all_cues_match {
            let snapshot = self
                .app
                .get_project(&project_id)
                .map_err(|err| map_cck_core_error(&project_id, self, err, "既定強調字幕の設定"))?;
            return Ok(with_karaoke_fields(
                project_bundle_response(project_path, &snapshot, &timeline),
                scope,
                None,
                None,
                existing_default,
                false,
            ));
        }

        self.app
            .set_default_karaoke_subtitle(&project_id, next.clone(), apply_existing, &self.source)
            .map_err(|err| map_cck_core_error(&project_id, self, err, "既定強調字幕の設定"))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(with_karaoke_fields(
            project_bundle_response(&saved_path, &snapshot, &updated),
            scope,
            None,
            None,
            next,
            true,
        ))
    }

    fn tool_apply_aspect_reframe(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_cck_core_error(&project_id, self, err, "複数画角変換"))?;

        let preset_opt = opt_non_empty_ja(args, "preset", "apply_aspect_reframe")?;
        let width_opt = opt_u32_ja(args, "width", "apply_aspect_reframe")?;
        let height_opt = opt_u32_ja(args, "height", "apply_aspect_reframe")?;
        let reframe_mode_str = opt_non_empty_ja(args, "reframe_mode", "apply_aspect_reframe")?
            .unwrap_or_else(|| "blur_fill".to_string());
        let reframe_mode = parse_reframe_mode_ja(&reframe_mode_str)?;
        let subtitle_safe_reflow =
            opt_bool_ja(args, "subtitle_safe_reflow", "apply_aspect_reframe")?.unwrap_or(true);
        let dry_run = opt_bool_ja(args, "dry_run", "apply_aspect_reframe")?.unwrap_or(false);

        let (raw_w, raw_h, preset_label) =
            resolve_reframe_dimensions_ja(preset_opt.as_deref(), width_opt, height_opt)?;
        let target_w = normalize_even_video_dimension(raw_w);
        let target_h = normalize_even_video_dimension(raw_h);
        let normalized_dimensions_adjusted = target_w != raw_w || target_h != raw_h;

        let target = VideoVariantTargetSpec {
            id: preset_label.clone(),
            label: preset_label.clone(),
            width: target_w,
            height: target_h,
            reframe_mode,
            output_suffix: format!("{target_w}x{target_h}"),
            subtitle_safe_reflow,
        };

        if dry_run {
            let cleaned = timeline.without_synthetic_reframe_backdrop();
            let preview = build_reframed_sequence_for_variant(&cleaned, &target);
            let blur_fill_backdrop_added =
                preview.tracks.iter().any(|t| t.id == BLUR_FILL_TRACK_ID);
            let reflowed_subtitles: Vec<Value> = preview
                .tracks
                .iter()
                .filter(|t| t.kind == TrackKind::Subtitle)
                .flat_map(|t| {
                    t.subtitle_cues.iter().map(|c| {
                        json!({
                            "track_id": t.id,
                            "cue_id": c.id,
                            "text": c.text,
                            "font_size": c.style.font_size,
                        })
                    })
                })
                .collect();
            return Ok(json!({
                "project_path": project_path,
                "project_id": project_id,
                "dry_run": true,
                "changed": false,
                "preset": preset_label,
                "reframe_mode": reframe_mode.as_key(),
                "source_width": timeline.width,
                "source_height": timeline.height,
                "target_width": preview.width,
                "target_height": preview.height,
                "normalized_dimensions_adjusted": normalized_dimensions_adjusted,
                "blur_fill_backdrop_added": blur_fill_backdrop_added,
                "track_count": preview.tracks.len(),
                "reflowed_subtitles": reflowed_subtitles,
                "has_compound_clips": timeline.has_compound_clips(),
            }));
        }

        if timeline.has_compound_clips() {
            return Err(AgentBridgeError::InvalidRequest(
                "複合クリップを含む作品には複数画角変換を直接適用できません（複合定義や履歴の損失を防ぐため）。確認のみ行う場合は dry_run: true を指定してください"
                    .to_string(),
            ));
        }

        // Check idempotency BEFORE stripping `__reframe_blur_bg` so re-applying the same
        // `blur_fill` preset never drops the backdrop or adds an empty Undo step.
        if is_reframe_already_applied(&timeline, &target) {
            let snapshot = self
                .app
                .get_project(&project_id)
                .map_err(|err| map_cck_core_error(&project_id, self, err, "複数画角変換"))?;
            let blur_fill_backdrop_added =
                timeline.tracks.iter().any(|t| t.id == BLUR_FILL_TRACK_ID);
            let mut resp = project_bundle_response(project_path, &snapshot, &timeline);
            if let Some(obj) = resp.as_object_mut() {
                obj.insert("dry_run".to_string(), json!(false));
                obj.insert("changed".to_string(), json!(false));
                obj.insert("preset".to_string(), json!(preset_label));
                obj.insert("reframe_mode".to_string(), json!(reframe_mode.as_key()));
                obj.insert("target_width".to_string(), json!(target_w));
                obj.insert("target_height".to_string(), json!(target_h));
                obj.insert(
                    "normalized_dimensions_adjusted".to_string(),
                    json!(normalized_dimensions_adjusted),
                );
                obj.insert(
                    "blur_fill_backdrop_added".to_string(),
                    json!(blur_fill_backdrop_added),
                );
            }
            return Ok(resp);
        }

        self.app
            .apply_aspect_reframe(&project_id, &target, &self.source)
            .map_err(|err| map_cck_core_error(&project_id, self, err, "複数画角変換"))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        let blur_fill_backdrop_added = updated.tracks.iter().any(|t| t.id == BLUR_FILL_TRACK_ID);
        let mut resp = project_bundle_response(&saved_path, &snapshot, &updated);
        if let Some(obj) = resp.as_object_mut() {
            obj.insert("dry_run".to_string(), json!(false));
            obj.insert("changed".to_string(), json!(true));
            obj.insert("preset".to_string(), json!(preset_label));
            obj.insert("reframe_mode".to_string(), json!(reframe_mode.as_key()));
            obj.insert("target_width".to_string(), json!(updated.width));
            obj.insert("target_height".to_string(), json!(updated.height));
            obj.insert(
                "normalized_dimensions_adjusted".to_string(),
                json!(normalized_dimensions_adjusted),
            );
            obj.insert(
                "blur_fill_backdrop_added".to_string(),
                json!(blur_fill_backdrop_added),
            );
        }
        Ok(resp)
    }
}

fn is_reframe_already_applied(
    timeline: &TimelineSequence,
    target: &VideoVariantTargetSpec,
) -> bool {
    if timeline.width != target.width || timeline.height != target.height {
        return false;
    }
    let has_blur_bg = timeline.tracks.iter().any(|t| t.id == BLUR_FILL_TRACK_ID);
    if target.reframe_mode == VideoAspectReframeMode::BlurFill && has_blur_bg {
        let primary_track = timeline
            .tracks
            .iter()
            .filter(|t| t.id != BLUR_FILL_TRACK_ID)
            .find(|t| is_visual_track_renderable(t));
        if let Some(track) = primary_track {
            if track.default_fit_mode != Some(ClipFitMode::Contain) {
                return false;
            }
            for clip in &track.clips {
                let is_3d = is_model3d_path(&clip.source_path)
                    || timeline.clip_model3d.contains_key(&clip.id);
                if !is_3d && clip.fit_mode != Some(ClipFitMode::Contain) {
                    return false;
                }
            }
        }
        if target.subtitle_safe_reflow {
            let mut test_clone = timeline.clone();
            let cleaned = test_clone.without_synthetic_reframe_backdrop();
            let planned = build_reframed_sequence_for_variant(&cleaned, target);
            test_clone.tracks.retain(|t| t.id != BLUR_FILL_TRACK_ID);
            fn collect_cues(
                seq: &TimelineSequence,
            ) -> Vec<(
                &str,
                &shitateya_core::features::timeline::domain::SubtitleCue,
            )> {
                seq.tracks
                    .iter()
                    .filter(|t| t.kind == TrackKind::Subtitle)
                    .flat_map(|t| t.subtitle_cues.iter().map(move |c| (t.id.as_str(), c)))
                    .collect()
            }
            if collect_cues(&planned) != collect_cues(&test_clone) {
                return false;
            }
        }
        return true;
    }

    // For same-aspect BlurFill (no backdrop needed), CoverCrop, and ContainLetterbox,
    // compare against the exact planned sequence with `edit_transactions` preserved.
    let cleaned = timeline.without_synthetic_reframe_backdrop();
    let mut expected = build_reframed_sequence_for_variant(&cleaned, target);
    expected.edit_transactions = timeline.edit_transactions.clone();
    &expected == timeline
}

fn resolve_reframe_dimensions_ja(
    preset: Option<&str>,
    width: Option<u32>,
    height: Option<u32>,
) -> Result<(u32, u32, String), AgentBridgeError> {
    let preset_dims = match preset {
        Some("16:9") => Some((1920u32, 1080u32, "16:9")),
        Some("9:16") => Some((1080u32, 1920u32, "9:16")),
        Some("1:1") => Some((1080u32, 1080u32, "1:1")),
        Some("4:5") => Some((1080u32, 1350u32, "4:5")),
        Some("custom") | None => None,
        Some(other) => return Err(invalid_choice_ja("preset", other, ALLOWED_REFRAME_PRESETS)),
    };

    if let Some((pw, ph, label)) = preset_dims {
        if let Some(w) = width {
            if w != pw {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "preset '{label}' の基準幅は {pw}px です。異なる幅（{w}px）を指定する場合は preset: 'custom' を使ってください"
                )));
            }
        }
        if let Some(h) = height {
            if h != ph {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "preset '{label}' の基準高さは {ph}px です。異なる高さ（{h}px）を指定する場合は preset: 'custom' を使ってください"
                )));
            }
        }
        return Ok((pw, ph, label.to_string()));
    }

    let (Some(w), Some(h)) = (width, height) else {
        return Err(AgentBridgeError::InvalidRequest(
            "preset が 'custom' または未指定の場合は、'width' と 'height' の両方を 16〜7680 の範囲で指定してください"
                .to_string(),
        ));
    };
    if !(16..=7680).contains(&w) {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "'width'（{w}）は 16〜7680 の範囲で指定してください"
        )));
    }
    if !(16..=7680).contains(&h) {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "'height'（{h}）は 16〜7680 の範囲で指定してください"
        )));
    }
    Ok((w, h, "custom".to_string()))
}

fn resolve_lut_status(
    timeline: &TimelineSequence,
    spec: Option<&ClipAdvancedColorSpec>,
) -> (Option<bool>, Option<String>) {
    let Some(lut_id) = spec
        .and_then(|s| s.lut.as_ref())
        .and_then(|l| l.selected_lut_id.as_deref())
        .filter(|id| !id.trim().is_empty())
    else {
        return (None, None);
    };
    // Match `resolve_cube_lut` precedence: custom LUTs override built-in IDs.
    if let Some(custom) = timeline.custom_luts.get(lut_id) {
        return (Some(true), Some(custom.title.clone()));
    }
    if let Some(builtin) = builtin_studio_lut_by_id(lut_id) {
        return (Some(true), Some(builtin.title.clone()));
    }
    (Some(false), None)
}

fn with_advanced_color_fields(
    mut resp: Value,
    clip_id: &str,
    spec: Option<ClipAdvancedColorSpec>,
    changed: bool,
    timeline: &TimelineSequence,
) -> Value {
    let has_active_effect = spec.as_ref().is_some_and(ClipAdvancedColorSpec::is_active);
    let has_animated_grain = spec
        .as_ref()
        .is_some_and(ClipAdvancedColorSpec::has_animated_grain);
    let (lut_exists, lut_title) = resolve_lut_status(timeline, spec.as_ref());
    if let Some(obj) = resp.as_object_mut() {
        obj.insert("clip_id".to_string(), json!(clip_id));
        obj.insert(
            "advanced_color".to_string(),
            serde_json::to_value(&spec).unwrap_or(Value::Null),
        );
        obj.insert("has_active_effect".to_string(), json!(has_active_effect));
        obj.insert("has_animated_grain".to_string(), json!(has_animated_grain));
        obj.insert("lut_exists".to_string(), json!(lut_exists));
        obj.insert("lut_title".to_string(), json!(lut_title));
        obj.insert("changed".to_string(), json!(changed));
    }
    resp
}

fn with_cel_fields(mut resp: Value, sheet: Option<CelTimesheetSpec>, changed: bool) -> Value {
    let layer_count = sheet.as_ref().map_or(0, |s| s.layers.len());
    if let Some(obj) = resp.as_object_mut() {
        obj.insert(
            "cel_timesheet".to_string(),
            serde_json::to_value(&sheet).unwrap_or(Value::Null),
        );
        obj.insert("layer_count".to_string(), json!(layer_count));
        obj.insert("changed".to_string(), json!(changed));
    }
    resp
}

fn with_karaoke_fields(
    mut resp: Value,
    scope: &str,
    track_id: Option<&str>,
    cue_id: Option<&str>,
    karaoke: Option<KaraokeSubtitleSpec>,
    changed: bool,
) -> Value {
    if let Some(obj) = resp.as_object_mut() {
        obj.insert("scope".to_string(), json!(scope));
        obj.insert("track_id".to_string(), json!(track_id));
        obj.insert("cue_id".to_string(), json!(cue_id));
        obj.insert(
            "karaoke".to_string(),
            serde_json::to_value(&karaoke).unwrap_or(Value::Null),
        );
        obj.insert("changed".to_string(), json!(changed));
    }
    resp
}

fn merge_film_look_ja(
    base: &FilmLookSpec,
    obj: &Map<String, Value>,
) -> Result<FilmLookSpec, AgentBridgeError> {
    validate_object_keys_ja("film_look", obj, FILM_LOOK_KEYS)?;
    let mut next = base.clone();
    if let Some(v) = opt_bool_ja(obj, "enabled", "film_look")? {
        next.enabled = v;
    }
    if obj.contains_key("preset_id") {
        next.preset_id = opt_non_empty_ja(obj, "preset_id", "film_look")?;
    }
    if let Some(v) = opt_f64_ja(obj, "halation_strength", "film_look")? {
        check_range_ja("film_look.halation_strength", v, 0.0, 1.0, "")?;
        next.halation_strength = v;
    }
    if let Some(v) = opt_f64_ja(obj, "halation_threshold", "film_look")? {
        check_range_ja(
            "film_look.halation_threshold",
            v,
            MIN_HALATION_THRESHOLD,
            MAX_HALATION_THRESHOLD,
            "",
        )?;
        next.halation_threshold = v;
    }
    if let Some(v) = opt_f64_ja(obj, "halation_spread", "film_look")? {
        check_range_ja(
            "film_look.halation_spread",
            v,
            MIN_HALATION_SPREAD,
            MAX_HALATION_SPREAD,
            "",
        )?;
        next.halation_spread = v;
    }
    if let Some(v) = opt_f64_ja(obj, "halation_hue_shift", "film_look")? {
        check_range_ja(
            "film_look.halation_hue_shift",
            v,
            MIN_HALATION_HUE_SHIFT,
            MAX_HALATION_HUE_SHIFT,
            "",
        )?;
        next.halation_hue_shift = v;
    }
    if let Some(v) = opt_f64_ja(obj, "bloom_strength", "film_look")? {
        check_range_ja("film_look.bloom_strength", v, 0.0, 1.0, "")?;
        next.bloom_strength = v;
    }
    if let Some(v) = opt_f64_ja(obj, "bloom_radius", "film_look")? {
        check_range_ja(
            "film_look.bloom_radius",
            v,
            MIN_BLOOM_RADIUS,
            MAX_BLOOM_RADIUS,
            "",
        )?;
        next.bloom_radius = v;
    }
    if let Some(v) = opt_f64_ja(obj, "grain_amount", "film_look")? {
        check_range_ja("film_look.grain_amount", v, 0.0, 1.0, "")?;
        next.grain_amount = v;
    }
    if let Some(s) = opt_non_empty_ja(obj, "grain_size", "film_look")? {
        next.grain_size = match s.as_str() {
            "35mm" => FilmGrainSize::Gauge35mm,
            "16mm" => FilmGrainSize::Gauge16mm,
            "8mm" => FilmGrainSize::Gauge8mm,
            other => {
                return Err(invalid_choice_ja(
                    "film_look.grain_size",
                    other,
                    ALLOWED_GRAIN_SIZES,
                ))
            }
        };
    }
    if let Some(v) = opt_f64_ja(obj, "warmth", "film_look")? {
        check_range_ja("film_look.warmth", v, -1.0, 1.0, "")?;
        next.warmth = v;
    }
    if let Some(v) = opt_f64_ja(obj, "shadow_fade", "film_look")? {
        check_range_ja("film_look.shadow_fade", v, 0.0, MAX_SHADOW_FADE, "")?;
        next.shadow_fade = v;
    }
    if let Some(v) = opt_f64_ja(obj, "vignette", "film_look")? {
        check_range_ja("film_look.vignette", v, 0.0, 1.0, "")?;
        next.vignette = v;
    }
    if let Some(v) = opt_f64_ja(obj, "split_tone", "film_look")? {
        check_range_ja("film_look.split_tone", v, -1.0, 1.0, "")?;
        next.split_tone = v;
    }
    if let Some(v) = opt_bool_ja(obj, "monochrome", "film_look")? {
        next.monochrome = v;
    }

    // Prevent silent no-op where `cinema_2383` alone marks `has_active_effect() == true`
    // without altering any rendered pixels.
    let all_knobs_zero = next.halation_strength <= 0.002
        && next.bloom_strength <= 0.002
        && next.grain_amount <= 0.002
        && next.warmth.abs() <= 0.002
        && next.shadow_fade <= 0.002
        && next.vignette <= 0.002
        && next.split_tone.abs() <= 0.002
        && !next.monochrome;
    if next.enabled && next.preset_id.as_deref() == Some("cinema_2383") && all_knobs_zero {
        return Err(AgentBridgeError::InvalidRequest(
            "フィルムルックの preset_id 'cinema_2383' は単独では画素を変更しません。暖色・ハレーション・ビネット・粒状などの効果項目、または LUT 'kodak-2383' を併せて指定してください"
                .to_string(),
        ));
    }

    Ok(next)
}

fn parse_node_graph_ja(
    base: &ColorNodeGraphSpec,
    obj: &Map<String, Value>,
) -> Result<ColorNodeGraphSpec, AgentBridgeError> {
    validate_object_keys_ja("node_graph", obj, NODE_GRAPH_KEYS)?;
    let mut next = base.clone();
    if let Some(v) = opt_u32_ja(obj, "version", "node_graph")? {
        if v == 0 {
            return Err(AgentBridgeError::InvalidRequest(
                "node_graph.version は 1 以上の整数で指定してください".to_string(),
            ));
        }
        next.version = v;
    }
    if let Some(s) = opt_non_empty_ja(obj, "topology", "node_graph")? {
        next.topology = match s.as_str() {
            "serial" => ColorNodeTopology::Serial,
            "parallel" => ColorNodeTopology::Parallel,
            other => {
                return Err(invalid_choice_ja(
                    "node_graph.topology",
                    other,
                    ALLOWED_TOPOLOGIES,
                ))
            }
        };
    }
    if let Some(raw_nodes) = obj.get("nodes").filter(|v| !v.is_null()) {
        let arr = raw_nodes.as_array().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(
                "node_graph.nodes は配列で指定してください".to_string(),
            )
        })?;
        if arr.len() > MAX_COLOR_PIPELINE_NODES {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "ノードグラフのノード数は最大 {MAX_COLOR_PIPELINE_NODES} 個までです（受け取った数: {}）",
                arr.len()
            )));
        }
        let mut parsed_nodes = Vec::with_capacity(arr.len());
        let mut seen_ids = BTreeSet::new();
        let mut has_primary = false;
        for (idx, item) in arr.iter().enumerate() {
            let ctx = format!("node_graph.nodes[{idx}]");
            let nobj = item.as_object().ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!("{ctx} はオブジェクトで指定してください"))
            })?;
            validate_object_keys_ja(&ctx, nobj, NODE_KEYS)?;
            let id = required_non_empty_ja(nobj, "id")?.to_string();
            if !seen_ids.insert(id.clone()) {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "ノードグラフに重複したノード ID '{id}' が含まれています"
                )));
            }
            let kind_str = required_non_empty_ja(nobj, "kind")?;
            let kind = match kind_str {
                "primary" => {
                    has_primary = true;
                    ColorNodeKind::Primary
                }
                "hsl_qualifier" => ColorNodeKind::HslQualifier,
                "power_window" => ColorNodeKind::PowerWindow,
                "lut_film" => ColorNodeKind::LutFilm,
                "serial_custom" => ColorNodeKind::SerialCustom,
                other => {
                    return Err(invalid_choice_ja(
                        &format!("{ctx}.kind"),
                        other,
                        ALLOWED_NODE_KINDS,
                    ))
                }
            };
            let label = opt_str_raw_ja(nobj, "label", &ctx)?
                .unwrap_or_default()
                .to_string();
            let bypassed = opt_bool_ja(nobj, "bypassed", &ctx)?.unwrap_or(false);
            let removable = opt_bool_ja(nobj, "removable", &ctx)?
                .unwrap_or(kind == ColorNodeKind::SerialCustom);
            let role_hint = opt_non_empty_ja(nobj, "role_hint", &ctx)?;
            let grade_delta = match opt_object_ja(nobj, "grade_delta", &ctx)? {
                Some(dobj) => {
                    validate_object_keys_ja(&format!("{ctx}.grade_delta"), dobj, GRADE_DELTA_KEYS)?;
                    let mut d = SerialCustomGradeDelta::default();
                    if let Some(v) = opt_f64_ja(dobj, "exposure", &ctx)? {
                        check_range_ja(&format!("{ctx}.grade_delta.exposure"), v, -2.0, 2.0, "")?;
                        d.exposure = v;
                    }
                    if let Some(v) = opt_f64_ja(dobj, "contrast", &ctx)? {
                        check_range_ja(&format!("{ctx}.grade_delta.contrast"), v, -1.0, 1.0, "")?;
                        d.contrast = v;
                    }
                    if let Some(v) = opt_f64_ja(dobj, "saturation", &ctx)? {
                        check_range_ja(&format!("{ctx}.grade_delta.saturation"), v, -1.0, 1.0, "")?;
                        d.saturation = v;
                    }
                    if let Some(v) = opt_f64_ja(dobj, "temperature", &ctx)? {
                        check_range_ja(
                            &format!("{ctx}.grade_delta.temperature"),
                            v,
                            -1.0,
                            1.0,
                            "",
                        )?;
                        d.temperature = v;
                    }
                    if let Some(v) = opt_f64_ja(dobj, "tint", &ctx)? {
                        check_range_ja(&format!("{ctx}.grade_delta.tint"), v, -1.0, 1.0, "")?;
                        d.tint = v;
                    }
                    Some(d)
                }
                None => None,
            };
            parsed_nodes.push(ColorPipelineNode {
                id,
                kind,
                label,
                bypassed,
                removable,
                grade_delta,
                role_hint,
            });
        }
        if !parsed_nodes.is_empty() && !has_primary {
            return Err(AgentBridgeError::InvalidRequest(
                "ノードグラフの nodes が空でない場合、プライマリ色調が意図せず無効化されないよう kind='primary' のノードを含めてください"
                    .to_string(),
            ));
        }
        next.nodes = parsed_nodes;
    }
    if obj.contains_key("selected_node_id") {
        next.selected_node_id = opt_non_empty_ja(obj, "selected_node_id", "node_graph")?;
    } else if obj.get("nodes").is_some_and(|v| !v.is_null()) {
        // When the caller replaces `nodes` without specifying `selected_node_id`,
        // avoid failing on a stale default `"node_primary"` ID.
        let still_exists = next
            .selected_node_id
            .as_ref()
            .is_some_and(|sel| next.nodes.iter().any(|n| &n.id == sel));
        if !still_exists {
            next.selected_node_id = next.nodes.first().map(|n| n.id.clone());
        }
    }
    if obj.contains_key("active_template_id") {
        next.active_template_id = opt_non_empty_ja(obj, "active_template_id", "node_graph")?;
    }
    if let Some(ref sel) = next.selected_node_id {
        if !next.nodes.iter().any(|n| &n.id == sel) {
            let ids: Vec<String> = next.nodes.iter().map(|n| n.id.clone()).collect();
            return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "選択ノード",
                sel,
                &ids,
                3,
            )));
        }
    }
    Ok(next)
}

fn merge_hsl_qualifier_ja(
    base: &HslQualifierSpec,
    obj: &Map<String, Value>,
) -> Result<HslQualifierSpec, AgentBridgeError> {
    validate_object_keys_ja("hsl_qualifier", obj, HSL_QUALIFIER_KEYS)?;
    let mut next = base.clone();
    if let Some(v) = opt_bool_ja(obj, "enabled", "hsl_qualifier")? {
        next.enabled = v;
    }
    if let Some(v) = opt_f64_ja(obj, "hue_center_deg", "hsl_qualifier")? {
        check_range_ja("hsl_qualifier.hue_center_deg", v, 0.0, 360.0, "°")?;
        next.hue_center_deg = v;
    }
    if let Some(v) = opt_f64_ja(obj, "hue_width_deg", "hsl_qualifier")? {
        check_range_ja(
            "hsl_qualifier.hue_width_deg",
            v,
            MIN_HSL_HUE_WIDTH_DEG,
            MAX_HSL_HUE_WIDTH_DEG,
            "°",
        )?;
        next.hue_width_deg = v;
    }
    if let Some(v) = opt_f64_ja(obj, "hue_softness_deg", "hsl_qualifier")? {
        check_range_ja(
            "hsl_qualifier.hue_softness_deg",
            v,
            MIN_HSL_HUE_SOFTNESS_DEG,
            MAX_HSL_HUE_SOFTNESS_DEG,
            "°",
        )?;
        next.hue_softness_deg = v;
    }
    if let Some(v) = opt_f64_ja(obj, "sat_min", "hsl_qualifier")? {
        check_range_ja("hsl_qualifier.sat_min", v, 0.0, 1.0, "")?;
        next.sat_min = v;
    }
    if let Some(v) = opt_f64_ja(obj, "sat_max", "hsl_qualifier")? {
        check_range_ja("hsl_qualifier.sat_max", v, 0.0, 1.0, "")?;
        next.sat_max = v;
    }
    if let Some(v) = opt_f64_ja(obj, "sat_softness", "hsl_qualifier")? {
        check_range_ja("hsl_qualifier.sat_softness", v, 0.0, 1.0, "")?;
        next.sat_softness = v;
    }
    if let Some(v) = opt_f64_ja(obj, "lum_min", "hsl_qualifier")? {
        check_range_ja("hsl_qualifier.lum_min", v, 0.0, 1.0, "")?;
        next.lum_min = v;
    }
    if let Some(v) = opt_f64_ja(obj, "lum_max", "hsl_qualifier")? {
        check_range_ja("hsl_qualifier.lum_max", v, 0.0, 1.0, "")?;
        next.lum_max = v;
    }
    if let Some(v) = opt_f64_ja(obj, "lum_softness", "hsl_qualifier")? {
        check_range_ja("hsl_qualifier.lum_softness", v, 0.0, 1.0, "")?;
        next.lum_softness = v;
    }
    if next.sat_min > next.sat_max {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "hsl_qualifier の 'sat_min'（{}）は 'sat_max'（{}）以下で指定してください",
            next.sat_min, next.sat_max
        )));
    }
    if next.lum_min > next.lum_max {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "hsl_qualifier の 'lum_min'（{}）は 'lum_max'（{}）以下で指定してください",
            next.lum_min, next.lum_max
        )));
    }
    if let Some(v) = opt_bool_ja(obj, "invert", "hsl_qualifier")? {
        next.invert = v;
    }
    if let Some(v) = opt_bool_ja(obj, "show_matte_overlay", "hsl_qualifier")? {
        next.show_matte_overlay = v;
    }
    if let Some(gobj) = opt_object_ja(obj, "grade", "hsl_qualifier")? {
        validate_object_keys_ja("hsl_qualifier.grade", gobj, HSL_GRADE_KEYS)?;
        let mut g: HslQualifierGrade = next.grade.clone();
        if let Some(v) = opt_f64_ja(gobj, "hue_shift_deg", "hsl_qualifier.grade")? {
            check_range_ja(
                "hsl_qualifier.grade.hue_shift_deg",
                v,
                MIN_HSL_GRADE_HUE_SHIFT_DEG,
                MAX_HSL_GRADE_HUE_SHIFT_DEG,
                "°",
            )?;
            g.hue_shift_deg = v;
        }
        if let Some(v) = opt_f64_ja(gobj, "saturation", "hsl_qualifier.grade")? {
            check_range_ja("hsl_qualifier.grade.saturation", v, -1.0, 1.0, "")?;
            g.saturation = v;
        }
        if let Some(v) = opt_f64_ja(gobj, "exposure", "hsl_qualifier.grade")? {
            check_range_ja(
                "hsl_qualifier.grade.exposure",
                v,
                MIN_HSL_GRADE_EXPOSURE,
                MAX_HSL_GRADE_EXPOSURE,
                "",
            )?;
            g.exposure = v;
        }
        if let Some(v) = opt_f64_ja(gobj, "temperature", "hsl_qualifier.grade")? {
            check_range_ja("hsl_qualifier.grade.temperature", v, -1.0, 1.0, "")?;
            g.temperature = v;
        }
        next.grade = g;
    }
    Ok(next)
}

fn parse_curve_points_ja(
    field: &str,
    val: &Value,
) -> Result<Vec<ColorCurvePoint>, AgentBridgeError> {
    let arr = val.as_array().ok_or_else(|| {
        AgentBridgeError::InvalidRequest(format!("{field} は配列で指定してください"))
    })?;
    let mut pts = Vec::with_capacity(arr.len());
    for (idx, item) in arr.iter().enumerate() {
        let ctx = format!("{field}[{idx}]");
        let pobj = item.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} はオブジェクトで指定してください"))
        })?;
        validate_object_keys_ja(&ctx, pobj, &["x", "y"])?;
        let x = opt_f64_ja(pobj, "x", &ctx)?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} の 'x' を指定してください"))
        })?;
        let y = opt_f64_ja(pobj, "y", &ctx)?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} の 'y' を指定してください"))
        })?;
        check_range_ja(&format!("{ctx}.x"), x, 0.0, 1.0, "")?;
        check_range_ja(&format!("{ctx}.y"), y, -1.0, 1.0, "")?;
        pts.push(ColorCurvePoint { x, y });
    }
    Ok(pts)
}

fn merge_color_curves_ja(
    base: &ColorCurvesSpec,
    obj: &Map<String, Value>,
) -> Result<ColorCurvesSpec, AgentBridgeError> {
    validate_object_keys_ja("color_curves", obj, COLOR_CURVES_KEYS)?;
    let mut next = base.clone();
    if let Some(v) = opt_bool_ja(obj, "enabled", "color_curves")? {
        next.enabled = v;
    }
    if obj.contains_key("preset_id") {
        next.preset_id = opt_non_empty_ja(obj, "preset_id", "color_curves")?;
    }
    if let Some(v) = obj.get("hue_vs_hue").filter(|v| !v.is_null()) {
        next.hue_vs_hue = parse_curve_points_ja("color_curves.hue_vs_hue", v)?;
    }
    if let Some(v) = obj.get("hue_vs_sat").filter(|v| !v.is_null()) {
        next.hue_vs_sat = parse_curve_points_ja("color_curves.hue_vs_sat", v)?;
    }
    if let Some(v) = obj.get("hue_vs_lum").filter(|v| !v.is_null()) {
        next.hue_vs_lum = parse_curve_points_ja("color_curves.hue_vs_lum", v)?;
    }
    if let Some(v) = obj.get("lum_vs_sat").filter(|v| !v.is_null()) {
        next.lum_vs_sat = parse_curve_points_ja("color_curves.lum_vs_sat", v)?;
    }
    Ok(next)
}

fn merge_power_window_ja(
    base: &PowerWindowSpec,
    obj: &Map<String, Value>,
) -> Result<PowerWindowSpec, AgentBridgeError> {
    validate_object_keys_ja("power_window", obj, POWER_WINDOW_KEYS)?;
    let mut next = base.clone();
    if let Some(v) = opt_bool_ja(obj, "enabled", "power_window")? {
        next.enabled = v;
    }
    if let Some(s) = opt_non_empty_ja(obj, "shape", "power_window")? {
        next.shape = match s.as_str() {
            "oval" => PowerWindowShape::Oval,
            "rectangle" => PowerWindowShape::Rectangle,
            "linear" => PowerWindowShape::Linear,
            other => {
                return Err(invalid_choice_ja(
                    "power_window.shape",
                    other,
                    ALLOWED_PW_SHAPES,
                ))
            }
        };
    }
    if let Some(v) = opt_f64_ja(obj, "center_x", "power_window")? {
        check_range_ja("power_window.center_x", v, 0.0, 1.0, "")?;
        next.center_x = v;
    }
    if let Some(v) = opt_f64_ja(obj, "center_y", "power_window")? {
        check_range_ja("power_window.center_y", v, 0.0, 1.0, "")?;
        next.center_y = v;
    }
    if let Some(v) = opt_f64_ja(obj, "radius_x", "power_window")? {
        check_range_ja(
            "power_window.radius_x",
            v,
            MIN_POWER_WINDOW_RADIUS,
            MAX_POWER_WINDOW_RADIUS,
            "",
        )?;
        next.radius_x = v;
    }
    if let Some(v) = opt_f64_ja(obj, "radius_y", "power_window")? {
        check_range_ja(
            "power_window.radius_y",
            v,
            MIN_POWER_WINDOW_RADIUS,
            MAX_POWER_WINDOW_RADIUS,
            "",
        )?;
        next.radius_y = v;
    }
    if let Some(v) = opt_f64_ja(obj, "rotation_deg", "power_window")? {
        check_range_ja("power_window.rotation_deg", v, -180.0, 180.0, "°")?;
        next.rotation_deg = v;
    }
    if let Some(v) = opt_f64_ja(obj, "feather", "power_window")? {
        check_range_ja(
            "power_window.feather",
            v,
            MIN_POWER_WINDOW_FEATHER,
            MAX_POWER_WINDOW_FEATHER,
            "",
        )?;
        next.feather = v;
    }
    if let Some(v) = opt_bool_ja(obj, "invert", "power_window")? {
        next.invert = v;
    }
    if let Some(v) = opt_bool_ja(obj, "show_mask_overlay", "power_window")? {
        next.show_mask_overlay = v;
    }
    if let Some(gobj) = opt_object_ja(obj, "grade", "power_window")? {
        validate_object_keys_ja("power_window.grade", gobj, POWER_WINDOW_GRADE_KEYS)?;
        let mut g: PowerWindowGrade = next.grade.clone();
        if let Some(v) = opt_f64_ja(gobj, "exposure", "power_window.grade")? {
            check_range_ja("power_window.grade.exposure", v, -2.0, 2.0, "")?;
            g.exposure = v;
        }
        if let Some(v) = opt_f64_ja(gobj, "contrast", "power_window.grade")? {
            check_range_ja("power_window.grade.contrast", v, -1.0, 1.0, "")?;
            g.contrast = v;
        }
        if let Some(v) = opt_f64_ja(gobj, "saturation", "power_window.grade")? {
            check_range_ja("power_window.grade.saturation", v, -1.0, 1.0, "")?;
            g.saturation = v;
        }
        if let Some(v) = opt_f64_ja(gobj, "temperature", "power_window.grade")? {
            check_range_ja("power_window.grade.temperature", v, -1.0, 1.0, "")?;
            g.temperature = v;
        }
        next.grade = g;
    }
    Ok(next)
}

fn merge_clip_lut_ja(
    timeline: &TimelineSequence,
    base: &ClipLutSpec,
    obj: &Map<String, Value>,
) -> Result<ClipLutSpec, AgentBridgeError> {
    validate_object_keys_ja("lut", obj, LUT_KEYS)?;
    let mut next = base.clone();
    if obj.contains_key("selected_lut_id") {
        let sel = opt_non_empty_ja(obj, "selected_lut_id", "lut")?;
        if let Some(ref lut_id) = sel {
            let exists = builtin_studio_lut_by_id(lut_id).is_some()
                || timeline.custom_luts.contains_key(lut_id);
            if !exists {
                let mut candidates: Vec<String> = vec![
                    "kodak-2383".to_string(),
                    "teal-orange".to_string(),
                    "fuji-eterna".to_string(),
                    "monochrome-noir".to_string(),
                    "warm-golden".to_string(),
                    "clean-commercial".to_string(),
                ];
                candidates.extend(timeline.custom_luts.keys().cloned());
                return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "LUT",
                    lut_id,
                    &candidates,
                    4,
                )));
            }
        }
        next.selected_lut_id = sel;
    }
    if let Some(v) = opt_f64_ja(obj, "intensity", "lut")? {
        check_range_ja("lut.intensity", v, 0.0, 1.0, "")?;
        next.intensity = v;
    }
    if let Some(v) = opt_bool_ja(obj, "bypassed", "lut")? {
        next.bypassed = v;
    }
    Ok(next)
}

fn parse_cel_timesheet_ja(obj: &Map<String, Value>) -> Result<CelTimesheetSpec, AgentBridgeError> {
    validate_object_keys_ja("timesheet", obj, &["fps", "total_frames", "layers"])?;
    let fps = opt_u32_ja(obj, "fps", "timesheet")?.ok_or_else(|| {
        AgentBridgeError::InvalidRequest(
            "timesheet の 'fps' を正の整数で指定してください".to_string(),
        )
    })?;
    if !(1..=240).contains(&fps) {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "timesheet.fps（{fps}）は 1〜240 の範囲で指定してください"
        )));
    }
    let total_frames = opt_u32_ja(obj, "total_frames", "timesheet")?.ok_or_else(|| {
        AgentBridgeError::InvalidRequest(
            "timesheet の 'total_frames' を正の整数で指定してください".to_string(),
        )
    })?;
    if total_frames == 0 || total_frames > MAX_XDTS_DURATION {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "timesheet.total_frames（{total_frames}）は 1〜{MAX_XDTS_DURATION} の範囲で指定してください"
        )));
    }
    let raw_layers = obj.get("layers").and_then(Value::as_array).ok_or_else(|| {
        AgentBridgeError::InvalidRequest(
            "timesheet の 'layers' は配列で指定してください".to_string(),
        )
    })?;

    let mut layers = Vec::with_capacity(raw_layers.len());
    for (idx, item) in raw_layers.iter().enumerate() {
        let ctx = format!("timesheet.layers[{idx}]");
        let lobj = item.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} はオブジェクトで指定してください"))
        })?;
        validate_object_keys_ja(&ctx, lobj, &["id", "name", "z_order", "cells", "exposures"])?;
        let id = required_non_empty_ja(lobj, "id")?.to_string();
        let name = required_non_empty_ja(lobj, "name")?.to_string();
        let z_order = match lobj.get("z_order") {
            None | Some(Value::Null) => idx as i32,
            Some(v) => v
                .as_i64()
                .and_then(|n| i32::try_from(n).ok())
                .ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "{ctx}.z_order は整数で指定してください"
                    ))
                })?,
        };
        let mut cells = BTreeMap::new();
        if let Some(cobj) = opt_object_ja(lobj, "cells", &ctx)? {
            for (k, v) in cobj {
                let path = v.as_str().ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "{ctx}.cells['{k}'] は文字列で指定してください"
                    ))
                })?;
                cells.insert(k.clone(), path.to_string());
            }
        }
        let mut exposures = Vec::new();
        if let Some(raw_exps) = lobj.get("exposures").filter(|v| !v.is_null()) {
            let earr = raw_exps.as_array().ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!(
                    "{ctx}.exposures は配列で指定してください"
                ))
            })?;
            for (e_idx, eitem) in earr.iter().enumerate() {
                let ectx = format!("{ctx}.exposures[{e_idx}]");
                let eobj = eitem.as_object().ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "{ectx} はオブジェクトで指定してください"
                    ))
                })?;
                validate_object_keys_ja(
                    &ectx,
                    eobj,
                    &["start_frame", "duration_frames", "cell_key", "hold"],
                )?;
                let start_frame = opt_u32_ja(eobj, "start_frame", &ectx)?.ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "{ectx} の 'start_frame' を非負整数で指定してください"
                    ))
                })?;
                let duration_frames =
                    opt_u32_ja(eobj, "duration_frames", &ectx)?.ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(format!(
                            "{ectx} の 'duration_frames' を正の整数で指定してください"
                        ))
                    })?;
                let cell_key = match eobj.get("cell_key") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(s)) if !s.trim().is_empty() => Some(s.clone()),
                    Some(Value::String(_)) => {
                        return Err(AgentBridgeError::InvalidRequest(format!(
                            "{ectx} の 'cell_key' は空文字以外の文字列または null で指定してください"
                        )));
                    }
                    Some(other) => {
                        return Err(AgentBridgeError::InvalidRequest(format!(
                            "{ectx} の 'cell_key' は文字列または null で指定してください（受け取った値: {other}）"
                        )));
                    }
                };
                let hold = opt_bool_ja(eobj, "hold", &ectx)?.unwrap_or(false);
                exposures.push(CelExposureRun {
                    start_frame,
                    duration_frames,
                    cell_key,
                    hold,
                });
            }
        }
        layers.push(CelSheetLayer {
            id,
            name,
            z_order,
            cells,
            exposures,
        });
    }

    let sheet = CelTimesheetSpec {
        fps,
        total_frames,
        layers,
    };
    validate_cel_timesheet_strict_ja(&sheet)?;
    Ok(sheet)
}

fn validate_cel_timesheet_strict_ja(sheet: &CelTimesheetSpec) -> Result<(), AgentBridgeError> {
    if sheet.layers.is_empty() {
        return Err(AgentBridgeError::InvalidRequest(
            "作画タイムシートには少なくとも 1 つのレイヤーが必要です".to_string(),
        ));
    }
    for layer in &sheet.layers {
        for (cell_key, asset_path) in &layer.cells {
            if cell_key.trim().is_empty() {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "レイヤー '{}' に空または空白のみのセル番号（cell_key）が含まれています",
                    layer.name
                )));
            }
            if asset_path.trim().is_empty() {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "レイヤー '{}' のセル '{cell_key}' の画像パスが空です",
                    layer.name
                )));
            }
        }
    }
    sheet
        .validate()
        .map_err(|err| AgentBridgeError::InvalidRequest(translate_cel_error_ja(&err)))
}

fn parse_cell_assets_map_ja(
    obj: &Map<String, Value>,
) -> Result<BTreeMap<String, BTreeMap<String, String>>, AgentBridgeError> {
    let mut out = BTreeMap::new();
    for (layer_id, val) in obj {
        if layer_id.trim().is_empty() {
            return Err(AgentBridgeError::InvalidRequest(
                "cell_assets のレイヤー ID は空文字にできません".to_string(),
            ));
        }
        let inner = val.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!(
                "cell_assets['{layer_id}'] はオブジェクト（セル番号 -> 画像パス）で指定してください"
            ))
        })?;
        let mut cell_map = BTreeMap::new();
        for (cell_key, path_val) in inner {
            if cell_key.trim().is_empty() {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "cell_assets['{layer_id}'] に空のセル番号が含まれています"
                )));
            }
            let path = path_val
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "cell_assets['{layer_id}']['{cell_key}'] には空でない画像パス文字列を指定してください"
                    ))
                })?;
            cell_map.insert(cell_key.clone(), path.to_string());
        }
        out.insert(layer_id.clone(), cell_map);
    }
    Ok(out)
}

fn translate_cel_error_ja(err: &TimelineError) -> String {
    let msg = err.to_string();
    if msg.contains("fps and total_frames") {
        "FPS と総コマ数は正の整数で指定してください".to_string()
    } else if msg.contains("layer id and name") {
        "レイヤー ID とレイヤー名は空文字にできません".to_string()
    } else if msg.contains("Duplicate timesheet layer id") {
        "タイムシート内に重複したレイヤー ID が含まれています".to_string()
    } else if msg.contains("Exposure duration must be positive") {
        "露出区間のコマ数（duration_frames）は 1 以上で指定してください".to_string()
    } else if msg.contains("exceeds total_frames") {
        "露出区間が総コマ数（total_frames）を超えています".to_string()
    } else if msg.contains("Overlapping exposures") {
        "同じレイヤー内で露出区間が重複しています".to_string()
    } else if msg.contains("Unknown cell key") {
        "セル表に存在しないセル番号（cell_key）が参照されています".to_string()
    } else if msg.contains("out of range") {
        "指定したコマ番号はタイムシートの範囲外です".to_string()
    } else if msg.contains("overflow") {
        "コマ範囲の計算が上限を超えました".to_string()
    } else if msg.contains("Invalid XDTS JSON") {
        "XDTS の JSON 形式が正しくありません".to_string()
    } else if msg.contains("timeTables") {
        "XDTS 内に有効な時間表（timeTables）が見つかりません".to_string()
    } else if msg.contains("no cell tracks") {
        "XDTS 内にセル列（fieldId: 0）が見つかりません".to_string()
    } else if msg.contains("empty") {
        "XDTS テキストまたは必須項目が空です".to_string()
    } else if msg.contains("duration") {
        "XDTS の総コマ数（duration）が不正です".to_string()
    } else if msg.contains("Duplicate XDTS frame") {
        "XDTS 内に同じコマ番号の指示が重複しています".to_string()
    } else if msg.contains("frame") {
        "XDTS のコマ番号が不正または範囲外です".to_string()
    } else {
        "作画タイムシートの指定が正しくありません".to_string()
    }
}

fn merge_karaoke_spec_ja(
    base: &KaraokeSubtitleSpec,
    obj: &Map<String, Value>,
) -> Result<KaraokeSubtitleSpec, AgentBridgeError> {
    validate_object_keys_ja("karaoke", obj, KARAOKE_KEYS)?;
    if obj.is_empty() {
        return Err(AgentBridgeError::InvalidRequest(
            "karaoke オブジェクトに更新項目を少なくとも 1 つ指定してください".to_string(),
        ));
    }
    let mut next = base.clone();
    // Normalize existing colors so comparisons stay case-insensitive.
    next.active_highlight_color = next.active_highlight_color.to_ascii_lowercase();
    next.active_pill_color = next.active_pill_color.to_ascii_lowercase();
    next.passed_color = next.passed_color.to_ascii_lowercase();
    if let Some(ref mut c) = next.active_glow_color {
        *c = c.to_ascii_lowercase();
    }
    if let Some(ref mut c) = next.box_border_color {
        *c = c.to_ascii_lowercase();
    }

    if obj.contains_key("preset_id") {
        next.preset_id = opt_non_empty_ja(obj, "preset_id", "karaoke")?;
    }
    if let Some(m) = opt_non_empty_ja(obj, "karaoke_mode", "karaoke")? {
        next.karaoke_mode = match m.as_str() {
            "off" => KaraokeMode::Off,
            "word" => KaraokeMode::Word,
            "char" => KaraokeMode::Char,
            "sweep" => KaraokeMode::Sweep,
            other => {
                return Err(invalid_choice_ja(
                    "karaoke.karaoke_mode",
                    other,
                    ALLOWED_KARAOKE_MODES,
                ))
            }
        };
    }
    if let Some(raw) = opt_str_raw_ja(obj, "active_highlight_color", "karaoke")? {
        next.active_highlight_color =
            normalize_strict_hex_lower_ja("karaoke.active_highlight_color", raw)?;
    }
    if let Some(raw) = opt_str_raw_ja(obj, "active_pill_color", "karaoke")? {
        next.active_pill_color = normalize_strict_hex_lower_ja("karaoke.active_pill_color", raw)?;
    }
    if let Some(v) = opt_f64_ja(obj, "active_pill_opacity", "karaoke")? {
        check_range_ja("karaoke.active_pill_opacity", v, 0.0, 1.0, "")?;
        next.active_pill_opacity = v;
    }
    if let Some(v) = opt_f64_ja(obj, "active_scale", "karaoke")? {
        check_range_ja("karaoke.active_scale", v, 1.0, 1.25, "")?;
        next.active_scale = v;
    }
    if obj.contains_key("active_glow_color") {
        next.active_glow_color = match obj.get("active_glow_color") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => Some(normalize_strict_hex_lower_ja("karaoke.active_glow_color", s)?),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "karaoke.active_glow_color は文字列または null で指定してください（受け取った値: {other}）"
                )))
            }
        };
    }
    if let Some(raw) = opt_str_raw_ja(obj, "passed_color", "karaoke")? {
        next.passed_color = normalize_strict_hex_lower_ja("karaoke.passed_color", raw)?;
    }
    if let Some(v) = opt_f64_ja(obj, "unreached_opacity", "karaoke")? {
        check_range_ja("karaoke.unreached_opacity", v, 0.2, 1.0, "")?;
        next.unreached_opacity = v;
    }
    if let Some(v) = opt_u32_ja(obj, "font_weight", "karaoke")? {
        if !(100..=900).contains(&v) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "'karaoke.font_weight'（{v}）は 100〜900 の範囲で指定してください"
            )));
        }
        next.font_weight = v as u16;
    }
    if let Some(v) = opt_f64_ja(obj, "letter_spacing_em", "karaoke")? {
        check_range_ja("karaoke.letter_spacing_em", v, -0.02, 0.3, "")?;
        next.letter_spacing_em = v;
    }
    if obj.contains_key("box_border_color") {
        next.box_border_color = match obj.get("box_border_color") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => Some(normalize_strict_hex_lower_ja("karaoke.box_border_color", s)?),
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "karaoke.box_border_color は文字列または null で指定してください（受け取った値: {other}）"
                )))
            }
        };
    }
    if let Some(v) = opt_u32_ja(obj, "box_border_radius_px", "karaoke")? {
        if v > 20 {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "'karaoke.box_border_radius_px'（{v}）は 0〜20 の範囲で指定してください"
            )));
        }
        next.box_border_radius_px = v;
    }
    if obj.contains_key("custom_token_weights") {
        next.custom_token_weights = match obj.get("custom_token_weights") {
            None | Some(Value::Null) => None,
            Some(Value::Array(arr)) => {
                let mut weights = Vec::with_capacity(arr.len());
                for (idx, item) in arr.iter().enumerate() {
                    let w = item.as_f64().filter(|n| n.is_finite()).ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(format!(
                            "karaoke.custom_token_weights[{idx}] は有限の数値で指定してください"
                        ))
                    })?;
                    check_range_ja(
                        &format!("karaoke.custom_token_weights[{idx}]"),
                        w,
                        0.1,
                        20.0,
                        "",
                    )?;
                    weights.push(w);
                }
                Some(weights)
            }
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "karaoke.custom_token_weights は数値配列または null で指定してください（受け取った値: {other}）"
                )))
            }
        };
    }
    Ok(next)
}

fn normalize_strict_hex_lower_ja(field: &str, raw: &str) -> Result<String, AgentBridgeError> {
    if raw.len() != 7 || !raw.starts_with('#') || !raw[1..].bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "'{field}' は厳密な #RRGGBB 形式で指定してください（例: '#ffea00'、受け取った値: '{raw}'）"
        )));
    }
    Ok(raw.to_ascii_lowercase())
}

fn karaoke_opt_eq(a: Option<&KaraokeSubtitleSpec>, b: Option<&KaraokeSubtitleSpec>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => {
            x.preset_id == y.preset_id
                && x.karaoke_mode == y.karaoke_mode
                && x.active_highlight_color
                    .eq_ignore_ascii_case(&y.active_highlight_color)
                && x.active_pill_color
                    .eq_ignore_ascii_case(&y.active_pill_color)
                && (x.active_pill_opacity - y.active_pill_opacity).abs() <= 1e-9
                && (x.active_scale - y.active_scale).abs() <= 1e-9
                && match (&x.active_glow_color, &y.active_glow_color) {
                    (None, None) => true,
                    (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
                    _ => false,
                }
                && x.passed_color.eq_ignore_ascii_case(&y.passed_color)
                && (x.unreached_opacity - y.unreached_opacity).abs() <= 1e-9
                && x.font_weight == y.font_weight
                && (x.letter_spacing_em - y.letter_spacing_em).abs() <= 1e-9
                && match (&x.box_border_color, &y.box_border_color) {
                    (None, None) => true,
                    (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
                    _ => false,
                }
                && x.box_border_radius_px == y.box_border_radius_px
                && match (&x.custom_token_weights, &y.custom_token_weights) {
                    (None, None) => true,
                    (Some(xs), Some(ys)) => {
                        xs.len() == ys.len()
                            && xs.iter().zip(ys.iter()).all(|(l, r)| (l - r).abs() <= 1e-9)
                    }
                    _ => false,
                }
        }
        _ => false,
    }
}

fn advanced_color_opt_eq(
    a: Option<&ClipAdvancedColorSpec>,
    b: Option<&ClipAdvancedColorSpec>,
) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => x == y,
        _ => false,
    }
}

fn collect_video_clip_ids(timeline: &TimelineSequence) -> Vec<String> {
    timeline
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Video)
        .flat_map(|t| t.clips.iter().map(|c| c.id.clone()))
        .collect()
}

fn require_video_clip_ja(
    timeline: &TimelineSequence,
    clip_id: &str,
    context: &str,
) -> Result<(), AgentBridgeError> {
    let trimmed = clip_id.trim();
    if trimmed.is_empty() {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{context} の 'clip_id' に空でない文字列を指定してください"
        )));
    }
    let video_clip_ids = collect_video_clip_ids(timeline);
    let Some((track, _)) = timeline.find_clip(trimmed) else {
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
                "{context}: 複合クリップ内部のクリップ '{trimmed}' は直接操作できません。{hint}"
            )));
        }
        return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
            "クリップ",
            trimmed,
            &video_clip_ids,
            3,
        )));
    };
    if track.kind != TrackKind::Video {
        let hint = if video_clip_ids.is_empty() {
            "映像トラックにクリップを追加してください".to_string()
        } else {
            format!("映像クリップ候補: {}", video_clip_ids.join(", "))
        };
        return Err(AgentBridgeError::InvalidRequest(format!(
            "{context} は映像トラックのクリップにのみ適用できます（'{trimmed}' は映像トラックではありません）。{hint}"
        )));
    }
    Ok(())
}

fn require_subtitle_cue_ja(
    timeline: &TimelineSequence,
    track_id: &str,
    cue_id: &str,
) -> Result<Option<KaraokeSubtitleSpec>, AgentBridgeError> {
    let sub_track_ids: Vec<String> = timeline
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Subtitle)
        .map(|t| t.id.clone())
        .collect();
    let Some(track) = timeline.tracks.iter().find(|t| t.id == track_id) else {
        return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
            "字幕トラック",
            track_id,
            &sub_track_ids,
            3,
        )));
    };
    if track.kind != TrackKind::Subtitle {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "強調字幕は字幕トラックにのみ設定できます（'{track_id}' は字幕トラックではありません）"
        )));
    }
    let cue_ids: Vec<String> = track.subtitle_cues.iter().map(|c| c.id.clone()).collect();
    let Some(cue) = track.subtitle_cues.iter().find(|c| c.id == cue_id) else {
        return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
            "字幕キュー",
            cue_id,
            &cue_ids,
            3,
        )));
    };
    Ok(cue.karaoke.clone())
}

fn parse_reframe_mode_ja(value: &str) -> Result<VideoAspectReframeMode, AgentBridgeError> {
    match value {
        "cover_crop" => Ok(VideoAspectReframeMode::CoverCrop),
        "blur_fill" => Ok(VideoAspectReframeMode::BlurFill),
        "contain_letterbox" => Ok(VideoAspectReframeMode::ContainLetterbox),
        other => Err(invalid_choice_ja(
            "reframe_mode",
            other,
            ALLOWED_REFRAME_MODES,
        )),
    }
}

fn map_cck_core_error(
    project_id: &str,
    executor: &ShitateyaMcpExecutor<'_>,
    err: CoreError,
    context: &str,
) -> AgentBridgeError {
    match err {
        CoreError::Timeline(TimelineError::ClipNotFound(missing_id)) => {
            let candidates = executor
                .app
                .get_timeline(project_id)
                .map(|seq| collect_video_clip_ids(&seq))
                .unwrap_or_default();
            AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "クリップ",
                &missing_id,
                &candidates,
                3,
            ))
        }
        CoreError::Timeline(TimelineError::TrackNotFound(missing_id)) => {
            let candidates: Vec<String> = executor
                .app
                .get_timeline(project_id)
                .map(|seq| seq.tracks.into_iter().map(|t| t.id).collect())
                .unwrap_or_default();
            AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "トラック",
                &missing_id,
                &candidates,
                3,
            ))
        }
        CoreError::Timeline(TimelineError::SubtitleCueNotFound(missing_id)) => {
            let candidates: Vec<String> = executor
                .app
                .get_timeline(project_id)
                .map(|seq| {
                    seq.tracks
                        .into_iter()
                        .flat_map(|t| t.subtitle_cues.into_iter().map(|c| c.id))
                        .collect()
                })
                .unwrap_or_default();
            AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "字幕キュー",
                &missing_id,
                &candidates,
                3,
            ))
        }
        CoreError::Timeline(TimelineError::InvalidSpec(ref _msg)) => {
            AgentBridgeError::InvalidRequest(format!("{context}の入力値が正しくありません"))
        }
        _ => AgentBridgeError::InvalidRequest(format!("{context}に失敗しました")),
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
        Some(Value::String(s)) if !s.trim().is_empty() => Ok(Some(s.trim().to_string())),
        Some(Value::String(_)) => Err(AgentBridgeError::InvalidRequest(format!(
            "{context} の '{key}' は空文字以外の文字列で指定してください"
        ))),
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "{context} の '{key}' は文字列で指定してください（受け取った値: {other}）"
        ))),
    }
}

fn opt_str_raw_ja<'a>(
    map: &'a Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<Option<&'a str>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.as_str())),
        Some(other) => Err(AgentBridgeError::InvalidRequest(format!(
            "{context} の '{key}' は文字列で指定してください（受け取った値: {other}）"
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
        Some(val) => val
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .map(Some)
            .ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!(
                    "{context} の '{key}' は非負整数で指定してください（受け取った値: {val}）"
                ))
            }),
    }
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
