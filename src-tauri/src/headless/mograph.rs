//! R2 motion graphics & R3 image sequence MCP/CLI tools (Issue #633):
//! - Parent/child hierarchy & anchor point (#486): `set_clip_parent_anchor`
//! - Trim Path / vector shape motion & tip marker (#485): `upsert_trim_path`, `remove_trim_path`
//! - Transparent PNG image sequence import/update/export (#489):
//!   `import_image_sequence`, `update_image_sequence`, `export_timeline_png_sequence`
//! - Read-only state inspection: `get_mograph_state`

use std::path::Path;

use serde_json::{json, Map, Value};
use shitateya_core::app::CoreError;
use shitateya_core::features::agent_bridge::domain::{
    format_missing_id_hint, suggest_candidates, AgentBridgeError,
};
use shitateya_core::features::timeline::adapters::scan_png_sequence_directory;
use shitateya_core::features::timeline::domain::{
    detect_parent_cycle, is_png_filename, parse_sequence_filename, validate_anchor_coords,
    ClipPlacementMode, ClipTransform, EasingKind, GapPolicy, ImageSequenceClipSpec,
    PngSequenceExportSpec, TimelineError, TimelineSequence, TrackKind, TrimPathAnchor,
    TrimPathLineCap, TrimPathLineJoin, TrimPathMarkerKind, TrimPathMarkerSpec, TrimPathOverlay,
    MAX_ANCHOR_COORD, MAX_TRIM_PATH_MARKER_SIZE_PX, MAX_TRIM_PATH_STROKE_WIDTH_PX,
    MIN_ANCHOR_COORD, MIN_TRIM_PATH_MARKER_SIZE_PX, MIN_TRIM_PATH_STROKE_WIDTH_PX,
};

use super::args::{
    opt_array, opt_bool, opt_f64, opt_object, opt_str, project_bundle_response, required_str,
};
use super::ShitateyaMcpExecutor;

const MIN_CUBIC_BEZIER_Y: f64 = -2.5;
const MAX_CUBIC_BEZIER_Y: f64 = 3.5;

