//! Studio parity CLI / MCP tools (Issue #647):
//! - Compound clips / nested sequences (#477):
//!   `create_compound_clip`, `place_compound_clip_reference`,
//!   `update_compound_nested_clip`, `manage_compound_clip`
//! - Photo layer mask toggle / invert (#627): `set_layer_mask_options`
//! - Custom Adobe / Iridas `.cube` 3D/1D LUTs: `upsert_custom_lut`, `delete_custom_lut`
//! - Fairlight Voice Cleanup: `set_track_voice_cleanup`

use std::collections::BTreeSet;

use serde_json::{json, Map, Value};
use shitateya_core::app::CoreError;
use shitateya_core::features::agent_bridge::domain::{
    format_missing_id_hint, suggest_candidates, AgentBridgeError,
};
use shitateya_core::features::project::domain::ProjectError;
use shitateya_core::features::timeline::domain::{
    builtin_studio_lut_by_id, is_compound_source_path, parse_cube_lut, ClipAdvancedColorSpec,
    ClipColorAdjustment, ClipFitMode, ClipLutSpec, ClipSceneSettingRefs, ClipTransform,
    CompoundClipSelectionRef, CreateCompoundClipSpec, CustomLutEntry, HumRemovalMode,
    NestedClipPatch, PlaceCompoundReferenceSpec, TimelineError, TimelineSequence, TrackKind,
    VoiceCleanupSpec, MAX_AUDIO_GAIN_DB, MAX_CLARITY_BOOST_DB, MAX_DEESSER_FREQ_HZ,
    MAX_DEESSER_REDUCTION_DB, MAX_RUMBLE_CUT_HZ, MAX_VOICE_ISOLATION_PCT, MIN_AUDIO_GAIN_DB,
    MIN_CLARITY_BOOST_DB, MIN_DEESSER_FREQ_HZ, MIN_DEESSER_REDUCTION_DB, MIN_RUMBLE_CUT_HZ,
    MIN_VOICE_ISOLATION_PCT, VOICE_CLEANUP_PRESET_IDS,
};

use super::args::{opt_object, project_bundle_response};
use super::ShitateyaMcpExecutor;

