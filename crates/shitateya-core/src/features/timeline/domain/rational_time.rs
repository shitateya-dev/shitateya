//! 有理数フレームレート時間基準（`RationalFps { num, den }`）、
//! ドロップフレーム／ノンドロップフレームタイムコード変換、
//! 素材→納品フレーム変換、A/V 同期監査を集約する純粋ドメインモジュール（Issue #503）。
//!
//! Adobe Premiere Pro の「素材とシーケンスの時間基準」と同等の精度を目標とし、
//! 整数ミリ秒の丸め誤差が長尺で累積しないよう、すべての時刻・コマ・音声サンプル換算を
//! `u128` による厳密な有理数演算（`frame_index * den / num`）で行う。

use serde::{Deserialize, Serialize};

use super::{TimelineError, TimelineSequence, TrackKind};

/// 許容する最大フレームレート（fps）。
pub const MAX_RATIONAL_FPS: f64 = 240.0;

/// 厳密な有理数フレームレート（`num / den` コマ/秒）。
///
/// 例:
/// - 23.976fps（NTSC Film）= `24000 / 1001`
/// - 29.97fps（NTSC）= `30000 / 1001`
/// - 59.94fps（NTSC High）= `60000 / 1001`
/// - 24fps / 30fps / 60fps = `24 / 1`, `30 / 1`, `60 / 1`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct RationalFps {
    pub num: u32,
    pub den: u32,
}

impl RationalFps {
    pub const FPS_23_976: Self = Self {
        num: 24_000,
        den: 1_001,
    };
    pub const FPS_24: Self = Self { num: 24, den: 1 };
    pub const FPS_25: Self = Self { num: 25, den: 1 };
    pub const FPS_29_97: Self = Self {
        num: 30_000,
        den: 1_001,
    };
    pub const FPS_30: Self = Self { num: 30, den: 1 };
    pub const FPS_50: Self = Self { num: 50, den: 1 };
    pub const FPS_59_94: Self = Self {
        num: 60_000,
        den: 1_001,
    };
    pub const FPS_60: Self = Self { num: 60, den: 1 };

