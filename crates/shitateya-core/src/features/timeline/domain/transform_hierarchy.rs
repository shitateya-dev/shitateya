//! 2D アフィン親子階層（Parenting）と支点（Anchor Point）の純粋ドメイン計算。
//!
//! Adobe After Effects のレイヤー階層モデルに従い、各クリップのローカル行列を
//! `Local = T(pan_px) * R(rotation) * S(zoom) * T(-anchor_px)` で定義し、
//! `World(child) = World(parent) * Local(child)` を単一の計算正本として評価する。
//!
//! 確認再生 PNG（`frame_renderer`）と実 FFmpeg 書き出し（`render_plan` / `smooth_zoom_renderer`）の
//! 双方が同一の [`evaluate_world_transform_at_ms`] を共有することで、親の移動・拡大・回転と
//! 子の支点中心独立回転がプレビューと書き出しで 100% 一致する。

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use super::smooth_zoom::resolve_smooth_zoom_transform_with_fps;
use super::{ClipTransform, KeyframeProperty, KeyframeSpec, TimelineError};

/// 支点オフセットの許容最小値（正規化キャンバス幅・高さ比）。
pub const MIN_ANCHOR_COORD: f64 = -2.0;
/// 支点オフセットの許容最大値（正規化キャンバス幅・高さ比）。
pub const MAX_ANCHOR_COORD: f64 = 2.0;

/// 親子チェーン探索時の安全上限（破損データでの無限ループ防止）。
const MAX_HIERARCHY_DEPTH: usize = 64;
/// クリップ ID の許容最大文字数（Unicode スカラー値数）。
const MAX_CLIP_ID_CHARS: usize = 256;
/// エラー案内文に埋め込む生 ID の最大出力文字数。
const MAX_DIAGNOSTIC_ID_CHARS: usize = 64;
/// 循環経路表示（`chain.join(" → ")`）の最大出力文字数。
const MAX_DIAGNOSTIC_CHAIN_CHARS: usize = 240;
/// 平行移動（pan）の許容範囲。
const MIN_PAN_COORD: f64 = -4.0;
const MAX_PAN_COORD: f64 = 4.0;
/// 回転角（度）の許容範囲。
const MIN_ROTATION_DEG: f64 = -3600.0;
const MAX_ROTATION_DEG: f64 = 3600.0;

#[inline]
fn is_unsafe_id_char(ch: char) -> bool {
    ch.is_control()
        || matches!(
            ch,
            '\u{2028}'
                | '\u{2029}'
                | '\u{FEFF}'
                | '\u{200B}'..='\u{200F}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2066}'..='\u{2069}'
        )
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (idx, ch) in text.chars().enumerate() {
        if idx >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

fn sanitize_id_for_diagnostic(raw: &str) -> String {
    let mut out = String::new();
    let mut out_len = 0usize;
    for ch in raw.chars() {
        let piece = if is_unsafe_id_char(ch) {
            format!("\\u{{{:04X}}}", ch as u32)
        } else {
            ch.to_string()
        };
        let piece_len = piece.chars().count();
        if out_len + piece_len > MAX_DIAGNOSTIC_ID_CHARS {
            out.push('…');
            break;
        }
        out.push_str(&piece);
        out_len += piece_len;
    }
    out
}

/// ID の前後空白・タブを除去し、空・過長・制御/不可視/区切り/双方向文字混入を拒否する。
fn validate_clip_id<'a>(raw: &'a str, label: &str) -> Result<&'a str, TimelineError> {
    let trimmed = raw.trim_matches(|c: char| matches!(c, ' ' | '\t' | '\u{3000}' | '\u{00A0}'));
    if trimmed.is_empty() {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} を空には指定できません"
        )));
    }
    if trimmed.chars().count() > MAX_CLIP_ID_CHARS {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} が長すぎます（最大 {MAX_CLIP_ID_CHARS} 文字）"
        )));
    }
    if trimmed.chars().any(is_unsafe_id_char) {
        return Err(TimelineError::InvalidSpec(format!(
            "{label}「{}」に使用できない制御文字または不可視文字が含まれています",
            sanitize_id_for_diagnostic(trimmed)
        )));
    }
    Ok(trimmed)
}