const ALLOWED_MANAGE_ACTIONS: &[&str] = &["inspect_usages", "unlink", "decompose"];
const ALLOWED_FIT_MODES: &[&str] = &["cover", "contain", "auto"];
const ALLOWED_HUM_MODES: &[&str] = &["off", "50hz_east_jp", "60hz_west_jp"];

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "create_compound_clip" => executor.tool_create_compound_clip(project_path, args),
        "place_compound_clip_reference" => {
            executor.tool_place_compound_clip_reference(project_path, args)
        }
        "update_compound_nested_clip" => {
            executor.tool_update_compound_nested_clip(project_path, args)
        }
        "manage_compound_clip" => executor.tool_manage_compound_clip(project_path, args),
        "set_layer_mask_options" => executor.tool_set_layer_mask_options(project_path, args),
        "upsert_custom_lut" => executor.tool_upsert_custom_lut(project_path, args),
        "delete_custom_lut" => executor.tool_delete_custom_lut(project_path, args),
        "set_track_voice_cleanup" => executor.tool_set_track_voice_cleanup(project_path, args),
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_create_compound_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_parity_core_error(&project_id, self, err, "複合クリップ作成"))?;

        let raw_selections = args
            .get("selections")
            .and_then(Value::as_array)
            .ok_or_else(|| {
                AgentBridgeError::InvalidRequest(
                    "'selections' は track_id と clip_id を持つ配列で指定してください".to_string(),
                )
            })?;
        if raw_selections.is_empty() {
            return Err(AgentBridgeError::InvalidRequest(
                "複合クリップを作成するには 'selections' に 1 つ以上のクリップを指定してください"
                    .to_string(),
            ));
        }

        let all_track_ids: Vec<String> = timeline.tracks.iter().map(|t| t.id.clone()).collect();
        let all_clip_ids: Vec<String> = timeline
            .tracks
            .iter()
            .flat_map(|t| t.clips.iter().map(|c| c.id.clone()))
            .collect();

        let mut selections = Vec::with_capacity(raw_selections.len());
        let mut selection_keys = BTreeSet::new();
        let mut matched_track_indices = Vec::new();
        let mut selected_clip_ids = BTreeSet::new();
        let mut min_start = u32::MAX;
        let mut max_end = 0u32;

        for (idx, item) in raw_selections.iter().enumerate() {
            let ctx = format!("selections[{idx}]");
            let obj = item.as_object().ok_or_else(|| {
                AgentBridgeError::InvalidRequest(format!("{ctx} はオブジェクトで指定してください"))
            })?;
            validate_object_keys_ja(&ctx, obj, &["track_id", "clip_id"])?;
            let tid = required_non_empty_ja(obj, "track_id")?;
            let cid = required_non_empty_ja(obj, "clip_id")?;
            let Some((t_idx, track)) = timeline
                .tracks
                .iter()
                .enumerate()
                .find(|(_, t)| t.id == tid)
            else {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "{ctx} の{}",
                    format_missing_id_hint("トラック", tid, &all_track_ids, 3)
                )));
            };
            if track.kind == TrackKind::Subtitle {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "字幕トラック '{tid}' の項目は複合クリップに含められません"
                )));
            }
            let Some(clip) = track.clips.iter().find(|c| c.id == cid) else {
                let track_clip_ids: Vec<String> =
                    track.clips.iter().map(|c| c.id.clone()).collect();
                let candidates = if track_clip_ids.is_empty() {
                    &all_clip_ids
                } else {
                    &track_clip_ids
                };
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "{ctx} の{}",
                    format_missing_id_hint("クリップ", cid, candidates, 3)
                )));
            };
            if clip.is_compound_clip() {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "複合クリップ '{cid}' を別の複合クリップへ入れ子にはできません（1 階層のみ対応）"
                )));
            }
            if selection_keys.insert((tid.to_string(), cid.to_string())) {
                selections.push(CompoundClipSelectionRef {
                    track_id: tid.to_string(),
                    clip_id: cid.to_string(),
                });
                matched_track_indices.push(t_idx);
                selected_clip_ids.insert(cid.to_string());
                min_start = min_start.min(clip.start_ms);
                max_end = max_end.max(clip.effective_end_ms(timeline.fps));
            }
        }

        // Pre-validate host track availability so unselected overlaps fail in pure Japanese.
        let mut candidate_tracks: Vec<usize> = matched_track_indices
            .iter()
            .copied()
            .filter(|&i| timeline.tracks[i].kind == TrackKind::Video)
            .collect();
        if candidate_tracks.is_empty() {
            candidate_tracks = matched_track_indices;
        }
        candidate_tracks.sort_unstable();
        candidate_tracks.dedup();
        let has_free_host = candidate_tracks.iter().any(|&i| {
            !timeline.tracks[i].clips.iter().any(|existing| {
                !selected_clip_ids.contains(&existing.id)
                    && existing.start_ms < max_end
                    && min_start < existing.end_ms()
            })
        });
        if !has_free_host {
            return Err(AgentBridgeError::InvalidRequest(
                "選択範囲と重なる未選択クリップが候補トラック上にあるため、複合クリップを作成できません"
                    .to_string(),
            ));
        }

        let compound_id = opt_non_empty_ja(args, "compound_id", "create_compound_clip")?;
        if let Some(ref cid) = compound_id {
            if is_compound_source_path(cid)
                || timeline.compound_definitions.contains_key(cid)
                || timeline.find_clip(cid).is_some()
                || timeline
                    .compound_definitions
                    .values()
                    .any(|def| def.find_clip(cid).is_some())
            {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "複合クリップ ID '{cid}' はすでに使用中か無効な形式です（'compound://' 始まりは指定不可）"
                )));
            }
        }
        let name = opt_non_empty_ja(args, "name", "create_compound_clip")?;

        let (_, definition) = self
            .app
            .create_compound_clip(
                &project_id,
                CreateCompoundClipSpec {
                    compound_id,
                    name,
                    selections,
                },
                &self.source,
            )
            .map_err(|err| map_parity_core_error(&project_id, self, err, "複合クリップ作成"))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &updated);
        if let Some(obj) = resp.as_object_mut() {
            obj.insert(
                "compound_definition".to_string(),
                serde_json::to_value(&definition).unwrap_or(Value::Null),
            );
        }
        Ok(resp)
    }

    fn tool_place_compound_clip_reference(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_parity_core_error(&project_id, self, err, "共有参照の配置"))?;

        let compound_id = required_non_empty_ja(args, "compound_id")?;
        let Some(def) = timeline.compound_definitions.get(compound_id) else {
            let ids = compound_ids(&timeline);
            return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "複合クリップ",
                compound_id,
                &ids,
                3,
            )));
        };

        let target_track_id = required_non_empty_ja(args, "target_track_id")?;
        let Some(track) = timeline.tracks.iter().find(|t| t.id == target_track_id) else {
            let track_ids: Vec<String> = timeline.tracks.iter().map(|t| t.id.clone()).collect();
            return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "トラック",
                target_track_id,
                &track_ids,
                3,
            )));
        };
        if track.kind != TrackKind::Video {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "複合クリップの共有参照は映像トラックにのみ配置できます（'{target_track_id}' は映像トラックではありません）"
            )));
        }

        let start_ms = required_u32_ja(args, "start_ms", "place_compound_clip_reference")?;
        if track.has_overlap(start_ms, def.duration_ms, None) {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "トラック '{target_track_id}' の指定位置（{start_ms}ms）には既存クリップが重なっているため配置できません"
            )));
        }

        let clip_id = opt_non_empty_ja(args, "clip_id", "place_compound_clip_reference")?;
        if let Some(ref cid) = clip_id {
            if is_compound_source_path(cid)
                || timeline.compound_definitions.contains_key(cid)
                || timeline.find_clip(cid).is_some()
                || timeline
                    .compound_definitions
                    .values()
                    .any(|d| d.find_clip(cid).is_some())
            {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "クリップ ID '{cid}' はすでに使用中か無効な形式です（'compound://' 始まり・既存複合クリップ ID は指定不可）"
                )));
            }
        }
        let name = opt_non_empty_ja(args, "name", "place_compound_clip_reference")?;
        let usage_label = opt_non_empty_ja(args, "usage_label", "place_compound_clip_reference")?;
        let episode_label =
            opt_non_empty_ja(args, "episode_label", "place_compound_clip_reference")?;
        let scene_settings =
            match opt_object_ja(args, "scene_settings", "place_compound_clip_reference")? {
                Some(obj) => Some(parse_scene_settings_ja(obj)?),
                None => None,
            };

        let (_, proxy) = self
            .app
            .place_compound_clip_reference(
                &project_id,
                PlaceCompoundReferenceSpec {
                    compound_id: compound_id.to_string(),
                    target_track_id: target_track_id.to_string(),
                    start_ms,
                    clip_id,
                    name,
                    usage_label,
                    episode_label,
                    scene_settings,
                },
                &self.source,
            )
            .map_err(|err| map_parity_core_error(&project_id, self, err, "共有参照の配置"))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &updated);
        if let Some(obj) = resp.as_object_mut() {
            obj.insert(
                "proxy_clip".to_string(),
                serde_json::to_value(&proxy).unwrap_or(Value::Null),
            );
        }
        Ok(resp)
    }

    fn tool_update_compound_nested_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_parity_core_error(&project_id, self, err, "内部クリップ更新"))?;

        let compound_id = required_non_empty_ja(args, "compound_id")?;
        let Some(def) = timeline.compound_definitions.get(compound_id) else {
            let ids = compound_ids(&timeline);
            return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "複合クリップ",
                compound_id,
                &ids,
                3,
            )));
        };

        let track_id = required_non_empty_ja(args, "track_id")?;
        let Some(nested_track) = def.tracks.iter().find(|t| t.id == track_id) else {
            let tids: Vec<String> = def.tracks.iter().map(|t| t.id.clone()).collect();
            return Err(AgentBridgeError::InvalidRequest(format!(
                "複合クリップ '{compound_id}' 内の{}",
                format_missing_id_hint("トラック", track_id, &tids, 3)
            )));
        };

        let clip_id = required_non_empty_ja(args, "clip_id")?;
        let Some(existing_clip) = nested_track.clips.iter().find(|c| c.id == clip_id) else {
            let cids: Vec<String> = nested_track.clips.iter().map(|c| c.id.clone()).collect();
            return Err(AgentBridgeError::InvalidRequest(format!(
                "複合クリップ '{compound_id}' のトラック '{track_id}' 内の{}",
                format_missing_id_hint("クリップ", clip_id, &cids, 3)
            )));
        };

        let non_nullable_keys = [
            "name",
            "source_path",
            "start_ms",
            "duration_ms",
            "source_in_ms",
            "transform",
            "adjustment",
            "muted",
            "volume_db",
            "audio_gain_db",
        ];
        let has_any_update = non_nullable_keys
            .iter()
            .any(|k| args.get(*k).is_some_and(|v| !v.is_null()))
            || args.contains_key("fit_mode")
            || args.contains_key("scene_settings");
        if !has_any_update {
            return Err(AgentBridgeError::InvalidRequest(
                "更新する項目（name / source_path / start_ms / duration_ms / source_in_ms / transform / adjustment / muted / volume_db / audio_gain_db / fit_mode / scene_settings）を少なくとも 1 つ指定してください"
                    .to_string(),
            ));
        }

        let name = opt_non_empty_ja(args, "name", "update_compound_nested_clip")?;
        let source_path = opt_non_empty_ja(args, "source_path", "update_compound_nested_clip")?;
        if let Some(ref sp) = source_path {
            if is_compound_source_path(sp) {
                return Err(AgentBridgeError::InvalidRequest(
                    "複合クリップの内部へ別の複合クリップ参照は入れられません（1 階層のみ対応）"
                        .to_string(),
                ));
            }
        }
        let start_ms = opt_u32_ja(args, "start_ms", "update_compound_nested_clip")?;
        let duration_ms = opt_u32_ja(args, "duration_ms", "update_compound_nested_clip")?;
        if duration_ms == Some(0) {
            return Err(AgentBridgeError::InvalidRequest(
                "update_compound_nested_clip の 'duration_ms' は 1 以上で指定してください"
                    .to_string(),
            ));
        }
        let source_in_ms = opt_u32_ja(args, "source_in_ms", "update_compound_nested_clip")?;

        let transform = match opt_object_ja(args, "transform", "update_compound_nested_clip")? {
            Some(obj) => Some(merge_clip_transform_ja(&existing_clip.transform, obj)?),
            None => None,
        };
        let adjustment = match opt_object_ja(args, "adjustment", "update_compound_nested_clip")? {
            Some(obj) => Some(merge_clip_adjustment_ja(&existing_clip.adjustment, obj)?),
            None => None,
        };
        let muted = opt_bool_ja(args, "muted", "update_compound_nested_clip")?;
        let volume_db = opt_f64_ja(args, "volume_db", "update_compound_nested_clip")?;
        if let Some(vol) = volume_db {
            check_range_ja("volume_db", vol, MIN_AUDIO_GAIN_DB, MAX_AUDIO_GAIN_DB, "dB")?;
        }
        let audio_gain_db = opt_f64_ja(args, "audio_gain_db", "update_compound_nested_clip")?;
        if let Some(gain) = audio_gain_db {
            check_range_ja(
                "audio_gain_db",
                gain,
                MIN_AUDIO_GAIN_DB,
                MAX_AUDIO_GAIN_DB,
                "dB",
            )?;
        }
        let fit_mode: Option<Option<ClipFitMode>> = if args.contains_key("fit_mode") {
            match args.get("fit_mode") {
                Some(Value::Null) => Some(None),
                Some(Value::String(s)) => match s.as_str() {
                    "cover" => Some(Some(ClipFitMode::Cover)),
                    "contain" => Some(Some(ClipFitMode::Contain)),
                    "auto" => Some(None),
                    other => {
                        return Err(invalid_choice_ja("fit_mode", other, ALLOWED_FIT_MODES));
                    }
                },
                Some(other) => {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "'fit_mode' は文字列または null で指定してください（受け取った値: {other}）"
                    )));
                }
                None => None,
            }
        } else {
            None
        };
        let scene_settings: Option<Option<ClipSceneSettingRefs>> = if args
            .contains_key("scene_settings")
        {
            match args.get("scene_settings") {
                Some(Value::Null) => Some(None),
                Some(Value::Object(obj)) => {
                    let parsed = parse_scene_settings_ja(obj)?;
                    Some((!parsed.is_empty()).then_some(parsed))
                }
                Some(other) => {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                            "'scene_settings' はオブジェクトまたは null で指定してください（受け取った値: {other}）"
                        )));
                }
                None => None,
            }
        } else {
            None
        };

        let existing_settings = def.clip_scene_settings.get(clip_id).cloned();
        let unchanged = name.as_deref().is_none_or(|v| v == existing_clip.name)
            && source_path
                .as_deref()
                .is_none_or(|v| v == existing_clip.source_path)
            && start_ms.is_none_or(|v| v == existing_clip.start_ms)
            && duration_ms.is_none_or(|v| v == existing_clip.duration_ms)
            && source_in_ms.is_none_or(|v| v == existing_clip.source_in_ms)
            && transform
                .as_ref()
                .is_none_or(|v| v == &existing_clip.transform)
            && adjustment
                .as_ref()
                .is_none_or(|v| v == &existing_clip.adjustment)
            && muted.is_none_or(|v| v == existing_clip.muted)
            && volume_db.is_none_or(|v| (v - existing_clip.volume_db).abs() <= 1e-9)
            && audio_gain_db.is_none_or(|v| (v - existing_clip.audio_gain_db).abs() <= 1e-9)
            && fit_mode.is_none_or(|v| v == existing_clip.fit_mode)
            && scene_settings
                .as_ref()
                .is_none_or(|v| v == &existing_settings);

        if unchanged {
            let snapshot = self
                .app
                .get_project(&project_id)
                .map_err(|err| map_parity_core_error(&project_id, self, err, "内部クリップ更新"))?;
            let mut resp = project_bundle_response(project_path, &snapshot, &timeline);
            if let Some(obj) = resp.as_object_mut() {
                obj.insert("changed".to_string(), json!(false));
            }
            return Ok(resp);
        }

        self.app
            .update_compound_nested_clip(
                &project_id,
                compound_id,
                track_id,
                clip_id,
                NestedClipPatch {
                    name,
                    source_path,
                    start_ms,
                    duration_ms,
                    source_in_ms,
                    transform,
                    adjustment,
                    muted,
                    volume_db,
                    audio_gain_db,
                    fit_mode,
                    scene_settings,
                },
                &self.source,
            )
            .map_err(|err| map_parity_core_error(&project_id, self, err, "内部クリップ更新"))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &updated);
        if let Some(obj) = resp.as_object_mut() {
            obj.insert("changed".to_string(), json!(true));
        }
        Ok(resp)
    }

    fn tool_manage_compound_clip(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_parity_core_error(&project_id, self, err, "複合クリップ操作"))?;
        let action = required_non_empty_ja(args, "action")?;

        match action {
            "inspect_usages" => {
                reject_conflicting_args_ja(
                    args,
                    &["track_id", "clip_id", "new_name"],
                    "action='inspect_usages'",
                )?;
                let cid = required_non_empty_ja(args, "compound_id")?;
                if !timeline.compound_definitions.contains_key(cid) {
                    let ids = compound_ids(&timeline);
                    return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                        "複合クリップ",
                        cid,
                        &ids,
                        3,
                    )));
                }
                let impact = self
                    .app
                    .inspect_compound_usages(&project_id, cid)
                    .map_err(|err| map_parity_core_error(&project_id, self, err, "使用箇所確認"))?;
                Ok(json!({
                    "project_path": project_path,
                    "project_id": project_id,
                    "action": "inspect_usages",
                    "impact": impact,
                }))
            }
            "unlink" => {
                reject_conflicting_args_ja(args, &["compound_id"], "action='unlink'")?;
                let (track_id, clip_id) = require_compound_proxy_ja(&timeline, args)?;
                let new_name = opt_non_empty_ja(args, "new_name", "manage_compound_clip")?;
                let (_, definition) = self
                    .app
                    .unlink_compound_clip_instance(
                        &project_id,
                        track_id,
                        clip_id,
                        new_name,
                        &self.source,
                    )
                    .map_err(|err| map_parity_core_error(&project_id, self, err, "独立化"))?;
                let (snapshot, updated, saved_path) =
                    self.persist_session(project_path, &project_id)?;
                let mut resp = project_bundle_response(&saved_path, &snapshot, &updated);
                if let Some(obj) = resp.as_object_mut() {
                    obj.insert("action".to_string(), json!("unlink"));
                    obj.insert(
                        "definition".to_string(),
                        serde_json::to_value(&definition).unwrap_or(Value::Null),
                    );
                }
                Ok(resp)
            }
            "decompose" => {
                reject_conflicting_args_ja(
                    args,
                    &["compound_id", "new_name"],
                    "action='decompose'",
                )?;
                let (track_id, clip_id) = require_compound_proxy_ja(&timeline, args)?;
                let (_, restored) = self
                    .app
                    .decompose_compound_clip(&project_id, track_id, clip_id, &self.source)
                    .map_err(|err| map_parity_core_error(&project_id, self, err, "展開"))?;
                let (snapshot, updated, saved_path) =
                    self.persist_session(project_path, &project_id)?;
                let mut resp = project_bundle_response(&saved_path, &snapshot, &updated);
                if let Some(obj) = resp.as_object_mut() {
                    obj.insert("action".to_string(), json!("decompose"));
                    obj.insert(
                        "restored_selections".to_string(),
                        serde_json::to_value(&restored).unwrap_or(Value::Null),
                    );
                }
                Ok(resp)
            }
            other => Err(invalid_choice_ja("action", other, ALLOWED_MANAGE_ACTIONS)),
        }
    }

    fn tool_set_layer_mask_options(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let layer_id = required_non_empty_ja(args, "layer_id")?;
        let mask_disabled_arg = opt_bool_ja(args, "mask_disabled", "set_layer_mask_options")?;
        let mask_inverted_arg = opt_bool_ja(args, "mask_inverted", "set_layer_mask_options")?;
        if mask_disabled_arg.is_none() && mask_inverted_arg.is_none() {
            return Err(AgentBridgeError::InvalidRequest(
                "'mask_disabled' または 'mask_inverted' を少なくとも 1 つ指定してください"
                    .to_string(),
            ));
        }

        let snapshot = self
            .app
            .get_project(&project_id)
            .map_err(|err| map_parity_core_error(&project_id, self, err, "レイヤーマスク設定"))?;
        let Some(layer) = snapshot.document.layers.iter().find(|l| l.id == layer_id) else {
            let layer_ids: Vec<String> = snapshot
                .document
                .layers
                .iter()
                .map(|l| l.id.clone())
                .collect();
            return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "レイヤー",
                layer_id,
                &layer_ids,
                3,
            )));
        };

        // Locked check runs BEFORE idempotency short-circuit!
        if layer.locked {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "レイヤー '{layer_id}' はロックされているため、マスク設定を変更できません"
            )));
        }

        let next_disabled = mask_disabled_arg.unwrap_or(layer.mask_disabled);
        let next_inverted = mask_inverted_arg.unwrap_or(layer.mask_inverted);

        if next_disabled == layer.mask_disabled && next_inverted == layer.mask_inverted {
            let timeline = self.app.get_timeline(&project_id).map_err(|err| {
                map_parity_core_error(&project_id, self, err, "レイヤーマスク設定")
            })?;
            let mut resp = project_bundle_response(project_path, &snapshot, &timeline);
            if let Some(obj) = resp.as_object_mut() {
                obj.insert("layer_id".to_string(), json!(layer_id));
                obj.insert("mask_disabled".to_string(), json!(next_disabled));
                obj.insert("mask_inverted".to_string(), json!(next_inverted));
                obj.insert("changed".to_string(), json!(false));
            }
            return Ok(resp);
        }

        self.app
            .set_layer_mask_options(
                &project_id,
                layer_id,
                next_disabled,
                next_inverted,
                &self.source,
            )
            .map_err(|err| map_parity_core_error(&project_id, self, err, "レイヤーマスク設定"))?;
        let (updated_snap, timeline, saved_path) =
            self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &updated_snap, &timeline);
        if let Some(obj) = resp.as_object_mut() {
            obj.insert("layer_id".to_string(), json!(layer_id));
            obj.insert("mask_disabled".to_string(), json!(next_disabled));
            obj.insert("mask_inverted".to_string(), json!(next_inverted));
            obj.insert("changed".to_string(), json!(true));
        }
        Ok(resp)
    }

    fn tool_upsert_custom_lut(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let lut_id = required_non_empty_ja(args, "lut_id")?;
        if builtin_studio_lut_by_id(lut_id).is_some() {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "LUT ID '{lut_id}' は組み込みスタジオ LUT と衝突するため登録できません。別の ID を指定してください"
            )));
        }

        let explicit_title = if args.contains_key("title") {
            match args.get("title") {
                Some(Value::Null) => None,
                Some(Value::String(s)) => {
                    let trimmed = s.trim();
                    if trimmed.is_empty() {
                        return Err(AgentBridgeError::InvalidRequest(
                            "'title' に空文字列または空白のみは指定できません（省略した場合は .cube 内の TITLE または lut_id を使用します）"
                                .to_string(),
                        ));
                    }
                    Some(trimmed.to_string())
                }
                Some(other) => {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "'title' は文字列で指定してください（受け取った値: {other}）"
                    )));
                }
                None => None,
            }
        } else {
            None
        };

        let cube_text = required_non_empty_ja(args, "cube_text")?;
        let fallback_title = explicit_title.as_deref().unwrap_or(lut_id);
        let parsed = parse_cube_lut(cube_text, lut_id, fallback_title)
            .map_err(AgentBridgeError::InvalidRequest)?;
        let resolved_title = parsed.title.clone();
        let entry = CustomLutEntry {
            id: lut_id.to_string(),
            title: resolved_title,
            cube_text: cube_text.to_string(),
        };

        let apply_to_clip_id = opt_non_empty_ja(args, "apply_to_clip_id", "upsert_custom_lut")?;
        let intensity_arg = opt_f64_ja(args, "intensity", "upsert_custom_lut")?;
        let bypassed_arg = opt_bool_ja(args, "bypassed", "upsert_custom_lut")?;
        if apply_to_clip_id.is_none() && (intensity_arg.is_some() || bypassed_arg.is_some()) {
            return Err(AgentBridgeError::InvalidRequest(
                "'intensity' や 'bypassed' を指定する場合は 'apply_to_clip_id' もあわせて指定してください"
                    .to_string(),
            ));
        }
        if let Some(intensity) = intensity_arg {
            check_range_ja("intensity", intensity, 0.0, 1.0, "")?;
        }

        // Validate target clip BEFORE mutating custom_luts (atomicity!).
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_parity_core_error(&project_id, self, err, "カスタム LUT 登録"))?;

        let clip_update: Option<(String, ClipAdvancedColorSpec, bool)> = if let Some(ref clip_id) =
            apply_to_clip_id
        {
            let Some((track, _)) = timeline.find_clip(clip_id) else {
                let video_clip_ids: Vec<String> = timeline
                    .tracks
                    .iter()
                    .filter(|t| t.kind == TrackKind::Video)
                    .flat_map(|t| t.clips.iter().map(|c| c.id.clone()))
                    .collect();
                let is_nested = timeline
                    .compound_definitions
                    .values()
                    .any(|d| d.find_clip(clip_id).is_some());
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
                        "複合クリップ内部のクリップ '{clip_id}' には直接 LUT を適用できません。{hint}"
                    )));
                }
                return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "クリップ",
                    clip_id,
                    &video_clip_ids,
                    3,
                )));
            };
            if track.kind != TrackKind::Video {
                return Err(AgentBridgeError::InvalidRequest(format!(
                        "カスタム LUT は映像トラックのクリップにのみ適用できます（'{clip_id}' は映像トラックではありません）"
                    )));
            }
            let prev_spec = timeline
                .clip_advanced_color
                .get(clip_id)
                .cloned()
                .unwrap_or_default();
            let prev_lut = prev_spec.lut.clone();
            let base_lut = prev_lut.clone().unwrap_or_default();
            let next_lut = ClipLutSpec {
                selected_lut_id: Some(lut_id.to_string()),
                intensity: intensity_arg.unwrap_or(base_lut.intensity),
                bypassed: bypassed_arg.unwrap_or(base_lut.bypassed),
            };
            let clip_changed = prev_lut.as_ref().is_none_or(|p| {
                p.selected_lut_id != next_lut.selected_lut_id
                    || (p.intensity - next_lut.intensity).abs() > 1e-9
                    || p.bypassed != next_lut.bypassed
            });
            let mut next_spec = prev_spec;
            next_spec.lut = Some(next_lut);
            Some((clip_id.clone(), next_spec, clip_changed))
        } else {
            None
        };

        let lut_changed = timeline.custom_luts.get(lut_id) != Some(&entry);
        let any_clip_changed = clip_update.as_ref().is_some_and(|(_, _, c)| *c);

        if !lut_changed && !any_clip_changed {
            let snapshot = self.app.get_project(&project_id).map_err(|err| {
                map_parity_core_error(&project_id, self, err, "カスタム LUT 登録")
            })?;
            let mut resp = project_bundle_response(project_path, &snapshot, &timeline);
            if let Some(obj) = resp.as_object_mut() {
                obj.insert("changed".to_string(), json!(false));
                obj.insert(
                    "lut".to_string(),
                    serde_json::to_value(&entry).unwrap_or(Value::Null),
                );
            }
            return Ok(resp);
        }

        if lut_changed {
            self.app
                .upsert_custom_lut(&project_id, entry.clone(), &self.source)
                .map_err(|err| {
                    map_parity_core_error(&project_id, self, err, "カスタム LUT 登録")
                })?;
        }
        if let Some((clip_id, next_spec, true)) = clip_update {
            self.app
                .set_clip_advanced_color(&project_id, &clip_id, Some(next_spec), &self.source)
                .map_err(|err| {
                    map_parity_core_error(&project_id, self, err, "カスタム LUT 適用")
                })?;
        }

        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &updated);
        if let Some(obj) = resp.as_object_mut() {
            obj.insert("changed".to_string(), json!(true));
            obj.insert(
                "lut".to_string(),
                serde_json::to_value(&entry).unwrap_or(Value::Null),
            );
        }
        Ok(resp)
    }

    fn tool_delete_custom_lut(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let lut_id = required_non_empty_ja(args, "lut_id")?;
        if builtin_studio_lut_by_id(lut_id).is_some() {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "組み込みスタジオ LUT '{lut_id}' は削除できません"
            )));
        }

        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_parity_core_error(&project_id, self, err, "カスタム LUT 削除"))?;
        if !timeline.custom_luts.contains_key(lut_id) {
            let ids: Vec<String> = timeline.custom_luts.keys().cloned().collect();
            return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "カスタム LUT",
                lut_id,
                &ids,
                3,
            )));
        }

        // Guard against dangling references inside compound clips (core delete only clears top-level).
        let mut nested_refs = Vec::new();
        for (cmp_id, def) in &timeline.compound_definitions {
            for (clip_id, spec) in &def.clip_advanced_color {
                if spec.lut.as_ref().and_then(|l| l.selected_lut_id.as_deref()) == Some(lut_id) {
                    nested_refs.push(format!("{cmp_id}/{clip_id}"));
                }
            }
        }
        if !nested_refs.is_empty() {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "カスタム LUT '{lut_id}' は複合クリップ内部（{}）から参照されているため削除できません。先に該当クリップを展開するか LUT を外してください",
                nested_refs.join(", ")
            )));
        }

        self.app
            .delete_custom_lut(&project_id, lut_id, &self.source)
            .map_err(|err| map_parity_core_error(&project_id, self, err, "カスタム LUT 削除"))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &updated);
        if let Some(obj) = resp.as_object_mut() {
            obj.insert("deleted_lut_id".to_string(), json!(lut_id));
            obj.insert("changed".to_string(), json!(true));
        }
        Ok(resp)
    }

    fn tool_set_track_voice_cleanup(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let track_id = required_non_empty_ja(args, "track_id")?;
        let timeline = self
            .app
            .get_timeline(&project_id)
            .map_err(|err| map_parity_core_error(&project_id, self, err, "声の整音設定"))?;

        if track_id != "master" {
            let Some(track) = timeline.tracks.iter().find(|t| t.id == track_id) else {
                let mut candidates: Vec<String> =
                    timeline.tracks.iter().map(|t| t.id.clone()).collect();
                candidates.push("master".to_string());
                return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "トラック",
                    track_id,
                    &candidates,
                    3,
                )));
            };
            if track.kind == TrackKind::Subtitle {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "声の整音は音声・映像トラックまたは 'master' にのみ設定できます（'{track_id}' は字幕トラックです）"
                )));
            }
        }

        let clear = opt_bool_ja(args, "clear", "set_track_voice_cleanup")?.unwrap_or(false);
        let spec_keys = [
            "preset_id",
            "enabled",
            "bypassed",
            "voice_isolation_pct",
            "rumble_cut_hz",
            "de_esser_reduction_db",
            "de_esser_freq_hz",
            "hum_removal_mode",
            "clarity_boost_db",
        ];
        if clear {
            reject_conflicting_args_ja(args, &spec_keys, "clear=true")?;
            if timeline.track_voice_cleanup(track_id).is_none() {
                let snapshot = self
                    .app
                    .get_project(&project_id)
                    .map_err(|err| map_parity_core_error(&project_id, self, err, "声の整音設定"))?;
                let mut resp = project_bundle_response(project_path, &snapshot, &timeline);
                if let Some(obj) = resp.as_object_mut() {
                    obj.insert("changed".to_string(), json!(false));
                }
                return Ok(resp);
            }
            self.app
                .set_track_voice_cleanup(&project_id, track_id, None, &self.source)
                .map_err(|err| map_parity_core_error(&project_id, self, err, "声の整音設定"))?;
            let (snapshot, updated, saved_path) =
                self.persist_session(project_path, &project_id)?;
            let mut resp = project_bundle_response(&saved_path, &snapshot, &updated);
            if let Some(obj) = resp.as_object_mut() {
                obj.insert("changed".to_string(), json!(true));
            }
            return Ok(resp);
        }

        if !spec_keys
            .iter()
            .any(|k| args.get(*k).is_some_and(|v| !v.is_null()))
        {
            return Err(AgentBridgeError::InvalidRequest(
                "整音設定の項目（preset_id / enabled / bypassed / voice_isolation_pct / rumble_cut_hz / de_esser_reduction_db / de_esser_freq_hz / hum_removal_mode / clarity_boost_db）または clear: true を指定してください"
                    .to_string(),
            ));
        }

        let current_opt = timeline.track_voice_cleanup(track_id).cloned();
        let preset_id_arg = opt_non_empty_ja(args, "preset_id", "set_track_voice_cleanup")?;

        let mut next = if let Some(ref pid) = preset_id_arg {
            if pid == "custom" {
                let mut base = current_opt.clone().unwrap_or_else(|| VoiceCleanupSpec {
                    enabled: true,
                    ..VoiceCleanupSpec::default()
                });
                base.preset_id = "custom".to_string();
                base
            } else if let Some(preset) = VoiceCleanupSpec::from_preset(pid) {
                preset
            } else {
                return Err(invalid_choice_ja(
                    "preset_id",
                    pid,
                    VOICE_CLEANUP_PRESET_IDS,
                ));
            }
        } else {
            current_opt.clone().unwrap_or_else(|| VoiceCleanupSpec {
                enabled: true,
                ..VoiceCleanupSpec::default()
            })
        };

        if let Some(enabled) = opt_bool_ja(args, "enabled", "set_track_voice_cleanup")? {
            next.enabled = enabled;
        }
        if let Some(bypassed) = opt_bool_ja(args, "bypassed", "set_track_voice_cleanup")? {
            next.bypassed = bypassed;
        }
        if let Some(val) = opt_f64_ja(args, "voice_isolation_pct", "set_track_voice_cleanup")? {
            check_range_ja(
                "voice_isolation_pct",
                val,
                MIN_VOICE_ISOLATION_PCT,
                MAX_VOICE_ISOLATION_PCT,
                "%",
            )?;
            next.voice_isolation_pct = val;
        }
        if let Some(hz) = opt_u32_ja(args, "rumble_cut_hz", "set_track_voice_cleanup")? {
            if hz != 0 && !(MIN_RUMBLE_CUT_HZ..=MAX_RUMBLE_CUT_HZ).contains(&hz) {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "'rumble_cut_hz'（{hz}Hz）は 0 または {MIN_RUMBLE_CUT_HZ}〜{MAX_RUMBLE_CUT_HZ}Hz で指定してください"
                )));
            }
            next.rumble_cut_hz = hz;
        }
        if let Some(db) = opt_f64_ja(args, "de_esser_reduction_db", "set_track_voice_cleanup")? {
            check_range_ja(
                "de_esser_reduction_db",
                db,
                MIN_DEESSER_REDUCTION_DB,
                MAX_DEESSER_REDUCTION_DB,
                "dB",
            )?;
            next.de_esser_reduction_db = db;
        }
        if let Some(hz) = opt_u32_ja(args, "de_esser_freq_hz", "set_track_voice_cleanup")? {
            if !(MIN_DEESSER_FREQ_HZ..=MAX_DEESSER_FREQ_HZ).contains(&hz) {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "'de_esser_freq_hz'（{hz}Hz）は {MIN_DEESSER_FREQ_HZ}〜{MAX_DEESSER_FREQ_HZ}Hz で指定してください"
                )));
            }
            next.de_esser_freq_hz = hz;
        }
        if let Some(raw_mode) =
            opt_non_empty_ja(args, "hum_removal_mode", "set_track_voice_cleanup")?
        {
            next.hum_removal_mode = match raw_mode.as_str() {
                "off" => HumRemovalMode::Off,
                "50hz_east_jp" => HumRemovalMode::EastJp50Hz,
                "60hz_west_jp" => HumRemovalMode::WestJp60Hz,
                other => {
                    return Err(invalid_choice_ja(
                        "hum_removal_mode",
                        other,
                        ALLOWED_HUM_MODES,
                    ));
                }
            };
        }
        if let Some(db) = opt_f64_ja(args, "clarity_boost_db", "set_track_voice_cleanup")? {
            check_range_ja(
                "clarity_boost_db",
                db,
                MIN_CLARITY_BOOST_DB,
                MAX_CLARITY_BOOST_DB,
                "dB",
            )?;
            next.clarity_boost_db = db;
        }

        let normalized_next = if next.is_default() { None } else { Some(next) };
        if voice_cleanup_opt_eq(current_opt.as_ref(), normalized_next.as_ref()) {
            let snapshot = self
                .app
                .get_project(&project_id)
                .map_err(|err| map_parity_core_error(&project_id, self, err, "声の整音設定"))?;
            let mut resp = project_bundle_response(project_path, &snapshot, &timeline);
            if let Some(obj) = resp.as_object_mut() {
                obj.insert("changed".to_string(), json!(false));
            }
            return Ok(resp);
        }

        self.app
            .set_track_voice_cleanup(&project_id, track_id, normalized_next, &self.source)
            .map_err(|err| map_parity_core_error(&project_id, self, err, "声の整音設定"))?;
        let (snapshot, updated, saved_path) = self.persist_session(project_path, &project_id)?;
        let mut resp = project_bundle_response(&saved_path, &snapshot, &updated);
        if let Some(obj) = resp.as_object_mut() {
            obj.insert("changed".to_string(), json!(true));
        }
        Ok(resp)
    }
}

