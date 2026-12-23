//! 純粋ドメイン: 多層撮影（2.5D カメラ・多層視差・被写界深度ピント移動）の仕様・検証・時刻評価・透視投影数式。
//!
//! 確認再生静止画（`frame_renderer`）と実 FFmpeg 動画書き出し（`ffmpeg_exporter`）の双方が
//! このモジュールの評価関数と透視投影・錯乱円計算を共有することで、
//! 前景・人物・背景の視差・前後遮蔽・ピント移動をプレビュー PNG・保存再読込・納品 MP4 で完全に一致させる。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{EasingKind, TimelineError, TimelineSequence};

/// 基準カメラ距離（`Z = 0` の基準面からカメラまでの既定距離）。
pub const DEFAULT_DEPTH_CAMERA_Z: f64 = 5.0;
/// 既定の垂直画角（度）。
pub const DEFAULT_DEPTH_CAMERA_FOV_Y_DEG: f64 = 45.0;
/// 近クリップ面距離（ワールド単位）。
pub const DEPTH_CAMERA_NEAR: f64 = 0.1;
/// 遠クリップ面距離（ワールド単位）。
pub const DEPTH_CAMERA_FAR: f64 = 500.0;

pub const MIN_DEPTH_Z: f64 = -50.0;
pub const MAX_DEPTH_Z: f64 = 50.0;
pub const MIN_PLANE_OFFSET: f64 = -20.0;
pub const MAX_PLANE_OFFSET: f64 = 20.0;
pub const MIN_PLANE_SCALE: f64 = 0.05;
pub const MAX_PLANE_SCALE: f64 = 20.0;
pub const MIN_PLANE_TILT_DEG: f64 = -89.0;
pub const MAX_PLANE_TILT_DEG: f64 = 89.0;
pub const MIN_PLANE_ROLL_DEG: f64 = -360.0;
pub const MAX_PLANE_ROLL_DEG: f64 = 360.0;
pub const MIN_FOV_Y_DEG: f64 = 1.0;
pub const MAX_FOV_Y_DEG: f64 = 175.0;
pub const MIN_FOCUS_DISTANCE: f64 = 0.1;
pub const MAX_FOCUS_DISTANCE: f64 = 500.0;
pub const MIN_FOCUS_RANGE: f64 = 0.05;
pub const MAX_FOCUS_RANGE: f64 = 200.0;
pub const MIN_BLUR_RADIUS: f64 = 0.0;
pub const MAX_BLUR_RADIUS: f64 = 24.0;
/// 精度喪失を防ぐカメラロール角の許容上限（±100 回転相当）。
pub const MAX_CAMERA_ROLL_DEG: f64 = 36_000.0;

fn default_true() -> bool {
    true
}

fn default_one() -> f64 {
    1.0
}

fn default_camera_position() -> [f64; 3] {
    [0.0, 0.0, DEFAULT_DEPTH_CAMERA_Z]
}

fn default_camera_fov_y_deg() -> f64 {
    DEFAULT_DEPTH_CAMERA_FOV_Y_DEG
}

fn default_focus_distance() -> f64 {
    DEFAULT_DEPTH_CAMERA_Z
}

fn default_focus_range() -> f64 {
    1.0
}

fn default_blur_radius() -> f64 {
    6.0
}

/// 被写界深度のピント合わせ方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DepthFocusMode {
    /// 指定されたピント距離（またはピントキーフレーム）で合焦する。
    #[default]
    Manual,
    /// カメラ位置から注視点までの距離へ自動合焦する。
    FollowTarget,
    /// 指定クリップの奥行き面までのカメラ距離へ自動追従する。
    FollowClip,
}

/// 共有 2.5D カメラの時刻キーフレーム（シーケンス先頭からの時刻 `time_ms`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DepthCameraKeyframe {
    pub time_ms: u32,
    #[serde(default = "default_camera_position")]
    pub position: [f64; 3],
    #[serde(default)]
    pub target: [f64; 3],
    #[serde(default = "default_camera_fov_y_deg")]
    pub fov_y_deg: f64,
    #[serde(default)]
    pub roll_deg: f64,
    #[serde(default)]
    pub easing: EasingKind,
}

impl DepthCameraKeyframe {
    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_vec3("depth_camera.camera_keyframe.position", self.position)?;
        validate_vec3("depth_camera.camera_keyframe.target", self.target)?;
        validate_camera_separation(self.position, self.target)?;
        if !self.fov_y_deg.is_finite() || !(MIN_FOV_Y_DEG..=MAX_FOV_Y_DEG).contains(&self.fov_y_deg)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "depth_camera.camera_keyframe.fov_y_deg ({}) must be within [{MIN_FOV_Y_DEG}, {MAX_FOV_Y_DEG}]",
                self.fov_y_deg
            )));
        }
        if !self.roll_deg.is_finite()
            || !(-MAX_CAMERA_ROLL_DEG..=MAX_CAMERA_ROLL_DEG).contains(&self.roll_deg)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "depth_camera.camera_keyframe.roll_deg ({}) must be finite and within [-{MAX_CAMERA_ROLL_DEG}, {MAX_CAMERA_ROLL_DEG}]",
                self.roll_deg
            )));
        }
        self.easing.validate()?;
        Ok(())
    }
}

/// 被写界深度（ピント距離・ピント幅・ボケ半径・追従対象）の時刻キーフレーム。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DepthFocusKeyframe {
    pub time_ms: u32,
    #[serde(default = "default_focus_distance")]
    pub focus_distance: f64,
    #[serde(default = "default_focus_range")]
    pub focus_range: f64,
    #[serde(default = "default_blur_radius")]
    pub blur_radius: f64,
    /// 指定時は該当クリップ面のカメラ軸上距離を動的にピント距離として解決する。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focus_target_clip_id: Option<String>,
    #[serde(default)]
    pub easing: EasingKind,
}

impl DepthFocusKeyframe {
    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_focus_params(
            "depth_camera.focus_keyframe",
            self.focus_distance,
            self.focus_range,
            self.blur_radius,
        )?;
        validate_optional_clip_id(
            "depth_camera.focus_keyframe.focus_target_clip_id",
            self.focus_target_clip_id.as_deref(),
        )?;
        self.easing.validate()?;
        Ok(())
    }
}