    /// 標準放送・映像制作向けプリセット一覧。
    pub const STANDARD_PRESETS: &'static [Self] = &[
        Self::FPS_23_976,
        Self::FPS_24,
        Self::FPS_25,
        Self::FPS_29_97,
        Self::FPS_30,
        Self::FPS_50,
        Self::FPS_59_94,
        Self::FPS_60,
    ];

    /// 分子・分母を検証し、既約分数へ正規化して生成する。
    pub fn new(num: u32, den: u32) -> Result<Self, TimelineError> {
        if num == 0 || den == 0 {
            return Err(TimelineError::InvalidSpec(format!(
                "Rational FPS numerator and denominator must both be positive (got {num}/{den})"
            )));
        }
        let g = gcd_u32(num, den);
        let reduced = Self {
            num: num / g,
            den: den / g,
        };
        let value = reduced.as_f64();
        if !value.is_finite() || value < 1.0 || value > MAX_RATIONAL_FPS {
            return Err(TimelineError::InvalidSpec(format!(
                "Rational FPS must be within 1..={MAX_RATIONAL_FPS} fps (got {num}/{den} = {value:.4})"
            )));
        }
        Ok(reduced)
    }

    /// 整数フレームレート（`fps / 1`）から生成する。
    pub const fn from_integer(fps: u32) -> Self {
        let safe = if fps == 0 { 1 } else { fps };
        Self { num: safe, den: 1 }
    }

    /// 永続化済みの任意フィールド（`fps_num`, `fps_den`）と旧来の整数 `fps` から安全に復元する。
    pub fn from_optional_pair(
        fps_num: Option<u32>,
        fps_den: Option<u32>,
        fallback_int_fps: u32,
    ) -> Self {
        match (fps_num, fps_den) {
            (Some(num), Some(den)) => {
                Self::new(num, den).unwrap_or_else(|_| Self::from_integer(fallback_int_fps))
            }
            _ => Self::from_integer(fallback_int_fps),
        }
    }

    /// 浮動小数点の平均フレームレート（ffprobe 由来など）から最も近い標準有理数へ解決する。
    pub fn from_approx_f64(fps: f64) -> Option<Self> {
        if !fps.is_finite() || fps < 1.0 || fps > MAX_RATIONAL_FPS {
            return None;
        }
        for preset in Self::STANDARD_PRESETS {
            if (fps - preset.as_f64()).abs() <= 0.015 {
                return Some(*preset);
            }
        }
        let rounded = fps.round();
        if (fps - rounded).abs() <= 0.01 && (1.0..=MAX_RATIONAL_FPS).contains(&rounded) {
            return Some(Self::from_integer(rounded as u32));
        }
        // 非標準レートは 1/1000 刻みで既約分数化
        let scaled_num = (fps * 1_000.0).round() as u32;
        Self::new(scaled_num, 1_000).ok()
    }

    /// 数値（fps）を倍精度浮動小数点で返す。
    #[inline]
    pub fn as_f64(self) -> f64 {
        f64::from(self.num) / f64::from(self.den)
    }

    /// 名目上の整数フレームレート（23.976 -> 24, 29.97 -> 30, 59.94 -> 60）を返す。
    #[inline]
    pub fn nominal_int_fps(self) -> u32 {
        let num = u64::from(self.num);
        let den = u64::from(self.den.max(1));
        ((num + den / 2) / den).max(1) as u32
    }

    /// 分数フレームレート（分母が 1 以外）かどうか。
    #[inline]
    pub const fn is_fractional(self) -> bool {
        self.den != 1
    }

    /// SMPTE ドロップフレームタイムコード（29.97 / 59.94）に対応しているか。
    #[inline]
    pub const fn supports_drop_frame(self) -> bool {
        (self.num == 30_000 && self.den == 1_001) || (self.num == 60_000 && self.den == 1_001)
    }

    /// 1 コマの正確な長さ（秒）。
    #[inline]
    pub fn frame_duration_sec(self) -> f64 {
        f64::from(self.den) / f64::from(self.num.max(1))
    }

    /// 1 コマの正確な長さ（ミリ秒）。
    #[inline]
    pub fn frame_duration_ms_f64(self) -> f64 {
        self.frame_duration_sec() * 1_000.0
    }

    /// FFmpeg の `-r` / `fps=` / `color=...:r=` にそのまま渡せる厳密な文字列表現を返す。
    /// 整数レートは `"24"`、分数レートは `"24000/1001"` のように出力する。
    pub fn ffmpeg_rate_string(self) -> String {
        if self.den == 1 {
            self.num.to_string()
        } else {
            format!("{}/{}", self.num, self.den)
        }
    }

    /// 人間向けの表示名（例: `"23.976 fps"`, `"29.97 fps"`, `"24 fps"`）。
    pub fn display_label(self) -> String {
        match (self.num, self.den) {
            (24_000, 1_001) => "23.976 fps".to_string(),
            (30_000, 1_001) => "29.97 fps".to_string(),
            (60_000, 1_001) => "59.94 fps".to_string(),
            (n, 1) => format!("{n} fps"),
            _ => format!("{:.3} fps", self.as_f64()),
        }
    }

    /// 0 始まりコマ番号 `frame_index` の厳密な時刻（秒・`u128` 経由でオーバーフローなし）。
    #[inline]
    pub fn frame_to_seconds_f64(self, frame_index: u64) -> f64 {
        let num_ticks = u128::from(frame_index) * u128::from(self.den.max(1));
        (num_ticks as f64) / f64::from(self.num.max(1))
    }

    /// 0 始まりコマ番号 `frame_index` の最近傍ミリ秒（`round(frame_index * den * 1000 / num)`）。
    /// 30 分以上の長尺でも累積丸め誤差が起きない直接変換。
    #[inline]
    pub fn frame_to_time_ms(self, frame_index: u64) -> u32 {
        let num = u128::from(self.num.max(1));
        let den = u128::from(self.den.max(1));
        ((u128::from(frame_index) * den * 1_000 + num / 2) / num).min(u128::from(u32::MAX)) as u32
    }

    /// 0 始まりコマ番号 `frame_index` の最近傍マイクロ秒（`round(frame_index * den * 1_000_000 / num)`）。
    #[inline]
    pub fn frame_to_time_us(self, frame_index: u64) -> u64 {
        let num = u128::from(self.num.max(1));
        let den = u128::from(self.den.max(1));
        ((u128::from(frame_index) * den * 1_000_000 + num / 2) / num).min(u128::from(u64::MAX))
            as u64
    }

    /// ミリ秒時刻 `time_ms` の最近傍 0 始まりコマ番号（`round(time_ms * num / (den * 1000))`）。
    /// 1..=240fps のすべてのレートで `frame_to_time_ms` の厳密な逆変換になる。
    #[inline]
    pub fn time_ms_to_frame(self, time_ms: u32) -> u64 {
        let num = u128::from(self.num.max(1));
        let den_ms = u128::from(self.den.max(1)) * 1_000;
        ((u128::from(time_ms) * num + den_ms / 2) / den_ms) as u64
    }

    /// 正のミリ秒尺を正の整数コマ数（`>= 1`）へ変換する。
    #[inline]
    pub fn duration_ms_to_frame_count(self, duration_ms: u32) -> u64 {
        self.time_ms_to_frame(duration_ms).max(1)
    }

    /// 0 始まり映像コマ番号 `frame_index` に対応する音声サンプル位置（例: 48,000Hz）を
    /// 厳密な有理数演算 `round(frame_index * den * sample_rate / num)` で求める。
    ///
    /// - 23.976fps (`24000/1001`) × 48,000Hz では 1 コマ = 2,002 サンプルで完全に割り切れる。
    /// - 29.97fps (`30000/1001`) × 48,000Hz では 1 コマ = 1,601.6 サンプルとなり、
    ///   何時間経過しても誤差は最大 0.5 サンプル（0.0104ms）以内に抑えられる。
    #[inline]
    pub fn frame_to_audio_sample(self, frame_index: u64, sample_rate: u32) -> u64 {
        let num = u128::from(self.num.max(1));
        let den = u128::from(self.den.max(1));
        let sr = u128::from(sample_rate.max(1));
        ((u128::from(frame_index) * den * sr + num / 2) / num) as u64
    }

    /// 素材フレーム番号 `source_frame`（撮影速度 `self`）を、納品シーケンス（`sequence_fps`）上の
    /// 対応する先頭出力コマ番号へ厳密な有理数乗算で変換する（`round(source_frame * self.den * seq.num / (self.num * seq.den))`）。
    pub fn map_source_frame_to_sequence(self, source_frame: u64, sequence_fps: Self) -> u64 {
        let numer = u128::from(source_frame)
            * u128::from(self.den.max(1))
            * u128::from(sequence_fps.num.max(1));
        let denom = u128::from(self.num.max(1)) * u128::from(sequence_fps.den.max(1));
        ((numer + denom / 2) / denom) as u64
    }

    /// 納品シーケンスの出力コマ番号 `sequence_frame`（速度 `self`）で参照すべき
    /// 素材（撮影速度 `source_fps`）の最新デコード済みフレーム番号（`PTS <= t_out`、すなわち `floor`）を
    /// 厳密な有理数乗算で求める。
    pub fn map_sequence_frame_to_source_floor(self, sequence_frame: u64, source_fps: Self) -> u64 {
        let numer = u128::from(sequence_frame)
            * u128::from(self.den.max(1))
            * u128::from(source_fps.num.max(1));
        let denom = u128::from(self.num.max(1)) * u128::from(source_fps.den.max(1));
        (numer / denom) as u64
    }
}

