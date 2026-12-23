//! Pure domain model for Premiere Pro UXP-grade idempotent automated edit transactions,
//! human-edit conflict protection (both pre-apply and post-apply undo), disambiguated
//! target selection for same-named scenes/compound clips, and atomic one-shot rollback/undo
//! (Issue #481).
//!
//! Zero I/O, zero UI, zero FFmpeg dependencies.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::compound::{ClipSceneSettingRefs, CompoundClipDefinition};
use super::{
    ClipColorAdjustment, ClipTransform, TimelineClip, TimelineError, TimelineSequence,
    TimelineTrack,
};

pub const MAX_EDIT_TRANSACTION_RECORDS: usize = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EditTransactionStatus {
    Applied,
    Conflicted,
    Undone,
}

impl EditTransactionStatus {
    pub fn label_ja(self) -> &'static str {
        match self {
            Self::Applied => "適用済み",
            Self::Conflicted => "要再確認（競合）",
            Self::Undone => "取消済み",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum EditTransactionStep {
    RenameClip {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_clip_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_name_hint: Option<String>,
        new_name: String,
    },
    UpdateClipAdjustment {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_clip_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_name_hint: Option<String>,
        adjustment: ClipColorAdjustment,
    },
    UpdateClipTransform {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_clip_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_name_hint: Option<String>,
        transform: ClipTransform,
    },
    UpdateClipSceneSettings {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_clip_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_name_hint: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expected_project_id: Option<String>,
        scene_settings: ClipSceneSettingRefs,
    },
    RenameCompoundClip {
        compound_id: String,
        new_name: String,
    },
    EnsureClipOnTrack {
        track_id: String,
        clip: TimelineClip,
    },
}

/// Lightweight lossless pre-transaction snapshot used for one-shot atomic Undo.
/// Intentionally omits `edit_transactions` to prevent exponential nesting growth.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TransactionRollbackSnapshot {
    pub tracks: Vec<TimelineTrack>,
    pub compound_definitions: BTreeMap<String, CompoundClipDefinition>,
    pub clip_scene_settings: BTreeMap<String, ClipSceneSettingRefs>,
}

impl TransactionRollbackSnapshot {
    pub fn capture(seq: &TimelineSequence) -> Self {
        Self {
            tracks: seq.tracks.clone(),
            compound_definitions: seq.compound_definitions.clone(),
            clip_scene_settings: seq.clip_scene_settings.clone(),
        }
    }

    pub fn restore_into(&self, seq: &mut TimelineSequence) {
        seq.tracks = self.tracks.clone();
        seq.compound_definitions = self.compound_definitions.clone();
        seq.clip_scene_settings = self.clip_scene_settings.clone();
    }

