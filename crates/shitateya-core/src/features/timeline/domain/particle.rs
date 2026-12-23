//! 純粋ドメイン: 決定論的・再現可能な雨／紙吹雪パーティクル演出。
//!
//! 累積シミュレーションや乱数消費順に一切依存せず、`(seed, particle_index, frame_index)` から
//! 閉形式で位置・回転・大きさ・色を直接算出する。
//! 確認再生（`frame_renderer`）と実 FFmpeg 動画書き出し（`ffmpeg_exporter`）が
//! このモジュールの単一評価関数 [`evaluate_particle_layer_at_frame`] を共有することで、
//! 連続再生・ランダムシーク・`.sht` 保存再読込・二度書き出しの 4 経路で完全一致を保証する。

use std::f64::consts::TAU;

use serde::{Deserialize, Serialize};

use super::{RationalFps, TimelineError};

pub const MAX_PARTICLE_DENSITY: u32 = 2000;
pub const MIN_PARTICLE_ANGLE_DEG: f64 = -75.0;
pub const MAX_PARTICLE_ANGLE_DEG: f64 = 75.0;
pub const MIN_PARTICLE_WIND_SPEED: f64 = -2.0;
pub const MAX_PARTICLE_WIND_SPEED: f64 = 2.0;
pub const MIN_PARTICLE_SIZE_PX: f64 = 1.0;
pub const MAX_PARTICLE_SIZE_PX: f64 = 120.0;
pub const MIN_PARTICLE_SPEED: f64 = 0.05;
pub const MAX_PARTICLE_SPEED: f64 = 6.0;

const WRAP_MARGIN: f64 = 0.15;
const WRAP_SPAN: f64 = 1.0 + 2.0 * WRAP_MARGIN;

const CONFETTI_PALETTE: &[[u8; 3]] = &[
    [244, 63, 94],   // rose-500
    [251, 191, 36],  // amber-400
    [52, 211, 153],  // emerald-400
    [56, 189, 248],  // sky-400
    [167, 139, 250], // violet-400
    [251, 146, 60],  // orange-400
    [244, 114, 182], // pink-400
    [248, 250, 252], // slate-50
];

fn default_true() -> bool {
    true
}

fn default_seed() -> u32 {
    42
}

fn default_density() -> u32 {
    60
}

fn default_angle_deg() -> f64 {
    12.0
}

fn default_size_px() -> f64 {
    12.0
}

fn default_speed() -> f64 {
    1.15
}

fn default_opacity() -> f64 {
    0.85
}

fn default_color_hex() -> String {
    "#bfe8ff".to_string()
}

/// パーティクル演出の種別。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ParticleKind {
    #[default]
    Rain,
    Confetti,
}

/// 人物（前景映像トラック）に対する前後配置。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ParticleLayerDepth {
    /// 背景の上・人物（前面トラック）の奥へ描画する。
    Behind,
    /// 人物（全映像トラック）の手前へ描画する。
    #[default]
    Front,
}

/// 特定時間区間 `[start_ms, end_ms)` だけ粒の量（同時存在数）を上書きする指定。
///
/// 粒の識別番号 `0..max` が固定されているため、途中区間だけ量を増やしても
/// 変更前の区間に存在する粒（`i < base_density`）の ID・初期値・軌道は一切変化しない。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParticleDensityOverride {
    pub id: String,
    pub start_ms: u32,
    pub end_ms: u32,
    pub density: u32,
}

impl ParticleDensityOverride {
    pub fn validate(&self, layer_name: &str) -> Result<(), TimelineError> {
        if self.id.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(format!(
                "パーティクル「{layer_name}」の区間識別子が空です"
            )));
        }
        if self.end_ms <= self.start_ms {
            return Err(TimelineError::InvalidSpec(format!(
                "パーティクル「{layer_name}」の途中区間の終了時刻（{}ms）は開始時刻（{}ms）より後にしてください",
                self.end_ms, self.start_ms
            )));
        }
        if self.density > MAX_PARTICLE_DENSITY {
            return Err(TimelineError::InvalidSpec(format!(
                "パーティクル「{layer_name}」の途中区間の粒数（{}）は 0〜{MAX_PARTICLE_DENSITY} の範囲にしてください",
                self.density
            )));
        }
        Ok(())
    }

    pub fn covers_time_ms(&self, time_ms: u32) -> bool {
        time_ms >= self.start_ms && time_ms < self.end_ms
    }
}