fn compound_ids(timeline: &TimelineSequence) -> Vec<String> {
    timeline.compound_definitions.keys().cloned().collect()
}

fn require_compound_proxy_ja<'a>(
    timeline: &TimelineSequence,
    args: &'a Map<String, Value>,
) -> Result<(&'a str, &'a str), AgentBridgeError> {
    let track_id = required_non_empty_ja(args, "track_id")?;
    let clip_id = required_non_empty_ja(args, "clip_id")?;
    let Some(track) = timeline.tracks.iter().find(|t| t.id == track_id) else {
        let tids: Vec<String> = timeline.tracks.iter().map(|t| t.id.clone()).collect();
        return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
            "トラック",
            track_id,
            &tids,
            3,
        )));
    };
    let Some(clip) = track.clips.iter().find(|c| c.id == clip_id) else {
        let cids: Vec<String> = track.clips.iter().map(|c| c.id.clone()).collect();
        return Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
            "クリップ",
            clip_id,
            &cids,
            3,
        )));
    };
    if !clip.is_compound_clip() {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "クリップ '{clip_id}' は複合クリップではありません"
        )));
    }
    Ok((track_id, clip_id))
}

fn voice_cleanup_opt_eq(a: Option<&VoiceCleanupSpec>, b: Option<&VoiceCleanupSpec>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => {
            x.enabled == y.enabled
                && x.bypassed == y.bypassed
                && x.preset_id == y.preset_id
                && (x.voice_isolation_pct - y.voice_isolation_pct).abs() <= 1e-9
                && x.rumble_cut_hz == y.rumble_cut_hz
                && (x.de_esser_reduction_db - y.de_esser_reduction_db).abs() <= 1e-9
                && x.de_esser_freq_hz == y.de_esser_freq_hz
                && x.hum_removal_mode == y.hum_removal_mode
                && (x.clarity_boost_db - y.clarity_boost_db).abs() <= 1e-9
        }
        _ => false,
    }
}