    /// Restores ONLY the targets listed in `target_ids`, leaving all unrelated human edits,
    /// newly added clips, scene settings, and compound definitions completely untouched.
    pub fn restore_targets_into(&self, seq: &mut TimelineSequence, target_ids: &[String]) {
        for tid in target_ids {
            if let Some(compound_id) = tid.strip_prefix("compound:") {
                if let Some(orig_def) = self.compound_definitions.get(compound_id) {
                    seq.compound_definitions
                        .insert(compound_id.to_string(), orig_def.clone());
                } else {
                    seq.compound_definitions.remove(compound_id);
                }
                continue;
            }

            let orig_clip_entry = self.tracks.iter().find_map(|track| {
                track
                    .clips
                    .iter()
                    .find(|c| c.id == *tid)
                    .map(|clip| (track.id.as_str(), clip))
            });

            match orig_clip_entry {
                Some((orig_track_id, orig_clip)) => {
                    let orig_track_idx = seq.tracks.iter().position(|t| t.id == orig_track_id);
                    if let Some(target_idx) = orig_track_idx {
                        let mut replaced_on_orig = false;
                        for (ti, track) in seq.tracks.iter_mut().enumerate() {
                            if ti == target_idx {
                                if let Some(live_clip) =
                                    track.clips.iter_mut().find(|c| c.id == *tid)
                                {
                                    *live_clip = orig_clip.clone();
                                    replaced_on_orig = true;
                                }
                            } else {
                                track.clips.retain(|c| c.id != *tid);
                            }
                        }
                        if !replaced_on_orig {
                            seq.tracks[target_idx].clips.push(orig_clip.clone());
                        }
                    } else {
                        for track in &mut seq.tracks {
                            if let Some(live_clip) = track.clips.iter_mut().find(|c| c.id == *tid) {
                                *live_clip = orig_clip.clone();
                                break;
                            }
                        }
                    }
                }
                None => {
                    for track in &mut seq.tracks {
                        track.clips.retain(|c| c.id != *tid);
                    }
                }
            }

            if let Some(orig_settings) = self.clip_scene_settings.get(tid) {
                seq.clip_scene_settings
                    .insert(tid.clone(), orig_settings.clone());
            } else {
                seq.clip_scene_settings.remove(tid);
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EditTransactionRecord {
    pub tx_id: String,
    pub idempotency_key: String,
    pub request_digest: String,
    pub label: String,
    #[serde(default)]
    pub source_label: String,
    pub status: EditTransactionStatus,
    pub step_count: usize,
    #[serde(default)]
    pub target_ids: Vec<String>,
    #[serde(default)]
    pub target_labels: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub after_target_hashes: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before_snapshot: Option<TransactionRollbackSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflict_detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExecuteIdempotentTransactionRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idempotency_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_project_id: Option<String>,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub source_label: String,
    pub steps: Vec<EditTransactionStep>,
    /// Optional map of `clip_id` (or `"compound:<id>"`) -> expected pre-edit hash
    /// for detecting human edits made before retrying or applying this request.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub expected_target_hashes: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExecuteIdempotentTransactionOutcome {
    pub record: EditTransactionRecord,
    pub deduplicated: bool,
    pub applied: bool,
    pub conflicted: bool,
}

fn has_forbidden_control_chars(value: &str) -> bool {
    value
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{feff}'))
}

fn sanitize_single_line_text(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control() && !matches!(c, '\u{2028}' | '\u{2029}' | '\u{feff}'))
        .collect::<String>()
        .trim()
        .to_string()
}

fn reject_forbidden_control_chars(field_label: &str, value: &str) -> Result<(), TimelineError> {
    if has_forbidden_control_chars(value) {
        return Err(TimelineError::InvalidSpec(format!(
            "{field_label} に制御文字または不可視区切り文字を含めることはできません"
        )));
    }
    Ok(())
}

fn validate_non_empty_single_line<'a>(
    field_label: &str,
    value: &'a str,
) -> Result<&'a str, TimelineError> {
    reject_forbidden_control_chars(field_label, value)?;
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(TimelineError::InvalidSpec(format!(
            "{field_label} を空にはできません"
        )));
    }
    Ok(trimmed)
}

#[derive(Debug)]
struct NonFiniteOrSerError;

impl std::fmt::Display for NonFiniteOrSerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("non-finite float or serialization error")
    }
}

impl std::error::Error for NonFiniteOrSerError {}

impl serde::ser::Error for NonFiniteOrSerError {
    fn custom<T: std::fmt::Display>(_msg: T) -> Self {
        Self
    }
}

/// Zero-allocation `serde::Serializer` that detects any non-finite `f32`/`f64`
/// (which `serde_json` would otherwise silently collapse to `null`).
struct NonFiniteProbe;

impl serde::Serializer for NonFiniteProbe {
    type Ok = ();
    type Error = NonFiniteOrSerError;
    type SerializeSeq = Self;
    type SerializeTuple = Self;
    type SerializeTupleStruct = Self;
    type SerializeTupleVariant = Self;
    type SerializeMap = Self;
    type SerializeStruct = Self;
    type SerializeStructVariant = Self;