fn sanitize_transform_fields(tr: &mut ClipTransform) {
    tr.crop_x = finite_or(tr.crop_x, 0.0);
    tr.crop_y = finite_or(tr.crop_y, 0.0);
    tr.crop_width = finite_or(tr.crop_width, 1.0);
    tr.crop_height = finite_or(tr.crop_height, 1.0);
    tr.zoom = finite_or(tr.zoom, 1.0);
    tr.pan_x = finite_or(tr.pan_x, 0.0);
    tr.pan_y = finite_or(tr.pan_y, 0.0);
    tr.rotation_deg = finite_or(tr.rotation_deg, 0.0);
    tr.opacity = finite_or(tr.opacity, 1.0);
}

/// クリップごとの支点（Anchor Point）と親クリップ参照。
///
/// 既定値は `(anchor_x = 0.0, anchor_y = 0.0, parent_clip_id = None)` であり、
/// 従来の中心支点・親なしクリップと完全に後方互換である。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClipTransformHierarchySpec {
    #[serde(default)]
    pub anchor_x: f64,
    #[serde(default)]
    pub anchor_y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_clip_id: Option<String>,
}

impl Default for ClipTransformHierarchySpec {
    fn default() -> Self {
        Self {
            anchor_x: 0.0,
            anchor_y: 0.0,
            parent_clip_id: None,
        }
    }
}

impl ClipTransformHierarchySpec {
    pub fn is_default(&self) -> bool {
        self.anchor_x.abs() <= 1e-6 && self.anchor_y.abs() <= 1e-6 && self.parent_clip_id.is_none()
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_anchor_coords(self.anchor_x, self.anchor_y)?;
        if let Some(ref pid) = self.parent_clip_id {
            validate_clip_id(pid, "親クリップ ID")?;
        }
        Ok(())
    }
}

/// 支点座標 `(anchor_x, anchor_y)` の範囲・有限性を検証する。
pub fn validate_anchor_coords(anchor_x: f64, anchor_y: f64) -> Result<(), TimelineError> {
    if !anchor_x.is_finite() || !(MIN_ANCHOR_COORD..=MAX_ANCHOR_COORD).contains(&anchor_x) {
        return Err(TimelineError::InvalidSpec(format!(
            "支点 X（{anchor_x}）は {MIN_ANCHOR_COORD} 〜 {MAX_ANCHOR_COORD} の範囲で指定してください"
        )));
    }
    if !anchor_y.is_finite() || !(MIN_ANCHOR_COORD..=MAX_ANCHOR_COORD).contains(&anchor_y) {
        return Err(TimelineError::InvalidSpec(format!(
            "支点 Y（{anchor_y}）は {MIN_ANCHOR_COORD} 〜 {MAX_ANCHOR_COORD} の範囲で指定してください"
        )));
    }
    Ok(())
}

/// 解決済み祖先クリップの変形スナップショット（ルート親 → 直近親の順）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedHierarchyAncestor {
    pub clip_id: String,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub transform: ClipTransform,
    #[serde(default)]
    pub keyframes: Vec<KeyframeSpec>,
    #[serde(default)]
    pub anchor_x: f64,
    #[serde(default)]
    pub anchor_y: f64,
}

/// 描画および書き出し時に参照される、解決済みの支点＋祖先チェーン。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedClipHierarchy {
    #[serde(default)]
    pub anchor_x: f64,
    #[serde(default)]
    pub anchor_y: f64,
    /// ルート親から直近親への順に並んだ祖先一覧。
    #[serde(default)]
    pub ancestors: Vec<ResolvedHierarchyAncestor>,
}

impl ResolvedClipHierarchy {
    pub fn is_active(&self) -> bool {
        self.anchor_x.abs() > 1e-6 || self.anchor_y.abs() > 1e-6 || !self.ancestors.is_empty()
    }
}

