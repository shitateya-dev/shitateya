use std::process::Command;

use crate::features::timeline::application::ports::SourceFrameRateProbePort;
use crate::media_binaries::{resolve_media_binary, MediaBinary};

/// 動画素材の平均フレームレート（可変フレームレートの素材でも平均）を ffprobe で調べる。
/// 音声だけのファイルや、ジャケット画像のように平均フレームレートを持たない映像は `None`。
#[derive(Default)]
pub struct FfprobeFrameRateProbe;

impl SourceFrameRateProbePort for FfprobeFrameRateProbe {
    fn average_frame_rate(&self, source_path: &str) -> Option<f64> {
        let ffprobe = resolve_media_binary(MediaBinary::Ffprobe).ok()?;
        let output = Command::new(&ffprobe.path)
            .args([
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=avg_frame_rate",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                source_path,
            ])
            .output()
            .ok()
            .filter(|out| out.status.success())?;
        parse_rational(String::from_utf8_lossy(&output.stdout).trim())
    }
}

/// `30000/1001` のような比を数に直す。`0/0` や上限（240fps）超えは素材のフレームレートとみなさない。
fn parse_rational(text: &str) -> Option<f64> {
    let (num, den) = text.lines().next()?.split_once('/')?;
    let num: f64 = num.trim().parse().ok()?;
    let den: f64 = den.trim().parse().ok()?;
    let fps = num / den;
    (fps.is_finite() && fps > 0.0 && fps <= 240.0).then_some(fps)
}