    fn serialize_bool(self, _v: bool) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_i8(self, _v: i8) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_i16(self, _v: i16) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_i32(self, _v: i32) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_i64(self, _v: i64) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_u8(self, _v: u8) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_u16(self, _v: u16) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_u32(self, _v: u32) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_u64(self, _v: u64) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_f32(self, v: f32) -> Result<(), Self::Error> {
        if v.is_finite() {
            Ok(())
        } else {
            Err(NonFiniteOrSerError)
        }
    }
    fn serialize_f64(self, v: f64) -> Result<(), Self::Error> {
        if v.is_finite() {
            Ok(())
        } else {
            Err(NonFiniteOrSerError)
        }
    }
    fn serialize_char(self, _v: char) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_str(self, _v: &str) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_bytes(self, _v: &[u8]) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_none(self) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_some<T: ?Sized + Serialize>(self, value: &T) -> Result<(), Self::Error> {
        value.serialize(self)
    }
    fn serialize_unit(self) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_unit_struct(self, _name: &'static str) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_unit_variant(
        self,
        _name: &'static str,
        _variant_index: u32,
        _variant: &'static str,
    ) -> Result<(), Self::Error> {
        Ok(())
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(
        self,
        _name: &'static str,
        value: &T,
    ) -> Result<(), Self::Error> {
        value.serialize(self)
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        _name: &'static str,
        _variant_index: u32,
        _variant: &'static str,
        value: &T,
    ) -> Result<(), Self::Error> {
        value.serialize(self)
    }
    fn serialize_seq(self, _len: Option<usize>) -> Result<Self::SerializeSeq, Self::Error> {
        Ok(self)
    }
    fn serialize_tuple(self, _len: usize) -> Result<Self::SerializeTuple, Self::Error> {
        Ok(self)
    }
    fn serialize_tuple_struct(
        self,
        _name: &'static str,
        _len: usize,
    ) -> Result<Self::SerializeTupleStruct, Self::Error> {
        Ok(self)
    }
    fn serialize_tuple_variant(
        self,
        _name: &'static str,
        _variant_index: u32,
        _variant: &'static str,
        _len: usize,
    ) -> Result<Self::SerializeTupleVariant, Self::Error> {
        Ok(self)
    }
    fn serialize_map(self, _len: Option<usize>) -> Result<Self::SerializeMap, Self::Error> {
        Ok(self)
    }
    fn serialize_struct(
        self,
        _name: &'static str,
        _len: usize,
    ) -> Result<Self::SerializeStruct, Self::Error> {
        Ok(self)
    }
    fn serialize_struct_variant(
        self,
        _name: &'static str,
        _variant_index: u32,
        _variant: &'static str,
        _len: usize,
    ) -> Result<Self::SerializeStructVariant, Self::Error> {
        Ok(self)
    }
}

impl serde::ser::SerializeSeq for NonFiniteProbe {
    type Ok = ();
    type Error = NonFiniteOrSerError;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), Self::Error> {
        value.serialize(NonFiniteProbe)
    }
    fn end(self) -> Result<(), Self::Error> {
        Ok(())
    }
}

impl serde::ser::SerializeTuple for NonFiniteProbe {
    type Ok = ();
    type Error = NonFiniteOrSerError;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), Self::Error> {
        value.serialize(NonFiniteProbe)
    }
    fn end(self) -> Result<(), Self::Error> {
        Ok(())
    }
}

impl serde::ser::SerializeTupleStruct for NonFiniteProbe {
    type Ok = ();
    type Error = NonFiniteOrSerError;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), Self::Error> {
        value.serialize(NonFiniteProbe)
    }
    fn end(self) -> Result<(), Self::Error> {
        Ok(())
    }
}

impl serde::ser::SerializeTupleVariant for NonFiniteProbe {
    type Ok = ();
    type Error = NonFiniteOrSerError;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), Self::Error> {
        value.serialize(NonFiniteProbe)
    }
    fn end(self) -> Result<(), Self::Error> {
        Ok(())
    }
}

impl serde::ser::SerializeMap for NonFiniteProbe {
    type Ok = ();
    type Error = NonFiniteOrSerError;
    fn serialize_key<T: ?Sized + Serialize>(&mut self, key: &T) -> Result<(), Self::Error> {
        key.serialize(NonFiniteProbe)
    }
    fn serialize_value<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), Self::Error> {
        value.serialize(NonFiniteProbe)
    }
    fn end(self) -> Result<(), Self::Error> {
        Ok(())
    }
}

impl serde::ser::SerializeStruct for NonFiniteProbe {
    type Ok = ();
    type Error = NonFiniteOrSerError;
    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        _key: &'static str,
        value: &T,
    ) -> Result<(), Self::Error> {
        value.serialize(NonFiniteProbe)
    }
    fn end(self) -> Result<(), Self::Error> {
        Ok(())
    }
}

impl serde::ser::SerializeStructVariant for NonFiniteProbe {
    type Ok = ();
    type Error = NonFiniteOrSerError;
    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        _key: &'static str,
        value: &T,
    ) -> Result<(), Self::Error> {
        value.serialize(NonFiniteProbe)
    }
    fn end(self) -> Result<(), Self::Error> {
        Ok(())
    }
}

fn canonical_json_or_debug<T: Serialize + std::fmt::Debug>(value: &T) -> String {
    // serde_json encodes NaN/±Inf as JSON `null`, which would collide across distinct values.
    if value.serialize(NonFiniteProbe).is_err() {
        return format!("__unserializable__:{value:?}");
    }
    serde_json::to_string(value).unwrap_or_else(|_| format!("__unserializable__:{value:?}"))
}

