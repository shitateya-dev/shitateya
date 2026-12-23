//! 純粋ドメイン: パスのトリミング（描き進む線）と先端追従印の弧長パラメータ化・検証・時刻評価。
//!
//! 確認再生静止画（`frame_renderer`）と実 FFmpeg 動画書き出し（`ffmpeg_exporter`）の双方が
//! このモジュールの単一評価関数 [`evaluate_trim_path_at_frame`] を共有することで、
//! 曲がり角や 3 次ベジェ曲線でも線先端と印の位置・接線向き・描き切り完了フレームを完全に一致させる。

use serde::{Deserialize, Serialize};

use super::{EasingKind, RationalFps, TimelineError};

/// 3 次ベジェ曲線 1 セグメントあたりの弧長離散化分割数。
/// 1920px 幅の大きな曲線でも弦誤差 < 0.01px に収まる精度と高速性を両立する。
const BEZIER_SUBDIVISIONS_PER_SEGMENT: usize = 128;

pub const MIN_TRIM_PATH_STROKE_WIDTH_PX: f64 = 1.0;
pub const MAX_TRIM_PATH_STROKE_WIDTH_PX: f64 = 200.0;
pub const MIN_TRIM_PATH_MARKER_SIZE_PX: f64 = 4.0;
pub const MAX_TRIM_PATH_MARKER_SIZE_PX: f64 = 512.0;
pub const MIN_TRIM_PATH_DASH_PX: f64 = 0.5;
pub const MAX_TRIM_PATH_DASH_PX: f64 = 10_000.0;

#[inline]
fn has_forbidden_control_char(value: &str) -> bool {
    value
        .chars()
        .any(|c| c.is_control() || c == '\u{2028}' || c == '\u{2029}')
}

#[inline]
fn canonical_zero(value: f64) -> f64 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

fn has_finite_anchors(anchors: &[TrimPathAnchor]) -> bool {
    anchors.iter().all(|a| {
        a.x.is_finite()
            && a.y.is_finite()
            && a.handle_in_x.is_none_or(f64::is_finite)
            && a.handle_in_y.is_none_or(f64::is_finite)
            && a.handle_out_x.is_none_or(f64::is_finite)
            && a.handle_out_y.is_none_or(f64::is_finite)
    })
}

fn default_true() -> bool {
    true
}

fn default_one() -> f64 {
    1.0
}

fn default_stroke_color_hex() -> String {
    "#38bdf8".to_string()
}

fn default_stroke_width_px() -> f64 {
    8.0
}

fn default_marker_size_px() -> f64 {
    28.0
}

fn default_marker_color_hex() -> String {
    "#f97316".to_string()
}

fn default_dash_length_px() -> f64 {
    18.0
}

fn default_dash_gap_px() -> f64 {
    12.0
}

/// 線の端点の形状。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrimPathLineCap {
    #[default]
    Round,
    Butt,
    Square,
}

/// 線の曲がり角の接続形状。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrimPathLineJoin {
    #[default]
    Round,
    Miter,
    Bevel,
}

/// 線の先端に追従する印の種別。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrimPathMarkerKind {
    None,
    #[default]
    Arrow,
    Pin,
    Circle,
    Image,
}

/// パス上の 1 頂点（直線または 3 次ベジェ曲線の制御点付きアンカー）。
///
/// 座標はキャンバスに対する正規化値（`0.0..=1.0`、画面外からの引き込み用に `-0.5..=1.5` を許容）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrimPathAnchor {
    pub x: f64,
    pub y: f64,
    /// 直前アンカーからこのアンカーへ向かう 3 次ベジェの第 2 制御点 X（省略時はアンカー自身）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle_in_x: Option<f64>,
    /// 直前アンカーからこのアンカーへ向かう 3 次ベジェの第 2 制御点 Y（省略時はアンカー自身）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle_in_y: Option<f64>,
    /// このアンカーから次アンカーへ向かう 3 次ベジェの第 1 制御点 X（省略時はアンカー自身）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle_out_x: Option<f64>,
    /// このアンカーから次アンカーへ向かう 3 次ベジェの第 1 制御点 Y（省略時はアンカー自身）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle_out_y: Option<f64>,
}

impl TrimPathAnchor {
    /// 直線頂点を作成する。
    pub fn corner(x: f64, y: f64) -> Self {
        Self {
            x,
            y,
            handle_in_x: None,
            handle_in_y: None,
            handle_out_x: None,
            handle_out_y: None,
        }
    }