/// シーケンス全体で共有する 2.5D 多層カメラおよび被写界深度の仕様（`.sht` 永続化対象）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DepthCameraSpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_camera_position")]
    pub camera_position: [f64; 3],
    #[serde(default)]
    pub camera_target: [f64; 3],
    #[serde(default = "default_camera_fov_y_deg")]
    pub camera_fov_y_deg: f64,
    #[serde(default)]
    pub camera_roll_deg: f64,
    #[serde(default = "default_true")]
    pub dof_enabled: bool,
    #[serde(default = "default_focus_distance")]
    pub dof_focus_distance: f64,
    #[serde(default = "default_focus_range")]
    pub dof_focus_range: f64,
    #[serde(default = "default_blur_radius")]
    pub dof_blur_radius: f64,
    #[serde(default)]
    pub dof_focus_mode: DepthFocusMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dof_focus_target_clip_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub camera_keyframes: Vec<DepthCameraKeyframe>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub focus_keyframes: Vec<DepthFocusKeyframe>,
    /// プレビューキャッシュ等の区間切り出し時に元タイムライン時刻を復元するための実行時オフセット（`.sht` 非永続化）。
    #[serde(skip)]
    pub eval_time_offset_ms: u32,
}

impl Default for DepthCameraSpec {
    fn default() -> Self {
        Self {
            enabled: false,
            camera_position: default_camera_position(),
            camera_target: [0.0, 0.0, 0.0],
            camera_fov_y_deg: default_camera_fov_y_deg(),
            camera_roll_deg: 0.0,
            dof_enabled: true,
            dof_focus_distance: default_focus_distance(),
            dof_focus_range: default_focus_range(),
            dof_blur_radius: default_blur_radius(),
            dof_focus_mode: DepthFocusMode::Manual,
            dof_focus_target_clip_id: None,
            camera_keyframes: Vec::new(),
            focus_keyframes: Vec::new(),
            eval_time_offset_ms: 0,
        }
    }
}

