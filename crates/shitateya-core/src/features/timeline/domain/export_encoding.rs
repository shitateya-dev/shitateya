//! 書き出しの仕上げの指定（画質・書き出し速度・目標ビットレート・コマ数の扱い・音の大きさ）。
//!
//! 合成の内容（`TimelineRenderPlan`）とは別に、「どう符号化して投稿用の完成品にするか」を
//! 1 回の書き出しごとに決める。作品ファイルには保存しない。
//!
//! - `VideoEncodingSettings`: 利用者（MCP / CLI）が渡す指定。名前の付いた画質と個別の上書きを持つ。
//! - `ResolvedVideoEncoding`: 指定と素材のフレームレートから決めた、書き出し器が従う具体的な設定。
//! - `AppliedVideoEncoding`: 実際に使った設定と音の測定結果。書き出し結果として利用者へ返す。

use serde::{Deserialize, Serialize};

use super::{RationalFps, TimelineError, MAX_RATIONAL_FPS};

#[inline]
fn normalize_zero_f64(value: f64) -> f64 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

/// 制御文字・行/段落区切り・BOM・非 ASCII 空白を trim 前に拒否し、前後の ASCII 半角スペースのみ剥がす。
fn sanitize_preset_key(raw: &str) -> Option<&str> {
    if raw
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{feff}'))
    {
        return None;
    }
    if raw
        .chars()
        .next()
        .is_some_and(|c| c.is_whitespace() && c != ' ')
        || raw
            .chars()
            .next_back()
            .is_some_and(|c| c.is_whitespace() && c != ' ')
    {
        return None;
    }
    Some(raw.trim_matches(' '))
}

fn sanitize_loudness_override(value: Option<f64>, fallback: f64, min: f64, max: f64) -> f64 {
    let raw = match value {
        Some(v) if v.is_finite() => v.clamp(min, max),
        _ => fallback,
    };
    normalize_zero_f64(raw)
}

fn normalize_loudness_target(target: LoudnessTarget) -> LoudnessTarget {
    LoudnessTarget {
        integrated_lufs: normalize_zero_f64(target.integrated_lufs),
        true_peak_dbtp: normalize_zero_f64(target.true_peak_dbtp),
        loudness_range_lu: normalize_zero_f64(target.loudness_range_lu),
    }
}

fn normalize_loudness_measurement(m: LoudnessMeasurement) -> LoudnessMeasurement {
    LoudnessMeasurement {
        integrated_lufs: normalize_zero_f64(m.integrated_lufs),
        true_peak_dbtp: normalize_zero_f64(m.true_peak_dbtp),
        loudness_range_lu: normalize_zero_f64(m.loudness_range_lu),
        threshold_lufs: normalize_zero_f64(m.threshold_lufs),
        target_offset_lu: normalize_zero_f64(m.target_offset_lu),
    }
}

/// 目標ビットレートとして受け付ける範囲（kbps）。
pub const MIN_VIDEO_BITRATE_KBPS: u32 = 100;
pub const MAX_VIDEO_BITRATE_KBPS: u32 = 200_000;
/// x264 の CRF の上限（0 が最も細かい）。
pub const MAX_CRF: u8 = 51;
/// 音の目標として受け付ける統合ラウドネス（LUFS）と真のピーク（dBTP）の範囲。
pub const MIN_LOUDNESS_TARGET_LUFS: f64 = -70.0;
pub const MAX_LOUDNESS_TARGET_LUFS: f64 = -5.0;
pub const MIN_TRUE_PEAK_DBTP: f64 = -9.0;
pub const MAX_TRUE_PEAK_DBTP: f64 = 0.0;
/// SNS 向けの音の目標（主要な縦動画 SNS の再生時の正規化の目安）。
pub const SOCIAL_LOUDNESS_LUFS: f64 = -14.0;
pub const SOCIAL_TRUE_PEAK_DBTP: f64 = -1.0;
/// 音をそろえるときのラウドネスレンジの目標（loudnorm の既定に合わせる）。
pub const LOUDNESS_RANGE_TARGET_LU: f64 = 11.0;
/// これより小さい音はほぼ無音とみなし、増幅しない（EBU R128 の絶対ゲート）。
pub const SILENCE_GATE_LUFS: f64 = -70.0;
/// 書き出し後の実測が目標から何 LU 以内なら「届いた」とするか。
pub const LOUDNESS_TOLERANCE_LU: f64 = 1.0;
/// 書き出す映像の符号化方式（SNS 各社がそのまま受け付ける H.264）。
pub const OUTPUT_VIDEO_CODEC: &str = "h264";