    /// 制御点付き曲線頂点を作成する。
    pub fn curved(
        x: f64,
        y: f64,
        handle_in: Option<(f64, f64)>,
        handle_out: Option<(f64, f64)>,
    ) -> Self {
        Self {
            x,
            y,
            handle_in_x: handle_in.map(|(hx, _)| hx),
            handle_in_y: handle_in.map(|(_, hy)| hy),
            handle_out_x: handle_out.map(|(hx, _)| hx),
            handle_out_y: handle_out.map(|(_, hy)| hy),
        }
    }

    pub fn validate(&self, index: usize) -> Result<(), TimelineError> {
        let check = |label: &str, v: f64| -> Result<(), TimelineError> {
            if !v.is_finite() || !(-0.5..=1.5).contains(&v) {
                return Err(TimelineError::InvalidSpec(format!(
                    "Trim path anchor #{index} {label} must be finite within [-0.5, 1.5], got {v}"
                )));
            }
            Ok(())
        };
        check("x", self.x)?;
        check("y", self.y)?;
        if let Some(hx) = self.handle_in_x {
            check("handle_in_x", hx)?;
        }
        if let Some(hy) = self.handle_in_y {
            check("handle_in_y", hy)?;
        }
        if let Some(hx) = self.handle_out_x {
            check("handle_out_x", hx)?;
        }
        if let Some(hy) = self.handle_out_y {
            check("handle_out_y", hy)?;
        }
        Ok(())
    }
}

/// 線の先端を追従する印の設定。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrimPathMarkerSpec {
    #[serde(default)]
    pub kind: TrimPathMarkerKind,
    /// 印の基準サイズ（シーケンス解像度基準 px）。
    #[serde(default = "default_marker_size_px")]
    pub size_px: f64,
    /// 内蔵印の塗り色（`#RRGGBB` / `#RRGGBBAA`）。
    #[serde(default = "default_marker_color_hex")]
    pub color_hex: String,
    /// 内蔵印の縁取り色（省略時は縁なし）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border_color_hex: Option<String>,
    /// 差し替え画像ファイルパス（`kind == Image` のとき必須）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_path: Option<String>,
    /// パスの進行方向（接線角度）へ印を自動回転するか。
    #[serde(default = "default_true")]
    pub orient_to_path: bool,
    /// 接線向きに対する追加回転角（度）。
    #[serde(default)]
    pub rotation_offset_deg: f64,
    /// 進捗 0% の開始フレームでも始点に印を表示するか。
    #[serde(default = "default_true")]
    pub visible_at_start: bool,
}

impl Default for TrimPathMarkerSpec {
    fn default() -> Self {
        Self {
            kind: TrimPathMarkerKind::Arrow,
            size_px: default_marker_size_px(),
            color_hex: default_marker_color_hex(),
            border_color_hex: Some("#ffffff".to_string()),
            image_path: None,
            orient_to_path: true,
            rotation_offset_deg: 0.0,
            visible_at_start: true,
        }
    }
}

impl TrimPathMarkerSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if !self.size_px.is_finite()
            || !(MIN_TRIM_PATH_MARKER_SIZE_PX..=MAX_TRIM_PATH_MARKER_SIZE_PX)
                .contains(&self.size_px)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "Trim path marker size_px must be within [{MIN_TRIM_PATH_MARKER_SIZE_PX}, {MAX_TRIM_PATH_MARKER_SIZE_PX}]"
            )));
        }
        if parse_trim_path_hex_rgba(&self.color_hex).is_none() {
            return Err(TimelineError::InvalidSpec(format!(
                "Invalid trim path marker color_hex: {}",
                self.color_hex
            )));
        }
        if let Some(ref border) = self.border_color_hex {
            if has_forbidden_control_char(border) {
                return Err(TimelineError::InvalidSpec(
                    "Trim path marker border_color_hex must not contain control characters"
                        .to_string(),
                ));
            }
            if !border.trim().is_empty() && parse_trim_path_hex_rgba(border).is_none() {
                return Err(TimelineError::InvalidSpec(format!(
                    "Invalid trim path marker border_color_hex: {border}"
                )));
            }
        }
        if !self.rotation_offset_deg.is_finite() {
            return Err(TimelineError::InvalidSpec(
                "Trim path marker rotation_offset_deg must be finite".to_string(),
            ));
        }
        if let Some(ref path) = self.image_path {
            if has_forbidden_control_char(path) {
                return Err(TimelineError::InvalidSpec(
                    "Trim path marker image_path must not contain control characters".to_string(),
                ));
            }
        }
        if self.kind == TrimPathMarkerKind::Image
            && self
                .image_path
                .as_deref()
                .map(str::trim)
                .unwrap_or("")
                .is_empty()
        {
            return Err(TimelineError::InvalidSpec(
                "Trim path marker image_path must not be empty when kind is 'image'".to_string(),
            ));
        }
        Ok(())
    }
}