fn map_parity_core_error(
    project_id: &str,
    executor: &ShitateyaMcpExecutor<'_>,
    err: CoreError,
    context: &str,
) -> AgentBridgeError {
    match err {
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
        CoreError::Timeline(TimelineError::ClipNotFound(missing_id)) => {
            let ids: Vec<String> = executor
                .app
                .get_timeline(project_id)
                .map(|s| {
                    s.tracks
                        .into_iter()
                        .flat_map(|t| t.clips.into_iter().map(|c| c.id))
                        .collect()
                })
                .unwrap_or_default();
            AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "クリップ",
                &missing_id,
                &ids,
                3,
            ))
        }
        CoreError::Project(ProjectError::LayerNotFound(missing_id)) => {
            let ids: Vec<String> = executor
                .app
                .get_project(project_id)
                .map(|s| s.document.layers.into_iter().map(|l| l.id).collect())
                .unwrap_or_default();
            AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "レイヤー",
                &missing_id,
                &ids,
                3,
            ))
        }
        CoreError::Project(ProjectError::InvalidSpec(msg)) => {
            if msg.contains("is locked") {
                AgentBridgeError::InvalidRequest(format!(
                    "{context}: 対象レイヤーはロックされているため変更できません"
                ))
            } else {
                AgentBridgeError::InvalidRequest(format!(
                    "{context}の指定が無効です。入力値を確認してください"
                ))
            }
        }
        CoreError::Timeline(TimelineError::InvalidSpec(_)) => AgentBridgeError::InvalidRequest(
            format!("{context}の指定が無効です。入力値を確認してください"),
        ),
        _ => AgentBridgeError::InvalidRequest(format!(
            "{context}の処理に失敗しました。入力値と対象状態を確認してください"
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

fn opt_object_ja<'a>(
    map: &'a Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<Option<&'a Map<String, Value>>, AgentBridgeError> {
    opt_object(map, key).map_err(|_| {
        AgentBridgeError::InvalidRequest(format!(
            "{context} の '{key}' はオブジェクトで指定してください"
        ))
    })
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

fn parse_scene_settings_ja(
    obj: &Map<String, Value>,
) -> Result<ClipSceneSettingRefs, AgentBridgeError> {
    validate_object_keys_ja(
        "scene_settings",
        obj,
        &[
            "character_ids",
            "location_id",
            "costume_id",
            "setting_version",
            "costume_override",
        ],
    )?;
    let character_ids = match obj.get("character_ids") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(arr)) => arr
            .iter()
            .enumerate()
            .map(|(i, v)| {
                v.as_str().map(str::to_string).ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "scene_settings.character_ids[{i}] は文字列で指定してください"
                    ))
                })
            })
            .collect::<Result<Vec<_>, _>>()?,
        Some(_) => {
            return Err(AgentBridgeError::InvalidRequest(
                "scene_settings.character_ids は文字列配列で指定してください".to_string(),
            ));
        }
    };
    Ok(ClipSceneSettingRefs {
        character_ids,
        location_id: opt_non_empty_ja(obj, "location_id", "scene_settings")?,
        costume_id: opt_non_empty_ja(obj, "costume_id", "scene_settings")?,
        setting_version: opt_non_empty_ja(obj, "setting_version", "scene_settings")?,
        costume_override: opt_non_empty_ja(obj, "costume_override", "scene_settings")?,
    }
    .normalized())
}