impl DepthCameraSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_vec3("depth_camera.camera_position", self.camera_position)?;
        validate_vec3("depth_camera.camera_target", self.camera_target)?;
        validate_camera_separation(self.camera_position, self.camera_target)?;
        if !self.camera_fov_y_deg.is_finite()
            || !(MIN_FOV_Y_DEG..=MAX_FOV_Y_DEG).contains(&self.camera_fov_y_deg)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "depth_camera.camera_fov_y_deg ({}) must be within [{MIN_FOV_Y_DEG}, {MAX_FOV_Y_DEG}]",
                self.camera_fov_y_deg
            )));
        }
        if !self.camera_roll_deg.is_finite()
            || !(-MAX_CAMERA_ROLL_DEG..=MAX_CAMERA_ROLL_DEG).contains(&self.camera_roll_deg)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "depth_camera.camera_roll_deg ({}) must be finite and within [-{MAX_CAMERA_ROLL_DEG}, {MAX_CAMERA_ROLL_DEG}]",
                self.camera_roll_deg
            )));
        }
        validate_focus_params(
            "depth_camera",
            self.dof_focus_distance,
            self.dof_focus_range,
            self.dof_blur_radius,
        )?;
        validate_optional_clip_id(
            "depth_camera.dof_focus_target_clip_id",
            self.dof_focus_target_clip_id.as_deref(),
        )?;
        for kf in &self.camera_keyframes {
            kf.validate()?;
        }
        for kf in &self.focus_keyframes {
            kf.validate()?;
        }
        Ok(())
    }

    /// 指定時刻 `time_ms` のカメラ姿勢（位置・注視点・画角・傾き）を評価する。
    pub fn evaluate_camera_pose_at_ms(&self, time_ms: f64) -> EvaluatedDepthCameraPose {
        let raw_pose = if self.camera_keyframes.is_empty() {
            EvaluatedDepthCameraPose {
                position: self.camera_position,
                target: self.camera_target,
                fov_y_deg: self.camera_fov_y_deg,
                roll_deg: self.camera_roll_deg,
            }
        } else {
            let mut sorted: Vec<&DepthCameraKeyframe> = self.camera_keyframes.iter().collect();
            sorted.sort_by_key(|kf| kf.time_ms);

            let t = normalize_eval_time_ms(time_ms, self.eval_time_offset_ms);
            if t <= f64::from(sorted[0].time_ms) {
                let first = sorted[0];
                EvaluatedDepthCameraPose {
                    position: first.position,
                    target: first.target,
                    fov_y_deg: first.fov_y_deg,
                    roll_deg: first.roll_deg,
                }
            } else {
                let last = sorted[sorted.len() - 1];
                if t >= f64::from(last.time_ms) {
                    EvaluatedDepthCameraPose {
                        position: last.position,
                        target: last.target,
                        fov_y_deg: last.fov_y_deg,
                        roll_deg: last.roll_deg,
                    }
                } else {
                    let mut pose = EvaluatedDepthCameraPose {
                        position: last.position,
                        target: last.target,
                        fov_y_deg: last.fov_y_deg,
                        roll_deg: last.roll_deg,
                    };
                    for pair in sorted.windows(2) {
                        let a = pair[0];
                        let b = pair[1];
                        let ta = f64::from(a.time_ms);
                        let tb = f64::from(b.time_ms);
                        if t >= ta && t < tb {
                            let span = tb - ta;
                            if span <= 1e-9 {
                                pose = EvaluatedDepthCameraPose {
                                    position: b.position,
                                    target: b.target,
                                    fov_y_deg: b.fov_y_deg,
                                    roll_deg: b.roll_deg,
                                };
                            } else if a.easing == EasingKind::Hold {
                                pose = EvaluatedDepthCameraPose {
                                    position: a.position,
                                    target: a.target,
                                    fov_y_deg: a.fov_y_deg,
                                    roll_deg: a.roll_deg,
                                };
                            } else {
                                let u = (t - ta) / span;
                                let easing = if b.easing != EasingKind::Linear
                                    && b.easing != EasingKind::Hold
                                {
                                    b.easing
                                } else {
                                    a.easing
                                };
                                let eased = safe_easing_apply(easing, u);
                                let sa = sanitize_camera_pose(EvaluatedDepthCameraPose {
                                    position: a.position,
                                    target: a.target,
                                    fov_y_deg: a.fov_y_deg,
                                    roll_deg: a.roll_deg,
                                });
                                let sb = sanitize_camera_pose(EvaluatedDepthCameraPose {
                                    position: b.position,
                                    target: b.target,
                                    fov_y_deg: b.fov_y_deg,
                                    roll_deg: b.roll_deg,
                                });
                                pose = EvaluatedDepthCameraPose {
                                    position: lerp_vec3(sa.position, sb.position, eased),
                                    target: lerp_vec3(sa.target, sb.target, eased),
                                    fov_y_deg: lerp_finite(sa.fov_y_deg, sb.fov_y_deg, eased),
                                    roll_deg: lerp_finite(sa.roll_deg, sb.roll_deg, eased),
                                };
                            }
                            break;
                        }
                    }
                    pose
                }
            }
        };

        sanitize_camera_pose(raw_pose)
    }

    /// 指定時刻 `time_ms` のカメラ姿勢と被写界深度（ピント距離・幅・ボケ半径）を評価する。
    ///
    /// `plane_depths_by_clip` は各クリップ ID に対する現在のカメラ軸上距離マップ（`FollowClip` および
    /// ピントキーフレームの `focus_target_clip_id` 動的解決に使用）。
    pub fn evaluate_at_ms(
        &self,
        time_ms: f64,
        plane_depths_by_clip: &BTreeMap<String, f64>,
    ) -> EvaluatedDepthCamera {
        let pose = self.evaluate_camera_pose_at_ms(time_ms);
        let target_dist = sanitize_clamped(
            vec3_length(vec3_sub(pose.target, pose.position)),
            MIN_FOCUS_DISTANCE,
            MAX_FOCUS_DISTANCE,
            DEFAULT_DEPTH_CAMERA_Z,
        );

        let resolve_kf_focus = |kf: &DepthFocusKeyframe| -> f64 {
            if let Some(ref clip_id) = kf.focus_target_clip_id {
                let trimmed = clip_id.trim();
                if !trimmed.is_empty() {
                    if let Some(&depth) = plane_depths_by_clip.get(trimmed) {
                        if depth.is_finite() && depth > DEPTH_CAMERA_NEAR {
                            return depth.clamp(MIN_FOCUS_DISTANCE, MAX_FOCUS_DISTANCE);
                        }
                    }
                }
            }
            sanitize_clamped(
                kf.focus_distance,
                MIN_FOCUS_DISTANCE,
                MAX_FOCUS_DISTANCE,
                DEFAULT_DEPTH_CAMERA_Z,
            )
        };

        let (focus_distance, focus_range, blur_radius) = if !self.focus_keyframes.is_empty() {
            let mut sorted: Vec<&DepthFocusKeyframe> = self.focus_keyframes.iter().collect();
            sorted.sort_by_key(|kf| kf.time_ms);

            let t = normalize_eval_time_ms(time_ms, self.eval_time_offset_ms);
            if t <= f64::from(sorted[0].time_ms) {
                let first = sorted[0];
                (
                    resolve_kf_focus(first),
                    sanitize_clamped(
                        first.focus_range,
                        MIN_FOCUS_RANGE,
                        MAX_FOCUS_RANGE,
                        default_focus_range(),
                    ),
                    sanitize_clamped(
                        first.blur_radius,
                        MIN_BLUR_RADIUS,
                        MAX_BLUR_RADIUS,
                        default_blur_radius(),
                    ),
                )
            } else if t >= f64::from(sorted[sorted.len() - 1].time_ms) {
                let last = sorted[sorted.len() - 1];
                (
                    resolve_kf_focus(last),
                    sanitize_clamped(
                        last.focus_range,
                        MIN_FOCUS_RANGE,
                        MAX_FOCUS_RANGE,
                        default_focus_range(),
                    ),
                    sanitize_clamped(
                        last.blur_radius,
                        MIN_BLUR_RADIUS,
                        MAX_BLUR_RADIUS,
                        default_blur_radius(),
                    ),
                )
            } else {
                let last = sorted[sorted.len() - 1];
                let mut resolved = (
                    resolve_kf_focus(last),
                    sanitize_clamped(
                        last.focus_range,
                        MIN_FOCUS_RANGE,
                        MAX_FOCUS_RANGE,
                        default_focus_range(),
                    ),
                    sanitize_clamped(
                        last.blur_radius,
                        MIN_BLUR_RADIUS,
                        MAX_BLUR_RADIUS,
                        default_blur_radius(),
                    ),
                );
                for pair in sorted.windows(2) {
                    let a = pair[0];
                    let b = pair[1];
                    let ta = f64::from(a.time_ms);
                    let tb = f64::from(b.time_ms);
                    if t >= ta && t < tb {
                        let span = tb - ta;
                        if span <= 1e-9 {
                            resolved = (
                                resolve_kf_focus(b),
                                sanitize_clamped(
                                    b.focus_range,
                                    MIN_FOCUS_RANGE,
                                    MAX_FOCUS_RANGE,
                                    default_focus_range(),
                                ),
                                sanitize_clamped(
                                    b.blur_radius,
                                    MIN_BLUR_RADIUS,
                                    MAX_BLUR_RADIUS,
                                    default_blur_radius(),
                                ),
                            );
                        } else if a.easing == EasingKind::Hold {
                            resolved = (
                                resolve_kf_focus(a),
                                sanitize_clamped(
                                    a.focus_range,
                                    MIN_FOCUS_RANGE,
                                    MAX_FOCUS_RANGE,
                                    default_focus_range(),
                                ),
                                sanitize_clamped(
                                    a.blur_radius,
                                    MIN_BLUR_RADIUS,
                                    MAX_BLUR_RADIUS,
                                    default_blur_radius(),
                                ),
                            );
                        } else {
                            let u = (t - ta) / span;
                            let easing =
                                if b.easing != EasingKind::Linear && b.easing != EasingKind::Hold {
                                    b.easing
                                } else {
                                    a.easing
                                };
                            let eased = safe_easing_apply(easing, u);
                            let fa = resolve_kf_focus(a);
                            let fb = resolve_kf_focus(b);
                            let ra = sanitize_clamped(
                                a.focus_range,
                                MIN_FOCUS_RANGE,
                                MAX_FOCUS_RANGE,
                                default_focus_range(),
                            );
                            let rb = sanitize_clamped(
                                b.focus_range,
                                MIN_FOCUS_RANGE,
                                MAX_FOCUS_RANGE,
                                default_focus_range(),
                            );
                            let ba = sanitize_clamped(
                                a.blur_radius,
                                MIN_BLUR_RADIUS,
                                MAX_BLUR_RADIUS,
                                default_blur_radius(),
                            );
                            let bb = sanitize_clamped(
                                b.blur_radius,
                                MIN_BLUR_RADIUS,
                                MAX_BLUR_RADIUS,
                                default_blur_radius(),
                            );
                            resolved = (
                                sanitize_clamped(
                                    lerp_finite(fa, fb, eased),
                                    MIN_FOCUS_DISTANCE,
                                    MAX_FOCUS_DISTANCE,
                                    DEFAULT_DEPTH_CAMERA_Z,
                                ),
                                sanitize_clamped(
                                    lerp_finite(ra, rb, eased),
                                    MIN_FOCUS_RANGE,
                                    MAX_FOCUS_RANGE,
                                    default_focus_range(),
                                ),
                                sanitize_clamped(
                                    lerp_finite(ba, bb, eased),
                                    MIN_BLUR_RADIUS,
                                    MAX_BLUR_RADIUS,
                                    default_blur_radius(),
                                ),
                            );
                        }
                        break;
                    }
                }
                resolved
            }
        } else {
            let fallback_focus = sanitize_clamped(
                self.dof_focus_distance,
                MIN_FOCUS_DISTANCE,
                MAX_FOCUS_DISTANCE,
                DEFAULT_DEPTH_CAMERA_Z,
            );
            let base_dist = match self.dof_focus_mode {
                DepthFocusMode::FollowTarget => target_dist,
                DepthFocusMode::FollowClip => self
                    .dof_focus_target_clip_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|id| !id.is_empty())
                    .and_then(|id| plane_depths_by_clip.get(id).copied())
                    .filter(|d| d.is_finite() && *d > DEPTH_CAMERA_NEAR)
                    .unwrap_or(fallback_focus)
                    .clamp(MIN_FOCUS_DISTANCE, MAX_FOCUS_DISTANCE),
                DepthFocusMode::Manual => fallback_focus,
            };
            (
                base_dist,
                sanitize_clamped(
                    self.dof_focus_range,
                    MIN_FOCUS_RANGE,
                    MAX_FOCUS_RANGE,
                    default_focus_range(),
                ),
                sanitize_clamped(
                    self.dof_blur_radius,
                    MIN_BLUR_RADIUS,
                    MAX_BLUR_RADIUS,
                    default_blur_radius(),
                ),
            )
        };

        EvaluatedDepthCamera {
            position: pose.position,
            target: pose.target,
            fov_y_deg: pose.fov_y_deg,
            roll_deg: pose.roll_deg,
            dof_enabled: self.dof_enabled,
            focus_distance,
            focus_range,
            blur_radius,
        }
    }

    /// プレビューキャッシュ等の区間切り出し `[window_start_ms, window_end_ms]` 用に、
    /// 元キーフレームと緩急・保持・動的クリップ追従を失わず評価時刻オフセットだけを保持する。
    pub fn slice_for_window(&self, window_start_ms: u32, _window_end_ms: u32) -> Self {
        let mut sliced = self.clone();
        sliced.eval_time_offset_ms = self.eval_time_offset_ms.saturating_add(window_start_ms);
        sliced
    }
}