/// タイムライン上へ非破壊に重ねる決定論的パーティクルレイヤー定義。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParticleLayer {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub kind: ParticleKind,
    #[serde(default)]
    pub depth: ParticleLayerDepth,
    pub start_ms: u32,
    pub duration_ms: u32,
    #[serde(default = "default_seed")]
    pub seed: u32,
    #[serde(default = "default_density")]
    pub density: u32,
    #[serde(default = "default_angle_deg")]
    pub angle_deg: f64,
    #[serde(default)]
    pub wind_speed: f64,
    #[serde(default = "default_size_px")]
    pub size_px: f64,
    #[serde(default = "default_speed")]
    pub speed: f64,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    #[serde(default = "default_color_hex")]
    pub color_hex: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub density_overrides: Vec<ParticleDensityOverride>,
}

impl ParticleLayer {
    pub fn end_ms(&self) -> u32 {
        self.start_ms.saturating_add(self.duration_ms)
    }

    /// 開始フレーム番号（0 始まり・整数 fps 基準）。
    pub fn start_frame_index(&self, fps: u32) -> u64 {
        self.start_frame_index_rational(RationalFps::from_integer(fps.max(1)))
    }

    /// 開始フレーム番号（0 始まり・有理数 fps 基準）。
    pub fn start_frame_index_rational(&self, rate: RationalFps) -> u64 {
        rate.time_ms_to_frame(self.start_ms)
    }

    /// 終了フレーム番号（排他上限・整数 fps 基準）。
    pub fn end_frame_index(&self, fps: u32) -> u64 {
        self.end_frame_index_rational(RationalFps::from_integer(fps.max(1)))
    }

    /// 終了フレーム番号（排他上限・有理数 fps 基準）。
    pub fn end_frame_index_rational(&self, rate: RationalFps) -> u64 {
        let start_frame = self.start_frame_index_rational(rate);
        let dur_frames = rate.duration_ms_to_frame_count(self.duration_ms);
        start_frame.saturating_add(dur_frames)
    }