impl Default for RationalFps {
    fn default() -> Self {
        Self::FPS_30
    }
}

/// タイムコード表記方式（ノンドロップフレーム `:` / ドロップフレーム `;`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TimecodeDisplayMode {
    #[default]
    NonDropFrame,
    DropFrame,
}

/// SMPTE 準拠のタイムコード文字列を 0 始まりフレーム番号から生成する。
///
/// - `29.97 DF`（`30000/1001`）では毎分先頭の 00・01 コマをスキップし、10 分の倍数はスキップしない
///   （区切り文字は `;`、例: `00;01;00;02`, `00;10;00;00`）。
/// - `59.94 DF`（`60000/1001`）では毎分先頭の 00〜03 コマをスキップし、10 分の倍数はスキップしない。
/// - `23.976` や整数レート、および NDF 指定時は `HH:MM:SS:FF` を返す。
pub fn format_timecode_for_frame(
    frame_index: u64,
    rate: RationalFps,
    mode: TimecodeDisplayMode,
) -> String {
    let nominal = u64::from(rate.nominal_int_fps().max(1));
    let use_drop_frame = mode == TimecodeDisplayMode::DropFrame && rate.supports_drop_frame();

    let display_frame_number = if use_drop_frame {
        let drop_frames: u64 = if nominal >= 60 { 4 } else { 2 };
        let frames_per_minute = nominal * 60 - drop_frames;
        let frames_per_10_minutes = nominal * 600 - drop_frames * 9;
        let ten_min_blocks = frame_index / frames_per_10_minutes;
        let rem_in_10_min = frame_index % frames_per_10_minutes;
        let extra_drops = if rem_in_10_min < drop_frames {
            0
        } else {
            ((rem_in_10_min - drop_frames) / frames_per_minute) * drop_frames
        };
        let drop_total = ten_min_blocks
            .saturating_mul(drop_frames)
            .saturating_mul(9)
            .saturating_add(extra_drops);
        frame_index.saturating_add(drop_total)
    } else {
        frame_index
    };

    let frames = display_frame_number % nominal;
    let total_seconds = display_frame_number / nominal;
    let seconds = total_seconds % 60;
    let total_minutes = total_seconds / 60;
    let minutes = total_minutes % 60;
    let hours = total_minutes / 60;
    let sep = if use_drop_frame { ';' } else { ':' };

    format!("{hours:02}{sep}{minutes:02}{sep}{seconds:02}{sep}{frames:02}")
}