/// クリップ単位の 2.5D 奥行き面配置（`.sht` 永続化対象）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClipDepthPlaneSpec {
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// 奥行き座標（`+` がカメラ寄りの前景、`0.0` が基準面・人物、`-` が奥の背景）。
    #[serde(default)]
    pub depth_z: f64,
    /// ワールド空間の水平オフセット（基準面高さ単位）。
    #[serde(default)]
    pub offset_x: f64,
    /// ワールド空間の垂直オフセット（基準面高さ単位、`+` 上）。
    #[serde(default)]
    pub offset_y: f64,
    /// 面の倍率。
    #[serde(default = "default_one")]
    pub scale: f64,
    /// X 軸傾き角度（度）。
    #[serde(default)]
    pub rotation_x_deg: f64,
    /// Y 軸回転角度（度）。
    #[serde(default)]
    pub rotation_y_deg: f64,
    /// Z 軸回転角度（度）。
    #[serde(default)]
    pub rotation_z_deg: f64,
    /// `true` のとき、基準カメラ位置での見た目の大きさが奥行きに応じて自動補正される。
    #[serde(default = "default_true")]
    pub auto_scale_for_depth: bool,
}

impl Default for ClipDepthPlaneSpec {
    fn default() -> Self {
        Self {
            enabled: true,
            depth_z: 0.0,
            offset_x: 0.0,
            offset_y: 0.0,
            scale: 1.0,
            rotation_x_deg: 0.0,
            rotation_y_deg: 0.0,
            rotation_z_deg: 0.0,
            auto_scale_for_depth: true,
        }
    }
}

impl ClipDepthPlaneSpec {
    pub fn foreground(depth_z: f64) -> Self {
        Self {
            depth_z,
            ..Self::default()
        }
    }

    pub fn subject() -> Self {
        Self::default()
    }

    pub fn background(depth_z: f64) -> Self {
        Self {
            depth_z,
            ..Self::default()
        }
    }