const ALLOWED_EASINGS: &[&str] = &[
    "linear",
    "ease_in",
    "ease_out",
    "ease_in_out",
    "hold",
    "cubic_bezier",
];
const ALLOWED_LINE_CAPS: &[&str] = &["round", "butt", "square"];
const ALLOWED_LINE_JOINS: &[&str] = &["round", "miter", "bevel"];
const ALLOWED_MARKER_KINDS: &[&str] = &["none", "arrow", "pin", "circle", "image"];
const ALLOWED_GAP_POLICIES: &[&str] = &["leave_blank", "hold_previous", "substitute_path"];
const ALLOWED_PLACEMENT_MODES: &[&str] = &["append", "overlay", "exact"];

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "get_mograph_state" => executor.tool_get_mograph_state(project_path),
        "set_clip_parent_anchor" => executor.tool_set_clip_parent_anchor(project_path, args),
        "upsert_trim_path" => executor.tool_upsert_trim_path(project_path, args),
        "remove_trim_path" => executor.tool_remove_trim_path(project_path, args),
        "import_image_sequence" => executor.tool_import_image_sequence(project_path, args),
        "update_image_sequence" => executor.tool_update_image_sequence(project_path, args),
        "export_timeline_png_sequence" => {
            executor.tool_export_timeline_png_sequence(project_path, args)
        }
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_get_mograph_state(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_mograph_core_error(&project_id, self, err))?;
        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "clip_transform_hierarchy": timeline.clip_transform_hierarchy,
            "trim_paths": timeline.trim_paths,
            "clip_image_sequences": timeline.clip_image_sequences,
        }))
    }

    fn tool_set_clip_parent_anchor(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let clip_id = required_non_empty_ja(args, "clip_id")?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_mograph_core_error(&project_id, self, err))?;
        let (_, clip) = ensure_video_clip_ja(&timeline, clip_id, "clip_id", "支点・親子連動")?;

        let prev = timeline.clip_transform_hierarchy(clip_id);
        let anchor_x_arg = opt_f64_ja(args, "anchor_x", "set_clip_parent_anchor")?;
        let anchor_y_arg = opt_f64_ja(args, "anchor_y", "set_clip_parent_anchor")?;
        let has_anchor_update = anchor_x_arg.is_some() || anchor_y_arg.is_some();

        let preserve_visual_position = opt_bool(args, "preserve_visual_position")?.unwrap_or(true);
        let unparent_preserving_pose = opt_bool(args, "unparent_preserving_pose")?.unwrap_or(false);
        let preserve_visual_pose_arg = opt_bool(args, "preserve_visual_pose")?;
        let at_time_ms =
            opt_u32_ja(args, "at_time_ms", "set_clip_parent_anchor")?.unwrap_or(clip.start_ms);

        if unparent_preserving_pose && preserve_visual_pose_arg == Some(false) {
            return Err(AgentBridgeError::InvalidRequest(
                "unparent_preserving_pose: true と preserve_visual_pose: false は同時に指定できません"
                    .to_string(),
            ));
        }
        let preserve_visual_pose = if unparent_preserving_pose {
            true
        } else {
            preserve_visual_pose_arg.unwrap_or(true)
        };

        let parent_key_present = args.contains_key("parent_clip_id");
        if unparent_preserving_pose {
            if let Some(val) = args.get("parent_clip_id") {
                if !val.is_null() {
                    return Err(AgentBridgeError::InvalidRequest(
                        "unparent_preserving_pose: true を指定するときは parent_clip_id を同時に指定できません"
                            .to_string(),
                    ));
                }
            }
        }

        if !has_anchor_update && !parent_key_present && !unparent_preserving_pose {
            return Err(AgentBridgeError::InvalidRequest(
                "支点（anchor_x / anchor_y）または親クリップ（parent_clip_id / unparent_preserving_pose）を少なくとも 1 つ指定してください"
                    .to_string(),
            ));
        }

        let next_ax = anchor_x_arg.unwrap_or(prev.anchor_x);
        let next_ay = anchor_y_arg.unwrap_or(prev.anchor_y);
        if has_anchor_update {
            check_range_ja("anchor_x", next_ax, MIN_ANCHOR_COORD, MAX_ANCHOR_COORD, "")?;
            check_range_ja("anchor_y", next_ay, MIN_ANCHOR_COORD, MAX_ANCHOR_COORD, "")?;
            validate_anchor_coords(next_ax, next_ay).map_err(|err| {
                AgentBridgeError::InvalidRequest(format_timeline_error_ja(err, "支点座標"))
            })?;
        }

        let desired_parent: Option<Option<String>> = if unparent_preserving_pose {
            Some(None)
        } else if let Some(val) = args.get("parent_clip_id") {
            match val {
                Value::Null => Some(None),
                Value::String(raw) => {
                    let trimmed = raw.trim();
                    if trimmed.is_empty() {
                        return Err(AgentBridgeError::InvalidRequest(
                            "'parent_clip_id' は空にできません（連動を解除する場合は null または unparent_preserving_pose: true を指定してください）"
                                .to_string(),
                        ));
                    }
                    ensure_video_clip_ja(&timeline, trimmed, "parent_clip_id", "親クリップ")?;
                    detect_parent_cycle(clip_id, trimmed, |id| timeline.clip_parent_id(id))
                        .map_err(|err| {
                            AgentBridgeError::InvalidRequest(format_timeline_error_ja(
                                err,
                                "親子連動",
                            ))
                        })?;
                    Some(Some(trimmed.to_string()))
                }
                other => {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "'parent_clip_id' は文字列または null で指定してください（受け取った値: {other}）"
                    )));
                }
            }
        } else {
            None
        };

        let anchor_changed = has_anchor_update
            && ((next_ax - prev.anchor_x).abs() > 1e-9 || (next_ay - prev.anchor_y).abs() > 1e-9);
        let parent_changed = matches!(
            desired_parent,
            Some(ref target) if target.as_deref() != prev.parent_clip_id.as_deref()
        );

        if !anchor_changed && !parent_changed {
            let snapshot = self
                .app
                .get_project(&project_id)
                .map_err(|err| map_mograph_core_error(&project_id, self, err))?;
            return Ok(project_bundle_response(project_path, &snapshot, &timeline));
        }

        if anchor_changed {
            self.app
                .set_clip_anchor(
                    &project_id,
                    clip_id,
                    next_ax,
                    next_ay,
                    preserve_visual_position,
                    Some(at_time_ms),
                    &self.source,
                )
                .map_err(|err| map_mograph_core_error(&project_id, self, err))?;
        }
        if parent_changed {
            if let Some(target) = desired_parent {
                if unparent_preserving_pose {
                    self.app
                        .unparent_clip_preserving_pose(
                            &project_id,
                            clip_id,
                            at_time_ms,
                            &self.source,
                        )
                        .map_err(|err| map_mograph_core_error(&project_id, self, err))?;
                } else {
                    self.app
                        .set_clip_parent(
                            &project_id,
                            clip_id,
                            target,
                            preserve_visual_pose,
                            at_time_ms,
                            &self.source,
                        )
                        .map_err(|err| map_mograph_core_error(&project_id, self, err))?;
                }
            }
        }

        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &updated))
    }

    fn tool_upsert_trim_path(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let id = required_non_empty_ja(args, "id")?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_mograph_core_error(&project_id, self, err))?;

        let existing = timeline.trim_paths.iter().find(|item| item.id == id);
        let mut overlay = match existing {
            Some(current) => current.clone(),
            None => {
                let name = opt_str(args, "name")?
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(
                            "新規のパスのトリミング作成時は空でない 'name' を指定してください"
                                .to_string(),
                        )
                    })?
                    .to_string();
                let start_ms =
                    opt_u32_ja(args, "start_ms", "upsert_trim_path")?.ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(
                            "新規のパスのトリミング作成時は 'start_ms' を指定してください"
                                .to_string(),
                        )
                    })?;
                let duration_ms =
                    opt_u32_ja(args, "duration_ms", "upsert_trim_path")?.ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(
                            "新規のパスのトリミング作成時は 'duration_ms' を指定してください"
                                .to_string(),
                        )
                    })?;
                let anchor_values = opt_array(args, "anchors")?.ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(
                        "新規のパスのトリミング作成時は 2 点以上の 'anchors' を指定してください"
                            .to_string(),
                    )
                })?;
                let anchors = parse_trim_path_anchors_ja(anchor_values)?;
                TrimPathOverlay {
                    id: id.to_string(),
                    name,
                    enabled: true,
                    start_ms,
                    duration_ms,
                    draw_duration_ms: None,
                    trim_start_pct: 0.0,
                    trim_end_pct: 1.0,
                    easing: EasingKind::Linear,
                    anchors,
                    closed: false,
                    stroke_color_hex: "#38bdf8".to_string(),
                    stroke_width_px: 8.0,
                    line_cap: TrimPathLineCap::Round,
                    line_join: TrimPathLineJoin::Round,
                    opacity: 1.0,
                    dashed: false,
                    dash_length_px: 18.0,
                    dash_gap_px: 12.0,
                    marker: TrimPathMarkerSpec::default(),
                }
            }
        };

        if let Some(name) = opt_str(args, "name")? {
            if name.trim().is_empty() {
                return Err(AgentBridgeError::InvalidRequest(
                    "パスのトリミングの 'name' は空にできません".to_string(),
                ));
            }
            overlay.name = name.trim().to_string();
        }
        if let Some(enabled) = opt_bool(args, "enabled")? {
            overlay.enabled = enabled;
        }
        if let Some(start_ms) = opt_u32_ja(args, "start_ms", "upsert_trim_path")? {
            overlay.start_ms = start_ms;
        }
        if let Some(duration_ms) = opt_u32_ja(args, "duration_ms", "upsert_trim_path")? {
            overlay.duration_ms = duration_ms;
        }
        if overlay.duration_ms == 0 {
            return Err(AgentBridgeError::InvalidRequest(
                "duration_ms は 1ms 以上で指定してください".to_string(),
            ));
        }

        if let Some(val) = args.get("draw_duration_ms") {
            match val {
                Value::Null => overlay.draw_duration_ms = None,
                other => {
                    let Some(draw_ms) = other.as_u64().and_then(|n| u32::try_from(n).ok()) else {
                        return Err(AgentBridgeError::InvalidRequest(format!(
                            "'draw_duration_ms' は 1 以上の整数または null で指定してください（受け取った値: {other}）"
                        )));
                    };
                    if draw_ms == 0 {
                        return Err(AgentBridgeError::InvalidRequest(
                            "'draw_duration_ms' は 1ms 以上で指定してください".to_string(),
                        ));
                    }
                    overlay.draw_duration_ms = Some(draw_ms);
                }
            }
        }
        if let Some(draw_ms) = overlay.draw_duration_ms {
            if draw_ms == 0 || draw_ms > overlay.duration_ms {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "'draw_duration_ms'（{draw_ms}ms）は 1〜{}ms（duration_ms 以下）の範囲で指定してください",
                    overlay.duration_ms
                )));
            }
        }

        if let Some(trim_start) = opt_f64(args, "trim_start_pct")? {
            check_range_ja("trim_start_pct", trim_start, 0.0, 1.0, "")?;
            overlay.trim_start_pct = trim_start;
        }
        if let Some(trim_end) = opt_f64(args, "trim_end_pct")? {
            check_range_ja("trim_end_pct", trim_end, 0.0, 1.0, "")?;
            overlay.trim_end_pct = trim_end;
        }
        if overlay.trim_end_pct < overlay.trim_start_pct {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "'trim_end_pct'（{}）は 'trim_start_pct'（{}）以上にしてください",
                overlay.trim_end_pct, overlay.trim_start_pct
            )));
        }

        if args.get("easing").is_some_and(|v| !v.is_null())
            || args.get("bezier").is_some_and(|v| !v.is_null())
        {
            overlay.easing = parse_easing_ja(args, "upsert_trim_path")?;
        }

        if existing.is_some() {
            if let Some(anchor_values) = opt_array(args, "anchors")? {
                overlay.anchors = parse_trim_path_anchors_ja(anchor_values)?;
            }
        }

        if let Some(closed) = opt_bool(args, "closed")? {
            overlay.closed = closed;
        }
        if let Some(color) = opt_str(args, "stroke_color_hex")? {
            validate_trim_path_hex_ja("stroke_color_hex", color)?;
            overlay.stroke_color_hex = color.trim().to_string();
        }
        if let Some(width) = opt_f64(args, "stroke_width_px")? {
            check_range_ja(
                "stroke_width_px",
                width,
                MIN_TRIM_PATH_STROKE_WIDTH_PX,
                MAX_TRIM_PATH_STROKE_WIDTH_PX,
                "px",
            )?;
            overlay.stroke_width_px = width;
        }
        if let Some(cap_raw) = opt_str(args, "line_cap")? {
            overlay.line_cap = parse_line_cap_ja(cap_raw)?;
        }
        if let Some(join_raw) = opt_str(args, "line_join")? {
            overlay.line_join = parse_line_join_ja(join_raw)?;
        }
        if let Some(opacity) = opt_f64(args, "opacity")? {
            check_range_ja("opacity", opacity, 0.0, 1.0, "")?;
            overlay.opacity = opacity;
        }
        if let Some(dashed) = opt_bool(args, "dashed")? {
            overlay.dashed = dashed;
        }
        if let Some(dash_len) = opt_f64(args, "dash_length_px")? {
            if !dash_len.is_finite() || dash_len <= 0.0 {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "'dash_length_px'（{dash_len}）は 0 より大きい数値で指定してください"
                )));
            }
            overlay.dash_length_px = dash_len;
        }
        if let Some(dash_gap) = opt_f64(args, "dash_gap_px")? {
            if !dash_gap.is_finite() || dash_gap <= 0.0 {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "'dash_gap_px'（{dash_gap}）は 0 より大きい数値で指定してください"
                )));
            }
            overlay.dash_gap_px = dash_gap;
        }
        if overlay.dashed && (overlay.dash_length_px <= 0.0 || overlay.dash_gap_px <= 0.0) {
            return Err(AgentBridgeError::InvalidRequest(
                "破線表示（dashed: true）では 'dash_length_px' と 'dash_gap_px' を 0 より大きい値にしてください"
                    .to_string(),
            ));
        }

        if let Some(marker_obj) = opt_object(args, "marker")? {
            merge_trim_path_marker_ja(&mut overlay.marker, marker_obj)?;
        }
        validate_trim_path_marker_ja(&overlay.marker)?;

        self.app
            .upsert_trim_path(&project_id, overlay, &self.source)
            .map_err(|err| map_mograph_core_error(&project_id, self, err))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &updated))
    }

    fn tool_remove_trim_path(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let trim_path_id = required_non_empty_ja(args, "trim_path_id")?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_mograph_core_error(&project_id, self, err))?;
        if !timeline
            .trim_paths
            .iter()
            .any(|item| item.id == trim_path_id)
        {
            let existing_ids: Vec<String> = timeline
                .trim_paths
                .iter()
                .map(|item| item.id.clone())
                .collect();
            return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "パスのトリミング",
                trim_path_id,
                &existing_ids,
                3,
            )));
        }
        self.app
            .remove_trim_path(&project_id, trim_path_id, &self.source)
            .map_err(|err| map_mograph_core_error(&project_id, self, err))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &updated))
    }

    fn tool_import_image_sequence(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = required_non_empty_ja(args, "track_id")?;
        let clip_id = required_non_empty_ja(args, "clip_id")?;
        let name = required_non_empty_ja(args, "name")?;

        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_mograph_core_error(&project_id, self, err))?;

        let Some(track) = timeline.tracks.iter().find(|t| t.id == track_id) else {
            let track_ids: Vec<String> = timeline.tracks.iter().map(|t| t.id.clone()).collect();
            return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "トラック",
                track_id,
                &track_ids,
                3,
            )));
        };
        if track.kind != TrackKind::Video {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "連番PNGクリップは映像トラックにのみ配置できます（'{track_id}' は映像トラックではありません）"
            )));
        }
        if timeline.find_clip(clip_id).is_some() {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "クリップID '{clip_id}' はすでにタイムラインに存在します。別の識別子を指定してください"
            )));
        }

        let paths_opt = opt_array(args, "paths")?;
        let dir_opt = opt_str(args, "dir_path")?;
        match (paths_opt.is_some(), dir_opt.is_some()) {
            (false, false) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "'paths'（ファイル配列）または 'dir_path'（フォルダパス）のいずれか一方を指定してください"
                        .to_string(),
                ));
            }
            (true, true) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "'paths' と 'dir_path' は同時に指定できません。どちらか一方を指定してください"
                        .to_string(),
                ));
            }
            _ => {}
        }

        let gap_policy = match opt_str(args, "gap_policy")? {
            Some(raw) => parse_gap_policy_ja(raw)?,
            None => GapPolicy::LeaveBlank,
        };
        let substitute_path = match args.get("substitute_path") {
            None | Some(Value::Null) => None,
            Some(Value::String(raw)) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Err(AgentBridgeError::InvalidRequest(
                        "'substitute_path' は空にできません".to_string(),
                    ));
                }
                if !Path::new(trimmed).is_file() {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "差し替え用PNG画像が見つかりません: {trimmed}"
                    )));
                }
                Some(trimmed.to_string())
            }
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "'substitute_path' は文字列または null で指定してください（受け取った値: {other}）"
                )));
            }
        };

        let start_frame = opt_u64_ja(args, "start_frame", "import_image_sequence")?.unwrap_or(0);
        let placement_mode = match opt_str(args, "placement_mode")? {
            Some(raw) => parse_placement_mode_ja(raw)?,
            None => ClipPlacementMode::Exact,
        };
        let transform = match opt_object(args, "transform")? {
            Some(obj) => Some(parse_clip_transform_ja(obj)?),
            None => None,
        };

        if let Some(arr) = paths_opt {
            if arr.is_empty() {
                return Err(AgentBridgeError::InvalidRequest(
                    "連番PNGの読み込みには 'paths' に 1 枚以上の PNG ファイルパスを指定してください"
                        .to_string(),
                ));
            }
            let mut paths = Vec::with_capacity(arr.len());
            for (idx, item) in arr.iter().enumerate() {
                let Some(raw) = item.as_str() else {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "'paths[{idx}]' は文字列で指定してください（受け取った値: {item}）"
                    )));
                };
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "'paths[{idx}]' は空にできません"
                    )));
                }
                if !Path::new(trimmed).is_file() {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "連番PNGファイルが見つかりません: {trimmed}"
                    )));
                }
                if !is_png_filename(trimmed) {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "連番素材は PNG ファイルのみ指定できます: {trimmed}"
                    )));
                }
                if parse_sequence_filename(trimmed).is_none() {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "番号付きの PNG ファイル名として解析できません: {trimmed}"
                    )));
                }
                paths.push(trimmed.to_string());
            }
            // Pre-validate full spec (duplicates, missing_indices vs substitute_path) before mutating
            ImageSequenceClipSpec::from_paths(&paths, gap_policy, substitute_path.clone())
                .map_err(|err| {
                    AgentBridgeError::InvalidRequest(format_timeline_error_ja(err, "連番PNG"))
                })?;

            self.app
                .import_image_sequence_clip_from_paths(
                    &project_id,
                    track_id,
                    clip_id.to_string(),
                    name.to_string(),
                    &paths,
                    gap_policy,
                    substitute_path,
                    start_frame,
                    placement_mode,
                    transform,
                    &self.source,
                )
                .map_err(|err| map_mograph_core_error(&project_id, self, err))?;
        } else if let Some(dir_raw) = dir_opt {
            let trimmed_dir = dir_raw.trim();
            if trimmed_dir.is_empty() {
                return Err(AgentBridgeError::InvalidRequest(
                    "'dir_path' は空にできません".to_string(),
                ));
            }
            scan_png_sequence_directory(
                Path::new(trimmed_dir),
                gap_policy,
                substitute_path.clone(),
            )
            .map_err(|err| {
                AgentBridgeError::InvalidRequest(format_timeline_error_ja(err, "連番PNG"))
            })?;

            self.app
                .import_image_sequence_clip_from_dir(
                    &project_id,
                    track_id,
                    clip_id.to_string(),
                    name.to_string(),
                    trimmed_dir,
                    gap_policy,
                    substitute_path,
                    start_frame,
                    placement_mode,
                    transform,
                    &self.source,
                )
                .map_err(|err| map_mograph_core_error(&project_id, self, err))?;
        }

        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &updated))
    }

    fn tool_update_image_sequence(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let clip_id = required_non_empty_ja(args, "clip_id")?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_mograph_core_error(&project_id, self, err))?;

        let Some(current_spec) = timeline.clip_image_sequence(clip_id) else {
            let seq_ids: Vec<String> = timeline.clip_image_sequences.keys().cloned().collect();
            if timeline.find_clip(clip_id).is_some() {
                let hint = if seq_ids.is_empty() {
                    String::new()
                } else {
                    format!("（利用可能な連番クリップ: {}）", seq_ids.join(", "))
                };
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "クリップ '{clip_id}' は連番PNG素材ではありません{hint}"
                )));
            }
            let clip_ids: Vec<String> = timeline
                .tracks
                .iter()
                .flat_map(|t| t.clips.iter().map(|c| c.id.clone()))
                .collect();
            return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "連番PNGクリップ",
                clip_id,
                if seq_ids.is_empty() {
                    &clip_ids
                } else {
                    &seq_ids
                },
                3,
            )));
        };

        let gap_policy_arg = match opt_str(args, "gap_policy")? {
            Some(raw) => Some(parse_gap_policy_ja(raw)?),
            None => None,
        };
        let sub_key_present = args.contains_key("substitute_path");
        let substitute_arg: Option<Option<String>> = if sub_key_present {
            match args.get("substitute_path") {
                Some(Value::Null) => Some(None),
                Some(Value::String(raw)) => {
                    let trimmed = raw.trim();
                    if trimmed.is_empty() {
                        return Err(AgentBridgeError::InvalidRequest(
                            "'substitute_path' は空にできません".to_string(),
                        ));
                    }
                    if !Path::new(trimmed).is_file() {
                        return Err(AgentBridgeError::InvalidRequest(format!(
                            "差し替え用PNG画像が見つかりません: {trimmed}"
                        )));
                    }
                    Some(Some(trimmed.to_string()))
                }
                Some(other) => {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "'substitute_path' は文字列または null で指定してください（受け取った値: {other}）"
                    )));
                }
                None => None,
            }
        } else {
            None
        };

        let replace_num = opt_u64_ja(args, "replace_frame_number", "update_image_sequence")?;
        let replace_path_raw = opt_str(args, "replace_frame_path")?;
        if replace_num.is_some() != replace_path_raw.is_some() {
            return Err(AgentBridgeError::InvalidRequest(
                "フレームを差し替える場合は 'replace_frame_number' と 'replace_frame_path' の両方を指定してください"
                    .to_string(),
            ));
        }
        let replace_pair = match (replace_num, replace_path_raw) {
            (Some(num), Some(path_raw)) => {
                let trimmed = path_raw.trim();
                if num < current_spec.start_number || num > current_spec.end_number {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "差し替え対象の番号 {num} は連番範囲 {}..={} の外です",
                        current_spec.start_number, current_spec.end_number
                    )));
                }
                if trimmed.is_empty() {
                    return Err(AgentBridgeError::InvalidRequest(
                        "'replace_frame_path' は空にできません".to_string(),
                    ));
                }
                if !Path::new(trimmed).is_file() {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "差し替え用フレームPNGが見つかりません: {trimmed}"
                    )));
                }
                Some((num, trimmed.to_string()))
            }
            _ => None,
        };

        if gap_policy_arg.is_none() && !sub_key_present && replace_pair.is_none() {
            return Err(AgentBridgeError::InvalidRequest(
                "更新する項目（gap_policy / substitute_path / replace_frame_number + replace_frame_path）を少なくとも 1 つ指定してください"
                    .to_string(),
            ));
        }

        let effective_policy = gap_policy_arg.unwrap_or(current_spec.gap_policy);
        let remaining_missing = current_spec
            .missing_indices
            .iter()
            .any(|&idx| replace_pair.as_ref().is_none_or(|(n, _)| *n != idx));

        if effective_policy == GapPolicy::SubstitutePath && remaining_missing {
            let explicit_null_sub = matches!(substitute_arg, Some(None));
            let effective_sub = match &substitute_arg {
                Some(Some(p)) => Some(p.as_str()),
                Some(None) => None,
                None => current_spec.substitute_path.as_deref(),
            };
            if explicit_null_sub || effective_sub.is_none_or(|p| p.trim().is_empty()) {
                return Err(AgentBridgeError::InvalidRequest(
                    "欠番を「指定画像で補う」（substitute_path）にする場合は有効な 'substitute_path' を指定してください"
                        .to_string(),
                ));
            }
        }

        let new_sub_value = match &substitute_arg {
            Some(Some(p)) => Some(p.clone()),
            _ => None,
        };
        let policy_changed = (gap_policy_arg.is_some()
            && effective_policy != current_spec.gap_policy)
            || matches!(
                &new_sub_value,
                Some(p)
                    if !current_spec
                        .substitute_path
                        .as_deref()
                        .is_some_and(|existing| same_file_path(existing, p, project_path))
            );
        let frame_changed = replace_pair.is_some();

        if !frame_changed && !policy_changed {
            let snapshot = self
                .app
                .get_project(&project_id)
                .map_err(|err| map_mograph_core_error(&project_id, self, err))?;
            return Ok(project_bundle_response(project_path, &snapshot, &timeline));
        }

        if let Some((num, path)) = replace_pair {
            self.app
                .replace_clip_image_sequence_frame(&project_id, clip_id, num, path, &self.source)
                .map_err(|err| map_mograph_core_error(&project_id, self, err))?;
        }
        if policy_changed {
            self.app
                .set_clip_image_sequence_gap_policy(
                    &project_id,
                    clip_id,
                    effective_policy,
                    new_sub_value,
                    &self.source,
                )
                .map_err(|err| map_mograph_core_error(&project_id, self, err))?;
        }

        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &updated))
    }

    fn tool_export_timeline_png_sequence(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_mograph_core_error(&project_id, self, err))?;

        let output_dir = required_non_empty_ja(args, "output_dir")?;
        let prefix = match args.get("prefix") {
            None | Some(Value::Null) => "frame_".to_string(),
            Some(Value::String(raw)) => {
                if raw.trim().is_empty() {
                    return Err(AgentBridgeError::InvalidRequest(
                        "'prefix' は空にできません".to_string(),
                    ));
                }
                if raw.contains('/') || raw.contains('\\') || raw.contains("..") {
                    return Err(AgentBridgeError::InvalidRequest(
                        "'prefix' にパス区切り文字（/ や \\）や '..' は使用できません".to_string(),
                    ));
                }
                raw.clone()
            }
            Some(other) => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "'prefix' は文字列で指定してください（受け取った値: {other}）"
                )));
            }
        };
        let start_number =
            opt_u64_ja(args, "start_number", "export_timeline_png_sequence")?.unwrap_or(1);
        let pad_width_u32 =
            opt_u32_ja(args, "pad_width", "export_timeline_png_sequence")?.unwrap_or(4);
        if pad_width_u32 > 12 {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "'pad_width'（{pad_width_u32}）は 0〜12 の範囲で指定してください"
            )));
        }
        let pad_width = pad_width_u32 as usize;

        let width = opt_u32_ja(args, "width", "export_timeline_png_sequence")?;
        let height = opt_u32_ja(args, "height", "export_timeline_png_sequence")?;
        match (width, height) {
            (Some(_), None) | (None, Some(_)) => {
                return Err(AgentBridgeError::InvalidRequest(
                    "書き出し解像度を指定する場合は 'width' と 'height' の両方を指定してください"
                        .to_string(),
                ));
            }
            (Some(w), Some(h)) => {
                if !(16..=7_680).contains(&w) || !(16..=7_680).contains(&h) {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "書き出し解像度（{w}x{h}）は 16〜7680 の範囲で指定してください"
                    )));
                }
            }
            (None, None) => {}
        }

        let start_frame = opt_u64_ja(args, "start_frame", "export_timeline_png_sequence")?;
        let end_frame = opt_u64_ja(args, "end_frame", "export_timeline_png_sequence")?;
        let total_frames = timeline.expanded_for_evaluation().total_frames().max(1);
        let effective_start = start_frame.unwrap_or(0);
        let effective_end = end_frame.unwrap_or(total_frames);
        if effective_end <= effective_start {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "書き出しフレーム範囲が空または不正です（開始: {effective_start}, 終了: {effective_end}）"
            )));
        }

        let transparent_background = opt_bool(args, "transparent_background")?.unwrap_or(true);
        let background_hex = match opt_str(args, "background_hex")? {
            None => None,
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Err(AgentBridgeError::InvalidRequest(
                        "'background_hex' は空にできません".to_string(),
                    ));
                }
                if !trimmed.eq_ignore_ascii_case("transparent") {
                    validate_trim_path_hex_ja("background_hex", trimmed)?;
                }
                Some(trimmed.to_string())
            }
        };

        let spec = PngSequenceExportSpec {
            output_dir: output_dir.to_string(),
            prefix,
            start_number,
            pad_width,
            width,
            height,
            start_frame,
            end_frame,
            transparent_background,
            background_hex,
        };
        let outcome = self
            .app
            .export_timeline_png_sequence(&project_id, &spec)
            .map_err(|err| map_mograph_core_error(&project_id, self, err))?;

        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "outcome": outcome,
        }))
    }
}