fn validate_request_strings(
    req: &ExecuteIdempotentTransactionRequest,
) -> Result<(), TimelineError> {
    if let Some(ref key) = req.idempotency_key {
        reject_forbidden_control_chars("依頼識別子", key)?;
    }
    if let Some(ref pid) = req.expected_project_id {
        reject_forbidden_control_chars("想定作品識別子", pid)?;
    }
    for target_key in req.expected_target_hashes.keys() {
        reject_forbidden_control_chars("競合検査キー", target_key)?;
    }
    for step in &req.steps {
        match step {
            EditTransactionStep::RenameClip {
                target_clip_id,
                target_name_hint,
                new_name,
            } => {
                if let Some(ref cid) = target_clip_id {
                    reject_forbidden_control_chars("対象クリップ識別子", cid)?;
                }
                if let Some(ref hint) = target_name_hint {
                    reject_forbidden_control_chars("対象場面名ヒント", hint)?;
                }
                validate_non_empty_single_line("変更後の場面名", new_name)?;
            }
            EditTransactionStep::UpdateClipAdjustment {
                target_clip_id,
                target_name_hint,
                ..
            }
            | EditTransactionStep::UpdateClipTransform {
                target_clip_id,
                target_name_hint,
                ..
            } => {
                if let Some(ref cid) = target_clip_id {
                    reject_forbidden_control_chars("対象クリップ識別子", cid)?;
                }
                if let Some(ref hint) = target_name_hint {
                    reject_forbidden_control_chars("対象場面名ヒント", hint)?;
                }
            }
            EditTransactionStep::UpdateClipSceneSettings {
                target_clip_id,
                target_name_hint,
                expected_project_id,
                scene_settings,
            } => {
                if let Some(ref cid) = target_clip_id {
                    reject_forbidden_control_chars("対象クリップ識別子", cid)?;
                }
                if let Some(ref hint) = target_name_hint {
                    reject_forbidden_control_chars("対象場面名ヒント", hint)?;
                }
                if let Some(ref pid) = expected_project_id {
                    reject_forbidden_control_chars("想定作品識別子", pid)?;
                }
                for ch_id in &scene_settings.character_ids {
                    reject_forbidden_control_chars("場面設定キャラクター識別子", ch_id)?;
                }
                if let Some(ref loc) = scene_settings.location_id {
                    reject_forbidden_control_chars("場面設定ロケーション識別子", loc)?;
                }
                if let Some(ref cos) = scene_settings.costume_id {
                    reject_forbidden_control_chars("場面設定衣装識別子", cos)?;
                }
                if let Some(ref ver) = scene_settings.setting_version {
                    reject_forbidden_control_chars("場面設定バージョン", ver)?;
                }
                if let Some(ref ov) = scene_settings.costume_override {
                    reject_forbidden_control_chars("場面設定衣装上書き", ov)?;
                }
            }
            EditTransactionStep::RenameCompoundClip {
                compound_id,
                new_name,
            } => {
                validate_non_empty_single_line("複合クリップ識別子", compound_id)?;
                validate_non_empty_single_line("変更後の複合クリップ名", new_name)?;
            }
            EditTransactionStep::EnsureClipOnTrack { track_id, clip } => {
                reject_forbidden_control_chars("トラック識別子", track_id)?;
                reject_forbidden_control_chars("クリップ識別子", &clip.id)?;
                reject_forbidden_control_chars("クリップ名", &clip.name)?;
                reject_forbidden_control_chars("クリップ素材パス", &clip.source_path)?;
            }
        }
    }
    Ok(())
}

