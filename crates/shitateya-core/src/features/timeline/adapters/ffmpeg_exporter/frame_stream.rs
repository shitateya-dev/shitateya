//! 多数の素材を同時に開く代わりに、確認再生と同じ合成結果を一つのエンコーダへ順次送る。
use super::super::{
    frame_renderer::{load_still_cached, FrameSources},
    subtitle_renderer::render_subtitle_cue_rgba_at_ms,
};
use super::*;
use crate::features::timeline::domain::{is_model3d_path, SubtitleCue, TimelineFrameSpec};
#[cfg(unix)]
use crate::features::timeline::domain::{RationalFps, VideoLayerPlan};
use image::RgbaImage;
use std::collections::BTreeMap;

// 各入力のデコーダと変換フィルタが個別にワーカーを確保する。小規模な作品では従来経路を保つ。
const INPUT_BUDGET: usize = 64;
pub(super) fn needed(seq: &TimelineSequence, plan: &TimelineRenderPlan) -> bool {
    plan.video_inputs().len() + plan.subtitle_cues.len() >= INPUT_BUDGET
        && seq.rational_fps() == plan.rational_fps()
        && (seq.width, seq.height) == (plan.width, plan.height)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn encode(
    ffmpeg: &Path,
    sequence: &TimelineSequence,
    plan: &TimelineRenderPlan,
    pcm: Option<&Path>,
    finish: &OutputFinish<'_>,
    model: Option<&dyn TimelineModel3dRendererPort>,
    progress: &mut ProgressEmitter<'_>,
) -> Result<(Vec<String>, std::io::Result<Output>), TimelineError> {
    let inputs = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-f".into(),
        "rawvideo".into(),
        "-pixel_format".into(),
        "rgba".into(),
        "-video_size".into(),
        format!("{}x{}", plan.width, plan.height),
        "-framerate".into(),
        plan.rational_fps().ffmpeg_rate_string(),
        "-i".into(),
        "pipe:0".into(),
    ];
    let args = FfmpegVideoExporter::finish_inputs(inputs, "[0:v]null[vout]".into(), 1, pcm, finish);
    let _guard = crate::shared::observability::enter_ffmpeg_process();
    let mut child = Command::new(ffmpeg)
        .args(with_ffmpeg_progress_args(&args))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| TimelineError::Export(format!("映像エンコーダを起動できません: {e}")))?;
    let input = child.stdin.take().expect("piped stdin");
    // 進捗・診断の出力が詰まらないよう、フレーム送信と並行して両方を読み切る。
    let result = thread::scope(|scope| {
        let writer = scope.spawn(move || write_frames(input, ffmpeg, sequence, plan, model));
        let result = wait_ffmpeg_with_progress(child, progress);
        let written = writer
            .join()
            .map_err(|_| TimelineError::Export("映像の合成処理が中断されました".into()))?;
        // 先頭素材の読込失敗でエンコーダも空入力エラーを返し得る。原因側を報告する。
        match written {
            Err(FeedError::Render(error)) => return Err(error),
            Err(FeedError::Pipe(error)) if result.as_ref().is_ok_and(|o| o.status.success()) => {
                return Err(TimelineError::Export(format!(
                    "映像の送信に失敗しました: {error}"
                )));
            }
            _ => {}
        }
        Ok::<_, TimelineError>(result)
    })?;
    Ok((args, result))
}

enum FeedError {
    Render(TimelineError),
    Pipe(std::io::Error),
}

impl From<TimelineError> for FeedError {
    fn from(error: TimelineError) -> Self {
        Self::Render(error)
    }
}

fn write_frames(
    mut input: std::process::ChildStdin,
    ffmpeg: &Path,
    sequence: &TimelineSequence,
    plan: &TimelineRenderPlan,
    model: Option<&dyn TimelineModel3dRendererPort>,
) -> Result<(), FeedError> {
    let rate = plan.rational_fps();
    let (start, end) = plan
        .active_range_ms()
        .unwrap_or((0, plan.total_duration_ms.max(1000)));
    let first = rate.time_ms_to_frame(start);
    let count = rate.duration_ms_to_frame_count(end - start);
    let bg = plan.background_hex.as_deref().unwrap_or("#141518");
    let sequence = sequence.expanded_for_evaluation();
    let mut active = ActiveSources::default();
    for frame in first..first + count {
        let mut spec = sequence.build_frame_spec_at_frame(frame, None, bg.to_owned());
        if !plan.include_subtitles {
            spec.subtitles.clear();
        }
        active.prepare(ffmpeg, plan, &spec)?;
        let (canvas, drawn) = FrameSources {
            model,
            images: &active.images,
            titles: &active.titles,
        }
        .compose(&spec)?;
        if let Some(layer) = spec
            .layers
            .iter()
            .find(|l| !l.is_blank_frame && !drawn.contains(&l.clip_id))
        {
            return Err(TimelineError::Export(format!(
                "{} コマ目の素材 {} を読み込めません。素材の場所と形式を確認してください。",
                frame, layer.clip_id
            ))
            .into());
        }
        input.write_all(canvas.as_raw()).map_err(FeedError::Pipe)?;
    }
    Ok(())
}

#[derive(Default)]
struct ActiveSources {
    images: BTreeMap<String, (Arc<RgbaImage>, bool)>,
    titles: Vec<(SubtitleCue, RgbaImage)>,
    #[cfg(unix)]
    videos: BTreeMap<String, VideoReader>,
}