/// キャンバス画素空間（中心原点・等方座標）における 2D 相似アフィン行列。
///
/// ```text
/// | a  -b  tx |
/// | b   a  ty |
/// | 0   0   1 |
/// ```
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Affine2D {
    pub a: f64,
    pub b: f64,
    pub tx: f64,
    pub ty: f64,
}

#[inline]
fn finite_or(v: f64, fallback: f64) -> f64 {
    let out = if v.is_finite() { v } else { fallback };
    if out == 0.0 {
        0.0
    } else {
        out
    }
}

impl Affine2D {
    pub const fn identity() -> Self {
        Self {
            a: 1.0,
            b: 0.0,
            tx: 0.0,
            ty: 0.0,
        }
    }

    /// クリップのローカル変形と支点から `T(pan_px) * R(rot) * S(zoom) * T(-anchor_px)` を構築する。
    pub fn from_local_transform(
        transform: &ClipTransform,
        anchor_x: f64,
        anchor_y: f64,
        canvas_w: u32,
        canvas_h: u32,
    ) -> Self {
        let cw = f64::from(canvas_w.max(1));
        let ch = f64::from(canvas_h.max(1));
        let zoom = finite_or(transform.zoom, 1.0).clamp(0.01, 20.0);
        let rad = finite_or(transform.rotation_deg, 0.0)
            .clamp(MIN_ROTATION_DEG, MAX_ROTATION_DEG)
            .to_radians();
        let (raw_sin, raw_cos) = rad.sin_cos();
        let sin_r = finite_or(raw_sin, 0.0);
        let cos_r = finite_or(raw_cos, 1.0);
        let a = finite_or(zoom * cos_r, 1.0);
        let b = finite_or(zoom * sin_r, 0.0);
        let pan_x = finite_or(transform.pan_x, 0.0).clamp(MIN_PAN_COORD, MAX_PAN_COORD);
        let pan_y = finite_or(transform.pan_y, 0.0).clamp(MIN_PAN_COORD, MAX_PAN_COORD);
        let safe_ax = finite_or(anchor_x, 0.0).clamp(MIN_ANCHOR_COORD, MAX_ANCHOR_COORD);
        let safe_ay = finite_or(anchor_y, 0.0).clamp(MIN_ANCHOR_COORD, MAX_ANCHOR_COORD);
        let pan_x_px = finite_or(pan_x * cw, 0.0);
        let pan_y_px = finite_or(pan_y * ch, 0.0);
        let anchor_x_px = finite_or(safe_ax * cw, 0.0);
        let anchor_y_px = finite_or(safe_ay * ch, 0.0);
        // T(pan) * R(r) * S(z) * T(-anchor):
        // tx = pan_x_px + a * (-anchor_x_px) - b * (-anchor_y_px)
        // ty = pan_y_px + b * (-anchor_x_px) + a * (-anchor_y_px)
        let tx = finite_or(pan_x_px - a * anchor_x_px + b * anchor_y_px, 0.0);
        let ty = finite_or(pan_y_px - b * anchor_x_px - a * anchor_y_px, 0.0);
        Self { a, b, tx, ty }
    }

    /// 行列積 `self * child`（親のワールド空間へ子のローカル空間を合成する）。
    pub fn compose(&self, child: &Self) -> Self {
        let a = self.a * child.a - self.b * child.b;
        let b = self.b * child.a + self.a * child.b;
        let tx = self.a * child.tx - self.b * child.ty + self.tx;
        let ty = self.b * child.tx + self.a * child.ty + self.ty;
        if a.is_finite() && b.is_finite() && tx.is_finite() && ty.is_finite() {
            Self {
                a: finite_or(a, 1.0),
                b: finite_or(b, 0.0),
                tx: finite_or(tx, 0.0),
                ty: finite_or(ty, 0.0),
            }
        } else {
            Self::identity()
        }
    }