/// タイムライン上へ非破壊に重ねる「パスのトリミング＋先端追従印」演出定義。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrimPathOverlay {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// 表示・描画開始時刻（ms）。
    pub start_ms: u32,
    /// 表示され続ける総尺（ms）。
    pub duration_ms: u32,
    /// 始点から終点まで描き切る所要時間（ms）。
    /// `None` のときは `duration_ms` 全体を使って描き切る。
    /// `Some(d)` のときは `start_ms + d` で描き終え、残りの尺は完成状態を保持する。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draw_duration_ms: Option<u32>,
    /// トリミング開始位置（`0.0..=1.0`、既定 `0.0`）。
    #[serde(default)]
    pub trim_start_pct: f64,
    /// トリミング到達終点（`0.0..=1.0`、既定 `1.0`）。
    #[serde(default = "default_one")]
    pub trim_end_pct: f64,
    /// 描き進みの緩急イージング（既定 `Linear`）。
    #[serde(default)]
    pub easing: EasingKind,
    /// パス頂点列（2 点以上、直線・3 次ベジェ曲線混在可）。
    pub anchors: Vec<TrimPathAnchor>,
    /// 終点から始点へ閉じるか。
    #[serde(default)]
    pub closed: bool,
    /// 線の色（`#RRGGBB` / `#RRGGBBAA`）。
    #[serde(default = "default_stroke_color_hex")]
    pub stroke_color_hex: String,
    /// 線の太さ（シーケンス解像度基準 px）。
    #[serde(default = "default_stroke_width_px")]
    pub stroke_width_px: f64,
    /// 線の端点形状。
    #[serde(default)]
    pub line_cap: TrimPathLineCap,
    /// 線の曲がり角形状。
    #[serde(default)]
    pub line_join: TrimPathLineJoin,
    /// 不透明度（`0.0..=1.0`）。
    #[serde(default = "default_one")]
    pub opacity: f64,
    /// 破線表示するか。
    #[serde(default)]
    pub dashed: bool,
    /// 破線の線分長（px）。
    #[serde(default = "default_dash_length_px")]
    pub dash_length_px: f64,
    /// 破線の隙間長（px）。
    #[serde(default = "default_dash_gap_px")]
    pub dash_gap_px: f64,
    /// 先端追従印の設定。
    #[serde(default)]
    pub marker: TrimPathMarkerSpec,
}

impl TrimPathOverlay {
    /// 表示終了時刻（排他上限 ms）。
    pub fn end_ms(&self) -> u32 {
        self.start_ms.saturating_add(self.duration_ms)
    }

    /// 有効な描き切り所要時間（ms）。
    pub fn effective_draw_duration_ms(&self) -> u32 {
        self.draw_duration_ms
            .unwrap_or(self.duration_ms)
            .min(self.duration_ms)
            .max(1)
    }

    /// 指定時刻（ms）と表示区間が重なるかを判定する。
    pub fn overlaps_time(&self, time_ms: u32) -> bool {
        self.enabled && time_ms >= self.start_ms && time_ms < self.end_ms()
    }

    /// 開始フレーム番号（0 始まり・整数 fps 基準）。
    pub fn start_frame_index(&self, fps: u32) -> u64 {
        self.start_frame_index_rational(RationalFps::from_integer(fps.max(1)))
    }

    /// 開始フレーム番号（0 始まり・有理数 fps 基準）。
    pub fn start_frame_index_rational(&self, rate: RationalFps) -> u64 {
        rate.time_ms_to_frame(self.start_ms)
    }

    /// 終了フレーム番号（排他上限、常に `> start_frame_index`・整数 fps 基準）。
    pub fn end_frame_index(&self, fps: u32) -> u64 {
        self.end_frame_index_rational(RationalFps::from_integer(fps.max(1)))
    }

    /// 終了フレーム番号（排他上限、常に `> start_frame_index_rational`・有理数 fps 基準）。
    pub fn end_frame_index_rational(&self, rate: RationalFps) -> u64 {
        let start = self.start_frame_index_rational(rate);
        rate.time_ms_to_frame(self.end_ms())
            .max(start.saturating_add(1))
    }

    /// 線を描き終え、同時に先端印が終点へ到着する厳密なフレーム番号（0 始まり・整数 fps 基準）。
    pub fn completion_frame_index(&self, fps: u32) -> u64 {
        self.completion_frame_index_rational(RationalFps::from_integer(fps.max(1)))
    }

