//! Subtitle cue authoring, styling, and SRT import/export MCP tools.

use std::collections::BTreeSet;

use serde_json::{json, Map, Value};
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::timeline::domain::{
    SubtitleAnimation, SubtitleCue, SubtitlePosition, SubtitleStyle,
};

use super::args::{
    attach_font_diagnostics, opt_bool, opt_f64, opt_object, opt_str, opt_u32,
    project_bundle_response, required_str, required_u32, validate_object_keys,
};
use super::ShitateyaMcpExecutor;

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "upsert_subtitle_cue" => executor.tool_upsert_subtitle_cue(project_path, args),
        "remove_subtitle_cue" => executor.tool_remove_subtitle_cue(project_path, args),
        "import_subtitles_srt" => executor.tool_import_subtitles_srt(project_path, args),
        "export_subtitles_srt" => executor.tool_export_subtitles_srt(project_path, args),
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_upsert_subtitle_cue(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = opt_str(args, "track_id")?.unwrap_or("sub_1");
        let nested_cue = opt_object(args, "cue")?;
        if let Some(obj) = nested_cue {
            validate_object_keys(
                "parameter 'cue'",
                obj,
                &["end_ms", "id", "start_ms", "style", "text"],
            )?;
        }
        let source_map = nested_cue.unwrap_or(args);
        let project_id = self.ensure_loaded(project_path)?;
        let base_style = self
            .app
            .get_timeline(&project_id)
            .ok()
            .and_then(|seq| seq.default_subtitle_style_for_track(track_id))
            .unwrap_or_default();
        let style = match opt_object(source_map, "style")? {
            Some(style_obj) => merge_subtitle_style(&base_style, style_obj)?,
            None => base_style,
        };
        let cue = SubtitleCue {
            id: required_str(source_map, "id")?.to_string(),
            start_ms: required_u32(source_map, "start_ms")?,
            end_ms: required_u32(source_map, "end_ms")?,
            text: required_str(source_map, "text")?.to_string(),
            style,
            karaoke: None,
        };
        let font_resolution = self.app.resolve_subtitle_font_with_weight(
            &cue.style.font_family,
            Some(cue.style.font_weight),
            Some(&cue.text),
        );

        self.app
            .upsert_subtitle_cue(&project_id, track_id, cue, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            attach_font_diagnostics(map, font_resolution);
        }
        Ok(resp)
    }

    fn tool_remove_subtitle_cue(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = opt_str(args, "track_id")?.unwrap_or("sub_1");
        let cue_id = required_str(args, "cue_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .remove_subtitle_cue(&project_id, track_id, cue_id, &self.source)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        Ok(project_bundle_response(&saved_path, &snapshot, &timeline))
    }

    fn tool_import_subtitles_srt(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = opt_str(args, "track_id")?.unwrap_or("sub_1");
        let raw_srt = required_str(args, "srt")?;
        let replace_existing = opt_bool(args, "replace_existing")?.unwrap_or(false);
        let project_id = self.ensure_loaded(project_path)?;
        self.app
            .import_subtitles_srt(
                &project_id,
                track_id,
                raw_srt,
                replace_existing,
                &self.source,
            )
            .map_err(|err| self.map_core_error(&project_id, err))?;
        let (snapshot, timeline, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut warnings: Vec<String> = Vec::new();
        let mut seen_warnings: BTreeSet<String> = BTreeSet::new();
        if let Some(track) = timeline.tracks.iter().find(|t| t.id == track_id) {
            for cue in &track.subtitle_cues {
                if let Ok(res) = self
                    .app
                    .resolve_subtitle_font(&cue.style.font_family, Some(&cue.text))
                {
                    for msg in res.warning_messages_ja() {
                        if seen_warnings.insert(msg.clone()) {
                            warnings.push(msg);
                        }
                    }
                }
            }
        }
        let mut resp = project_bundle_response(&saved_path, &snapshot, &timeline);
        if let Value::Object(ref mut map) = resp {
            map.insert("warnings".to_string(), json!(warnings));
        }
        Ok(resp)
    }

    fn tool_export_subtitles_srt(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let track_id = opt_str(args, "track_id")?;
        let project_id = self.ensure_loaded(project_path)?;
        let srt = self
            .app
            .export_subtitles_srt(&project_id, track_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        Ok(json!({
            "project_path": project_path,
            "project_id": project_id,
            "srt": srt,
        }))
    }
}

fn merge_subtitle_style(
    base: &SubtitleStyle,
    patch: &Map<String, Value>,
) -> Result<SubtitleStyle, AgentBridgeError> {
    validate_object_keys(
        "parameter 'style'",
        patch,
        &[
            "animation",
            "background_hex",
            "background_opacity",
            "color_hex",
            "font_family",
            "font_size",
            "font_weight",
            "letter_spacing",
            "offset_x",
            "offset_y",
            "outline_color_hex",
            "outline_width",
            "position",
            "typewriter_reveal_ms",
        ],
    )?;
    let position = match opt_str(patch, "position")? {
        Some("top") => SubtitlePosition::Top,
        Some("center") => SubtitlePosition::Center,
        Some("bottom") => SubtitlePosition::Bottom,
        Some(other) => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "Invalid subtitle position '{other}'"
            )));
        }
        None => base.position,
    };
    let animation = match opt_str(patch, "animation")? {
        Some("none") => SubtitleAnimation::None,
        Some("fade") => SubtitleAnimation::Fade,
        Some("slide_up") => SubtitleAnimation::SlideUp,
        Some("pop") => SubtitleAnimation::Pop,
        Some("typewriter") => SubtitleAnimation::Typewriter,
        Some(other) => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "Invalid subtitle animation '{other}'"
            )));
        }
        None => base.animation,
    };
    let font_weight = match opt_u32(patch, "font_weight")? {
        Some(raw) => u16::try_from(raw).map_err(|_| {
            AgentBridgeError::InvalidRequest(format!("Invalid subtitle font_weight '{raw}'"))
        })?,
        None => base.font_weight,
    };
    let typewriter_reveal_ms = match patch.get("typewriter_reveal_ms") {
        None => base.typewriter_reveal_ms,
        Some(Value::Null) => None,
        Some(_) => opt_u32(patch, "typewriter_reveal_ms")?,
    };
    Ok(SubtitleStyle {
        font_family: opt_str(patch, "font_family")?
            .unwrap_or(&base.font_family)
            .to_string(),
        font_size: opt_u32(patch, "font_size")?.unwrap_or(base.font_size),
        font_weight,
        color_hex: opt_str(patch, "color_hex")?
            .unwrap_or(&base.color_hex)
            .to_string(),
        outline_color_hex: opt_str(patch, "outline_color_hex")?
            .unwrap_or(&base.outline_color_hex)
            .to_string(),
        outline_width: opt_f64(patch, "outline_width")?.unwrap_or(base.outline_width),
        background_hex: opt_str(patch, "background_hex")?
            .unwrap_or(&base.background_hex)
            .to_string(),
        background_opacity: opt_f64(patch, "background_opacity")?
            .unwrap_or(base.background_opacity),
        position,
        offset_x: opt_f64(patch, "offset_x")?.unwrap_or(base.offset_x),
        offset_y: opt_f64(patch, "offset_y")?.unwrap_or(base.offset_y),
        letter_spacing: opt_f64(patch, "letter_spacing")?.unwrap_or(base.letter_spacing),
        animation,
        typewriter_reveal_ms,
    })
}