    /// 逆行列 `self^-1` を返す。縮退行列（スケール 0）または非有限になる場合は `None`。
    pub fn inverse(&self) -> Option<Self> {
        let det = self.a * self.a + self.b * self.b;
        if !det.is_finite() || det <= 1e-12 {
            return None;
        }
        let ia = self.a / det;
        let ib = -self.b / det;
        let itx = -(ia * self.tx - ib * self.ty);
        let ity = -(ib * self.tx + ia * self.ty);
        if !ia.is_finite() || !ib.is_finite() || !itx.is_finite() || !ity.is_finite() {
            return None;
        }
        Some(Self {
            a: finite_or(ia, 1.0),
            b: finite_or(ib, 0.0),
            tx: finite_or(itx, 0.0),
            ty: finite_or(ity, 0.0),
        })
    }

    /// 点 `(x, y)` を変換する（キャンバス中心原点の画素座標系）。
    #[inline]
    pub fn transform_point(&self, x: f64, y: f64) -> (f64, f64) {
        (
            finite_or(self.a * x - self.b * y + self.tx, 0.0),
            finite_or(self.b * x + self.a * y + self.ty, 0.0),
        )
    }

    #[inline]
    pub fn uniform_scale(&self) -> f64 {
        finite_or(self.a.hypot(self.b), 0.0)
    }

    #[inline]
    pub fn rotation_deg(&self) -> f64 {
        finite_or(self.b.atan2(self.a).to_degrees(), 0.0)
    }
}

/// 特定時刻におけるクリップのワールド変形評価結果。
#[derive(Debug, Clone, PartialEq)]
pub struct WorldTransformEvaluation {
    /// 描画エンジン（`SmoothZoomMapping` / `frame_renderer`）へそのまま渡せるワールド `ClipTransform`。
    /// `pan_x` / `pan_y` はクリップ視覚中心のキャンバス中心からの正規化オフセット。
    pub world_transform: ClipTransform,
    /// `World(clip) = World(parent) * Local(clip)` の 2D 相似行列（中心原点・画素空間）。
    pub world_matrix: Affine2D,
    /// 画面左上 `(0, 0)` 基準でのクリップ支点（Anchor Point）のワールド画素座標。
    pub world_anchor_px: (f64, f64),
    /// 画面左上 `(0, 0)` 基準でのクリップ視覚中心のワールド画素座標。
    pub world_center_px: (f64, f64),
    /// 祖先と自身の回転角の連続和（±180° 折り返しによるキーフレーム飛びを防ぐ）。
    pub continuous_rotation_deg: f64,
}

/// 祖先チェーンのワールド行列と連続回転角和を `timeline_time_ms` で評価する。
pub fn evaluate_ancestors_world_matrix_at_ms(
    ancestors: &[ResolvedHierarchyAncestor],
    timeline_time_ms: f64,
    canvas_w: u32,
    canvas_h: u32,
    fps: u32,
) -> (Affine2D, f64) {
    let safe_time_ms = finite_or(timeline_time_ms, 0.0);
    // 超過段数がある場合は先頭側を走査せず、対象に最も近い末尾 MAX_HIERARCHY_DEPTH 段のみ評価する。
    let active_ancestors = if ancestors.len() > MAX_HIERARCHY_DEPTH {
        &ancestors[ancestors.len() - MAX_HIERARCHY_DEPTH..]
    } else {
        ancestors
    };
    let mut world = Affine2D::identity();
    let mut continuous_rot = 0.0_f64;
    for anc in active_ancestors {
        let anc_local_ms = finite_or(safe_time_ms - f64::from(anc.start_ms), 0.0)
            .clamp(0.0, f64::from(anc.duration_ms));
        let anc_tr = resolve_smooth_zoom_transform_with_fps(
            &anc.keyframes,
            &anc.transform,
            anc_local_ms,
            fps,
        );
        let anc_mat =
            Affine2D::from_local_transform(&anc_tr, anc.anchor_x, anc.anchor_y, canvas_w, canvas_h);
        world = world.compose(&anc_mat);
        let anc_rot = finite_or(anc_tr.rotation_deg, 0.0).clamp(MIN_ROTATION_DEG, MAX_ROTATION_DEG);
        continuous_rot = finite_or(continuous_rot + anc_rot, continuous_rot);
    }
    (world, finite_or(continuous_rot, 0.0))
}