fn fnv1a_hex(parts: &[&str]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for part in parts {
        for b in part.as_bytes() {
            hash ^= u64::from(*b);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
        hash ^= 0xff;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// Computes a deterministic content fingerprint for a single clip including its scene settings
/// and any attached per-clip metadata/effect tables. When no extra per-clip side-table entries
/// are present, the digest remains bit-identical to the legacy format for stored history compat.
pub fn compute_clip_state_hash(seq: &TimelineSequence, clip_id: &str) -> Option<String> {
    let clip = seq
        .tracks
        .iter()
        .flat_map(|t| t.clips.iter())
        .find(|c| c.id == clip_id)?;
    let clip_json = canonical_json_or_debug(clip);
    let settings_json = seq
        .clip_scene_settings
        .get(clip_id)
        .map(canonical_json_or_debug)
        .unwrap_or_default();

    let mut extras: Vec<(&str, String)> = Vec::new();
    let mut push_json = |tag: &'static str, value: Option<String>| {
        if let Some(json) = value {
            extras.push((tag, json));
        }
    };

    push_json(
        "depth_plane",
        seq.clip_depth_planes
            .get(clip_id)
            .map(canonical_json_or_debug),
    );
    push_json(
        "blend_mode",
        seq.clip_blend_modes
            .get(clip_id)
            .filter(|m| **m != super::TimelineBlendMode::Normal)
            .map(canonical_json_or_debug),
    );
    push_json(
        "audio_dsp",
        seq.clip_audio_dsp.get(clip_id).map(canonical_json_or_debug),
    );
    push_json(
        "model3d",
        seq.clip_model3d.get(clip_id).map(canonical_json_or_debug),
    );
    push_json(
        "scene_overlays",
        seq.clip_scene_overlays
            .get(clip_id)
            .filter(|v| !v.is_empty())
            .map(canonical_json_or_debug),
    );
    push_json(
        "advanced_color",
        seq.clip_advanced_color
            .get(clip_id)
            .map(canonical_json_or_debug),
    );
    push_json(
        "keyer",
        seq.clip_keyers.get(clip_id).map(canonical_json_or_debug),
    );
    push_json(
        "motion_tracking",
        seq.clip_motion_tracking
            .get(clip_id)
            .map(canonical_json_or_debug),
    );
    push_json(
        "transform_hierarchy",
        seq.clip_transform_hierarchy
            .get(clip_id)
            .map(canonical_json_or_debug),
    );
    push_json(
        "track_matte",
        seq.clip_track_mattes
            .get(clip_id)
            .map(canonical_json_or_debug),
    );
    push_json(
        "image_sequence",
        seq.clip_image_sequences
            .get(clip_id)
            .map(canonical_json_or_debug),
    );
    push_json(
        "source_fps",
        seq.clip_source_fps
            .get(clip_id)
            .map(canonical_json_or_debug),
    );
    push_json(
        "compound_instance_meta",
        seq.compound_instance_metadata
            .get(clip_id)
            .map(canonical_json_or_debug),
    );
    push_json(
        "audio_split_edit",
        seq.audio_split_edit_for_clip(clip_id)
            .map(canonical_json_or_debug),
    );
    push_json(
        "speed_ramp",
        seq.speed_ramp_for_clip(clip_id)
            .map(canonical_json_or_debug),
    );
    push_json(
        "styled_transition",
        seq.styled_transition_for_clip(clip_id)
            .map(canonical_json_or_debug),
    );

    if extras.is_empty() {
        return Some(fnv1a_hex(&[clip_id, &clip_json, &settings_json]));
    }

    let mut parts: Vec<&str> = Vec::with_capacity(3 + extras.len() * 2);
    parts.push(clip_id);
    parts.push(&clip_json);
    parts.push(&settings_json);
    for (tag, json) in &extras {
        parts.push(tag);
        parts.push(json.as_str());
    }
    Some(fnv1a_hex(&parts))
}

/// Computes a deterministic content fingerprint for a compound clip definition.
pub fn compute_compound_state_hash(seq: &TimelineSequence, compound_id: &str) -> Option<String> {
    let def = seq.compound_definitions.get(compound_id)?;
    let json = canonical_json_or_debug(def);
    Some(fnv1a_hex(&["compound", compound_id, &json]))
}

fn compute_request_digest(req: &ExecuteIdempotentTransactionRequest) -> String {
    let steps_json = canonical_json_or_debug(&req.steps);
    let exp_proj = req
        .expected_project_id
        .as_deref()
        .map(str::trim)
        .unwrap_or("");
    let clean_label = sanitize_single_line_text(&req.label);
    fnv1a_hex(&[exp_proj, &clean_label, &steps_json])
}

/// Resolves a single target clip strictly:
/// - When `target_clip_id` is supplied, matches by immutable clip ID.
/// - When only `target_name_hint` is supplied, requires EXACTLY 1 match; if >= 2 same-named
///   clips exist, refuses with an explicit ambiguity error to prevent editing the wrong scene.
fn resolve_unique_clip_indices(
    seq: &TimelineSequence,
    target_clip_id: Option<&str>,
    target_name_hint: Option<&str>,
) -> Result<(usize, usize), TimelineError> {
    if let Some(cid) = target_clip_id.map(str::trim).filter(|s| !s.is_empty()) {
        for (ti, track) in seq.tracks.iter().enumerate() {
            if let Some(ci) = track.clips.iter().position(|c| c.id == cid) {
                return Ok((ti, ci));
            }
        }
        return Err(TimelineError::ClipNotFound(cid.to_string()));
    }
    let hint = target_name_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            TimelineError::InvalidSpec(
                "対象場面の一意識別子または名前を指定してください".to_string(),
            )
        })?;
    let mut matches = Vec::new();
    for (ti, track) in seq.tracks.iter().enumerate() {
        for (ci, clip) in track.clips.iter().enumerate() {
            if clip.name == hint {
                matches.push((ti, ci));
            }
        }
    }
    match matches.len() {
        0 => Err(TimelineError::InvalidSpec(format!(
            "「{hint}」という場面・クリップが見つかりません"
        ))),
        1 => Ok(matches[0]),
        count => Err(TimelineError::InvalidSpec(format!(
            "「{hint}」と同名の場面・クリップが {count} 件あるため特定できません。誤編集を防ぐため、対象の場面を一つに指定してください。"
        ))),
    }
}

