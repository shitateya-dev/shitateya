//! 書き出しの仕上げ。合成そのもの（`TimelineRenderPlan` のフィルタ）には手を入れず、
//! 合成の出口（`[vout]` / `[aout]`）より後ろだけを受け持つ。含まれる責務は次の 4 つ。
//!
//! 1. 映像の仕上げの段: 必要なら前後のコマを混ぜて書き出しのフレームレートにし、
//!    BT.709・通常レンジへ明示的に変換して記録する（[`finishing_video_chain`]）。
//! 2. 符号化の引数: x264 の速度と圧縮の細かさ（またはビットレートの上限）、色の記録、
//!    書き出しのフレームレート（[`video_encoding_args`]）。
//! 3. 音の大きさ: 完成ミックスを 1 回測り（[`prepare_loudness`]）、2 回目の書き出しで
//!    loudnorm を線形にかけ、書き出したファイルを測り直して結果にする（[`LoudnessStep`]）。
//! 4. 出力の公開に使う一時ファイル: 出力先と同じフォルダへ書き、成功したときだけ
//!    置き換え、失敗したら消す（[`PartialOutput`]）。
//!
//! 字幕の焼き込み（合成側）とは別のファイルに分け、並行する変更が同じ箇所を触らないようにしている。

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::features::timeline::domain::export_encoding::MIN_TRUE_PEAK_DBTP;
use crate::features::timeline::domain::{
    AppliedColor, AppliedLoudness, LoudnessMeasurement, LoudnessTarget, OutputLoudness,
    ResolvedVideoEncoding, TimelineError, VideoRateControl,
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
const MAX_EXCLUSIVE_PARTIAL_ATTEMPTS: usize = 1024;

/// 合成の出口の映像を、書き出しのフレームレートと BT.709・通常レンジへ仕上げる段。
///
/// - コマを混ぜるときは `framerate` を使う。`fps` や `minterpolate` と違い、隣り合う 2 コマを
///   時間の比で重ねるだけなので、動きの推定による崩れがなく、処理も軽い。
/// - `scale` の `accurate_rnd+full_chroma_int` は、RGB 素材から BT.709 へ変換するときの
///   丸めと色差の間引きによるずれ（既定のままだと 4〜6 段階）を 2 段階以内に抑えるため。
/// - `setparams` で変換後の色の記録をフレームに付け、符号化側の記録と食い違わないようにする。
pub(super) fn finishing_video_chain(encoding: &ResolvedVideoEncoding) -> String {
    let color = AppliedColor::bt709_limited();
    let blend = if encoding.frame_rate.blend_frames {
        format!(
            "framerate=fps={},",
            encoding
                .frame_rate
                .effective_output_fps()
                .ffmpeg_rate_string()
        )
    } else {
        String::new()
    };
    format!(
        "{COMPOSED_VIDEO}{blend}scale=out_color_matrix={matrix}:out_range={range}:flags=accurate_rnd+full_chroma_int,\
         format={pix_fmt},setparams=range={range}:color_primaries={primaries}:color_trc={transfer}:colorspace={matrix}\
         {FINISHED_VIDEO}",
        matrix = color.matrix,
        range = color.range,
        pix_fmt = color.pix_fmt,
        primaries = color.primaries,
        transfer = color.transfer,
    )
}

/// 合成の出口の音を、測定値を使って目標の大きさにそろえる段（loudnorm の 2 回目）。
fn finishing_audio_chain_from(
    input_label: &str,
    target: &LoudnessTarget,
    measured: &LoudnessMeasurement,
) -> String {
    format!(
        "{input_label}loudnorm=I={:.1}:TP={:.1}:LRA={:.1}:measured_I={:.2}:measured_TP={:.2}:\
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

/// loudnorm に渡す真のピーク。AAC の分の余裕を引き、loudnorm が受け付ける下限（−9 dBTP）で止める。
fn encoder_true_peak(target: &LoudnessTarget) -> f64 {
    (target.true_peak_dbtp - LOSSY_TRUE_PEAK_MARGIN_DB).max(MIN_TRUE_PEAK_DBTP)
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
            // 1 パス VBV 初期バッファ由来の短尺オーバーシュート（Ubuntu libx264 で +3% 前後）を
            // 吸収して実測平均を指定上限以内へ収めるため、平均目標に 5% の安全マージンを持たせる。
            let target_avg_kbps = ((u64::from(kbps) * 94) / 100).max(1);
            args.extend([
                "-b:v".into(),
                format!("{target_avg_kbps}k"),
                "-maxrate".into(),
                format!("{kbps}k"),
                "-bufsize".into(),
                format!("{kbps}k"),
            ]);
        }
    }
    let color = AppliedColor::bt709_limited();
    args.extend([
        "-pix_fmt".into(),
        color.pix_fmt,
        "-colorspace".into(),
        color.matrix,
        "-color_primaries".into(),
        color.primaries,
        "-color_trc".into(),
        color.transfer,
        "-color_range".into(),
        color.range,
        "-r".into(),
        encoding
            .frame_rate
            .effective_output_fps()
            .ffmpeg_rate_string(),
    ]);
    args
}

/// 音の大きさの処理の段取り。書き出しの前に決め、書き出した後に結果へまとめる。
pub(super) enum LoudnessStep {
    Off,
    /// そろえなかった（音がない・ほぼ無音）。理由は結果に入っている。
    Skipped(AppliedLoudness),
    Normalize {
        target: LoudnessTarget,
        measured: LoudnessMeasurement,
        /// 2 回目の書き出しで合成の出口につなぐ loudnorm の段。
        chain: String,
    },
}

impl LoudnessStep {
    /// 書き出しのグラフに足す音の段（そろえないときは `None` で、ミックスどおり）。
    pub(super) fn audio_chain(&self) -> Option<&str> {
        match self {
            Self::Normalize { chain, .. } => Some(chain),
            Self::Off | Self::Skipped(_) => None,
        }
    }

    /// 書き出したファイルを測り直し、目標に届いたかを含めて結果にまとめる。
    /// 出力先へ置く前の一時ファイルを測るのは、測れなかったときや失敗したときに
    /// 出力先の既存ファイルへ触れずに済ませるため。
    pub(super) fn into_applied(self, ffmpeg: &Path, written: &Path) -> AppliedLoudness {
        match self {
            Self::Off => AppliedLoudness::off(),
            Self::Skipped(applied) => applied,
            Self::Normalize {
                target, measured, ..
            } => AppliedLoudness::normalized(
                target,
                measured,
                measure_output_loudness(ffmpeg, written),
            ),
        }
    }
}

/// Rust 統一音声エンジンが生成した 48kHz ステレオ f32le PCM ファイルから直接
/// ラウドネスを 1 回測り、2 回目の書き出しで `input_label` につなぐ loudnorm の段を決める。
/// 映像合成を 2 回回す必要がなく、書き出し前の音と 100% 一致する。
pub(super) fn prepare_loudness_from_pcm(
    ffmpeg: &Path,
    pcm_path: &Path,
    input_label: &str,
    encoding: &ResolvedVideoEncoding,
) -> Result<LoudnessStep, TimelineError> {
    let Some(target) = encoding.loudness else {
        return Ok(LoudnessStep::Off);
    };
    let measured = measure_pcm_loudness(ffmpeg, pcm_path, &target)?;
    if measured.is_effectively_silent() {
        return Ok(LoudnessStep::Skipped(AppliedLoudness::skipped(
            target,
            Some(measured),
            "音がほぼ無音（-70 LUFS 未満）のため、増幅せずにそのまま書き出しました",
        )));
    }
    Ok(LoudnessStep::Normalize {
        chain: finishing_audio_chain_from(input_label, &target, &measured),
        target,
        measured,
    })
}

fn measure_pcm_loudness(
    ffmpeg: &Path,
    pcm_path: &Path,
    target: &LoudnessTarget,
) -> Result<LoudnessMeasurement, TimelineError> {
    let filter = format!(
        "loudnorm=I={:.1}:TP={:.1}:LRA={:.1}:print_format=json",
        target.integrated_lufs,
        encoder_true_peak(target),
        target.loudness_range_lu,
    );
    let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
    let output = Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-nostats",
            "-loglevel",
            "info",
            "-f",
            "f32le",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-i",
        ])
        .arg(pcm_path)
        .args(["-af", &filter, "-f", "null", "-"])
        .output()
        .map_err(|err| {
            TimelineError::Export(format!("音の大きさの測定を起動できませんでした: {err}"))
        })?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() {
        return Err(TimelineError::Export(format!(
            "音の大きさの測定（書き出し前の 1 回目）に失敗しました: {}",
            last_lines(&stderr, 3)
        )));
    }
    parse_loudnorm_json(&stderr).ok_or_else(|| {
        TimelineError::Export(format!(
            "音の大きさの測定結果を読めませんでした: {}",
            last_lines(&stderr, 3)
        ))
    })
}