fn map_mograph_core_error(
    project_id: &str,
    executor: &ShitateyaMcpExecutor<'_>,
    err: CoreError,
) -> AgentBridgeError {
    match err {
        CoreError::Timeline(TimelineError::InvalidSpec(msg)) => {
            AgentBridgeError::InvalidRequest(translate_known_english_ja(&msg, "設定"))
        }
        CoreError::Timeline(TimelineError::NotFound(msg)) => {
            AgentBridgeError::InvalidRequest(translate_known_english_ja(&msg, "対象"))
        }
        CoreError::Timeline(TimelineError::Export(msg)) => {
            AgentBridgeError::InvalidRequest(translate_known_english_ja(&msg, "書き出し"))
        }
        CoreError::Timeline(TimelineError::Storage(msg)) => {
            AgentBridgeError::InvalidRequest(translate_known_english_ja(&msg, "読み込み"))
        }
        other => executor.map_core_error(project_id, other),
    }
}

fn format_timeline_error_ja(err: TimelineError, context: &str) -> String {
    match err {
        TimelineError::InvalidSpec(msg)
        | TimelineError::NotFound(msg)
        | TimelineError::Export(msg)
        | TimelineError::Storage(msg) => translate_known_english_ja(&msg, context),
        other => translate_known_english_ja(&other.to_string(), context),
    }
}