fn next_tx_id(seq: &TimelineSequence) -> Result<String, TimelineError> {
    let mut max_num = 0_u64;
    for rec in &seq.edit_transactions {
        if let Some(rest) = rec.tx_id.strip_prefix("tx_") {
            if let Ok(n) = rest.parse::<u64>() {
                max_num = max_num.max(n);
            }
        }
    }
    let next_num = max_num.checked_add(1).ok_or_else(|| {
        TimelineError::InvalidSpec("自動編集履歴の識別番号が上限に達しました".to_string())
    })?;
    Ok(format!("tx_{next_num}"))
}

fn trim_tx_history(seq: &mut TimelineSequence) {
    if seq.edit_transactions.len() > MAX_EDIT_TRANSACTION_RECORDS {
        let excess = seq.edit_transactions.len() - MAX_EDIT_TRANSACTION_RECORDS;
        seq.edit_transactions.drain(0..excess);
    }
}

/// Executes a multi-step automated edit transaction atomically with:
/// - Cross-project isolation (`expected_project_id`)
/// - Idempotent retry deduplication (and mismatch detection when same key carries different content!)
/// - Disambiguated same-name scene protection
/// - Pre-apply human-edit conflict detection (never silently overwrites)
/// - Full atomic rollback on any mid-transaction failure
/// - Lossless one-shot Undo snapshot & post-apply target hashes
pub fn execute_idempotent_transaction(
    seq: &mut TimelineSequence,
    req: ExecuteIdempotentTransactionRequest,
) -> Result<ExecuteIdempotentTransactionOutcome, TimelineError> {
    if req.steps.is_empty() {
        return Err(TimelineError::InvalidSpec(
            "実行する自動編集ステップが 0 件です".to_string(),
        ));
    }
    validate_request_strings(&req)?;
    if let Some(ref exp_pid) = req.expected_project_id {
        if !exp_pid.trim().is_empty() && exp_pid.trim() != seq.project_id {
            return Err(TimelineError::InvalidSpec(format!(
                "別作品（想定外の対象作品）への編集はブロックされました: expected={exp_pid}, actual={}",
                seq.project_id
            )));
        }
    }

    let clean_label = sanitize_single_line_text(&req.label);
    let record_label = if clean_label.is_empty() {
        "自動編集".to_string()
    } else {
        clean_label
    };
    let clean_source = sanitize_single_line_text(&req.source_label);
    let record_source_label = if clean_source.is_empty() {
        "CLI / MCP".to_string()
    } else {
        clean_source
    };

    let request_digest = compute_request_digest(&req);
    let idempotency_key = req
        .idempotency_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("idem_{request_digest}"));

    if let Some(existing) = seq
        .edit_transactions
        .iter()
        .rev()
        .find(|rec| rec.idempotency_key == idempotency_key)
    {
        if existing.request_digest != request_digest {
            return Err(TimelineError::InvalidSpec(
                "同じ依頼識別子で異なる操作内容が指定されました。誤スキップを防ぐため新しい依頼識別子を指定してください。"
                    .to_string(),
            ));
        }
        if existing.status == EditTransactionStatus::Applied {
            return Ok(ExecuteIdempotentTransactionOutcome {
                record: existing.clone(),
                deduplicated: true,
                applied: false,
                conflicted: false,
            });
        }
    }

    // Pre-apply human-edit conflict check before mutating anything.
    for (target_key, expected_hash) in &req.expected_target_hashes {
        let (expected_label, live_hash) = if let Some(cid) = target_key.strip_prefix("compound:") {
            ("複合クリップ", compute_compound_state_hash(seq, cid))
        } else {
            ("対象場面", compute_clip_state_hash(seq, target_key))
        };
        if live_hash.as_deref() != Some(expected_hash.as_str()) {
            let conflict_msg = if live_hash.is_none() {
                format!("依頼の作成後に人が{expected_label}を削除しています。自動復元・上書きせず停止しました。")
            } else {
                "依頼の作成後に人が対象場面を手直ししています。自動上書きせず停止しました。"
                    .to_string()
            };
            let tx_id = next_tx_id(seq)?;
            let rec = EditTransactionRecord {
                tx_id,
                idempotency_key,
                request_digest,
                label: record_label,
                source_label: record_source_label,
                status: EditTransactionStatus::Conflicted,
                step_count: req.steps.len(),
                target_ids: vec![target_key.clone()],
                target_labels: vec![target_key.clone()],
                after_target_hashes: BTreeMap::new(),
                before_snapshot: None,
                conflict_detail: Some(conflict_msg),
                note: None,
            };
            seq.edit_transactions.push(rec.clone());
            trim_tx_history(seq);
            return Ok(ExecuteIdempotentTransactionOutcome {
                record: rec,
                deduplicated: false,
                applied: false,
                conflicted: true,
            });
        }
    }

    let before_snapshot = TransactionRollbackSnapshot::capture(seq);
    let mut working = seq.clone();
    working.edit_transactions.clear();

    let mut target_ids: Vec<String> = Vec::new();
    let mut target_labels: Vec<String> = Vec::new();

    for step in &req.steps {
        match step {
            EditTransactionStep::RenameClip {
                target_clip_id,
                target_name_hint,
                new_name,
            } => {
                let trimmed = new_name.trim();
                if trimmed.is_empty() {
                    return Err(TimelineError::InvalidSpec(
                        "変更後の場面名を空にはできません".to_string(),
                    ));
                }
                let (ti, ci) = resolve_unique_clip_indices(
                    &working,
                    target_clip_id.as_deref(),
                    target_name_hint.as_deref(),
                )?;
                let clip = &mut working.tracks[ti].clips[ci];
                let cid = clip.id.clone();
                clip.name = trimmed.to_string();
                if !target_ids.contains(&cid) {
                    target_ids.push(cid);
                    target_labels.push(trimmed.to_string());
                }
            }
            EditTransactionStep::UpdateClipAdjustment {
                target_clip_id,
                target_name_hint,
                adjustment,
            } => {
                adjustment.validate()?;
                let (ti, ci) = resolve_unique_clip_indices(
                    &working,
                    target_clip_id.as_deref(),
                    target_name_hint.as_deref(),
                )?;
                let clip = &mut working.tracks[ti].clips[ci];
                let cid = clip.id.clone();
                let cname = clip.name.clone();
                clip.adjustment = adjustment.clone();
                if !target_ids.contains(&cid) {
                    target_ids.push(cid);
                    target_labels.push(cname);
                }
            }
            EditTransactionStep::UpdateClipTransform {
                target_clip_id,
                target_name_hint,
                transform,
            } => {
                transform.validate()?;
                let (ti, ci) = resolve_unique_clip_indices(
                    &working,
                    target_clip_id.as_deref(),
                    target_name_hint.as_deref(),
                )?;
                let clip = &mut working.tracks[ti].clips[ci];
                let cid = clip.id.clone();
                let cname = clip.name.clone();
                clip.transform = transform.clone();
                if !target_ids.contains(&cid) {
                    target_ids.push(cid);
                    target_labels.push(cname);
                }
            }
            EditTransactionStep::UpdateClipSceneSettings {
                target_clip_id,
                target_name_hint,
                expected_project_id,
                scene_settings,
            } => {
                if let Some(ref exp_pid) = expected_project_id {
                    if !exp_pid.trim().is_empty() && exp_pid.trim() != working.project_id {
                        return Err(TimelineError::InvalidSpec(
                            "同名の別作品への設定変更はブロックされました".to_string(),
                        ));
                    }
                }
                let (ti, ci) = resolve_unique_clip_indices(
                    &working,
                    target_clip_id.as_deref(),
                    target_name_hint.as_deref(),
                )?;
                let clip = &working.tracks[ti].clips[ci];
                let cid = clip.id.clone();
                let cname = clip.name.clone();
                let normalized = scene_settings.clone().normalized();
                if normalized.is_empty() {
                    working.clip_scene_settings.remove(&cid);
                } else {
                    working.clip_scene_settings.insert(cid.clone(), normalized);
                }
                if !target_ids.contains(&cid) {
                    target_ids.push(cid);
                    target_labels.push(cname);
                }
            }
            EditTransactionStep::RenameCompoundClip {
                compound_id,
                new_name,
            } => {
                let cid = compound_id.trim();
                if cid.is_empty() {
                    return Err(TimelineError::InvalidSpec(
                        "複合クリップ識別子を空にはできません".to_string(),
                    ));
                }
                let trimmed = new_name.trim();
                if trimmed.is_empty() {
                    return Err(TimelineError::InvalidSpec(
                        "変更後の複合クリップ名を空にはできません".to_string(),
                    ));
                }
                let def = working.compound_definitions.get_mut(cid).ok_or_else(|| {
                    TimelineError::InvalidSpec(format!("複合クリップが見つかりません: {cid}"))
                })?;
                def.name = trimmed.to_string();
                let key = format!("compound:{cid}");
                if !target_ids.contains(&key) {
                    target_ids.push(key);
                    target_labels.push(trimmed.to_string());
                }
            }
            EditTransactionStep::EnsureClipOnTrack { track_id, clip } => {
                clip.validate()?;
                if let Some(existing_track) = working
                    .tracks
                    .iter()
                    .find(|t| t.clips.iter().any(|existing| existing.id == clip.id))
                {
                    if existing_track.id != *track_id {
                        return Err(TimelineError::InvalidSpec(format!(
                            "クリップ識別子「{}」はすでに別トラック「{}」に存在するため重複登録できません",
                            clip.id, existing_track.id
                        )));
                    }
                } else {
                    let track = working
                        .tracks
                        .iter_mut()
                        .find(|t| t.id == *track_id)
                        .ok_or_else(|| TimelineError::TrackNotFound(track_id.clone()))?;
                    track.clips.push(clip.clone());
                }
                if !target_ids.contains(&clip.id) {
                    target_ids.push(clip.id.clone());
                    target_labels.push(clip.name.clone());
                }
            }
        }
    }

    let mut after_target_hashes = BTreeMap::new();
    for tid in &target_ids {
        let h_opt = if let Some(cid) = tid.strip_prefix("compound:") {
            compute_compound_state_hash(&working, cid)
        } else {
            compute_clip_state_hash(&working, tid)
        };
        if let Some(h) = h_opt {
            after_target_hashes.insert(tid.clone(), h);
        }
    }

    // Pre-validate tx_id allocation before mutating `seq` to keep commits atomic on overflow.
    let tx_id = next_tx_id(seq)?;

    // Commit staged changes atomically.
    seq.tracks = working.tracks;
    seq.compound_definitions = working.compound_definitions;
    seq.clip_scene_settings = working.clip_scene_settings;

    let rec = EditTransactionRecord {
        tx_id,
        idempotency_key,
        request_digest,
        label: record_label,
        source_label: record_source_label,
        status: EditTransactionStatus::Applied,
        step_count: req.steps.len(),
        target_ids,
        target_labels,
        after_target_hashes,
        before_snapshot: Some(before_snapshot),
        conflict_detail: None,
        note: None,
    };
    seq.edit_transactions.push(rec.clone());
    trim_tx_history(seq);

    Ok(ExecuteIdempotentTransactionOutcome {
        record: rec,
        deduplicated: false,
        applied: true,
        conflicted: false,
    })
}