/// 名前の付いた画質。書き出し速度と圧縮の細かさの組を決める。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ExportQuality {
    /// SNS 投稿向けの高画質（投稿先で再圧縮されても崩れにくい）。
    #[default]
    SocialHigh,
    Balanced,
    /// 急ぎの確認用。
    Draft,
    /// アーカイブ・再編集向けの低圧縮マスター出力。
    Master,
}

impl ExportQuality {
    pub const KEYS: &'static [&'static str] = &["social_high", "balanced", "draft", "master"];

    pub fn parse_key(key: &str) -> Option<Self> {
        match key {
            "social_high" => Some(Self::SocialHigh),
            "balanced" => Some(Self::Balanced),
            "draft" => Some(Self::Draft),
            "master" => Some(Self::Master),
            _ => None,
        }
    }

    /// UI 側の画質プリセット名（`sns_standard` / `standard` / `high` / `master` / `lightweight` / `draft` 等）
    /// をドメインの `ExportQuality` へ解決する。
    pub fn parse_preset_key(key: &str) -> Option<Self> {
        let cleaned = sanitize_preset_key(key)?;
        match cleaned.to_ascii_lowercase().as_str() {
            "draft" | "lightweight" => Some(Self::Draft),
            "balanced" | "standard" | "sns_standard" => Some(Self::Balanced),
            "social_high" | "high" => Some(Self::SocialHigh),
            "master" => Some(Self::Master),
            _ => None,
        }
    }

    fn encoder_speed(self) -> EncoderSpeed {
        match self {
            Self::SocialHigh | Self::Master => EncoderSpeed::Slow,
            Self::Balanced => EncoderSpeed::Medium,
            Self::Draft => EncoderSpeed::Veryfast,
        }
    }

    fn crf(self) -> u8 {
        match self {
            Self::Master => 14,
            Self::SocialHigh => 17,
            Self::Balanced => 21,
            Self::Draft => 26,
        }
    }
}

/// 書き出し速度（x264 の preset 名と同じ）。遅いほど同じ大きさで細かく残る。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EncoderSpeed {
    Ultrafast,
    Superfast,
    Veryfast,
    Faster,
    Fast,
    Medium,
    Slow,
    Slower,
    Veryslow,
}

impl EncoderSpeed {
    pub const KEYS: &'static [&'static str] = &[
        "ultrafast",
        "superfast",
        "veryfast",
        "faster",
        "fast",
        "medium",
        "slow",
        "slower",
        "veryslow",
    ];

    pub fn parse_key(key: &str) -> Option<Self> {
        match key {
            "ultrafast" => Some(Self::Ultrafast),
            "superfast" => Some(Self::Superfast),
            "veryfast" => Some(Self::Veryfast),
            "faster" => Some(Self::Faster),
            "fast" => Some(Self::Fast),
            "medium" => Some(Self::Medium),
            "slow" => Some(Self::Slow),
            "slower" => Some(Self::Slower),
            "veryslow" => Some(Self::Veryslow),
            _ => None,
        }
    }

    pub fn as_key(self) -> &'static str {
        match self {
            Self::Ultrafast => "ultrafast",
            Self::Superfast => "superfast",
            Self::Veryfast => "veryfast",
            Self::Faster => "faster",
            Self::Fast => "fast",
            Self::Medium => "medium",
            Self::Slow => "slow",
            Self::Slower => "slower",
            Self::Veryslow => "veryslow",
        }
    }
}