    /// 線を描き終え、同時に先端印が終点へ到着する厳密なフレーム番号（0 始まり・有理数 fps 基準）。
    pub fn completion_frame_index_rational(&self, rate: RationalFps) -> u64 {
        let start = self.start_frame_index_rational(rate);
        let end = self.end_frame_index_rational(rate);
        let draw_end_ms = self
            .start_ms
            .saturating_add(self.effective_draw_duration_ms());
        let raw_draw_end_frame = rate.time_ms_to_frame(draw_end_ms);
        if raw_draw_end_frame < end {
            raw_draw_end_frame.max(start)
        } else {
            end.saturating_sub(1).max(start)
        }
    }

    /// ドメイン不変条件を検証する。
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.id.trim().is_empty()
            || self.id != self.id.trim()
            || has_forbidden_control_char(&self.id)
        {
            return Err(TimelineError::InvalidSpec(
                "Trim path overlay id must not be empty, padded with whitespace, or contain control characters"
                    .to_string(),
            ));
        }
        if has_forbidden_control_char(&self.name) {
            return Err(TimelineError::InvalidSpec(
                "Trim path overlay name must not contain control characters".to_string(),
            ));
        }
        if self.duration_ms == 0 {
            return Err(TimelineError::InvalidSpec(
                "Trim path overlay duration_ms must be positive".to_string(),
            ));
        }
        if self.start_ms.checked_add(self.duration_ms).is_none() {
            return Err(TimelineError::InvalidSpec(format!(
                "Trim path overlay start_ms ({}) + duration_ms ({}) overflows u32",
                self.start_ms, self.duration_ms
            )));
        }
        if let Some(draw_ms) = self.draw_duration_ms {
            if draw_ms == 0 || draw_ms > self.duration_ms {
                return Err(TimelineError::InvalidSpec(format!(
                    "Trim path draw_duration_ms ({draw_ms}) must be within 1..={}",
                    self.duration_ms
                )));
            }
        }
        if !self.trim_start_pct.is_finite()
            || !self.trim_end_pct.is_finite()
            || !(0.0..=1.0).contains(&self.trim_start_pct)
            || !(0.0..=1.0).contains(&self.trim_end_pct)
            || self.trim_end_pct < self.trim_start_pct
        {
            return Err(TimelineError::InvalidSpec(
                "Trim path trim_start_pct and trim_end_pct must be within [0.0, 1.0] with trim_start_pct <= trim_end_pct"
                    .to_string(),
            ));
        }
        if self.anchors.len() < 2 {
            return Err(TimelineError::InvalidSpec(
                "Trim path overlay requires at least 2 anchors".to_string(),
            ));
        }
        for (idx, anchor) in self.anchors.iter().enumerate() {
            anchor.validate(idx)?;
        }
        if parse_trim_path_hex_rgba(&self.stroke_color_hex).is_none() {
            return Err(TimelineError::InvalidSpec(format!(
                "Invalid trim path stroke_color_hex: {}",
                self.stroke_color_hex
            )));
        }
        if !self.stroke_width_px.is_finite()
            || !(MIN_TRIM_PATH_STROKE_WIDTH_PX..=MAX_TRIM_PATH_STROKE_WIDTH_PX)
                .contains(&self.stroke_width_px)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "Trim path stroke_width_px must be within [{MIN_TRIM_PATH_STROKE_WIDTH_PX}, {MAX_TRIM_PATH_STROKE_WIDTH_PX}]"
            )));
        }
        if !self.opacity.is_finite() || !(0.0..=1.0).contains(&self.opacity) {
            return Err(TimelineError::InvalidSpec(
                "Trim path opacity must be within [0.0, 1.0]".to_string(),
            ));
        }
        if !self.dash_length_px.is_finite() || !self.dash_gap_px.is_finite() {
            return Err(TimelineError::InvalidSpec(
                "Trim path dash_length_px and dash_gap_px must be finite".to_string(),
            ));
        }
        if self.dashed
            && (!(MIN_TRIM_PATH_DASH_PX..=MAX_TRIM_PATH_DASH_PX).contains(&self.dash_length_px)
                || !(MIN_TRIM_PATH_DASH_PX..=MAX_TRIM_PATH_DASH_PX).contains(&self.dash_gap_px))
        {
            return Err(TimelineError::InvalidSpec(format!(
                "Trim path dash_length_px and dash_gap_px must be finite and within [{MIN_TRIM_PATH_DASH_PX}, {MAX_TRIM_PATH_DASH_PX}] when dashed is true"
            )));
        }
        self.marker.validate()?;
        Ok(())
    }
}

