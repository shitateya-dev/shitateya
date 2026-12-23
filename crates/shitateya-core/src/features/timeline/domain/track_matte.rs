use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::{TimelineError, TimelineSequence, TrackKind};

/// 最小・最大フェザー（縁のぼかし）半径（基準解像度 px）。
pub const MAX_TRACK_MATTE_FEATHER_PX: f64 = 40.0;

fn default_hide_matte_source() -> bool {
    true
}

fn default_track_matte_enabled() -> bool {
    true
}

/// トラックマット（他素材の透明度・明るさによる型抜き合成）の適用方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrackMatteMode {
    /// マット源の不透明部分（内側）だけに映像を表示し、半透明の縁を保持する。
    #[default]
    Alpha,
    /// マット源の透明部分（外側）だけに映像を表示し、半透明の縁を反転保持する。
    AlphaInverted,
    /// マット源の明るい部分（輝度×不透明度）だけに映像を表示する。
    Luma,
    /// マット源の暗い部分（1 − 輝度×不透明度）だけに映像を表示する。
    LumaInverted,
}

impl TrackMatteMode {
    pub fn is_inverted(self) -> bool {
        matches!(self, Self::AlphaInverted | Self::LumaInverted)
    }

    pub fn uses_luma(self) -> bool {
        matches!(self, Self::Luma | Self::LumaInverted)
    }
}

/// タイムライン上の映像クリップへ適用するトラックマット設定（`.sht` 永続化対象）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClipTrackMatteSpec {
    /// 型（表示範囲）を与えるマット源クリップの ID。
    pub matte_clip_id: String,
    /// アルファ／ルミナンス・通常／反転の適用方式。
    #[serde(default)]
    pub mode: TrackMatteMode,
    /// 確認用のマット源素材そのものを最終映像へ重ねず非表示にする（既定 true）。
    #[serde(default = "default_hide_matte_source")]
    pub hide_matte_source: bool,
    /// マット境界の追加ぼかし幅（基準解像度 px、0.0〜40.0）。
    #[serde(default)]
    pub feather_px: f64,
    /// このトラックマットを有効にするか（false のときは一時解除）。
    #[serde(default = "default_track_matte_enabled")]
    pub enabled: bool,
}

impl Default for ClipTrackMatteSpec {
    fn default() -> Self {
        Self {
            matte_clip_id: String::new(),
            mode: TrackMatteMode::Alpha,
            hide_matte_source: true,
            feather_px: 0.0,
            enabled: true,
        }
    }
}

impl ClipTrackMatteSpec {
    /// 描画・書き出しで有効に動作する設定かを返す。
    pub fn is_active(&self) -> bool {
        self.enabled && !self.matte_clip_id.trim().is_empty()
    }

    /// 値単体の妥当性を検証する（自己参照・空 ID・不正フェザーを拒否）。
    pub fn validate(&self, owner_clip_id: &str) -> Result<(), TimelineError> {
        let matte_id = self.matte_clip_id.trim();
        if matte_id.is_empty() {
            return Err(TimelineError::InvalidSpec(
                "トラックマットの型にする素材を選択してください".to_string(),
            ));
        }
        if matte_id == owner_clip_id.trim() {
            return Err(TimelineError::InvalidSpec(
                "クリップ自身を自分のトラックマット源に指定することはできません".to_string(),
            ));
        }
        if !self.feather_px.is_finite()
            || self.feather_px < 0.0
            || self.feather_px > MAX_TRACK_MATTE_FEATHER_PX
        {
            return Err(TimelineError::InvalidSpec(format!(
                "縁のぼかし幅は 0.0〜{MAX_TRACK_MATTE_FEATHER_PX:.0}px の範囲で指定してください"
            )));
        }
        Ok(())
    }
}