/// 素材と作品のフレームレートが違うときの扱い。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum FrameRateMode {
    /// 作品の設定どおり（足りないコマは同じコマを繰り返す）。
    #[default]
    Project,
    /// 素材のフレームレートで書き出す（コマを繰り返さない）。
    MatchSource,
    /// 素材のフレームレートで合成し、前後のコマを混ぜて作品のフレームレートにする。
    Blend,
}

impl FrameRateMode {
    pub const KEYS: &'static [&'static str] = &["project", "match_source", "blend"];

    pub fn parse_key(key: &str) -> Option<Self> {
        match key {
            "project" => Some(Self::Project),
            "match_source" => Some(Self::MatchSource),
            "blend" => Some(Self::Blend),
            _ => None,
        }
    }
}

/// 名前の付いた音の大きさの目標。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum LoudnessPreset {
    /// 作品のミックスどおり。
    #[default]
    Off,
    /// SNS 向け（−14 LUFS・真のピーク −1 dBTP）。
    Social,
}

impl LoudnessPreset {
    pub const KEYS: &'static [&'static str] = &["off", "social"];

    pub fn parse_key(key: &str) -> Option<Self> {
        match key {
            "off" => Some(Self::Off),
            "social" => Some(Self::Social),
            _ => None,
        }
    }

    /// 名前の付いた目標。`Off` は目標なし。
    pub fn target(self) -> Option<LoudnessTarget> {
        match self {
            Self::Off => None,
            Self::Social => Some(LoudnessTarget {
                integrated_lufs: SOCIAL_LOUDNESS_LUFS,
                true_peak_dbtp: SOCIAL_TRUE_PEAK_DBTP,
                loudness_range_lu: LOUDNESS_RANGE_TARGET_LU,
            }),
        }
    }
}

/// 利用者が 1 回の書き出しに付ける仕上げの指定。既定は SNS 投稿向けの高画質。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct VideoEncodingSettings {
    #[serde(default)]
    pub quality: ExportQuality,
    /// 画質の名前より優先する圧縮の細かさ（0〜51）。
    #[serde(default)]
    pub crf: Option<u8>,
    /// 画質の名前より優先する書き出し速度。
    #[serde(default)]
    pub encoder_preset: Option<EncoderSpeed>,
    /// 指定すると圧縮の細かさの代わりに使い、映像の平均がこの値を超えないように書き出す。
    #[serde(default)]
    pub video_bitrate_kbps: Option<u32>,
    #[serde(default)]
    pub frame_rate_mode: FrameRateMode,
    #[serde(default)]
    pub loudness: LoudnessPreset,
    /// 指定すると `loudness` が `off` でも音をそろえる。
    #[serde(default)]
    pub loudness_target_lufs: Option<f64>,
    #[serde(default)]
    pub true_peak_dbtp: Option<f64>,
    /// タイムラインの一部区間だけを書き出すときの開始位置（ミリ秒、`None` なら先頭 0ms）。
    #[serde(default)]
    pub range_start_ms: Option<u32>,
    /// タイムラインの一部区間だけを書き出すときの終了位置（ミリ秒、`None` なら末尾まで）。
    #[serde(default)]
    pub range_end_ms: Option<u32>,
}

/// 動画書き出しのリアルタイム進捗通知。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VideoExportProgress {
    /// 単調増加する進捗率（`0..=100`）。
    pub percent: u8,
    /// 画面表示用の現在の工程ラベル。
    pub stage: String,
    /// 推定残り秒数（初期段階や完了前は `None` の場合がある）。
    pub eta_seconds: Option<f64>,
    /// エンコード済みタイムライン時刻（ミリ秒）。
    pub out_time_ms: u32,
    /// 書き出し対象の総尺（ミリ秒）。
    pub total_duration_ms: u32,
}

