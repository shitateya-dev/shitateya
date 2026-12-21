//! 書き出しの仕上げ: 合成結果の出口（`[vout]` / `[aout]`）につなぐ段と、符号化の引数、音の測定。
//!
//! 合成そのもの（`TimelineRenderPlan` のフィルタ）には手を入れず、出口の後ろで
//! - 必要なら前後のコマを混ぜて書き出しのフレームレートにし、
//! - BT.709・通常レンジへ明示的に変換して記録し、
//! - 音の大きさを 2 パスの loudnorm で目標にそろえる。
//!
//! 書き出しは同じフォルダの一時ファイルへ行い、成功したときだけ出力先へ置き換える。

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::features::timeline::domain::{
    LoudnessMeasurement, LoudnessTarget, OutputLoudness, ResolvedVideoEncoding, TimelineError,
    VideoRateControl,
};

/// 合成結果の映像・音の出口のラベル（`TimelineRenderPlan` の約束）。
pub(super) const COMPOSED_VIDEO: &str = "[vout]";
pub(super) const COMPOSED_AUDIO: &str = "[aout]";
/// 仕上げた後のラベル。書き出しはこちらを使う。
pub(super) const FINISHED_VIDEO: &str = "[vfinal]";
pub(super) const FINISHED_AUDIO: &str = "[afinal]";

/// AAC への符号化で真のピークがわずかに上がる分の余裕（dB）。目標の真のピークを書き出したファイルで守るため。
const LOSSY_TRUE_PEAK_MARGIN_DB: f64 = 0.5;
/// loudnorm が受け付けるラウドネスレンジの目標の上限。
const MAX_LOUDNORM_LRA: f64 = 50.0;

static PARTIAL_COUNTER: AtomicU64 = AtomicU64::new(1);

/// 合成の出口の映像を、書き出しのフレームレートと BT.709・通常レンジへ仕上げる段。
pub(super) fn finishing_video_chain(encoding: &ResolvedVideoEncoding) -> String {
    let blend = if encoding.frame_rate.blend_frames {
        format!("framerate=fps={},", encoding.frame_rate.output_fps)
    } else {
        String::new()
    };
    format!(
        "{COMPOSED_VIDEO}{blend}scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p,\
         setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709{FINISHED_VIDEO}"
    )
}

/// 合成の出口の音を、測定値を使って目標の大きさにそろえる段（loudnorm の 2 回目）。
pub(super) fn finishing_audio_chain(
    target: &LoudnessTarget,
    measured: &LoudnessMeasurement,
) -> String {
    format!(
        "{COMPOSED_AUDIO}loudnorm=I={:.1}:TP={:.1}:LRA={:.1}:measured_I={:.2}:measured_TP={:.2}:\
         measured_LRA={:.2}:measured_thresh={:.2}:offset={:.2}:linear=true:print_format=none,\
         aresample=48000{FINISHED_AUDIO}",
        target.integrated_lufs,
        encoder_true_peak(target),
        loudness_range_target(target, measured.loudness_range_lu),
        measured.integrated_lufs,
        measured.true_peak_dbtp,
        measured.loudness_range_lu,
        measured.threshold_lufs,
        measured.target_offset_lu,
    )
}

fn encoder_true_peak(target: &LoudnessTarget) -> f64 {
    (target.true_peak_dbtp - LOSSY_TRUE_PEAK_MARGIN_DB).max(-9.0)
}

/// 素材のレンジが目標より広いと loudnorm は線形にそろえられないため、素材のレンジまで目標を広げる。
fn loudness_range_target(target: &LoudnessTarget, measured_lra: f64) -> f64 {
    target
        .loudness_range_lu
        .max(measured_lra.ceil() + 1.0)
        .min(MAX_LOUDNORM_LRA)
}

/// 映像の符号化（x264）・色の記録・書き出しのフレームレートの引数。
pub(super) fn video_encoding_args(encoding: &ResolvedVideoEncoding) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        encoding.rate_control.speed().as_key().into(),
    ];
    match encoding.rate_control {
        VideoRateControl::ConstantQuality { crf, .. } => {
            args.extend(["-crf".into(), crf.to_string()]);
        }
        VideoRateControl::AverageBitrateCap { kbps, .. } => {
            // 平均と上限を同じ値にし、1 秒分のバッファで上限を超える区間を抑える。
            args.extend([
                "-b:v".into(),
                format!("{kbps}k"),
                "-maxrate".into(),
                format!("{kbps}k"),
                "-bufsize".into(),
                format!("{kbps}k"),
            ]);
        }
    }
    args.extend(
        [
            "-pix_fmt",
            "yuv420p",
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-color_range",
            "tv",
            "-r",
        ]
        .map(String::from),
    );
    args.push(encoding.frame_rate.output_fps.to_string());
    args
}