/// Reverts an applied automated edit transaction in one shot.
/// Protects post-apply human edits: refuses to undo if any touched target's live hash
/// differs from `after_target_hashes` unless `force == true`.
pub fn undo_edit_transaction(
    seq: &mut TimelineSequence,
    tx_id: &str,
    force: bool,
) -> Result<EditTransactionRecord, TimelineError> {
    let idx = seq
        .edit_transactions
        .iter()
        .position(|r| r.tx_id == tx_id)
        .ok_or_else(|| {
            TimelineError::InvalidSpec(format!("自動編集履歴が見つかりません: {tx_id}"))
        })?;
    let status = seq.edit_transactions[idx].status;
    if status != EditTransactionStatus::Applied {
        return Err(TimelineError::InvalidSpec(format!(
            "状態「{}」の自動編集は取り消しできません",
            status.label_ja()
        )));
    }

    if !force {
        let rec = &seq.edit_transactions[idx];
        for tid in &rec.target_ids {
            if !rec.after_target_hashes.contains_key(tid) {
                return Err(TimelineError::InvalidSpec(
                    "取り消し対象の事後状態識別値が欠損しているため、手直し保護のため一括取り消しを停止しました。"
                        .to_string(),
                ));
            }
        }
        for (tid, recorded_after_hash) in &rec.after_target_hashes {
            let live_hash = if let Some(cid) = tid.strip_prefix("compound:") {
                compute_compound_state_hash(seq, cid)
            } else {
                compute_clip_state_hash(seq, tid)
            };
            if live_hash.as_deref() != Some(recorded_after_hash.as_str()) {
                return Err(TimelineError::InvalidSpec(
                    "この自動編集の適用後に人が対象場面を手直ししています。手直しを消さないよう一括取り消しを停止しました。"
                        .to_string(),
                ));
            }
        }
    }

    let target_ids = seq.edit_transactions[idx].target_ids.clone();
    let snapshot = seq.edit_transactions[idx]
        .before_snapshot
        .clone()
        .ok_or_else(|| {
            TimelineError::InvalidSpec("取り消し用の直前スナップショットがありません".to_string())
        })?;
    snapshot.restore_targets_into(seq, &target_ids);

    let rec = &mut seq.edit_transactions[idx];
    rec.status = EditTransactionStatus::Undone;
    rec.before_snapshot = None;
    rec.note = Some(if force {
        "確認のうえ強制一括取り消し".to_string()
    } else {
        "一括取り消し完了".to_string()
    });
    Ok(rec.clone())
}