impl VideoEncodingSettings {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if let Some(crf) = self.crf {
            if crf > MAX_CRF {
                return Err(TimelineError::InvalidSpec(format!(
                    "crf must be an integer within 0..={MAX_CRF} (got {crf})"
                )));
            }
        }
        if let Some(kbps) = self.video_bitrate_kbps {
            if !(MIN_VIDEO_BITRATE_KBPS..=MAX_VIDEO_BITRATE_KBPS).contains(&kbps) {
                return Err(TimelineError::InvalidSpec(format!(
                    "video_bitrate_kbps must be within {MIN_VIDEO_BITRATE_KBPS}..={MAX_VIDEO_BITRATE_KBPS} (got {kbps})"
                )));
            }
        }
        if let Some(lufs) = self.loudness_target_lufs {
            if !lufs.is_finite()
                || !(MIN_LOUDNESS_TARGET_LUFS..=MAX_LOUDNESS_TARGET_LUFS).contains(&lufs)
            {
                return Err(TimelineError::InvalidSpec(format!(
                    "loudness_target_lufs must be within {MIN_LOUDNESS_TARGET_LUFS}..={MAX_LOUDNESS_TARGET_LUFS} (got {lufs})"
                )));
            }
        }
        if let Some(tp) = self.true_peak_dbtp {
            if !tp.is_finite() || !(MIN_TRUE_PEAK_DBTP..=MAX_TRUE_PEAK_DBTP).contains(&tp) {
                return Err(TimelineError::InvalidSpec(format!(
                    "true_peak_dbtp must be within {MIN_TRUE_PEAK_DBTP}..={MAX_TRUE_PEAK_DBTP} (got {tp})"
                )));
            }
        }
        if let (Some(start), Some(end)) = (self.range_start_ms, self.range_end_ms) {
            if end <= start {
                return Err(TimelineError::InvalidSpec(format!(
                    "range_end_ms ({end}) must be greater than range_start_ms ({start})"
                )));
            }
        }
        Ok(())
    }

    /// 指定と素材のフレームレートから、書き出し器が従う具体的な設定を決める。
    ///
    /// `requested_fps` は作品（または明示の `fps`）のフレームレート、`source_fps` は動画素材の
    /// 平均フレームレートの最大値（動画素材がなければ `None`）。
    pub fn resolve(&self, requested_fps: u32, source_fps: Option<f64>) -> ResolvedVideoEncoding {
        self.resolve_rational(RationalFps::from_integer(requested_fps), source_fps)
    }

    /// 有理数フレームレート基準（23.976 = `24000/1001`, 29.97 = `30000/1001` 等）で書き出し設定を解決する。
    pub fn resolve_rational(
        &self,
        requested_fps: RationalFps,
        source_fps: Option<f64>,
    ) -> ResolvedVideoEncoding {
        let frame_rate = resolve_frame_rates(self.frame_rate_mode, requested_fps, source_fps);
        let speed = self
            .encoder_preset
            .unwrap_or_else(|| self.quality.encoder_speed());
        let rate_control = match self.video_bitrate_kbps {
            Some(kbps) => VideoRateControl::AverageBitrateCap {
                speed,
                kbps: kbps.clamp(MIN_VIDEO_BITRATE_KBPS, MAX_VIDEO_BITRATE_KBPS),
            },
            None => VideoRateControl::ConstantQuality {
                speed,
                crf: self.crf.unwrap_or_else(|| self.quality.crf()).min(MAX_CRF),
            },
        };
        ResolvedVideoEncoding {
            quality: self.quality,
            rate_control,
            frame_rate,
            loudness: self.loudness_target(),
        }
    }

    /// 名前の付いた目標に、数値の指定を上書きする。数値だけを指定したときは SNS 向けを土台にする。
    fn loudness_target(&self) -> Option<LoudnessTarget> {
        let numeric_override = self.loudness_target_lufs.is_some() || self.true_peak_dbtp.is_some();
        let base = match self.loudness.target() {
            Some(target) => target,
            None if numeric_override => LoudnessPreset::Social.target()?,
            None => return None,
        };
        Some(LoudnessTarget {
            integrated_lufs: sanitize_loudness_override(
                self.loudness_target_lufs,
                base.integrated_lufs,
                MIN_LOUDNESS_TARGET_LUFS,
                MAX_LOUDNESS_TARGET_LUFS,
            ),
            true_peak_dbtp: sanitize_loudness_override(
                self.true_peak_dbtp,
                base.true_peak_dbtp,
                MIN_TRUE_PEAK_DBTP,
                MAX_TRUE_PEAK_DBTP,
            ),
            ..normalize_loudness_target(base)
        })
    }
}