impl ActiveSources {
    fn prepare(
        &mut self,
        _ffmpeg: &Path,
        plan: &TimelineRenderPlan,
        spec: &TimelineFrameSpec,
    ) -> Result<(), TimelineError> {
        let visible = |id: &str| {
            spec.layers
                .iter()
                .any(|l| l.clip_id == id && !l.is_blank_frame)
        };
        self.images.retain(|id, _| visible(id));
        #[cfg(unix)]
        self.videos.retain(|id, _| visible(id));
        self.titles.retain(|(cue, _)| spec.subtitles.contains(cue));
        for cue in &spec.subtitles {
            if !cue.has_animated_frames() && !self.titles.iter().any(|(cached, _)| cached == cue) {
                self.titles.push((
                    cue.clone(),
                    render_subtitle_cue_rgba_at_ms(cue, spec.time_ms, spec.width, spec.height)?,
                ));
            }
        }
        for layer in &spec.layers {
            if layer.is_blank_frame
                || layer.model3d.is_some()
                || is_model3d_path(&layer.source_path)
            {
                continue;
            }
            let key = &layer.clip_id;
            let Some(source) = plan.video_layers.iter().find(|s| s.clip_id == *key) else {
                continue;
            };
            if source.is_image_sequence() {
                continue;
            }
            if layer.is_still_image {
                if !self.images.contains_key(key) {
                    let img =
                        load_still_cached(Path::new(&layer.source_path)).ok_or_else(|| {
                            TimelineError::Export(format!(
                                "画像 {} を読み込めません。ファイルの形式を確認してください。",
                                layer.source_path
                            ))
                        })?;
                    self.images.insert(key.clone(), img);
                }
                continue;
            }

            // 速度変化がある場合は通常のシーク描画で指定時刻を評価する。
            #[cfg(unix)]
            if source.speed_ramp.is_none() {
                let reader = match self.videos.entry(key.clone()) {
                    std::collections::btree_map::Entry::Vacant(v) => {
                        v.insert(VideoReader::open(_ffmpeg, source, plan.rational_fps())?)
                    }
                    std::collections::btree_map::Entry::Occupied(o) => o.into_mut(),
                };
                if let Some(image) = reader.for_frame(spec.frame_index, source)? {
                    let opaque = image.pixels().all(|px| px[3] == 255);
                    self.images.insert(key.clone(), (Arc::new(image), opaque));
                }
            }
        }
        Ok(())
    }
}

#[cfg(unix)]
struct VideoReader {
    child: std::process::Child,
    width: u32,
    height: u32,
    next: u64,
    start: u64,
    count: u64,
    _guard: crate::shared::observability::FfmpegProcessGuard,
}
#[cfg(unix)]
impl VideoReader {
    fn open(
        ffmpeg: &Path,
        source: &VideoLayerPlan,
        rate: RationalFps,
    ) -> Result<Self, TimelineError> {
        use super::super::smooth_zoom_renderer::{
            probe_video_dimensions_for_matte, spawn_video_decoder_for_matte,
        };
        let (start, count) = match source.effective_frame_range_rational(rate) {
            Some((start, end)) => (start, end.saturating_sub(start).max(1)),
            None => (
                rate.time_ms_to_frame(source.start_ms),
                rate.duration_ms_to_frame_count(source.duration_ms),
            ),
        };
        let (width, height) =
            probe_video_dimensions_for_matte(ffmpeg, &source.source_path, source.source_in_ms)
                .map_err(TimelineError::Export)?;
        let (child, guard) = spawn_video_decoder_for_matte(
            ffmpeg,
            source,
            rate,
            u32::try_from(count)
                .map_err(|_| TimelineError::Export("動画のコマ数が上限を超えています".into()))?,
        )
        .map_err(TimelineError::Export)?;
        Ok(Self {
            child,
            width,
            height,
            start,
            count,
            next: 0,
            _guard: guard,
        })
    }
    fn for_frame(
        &mut self,
        frame: u64,
        source: &VideoLayerPlan,
    ) -> Result<Option<RgbaImage>, TimelineError> {
        let index = frame.saturating_sub(self.start).min(self.count - 1);
        // 切替演出で末尾が保持されている間は直前の画を使う。
        if index < self.next {
            return Ok(None);
        }
        let mut image = RgbaImage::new(self.width, self.height);
        let output = self.child.stdout.as_mut().expect("piped stdout");
        while self.next <= index {
            output.read_exact(image.as_mut()).map_err(|e| {
                TimelineError::Export(format!(
                    "動画 {} の {} コマ目を読み込めません。素材の長さと形式を確認してください: {e}",
                    source.source_path, self.next
                ))
            })?;
            self.next += 1;
        }
        // 指定コマ数を読み切っても、デコード失敗を完了として公開しない。
        if self.next == self.count {
            let status = self.child.wait().map_err(|e| {
                TimelineError::Export(format!(
                    "動画 {} の終了確認に失敗しました: {e}",
                    source.source_path
                ))
            })?;
            if !status.success() {
                return Err(TimelineError::Export(format!(
                    "動画 {} の読み込みが異常終了しました（{status}）。素材を確認してください。",
                    source.source_path
                )));
            }
        }
        Ok(Some(image))
    }
}
#[cfg(unix)]
impl Drop for VideoReader {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