/// キャンバス画素空間の 2 次元座標。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TrimPathPoint {
    pub x: f64,
    pub y: f64,
}

/// 弧長テーブル上の離散サンプル点（画素空間）。
#[derive(Debug, Clone, Copy, PartialEq)]
struct ArcLengthSample {
    x: f64,
    y: f64,
    distance: f64,
    tangent_x: f64,
    tangent_y: f64,
}

/// 指定フレームにおけるトリミング済みパスと先端追従印の単一評価結果。
#[derive(Debug, Clone, PartialEq)]
pub struct EvaluatedTrimPath {
    /// イージング適用前の時間進捗（`0.0..=1.0`）。
    pub raw_progress: f64,
    /// イージング適用後の弧長進捗（`0.0..=1.0`）。
    pub eased_progress: f64,
    /// 現在の線開始割合（`0.0..=1.0`）。
    pub trim_start_frac: f64,
    /// 現在の線先端割合（`0.0..=1.0`）。
    pub trim_end_frac: f64,
    /// パス全体の弧長（px）。
    pub total_arc_length_px: f64,
    /// 現在フレームで描画される線の弧長（px）。
    pub drawn_arc_length_px: f64,
    /// 描画対象のトリミング済み折れ線頂点列（px）。未描画時は空。
    pub polyline: Vec<TrimPathPoint>,
    /// 現在の線先端（および印の中心）座標（px）。
    pub tip: TrimPathPoint,
    /// 現在の線先端における進行方向の接線角（ラジアン、`atan2(dy, dx)`）。
    pub tip_angle_rad: f64,
    /// 印を描画する最終角度（ラジアン、接線追従設定と追加回転角を反映済み）。
    pub marker_angle_rad: f64,
    /// 描き切り完了フレーム以降か。
    pub is_complete: bool,
    /// 先端印をこのフレームで描画すべきか。
    pub show_marker: bool,
}

/// `#RRGGBB` または `#RRGGBBAA` を RGBA バイト配列へ変換する。
pub fn parse_trim_path_hex_rgba(hex: &str) -> Option<[u8; 4]> {
    if has_forbidden_control_char(hex) {
        return None;
    }
    let trimmed = hex.trim().strip_prefix('#')?;
    if !trimmed.is_ascii() {
        return None;
    }
    match trimmed.len() {
        6 => {
            let r = u8::from_str_radix(&trimmed[0..2], 16).ok()?;
            let g = u8::from_str_radix(&trimmed[2..4], 16).ok()?;
            let b = u8::from_str_radix(&trimmed[4..6], 16).ok()?;
            Some([r, g, b, 255])
        }
        8 => {
            let r = u8::from_str_radix(&trimmed[0..2], 16).ok()?;
            let g = u8::from_str_radix(&trimmed[2..4], 16).ok()?;
            let b = u8::from_str_radix(&trimmed[4..6], 16).ok()?;
            let a = u8::from_str_radix(&trimmed[6..8], 16).ok()?;
            Some([r, g, b, a])
        }
        _ => None,
    }
}

/// 有効なトリミングパス群全体を覆う最小開始フレーム・最大終了フレーム範囲を返す（整数 fps 基準）。
pub fn trim_paths_active_frame_span(overlays: &[TrimPathOverlay], fps: u32) -> Option<(u64, u64)> {
    trim_paths_active_frame_span_rational(overlays, RationalFps::from_integer(fps.max(1)))
}

/// 有効なトリミングパス群全体を覆う最小開始フレーム・最大終了フレーム範囲を返す（有理数 fps 基準）。
pub fn trim_paths_active_frame_span_rational(
    overlays: &[TrimPathOverlay],
    rate: RationalFps,
) -> Option<(u64, u64)> {
    let mut min_start: Option<u64> = None;
    let mut max_end: Option<u64> = None;
    for overlay in overlays {
        if !overlay.enabled
            || overlay.anchors.len() < 2
            || overlay.duration_ms == 0
            || !has_finite_anchors(&overlay.anchors)
        {
            continue;
        }
        let s = overlay.start_frame_index_rational(rate);
        let e = overlay.end_frame_index_rational(rate);
        min_start = Some(min_start.map_or(s, |cur| cur.min(s)));
        max_end = Some(max_end.map_or(e, |cur| cur.max(e)));
    }
    match (min_start, max_end) {
        (Some(s), Some(e)) if e > s => Some((s, e)),
        _ => None,
    }
}