/// 書き出し器が従う具体的な設定。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedVideoEncoding {
    pub quality: ExportQuality,
    pub rate_control: VideoRateControl,
    pub frame_rate: FrameRatePlan,
    pub loudness: Option<LoudnessTarget>,
}

impl ResolvedVideoEncoding {
    /// 何も指定しない書き出し（既定の画質・作品のフレームレート・音はミックスどおり）。
    pub fn defaults_for(fps: u32) -> Self {
        VideoEncodingSettings::default().resolve(fps, None)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum VideoRateControl {
    /// 画質を一定に保つ（場面の難しさに応じてビットレートが変わる）。
    ConstantQuality { speed: EncoderSpeed, crf: u8 },
    /// 平均ビットレートが `kbps` を超えないように抑える。
    AverageBitrateCap { speed: EncoderSpeed, kbps: u32 },
}

impl VideoRateControl {
    pub fn speed(&self) -> EncoderSpeed {
        match self {
            Self::ConstantQuality { speed, .. } | Self::AverageBitrateCap { speed, .. } => *speed,
        }
    }
}

/// 合成するフレームレートと、書き出すフレームレート。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FrameRatePlan {
    pub mode: FrameRateMode,
    /// 合成（`TimelineRenderPlan`）を組むフレームレート。
    pub render_fps: u32,
    /// 書き出すファイルのフレームレート。
    pub output_fps: u32,
    /// 分数フレームレート時の正確な合成フレームレート（整数時は `None`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub render_fps_rational: Option<RationalFps>,
    /// 分数フレームレート時の正確な書き出しフレームレート（整数時は `None`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_fps_rational: Option<RationalFps>,
    /// 合成と書き出しのフレームレートが違うとき、前後のコマを混ぜる。
    pub blend_frames: bool,
    pub source_fps: Option<f64>,
    /// 指定どおりにしなかった理由など、利用者に伝える補足。
    pub note: Option<String>,
}

impl FrameRatePlan {
    pub fn effective_render_fps(&self) -> RationalFps {
        self.render_fps_rational
            .unwrap_or_else(|| RationalFps::from_integer(self.render_fps))
    }

    pub fn effective_output_fps(&self) -> RationalFps {
        self.output_fps_rational
            .unwrap_or_else(|| RationalFps::from_integer(self.output_fps))
    }
}

fn resolve_frame_rates(
    mode: FrameRateMode,
    requested_fps: RationalFps,
    source_fps: Option<f64>,
) -> FrameRatePlan {
    let requested_fps =
        RationalFps::new(requested_fps.num, requested_fps.den).unwrap_or_else(|_| {
            RationalFps::from_integer(
                requested_fps
                    .nominal_int_fps()
                    .clamp(1, MAX_RATIONAL_FPS as u32),
            )
        });
    let sanitized_source_fps = source_fps
        .filter(|fps| fps.is_finite() && *fps > 0.0)
        .map(normalize_zero_f64);
    let req_int = requested_fps.nominal_int_fps();
    let req_opt = requested_fps.is_fractional().then_some(requested_fps);
    let resolved_source = sanitized_source_fps.and_then(RationalFps::from_approx_f64);
    let rounded_source = resolved_source.map(RationalFps::nominal_int_fps);
    let unchanged = |note: Option<String>| FrameRatePlan {
        mode,
        render_fps: req_int,
        output_fps: req_int,
        render_fps_rational: req_opt,
        output_fps_rational: req_opt,
        blend_frames: false,
        source_fps: sanitized_source_fps,
        note,
    };
    match (mode, resolved_source, rounded_source) {
        (FrameRateMode::Project, _, _) => unchanged(None),
        (_, None, _) | (_, _, None) => unchanged(Some(format!(
            "動画素材がない、または素材のフレームレートを調べられなかったため、作品のフレームレート {} のまま書き出しました",
            requested_fps.display_label()
        ))),
        (FrameRateMode::MatchSource, Some(src_rat), Some(src)) => FrameRatePlan {
            mode,
            render_fps: src,
            output_fps: src,
            render_fps_rational: src_rat.is_fractional().then_some(src_rat),
            output_fps_rational: src_rat.is_fractional().then_some(src_rat),
            blend_frames: false,
            source_fps: sanitized_source_fps,
            note: (src_rat != requested_fps).then(|| {
                format!(
                    "素材に合わせ、指定の {} ではなく素材の {} で書き出しました",
                    requested_fps.display_label(),
                    src_rat.display_label()
                )
            }),
        },
        (FrameRateMode::Blend, Some(src_rat), Some(_))
            if src_rat.as_f64() >= requested_fps.as_f64() - 1e-3 =>
        {
            unchanged(Some(format!(
                "素材（{}）が書き出しの {} 以上のため、コマを混ぜずに書き出しました",
                src_rat.display_label(),
                requested_fps.display_label()
            )))
        }
        (FrameRateMode::Blend, Some(src_rat), Some(src)) => FrameRatePlan {
            mode,
            render_fps: src,
            output_fps: req_int,
            render_fps_rational: src_rat.is_fractional().then_some(src_rat),
            output_fps_rational: req_opt,
            blend_frames: true,
            source_fps: sanitized_source_fps,
            note: None,
        },
    }
}

/// 音の大きさの目標。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LoudnessTarget {
    pub integrated_lufs: f64,
    pub true_peak_dbtp: f64,
    pub loudness_range_lu: f64,
}