/// 完成したミックスを loudnorm で 1 回測る。`input_args` は書き出しと同じ素材の入力、
/// `filter_complex` は字幕の焼き込みを含まない合成のフィルタ（`[vout]` と `[aout]` を出す）。
pub(super) fn measure_mix_loudness(
    ffmpeg: &Path,
    input_args: &[String],
    filter_complex: &str,
    target: &LoudnessTarget,
) -> Result<LoudnessMeasurement, TimelineError> {
    let graph = format!(
        "{filter_complex};{COMPOSED_VIDEO}nullsink;{COMPOSED_AUDIO}loudnorm=I={:.1}:TP={:.1}:LRA={:.1}:print_format=json[ameasure]",
        target.integrated_lufs,
        encoder_true_peak(target),
        target.loudness_range_lu,
    );
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-nostats", "-loglevel", "info"])
        .args(input_args)
        .args([
            "-filter_complex",
            &graph,
            "-map",
            "[ameasure]",
            "-f",
            "null",
            "-",
        ])
        .output()
        .map_err(|err| {
            TimelineError::Export(format!("音の大きさの測定を起動できませんでした: {err}"))
        })?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() {
        return Err(TimelineError::Export(format!(
            "音の大きさの測定に失敗しました: {}",
            last_lines(&stderr, 8)
        )));
    }
    parse_loudnorm_json(&stderr).ok_or_else(|| {
        TimelineError::Export(format!(
            "音の大きさの測定結果を読めませんでした: {}",
            last_lines(&stderr, 8)
        ))
    })
}

fn parse_loudnorm_json(stderr: &str) -> Option<LoudnessMeasurement> {
    let key_at = stderr.rfind("\"input_i\"")?;
    let start = stderr[..key_at].rfind('{')?;
    let end = key_at + stderr[key_at..].find('}')?;
    let json: serde_json::Value = serde_json::from_str(&stderr[start..=end]).ok()?;
    let field = |key: &str| -> f64 {
        json.get(key)
            .and_then(|v| v.as_str())
            .and_then(|text| text.trim().parse::<f64>().ok())
            .unwrap_or(f64::NEG_INFINITY)
    };
    Some(LoudnessMeasurement {
        integrated_lufs: field("input_i"),
        true_peak_dbtp: field("input_tp"),
        loudness_range_lu: field("input_lra").max(0.0),
        threshold_lufs: field("input_thresh"),
        target_offset_lu: {
            let offset = field("target_offset");
            if offset.is_finite() {
                offset
            } else {
                0.0
            }
        },
    })
}

/// 書き出したファイルの音を ebur128（真のピーク付き）で測る。測れなければ `None`。
pub(super) fn measure_output_loudness(ffmpeg: &Path, media: &Path) -> Option<OutputLoudness> {
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-nostats", "-i"])
        .arg(media)
        .args(["-map", "0:a", "-af", "ebur128=peak=true", "-f", "null", "-"])
        .output()
        .ok()
        .filter(|out| out.status.success())?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    let summary = &stderr[stderr.rfind("Summary:")?..];
    let read = |label: &str| -> Option<f64> {
        let rest = &summary[summary.find(label)? + label.len()..];
        rest.split_whitespace().next()?.parse::<f64>().ok()
    };
    Some(OutputLoudness {
        integrated_lufs: read("I:")?,
        true_peak_dbtp: read("Peak:")?,
    })
}

/// 出力先と同じフォルダの一時ファイル名（拡張子は同じにして、ffmpeg が形式を判断できるようにする）。
pub(super) fn partial_output_path(output: &Path) -> PathBuf {
    let seq = PARTIAL_COUNTER.fetch_add(1, Ordering::Relaxed);
    let stem = output
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "export".to_string());
    let ext = output
        .extension()
        .map(|e| e.to_string_lossy().to_string())
        .unwrap_or_else(|| "mp4".to_string());
    output.with_file_name(format!(
        ".{stem}.shitateya-partial-{}-{seq}.{ext}",
        std::process::id()
    ))
}

fn last_lines(text: &str, count: usize) -> String {
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(count)..].join(" / ")
}