/// 指定フレーム番号におけるパスのトリミング状態・描画折れ線・先端印座標を評価する（整数 fps 基準）。
///
/// プレビュー PNG・FFmpeg 書き出し MP4・テスト検証のすべてがこの単一評価系を使う。
pub fn evaluate_trim_path_at_frame(
    overlay: &TrimPathOverlay,
    frame_index: u64,
    fps: u32,
    canvas_width: u32,
    canvas_height: u32,
) -> Option<EvaluatedTrimPath> {
    evaluate_trim_path_at_frame_rational(
        overlay,
        frame_index,
        RationalFps::from_integer(fps.max(1)),
        canvas_width,
        canvas_height,
    )
}

/// 指定フレーム番号におけるパスのトリミング状態・描画折れ線・先端印座標を評価する（有理数 fps 基準）。
pub fn evaluate_trim_path_at_frame_rational(
    overlay: &TrimPathOverlay,
    frame_index: u64,
    rate: RationalFps,
    canvas_width: u32,
    canvas_height: u32,
) -> Option<EvaluatedTrimPath> {
    if !overlay.enabled || overlay.anchors.len() < 2 || overlay.duration_ms == 0 {
        return None;
    }
    if canvas_width == 0 || canvas_height == 0 {
        return None;
    }

    let start_frame = overlay.start_frame_index_rational(rate);
    let end_frame = overlay.end_frame_index_rational(rate);
    if frame_index < start_frame || frame_index >= end_frame {
        return None;
    }

    if !has_finite_anchors(&overlay.anchors) {
        return None;
    }

    let completion_frame = overlay.completion_frame_index_rational(rate);
    let raw_progress = if completion_frame <= start_frame || frame_index >= completion_frame {
        1.0
    } else {
        ((frame_index - start_frame) as f64 / (completion_frame - start_frame) as f64)
            .clamp(0.0, 1.0)
    };
    let raw_eased = overlay.easing.apply(raw_progress);
    let eased_progress = canonical_zero(if raw_eased.is_finite() {
        raw_eased.clamp(0.0, 1.0)
    } else {
        raw_progress
    });
    let trim_start_frac = canonical_zero(if overlay.trim_start_pct.is_finite() {
        overlay.trim_start_pct.clamp(0.0, 1.0)
    } else {
        0.0
    });
    let raw_target_end = if overlay.trim_end_pct.is_finite() {
        overlay.trim_end_pct
    } else {
        1.0
    };
    let target_end_frac = canonical_zero(raw_target_end.clamp(trim_start_frac, 1.0));
    let trim_end_frac =
        canonical_zero(trim_start_frac + (target_end_frac - trim_start_frac) * eased_progress);

    let samples = build_arc_length_samples(
        &overlay.anchors,
        overlay.closed,
        f64::from(canvas_width),
        f64::from(canvas_height),
    );
    if samples.is_empty()
        || !samples
            .iter()
            .all(|s| s.x.is_finite() && s.y.is_finite() && s.distance.is_finite())
    {
        return None;
    }
    let total_arc_length_px = canonical_zero(samples.last().map_or(0.0, |s| s.distance));
    if !total_arc_length_px.is_finite() {
        return None;
    }
    let start_dist = trim_start_frac * total_arc_length_px;
    let end_dist = trim_end_frac * total_arc_length_px;
    let drawn_arc_length_px = canonical_zero((end_dist - start_dist).max(0.0));

    let (tip, tip_angle_rad) = sample_point_and_angle_at_distance(&samples, end_dist);
    let tip = TrimPathPoint {
        x: canonical_zero(tip.x),
        y: canonical_zero(tip.y),
    };
    let tip_angle_rad = canonical_zero(tip_angle_rad);
    if !tip.x.is_finite() || !tip.y.is_finite() || !tip_angle_rad.is_finite() {
        return None;
    }
    let polyline = if drawn_arc_length_px > 1e-4 {
        extract_trimmed_polyline(&samples, start_dist, end_dist)
    } else {
        Vec::new()
    };

    let rotation_offset_rad = if overlay.marker.rotation_offset_deg.is_finite() {
        let deg = overlay.marker.rotation_offset_deg;
        let norm_deg = if deg.abs() > 360.0 {
            deg.rem_euclid(360.0)
        } else {
            deg
        };
        canonical_zero(norm_deg).to_radians()
    } else {
        0.0
    };
    let marker_angle_rad = canonical_zero(if overlay.marker.orient_to_path {
        tip_angle_rad + rotation_offset_rad
    } else {
        rotation_offset_rad
    });
    if !marker_angle_rad.is_finite() {
        return None;
    }

    let show_marker = overlay.marker.kind != TrimPathMarkerKind::None
        && (drawn_arc_length_px > 1e-4 || overlay.marker.visible_at_start);

    Some(EvaluatedTrimPath {
        raw_progress: canonical_zero(raw_progress),
        eased_progress,
        trim_start_frac,
        trim_end_frac,
        total_arc_length_px,
        drawn_arc_length_px,
        polyline,
        tip,
        tip_angle_rad,
        marker_angle_rad,
        is_complete: frame_index >= completion_frame,
        show_marker,
    })
}