/// シーケンス内の 1 つの映像クリップの撮影速度監査項目。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MixedFpsClipAudit {
    pub track_id: String,
    pub clip_id: String,
    pub clip_name: String,
    pub source_fps: Option<RationalFps>,
    pub matches_sequence_fps: bool,
}

/// シーケンスの時間基準と混在撮影速度の監査サマリー。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SequenceTimebaseAudit {
    pub sequence_fps: RationalFps,
    pub drop_frame_timecode: bool,
    pub display_label: String,
    pub total_frames: u64,
    pub total_duration_ms: u32,
    pub exact_duration_sec: f64,
    pub duration_timecode: String,
    pub has_mixed_frame_rates: bool,
    pub mismatched_clip_count: usize,
    pub video_clips: Vec<MixedFpsClipAudit>,
}

/// 現在の `TimelineSequence` から採用納品速度・仕上がり尺・素材ごとの撮影速度混在状況を算出する。
pub fn audit_sequence_timebase(sequence: &TimelineSequence) -> SequenceTimebaseAudit {
    let seq_fps = sequence.rational_fps();
    let total_frames = sequence.total_frames();
    let total_duration_ms = sequence.total_duration_ms();
    let exact_duration_sec = if total_frames > 0 {
        seq_fps.frame_to_seconds_f64(total_frames)
    } else {
        f64::from(total_duration_ms) / 1_000.0
    };
    let mode = if sequence.drop_frame_timecode && seq_fps.supports_drop_frame() {
        TimecodeDisplayMode::DropFrame
    } else {
        TimecodeDisplayMode::NonDropFrame
    };
    let duration_timecode = format_timecode_for_frame(total_frames, seq_fps, mode);

    let mut video_clips = Vec::new();
    let mut mismatched_clip_count = 0usize;
    for track in &sequence.tracks {
        if track.kind != TrackKind::Video {
            continue;
        }
        for clip in &track.clips {
            let source_fps = sequence.clip_source_fps(&clip.id);
            let matches_sequence_fps = source_fps.is_none_or(|src| src == seq_fps);
            if !matches_sequence_fps {
                mismatched_clip_count += 1;
            }
            video_clips.push(MixedFpsClipAudit {
                track_id: track.id.clone(),
                clip_id: clip.id.clone(),
                clip_name: clip.name.clone(),
                source_fps,
                matches_sequence_fps,
            });
        }
    }

    SequenceTimebaseAudit {
        sequence_fps: seq_fps,
        drop_frame_timecode: mode == TimecodeDisplayMode::DropFrame,
        display_label: if mode == TimecodeDisplayMode::DropFrame {
            format!("{} DF", seq_fps.display_label())
        } else {
            seq_fps.display_label()
        },
        total_frames,
        total_duration_ms,
        exact_duration_sec,
        duration_timecode,
        has_mixed_frame_rates: mismatched_clip_count > 0,
        mismatched_clip_count,
        video_clips,
    }
}

/// 冒頭・中間・終盤などの同期合図 1 点の実測値（映像検出時刻と音声検出時刻）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AvSyncCueSample {
    pub label: String,
    pub nominal_time_sec: f64,
    pub video_flash_sec: f64,
    pub audio_beep_sec: f64,
}

/// 同期合図 1 点の判定結果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AvSyncCueAudit {
    pub label: String,
    pub nominal_time_sec: f64,
    /// `video_flash_sec - audio_beep_sec`（ミリ秒）。
    pub signed_offset_ms: f64,
    pub abs_offset_ms: f64,
    pub abs_offset_frames: f64,
    pub within_one_frame: bool,
}

/// 作品全体（冒頭・中間・終盤）の A/V 同期およびドリフト監査レポート。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AvSyncAuditReport {
    pub sequence_fps: RationalFps,
    pub one_frame_ms: f64,
    pub cues: Vec<AvSyncCueAudit>,
    pub max_abs_offset_ms: f64,
    pub max_abs_offset_frames: f64,
    /// 冒頭から終盤への誤差変化量（`終盤 - 冒頭`、ミリ秒）。
    pub end_minus_start_ms: f64,
    /// 経過時間に比例するドリフト傾き（ミリ秒/秒）。
    pub drift_slope_ms_per_sec: f64,
    pub all_within_one_frame: bool,
    pub drift_free: bool,
}