    /// 指定時刻（ms）における有効粒子数を返す。
    ///
    /// 複数の区間が重なる場合は `(start_ms, id)` の昇順で後に来る指定を優先する。
    pub fn effective_density_at_ms(&self, time_ms: u32) -> u32 {
        let mut active: Option<&ParticleDensityOverride> = None;
        for ov in &self.density_overrides {
            if !ov.covers_time_ms(time_ms) {
                continue;
            }
            match active {
                None => active = Some(ov),
                Some(prev) => {
                    if (ov.start_ms, ov.id.as_str()) >= (prev.start_ms, prev.id.as_str()) {
                        active = Some(ov);
                    }
                }
            }
        }
        active
            .map_or(self.density, |ov| ov.density)
            .min(MAX_PARTICLE_DENSITY)
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.id.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "パーティクル演出の識別子が空です".to_string(),
            ));
        }
        if self.name.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "パーティクル演出の名前が空です".to_string(),
            ));
        }
        if self.duration_ms == 0 {
            return Err(TimelineError::InvalidSpec(format!(
                "パーティクル「{}」の表示尺は 1ms 以上にしてください",
                self.name
            )));
        }
        if self.density > MAX_PARTICLE_DENSITY {
            return Err(TimelineError::InvalidSpec(format!(
                "パーティクル「{}」の粒数（{}）は 0〜{MAX_PARTICLE_DENSITY} の範囲にしてください",
                self.name, self.density
            )));
        }
        if !self.angle_deg.is_finite()
            || !(MIN_PARTICLE_ANGLE_DEG..=MAX_PARTICLE_ANGLE_DEG).contains(&self.angle_deg)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "パーティクル「{}」の向き（{}°）は {MIN_PARTICLE_ANGLE_DEG}°〜{MAX_PARTICLE_ANGLE_DEG}° の範囲にしてください",
                self.name, self.angle_deg
            )));
        }
        if !self.wind_speed.is_finite()
            || !(MIN_PARTICLE_WIND_SPEED..=MAX_PARTICLE_WIND_SPEED).contains(&self.wind_speed)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "パーティクル「{}」の横風（{}）は {MIN_PARTICLE_WIND_SPEED}〜{MAX_PARTICLE_WIND_SPEED} の範囲にしてください",
                self.name, self.wind_speed
            )));
        }
        if !self.size_px.is_finite()
            || !(MIN_PARTICLE_SIZE_PX..=MAX_PARTICLE_SIZE_PX).contains(&self.size_px)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "パーティクル「{}」の大きさ（{}px）は {MIN_PARTICLE_SIZE_PX}〜{MAX_PARTICLE_SIZE_PX}px の範囲にしてください",
                self.name, self.size_px
            )));
        }
        if !self.speed.is_finite()
            || !(MIN_PARTICLE_SPEED..=MAX_PARTICLE_SPEED).contains(&self.speed)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "パーティクル「{}」の落下速度（{}）は {MIN_PARTICLE_SPEED}〜{MAX_PARTICLE_SPEED} の範囲にしてください",
                self.name, self.speed
            )));
        }
        if !self.opacity.is_finite() || !(0.0..=1.0).contains(&self.opacity) {
            return Err(TimelineError::InvalidSpec(format!(
                "パーティクル「{}」の不透明度（{}）は 0.0〜1.0 の範囲にしてください",
                self.name, self.opacity
            )));
        }
        if parse_particle_hex_rgba(&self.color_hex).is_none() {
            return Err(TimelineError::InvalidSpec(format!(
                "パーティクル「{}」の色指定（{}）が不正です",
                self.name, self.color_hex
            )));
        }
        for ov in &self.density_overrides {
            ov.validate(&self.name)?;
        }
        Ok(())
    }
}

/// 閉形式で評価された 1 粒の描画データ。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EvaluatedParticle {
    pub index: u32,
    pub kind: ParticleKind,
    pub x_px: f64,
    pub y_px: f64,
    /// 雨の場合は筋の太さ、紙吹雪の場合はフリップ反映後の幅（px）。
    pub width_px: f64,
    /// 雨の場合は筋の長さ、紙吹雪の場合は高さ（px）。
    pub height_px: f64,
    /// 鉛直下向き（+Y）を 0 とする回転角（ラジアン）。
    pub rotation_rad: f64,
    pub rgba: [u8; 4],
}

/// 指定の前後区分に属する有効パーティクルレイヤー全体のアクティブフレーム範囲 `[start, end)` を返す。
/// 有効なパーティクルレイヤー群全体を覆う最小開始・最大終了フレーム範囲を返す（整数 fps 基準）。
pub fn particles_active_frame_span(
    layers: &[ParticleLayer],
    depth: ParticleLayerDepth,
    fps: u32,
) -> Option<(u64, u64)> {
    particles_active_frame_span_rational(layers, depth, RationalFps::from_integer(fps.max(1)))
}

/// 有効なパーティクルレイヤー群全体を覆う最小開始・最大終了フレーム範囲を返す（有理数 fps 基準）。
pub fn particles_active_frame_span_rational(
    layers: &[ParticleLayer],
    depth: ParticleLayerDepth,
    rate: RationalFps,
) -> Option<(u64, u64)> {
    let mut min_start = u64::MAX;
    let mut max_end = 0u64;
    for layer in layers {
        if !layer.enabled || layer.depth != depth || layer.duration_ms == 0 {
            continue;
        }
        let s = layer.start_frame_index_rational(rate);
        let e = layer.end_frame_index_rational(rate);
        if e > s {
            min_start = min_start.min(s);
            max_end = max_end.max(e);
        }
    }
    if min_start < max_end {
        Some((min_start, max_end))
    } else {
        None
    }
}