/// 音がない場合のラウドネス指定をスキップ結果として返す。
pub(super) fn prepare_loudness_without_audio(encoding: &ResolvedVideoEncoding) -> LoudnessStep {
    match encoding.loudness {
        None => LoudnessStep::Off,
        Some(target) => LoudnessStep::Skipped(AppliedLoudness::skipped(
            target,
            None,
            "作品に音がないため、音の大きさはそろえていません",
        )),
    }
}

/// loudnorm の測定結果（JSON）を読む。測定値の項目が欠けていたり数でなかったりしたら `None`。
/// 無音判定の対象（`input_i` が `-inf` または絶対ゲート未満）で loudnorm が出す `-inf` は無音として読むが、
/// 可聴域にもかかわらず真のピーク・ラウドネスレンジ・しきい値が非有限値なら不完全な結果として `None` を返す。
pub fn parse_loudnorm_json(stderr: &str) -> Option<LoudnessMeasurement> {
    let key_at = stderr.rfind("\"input_i\"")?;
    let start = stderr[..key_at].rfind('{')?;
    let end = key_at + stderr[key_at..].find('}')?;
    let json: serde_json::Value = serde_json::from_str(&stderr[start..=end]).ok()?;
    let field = |key: &str| -> Option<f64> {
        let value = json.get(key)?.as_str()?.trim().parse::<f64>().ok()?;
        (value.is_finite() || value == f64::NEG_INFINITY).then_some(value)
    };
    let integrated_lufs = field("input_i")?;
    let true_peak_dbtp = field("input_tp")?;
    let raw_lra = field("input_lra")?;
    let threshold_lufs = field("input_thresh")?;
    let target_offset_lu = field("target_offset")
        .filter(|offset| offset.is_finite())
        .unwrap_or(0.0);
    let measurement = LoudnessMeasurement {
        integrated_lufs,
        true_peak_dbtp,
        loudness_range_lu: raw_lra.max(0.0),
        threshold_lufs,
        target_offset_lu,
    };
    if !measurement.is_effectively_silent()
        && (!true_peak_dbtp.is_finite() || !raw_lra.is_finite() || !threshold_lufs.is_finite())
    {
        return None;
    }
    Some(measurement)
}