    pub fn is_tilted(&self) -> bool {
        self.rotation_x_deg.abs() > 1e-3 || self.rotation_y_deg.abs() > 1e-3
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if !self.depth_z.is_finite() || !(MIN_DEPTH_Z..=MAX_DEPTH_Z).contains(&self.depth_z) {
            return Err(TimelineError::InvalidSpec(format!(
                "depth_plane.depth_z ({}) must be finite and within [{MIN_DEPTH_Z}, {MAX_DEPTH_Z}]",
                self.depth_z
            )));
        }
        if !self.offset_x.is_finite()
            || !(MIN_PLANE_OFFSET..=MAX_PLANE_OFFSET).contains(&self.offset_x)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "depth_plane.offset_x ({}) must be finite and within [{MIN_PLANE_OFFSET}, {MAX_PLANE_OFFSET}]",
                self.offset_x
            )));
        }
        if !self.offset_y.is_finite()
            || !(MIN_PLANE_OFFSET..=MAX_PLANE_OFFSET).contains(&self.offset_y)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "depth_plane.offset_y ({}) must be finite and within [{MIN_PLANE_OFFSET}, {MAX_PLANE_OFFSET}]",
                self.offset_y
            )));
        }
        if !self.scale.is_finite() || !(MIN_PLANE_SCALE..=MAX_PLANE_SCALE).contains(&self.scale) {
            return Err(TimelineError::InvalidSpec(format!(
                "depth_plane.scale ({}) must be finite and within [{MIN_PLANE_SCALE}, {MAX_PLANE_SCALE}]",
                self.scale
            )));
        }
        if !self.rotation_x_deg.is_finite()
            || !(MIN_PLANE_TILT_DEG..=MAX_PLANE_TILT_DEG).contains(&self.rotation_x_deg)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "depth_plane.rotation_x_deg ({}) must be finite and within [{MIN_PLANE_TILT_DEG}, {MAX_PLANE_TILT_DEG}]",
                self.rotation_x_deg
            )));
        }
        if !self.rotation_y_deg.is_finite()
            || !(MIN_PLANE_TILT_DEG..=MAX_PLANE_TILT_DEG).contains(&self.rotation_y_deg)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "depth_plane.rotation_y_deg ({}) must be finite and within [{MIN_PLANE_TILT_DEG}, {MAX_PLANE_TILT_DEG}]",
                self.rotation_y_deg
            )));
        }
        if !self.rotation_z_deg.is_finite()
            || !(MIN_PLANE_ROLL_DEG..=MAX_PLANE_ROLL_DEG).contains(&self.rotation_z_deg)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "depth_plane.rotation_z_deg ({}) must be finite and within [{MIN_PLANE_ROLL_DEG}, {MAX_PLANE_ROLL_DEG}]",
                self.rotation_z_deg
            )));
        }
        Ok(())
    }
}

/// 評価済み 2.5D カメラ姿勢。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EvaluatedDepthCameraPose {
    pub position: [f64; 3],
    pub target: [f64; 3],
    pub fov_y_deg: f64,
    pub roll_deg: f64,
}

/// 評価済み 2.5D カメラ＆被写界深度状態。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EvaluatedDepthCamera {
    pub position: [f64; 3],
    pub target: [f64; 3],
    pub fov_y_deg: f64,
    pub roll_deg: f64,
    pub dof_enabled: bool,
    pub focus_distance: f64,
    pub focus_range: f64,
    pub blur_radius: f64,
}

/// カメラの正規直交基底と投影係数（右手座標系: `+X` 右、`+Y` 上、`+Z` 手前）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DepthCameraBasis {
    pub position: [f64; 3],
    pub right: [f64; 3],
    pub up: [f64; 3],
    pub forward: [f64; 3],
    pub tan_half_fov_y: f64,
    pub aspect: f64,
}

impl DepthCameraBasis {
    pub fn from_pose(pose: EvaluatedDepthCameraPose, width: u32, height: u32) -> Self {
        let safe = sanitize_camera_pose(pose);
        let raw_diff = vec3_sub(safe.target, safe.position);
        let dir_diff = if raw_diff.iter().all(|c| c.is_finite()) {
            raw_diff
        } else {
            vec3_sub(vec3_scale(safe.target, 0.5), vec3_scale(safe.position, 0.5))
        };
        let forward = vec3_normalize_or(dir_diff, [0.0, 0.0, -1.0]);
        let world_up = if forward[1].abs() > 0.999 {
            [0.0, 0.0, -1.0]
        } else {
            [0.0, 1.0, 0.0]
        };
        let base_right = vec3_normalize_or(vec3_cross(forward, world_up), [1.0, 0.0, 0.0]);
        let base_up = vec3_normalize_or(vec3_cross(base_right, forward), [0.0, 1.0, 0.0]);

        let roll_rad = safe.roll_deg.to_radians();
        let (sin_r, cos_r) = roll_rad.sin_cos();
        let (sin_r, cos_r) = if sin_r.is_finite() && cos_r.is_finite() {
            (sin_r, cos_r)
        } else {
            (0.0, 1.0)
        };
        let right = vec3_normalize_or(
            vec3_add(vec3_scale(base_right, cos_r), vec3_scale(base_up, sin_r)),
            base_right,
        );
        let up = vec3_normalize_or(vec3_cross(right, forward), base_up);

        let fov = safe.fov_y_deg.clamp(MIN_FOV_Y_DEG, MAX_FOV_Y_DEG);
        let tan_half_fov_y = (fov.to_radians() * 0.5).tan().max(1e-5);
        let aspect = f64::from(width.max(1)) / f64::from(height.max(1));

        Self {
            position: safe.position,
            right,
            up,
            forward,
            tan_half_fov_y,
            aspect,
        }
    }

    /// ワールド座標 `point` のカメラ視線軸上の線形奥行き（`> 0` ならカメラ前方）。
    #[inline]
    pub fn linear_depth_of_point(&self, point: [f64; 3]) -> f64 {
        vec3_dot(vec3_sub(point, self.position), self.forward)
    }

    /// ワールド座標 `point` を出力画面座標 `(px, py)` と線形奥行き `z_cam` へ透視投影する。
    pub fn project_world_point(
        &self,
        point: [f64; 3],
        width: u32,
        height: u32,
    ) -> Option<(f64, f64, f64)> {
        if point.iter().any(|c| !c.is_finite()) {
            return None;
        }
        let rel = vec3_sub(point, self.position);
        if rel.iter().any(|c| !c.is_finite()) {
            return None;
        }
        let z_cam = vec3_dot(rel, self.forward);
        if !z_cam.is_finite() || z_cam <= DEPTH_CAMERA_NEAR {
            return None;
        }
        let denom_y = z_cam * self.tan_half_fov_y;
        let denom_x = denom_y * self.aspect;
        if !denom_y.is_finite() || !denom_x.is_finite() || denom_y <= 1e-12 || denom_x <= 1e-12 {
            return None;
        }
        let x_cam = vec3_dot(rel, self.right);
        let y_cam = vec3_dot(rel, self.up);
        let ndc_x = x_cam / denom_x;
        let ndc_y = y_cam / denom_y;
        let px = (ndc_x * 0.5 + 0.5) * f64::from(width.max(1));
        let py = (0.5 - ndc_y * 0.5) * f64::from(height.max(1));
        if !px.is_finite() || !py.is_finite() {
            return None;
        }
        Some((px, py, z_cam))
    }