/// 指定フレームにおける 1 パーティクルレイヤー内の全粒を閉形式で評価する（整数 fps 基準）。
///
/// 粒の並びは常に `0..effective_density` の決定論的順序で、
/// 再生履歴やランダムシーク順序には一切影響されない。
pub fn evaluate_particle_layer_at_frame(
    layer: &ParticleLayer,
    frame_index: u64,
    fps: u32,
    width: u32,
    height: u32,
    scale: f64,
) -> Vec<EvaluatedParticle> {
    evaluate_particle_layer_at_frame_rational(
        layer,
        frame_index,
        RationalFps::from_integer(fps.max(1)),
        width,
        height,
        scale,
    )
}

/// 指定フレームにおける 1 パーティクルレイヤー内の全粒を閉形式で評価する（有理数 fps 基準）。
pub fn evaluate_particle_layer_at_frame_rational(
    layer: &ParticleLayer,
    frame_index: u64,
    rate: RationalFps,
    width: u32,
    height: u32,
    scale: f64,
) -> Vec<EvaluatedParticle> {
    if !layer.enabled
        || layer.duration_ms == 0
        || width == 0
        || height == 0
        || !layer.opacity.is_finite()
        || layer.opacity <= 0.0
    {
        return Vec::new();
    }
    let start_frame = layer.start_frame_index_rational(rate);
    let end_frame = layer.end_frame_index_rational(rate);
    if frame_index < start_frame || frame_index >= end_frame {
        return Vec::new();
    }

    let time_ms = rate.frame_to_time_ms(frame_index);
    let active_count = layer.effective_density_at_ms(time_ms);
    if active_count == 0 {
        return Vec::new();
    }

    let safe_scale = if scale.is_finite() {
        scale.clamp(1e-3, 16.0)
    } else {
        1.0
    };
    let w = f64::from(width);
    let h = f64::from(height);
    let rate_f64 = rate.as_f64();
    let t_sec = if rate_f64.is_finite() && rate_f64 > 0.0 {
        finite_or(
            (frame_index.saturating_sub(start_frame)) as f64 / rate_f64,
            0.0,
        )
    } else {
        0.0
    };
    let angle_deg = finite_or(layer.angle_deg, 0.0);
    let speed = finite_or(layer.speed, 0.0);
    let wind_speed = finite_or(layer.wind_speed, 0.0);
    let size_px = finite_or(layer.size_px, 0.0);
    let angle_rad = angle_deg.to_radians();
    let cos_a = angle_rad.cos();
    let sin_a = angle_rad.sin();
    let base_rgba = parse_particle_hex_rgba(&layer.color_hex).unwrap_or([191, 232, 255, 255]);
    let layer_salt = stable_fnv1a64(layer.id.as_bytes());
    let seed = u64::from(layer.seed) ^ layer_salt.rotate_left(17);

    let mut out = Vec::with_capacity(active_count as usize);
    for idx in 0..active_count {
        let u_x0 = rand_u01(seed, idx, 0x01);
        let u_y0 = rand_u01(seed, idx, 0x02);
        let u_speed = rand_u01(seed, idx, 0x03);
        let u_size = rand_u01(seed, idx, 0x04);
        let u_phase = rand_u01(seed, idx, 0x05);
        let u_spin = rand_u01(seed, idx, 0x06);
        let u_color = rand_u01(seed, idx, 0x07);
        let u_alpha = rand_u01(seed, idx, 0x08);

        let speed_factor = 0.75 + 0.50 * u_speed;
        let vy_norm = finite_or(speed * speed_factor * cos_a, 0.0);
        let vx_norm = finite_or(
            speed * speed_factor * sin_a + wind_speed * (0.35 + 0.30 * u_speed),
            0.0,
        );

        let flutter_x = match layer.kind {
            ParticleKind::Rain => 0.0,
            ParticleKind::Confetti => (t_sec * (1.8 + 1.4 * u_spin) + u_phase * TAU).sin() * 0.035,
        };

        let norm_x = wrap_unit(u_x0 + vx_norm * t_sec + flutter_x) * WRAP_SPAN - WRAP_MARGIN;
        let norm_y = wrap_unit(u_y0 + vy_norm * t_sec) * WRAP_SPAN - WRAP_MARGIN;
        let x_px = norm_x * w;
        let y_px = norm_y * h;

        let alpha_f = (f64::from(base_rgba[3]) / 255.0) * layer.opacity * (0.65 + 0.35 * u_alpha);
        let alpha_u8 = (alpha_f.clamp(0.0, 1.0) * 255.0).round() as u8;
        if alpha_u8 == 0 {
            continue;
        }

        match layer.kind {
            ParticleKind::Rain => {
                let height_px =
                    finite_or(size_px * safe_scale * (0.75 + 0.55 * u_size), 2.0).max(2.0);
                let width_px =
                    finite_or(size_px * 0.16 * safe_scale * (0.85 + 0.30 * u_size), 1.0).max(1.0);
                // 実際の画面速度ベクトルに沿って筋を傾けることでアスペクト比に依存せず自然な雨になる。
                let rotation_rad = finite_or(-(vx_norm * w).atan2((vy_norm * h).max(1e-6)), 0.0);
                out.push(EvaluatedParticle {
                    index: idx,
                    kind: ParticleKind::Rain,
                    x_px,
                    y_px,
                    width_px,
                    height_px,
                    rotation_rad,
                    rgba: [base_rgba[0], base_rgba[1], base_rgba[2], alpha_u8],
                });
            }
            ParticleKind::Confetti => {
                let base_size =
                    finite_or(size_px * safe_scale * (0.80 + 0.45 * u_size), 2.0).max(2.0);
                let tumble =
                    0.32 + 0.68 * (t_sec * (2.6 + 2.0 * u_spin) + u_phase * TAU).cos().abs();
                let width_px = finite_or(base_size * tumble, 1.2).max(1.2);
                let height_px = finite_or(base_size * 0.62, 1.2).max(1.2);
                let dir = if u_spin >= 0.5 { 1.0 } else { -1.0 };
                let rotation_rad =
                    finite_or(u_phase * TAU + dir * (1.4 + 3.0 * u_spin) * t_sec, 0.0);
                let palette_idx = ((u_color * (CONFETTI_PALETTE.len() as f64)).floor() as usize)
                    .min(CONFETTI_PALETTE.len() - 1);
                let [r, g, b] = CONFETTI_PALETTE[palette_idx];
                out.push(EvaluatedParticle {
                    index: idx,
                    kind: ParticleKind::Confetti,
                    x_px,
                    y_px,
                    width_px,
                    height_px,
                    rotation_rad,
                    rgba: [r, g, b, alpha_u8],
                });
            }
        }
    }

    out
}