/// 指定時刻（ms）を整数 fps でフレーム番号へ変換した上で評価する補助入口。
pub fn evaluate_trim_path_at_ms(
    overlay: &TrimPathOverlay,
    time_ms: u32,
    fps: u32,
    canvas_width: u32,
    canvas_height: u32,
) -> Option<EvaluatedTrimPath> {
    evaluate_trim_path_at_ms_rational(
        overlay,
        time_ms,
        RationalFps::from_integer(fps.max(1)),
        canvas_width,
        canvas_height,
    )
}

/// 指定時刻（ms）を有理数 fps でフレーム番号へ変換した上で評価する補助入口。
pub fn evaluate_trim_path_at_ms_rational(
    overlay: &TrimPathOverlay,
    time_ms: u32,
    rate: RationalFps,
    canvas_width: u32,
    canvas_height: u32,
) -> Option<EvaluatedTrimPath> {
    let frame_index = rate.time_ms_to_frame(time_ms);
    evaluate_trim_path_at_frame_rational(overlay, frame_index, rate, canvas_width, canvas_height)
}

fn build_arc_length_samples(
    anchors: &[TrimPathAnchor],
    closed: bool,
    width: f64,
    height: f64,
) -> Vec<ArcLengthSample> {
    let mut raw_points: Vec<(f64, f64)> = Vec::new();
    let segment_count = if closed {
        anchors.len()
    } else {
        anchors.len().saturating_sub(1)
    };

    for seg_idx in 0..segment_count {
        let a = &anchors[seg_idx];
        let b = &anchors[(seg_idx + 1) % anchors.len()];
        let p0 = (a.x * width, a.y * height);
        let p3 = (b.x * width, b.y * height);
        let has_curve = a.handle_out_x.is_some()
            || a.handle_out_y.is_some()
            || b.handle_in_x.is_some()
            || b.handle_in_y.is_some();

        if seg_idx == 0 {
            raw_points.push(p0);
        }

        if !has_curve {
            raw_points.push(p3);
        } else {
            let p1 = (
                a.handle_out_x.unwrap_or(a.x) * width,
                a.handle_out_y.unwrap_or(a.y) * height,
            );
            let p2 = (
                b.handle_in_x.unwrap_or(b.x) * width,
                b.handle_in_y.unwrap_or(b.y) * height,
            );
            for step in 1..=BEZIER_SUBDIVISIONS_PER_SEGMENT {
                let u = step as f64 / BEZIER_SUBDIVISIONS_PER_SEGMENT as f64;
                raw_points.push(eval_cubic_bezier(p0, p1, p2, p3, u));
            }
        }
    }

    if raw_points.is_empty() {
        return Vec::new();
    }

    // 累積弧長を構築し、各サンプル点の進行方向接線ベクトルを求める。
    let mut samples = Vec::with_capacity(raw_points.len());
    let mut cumulative = 0.0_f64;
    for (idx, &(x, y)) in raw_points.iter().enumerate() {
        if idx > 0 {
            let (px, py) = raw_points[idx - 1];
            cumulative += (x - px).hypot(y - py);
        }
        samples.push(ArcLengthSample {
            x,
            y,
            distance: cumulative,
            tangent_x: 1.0,
            tangent_y: 0.0,
        });
    }

    // 各サンプルに出射接線（末尾は入射接線）を割り当て、ゼロ長重複点をスキップして安定化。
    let len = samples.len();
    for idx in 0..len {
        let dir = find_forward_tangent(&samples, idx)
            .or_else(|| find_backward_tangent(&samples, idx))
            .unwrap_or((1.0, 0.0));
        samples[idx].tangent_x = dir.0;
        samples[idx].tangent_y = dir.1;
    }

    samples
}

