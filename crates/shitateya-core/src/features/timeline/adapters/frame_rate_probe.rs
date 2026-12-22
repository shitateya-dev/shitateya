use std::process::Command;

use crate::features::timeline::application::ports::SourceFrameRateProbePort;
use crate::features::timeline::domain::RationalFps;
use crate::media_binaries::{resolve_media_binary, MediaBinary};

/// 動画素材の平均フレームレート（可変フレームレートの素材でも平均）を ffprobe で調べる。
/// 音声だけのファイルや、ジャケット画像のように平均フレームレートを持たない映像は `None`。
#[derive(Default)]
pub struct FfprobeFrameRateProbe;

impl FfprobeFrameRateProbe {
    /// 動画素材の正確な有理数フレームレート（`24000/1001`, `30000/1001`, `24/1` 等）を ffprobe で取得する。
    pub fn probe_rational_frame_rate(source_path: &str) -> Option<RationalFps> {
        let ffprobe = resolve_media_binary(MediaBinary::Ffprobe).ok()?;
        let output = Command::new(&ffprobe.path)
            .args([
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=avg_frame_rate,r_frame_rate",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                source_path,
            ])
            .output()
            .ok()
            .filter(|out| out.status.success())?;
        let text = String::from_utf8_lossy(&output.stdout);
        for line in text.lines() {
            if let Some(rate) = parse_exact_rational(line.trim()) {
                return Some(rate);
            }
        }
        None
    }
}

impl SourceFrameRateProbePort for FfprobeFrameRateProbe {
    fn average_frame_rate(&self, source_path: &str) -> Option<f64> {
        Self::probe_rational_frame_rate(source_path).map(RationalFps::as_f64)
    }
}

/// `30000/1001` や `24000/1001` のような比を厳密な [`RationalFps`] に直す。
/// `0/0` や上限（240fps）超えは素材のフレームレートとみなさない。
fn parse_exact_rational(text: &str) -> Option<RationalFps> {
    let (num, den) = text.split_once('/')?;
    let num: u32 = num.trim().parse().ok()?;
    let den: u32 = den.trim().parse().ok()?;
    RationalFps::new(num, den).ok()
}