/// 単一のワールド変形評価関数。
///
/// 確認再生 PNG（`TimelineSequence::build_active_frame_layer`）と
/// 実 FFmpeg 書き出し（`smooth_zoom_renderer::resolve_layer_transform_with_motion`）の
/// 双方から同じ関数を呼び出す。
pub fn evaluate_world_transform_at_ms(
    local_transform: &ClipTransform,
    hierarchy: &ResolvedClipHierarchy,
    timeline_time_ms: f64,
    canvas_w: u32,
    canvas_h: u32,
    fps: u32,
) -> WorldTransformEvaluation {
    let cw = f64::from(canvas_w.max(1));
    let ch = f64::from(canvas_h.max(1));
    let safe_anchor_x =
        finite_or(hierarchy.anchor_x, 0.0).clamp(MIN_ANCHOR_COORD, MAX_ANCHOR_COORD);
    let safe_anchor_y =
        finite_or(hierarchy.anchor_y, 0.0).clamp(MIN_ANCHOR_COORD, MAX_ANCHOR_COORD);

    let (parent_world, parent_rot) = evaluate_ancestors_world_matrix_at_ms(
        &hierarchy.ancestors,
        timeline_time_ms,
        canvas_w,
        canvas_h,
        fps,
    );
    let local_mat = Affine2D::from_local_transform(
        local_transform,
        safe_anchor_x,
        safe_anchor_y,
        canvas_w,
        canvas_h,
    );
    let world_matrix = parent_world.compose(&local_mat);
    let safe_local_rot =
        finite_or(local_transform.rotation_deg, 0.0).clamp(MIN_ROTATION_DEG, MAX_ROTATION_DEG);
    let continuous_rotation_deg = finite_or(parent_rot + safe_local_rot, parent_rot);

    let (anchor_rel_x, anchor_rel_y) =
        world_matrix.transform_point(safe_anchor_x * cw, safe_anchor_y * ch);
    let world_anchor_px = (
        finite_or(cw * 0.5 + anchor_rel_x, cw * 0.5),
        finite_or(ch * 0.5 + anchor_rel_y, ch * 0.5),
    );
    let world_center_px = (
        finite_or(cw * 0.5 + world_matrix.tx, cw * 0.5),
        finite_or(ch * 0.5 + world_matrix.ty, ch * 0.5),
    );

    let mut world_transform = local_transform.clone();
    sanitize_transform_fields(&mut world_transform);
    world_transform.pan_x = finite_or(world_matrix.tx / cw, 0.0);
    world_transform.pan_y = finite_or(world_matrix.ty / ch, 0.0);
    world_transform.zoom = finite_or(world_matrix.uniform_scale(), 1.0).clamp(0.01, 20.0);
    world_transform.rotation_deg = continuous_rotation_deg;

    WorldTransformEvaluation {
        world_transform,
        world_matrix,
        world_anchor_px,
        world_center_px,
        continuous_rotation_deg,
    }
}