fn same_file_path(existing: &str, candidate: &str, project_path: &str) -> bool {
    if existing == candidate {
        return true;
    }
    let resolve = |raw: &str| {
        let p = Path::new(raw);
        if p.is_absolute() || p.is_file() {
            return std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        }
        let joined = Path::new(project_path)
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join(p);
        std::fs::canonicalize(&joined).unwrap_or(joined)
    };
    resolve(existing) == resolve(candidate)
}

fn translate_known_english_ja(msg: &str, context: &str) -> String {
    if msg
        .chars()
        .any(|c| ('\u{3040}'..='\u{30ff}').contains(&c) || ('\u{4e00}'..='\u{9fff}').contains(&c))
    {
        return msg.to_string();
    }
    if msg.contains("Clip id already exists") {
        return "指定したクリップIDはすでに存在します。別の識別子を指定してください".to_string();
    }
    if msg.contains("Cannot place media clip on subtitle track") {
        return "字幕トラックには連番PNGクリップを配置できません".to_string();
    }
    if msg.contains("Frame-based timing applies to video tracks only") {
        return "連番PNGクリップは映像トラックにのみ配置できます".to_string();
    }
    if msg.contains("TrimPathOverlay not found") {
        return "指定されたパスのトリミング演出が見つかりません".to_string();
    }
    if msg.contains("Invalid image sequence gap policy") {
        return "欠番処理方針が無効です。指定可能: leave_blank, hold_previous, substitute_path"
            .to_string();
    }
    format!("{context}の処理に失敗しました。入力値を確認してください")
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

fn ensure_video_clip_ja<'a>(
    timeline: &'a TimelineSequence,
    clip_id: &str,
    field: &str,
    feature_label: &str,
) -> Result<
    (
        &'a shitateya_core::features::timeline::domain::TimelineTrack,
        &'a shitateya_core::features::timeline::domain::TimelineClip,
    ),
    AgentBridgeError,