/// ebur128 の標準エラー出力にある `Summary:` 以降から統合ラウドネスと真のピークを読む。
/// 非数値や無限大などの非有限値は測定不能（`None`）として拒否する。
pub fn parse_ebur128_summary(stderr: &str) -> Option<OutputLoudness> {
    let summary = &stderr[stderr.rfind("Summary:")?..];
    let read = |label: &str| -> Option<f64> {
        let rest = &summary[summary.find(label)? + label.len()..];
        let value = rest.split_whitespace().next()?.parse::<f64>().ok()?;
        value.is_finite().then_some(value)
    };
    Some(OutputLoudness {
        integrated_lufs: read("I:")?,
        true_peak_dbtp: read("Peak:")?,
    })
}

/// 書き出したファイルの音を ebur128（真のピーク付き）で測る。測れなければ理由を返す。
fn measure_output_loudness(ffmpeg: &Path, media: &Path) -> Result<OutputLoudness, String> {
    let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-nostats", "-i"])
        .arg(media)
        .args(["-map", "0:a", "-af", "ebur128=peak=true", "-f", "null", "-"])
        .output()
        .map_err(|err| format!("測定を起動できませんでした ({err})"))?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() {
        return Err(last_lines(&stderr, 3));
    }
    parse_ebur128_summary(&stderr)
        .ok_or_else(|| format!("測定結果を読めませんでした ({})", last_lines(&stderr, 3)))
}

/// 出力先と同じフォルダに置く一時ファイル。出力先へ置くまで、どの失敗経路でも消す。
///
/// 強制終了（SIGKILL など）されたときだけは消せず、隠しファイルとして残る。
pub(super) struct PartialOutput {
    path: PathBuf,
    published: bool,
}

impl PartialOutput {
    /// 一時ファイルを先に排他作成し、出力先のフォルダに書けることを長い処理の前に確かめる。
    pub(super) fn reserve(output: &Path) -> Result<Self, TimelineError> {
        for _ in 0..MAX_EXCLUSIVE_PARTIAL_ATTEMPTS {
            let path = partial_output_path(output);
            match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(file) => {
                    drop(file);
                    return Ok(Self {
                        path,
                        published: false,
                    });
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(err) => {
                    return Err(TimelineError::Export(format!(
                        "出力先のフォルダに書き込めません（{}）: {err}",
                        output.display()
                    )));
                }
            }
        }
        Err(TimelineError::Export(format!(
            "出力先のフォルダに一時ファイルを確保できませんでした（{}）",
            output.display()
        )))
    }

    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    /// 書き終えた一時ファイルを出力先へ置き換える。
    pub(super) fn publish(mut self, output: &Path) -> Result<(), TimelineError> {
        std::fs::rename(&self.path, output).map_err(|err| {
            TimelineError::Export(format!(
                "書き出したファイルを出力先（{}）へ置けませんでした: {err}",
                output.display()
            ))
        })?;
        self.published = true;
        Ok(())
    }
}

impl Drop for PartialOutput {
    fn drop(&mut self) {
        if !self.published {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// 一時ファイル名。拡張子は出力先と同じにして、ffmpeg が形式を判断できるようにする。
fn partial_output_path(output: &Path) -> PathBuf {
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