/// そろえる前に測った完成ミックスの音の大きさ（loudnorm の 1 回目の測定値）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LoudnessMeasurement {
    pub integrated_lufs: f64,
    pub true_peak_dbtp: f64,
    pub loudness_range_lu: f64,
    pub threshold_lufs: f64,
    pub target_offset_lu: f64,
}

impl LoudnessMeasurement {
    /// ほぼ無音（測れない・絶対ゲート未満）なら、増幅しない。
    pub fn is_effectively_silent(&self) -> bool {
        !self.integrated_lufs.is_finite() || self.integrated_lufs < SILENCE_GATE_LUFS
    }
}

/// 書き出したファイルから測った音の大きさ（ebur128）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct OutputLoudness {
    pub integrated_lufs: f64,
    pub true_peak_dbtp: f64,
}

impl OutputLoudness {
    /// 統合ラウドネスと真のピークがともに有限値なら `true`。
    pub fn is_finite(self) -> bool {
        self.integrated_lufs.is_finite() && self.true_peak_dbtp.is_finite()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoudnessStatus {
    /// 指定なし（ミックスどおり）。
    Off,
    Normalized,
    /// 指定はあったが、音がない・ほぼ無音のためそろえなかった。
    Skipped,
}

/// 音の大きさの処理の結果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AppliedLoudness {
    pub status: LoudnessStatus,
    pub target: Option<LoudnessTarget>,
    pub measured_before: Option<LoudnessMeasurement>,
    pub measured_output: Option<OutputLoudness>,
    /// 書き出し後の実測が、統合ラウドネス ±1 LU かつ真のピーク以下に収まったか。
    /// そろえなかったとき、または書き出し後に測れなかったときは `None`（理由は `note`）。
    pub target_reached: Option<bool>,
    pub note: Option<String>,
}

impl AppliedLoudness {
    pub fn off() -> Self {
        Self {
            status: LoudnessStatus::Off,
            target: None,
            measured_before: None,
            measured_output: None,
            target_reached: None,
            note: None,
        }
    }

    pub fn skipped(
        target: LoudnessTarget,
        measured_before: Option<LoudnessMeasurement>,
        note: &str,
    ) -> Self {
        Self {
            status: LoudnessStatus::Skipped,
            target: Some(normalize_loudness_target(target)),
            measured_before: measured_before.map(normalize_loudness_measurement),
            measured_output: None,
            target_reached: None,
            note: Some(note.to_string()),
        }
    }