    /// 出力ピクセル中心 `(px + 0.5, py + 0.5)` を通るワールド空間レイ方向（`forward` 成分が `1.0`）。
    #[inline]
    pub fn pixel_ray_world(&self, px: f64, py: f64, width: u32, height: u32) -> [f64; 3] {
        if !px.is_finite() || !py.is_finite() {
            return self.forward;
        }
        let ndc_x = ((px + 0.5) / f64::from(width.max(1))) * 2.0 - 1.0;
        let ndc_y = 1.0 - ((py + 0.5) / f64::from(height.max(1))) * 2.0;
        let rx = ndc_x * self.aspect * self.tan_half_fov_y;
        let ry = ndc_y * self.tan_half_fov_y;
        let ray = [
            self.forward[0] + self.right[0] * rx + self.up[0] * ry,
            self.forward[1] + self.right[1] * rx + self.up[1] * ry,
            self.forward[2] + self.right[2] * rx + self.up[2] * ry,
        ];
        if ray.iter().all(|c| c.is_finite()) {
            ray
        } else {
            self.forward
        }
    }
}

/// ワールド空間に配置された 1 枚の 2.5D 奥行き面。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DepthPlaneGeometry {
    pub center: [f64; 3],
    pub axis_u: [f64; 3],
    pub axis_v: [f64; 3],
    pub normal: [f64; 3],
    pub half_width: f64,
    pub half_height: f64,
}

impl DepthPlaneGeometry {
    /// クリップの奥行き面仕様と出力アスペクト比からワールド空間の 3D 平面幾何を作る。
    pub fn from_spec(spec: &ClipDepthPlaneSpec, width: u32, height: u32) -> Self {
        let aspect = f64::from(width.max(1)) / f64::from(height.max(1));
        let ref_tan = (DEFAULT_DEPTH_CAMERA_FOV_Y_DEG.to_radians() * 0.5).tan();
        let ref_half_h = DEFAULT_DEPTH_CAMERA_Z * ref_tan;
        let depth_z = if spec.depth_z.is_finite() {
            spec.depth_z.clamp(MIN_DEPTH_Z, MAX_DEPTH_Z)
        } else {
            0.0
        };
        let depth_comp = if spec.auto_scale_for_depth {
            ((DEFAULT_DEPTH_CAMERA_Z - depth_z).max(0.25)) / DEFAULT_DEPTH_CAMERA_Z
        } else {
            1.0
        };
        let scale = sanitize_clamped(spec.scale, MIN_PLANE_SCALE, MAX_PLANE_SCALE, 1.0);
        let half_height = ref_half_h * depth_comp * scale;
        let half_width = half_height * aspect;

        let world_unit_h = ref_half_h * 2.0;
        let off_x = sanitize_clamped(spec.offset_x, MIN_PLANE_OFFSET, MAX_PLANE_OFFSET, 0.0);
        let off_y = sanitize_clamped(spec.offset_y, MIN_PLANE_OFFSET, MAX_PLANE_OFFSET, 0.0);
        let center = [
            off_x * world_unit_h * aspect * 0.5,
            off_y * world_unit_h * 0.5,
            depth_z,
        ];

        // XYZ 回転（Y → X → Z 順の標準 Euler 回転で面の基底軸を生成）
        let rx = sanitize_clamped(
            spec.rotation_x_deg,
            MIN_PLANE_TILT_DEG,
            MAX_PLANE_TILT_DEG,
            0.0,
        );
        let ry = sanitize_clamped(
            spec.rotation_y_deg,
            MIN_PLANE_TILT_DEG,
            MAX_PLANE_TILT_DEG,
            0.0,
        );
        let rz = sanitize_clamped(
            spec.rotation_z_deg,
            MIN_PLANE_ROLL_DEG,
            MAX_PLANE_ROLL_DEG,
            0.0,
        );
        let (axis_u, axis_v, normal) = rotate_basis_euler_deg(rx, ry, rz);

        Self {
            center,
            axis_u,
            axis_v,
            normal,
            half_width,
            half_height,
        }
    }

    /// 面の四隅のワールド座標を返す（左上・右上・右下・左下）。
    pub fn corners_world(&self) -> [[f64; 3]; 4] {
        let du = vec3_scale(self.axis_u, self.half_width);
        let dv = vec3_scale(self.axis_v, self.half_height);
        [
            vec3_add(vec3_sub(self.center, du), dv),
            vec3_add(vec3_add(self.center, du), dv),
            vec3_sub(vec3_add(self.center, du), dv),
            vec3_sub(vec3_sub(self.center, du), dv),
        ]
    }

    /// レイ `cam_pos + t * ray_world` との交点から平面 UV `(u, v)` と線形奥行き `z_cam = t` を求める。
    #[inline]
    pub fn intersect_ray(&self, cam_pos: [f64; 3], ray_world: [f64; 3]) -> Option<(f64, f64, f64)> {
        if !self.half_width.is_finite()
            || !self.half_height.is_finite()
            || self.half_width <= 1e-9
            || self.half_height <= 1e-9
            || cam_pos.iter().any(|c| !c.is_finite())
            || ray_world.iter().any(|c| !c.is_finite())
        {
            return None;
        }
        let denom = vec3_dot(ray_world, self.normal);
        if !denom.is_finite() || denom.abs() <= 1e-8 {
            return None;
        }
        let t = vec3_dot(vec3_sub(self.center, cam_pos), self.normal) / denom;
        if !t.is_finite() || t <= DEPTH_CAMERA_NEAR || t >= DEPTH_CAMERA_FAR {
            return None;
        }
        let hit = vec3_add(cam_pos, vec3_scale(ray_world, t));
        let rel = vec3_sub(hit, self.center);
        let local_x = vec3_dot(rel, self.axis_u) / self.half_width;
        let local_y = vec3_dot(rel, self.axis_v) / self.half_height;
        let u = 0.5 * (local_x + 1.0);
        let v = 0.5 * (1.0 - local_y);
        if !u.is_finite() || !v.is_finite() {
            return None;
        }
        Some((u, v, t))
    }