fn eval_cubic_bezier(
    p0: (f64, f64),
    p1: (f64, f64),
    p2: (f64, f64),
    p3: (f64, f64),
    u: f64,
) -> (f64, f64) {
    let inv = 1.0 - u;
    let inv2 = inv * inv;
    let inv3 = inv2 * inv;
    let u2 = u * u;
    let u3 = u2 * u;
    let x = inv3 * p0.0 + 3.0 * inv2 * u * p1.0 + 3.0 * inv * u2 * p2.0 + u3 * p3.0;
    let y = inv3 * p0.1 + 3.0 * inv2 * u * p1.1 + 3.0 * inv * u2 * p2.1 + u3 * p3.1;
    (x, y)
}

fn find_forward_tangent(samples: &[ArcLengthSample], start_idx: usize) -> Option<(f64, f64)> {
    let origin = &samples[start_idx];
    for next in &samples[start_idx + 1..] {
        let dx = next.x - origin.x;
        let dy = next.y - origin.y;
        let mag = dx.hypot(dy);
        if mag.is_finite() && mag > 1e-6 {
            return Some((dx / mag, dy / mag));
        }
    }
    None
}

fn find_backward_tangent(samples: &[ArcLengthSample], start_idx: usize) -> Option<(f64, f64)> {
    let origin = &samples[start_idx];
    for prev in samples[..start_idx].iter().rev() {
        let dx = origin.x - prev.x;
        let dy = origin.y - prev.y;
        let mag = dx.hypot(dy);
        if mag.is_finite() && mag > 1e-6 {
            return Some((dx / mag, dy / mag));
        }
    }
    None
}

fn sample_point_and_angle_at_distance(
    samples: &[ArcLengthSample],
    target_dist: f64,
) -> (TrimPathPoint, f64) {
    let Some(first) = samples.first() else {
        return (TrimPathPoint { x: 0.0, y: 0.0 }, 0.0);
    };
    let Some(last) = samples.last() else {
        return (
            TrimPathPoint {
                x: canonical_zero(first.x),
                y: canonical_zero(first.y),
            },
            canonical_zero(first.tangent_y.atan2(first.tangent_x)),
        );
    };
    if !target_dist.is_finite() || target_dist <= 0.0 || last.distance <= 1e-9 {
        return (
            TrimPathPoint {
                x: canonical_zero(first.x),
                y: canonical_zero(first.y),
            },
            canonical_zero(first.tangent_y.atan2(first.tangent_x)),
        );
    }
    if target_dist >= last.distance - 1e-9 {
        let (tx, ty) = find_backward_tangent(samples, samples.len() - 1)
            .unwrap_or((last.tangent_x, last.tangent_y));
        return (
            TrimPathPoint {
                x: canonical_zero(last.x),
                y: canonical_zero(last.y),
            },
            canonical_zero(ty.atan2(tx)),
        );
    }

    let idx = samples.partition_point(|s| s.distance < target_dist);
    let i1 = idx.clamp(1, samples.len() - 1);
    let i0 = i1 - 1;
    let s0 = &samples[i0];
    let s1 = &samples[i1];
    let seg_len = (s1.distance - s0.distance).max(1e-9);
    let local_t = ((target_dist - s0.distance) / seg_len).clamp(0.0, 1.0);
    let inv_t = 1.0 - local_t;
    let x = s0.x * inv_t + s1.x * local_t;
    let y = s0.y * inv_t + s1.y * local_t;
    let dx = s1.x - s0.x;
    let dy = s1.y - s0.y;
    let mag = dx.hypot(dy);
    let angle = if mag.is_finite() && mag > 1e-6 {
        dy.atan2(dx)
    } else {
        s0.tangent_y.atan2(s0.tangent_x)
    };
    (
        TrimPathPoint {
            x: canonical_zero(x),
            y: canonical_zero(y),
        },
        canonical_zero(angle),
    )
}

fn extract_trimmed_polyline(
    samples: &[ArcLengthSample],
    start_dist: f64,
    end_dist: f64,
) -> Vec<TrimPathPoint> {
    if !start_dist.is_finite()
        || !end_dist.is_finite()
        || samples.len() < 2
        || end_dist <= start_dist + 1e-6
    {
        return Vec::new();
    }
    let (start_pt, _) = sample_point_and_angle_at_distance(samples, start_dist);
    let (end_pt, _) = sample_point_and_angle_at_distance(samples, end_dist);

    let mut out = Vec::with_capacity(samples.len());
    out.push(start_pt);
    for s in samples {
        if s.distance > start_dist + 1e-6 && s.distance < end_dist - 1e-6 {
            out.push(TrimPathPoint { x: s.x, y: s.y });
        }
    }
    out.push(end_pt);
    out
}