    /// 書き出したファイルの実測から、目標に届いたかを判定して結果をまとめる。
    /// 測れなかったときは、その理由を `note` に残す。
    pub fn normalized(
        target: LoudnessTarget,
        measured_before: LoudnessMeasurement,
        output_measurement: Result<OutputLoudness, String>,
    ) -> Self {
        let target = normalize_loudness_target(target);
        let measured_before = normalize_loudness_measurement(measured_before);
        let (measured_output, unmeasured_reason) = match output_measurement {
            Ok(out) if out.is_finite() => (
                Some(OutputLoudness {
                    integrated_lufs: normalize_zero_f64(out.integrated_lufs),
                    true_peak_dbtp: normalize_zero_f64(out.true_peak_dbtp),
                }),
                None,
            ),
            Ok(out) => (
                None,
                Some(format!(
                    "非有限な測定値が含まれていました (I={}, Peak={})",
                    out.integrated_lufs, out.true_peak_dbtp
                )),
            ),
            Err(reason) => (None, Some(reason)),
        };
        let target_is_finite = target.integrated_lufs.is_finite()
            && target.true_peak_dbtp.is_finite()
            && target.loudness_range_lu.is_finite();
        let (target_reached, note) = match measured_output {
            None => (
                None,
                Some(format!(
                    "書き出したファイルの音の大きさを測れませんでした: {}",
                    unmeasured_reason.unwrap_or_default()
                )),
            ),
            Some(_) if !target_is_finite => (
                None,
                Some("ラウドネス目標に非有限値が含まれているため判定できませんでした".to_string()),
            ),
            Some(out) => {
                let diff = (out.integrated_lufs - target.integrated_lufs).abs();
                let reached = diff.is_finite()
                    && diff <= LOUDNESS_TOLERANCE_LU
                    && out.true_peak_dbtp <= target.true_peak_dbtp;
                let note = if reached {
                    None
                } else {
                    Some(
                        "真のピークを優先したため、統合ラウドネスが目標の ±1 LU に届きませんでした（measured_output を参照）"
                            .to_string(),
                    )
                };
                (Some(reached), note)
            }
        };
        Self {
            status: LoudnessStatus::Normalized,
            target: Some(target),
            measured_before: Some(measured_before),
            measured_output,
            target_reached,
            note,
        }
    }
}

/// 書き出したファイルの色の記録（出力は常に SDR の BT.709・通常レンジ）。
/// 書き出し器はこの値どおりに変換・記録し、同じ値を結果として返す。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppliedColor {
    pub pix_fmt: String,
    pub range: String,
    pub primaries: String,
    pub transfer: String,
    pub matrix: String,
}

impl AppliedColor {
    pub fn bt709_limited() -> Self {
        Self {
            pix_fmt: "yuv420p".to_string(),
            range: "tv".to_string(),
            primaries: "bt709".to_string(),
            transfer: "bt709".to_string(),
            matrix: "bt709".to_string(),
        }
    }
}

/// 実際に使った書き出しの設定。書き出し結果として利用者へ返す。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AppliedVideoEncoding {
    pub video_codec: String,
    pub quality: ExportQuality,
    pub encoder_preset: EncoderSpeed,
    pub crf: Option<u8>,
    pub video_bitrate_kbps: Option<u32>,
    pub frame_rate: FrameRatePlan,
    pub color: AppliedColor,
    pub loudness: AppliedLoudness,
}

impl AppliedVideoEncoding {
    pub fn from_resolved(encoding: &ResolvedVideoEncoding, loudness: AppliedLoudness) -> Self {
        let (crf, video_bitrate_kbps) = match encoding.rate_control {
            VideoRateControl::ConstantQuality { crf, .. } => (Some(crf), None),
            VideoRateControl::AverageBitrateCap { kbps, .. } => (None, Some(kbps)),
        };
        Self {
            video_codec: OUTPUT_VIDEO_CODEC.to_string(),
            quality: encoding.quality,
            encoder_preset: encoding.rate_control.speed(),
            crf,
            video_bitrate_kbps,
            frame_rate: encoding.frame_rate.clone(),
            color: AppliedColor::bt709_limited(),
            loudness,
        }
    }
}