> {
    let Some((track, clip)) = timeline.find_clip(clip_id) else {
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
    Ok((track, clip))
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

fn opt_u64_ja(
    map: &Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<Option<u64>, AgentBridgeError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(val) => val.as_u64().map(Some).ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!(
                "{context} の '{key}' は 0 以上の整数で指定してください（受け取った値: {val}）"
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

/// Strictly validates `#RRGGBB` or `#RRGGBBAA` (matching `parse_trim_path_hex_rgba`, which rejects `#RGB`).
fn validate_trim_path_hex_ja(field: &str, raw: &str) -> Result<(), AgentBridgeError> {
    let trimmed = raw.trim();
    let Some(digits) = trimmed.strip_prefix('#') else {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "'{field}'（'{raw}'）は '#' で始まる #RRGGBB / #RRGGBBAA 形式で指定してください（3 桁 #RGB は不可）"
        )));
    };
    if !matches!(digits.len(), 6 | 8) || !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "'{field}'（'{raw}'）は #RRGGBB / #RRGGBBAA 形式で指定してください（3 桁 #RGB は不可）"
        )));
    }
    Ok(())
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
    if map.contains_key("bezier") && !matches!(map.get("bezier"), Some(Value::Null)) {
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
        other => Err(invalid_choice_ja("easing", other, ALLOWED_EASINGS)),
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
    check_range_ja("bezier[0]", pts[0], 0.0, 1.0, "")?;
    check_range_ja(
        "bezier[1]",
        pts[1],
        MIN_CUBIC_BEZIER_Y,
        MAX_CUBIC_BEZIER_Y,
        "",
    )?;
    check_range_ja("bezier[2]", pts[2], 0.0, 1.0, "")?;
    check_range_ja(
        "bezier[3]",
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

fn parse_line_cap_ja(raw: &str) -> Result<TrimPathLineCap, AgentBridgeError> {
    match raw {
        "round" => Ok(TrimPathLineCap::Round),
        "butt" => Ok(TrimPathLineCap::Butt),
        "square" => Ok(TrimPathLineCap::Square),
        other => Err(invalid_choice_ja("line_cap", other, ALLOWED_LINE_CAPS)),
    }
}

fn parse_line_join_ja(raw: &str) -> Result<TrimPathLineJoin, AgentBridgeError> {
    match raw {
        "round" => Ok(TrimPathLineJoin::Round),
        "miter" => Ok(TrimPathLineJoin::Miter),
        "bevel" => Ok(TrimPathLineJoin::Bevel),
        other => Err(invalid_choice_ja("line_join", other, ALLOWED_LINE_JOINS)),
    }
}

fn parse_marker_kind_ja(raw: &str) -> Result<TrimPathMarkerKind, AgentBridgeError> {
    match raw {
        "none" => Ok(TrimPathMarkerKind::None),
        "arrow" => Ok(TrimPathMarkerKind::Arrow),
        "pin" => Ok(TrimPathMarkerKind::Pin),
        "circle" => Ok(TrimPathMarkerKind::Circle),
        "image" => Ok(TrimPathMarkerKind::Image),
        other => Err(invalid_choice_ja(
            "marker.kind",
            other,
            ALLOWED_MARKER_KINDS,
        )),
    }
}

fn parse_gap_policy_ja(raw: &str) -> Result<GapPolicy, AgentBridgeError> {
    match raw {
        "leave_blank" => Ok(GapPolicy::LeaveBlank),
        "hold_previous" => Ok(GapPolicy::HoldPrevious),
        "substitute_path" => Ok(GapPolicy::SubstitutePath),
        other => Err(invalid_choice_ja("gap_policy", other, ALLOWED_GAP_POLICIES)),
    }
}

fn parse_placement_mode_ja(raw: &str) -> Result<ClipPlacementMode, AgentBridgeError> {
    match raw {
        "append" => Ok(ClipPlacementMode::Append),
        "overlay" => Ok(ClipPlacementMode::Overlay),
        "exact" => Ok(ClipPlacementMode::Exact),
        other => Err(invalid_choice_ja(
            "placement_mode",
            other,
            ALLOWED_PLACEMENT_MODES,
        )),
    }
}

fn parse_trim_path_anchors_ja(values: &[Value]) -> Result<Vec<TrimPathAnchor>, AgentBridgeError> {
    if values.len() < 2 {
        return Err(AgentBridgeError::InvalidRequest(
            "パスのトリミングの 'anchors' には 2 点以上の頂点を指定してください".to_string(),
        ));
    }
    let mut out = Vec::with_capacity(values.len());
    for (idx, item) in values.iter().enumerate() {
        let ctx = format!("anchors[{idx}]");
        let obj = item.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} はオブジェクトで指定してください"))
        })?;
        validate_object_keys_ja(
            &ctx,
            obj,
            &[
                "x",
                "y",
                "handle_in_x",
                "handle_in_y",
                "handle_out_x",
                "handle_out_y",
            ],
        )?;
        let x = opt_f64_ja(obj, "x", &ctx)?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} には 'x' が必須です"))
        })?;
        let y = opt_f64_ja(obj, "y", &ctx)?.ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format!("{ctx} には 'y' が必須です"))
        })?;
        check_range_ja(&format!("{ctx}.x"), x, -0.5, 1.5, "")?;
        check_range_ja(&format!("{ctx}.y"), y, -0.5, 1.5, "")?;

        let opt_handle = |key: &str| -> Result<Option<f64>, AgentBridgeError> {
            let v = opt_f64_ja(obj, key, &ctx)?;
            if let Some(num) = v {
                check_range_ja(&format!("{ctx}.{key}"), num, -0.5, 1.5, "")?;
            }
            Ok(v)
        };
        out.push(TrimPathAnchor {
            x,
            y,
            handle_in_x: opt_handle("handle_in_x")?,
            handle_in_y: opt_handle("handle_in_y")?,
            handle_out_x: opt_handle("handle_out_x")?,
            handle_out_y: opt_handle("handle_out_y")?,
        });
    }
    Ok(out)
}