/// 実測した冒頭・中間・終盤の A/V 同期合図を監査し、
/// 全区間 < 1 出力コマかつ経過時間に比例するドリフトが無いことを検証する。
pub fn audit_av_sync_cues(
    sequence_fps: RationalFps,
    samples: &[AvSyncCueSample],
) -> AvSyncAuditReport {
    let one_frame_ms = sequence_fps.frame_duration_ms_f64();
    let fps_f = sequence_fps.as_f64();

    let mut cues = Vec::with_capacity(samples.len());
    let mut max_abs_offset_ms = 0.0_f64;
    let mut max_abs_offset_frames = 0.0_f64;

    let merge_max = |current: f64, next: f64| -> f64 {
        if !current.is_finite() || !next.is_finite() {
            if current.is_nan() || next.is_nan() {
                f64::NAN
            } else {
                f64::INFINITY
            }
        } else {
            current.max(next)
        }
    };

    for sample in samples {
        let signed_offset_ms = (sample.video_flash_sec - sample.audio_beep_sec) * 1_000.0;
        let abs_offset_ms = signed_offset_ms.abs();
        let abs_offset_frames = (abs_offset_ms / 1_000.0) * fps_f;
        let within_one_frame = abs_offset_frames.is_finite() && abs_offset_frames < 1.0;
        max_abs_offset_ms = merge_max(max_abs_offset_ms, abs_offset_ms);
        max_abs_offset_frames = merge_max(max_abs_offset_frames, abs_offset_frames);
        cues.push(AvSyncCueAudit {
            label: sample.label.clone(),
            nominal_time_sec: sample.nominal_time_sec,
            signed_offset_ms,
            abs_offset_ms,
            abs_offset_frames,
            within_one_frame,
        });
    }

    let end_minus_start_ms = match (cues.first(), cues.last()) {
        (Some(first), Some(last)) => last.signed_offset_ms - first.signed_offset_ms,
        _ => 0.0,
    };

    // 計測時刻に非有限値が含まれる場合は傾きを非数値のまま保持してフェイルクローズにする
    let all_times_finite = cues.iter().all(|c| c.nominal_time_sec.is_finite());

    // 最小二乗法による経過時間に対する誤差の傾き（ms/sec）を算出
    let drift_slope_ms_per_sec = if !all_times_finite {
        f64::NAN
    } else if cues.len() >= 2 {
        let n = cues.len() as f64;
        let mean_t = cues.iter().map(|c| c.nominal_time_sec).sum::<f64>() / n;
        let mean_y = cues.iter().map(|c| c.signed_offset_ms).sum::<f64>() / n;
        let mut cov = 0.0_f64;
        let mut var = 0.0_f64;
        for c in &cues {
            let dt = c.nominal_time_sec - mean_t;
            cov += dt * (c.signed_offset_ms - mean_y);
            var += dt * dt;
        }
        if !var.is_finite() || !cov.is_finite() {
            f64::NAN
        } else if var > 1e-9 {
            cov / var
        } else {
            0.0
        }
    } else {
        0.0
    };

    let all_within_one_frame = !cues.is_empty() && cues.iter().all(|c| c.within_one_frame);
    // 23.976 を 24 として扱う場合のドリフトは 1.0 ms/sec（1000/1001 ズレ）。
    // ここでは 0.5 ms/sec 未満かつ終盤−冒頭の差が 0.5 出力コマ未満であればドリフトゼロと判定。
    let drift_free = all_within_one_frame
        && all_times_finite
        && drift_slope_ms_per_sec.is_finite()
        && end_minus_start_ms.is_finite()
        && drift_slope_ms_per_sec.abs() < 0.5
        && end_minus_start_ms.abs() < one_frame_ms * 0.5;

    AvSyncAuditReport {
        sequence_fps,
        one_frame_ms,
        cues,
        max_abs_offset_ms,
        max_abs_offset_frames,
        end_minus_start_ms,
        drift_slope_ms_per_sec,
        all_within_one_frame,
        drift_free,
    }
}

const fn gcd_u32(mut a: u32, mut b: u32) -> u32 {
    while b != 0 {
        let t = b;
        b = a % b;
        a = t;
    }
    if a == 0 {
        1
    } else {
        a
    }
}