    /// 出力解像度上での投影バウンディングボックス `(x0, y0, x1, y1)`（余白 `pad_px` 込み）。
    /// 1 頂点でもカメラ後方にある場合は全画面を返す（クリッピング漏れ防止）。
    pub fn projected_screen_bounds(
        &self,
        basis: &DepthCameraBasis,
        width: u32,
        height: u32,
        pad_px: u32,
    ) -> Option<(u32, u32, u32, u32)> {
        if width == 0 || height == 0 {
            return None;
        }
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        let mut any_in_front = false;
        let mut any_behind = false;
        let mut projected_count = 0_usize;
        let mut any_unprojectable = false;

        for corner in self.corners_world() {
            if corner.iter().any(|c| !c.is_finite()) {
                return None;
            }
            let rel = vec3_sub(corner, basis.position);
            let z_cam = vec3_dot(rel, basis.forward);
            if !z_cam.is_finite() {
                return None;
            }
            if z_cam <= DEPTH_CAMERA_NEAR {
                any_behind = true;
                continue;
            }
            any_in_front = true;
            if let Some((px, py, _)) = basis.project_world_point(corner, width, height) {
                projected_count += 1;
                min_x = min_x.min(px);
                min_y = min_y.min(py);
                max_x = max_x.max(px);
                max_y = max_y.max(py);
            } else {
                any_unprojectable = true;
            }
        }

        if !any_in_front {
            return None;
        }
        if any_behind {
            return Some((0, 0, width, height));
        }
        if projected_count == 0 {
            return None;
        }
        if any_unprojectable {
            return Some((0, 0, width, height));
        }

        let pad = f64::from(pad_px) + 2.0;
        let x0 = (min_x - pad).floor().clamp(0.0, f64::from(width)) as u32;
        let y0 = (min_y - pad).floor().clamp(0.0, f64::from(height)) as u32;
        let x1 = (max_x + pad).ceil().clamp(0.0, f64::from(width)) as u32;
        let y1 = (max_y + pad).ceil().clamp(0.0, f64::from(height)) as u32;
        if x0 >= x1 || y0 >= y1 {
            return None;
        }
        Some((x0, y0, x1, y1))
    }
}

/// 既存の `scene3d::domain::dof::compute_coc_px` と同一数式で錯乱円半径（出力ピクセル）を算出する。
#[inline]
pub fn compute_depth_coc_px(
    linear_depth: f64,
    focus_distance: f64,
    focus_range: f64,
    blur_radius: f64,
) -> f64 {
    if !linear_depth.is_finite()
        || !focus_distance.is_finite()
        || !focus_range.is_finite()
        || !blur_radius.is_finite()
        || linear_depth <= 0.0
        || blur_radius <= 0.01
    {
        return 0.0;
    }
    let half_range = (focus_range * 0.5).max(0.025);
    let dist = (linear_depth - focus_distance).abs();
    if !dist.is_finite() {
        return blur_radius;
    }
    if dist <= half_range {
        return 0.0;
    }
    let excess = dist - half_range;
    let scale = focus_range.max(0.25);
    let t = if excess.is_finite() && excess > 0.0 {
        let denom = scale + 0.35 * excess;
        if denom.is_finite() && denom > 0.0 {
            (excess / denom).clamp(0.0, 1.0)
        } else {
            let ratio = scale / excess + 0.35;
            if ratio.is_finite() && ratio > 0.0 {
                (1.0 / ratio).clamp(0.0, 1.0)
            } else {
                1.0
            }
        }
    } else {
        1.0
    };
    let coc = t * blur_radius;
    if coc.is_finite() {
        coc.clamp(0.0, blur_radius)
    } else {
        blur_radius
    }
}

/// 指定時刻に有効な全 2.5D 面のカメラ軸上距離（`clip_id -> linear_depth`）を算出する。
pub fn compute_plane_depths_at_pose(
    pose: EvaluatedDepthCameraPose,
    planes: &BTreeMap<String, ClipDepthPlaneSpec>,
    width: u32,
    height: u32,
) -> BTreeMap<String, f64> {
    let basis = DepthCameraBasis::from_pose(pose, width, height);
    let mut depths = BTreeMap::new();
    for (clip_id, spec) in planes {
        if !spec.enabled {
            continue;
        }
        let geom = DepthPlaneGeometry::from_spec(spec, width, height);
        let d = basis.linear_depth_of_point(geom.center);
        if d.is_finite() && d > DEPTH_CAMERA_NEAR {
            depths.insert(clip_id.clone(), d);
        }
    }
    depths
}

/// シーケンスの指定フレーム時刻を評価するためのミリ秒変換。
pub fn depth_camera_eval_time_ms(frame_index: u64, fps: u32) -> f64 {
    f64::from(TimelineSequence::time_ms_for_frame_index(frame_index, fps))
}

fn validate_vec3(label: &str, v: [f64; 3]) -> Result<(), TimelineError> {
    if v.iter().any(|c| !c.is_finite()) {
        return Err(TimelineError::InvalidSpec(format!(
            "{label} must contain only finite numbers"
        )));
    }
    Ok(())
}

fn validate_camera_separation(position: [f64; 3], target: [f64; 3]) -> Result<(), TimelineError> {
    let diff = vec3_sub(target, position);
    if !diff.iter().all(|c| c.is_finite()) {
        return Err(TimelineError::InvalidSpec(
            "depth_camera position/target separation must be finite".to_string(),
        ));
    }
    let sep_sq = vec3_dot(diff, diff);
    if !sep_sq.is_finite() || sep_sq <= 1e-8 {
        return Err(TimelineError::InvalidSpec(
            "depth_camera position and target must not coincide or overflow".to_string(),
        ));
    }
    Ok(())
}

fn validate_optional_clip_id(label: &str, value: Option<&str>) -> Result<(), TimelineError> {
    if let Some(id) = value {
        if id.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(format!(
                "{label} must not be empty or whitespace"
            )));
        }
    }
    Ok(())
}

#[inline]
fn normalize_eval_time_ms(time_ms: f64, eval_time_offset_ms: u32) -> f64 {
    if time_ms.is_finite() {
        (time_ms + f64::from(eval_time_offset_ms)).max(0.0)
    } else if time_ms.is_sign_positive() && !time_ms.is_nan() {
        f64::INFINITY
    } else {
        0.0
    }
}