fn merge_trim_path_marker_ja(
    marker: &mut TrimPathMarkerSpec,
    patch: &Map<String, Value>,
) -> Result<(), AgentBridgeError> {
    validate_object_keys_ja(
        "marker",
        patch,
        &[
            "kind",
            "size_px",
            "color_hex",
            "border_color_hex",
            "image_path",
            "orient_to_path",
            "rotation_offset_deg",
            "visible_at_start",
        ],
    )?;
    if let Some(val) = patch.get("kind") {
        let Some(raw) = val.as_str() else {
            return Err(AgentBridgeError::InvalidRequest(
                "'marker.kind' は文字列で指定してください".to_string(),
            ));
        };
        marker.kind = parse_marker_kind_ja(raw)?;
    }
    if let Some(size) = opt_f64_ja(patch, "size_px", "marker")? {
        marker.size_px = size;
    }
    if let Some(val) = patch.get("color_hex") {
        let Some(raw) = val.as_str() else {
            return Err(AgentBridgeError::InvalidRequest(
                "'marker.color_hex' は文字列で指定してください".to_string(),
            ));
        };
        validate_trim_path_hex_ja("marker.color_hex", raw)?;
        marker.color_hex = raw.trim().to_string();
    }
    if let Some(val) = patch.get("border_color_hex") {
        match val {
            Value::Null => marker.border_color_hex = None,
            Value::String(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    marker.border_color_hex = None;
                } else {
                    validate_trim_path_hex_ja("marker.border_color_hex", trimmed)?;
                    marker.border_color_hex = Some(trimmed.to_string());
                }
            }
            other => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "'marker.border_color_hex' は文字列または null で指定してください（受け取った値: {other}）"
                )));
            }
        }
    }
    if let Some(val) = patch.get("image_path") {
        match val {
            Value::Null => marker.image_path = None,
            Value::String(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Err(AgentBridgeError::InvalidRequest(
                        "'marker.image_path' は空にできません（解除する場合は null を指定してください）"
                            .to_string(),
                    ));
                }
                marker.image_path = Some(trimmed.to_string());
            }
            other => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "'marker.image_path' は文字列または null で指定してください（受け取った値: {other}）"
                )));
            }
        }
    }
    if let Some(val) = patch.get("orient_to_path") {
        let Some(flag) = val.as_bool() else {
            return Err(AgentBridgeError::InvalidRequest(
                "'marker.orient_to_path' は真偽値で指定してください".to_string(),
            ));
        };
        marker.orient_to_path = flag;
    }
    if let Some(rot) = opt_f64_ja(patch, "rotation_offset_deg", "marker")? {
        marker.rotation_offset_deg = rot;
    }
    if let Some(val) = patch.get("visible_at_start") {
        let Some(flag) = val.as_bool() else {
            return Err(AgentBridgeError::InvalidRequest(
                "'marker.visible_at_start' は真偽値で指定してください".to_string(),
            ));
        };
        marker.visible_at_start = flag;
    }
    Ok(())
}