/// `#RGB`, `#RRGGBB`, `#RRGGBBAA` を直アルファ RGBA バイト配列へ変換する。
pub fn parse_particle_hex_rgba(hex: &str) -> Option<[u8; 4]> {
    let trimmed = hex.trim().trim_start_matches('#');
    if !trimmed.is_ascii() {
        return None;
    }
    match trimmed.len() {
        3 => {
            let r = u8::from_str_radix(&trimmed[0..1], 16).ok()?;
            let g = u8::from_str_radix(&trimmed[1..2], 16).ok()?;
            let b = u8::from_str_radix(&trimmed[2..3], 16).ok()?;
            Some([r * 17, g * 17, b * 17, 255])
        }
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

#[inline]
fn finite_or(v: f64, fallback: f64) -> f64 {
    if v.is_finite() {
        v
    } else {
        fallback
    }
}

#[inline]
fn wrap_unit(v: f64) -> f64 {
    if !v.is_finite() {
        return 0.0;
    }
    let r = v.rem_euclid(1.0);
    if !r.is_finite() || r >= 1.0 {
        0.0
    } else {
        r
    }
}

#[inline]
fn stable_fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3u64);
    }
    hash
}

/// 決定論的 SplitMix64 ベースの `[0.0, 1.0)` 擬似乱数。
#[inline]
fn rand_u01(seed: u64, particle_index: u32, lane: u64) -> f64 {
    let mut x = seed
        ^ (u64::from(particle_index).wrapping_mul(0x9e37_79b9_7f4a_7c15u64))
        ^ (lane.wrapping_mul(0xbf58_476d_1ce4_e5b9u64));
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15u64);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9u64);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11ebu64);
    x ^= x >> 31;
    // 上位 53 ビットを使って厳密に [0.0, 1.0) の f64 へ変換する。
    ((x >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
}