fn validate_focus_params(
    label: &str,
    focus_distance: f64,
    focus_range: f64,
    blur_radius: f64,
) -> Result<(), TimelineError> {
    if !focus_distance.is_finite()
        || !(MIN_FOCUS_DISTANCE..=MAX_FOCUS_DISTANCE).contains(&focus_distance)
    {
        return Err(TimelineError::InvalidSpec(format!(
            "{label}.focus_distance ({focus_distance}) must be finite and within [{MIN_FOCUS_DISTANCE}, {MAX_FOCUS_DISTANCE}]"
        )));
    }
    if !focus_range.is_finite() || !(MIN_FOCUS_RANGE..=MAX_FOCUS_RANGE).contains(&focus_range) {
        return Err(TimelineError::InvalidSpec(format!(
            "{label}.focus_range ({focus_range}) must be finite and within [{MIN_FOCUS_RANGE}, {MAX_FOCUS_RANGE}]"
        )));
    }
    if !blur_radius.is_finite() || !(MIN_BLUR_RADIUS..=MAX_BLUR_RADIUS).contains(&blur_radius) {
        return Err(TimelineError::InvalidSpec(format!(
            "{label}.blur_radius ({blur_radius}) must be finite and within [{MIN_BLUR_RADIUS}, {MAX_BLUR_RADIUS}]"
        )));
    }
    Ok(())
}

#[inline]
fn sanitize_clamped(value: f64, min: f64, max: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value.clamp(min, max)
    } else {
        fallback.clamp(min, max)
    }
}

#[inline]
fn sanitize_vec3(v: [f64; 3], fallback: [f64; 3]) -> [f64; 3] {
    [
        if v[0].is_finite() { v[0] } else { fallback[0] },
        if v[1].is_finite() { v[1] } else { fallback[1] },
        if v[2].is_finite() { v[2] } else { fallback[2] },
    ]
}

#[inline]
fn sanitize_camera_pose(pose: EvaluatedDepthCameraPose) -> EvaluatedDepthCameraPose {
    EvaluatedDepthCameraPose {
        position: sanitize_vec3(pose.position, default_camera_position()),
        target: sanitize_vec3(pose.target, [0.0, 0.0, 0.0]),
        fov_y_deg: sanitize_clamped(
            pose.fov_y_deg,
            MIN_FOV_Y_DEG,
            MAX_FOV_Y_DEG,
            DEFAULT_DEPTH_CAMERA_FOV_Y_DEG,
        ),
        roll_deg: if pose.roll_deg.is_finite() {
            pose.roll_deg
        } else {
            0.0
        },
    }
}

#[inline]
fn safe_easing_apply(easing: EasingKind, u: f64) -> f64 {
    let clamped_u = if u.is_finite() {
        u.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let eased = easing.apply(clamped_u);
    if eased.is_finite() {
        eased
    } else {
        clamped_u
    }
}

#[inline]
fn lerp_finite(a: f64, b: f64, t: f64) -> f64 {
    let res = a * (1.0 - t) + b * t;
    if res.is_finite() {
        res
    } else if t <= 0.5 && a.is_finite() {
        a
    } else if b.is_finite() {
        b
    } else if a.is_finite() {
        a
    } else {
        0.0
    }
}

#[inline]
fn lerp_vec3(a: [f64; 3], b: [f64; 3], t: f64) -> [f64; 3] {
    [
        lerp_finite(a[0], b[0], t),
        lerp_finite(a[1], b[1], t),
        lerp_finite(a[2], b[2], t),
    ]
}

#[inline]
fn vec3_add(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

#[inline]
fn vec3_sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

#[inline]
fn vec3_scale(v: [f64; 3], s: f64) -> [f64; 3] {
    [v[0] * s, v[1] * s, v[2] * s]
}

#[inline]
fn vec3_dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
fn vec3_cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[inline]
fn vec3_length(v: [f64; 3]) -> f64 {
    if v.iter().any(|c| c.is_nan()) {
        return f64::NAN;
    }
    let m = v[0].abs().max(v[1].abs()).max(v[2].abs());
    if !m.is_finite() {
        return m;
    }
    if m == 0.0 {
        return 0.0;
    }
    let sx = v[0] / m;
    let sy = v[1] / m;
    let sz = v[2] / m;
    m * (sx * sx + sy * sy + sz * sz).sqrt()
}

#[inline]
fn vec3_normalize_or(v: [f64; 3], fallback: [f64; 3]) -> [f64; 3] {
    if v.iter().any(|c| c.is_nan()) {
        return fallback;
    }
    let m = v[0].abs().max(v[1].abs()).max(v[2].abs());
    if !m.is_finite() || m == 0.0 {
        return fallback;
    }
    let sx = v[0] / m;
    let sy = v[1] / m;
    let sz = v[2] / m;
    let s_len = (sx * sx + sy * sy + sz * sz).sqrt();
    if !s_len.is_finite() || s_len == 0.0 || (m <= 1e-10 && m * s_len <= 1e-10) {
        return fallback;
    }
    [sx / s_len, sy / s_len, sz / s_len]
}

fn rotate_basis_euler_deg(rx_deg: f64, ry_deg: f64, rz_deg: f64) -> ([f64; 3], [f64; 3], [f64; 3]) {
    let safe_sin_cos = |deg: f64| -> (f64, f64) {
        let (s, c) = deg.to_radians().sin_cos();
        if s.is_finite() && c.is_finite() {
            (s, c)
        } else {
            (0.0, 1.0)
        }
    };
    let (sx, cx) = safe_sin_cos(rx_deg);
    let (sy, cy) = safe_sin_cos(ry_deg);
    let (sz, cz) = safe_sin_cos(rz_deg);

    let rotate = |v: [f64; 3]| -> [f64; 3] {
        // Z -> X -> Y (standard right-handed local-to-world)
        let x1 = v[0] * cz - v[1] * sz;
        let y1 = v[0] * sz + v[1] * cz;
        let z1 = v[2];

        let x2 = x1;
        let y2 = y1 * cx - z1 * sx;
        let z2 = y1 * sx + z1 * cx;

        let x3 = x2 * cy + z2 * sy;
        let y3 = y2;
        let z3 = -x2 * sy + z2 * cy;
        [x3, y3, z3]
    };

    let axis_u = vec3_normalize_or(rotate([1.0, 0.0, 0.0]), [1.0, 0.0, 0.0]);
    let axis_v = vec3_normalize_or(rotate([0.0, 1.0, 0.0]), [0.0, 1.0, 0.0]);
    let normal = vec3_normalize_or(vec3_cross(axis_u, axis_v), [0.0, 0.0, 1.0]);
    (axis_u, axis_v, normal)
}