fn validate_trim_path_marker_ja(marker: &TrimPathMarkerSpec) -> Result<(), AgentBridgeError> {
    check_range_ja(
        "marker.size_px",
        marker.size_px,
        MIN_TRIM_PATH_MARKER_SIZE_PX,
        MAX_TRIM_PATH_MARKER_SIZE_PX,
        "px",
    )?;
    validate_trim_path_hex_ja("marker.color_hex", &marker.color_hex)?;
    if let Some(ref border) = marker.border_color_hex {
        if !border.trim().is_empty() {
            validate_trim_path_hex_ja("marker.border_color_hex", border)?;
        }
    }
    if !marker.rotation_offset_deg.is_finite() {
        return Err(AgentBridgeError::InvalidRequest(
            "'marker.rotation_offset_deg' は有限の数値で指定してください".to_string(),
        ));
    }
    if marker.kind == TrimPathMarkerKind::Image {
        let path_str = marker
            .image_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AgentBridgeError::InvalidRequest(
                    "marker.kind が 'image' のときは実在する 'marker.image_path' を指定してください"
                        .to_string(),
                )
            })?;
        if !Path::new(path_str).is_file() {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "先端印の画像ファイルが見つかりません: {path_str}"
            )));
        }
    }
    Ok(())
}

fn parse_clip_transform_ja(patch: &Map<String, Value>) -> Result<ClipTransform, AgentBridgeError> {
    let accepted = [
        "crop_x",
        "crop_y",
        "crop_width",
        "crop_height",
        "zoom",
        "pan_x",
        "pan_y",
        "rotation_deg",
        "opacity",
    ];
    validate_object_keys_ja("transform", patch, &accepted)?;
    let base = ClipTransform::default();
    let tr = ClipTransform {
        crop_x: opt_f64_ja(patch, "crop_x", "transform")?.unwrap_or(base.crop_x),
        crop_y: opt_f64_ja(patch, "crop_y", "transform")?.unwrap_or(base.crop_y),
        crop_width: opt_f64_ja(patch, "crop_width", "transform")?.unwrap_or(base.crop_width),
        crop_height: opt_f64_ja(patch, "crop_height", "transform")?.unwrap_or(base.crop_height),
        zoom: opt_f64_ja(patch, "zoom", "transform")?.unwrap_or(base.zoom),
        pan_x: opt_f64_ja(patch, "pan_x", "transform")?.unwrap_or(base.pan_x),
        pan_y: opt_f64_ja(patch, "pan_y", "transform")?.unwrap_or(base.pan_y),
        rotation_deg: opt_f64_ja(patch, "rotation_deg", "transform")?.unwrap_or(base.rotation_deg),
        opacity: opt_f64_ja(patch, "opacity", "transform")?.unwrap_or(base.opacity),
    };
    check_range_ja("transform.crop_x", tr.crop_x, 0.0, 1.0, "")?;
    check_range_ja("transform.crop_y", tr.crop_y, 0.0, 1.0, "")?;
    check_range_ja("transform.crop_width", tr.crop_width, 0.01, 1.0, "")?;
    check_range_ja("transform.crop_height", tr.crop_height, 0.01, 1.0, "")?;
    if tr.crop_x + tr.crop_width > 1.0 + 1e-6 {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "transform の 'crop_x + crop_width'（{:.3}）は 1.0 以下にしてください",
            tr.crop_x + tr.crop_width
        )));
    }
    if tr.crop_y + tr.crop_height > 1.0 + 1e-6 {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "transform の 'crop_y + crop_height'（{:.3}）は 1.0 以下にしてください",
            tr.crop_y + tr.crop_height
        )));
    }
    check_range_ja("transform.zoom", tr.zoom, 0.1, 10.0, "")?;
    check_range_ja("transform.pan_x", tr.pan_x, -4.0, 4.0, "")?;
    check_range_ja("transform.pan_y", tr.pan_y, -4.0, 4.0, "")?;
    check_range_ja(
        "transform.rotation_deg",
        tr.rotation_deg,
        -3600.0,
        3600.0,
        "度",
    )?;
    check_range_ja("transform.opacity", tr.opacity, 0.0, 1.0, "")?;
    Ok(tr)
}