/// シーケンス全体に対してトラックマット設定の整合性（存在・種別・循環参照なし）を検証する。
pub fn validate_sequence_track_matte(
    sequence: &TimelineSequence,
    owner_clip_id: &str,
    spec: &ClipTrackMatteSpec,
) -> Result<(), TimelineError> {
    spec.validate(owner_clip_id)?;

    let owner_track_kind = find_clip_track_kind(sequence, owner_clip_id)
        .ok_or_else(|| TimelineError::ClipNotFound(owner_clip_id.to_string()))?;
    if owner_track_kind != TrackKind::Video {
        return Err(TimelineError::InvalidSpec(
            "トラックマットは映像・画像トラックのクリップにのみ設定できます".to_string(),
        ));
    }

    let matte_id = spec.matte_clip_id.trim();
    let matte_track_kind = find_clip_track_kind(sequence, matte_id).ok_or_else(|| {
        TimelineError::InvalidSpec(format!(
            "トラックマット源に指定された素材 '{matte_id}' がタイムラインに見つかりません"
        ))
    })?;
    if matte_track_kind != TrackKind::Video {
        return Err(TimelineError::InvalidSpec(
            "音声トラックのクリップはトラックマット源に指定できません（映像・文字・図形素材を選んでください）"
                .to_string(),
        ));
    }

    // 循環参照（A -> B -> A など）を検出して拒否する。
    let mut visited = BTreeSet::new();
    visited.insert(owner_clip_id.trim().to_string());
    let mut cursor = matte_id.to_string();
    while !cursor.is_empty() {
        if !visited.insert(cursor.clone()) {
            return Err(TimelineError::InvalidSpec(
                "トラックマットの参照が循環しているため設定できません".to_string(),
            ));
        }
        if let Some(next_spec) = sequence.clip_track_mattes.get(&cursor) {
            if next_spec.is_active() {
                cursor = next_spec.matte_clip_id.trim().to_string();
                continue;
            }
        }
        break;
    }

    Ok(())
}

/// 確認用の形（マット源）として最終出力から自動非表示にすべきクリップ ID 集合を返す。
pub fn hidden_track_matte_source_ids(
    clip_track_mattes: &BTreeMap<String, ClipTrackMatteSpec>,
) -> BTreeSet<String> {
    clip_track_mattes
        .values()
        .filter(|spec| spec.is_active() && spec.hide_matte_source)
        .map(|spec| spec.matte_clip_id.trim().to_string())
        .collect()
}

/// 有効なトラックマットが参照している全マット源クリップ ID 集合を返す（表示・非表示を問わない）。
pub fn referenced_track_matte_source_ids(
    clip_track_mattes: &BTreeMap<String, ClipTrackMatteSpec>,
) -> BTreeSet<String> {
    clip_track_mattes
        .values()
        .filter(|spec| spec.is_active())
        .map(|spec| spec.matte_clip_id.trim().to_string())
        .collect()
}

/// 1 画素のマット RGBA から反転前の基本マット強度（`0.0..=1.0`）を算出する単一純粋関数。
#[inline]
pub fn raw_matte_channel_value(rgba: [u8; 4], mode: TrackMatteMode) -> f32 {
    let alpha = f32::from(rgba[3]) / 255.0;
    if mode.uses_luma() {
        let luma = (0.2126 * f32::from(rgba[0])
            + 0.7152 * f32::from(rgba[1])
            + 0.0722 * f32::from(rgba[2]))
            / 255.0;
        (luma * alpha).clamp(0.0, 1.0)
    } else {
        alpha
    }
}

/// マット強度 `raw`（`0.0..=1.0`）に通常／反転を適用した最終透過係数（`0.0..=1.0`）を返す。
#[inline]
pub fn matte_factor_from_channel(raw: f32, mode: TrackMatteMode) -> f32 {
    let clamped = if raw.is_nan() {
        0.0
    } else {
        raw.clamp(0.0, 1.0)
    };
    if mode.is_inverted() {
        1.0 - clamped
    } else {
        clamped
    }
}

fn find_clip_track_kind(sequence: &TimelineSequence, clip_id: &str) -> Option<TrackKind> {
    sequence.tracks.iter().find_map(|track| {
        track
            .clips
            .iter()
            .any(|clip| clip.id == clip_id)
            .then_some(track.kind)
    })
}