/// ワールド行列 `target_world` を親のワールド行列 `parent_world` 配下のローカル変形へ変換する。
///
/// 得られたローカル変形に `child_anchor_x/y` を組み合わせて `parent_world * Local` を
/// 再合成すると、`target_world` と厳密に一致する。
#[allow(clippy::too_many_arguments)]
pub fn world_to_local(
    parent_world: &Affine2D,
    parent_continuous_rot_deg: f64,
    target_world: &Affine2D,
    target_continuous_rot_deg: f64,
    base_transform: &ClipTransform,
    child_anchor_x: f64,
    child_anchor_y: f64,
    canvas_w: u32,
    canvas_h: u32,
) -> Result<ClipTransform, TimelineError> {
    let parent_inv = parent_world.inverse().ok_or_else(|| {
        TimelineError::InvalidSpec(
            "親クリップの拡大率が 0 のためローカル座標へ変換できません".to_string(),
        )
    })?;
    let local_mat = parent_inv.compose(target_world);
    let cw = f64::from(canvas_w.max(1));
    let ch = f64::from(canvas_h.max(1));

    let safe_ax = finite_or(child_anchor_x, 0.0).clamp(MIN_ANCHOR_COORD, MAX_ANCHOR_COORD);
    let safe_ay = finite_or(child_anchor_y, 0.0).clamp(MIN_ANCHOR_COORD, MAX_ANCHOR_COORD);
    // Local * anchor_px = (pan_x_px, pan_y_px)
    let (pan_x_px, pan_y_px) = local_mat.transform_point(safe_ax * cw, safe_ay * ch);
    let pan_x = finite_or(pan_x_px / cw, 0.0).clamp(MIN_PAN_COORD, MAX_PAN_COORD);
    let pan_y = finite_or(pan_y_px / ch, 0.0).clamp(MIN_PAN_COORD, MAX_PAN_COORD);
    let zoom = finite_or(local_mat.uniform_scale(), 1.0).clamp(0.1, 10.0);

    let candidate_rot = finite_or(target_continuous_rot_deg - parent_continuous_rot_deg, 0.0);
    let matrix_rot = finite_or(local_mat.rotation_deg(), 0.0);
    let angle_diff = finite_or(
        ((candidate_rot - matrix_rot + 180.0).rem_euclid(360.0)) - 180.0,
        180.0,
    );
    let rotation_deg = if angle_diff.abs() < 1e-3
        && (MIN_ROTATION_DEG..=MAX_ROTATION_DEG).contains(&candidate_rot)
    {
        finite_or(candidate_rot, 0.0)
    } else {
        finite_or(matrix_rot, 0.0).clamp(MIN_ROTATION_DEG, MAX_ROTATION_DEG)
    };

    let mut out = base_transform.clone();
    sanitize_transform_fields(&mut out);
    out.pan_x = pan_x;
    out.pan_y = pan_y;
    out.zoom = zoom;
    out.rotation_deg = rotation_deg;
    Ok(out)
}

/// 連動解除（Unparent）または親付け替え時に、指定時刻 `at_time_ms` の画面上の見た目を
/// 1 ピクセルも飛ばさず維持する新しいベース変形＋調整済みキーフレーム列。
#[derive(Debug, Clone, PartialEq)]
pub struct BakedHierarchyTransform {
    pub transform: ClipTransform,
    pub keyframes: Vec<KeyframeSpec>,
}

/// 連動解除（Unparent）時に、時刻 `timeline_time_ms` における画面上の姿勢
/// （位置・拡大率・回転角）をそのまま独立クリップのローカル変形・キーフレームへ焼き込む。
#[allow(clippy::too_many_arguments)]
pub fn bake_unparent_transform_at_ms(
    clip_start_ms: u32,
    clip_duration_ms: u32,
    base_transform: &ClipTransform,
    keyframes: &[KeyframeSpec],
    hierarchy: &ResolvedClipHierarchy,
    timeline_time_ms: f64,
    canvas_w: u32,
    canvas_h: u32,
    fps: u32,
) -> Result<BakedHierarchyTransform, TimelineError> {
    let safe_time_ms = finite_or(timeline_time_ms, 0.0);
    let local_ms = finite_or(safe_time_ms - f64::from(clip_start_ms), 0.0)
        .clamp(0.0, f64::from(clip_duration_ms));
    let current_local =
        resolve_smooth_zoom_transform_with_fps(keyframes, base_transform, local_ms, fps);
    let world_eval = evaluate_world_transform_at_ms(
        &current_local,
        hierarchy,
        safe_time_ms,
        canvas_w,
        canvas_h,
        fps,
    );
    let target_local = world_to_local(
        &Affine2D::identity(),
        0.0,
        &world_eval.world_matrix,
        world_eval.continuous_rotation_deg,
        base_transform,
        hierarchy.anchor_x,
        hierarchy.anchor_y,
        canvas_w,
        canvas_h,
    )?;
    Ok(retarget_transform_and_keyframes(
        base_transform,
        keyframes,
        &current_local,
        &target_local,
    ))
}