fn merge_clip_transform_ja(
    base: &ClipTransform,
    patch: &Map<String, Value>,
) -> Result<ClipTransform, AgentBridgeError> {
    validate_object_keys_ja(
        "transform",
        patch,
        &[
            "crop_x",
            "crop_y",
            "crop_width",
            "crop_height",
            "zoom",
            "pan_x",
            "pan_y",
            "rotation_deg",
            "opacity",
        ],
    )?;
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

fn merge_clip_adjustment_ja(
    base: &ClipColorAdjustment,
    patch: &Map<String, Value>,
) -> Result<ClipColorAdjustment, AgentBridgeError> {
    validate_object_keys_ja(
        "adjustment",
        patch,
        &[
            "exposure",
            "contrast",
            "highlights",
            "shadows",
            "saturation",
            "temperature",
            "tint",
        ],
    )?;
    let adj = ClipColorAdjustment {
        exposure: opt_f64_ja(patch, "exposure", "adjustment")?.unwrap_or(base.exposure),
        contrast: opt_f64_ja(patch, "contrast", "adjustment")?.unwrap_or(base.contrast),
        highlights: opt_f64_ja(patch, "highlights", "adjustment")?.unwrap_or(base.highlights),
        shadows: opt_f64_ja(patch, "shadows", "adjustment")?.unwrap_or(base.shadows),
        saturation: opt_f64_ja(patch, "saturation", "adjustment")?.unwrap_or(base.saturation),
        temperature: opt_f64_ja(patch, "temperature", "adjustment")?.unwrap_or(base.temperature),
        tint: opt_f64_ja(patch, "tint", "adjustment")?.unwrap_or(base.tint),
    };
    check_range_ja("adjustment.exposure", adj.exposure, -5.0, 5.0, "")?;
    check_range_ja("adjustment.contrast", adj.contrast, -1.0, 1.0, "")?;
    check_range_ja("adjustment.highlights", adj.highlights, -1.0, 1.0, "")?;
    check_range_ja("adjustment.shadows", adj.shadows, -1.0, 1.0, "")?;
    check_range_ja("adjustment.saturation", adj.saturation, -1.0, 1.0, "")?;
    check_range_ja("adjustment.temperature", adj.temperature, -1.0, 1.0, "")?;
    check_range_ja("adjustment.tint", adj.tint, -1.0, 1.0, "")?;
    Ok(adj)
}