/// 親付け替え（Reparent / Attach）時に、時刻 `timeline_time_ms` の画面上の姿勢を
/// 保ったまま新親配下のローカル変形・キーフレームへ変換する。
#[allow(clippy::too_many_arguments)]
pub fn bake_reparent_transform_at_ms(
    clip_start_ms: u32,
    clip_duration_ms: u32,
    base_transform: &ClipTransform,
    keyframes: &[KeyframeSpec],
    current_hierarchy: &ResolvedClipHierarchy,
    new_parent_ancestors: &[ResolvedHierarchyAncestor],
    timeline_time_ms: f64,
    canvas_w: u32,
    canvas_h: u32,
    fps: u32,
) -> Result<BakedHierarchyTransform, TimelineError> {
    let safe_time_ms = finite_or(timeline_time_ms, 0.0);
    let local_ms = finite_or(safe_time_ms - f64::from(clip_start_ms), 0.0)
        .clamp(0.0, f64::from(clip_duration_ms));
    let current_local =
        resolve_smooth_zoom_transform_with_fps(keyframes, base_transform, local_ms, fps);
    let current_world = evaluate_world_transform_at_ms(
        &current_local,
        current_hierarchy,
        safe_time_ms,
        canvas_w,
        canvas_h,
        fps,
    );
    let (new_parent_world, new_parent_rot) = evaluate_ancestors_world_matrix_at_ms(
        new_parent_ancestors,
        safe_time_ms,
        canvas_w,
        canvas_h,
        fps,
    );
    let target_local = world_to_local(
        &new_parent_world,
        new_parent_rot,
        &current_world.world_matrix,
        current_world.continuous_rotation_deg,
        base_transform,
        current_hierarchy.anchor_x,
        current_hierarchy.anchor_y,
        canvas_w,
        canvas_h,
    )?;
    Ok(retarget_transform_and_keyframes(
        base_transform,
        keyframes,
        &current_local,
        &target_local,
    ))
}

/// 支点変更時に「画面上のクリップ見た目を維持する」場合の新ローカル変形・キーフレームを計算する。
#[allow(clippy::too_many_arguments)]
pub fn compensate_anchor_change_preserving_visual(
    clip_start_ms: u32,
    clip_duration_ms: u32,
    base_transform: &ClipTransform,
    keyframes: &[KeyframeSpec],
    old_anchor_x: f64,
    old_anchor_y: f64,
    new_anchor_x: f64,
    new_anchor_y: f64,
    timeline_time_ms: f64,
    canvas_w: u32,
    canvas_h: u32,
    fps: u32,
) -> Result<BakedHierarchyTransform, TimelineError> {
    let safe_time_ms = finite_or(timeline_time_ms, 0.0);
    let local_ms = finite_or(safe_time_ms - f64::from(clip_start_ms), 0.0)
        .clamp(0.0, f64::from(clip_duration_ms));
    let current_local =
        resolve_smooth_zoom_transform_with_fps(keyframes, base_transform, local_ms, fps);
    let old_mat = Affine2D::from_local_transform(
        &current_local,
        old_anchor_x,
        old_anchor_y,
        canvas_w,
        canvas_h,
    );
    let target_local = world_to_local(
        &Affine2D::identity(),
        0.0,
        &old_mat,
        current_local.rotation_deg,
        base_transform,
        new_anchor_x,
        new_anchor_y,
        canvas_w,
        canvas_h,
    )?;
    Ok(retarget_transform_and_keyframes(
        base_transform,
        keyframes,
        &current_local,
        &target_local,
    ))
}

/// ベース変形を `target_local` へ更新しつつ、既存キーフレームを持つプロパティは
/// `at_time_ms` 時点で厳密に `target_local` へ一致するようオフセット／倍率シフトする。
fn retarget_transform_and_keyframes(
    base_transform: &ClipTransform,
    keyframes: &[KeyframeSpec],
    current_local_at_t: &ClipTransform,
    target_local_at_t: &ClipTransform,
) -> BakedHierarchyTransform {
    let delta_pan_x = finite_or(target_local_at_t.pan_x - current_local_at_t.pan_x, 0.0);
    let delta_pan_y = finite_or(target_local_at_t.pan_y - current_local_at_t.pan_y, 0.0);
    let zoom_ratio = if current_local_at_t.zoom.is_finite() && current_local_at_t.zoom.abs() > 1e-6
    {
        finite_or(target_local_at_t.zoom / current_local_at_t.zoom, 1.0)
    } else {
        1.0
    };
    let delta_rot = finite_or(
        target_local_at_t.rotation_deg - current_local_at_t.rotation_deg,
        0.0,
    );

    let mut next_transform = base_transform.clone();
    sanitize_transform_fields(&mut next_transform);
    next_transform.pan_x = finite_or(target_local_at_t.pan_x, 0.0);
    next_transform.pan_y = finite_or(target_local_at_t.pan_y, 0.0);
    next_transform.zoom = finite_or(target_local_at_t.zoom, 1.0);
    next_transform.rotation_deg = finite_or(target_local_at_t.rotation_deg, 0.0);

    let next_keyframes: Vec<KeyframeSpec> = keyframes
        .iter()
        .map(|kf| {
            let mut updated = kf.clone();
            match kf.property {
                KeyframeProperty::PanX => {
                    updated.value =
                        finite_or(kf.value + delta_pan_x, 0.0).clamp(MIN_PAN_COORD, MAX_PAN_COORD);
                }
                KeyframeProperty::PanY => {
                    updated.value =
                        finite_or(kf.value + delta_pan_y, 0.0).clamp(MIN_PAN_COORD, MAX_PAN_COORD);
                }
                KeyframeProperty::Zoom => {
                    updated.value = finite_or(kf.value * zoom_ratio, 1.0).clamp(0.1, 10.0);
                }
                KeyframeProperty::Rotation => {
                    updated.value = finite_or(kf.value + delta_rot, 0.0)
                        .clamp(MIN_ROTATION_DEG, MAX_ROTATION_DEG);
                }
                _ => {
                    updated.value = finite_or(updated.value, 0.0);
                }
            }
            updated
        })
        .collect();

    BakedHierarchyTransform {
        transform: next_transform,
        keyframes: next_keyframes,
    }
}

/// 親子指定 `child_clip_id -> candidate_parent_id` に自己参照・相互循環・多段循環が
/// 含まれないかを検査する。循環がある場合は日本語の理由付きエラーを返す。
pub fn detect_parent_cycle<'a, F>(
    child_clip_id: &str,
    candidate_parent_id: &str,
    mut resolve_parent: F,
) -> Result<(), TimelineError>
where
    F: FnMut(&str) -> Option<&'a str>,
{
    let child_id = validate_clip_id(child_clip_id, "子クリップ ID")?;
    let parent_id = validate_clip_id(candidate_parent_id, "親クリップ ID")?;
    if child_id == parent_id {
        return Err(TimelineError::InvalidSpec(format!(
            "クリップ「{}」自身を親には指定できません（自己循環になるため反映しませんでした）。",
            sanitize_id_for_diagnostic(child_id)
        )));
    }

    let mut chain: Vec<String> = vec![child_id.to_string(), parent_id.to_string()];
    let mut visited: BTreeSet<String> = BTreeSet::new();
    visited.insert(child_id.to_string());
    visited.insert(parent_id.to_string());

    let mut cursor = parent_id;
    for _ in 0..MAX_HIERARCHY_DEPTH {
        let Some(raw_next) = resolve_parent(cursor) else {
            return Ok(());
        };
        let next_parent = validate_clip_id(raw_next, "親クリップ ID")?;
        chain.push(next_parent.to_string());
        if next_parent == child_id || !visited.insert(next_parent.to_string()) {
            let summary = truncate_chars(&chain.join(" → "), MAX_DIAGNOSTIC_CHAIN_CHARS);
            return Err(TimelineError::InvalidSpec(format!(
                "親子関係が循環するため指定できません（循環経路: {summary}）。既存の状態は変更されていません。"
            )));
        }
        cursor = next_parent;
    }

    Err(TimelineError::InvalidSpec(format!(
        "親子階層の深さが上限（{MAX_HIERARCHY_DEPTH} 段）を超えるため設定できません。"
    )))
}
